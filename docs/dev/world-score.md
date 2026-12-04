# Scores from the step engine

The score numbers for the simulation, read from the step engine's world events: a per-world series by calendar month, chunks for the plan's world against its twin, the page's `TimelineView`, and the project card. Design: `docs/superpowers/specs/` (world-score; rule numbers are its rules) and S1 of `docs/superpowers/specs/2026-11-29-contracts-design.html`. Pure TypeScript, worker-safe. Policy frames come from [policy-timeline.md](policy-timeline.md); the money figures' definitions are in [finance-score.md](finance-score.md).

## Files

| Where                                     | What                                                                                        |
| ----------------------------------------- | ------------------------------------------------------------------------------------------- |
| `src/lib/sim/world/score/types.ts`        | `WorldSeries`, `WorldSeriesData`, `SeriesChunk`, `ScoreStatics`, `TimelineView`, `CardDeps` |
| `src/lib/sim/world/score/series.ts`       | `createWorldSeries(statics, from?)`, `extrasOf`                                             |
| `src/lib/sim/world/score/statics.ts`      | `scoreStaticsOf`, `horizonOf`, `finalTable`, `planFinanceOf`                                |
| `src/lib/sim/world/score/chunk.ts`        | `chunkOf(plan, twin, money, from, through)`                                                 |
| `src/lib/sim/world/score/view.ts`         | `viewOf`, `chunksBefore`                                                                    |
| `src/lib/sim/world/score/card.ts`         | `cardAt(world, statics, frame, deps, parcelId, day, projectId?)`                            |
| `src/lib/sim/world/score/card-funding.ts` | `cardFundingOf`: an affordable row's money on the card's day                                |
| `src/lib/sim/world/score/test/`           | `feed.ts`: `feedWorld`, `feedFunded`, `testStatics`, `timelineStatics` for the specs        |

## Feeding a series

`series.add(event, world, statics)` takes each `WorldEvent`; `series.stepped(month)` is called after each model month's events, in order (`month` must be the last plus one). Three feeds give the same series, tested against each other and against `shownSeries`:

- `live`: events added inside the step's sink.
- `buffered`: each step's events added after the step.
- `after`: every event added against the final world, month by month.

Creation events (the `'start'` of every row, each `'enter'`, and `'ready'` for a row loaded ready) are emitted inside `createWorld`, before it returns. Add them after it returns, then feed the steps. A row needs its `'start'` before any other event (`known` throws).

The series keeps its own per-row state (stage, open span start, units, entitled day, a master's pending and filed phases, whether the row is waiting or in the City's pipeline), so it never reads rows back from the world: a restored series needs only its `WorldSeriesData`. `'award'` records the row's award day (for tiers) and takes it out of `waiting`; `'ready'` puts an affordable row in `waiting`; `'round'` counts an application, and a win, for its pool in the calendar month of its day; `'committed'` files nothing.

## Calendar months

`ScoreStatics.months[i]` is the first day of calendar month i, from the dataset date's month. `lastIndex` is the last calendar month whose last day is at or before the last day of model month `windowMonths`. Every delta files into the calendar month holding its day (days before the first month go to month 0; days after the horizon are dropped). The events of loading file into the dataset date's own month, whatever day of that month the date is.

Calendar month i is final once the model month holding its last day has been stepped, and never before the world's first step: `finalTable[i]` is that model month, at least 1. On a dataset dated a month's last day that month is final after the first step, not at creation. `finalThrough()` is the last final month. `rows(from, through)` needs `0 <= from <= through <= finalThrough()` (`RangeError` otherwise) and sums prefixes lazily.

The final-month guard: an event that would change a final month throws, naming the row, the event and the month. An event's deltas apply only after all pass, so a throwing event files nothing; its per-row state may have moved, and a series that threw is not used again.

## `data()` and restore

`data()` returns a `WorldSeriesData` copy (typed arrays, `structuredClone`-safe); `createWorldSeries(statics, data)` copies it back, checking `version` (7) and the array length against the statics; another version is rejected. The restored series then gives the same chunks as one that never stopped. Per-row columns are indexed by the world's project row.

## Chunks

`chunkOf(plan, twin, money, from, through)` takes the plan's world series and its twin's (same seed, base policy), both final through `through`. Per calendar month it gives:

- `rows`: the plan world's own `MonthRow`s, `inProgress` stages included.
- `planEffect`: the plan's `entitledNew` and `completedNetNew` minus the twin's, month by month.
- `money`, `tiers`: the plan world's, with a `money` feed (rule 9); null without one. Each round pool's money row carries the month's `applications` and `awards`.
- `cars`: the plan world's cars by calendar month (`CarRow`: households, cars, carless, `spacesPerHome` (null when no project started), cars per household by zone); null when the series was never given a snapshot. `stepped(month, cars?)` files a `CarSnapshot` in the calendar month holding model month `month`'s last day (a later model month in the same calendar month overwrites it); a calendar month no model month ends in carries the previous one (zeros before the first). `created(cars)`, before any `stepped`, files the world's car state at creation (model month 0) in the calendar month holding the dataset date, so today's month has today's households; the timeline host feeds it for the plan world only. `TimelineView.cars` (`CarsView`) joins the chunks with `perHousehold = cars / households`; chunks that mix null and non-null `cars` throw.
- `waiting`: the homes of affordable rows ready and not yet awarded at each calendar month's end; `pipeline`: the homes of City-backed rows started and not yet in construction. Both from the plan world with a `money` feed; null without one. Neither reads `cars`, and `chunksBefore` trims all three.

