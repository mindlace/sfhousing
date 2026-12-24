# World core

The month-step engine's core: `src/lib/sim/world/`. A world is a set of typed columns; `step`
moves it one model month under the policy frame in force that month. Public money comes in through
the money hook below ([world-funding.md](world-funding.md), [finance-engine.md](finance-engine.md)). Spec:
[2026-11-13-world-core-design.md](../superpowers/specs/2026-11-13-world-core-design.md) (S1 to
S12, rules 1 to 22). Public surface: `src/lib/sim/world/index.ts`.

## The world

`World { month, frame, lots, projects, pools, steps, cars? }` (`types.ts`). `month` is the last model month
stepped (0 = the dataset date), `frame` that step's `PolicyFrame.id`. Every column is a typed array
or a plain array; `structuredClone(world)` is a full copy. Model month m covers days
`asOf + floor((m - 1) × 30.436875) + 1` to `asOf + floor(m × 30.436875)` (`months.ts`:
`monthFirstDay`, `monthLastDay`, `monthOfDay`).

- **`lots`** (`LotColumns`): a row only for a lot that has left its starting state (a pipeline
  project holds it, a project started on it, or it was freed). Rows are appended in the order lots
  first leave their starting state and never move; `lot` is the row's statics row. `rowOf` is
  indexed by lot, not by row: the lot's row + 1, 0 for none (lots past its length have none), so
  `lotRow` and `ensureLot` are O(1). Within a system lots are still handled in `statics.rank` order,
  never in row order. The columns reallocate on growth: read them through `world.lots` after an
  `ensureLot`. A lot with no row is free since the dataset date on attempt 0.
- **`projects`** (`ProjectColumns`): one row per pipeline project, master, phase and start. A row
  never moves; `row` in every event indexes it. A phase gets its row when it files. Revisions live
  in a side table (`revN` is its row count, like `n`). An affordable row's money columns are below.
- **`pools`**: `{ n: 0 }` until the money system's `create` fills it with `MoneyPools` (the balance
  pools and every row's bookings, [world-funding.md](world-funding.md)). Between steps a pool or
  programme is named by its id, never an index.
