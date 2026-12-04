# The ensemble runner: the simulation's timeline worker host

`createTimelineHost` (`src/lib/sim/world/host.ts`) runs the step engine for the simulation: one world under the policy and one under its comparison, both on seed 1 (`SEED`, `runner/ensemble.ts`), advanced one month at a time ahead of the viewer, posting what is final, and resuming from an edit's month. Spec `docs/superpowers/specs/2026-11-13-ensemble-runner-design.md`; plan `docs/superpowers/plans/2026-11-13-ensemble-runner.md`.

| File                                   | Holds                                                                                                          |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `src/lib/sim/timeline-protocol.ts`     | S14 messages, `openTimelineProblem`, `setPolicyProblem`, `TimelineErrorCode` (today's codes plus `'timeline'`) |
| `src/lib/sim/timeline-client.ts`       | `TimelineClient`, `WINDOW_MONTHS = 480`                                                                        |
| `src/lib/sim/lookup-requests.ts`       | The lookup promises `TimelineClient` makes                                                                     |
| `src/lib/sim/world/host.ts`            | Sessions, checks, the shared requests                                                                          |
| `src/lib/sim/world/runner/runner.ts`   | Compiles, ensembles, slices, posts, edits, heights                                                             |
| `src/lib/sim/world/runner/ensemble.ts` | One ensemble: units, feed logs, copies (`COPY_MONTHS`)                                                         |
| `src/lib/sim/world/runner/dataset.ts`  | Chunk set, load, car system and world core, `MassingCtx`, `CompileCtx`                                         |
| `src/lib/sim/world/runner/lookups.ts`  | Brushes, outlines, preview, `lotAt`, lid lots, card deps                                                       |
| `src/lib/sim/world/runner/warm.ts`     | Warm-ahead queue: one (row, revision) massing per unit (D12)                                                   |
| `src/lib/sim/router.ts`                | Routes `openTimeline`, `setPolicy`, `viewMonth`, `resyncMap` to the timeline host                              |

## The worker

### Messages

To the worker: `openTimeline { rev, manifest, policy, world?, lots, months }`, `setPolicy { rev, policy, world?, lots }`, `viewMonth { month }`, `resyncMap`. From it: `compiling`, `compiled { capacity, unknownLots, statics }`, `filled { through, series }`, `refill { from }`, `cells { render }`, `lookups { month, lookups }`, plus today's `ready`, `chunks`, `heights`, `error`. Every other request (the lookups, `parcelSummary`, `lotAt`, the brushes) is answered for the plan frame at the last `viewMonth` (month 1 before any). `parcelSummary` reads the plan's world on the requested day (clamped to the last day stepped) and adds `lookups`.

`lots` holds the lots of every brush query the document needs (`queriesOf4`), resolved by the page with `resolveBrush`. The page reconciles the document (`openSimDoc4` with the dataset's calibration and `asOf`); an unreconciled one is `bad-request`.

The router treats `openTimeline` as the start of a session: it disposes the editor host's state, and shared requests go to the timeline host. A new `openTimeline` or `dispose` ends the session: timers cancelled, nothing more posted, waiting requests answered `no-session`.

### Slicing

A unit is one world one month (`step`), or one of `create`, `restore`, `copy`, `feed`, `quiet`, a compile `step(20)`, a `warm` massing of one (row, revision), a `cityInput` or a `heights` build step. A slice runs units until `SLICE_PLAN_MS` (45 ms); a unit of a kind runs only when the time used plus the largest of that kind's last 4 costs fits; the first unit always runs (D7). Then `setTimeout`.

A flush (`MapStream.flush(world, statics, 20)`) is a task of its own, at most every 250 ms (D6). The stream's deps are the dataset's `massing`, `cellReady` (the chunk is loaded), `warnOnce` (to `logOnce`), the runner's clock and `flagsOf`: `slotFlags` over the plan side's timeline in use (0 before it has one) and the baseline pool ids, taken once per `open` ([map-interfaces.md](map-interfaces.md), "Slot flags"). Warm units mass the plan world's started and revised rows, one (row, revision) per unit, just before it, in slices of their own (D12). When filling ends the stream is drained until an update says `complete` (D5).

### Order

Heights first: the city build of the zoning at the last `viewMonth`, then a wanted lid view. Then, for the ensemble with the lower month (the plan on a tie), a compile step when its next frame is not ready (rule 11), else its next unit; a world steps only while its ensemble is not ahead of the other (rules 6, 16). While a compile is unfinished it also gets one step in every slice with room; one that does not fit is owed and is the first unit of the next slice, never of two in a row.

A compile is stalled (it waits for `chunkArrived`) only when `step` returned false within its budget with neither `readyThrough()` nor `progress().done` moved. This supersedes plan Appendix A row 22 ("done did not move"): the view job's twin, resolve, apply and precompute units can each spend the whole budget. A view reads the option rows (`options.bin`) and never waits on a parcel chunk, so a compile returns false only when its budget is spent and never stalls; `progress()` counts the zoning views built and needed, and its `failedCells` is always empty.

#### The world setting

`world` on `openTimeline` and `setPolicy` is the whole world setting (`WorldSetting`, [outlook.md](outlook.md)); absent means the dataset's default outlook, and the page leaves the key out for it. The runner resolves it (`worldOf`: `resolveOutlook`, keyed by `canonicalJson` of the resolution, so two settings with one resolution are one world) and applies it to the loaded input (`applyOutlook`); both sides compile on that applied input, and each ensemble's `scoreStaticsOf` reads it. A setting that does not resolve is rejected at once with `bad-request`, as a missing query is. An edit whose resolution key differs from the one in force recompiles both sides and is accepted restoring from month 1: its `refill` is from 0, withdrawing every month. A document taken up again after a rejection compiles on its own world.

## The world core and the car system

Both ensembles step with the dataset's world core, `Dataset.core = withMoney(createMoneySystem(), cars)`, built once per dataset load (`loadDataset`): `cars` is `Dataset.cars = carSystemOf(loaded, { off })` (`world/cars/dataset.ts`), which needs cars.bin (`Loaded.cars`, fetched only when the manifest names `scenarios.fzp.cars`; `car-zones.json` is the page's) and `calibration.cars`, and is null otherwise: an older dataset runs as before, `cars: null` in every chunk. Both worlds run on seed 1, so the comparison's twin pairing holds; the parking link is on iff the model's `parking.costPerSpace` is set. `TimelineHostDeps.cars: 'off'` (`reach-check --cars off`) loads no cars.bin and builds no system.

### Finality and posting

A calendar month is final when each ensemble's world has stepped the model month holding its last day. After a slice: `compiling` if the progress changed; `compiled` when the plan's compile finished; at most one `filled` for the months final in both ensembles and not yet posted (`chunkOf`); `lookups` if the permitting in view changed; a city build if the zoning or limit attribution in view changed.

### The series gate (D2, D3)

`createWorldSeries` needs `ScoreStatics`, which `scoreStaticsOf` gives only for a fully compiled timeline. Each world keeps a feed log (events and `stepped` marks); `feed` units drain it into the series once its ensemble's statics exist. The plan's log (`snapshotCars`) also holds its car state at creation (`created`) and gives each mark the world's `carSnapshotOf` after that month (null without a car system), so the chunks in `filled` carry `cars` from month 0 (null without one); the comparison takes no snapshots, since no chunk reads its cars. Copies keep the log, so a restore feeds the same snapshots. Each ensemble uses its own statics (the comparison's tier table matches its frames). An edit closes the gate (`setStatics(null)`), and the new statics reopen it, re-creating each series from its `data()`.