It throws for a month not final.

## Tiers

With finance in the window (month 1's frame or a change up to `windowMonths` has `finance`), `scoreStaticsOf` sets `tierBaseline = tierBaselineOf(rhna)` and builds a tier table: for each model month 1..`windowMonths`, the `tierContext` of that month's programme definitions (one per distinct finance state; null in a month without finance). Without finance `tierBaseline` is null and the series files no tiers.

The series files tiers as `tierSeries` does (rule 2): `-existing` from `aboveModerate` at a construction start after `asOf`; at completion, `tiersOf(scheduleAt(world, statics, row, day))`. A funded row is split by the programme definitions in force in the month of its award, not of its completion: the series records each row's `'award'` day (`WorldSeriesData.award`, so restore keeps it). A bond award comes before construction, so its month is known at completion. A row loaded in construction with an award on record was awarded before the dataset date. A row that completes funded with no award filed is set `UNAWARDED` when its step is `stepped` and counted (`extrasOf(series).unawarded()`): a feed bug, its tiers filed by the completion month's definitions. Every funded world files tiers; each month's five tiers sum to that world's `completedNet`. Chunks carry the plan world's.

Runner rule: pass `createWorldSeries` the very `ScoreStatics` object `scoreStaticsOf` returned. The tier table lives in a module-private `WeakMap` keyed by that object, so a copy (a `structuredClone`, a spread) of a ScoreStatics with finance throws `world-score: ScoreStatics without its tier context; pass the object scoreStaticsOf returned`. A worker that receives ScoreStatics by message calls `scoreStaticsOf` itself. `viewOf` never reads the table, so the page may build the view from a copy.

## Money

`viewOf` gives `money` as `TimelineScore['money']` for the plan's world (rule 12), with every series cut at `filledThrough`. `owed` is each debt pool's `received[filledThrough]` with `debtService(principal, debt).total`. `money` is null when a chunk has none.

`MoneyView` adds `perFundedHome: { all, city }`, read at `filledThrough`, and `perFundedHomeByMonth: { all: (number | null)[]; city: (number | null)[] }`, entry i the figure read at calendar month i (`perFundedHome(money, i, scope)`, [finance-score.md](finance-score.md)), so a partial view (`chunksBefore`) gives the prefix and entry `filledThrough` equals the scalar. They are plain arrays, so the view stays structured-cloneable. Each pool's series carries `round`, and a round pool's `applications` and `awards` by month.

`limits` and `debts` live in `ScoreStatics` as plain data, both null without finance. `scoreStaticsOf` gives `limits = limitStatements(addedBorrowing(planFinanceOf(timeline, asOf, W), input.finance.pools, asOf, horizonOf(s)))`, so they are seed-free, independent of any ledger and fixed as the forecast fills. `planFinanceOf` turns each month's pool definition into one-off inflows and sets `off` to the days a frame drops them, so it counts exactly the frames' arrivals. A pool's label, kind and debt terms are month W's definition, a decided simplification. `debts` lists each debt pool's terms from that same definition.

`viewOf` and `chunksBefore` read only the chunks and the plain fields of `ScoreStatics`, never the tier `WeakMap`. They therefore run on a copy (a `structuredClone` posted to the page), and give the same view as on the original.

## Homes waiting and the City's pipeline

`Extras.waiting(world, from, through)` and `Extras.pipeline(from, through)` (`series.ts`) give, for final calendar months `from..through`, the homes in each at the month's end, from the series' own per-row state: a row enters `waiting` at its `'ready'` (or loaded ready), leaves at its `'award'`, and is never in it in or past construction; a City-backed row is in `pipeline` from its start until it enters construction. A row's current homes count, so a revision moves them and leaving takes them all. `world` is not read. `Extras.rounds(from, through)` gives each round pool's applications and awards by calendar month.

## The view

`viewOf(chunks, statics)` joins contiguous chunks into a `TimelineView` (it throws on a gap, an overlap or a late first chunk). `rows` and `planEffect` are the chunks' rows joined. `targets` from `targetsOf` over `rows`. Every series has `filledThrough + 1` entries.

`waitingMoney` and `pipelineMoney` join the chunks' `waiting` and `pipeline`. Each is null whenever the view's `money` is null, and also when any chunk lacks it (absent or null); otherwise it has `filledThrough + 1` entries.

`chunksBefore(chunks, k)` keeps the months before `k`: whole chunks kept, the one straddling `k` trimmed (its `waiting` and `pipeline` with the rest), none from `k` on. A refill (the plan changed from month k) keeps `chunksBefore(chunks, k)` and computes new chunks from `k`.

## `cardAt`

The plan world's answer to `parcelSummary`: the lot's record, envelope and limits under `frame`, then the project chosen on `day` with its card (`chooseProject` and `projectCard`) and the frame's stage tables for its cohort (`lookupsAt(frame)`).

`CardDeps` the host builds:

| Field                                         | What                                                                                                                                                                                                    |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `qualityRules`, `building`, `logOnce`         | as `CardCtx`                                                                                                                                                                                            |
| `record(parcelId)`                            | neighborhood, land use, eligible, underwater, existing units; `null` throws, so check it first                                                                                                          |
| `buildable(parcelId, allowed, existingUnits)` | stories the lot can build under `allowed`: the host's typology generate call (`g\|<id>\|<allowed>` memo), else `lotBuildableStories`; `null` where neither builds, passed through to `limits.buildable` |

The card copies a simulated schedule's `kind` and `bonus` (`within`), and a pipeline
project's recorded `sizes` (a phase shows none: its sizes are its master's) (`projectCard`,
`score/project-card.ts`). From them `sizeChangeLines` (`src/lib/fzp/card.ts`) gives the card's
upsized, re-filed and resized lines, on every day the card shows ([bonus.md](bonus.md), "The
card's lines").

**The card's funding** (`cardFundingOf`, S1): for an affordable row, `backing` (`city` or `own`), the programmes, `standing`, `lost` and dated `steps`; null for a market row. A card is built from the plan's world as it stands, which may be years past the card's day, so it reads only what the world keeps dated: the row's start, `ready`, `committedOn` and `awarded` days, its construction day, and `World.steps` (one `STEP_LOADED` entry per row loaded from the dataset, then one per `'round'`, `'committed'` and `'award'`, each with the row's `programmes` and `lost` just after it). A row's programmes and lost on a day are those of its last entry on or before it. `standing` on the card's day is `awarded` from the bond award on; else `building` once in or past construction (a recorded row loaded in construction with no bond award on record: its money closed before the dataset date); else `applied` once it has lost a bond round; else `committed` while the City's gap is committed; else `ready` once ready; else `site`. A State housing round changes no standing. The page's line reads the backing, the programmes and the standing ([sim-funding.md](sim-funding.md)).

The lot-limits line comes from `limitsOf(frame, parcelId)` (owner and protection from the frame's attribution; a protected lot reads FZP with nothing buildable). So `frame` must be `timeline.frameAt(max(1, monthOfDay(asOf, day)))` of a compiled timeline: a hand-built frame throws for an eligible lot. The `SimInput` the card reads is memoised per statics and per frame object, with `newScale` from `policy/lookups`.

## Money worlds

What money and tiers read, from the money system ([world-funding.md](world-funding.md)). Paths under `src/lib/sim/`.

- **Ledger.** `StepSink.ledger?(e)` gets a `LedgerEvent` (`world/types.ts`): `{ day, pool, programme, kind, dollars }`, kind `in | commit | spend | repay | loss | release`. No project row. `createWorld` sends `initPools`' events, dated the dataset date, to the sink it was given; a month whose frame has `finance` null calls no hook. So the plan world's ledger is the creation's events, then every step's, in order. Days do not ascend within a month (system order); `poolSeries` takes the ledger as is.
- **Row columns** (`world/types.ts`): `funded` (1 from the bond award), `kind` (1 on an affordable row), `fin`, `backing`, `ready`, `awarded`, `closing`, `applied`, `lost`, `held`, `paid`, `committedOn`, `granted`, `lent`, `guaranteed` (project dollars) and `programmes` (ids joined with `,`). A simulated row's units and stories are its chosen option's ([building-choice.md](building-choice.md)); a bonus row also holds the bonus columns `bonusOf` reads into `Schedule.bonus` ([world-core.md](world-core.md)). `scheduleAt` reads the money columns into `Schedule.funding`.
- **Pools**: `MoneyPools` through `moneyOf(world)`: one row per balance pool and the bookings ([world-funding.md](world-funding.md), The columns).
- **`FinanceFrame`**: `timeline.frameAt(m).finance`, null without money. `scoreStaticsOf` builds the tier table from it (see Tiers).
- **Building one in a test**: `fixtures/money-mini.ts` and `money/test/` for hand-built money worlds; `withMoney(createMoneySystem())` for your own feed.

## Timing

Bench `synthCity`, quiet machine, lock held, 2026-11-13. Unfunded, 96 worlds: median 0.728 ms, p90 0.897 ms per month (bar 1 ms, read at the median). `chunk.perf.spec.ts` labels a run quiet only with `SFH_PERF_QUIET=1`: set it when holding the lock. `npm run test:perf`, not in signoff. Money worlds under rounds: the funded world-month's bars and figures are in [world-funding.md](world-funding.md) (Cost).

`viewOf` (`view.perf.spec.ts`, no bar): bench `synthCity`, 4 worlds with money, a full 480-month window in 480 one-month chunks, 1000 calls, quiet machine, lock held, 2026-11-14: median 0.208 ms, p90 0.324 ms per call.

## Known gaps

- `perFundedHome` uses the plan world's money, not the plan effect (ruled 2026-11-13).
- Read awards by project row and day, never by an event's position among a row's stage events.