- **`steps`** (`MoneySteps`): each affordable row's dated money steps, written as the events are sent;
  no rule reads it ([world-score.md](world-score.md), the card's funding).

`createWorld(statics, timeline, seed, out)` makes month 0 under `timeline.frameAt(1)` and sends the
events already true at the dataset date (`'start'`, then each `'enter'`, with their past days).
`Statics` (`staticsOf(input)`) is what no policy changes: the parcel ids and their rank, the
recorded projects, `districtMaxStories`, and `localProgram`, the dataset's own Local Program column
(`input.parcels.localProgram`, never a view's), which the density bonus's gate reads.

## The step

`step(world, due, statics, timeline, seed, out)` steps month `world.month + 1`, reading frames up
to that month only (it asserts `readyThrough() >= month`). Systems, in order (rule 16):

1. **Policy**, when `frame.id !== world.frame`: replan free lots (below), re-anchor every live
   row whose stage speed changed (rule 12), except an affordable row waiting at its permit.
2. `moneyIn`: the month's arrivals to balance pools.
3. **Stages due** this month, in row order; each chain is followed to the month's end (rule 14).
   Then `cars.step`.
4. **Lots due** (taken plus those system 3 freed), in `statics.rank` order: those whose ordinary
   start falls this month are set aside; the rest are planned again.
5. The money system's `month` ([finance-engine.md](finance-engine.md), The month): the only place
   `startAffordable` and `release` may be called.
6. **Starts**: each lot set aside that nothing started on this month starts, its chain followed to
   the month's end.

Then `world.month += 1`, `world.frame = frame.id`. Without a money system, or in a month whose
`frame.finance` is null, systems 2 and 5 and every money hook call are skipped.

At a start the route shares (`newCalibration`), Local Program (`frame.view.parcels.localProgram`)
and the building come from the frame of the model month holding the lot-month's first day, not the
start day's. Stage outcomes and lengths are drawn on the step's frame: `newCalibration` for a
project not filed at the dataset date, `calibration` otherwise.

**The building** (building-choice, [building-choice.md](building-choice.md)). A start chooses one of
the lot's options (`SimInput.options`, options.bin): the view's envelope allows the row's prefix up
to `envelopeStories` (`allowedCount`), their homes are clipped by the view's cap (`fzpCap`), and
the choice row is built for the cost step of that frame (`frame.choiceStep`, else the step at the
dataset date) against the homes there now (0 once the lot is demolished in the run). `u = drawOn(stream, P.SIZE, 0)` picks the
option (`pickOption`); none gaining a home makes the lot `LOT_DONE`. The row records the option's
index in the lot's row (`level`, a `Uint16Array`), its type (`btype`, `NO_BTYPE` 255 for rows with
no option), the cap (`optCap`), the envelope (`env`), and `top`, the most homes among the allowed
options; units and stories are the option's. An affordable start brings its option index in
`AffordableStart.f`.

**The density bonus** ([bonus.md](bonus.md)). With a bonus model and the gate open on the lot
(`bonusOpenOn`, on `Statics.localProgram`), an ordinary start draws `P.BONUS` (index 0 of the same
stream) after its size and may take a bonus option (`pickBonus`); an affordable start brings an
option above the limit, and `startAffordable` sets its bonus columns as an ordinary bonus start's. A bonus row holds the envelope's cap and
physical stories as its resize ceilings (`optCap`, `env`), and four bonus columns: `bonusBase`
(the most homes an in-limit option holds after the cap), `withinUnits` and `withinStories` (the
in-limit option the same draw picks) and `limitStories` (the lot's limit at the start). Every other
row holds 0 there; `bonusOf` (`columns.ts`) reads them into the schedule's `bonus`.

**Revisions** of a simulated row keep the ratio draw: units = clamp(round(ratio × units),
existing + 1, the most homes among the allowed options of the row's type), and the row moves to the
same-type option with the fewest homes that holds them (`level`), stories following it. Pipeline
rows revise within their `yieldCap` and `envelope`, which `bonusCapsOf` raises to a bonus
envelope's for a recorded row that takes the bonus ([bonus.md](bonus.md)).

**Durations by height** (`heightMultiplier`, `stage.ts`). `enterStage` multiplies the time still to
run of a `permitIssued` or `construction` stage (the drawn length less the days already spent) by
the band multiplier of the row's latest stories, on the `heightTime` step in force on the stage
entry. Rows with unknown stories (NaN), other stages and a calibration without `heightTime` get 1.

Pipeline phases filed after the dataset date take their caps and existing homes from month 1's view
(`world.ts:228`, `pipeline.ts:395-404`), not the view in force when they file; dated regimes reach
only simulated projects.

**Speed.** A stage's scale is `speed` times each `speedNew` entry that reaches the project, clamped
to `[MIN_SCALE, MAX_SCALE]` (`stage.ts` `speedOf`). An entry reaches it when its filing day is
`>= from`, or it has not filed. Masters and phases count as filed before the dataset date, so
`speedNew` reaches only simulated starts and pipeline rows still at `preApplication` on `asOf`.

At a speed change on day `c` (`stage.ts` `reanchor`), `used += (c - anchor) / old speed` and the
new leave is `c + floor(new speed * (length - used))`, clamped to `c`. The clamp never binds in
exact arithmetic; it guards against rounding: `used` can round one ulp past `length`, the leave
would fall in the month before, already taken, and the row would be lost.

**Derived frames and their limits.** A frame built from a compiled one (the parking view,
`cars/parking.ts`) shares its base's attribution
(`copyAttribution`, `policy/limits.ts`), so `limitsAt` answers on it as on the base. A frame with
no compile behind it (a test's hand-built frame, a measurement script's) has none
(`hasAttribution` false), and `limitsAt` throws on it; `bonusOpenOn` does not call it there and
treats the plan as owning every limit, so the gate closes on a Local Program lot.

## A free lot's start

Nothing is accumulated or stored (rule 6). `ordinaryStart` (`rates.ts`) evaluates `piecewiseMonth`
over the start rates of the frames the lot has lived through since it became free (month by month
from `timeline.changes()`, up to the month being stepped), the last continuing without end, against
the lot's `INIT` threshold on attempt k. A lot with no chance under every frame it reads is not
planned.

A start's odds read the view's initiation logits at the frame's odds step (`oddsStepOf`: `oddsStep`,
the step in force `initiation.valueLagMonths` before the month, where it differs, else
`choiceStep`; `logitsAt`). The compiler sets both from the month's first day, and a frame without
either reads `pre.logit`, the step at the dataset date. Sizes and prices read `choiceStep`.

A frame change in month m replans (rule 7): the lots in `timeline.touched(m)`; every free lot when
`touched(m)` is null or `market`, `choiceStep` or the odds step changed. Money never replans every
free lot: under `withMoney` a frame change replans what it replans with no money in force. The
whole-city replan is the costly month
(see Cost). Live rows whose speed changed are re-anchored on the month's first day.

## The due list

`Due { take, put, drop }`; the implementation is `DueList` (`due.ts`). An entity is a lot (its
statics row) or a project (`-1 - row`); `take(m)` returns ascending and forgets; `put` refuses a
month before 1. The due list is not part of the world. `DueList` keeps each entity's month in a
typed array (lots by lot, projects by row; 0 = none) and each month's entities in a growable
`Int32Array` bucket. Moving or dropping an entity leaves its old bucket entry behind; `take` keeps
only the entries still due that month.

- `planDue(world, statics, timeline, seed, through)` works out from scratch what is due in months
  `world.month + 1 .. through`, reading frames up to `world.month + 1`. Nothing is put past
  `through`: when the runner extends the window it calls `planDue` again. A carried list and one
  rebuilt at any month give the same events (rule 20).
- **Skip shortcut.** A lot with no row whose `INIT` draw is above
  `skipBound(statics, timeline, month, through)` starts after `through` and is not planned. Used by
  `planDue`, and by system 1's whole-city replan only when the due list is a `DueList` (it knows
  its `through`). `skipBound` is memoised per (timeline, statics, last change `<= month`,
  `through`). `planDueWith(…, { skip })` turns it off for tests.

## Readers

`scheduleAt(world, statics, row, day)` and `masterAt(…)` (`read.ts`) give a row as its
`Schedule` or `Master`, as seen on `day`: nothing dated after `day`, `end.kind` `'open'` until it
ends. A phase row read before its filing day gives null from both. `funding` comes from an
affordable row's money columns.

`scheduleAt` sets `inFlight: true` on every row that runs on `calibration` (pipeline rows filed at
the dataset date, and phases) and never sets `regime`.

## Affordable rows

An affordable row is a row whose `fin` is not `FIN_NONE` (E1). It exists only in a money world: made
and stepped under `withMoney` with a money system, on a timeline whose frames have finance. In any
other world a recorded project with `affordable` and an affordable phase load and run as market rows
with `fin` `FIN_NONE`, so no row waits where nothing can release it.

| Column         | What                                                                                                   |
| -------------- | ------------------------------------------------------------------------------------------------------ |
| `backing`      | `BACKING_CITY` or `BACKING_OWN`; `BACKING_NONE` on a market row                                        |
| `fin`          | `FIN_SEEKING`, `FIN_COMMITTED`, `FIN_AWARDED`, `FIN_BUILDING` ([finance-engine.md](finance-engine.md)) |
| `ready`        | the day it first held its land-use approvals; `NO_DAY` before                                          |
| `awarded`      | its bond and credit award's day; `closing` the earliest day it may enter construction                  |
| `applied`      | its first bond and credit application's day                                                            |
| `lost`         | bond and credit rounds lost, at most 255                                                               |
| `held`, `paid` | City dollars committed and not yet spent; City dollars already paid (site, predevelopment)             |
| `committedOn`  | the day the City committed its gap                                                                     |

- **Made** when its site is secured, at its first stage, with `FIN_SEEKING`; its lot is held from
  that day. `startAffordable(lot, day, start)` begins one: it throws unless the lot has no row or is
  free and `day` falls in this month, and takes the option, homes and stories its caller got from
  `affordableBuilding` or `affordableUpTo` (`affordable.ts`): the lot's options under the month's
  view at the month's cost step, the bonus envelope's where the bonus opens the lot. It never exits
  and is never revised: `certain` 1, rule `RULE_NONE`.
- **Ready** on the day it first enters its pathway's ready stage (entitled, or permitFiled with no
  entitled stage); a phase on its filing day; a row loaded at or past it on the dataset date. The
  world sends `'ready'` just after the `'enter'` that made it ready, and with `createWorld`'s opening
  events for a row loaded ready.