### `MoneyFeed` (D9)

Null when the plan's `frameAt(1).finance` is null or has no pools. Otherwise the plan world's ledger, that world, the statics and `frameAt(month holding the last day of through).finance` from the timeline in use.

### Copies and restore

`COPY_MONTHS = [0]` (`runner/ensemble.ts`) is the one place the schedule lives. After each listed month the world of each ensemble is `structuredClone`d with its series `data()`, its unfed log and the ledger length, one world per unit. A restore takes the last complete copy at or before m - 1, drops later ones, cuts the ledger, rebuilds each due list with `planDue` and re-steps quietly to m - 1. With m = 1, or no copy, the worlds are created again, quietly.

Why `[0]` (48 + 48 worlds, 2026-11-10): copies every 60 months add 2,322.7 MB funded on the live city against 546.2 MB for month 0 alone (+427.7 with none), and denser copies save only the quiet replay (about 1 s of a resume; `planDue` dominates). A second entry (240) works with no other change.

### Edits

`setPolicy` checks at once that every query of the document and of its comparison is in `lots` (else `bad-request`); then it compiles the plan and, unless `comparisonOf` gives the same document and base (D4), the comparison. It replaces any edit not yet accepted: nothing more is posted for that rev. A rejected document posts `bad-request` at its rev and filling resumes under the timelines in use. A document rejected at once leaves an earlier pending edit pending; one the compiler rejects, before acceptance or after it, takes up again the newest document that is not rejected (its compile starts over), and so on back to the last edit accepted.