- **The wait at its permit.** An affordable row at `permitIssued` draws no stage time there and is on
  no due list (`waitsForMoney`): its time from permit to construction is its wait for money. A change
  of speed does not move it.
- **`release(row, day)`** sets `FIN_BUILDING` and sends the `'enter'` of construction on `day`, then
  follows the row to the month's end. It throws unless the row is affordable, at `permitIssued` with
  its permit issued on or before `day`, `FIN_AWARDED`, and `day` is in this month and no earlier than
  its `closing`.
- **Loading.** A recorded project with `affordable` loads with these columns from the dataset: `held`
  its `cityCommitted`, `paid` its `cityPaid`, `awarded` and `applied` its `bondAward`, `lost` its
  `lost`, `fin` from these; a row loaded `FIN_COMMITTED` has `committedOn` the dataset date. A row
  loaded in construction is `FIN_BUILDING` and keeps `closing` at `NO_DAY`; every row the run
  releases has a closing day, so `NO_DAY` there marks construction begun before the dataset date.
- An affordable row on the streamlined pathway reads `calibration.affordable.transitions` for each
  stage that has a table and the market's otherwise; a recorded row on another pathway reads the
  market's tables.
- **Phase gaps.** On a site with no schedule, the days from an affordable phase to the next
  affordable one are drawn from `affordable.phaseGap.days`, evenly, on the draw a phase gap uses;
  every other gap is the market's.

**Demolition at a phase.** The existing homes a phase takes off net homes when it enters
construction are its `demolishes` where the dataset gives one (the homes its site's plan stages for
it), and the existing homes on its lots where it gives none. This holds in every world, with money or
without, and for a phase that is not affordable ([affordable-records.md](affordable-records.md),
Multi-phase sites).

## The money hook

`withMoney(money, cars?)` returns `{ createWorld, step, planDue }` with `money: MoneySystem` plugged
in; with `money` null, the world with no public money. `index.ts` exports `withMoney(null)`'s. Calls
(E2; `world.ts`, `types.ts`):

| Method           | When                                                                                                                                                           |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `create`         | End of `createWorld`, with `frameAt(1)` and `createWorld`'s sink, when that frame has finance: the pools and the recorded commitments and awards (`initPools`) |
| `moneyIn`        | System 2: the month's arrivals (`arrive`)                                                                                                                      |
| `onProjectEvent` | Just after each event of an affordable row is sent, by systems 3, 5 and 6, its `'start'` included (`moneyOnEvent`)                                             |
| `month`          | System 5, every month                                                                                                                                          |

A timeline's frames have finance in every month or in none; with none no hook is called, no pool
exists and no row is affordable. `startAffordable` and `release` may be called only from `month`, not
from a hook it calls into; elsewhere they throw. `StepCtx.due` is guarded: hooks cannot `take`, nor
`put` into a month already taken. `createWorld` writes one `STEP_LOADED` entry in `World.steps` per
affordable row after `create`, and `step` writes one per `'round'`, `'committed'` and `'award'` just
after it is sent. `structuredClone(world)` is a full copy, and a restored world steps identically.

## The car hook

The subsystem as a whole: [cars.md](cars.md).

`withMoney(money, cars)` also plugs in a `CarSystem` (`types.ts`; `world/cars/`, built by
`createCarSystem(data, model)`; for a loaded dataset by `carSystemOf(loaded, { off })` in
`world/cars/dataset.ts`, which the timeline host's `loadDataset` calls once per load). `createWorld` ends with `cars.create` (after
`money.create`); `step` wraps `out` once at its top, so every event of systems 1 to 6 reaches
`cars.onEvent` just after it is sent, and runs `cars.step` between systems 3 and 4 every month, with
money or without. Both `step` and `planDue` lay `cars.timelineOf` over the base timeline, so a
rebuilt plan reads what the world steps under (rule 20).

**Parking into start odds** (`world/cars/parking.ts`, owner rulings R1 and R2). The spaces table
is refreshed once in a refresh month (month 13, 25, …), at the first thing that reads it: a start
in system 3 or the car step, so every start of the month reads one table. Each refresh compares a
zone's predicted spaces per new market home with month 0's in whole steps of `SPACES_STEP` (0.01)
and, where the step count moved, records an entry `(zone, month + 1, delta)` in `CarColumns.shift*`.
`timelineOf` is then `parkingTimeline(base, …)`: from an entry's month on, the frame is the base
frame with `parking`, a `ParkingShift` (`policy/frame.ts`), and an id of its own. A lot's shift is
`lotShift`: `signedOddsShift(-delta × cost per space)` of the parking type of the prototype of the
lot's most likely option (the argmax of its choice row at the frame's cost step), on the frame's slope (`finance.slope`, else
`calibration.market.slope.perCostShare`). Entry months are frame changes: system 1 replans the
changed zones' lots (`touched`; the union with the base's when both change in one month): a month
whose frame differs from the month before only in `parking` replans only those lots and calls no
whole-city `skipBound`. `ordinaryStart`, `eachFreeLot` and a sponsor's own lot draw read a parked
frame lot by lot through `rateOf`; `skipBound` builds its
arrays through `startRates(view, market, parking)` and drops them. Every price is unchanged. With `costPerSpace` null or `{ link: false }` there are no entries and `timelineOf`
returns its argument: every event equals the run without cars (`cars.property.spec.ts`,
`parking.property.spec.ts`).