While an edit compiles nothing steps; map flushes and height units go on. It is accepted once each new timeline is ready through its ensemble's last month stepped: `m = firstDifference(old, new)` keeps the ensemble (null or past it) or restores it. The rev becomes the edit's. The plan's quiet re-step ends its slice; the next task rewinds the map stream (and answers a `resyncMap` that came meanwhile). After a throw, the next accepted edit re-creates both worlds.

Every acceptance of an edit is answered by exactly one `refill` at its rev; a rejected edit by `bad-request` at its rev and no `refill`. A document taken up again after a rejection is accepted afresh and gets a new `compiled` and a new `refill` at its own rev, even if it had them (its world may have been restored for the rejected edit; the `refill` re-bases `from`), so a consumer never dedupes `compiled` or `refill` by rev. The `refill` waits for the `compiled` at its rev, for every quiet re-step to end and for the rewind; no `filled` goes out between acceptance and it. Its `from`: when a side restored, the first calendar month not final at min(m) - 1 (by the new statics), and the posted mark drops to just before it; when both sides kept, the first calendar month not posted yet (the window length when the window is whole), so it withdraws nothing. An edit taken before the dataset loaded opens the session at its rev and gets its `refill` (from 0) after its `compiled`; so does an edit that opens after a rejected open.

An edit is accepted, as the page sees it, unless answered `bad-request`. After a rejected edit the timelines are the last accepted `setPolicy`'s, so the page (which undoes to that document) and the worker agree. A `bad-request` can come after the worker accepted the edit internally: acceptance needs the new compile ready only through the month stepped, and a compile rejects a document at the first month it cannot compile. So the runner keeps, as documents only, the one in use before each acceptance and the edits it superseded (`kept`), until both compiles in use have finished; a late rejection by either posts `bad-request` at the rev in use and takes the newest kept document up again as an edit at its own rev (compiled afresh, `firstDifference` against the timelines in use, keep or restore), which is accepted afresh: a new `compiled` and a new `refill` at its rev, even if it had them. An edit in use when a later one is rejected before acceptance simply settles (its `compiled` unless already out, and one `refill`). The `refill` also waits for the comparison's compile to finish, so no rejection can follow it.

Transient: between a late `bad-request` and the taken-up edit's acceptance, the rejected edit's timelines are still in use for side outputs: `heights` at its rev, `lookups` from its frames on a `viewMonth`, and `cells` from the plan's world as it stands. The acceptance replaces them: `lookups` go out again, the height build reruns, and a restore rewinds the map.

Superseded edits: an edit at rev R replaced before its `refill` went out is not abandoned until a later edit has its `refill`. If R was already in use (accepted, re-stepping), it stays in use and a rejection of the later one leaves it to settle: `compiled` and `refill` at R. If R was still compiling, its document is kept (not its compile); a compiler rejection of the later edit takes R up again, compiles it afresh and it settles at R. When a later edit is accepted instead, R gets no `refill` of its own; that edit's `refill`, at a higher rev, answers both (a restore pending for R is folded into it: `from` is the lower). The settle signal for edit R is therefore a `refill` with rev >= R: the page is stale from edit R until one has arrived and the filled months reach the playhead.