Memory: a parking state is per zone only (each zone's steps, the zones changed, a zones ×
prototypes table per slope): O(zones × refreshes) per world, asserted in `parking.property.spec.ts`.
Rates of a zone with a shift are memoised per (the view's logits at the cost step, market, zone key) over the zone's lots,
shared across worlds, and cleared when the memo holds 8 times the city's lots. `skipBound` keeps
only its two latest bounds per (timeline, statics).

## Tests

All colocated in `src/lib/sim/world/`. Server project (signoff) unless noted.

- **Properties**: `frames.property.spec.ts` (speed and zoning changes), `due.property.spec.ts`
  (carried vs rebuilt list, window extension, `structuredClone` copies, skip shortcut, no frame
  past `readyThrough`), `order.property.spec.ts` (event order, rule 2's lot-table permutation),
  `world.money.spec.ts` and `world.wait.spec.ts` (the hook with a money system, the wait at the
  permit, `release`), `affordable.spec.ts`, `pipeline.affordable.spec.ts`, `steps.spec.ts`,
  `determinism.lint.spec.ts` (the ESLint rule covers the folder).
- **Node/browser golden**: `world.golden.test.ts` (server) and `world.golden.svelte.spec.ts`
  (client) both run `world.golden.shared.ts` against `fixtures/world-events-mini-seed1.json`.
  Regenerate deliberately, never from signoff:
  `env -C <worktree> node_modules/.bin/tsx src/lib/sim/world/fixtures/build-world-golden.ts`. A
  changed golden is an engine change to review.
- **Live city**: `SFH_WORLD_LIVE=<dataset dir>` (a directory with `manifest.json` and
  `scenarios/fzp/*`); without it, the newest non-`fixture-N` directory under `pipeline/out/`. With
  neither, the live blocks skip.
- Helpers: `test/cities.node.ts` (bench, fixture, live inputs; Node only), `test/timeline.ts`
  (hand-built timelines, `oldInputOf`), `test/run.ts` (`runWorld`, `Recorder`, `readAll`),
  `test/mini.ts`, `test/same.node.ts` (`expectEqual`: `toEqual` with Node's native deep
  comparison first; Node only).
- Whole-city loops collect mismatches and assert once (`expect({ count, first })`), and big
  comparisons use `expectEqual`: a per-item `expect`, or `toEqual` over a world's typed columns,
  is most of such a test's time.

## Cost

`world.bench.spec.ts`, perf project
(`npx chreode run -- npx vitest --run --project perf src/lib/sim/world/world.bench.spec.ts`; take the measurement
lock). Bar: 48 worlds stepping one month on the bench city without money, median at most 3 ms over
months 25 to 120. The timeline has a market change at month 72; that month replans every free lot
of every world and is printed apart. The asserted median excludes it by design: the bar is for an
ordinary month. The bench also prints the one-frame median and, with a live city, `createWorld`
plus `planDue` through month 480 for one world and one live month for 48 worlds (no bars).

Beside `main`'s under the money system, 2026-12-04, 48 worlds median (bar 3 ms): 3.175 ms on this tree, 3.005 ms on `main` 50601298, 3.073 ms on `main` bfa1440b. All three miss the bar; the miss is `main`'s (ensemble-runner.md, Speed waiver).

Measured 2026-11-13, quiet (measurement lock held), two runs each. The bench's 48 worlds are its own set; the simulation runs one world per side.

| Case                                     | Before (Task 13)   | After (Task 14)     |
| ---------------------------------------- | ------------------ | ------------------- |
| Bar case, median / p90                   | 8.3–8.4 / 9.4–9.7  | 2.6 / 2.9–3.3 ms    |
| One frame, median / p90                  | 7.2–7.4 / 7.8–8.6  | 2.1–2.2 / 2.6–2.7   |
| Market-change month 72 (48 worlds)       | 650–654 ms         | 254–257 ms          |
| Live `createWorld` + `planDue` to 480    | 6.0–6.2 ms         | 2.6 ms              |
| Live, 48 worlds, one month, median / p90 | (not printed then) | 0.35 / 0.43–0.45 ms |

The live rows use dataset 2026-11-10-6ee5a23d. The bar case bundled with esbuild and run in plain
Node gives a median of 2.50 ms (p90 3.0 ms, month 72 252 ms): the tests now pay almost nothing for
the Vite module runner. That runner turns every use of an imported name into a getter call, which
cost about a third of a month's step; each hot module of the folder (`world.ts`, `pipeline.ts`,
`stage.ts`, `rates.ts`, `due.ts`, `holds.ts`, `columns.ts`, `months.ts`) imports modules as
namespaces and binds the names it uses once, at the top. Keep that pattern when adding a value
import to them. The change month is the whole-city replan of rule 7: every free lot's `INIT` draw is
checked against the skip bound, and the ordinary clock is read for the lots that pass.