In a chain the `bad-request`s can arrive out of rev order: R + 2 rejected takes up R + 1, which may be rejected in turn, after R + 2's error. The page therefore keeps every document it sent since the last rev answered by a `refill`, that rev's own document included (it may undo to it, as when a later edit is rejected after the worker accepted it), undoes to the newest one not answered `bad-request` on every `bad-request` (an older rev's included), and recomputes its stale threshold each time. A taken-up edit's `compiling` is older than the last `setPolicy` sent, so the client drops it (no progress shows while it recompiles).

A throw after acceptance follows rule 21 (`error` `'timeline'`, filling stops): that edit gets no `refill`, and the page stays stale until the next accepted edit or open, whose `refill` settles it.

An edit from a document with nothing in force changes the comparison from the pre-plan base to the default on the plan, so the comparison is re-created and `refill` is from 0. So does an edit to another world (above).

### Lookups, heights and the map

`lookups` carries `lookupsAt(frame)` as a new object when the frame at the last `viewMonth` has a different `calibration`, `newCalibration`, `speed` or `speedNew` than last posted, and once after every accepted edit (D10).

`heights` and `heightLids` follow the zoning in force at the last `viewMonth`: a `cityInput` unit reads `cityInputAt` on the plan frame in view, then the city build runs in slices and posts `heights`; the same view with equal inputs posts nothing. A wanted lid view builds on the latest city. A throw in either is rule 21's.

`resyncMap` posts `MapStream.snapshot(planWorld)` (revision 0), unbudgeted; during a quiet re-step it waits for the rewind. `MapStream.cellsFor` runs after each non-null flush and on a viewport change; its cells go to the chunk loader.

A `cells` post transfers every buffer it carries, each once: `packTimedTransferables` of each cell, then `cityTransferables(render.city)` when the update has the citywide feed ([map-interfaces.md](map-interfaces.md), "The citywide feed"). Nothing is posted per world step: the feed rides the flush.

### Failure

A throw in a unit posts `error` `'timeline'` at the current rev and stops filling until the next `setPolicy` or `openTimeline`; the lookups keep answering. A compile throw other than `LeverFormatError` is the same (D11). A rejected load is `internal`. Chunk failures go out as `chunks` (`compiling.failedCells` stays empty: no compile reads a chunk); `retryChunks` works as today.

## The client

`TimelineClient` (rule 22, S14) drops a `compiling` older than the last `open` or `setPolicy` sent (progress display only). It delivers `compiled`, `filled` and `refill` in arrival order whatever their rev, and drops them only when older than the last `open` sent; `restart(worker)` re-opens with the last policy and counts as an open. It never drops `cells`, `lookups`, `heights` or `error` (a rejected edit's `bad-request` included).

Why not drop older revs after a `setPolicy`: posts made before the worker handled the edit are still in flight, and the worker never sends their months again (a kept edit fills on from `posted + 1`; a restore withdraws only from `refill.from`). Dropping them would leave a gap for good. postMessage order and the worker's rules (no `filled` while an edit is pending, nothing at a superseded rev, nothing at an older rev after acceptance) already make every post consistent in arrival order.

A consumer applies `filled` and `refill` in order (`refill` withdraws every month from its `from`) and does not assume rev rises; a `filled` chunk belongs to the statics of the last `compiled` delivered before it. `timeline-client.host.spec.ts` drives the host through the client with delayed delivery (an edit kept, restored and rejected mid-fill; a second open with the first's posts in flight) and checks the months delivered are contiguous and equal a fresh open.

## Decisions

- **D1** `runner/dataset.ts` and `runner/lookups.ts` compose exported functions.
- **D2** Series wait for their `ScoreStatics` (buffered feed logs).
- **D3** Each ensemble's series use its own `ScoreStatics`; `compiled` carries the plan's.
- **D4** A comparison `comparisonOf` gives unchanged is not recompiled; its world stays.
- **D5** Drain until `complete: true`, never "until null".
- **D6** A flush is a task of its own.
- **D7** Unit estimates: largest of the kind's last 4; the first unit of a slice always runs.
- **D8** Copies: the world by `structuredClone`, series `data()`, unfed logs, ledger length; one world per unit.
- **D9** `MoneyFeed` null without pools, else the plan world's ledger and the frame of `through`.
- **D10** `lookups` on a change of permitting objects at the last `viewMonth`, and after every edit.
- **D11** A compile throw other than `LeverFormatError` is `'timeline'`, as rule 21.
- **D12** Warm the plan world's massings before each flush, one (row, revision) per unit (`runner/warm.ts`); a cold massing over 50 ms is reported, not split.

## Timings

History: taken 2026-11-10 with 48 + 48 worlds; the simulation now steps one world per side. The figures below are that run's.

Live 2026-11-10-6ee5a23d (155,020 parcels, gross table, baseline money 8 pools), 48 + 48 worlds, 480 months, Apple M5 Pro, Node 24.2. All quiet (lock held). "Task 1" rows are the prototype bundled (minified, no keepNames) after the planning memo (`measure-1.md` §§11, 12); "host" rows go through `createTimelineHost`, under Vitest (`host.perf.spec.ts`) and bundled (`ensemble-measure.ts --case host`).

| Figure                                                        | Bar           | Task 1 (bundled)  | Host, Vitest                                            | Host, bundled                                      |
| ------------------------------------------------------------- | ------------- | ----------------- | ------------------------------------------------------- | -------------------------------------------------- |
| Create 96 funded worlds                                       | 1,500 ms      | 669 ms            |                                                         |                                                    |
| `planDue` per world, median / max                             | 50 ms         | 5.5 / 32.8 ms     | max 38.5 ms                                             |                                                    |
| Fill per month, median, no copies                             | 9 ms          | 1.97 ms           | 8.4 ms whole-window mean (5.6 in slices)                |                                                    |
| Whole-window fill, first unit to last `filled`, less compiles | 4,320 ms      |                   | 4,011.7 ms (slices 2,679.9, warm 1,148.3, flushes 32.3) | 3,798.6 to 3,841.9 ms (from the first `compiling`) |
| First `cells` / first `filled`                                | 3,000 ms      | 1,287 / 1,600 ms  | 1,003.8 / 2,471.1 ms                                    | 963.1 to 964.0 / 2,123.5 to 2,128.8 ms             |
| Warm tasks before the first `cells`                           |               |                   | 2 tasks, 82.7 ms                                        |                                                    |
| Edit (metro rule from month 120) settled                      |               |                   | 3,914.8 ms                                              | 2,973.2 to 2,997.2 ms                              |
| Change month per world unit, zoning, max                      | 50 ms         | 34.9 ms           |                                                         |                                                    |
| `precomputeOf` (compile seam)                                 | accepted      | 46.4 ms           | 54.9 to 66.8 ms                                         |                                                    |
| Longest compile step                                          | accepted      | 52.6 ms           | 77.6 ms                                                 | (tasks posting `compiling`: 67.2 to 86.7 ms)       |
| Cold massing `CASE:2007.0946PRX:phase:3`                      | accepted      | 636.1 ms          | 614.6 ms (task 642.3)                                   | task 651.0 to 655.2 ms                             |
| `resyncMap` snapshot, warm (after the fill / after the edit)  | none          | 6.4 to 6.6 ms     | 9.1 / 11.1 ms                                           |                                                    |
| `resyncMap` snapshot, cold (fresh stream and memo)            | none          | 1,166 to 1,182 ms |                                                         |                                                    |
| `cityInputAt`, first per attribution                          |               |                   | 6.0, 9.0 ms                                             |                                                    |
| `scoreStaticsOf`, max / 96 series re-created from `data()`    |               | 2.9 / 4.0 ms      | 3.2 ms / `setStatics` 0.9 ms                            |                                                    |
| `chunkOf`, max                                                |               |                   | 2.5 ms                                                  |                                                    |
| Heap, funded, no copies (heapUsed + buffers)                  | S16: none set | +427.7 MB         | +394.0 MB                                               |                                                    |
| Heap, `COPY_MONTHS` [0]                                       | S16: none set | +546.2 MB         | +526.1 MB                                               |                                                    |
| Heap, every 60 months                                         |               | +2,322.7 MB       |                                                         |                                                    |
| Heap after an edit and editing back (leak check)              | 52.6 MB       |                   | +6.3 MB over the fill                                   |                                                    |
| Heap after 20 edits each adding a zoning policy               |               |                   | +880.1 MB (+868.3 for that document opened afresh)      |                                                    |

The host's heap baseline is the dataset, every chunk and the compiles with 1 + 1 worlds; Task 1's is after load and compiles. Task 1's are the trustworthy absolute figures; the host's confirm them and add the edits. Each added zoning state costs about 16 MB (its zoning view); the 20 edits held 11.8 MB more than a fresh open of the same document.

After warming per (row, revision) (`measure-1.md` §13, quiet, HEAD fc81bd7e): first `cells` / first `filled` 1,031.2 / 2,523.9 ms under Vitest, 939.0 to 1,012.0 / 2,083.2 to 2,207.9 ms bundled; fill 4,067.3 ms (Vitest), 3,720.5 to 3,818.7 ms bundled. The 100 ms two-revision warm task is gone (`CASE:2014.1370PRX:phase:1` now 60.1 ms, its largest massing 43.6 ms). Tasks over 50 ms on the live city, Vitest: the cold massing (636.7 ms), compile seams (58.1 to 81.1 ms), and two warm slices of 60.1 and 62.8 ms whose last massing cost more than the kind's estimate. No `create` slice passed 50 ms in that run (51.6 to 57.9 ms in Task 8). On the bench city (no money) only compile seams pass 50 ms (51.3, 52.5 ms).

### On the merged model

**Known cost of this package** (ruling closing-41: "Merge now, speed in the next package"). Quiet
machine, Apple M5 Pro, Node 24.2.0; `ensemble-measure.ts`, two runs each; this tree on
`2026-11-28-ecffeb9a` beside `main` 50601298 on `2026-11-27-247eaa0b`:

| Measure (`--case host`, unless named)                       | Merged model | `main`   |
| ----------------------------------------------------------- | ------------ | -------- |
| First cells                                                 | 2.0 s        | 1.27 s   |
| First filled                                                | 5.2 s        | 1.36 s   |
| Whole-window fill                                           | 12.6 s       | 3.5 s    |
| Edit settled                                                | 10.2 s       | 2.4 s    |
| Peak heap + buffers, filled with copies (`--case ensemble`) | 446.5 MB     | 406.1 MB |
| Heap + buffers at baseline (`--case ensemble`)              | 349.3 MB     | 348.5 MB |

The fill is 3.6 times `main`'s, over the 1.5 times rule, which the owner waived for this package (see Speed waiver below);
the peak memory is 1.10 times `main`'s, under it.
Profile (money-limited-engine's funding profile, rough figures; `ensemble-measure.ts`'s per-month
step sums both worlds): about nine tenths of the step with money on is the whole city planned again
when the frame changes, in the months a pool closes and at the yearly market steps (18 of 958
world-months), and serving the line is about a twentieth. Speed is the next package's.

### Speed on 2026-12-04-fd00b53d

Three trees, host case, Apple M5 Pro, Node 24.2.0, each at load 1.95 to 2.40 (`ensemble-measure.ts`, one host and first pair per tree): this tree on `2026-12-04-fd00b53d`, `main` 50601298 on `2026-11-27-247eaa0b`, `main` bfa1440b on `2026-11-28-ecffeb9a`.

| Measure           | This tree  | `main` 50601298 | `main` bfa1440b | This tree / 50601298 |
| ----------------- | ---------- | --------------- | --------------- | -------------------- |
| Whole-window fill | 8,479.8 ms | 3,390.7 ms      | 12,431.5 ms     | 2.50×                |
| First filled      | 5,222.3 ms | 1,356.7 ms      | 5,196.6 ms      | 3.85×                |
| Edit settled      | 5,313.3 ms | 2,365.1 ms      | 9,987.6 ms      | 2.25×                |
| First cells       | 2,032.1 ms | 1,267.4 ms      | 1,987.3 ms      | 1.60×                |

bfa1440b is as slow as this tree or slower, so the slowdown arrived on `main` between 50601298 and bfa1440b and predates this package. `npm run test:perf` (vitest stage) fails on all three trees, so its e2e stage does not run: this tree 7 tests, 50601298 4, bfa1440b 3.

### Speed waiver

The 1.5 times bar is waived for what remains after the sponsor speed round (ruling closing-36). Each item goes to a later speed package.

- **The three bars over 1.5 times `main`'s** (closing-36): whole-window fill 2.50×, first filled 3.85×, edit settled 2.25×.
- **Host perf, two failures** (conductor-11, under closing-36): host first cells 3,010 ms against 3,000; host whole-window fill 7,080 ms against 4,320.
- **Funded month, quiet months** (checks-3): mean 670 µs against 250 µs; the heaviest month passes, about 46 ms against 50 ([world-funding.md](world-funding.md), Cost). The earlier profile put about 70% in `commitGaps`; the latest did not confirm that share.

Three failures are `main`'s, not waived here: `world.bench` (3.175 ms against 3; 3.005 on 50601298, 3.073 on bfa1440b), compile step(20) (251.4 ms against 50; 221.0, 223.3) and the swap install cadence (433.3 ms against 50; 408.5, 396.4). They fail on `main` at 50601298 and at bfa1440b.

## Known limits

- **Heap**: S16's 300 MB is not met (427.7 MB live set, 546.2 MB with the month-0 copy); the partner re-sets it. `HEAP_BOUND_MB` in `host.perf.spec.ts` is null until then and the heap case asserts only the leak margin.
- **Rich money**: on the live city with world-funding's bench money set, `planDue` is 77.6 / 111.4 ms per world (median / max), the change month 154 to 188 ms per world unit, 96 creates 4.3 s (48 + 48 worlds, 2026-11-10): over the 50 ms unit bar. A bound inside the step (`StepCtx`) is world-core's, deferred.
- **Cold massing**: `CASE:2007.0946PRX:phase:3` is one generator call of about 636 ms, accepted; warm-ahead moves it out of the flush.
- **Estimates**: a unit costlier than its kind's last 4 can push a slice a few ms past 50 (`create`, `warm`). The live overruns (warm 60.1 to 62.8 ms; `create` up to 57.9 ms in Task 8) come from this scheduling rule (D7); they are accepted, not chased.
- **`resyncMap`**: the snapshot is unbudgeted (rule 20): about 10 ms warm, 1.2 s with a cold memo.
- **Load**: `loadSimInput` precomputes the input outside any slice (`precomputeOf` 61 to 67 ms).
- **Late rejection of the open's document**: with nothing kept to take up, a compile in use that rejects the open's own document at a later month posts `bad-request` at the open's rev and stops filling (rule 21).
- **Kept documents**: `kept` and the superseded documents grow by one `{policy, lots}` per edit until the compiles in use finish; no compile or timeline is kept.
- **Rejection before the load**: an edit sent before the dataset loaded replaces the opening's document (host); if the compiler then rejects it, the earlier document is not taken up again. The runner's `queriesOf4` check does not run on the opening (`start`), so a folded document with a missing query is rejected by the compiler too; the host checks only the request's shape before the load.
- **Heights rev**: `heights` carries the rev in use when posted; `city.rev` and lid `limitsRev` are the build's, and can differ after an edit accepted mid-build. Nothing compares them.
- **`cityInputAt`**: runs on every frame-id change at the last `viewMonth`, not only on zoning changes; its first call per attribution resolves every lot's envelope (6 to 9 ms live).

## Tests and measurement

Signoff: `host.spec.ts`, `host.edit.spec.ts`, `host.heights.spec.ts`, `runner/*.spec.ts`, `timeline-client.spec.ts`, `timeline-client.host.spec.ts`, `timeline-protocol.spec.ts`, `worker-router.spec.ts` (fixture-0, fake clock; behaviour and order only).

`npm run test:perf` runs `host.perf.spec.ts`: on the bench city no task over 50 ms except a compile seam or the accepted massing; live (`SFH_WORLD_LIVE=<dataset dir>`, else the newest under `pipeline/out/`, else the bench city) first `cells` and `filled` within 3 s and the whole-window fill within 4,320 ms; the heap reported, and the leak margin asserted. Every task's contents are printed for the longest and those over 50 ms.

Bundled: `node scripts/bundle-measure.mjs`, then `node --expose-gc scratch/ensemble-measure.bundle.mjs --dir <live> --case host` (or the Task 1 cases, `measure-1.md`).
