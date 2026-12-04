# Finance score

Homes by income tier and public money in the results: `TimelineScore.tiers` (on every shown run)
and `TimelineScore.money` (on a shown run whose input has `finance` with a pool), and the helpers a
page calls on them. This page covers how a completed home gets a tier, the tier series and the
baseline, the ledger series and their identities, funded homes, homes waiting and the City's
pipeline, applications and awards by round programme, public money per funded home, repayment owed,
the legal-limit statements, the first ten years, the sources and the budget. Design:
`docs/superpowers/specs/2026-11-09-finance-score-design.md` and S1 of
`docs/superpowers/specs/2026-11-29-contracts-design.html`. The ledger comes from the engine
([world-funding.md](world-funding.md)); the prices, `inclusionaryUnits` and the limit statements from
the finance model ([finance-model.md](finance-model.md)); the baseline pools and `byTier` from the
dataset ([finance-data.md](finance-data.md)).

Code, all in `src/lib/sim/world/score/finance.ts` unless noted:

| Export                                                 | Holds                                                                                               |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| `tierContext`, `TierCtx`                               | a run's context, built once per loaded input                                                        |
| `tiersOf`, `splitByShares`, `allocatePhases`           | one schedule's final units by tier; the rounding rule; the phase allocation                         |
| `tierBaselineOf`, `tierBaselineLabel`, `TIER_SOURCES`  | the baseline by tier, its label, the page's Sources                                                 |
| `poolSeries`, `addedBorrowing`                         | the seven series per pool, the borrowing the policy adds                                            |
| `cityOf`, `perFundedHome`, `owedAt`, `CITY_POOL_KINDS` | the derived figures, pure functions of the posted `money`                                           |
| `MONEY_SOURCES`                                        | the page's Sources under "Money details"                                                            |
| `src/lib/sim/world/score/money.ts`                     | `moneyRowsOf`: the world's ledger rows for the money series                                         |
| `src/lib/sim/world/score/test/oracles.ts`              | `tierSeries`, `moneyOf`, `shownSeries`: whole-history folds the score specs compare the chunks with |

`LedgerEvent` is declared in `src/lib/sim/world/types.ts` and re-exported from `finance.ts`
rather than declared again: the two are the identical type.

## How a completed home gets a tier

`tiersOf(sc, ctx)` splits a schedule's **final** units (the last revision: the homes counted are the
homes built) into a `TierUnits` whose five fields (`veryLow`, `low`, `moderate`, `aboveModerate`,
`unrecorded`) sum exactly to them. It is gross: existing homes are netted in the series, never
here. The cases, in this order:

1. **An affordable project**, simulated or recorded, whatever its origin: the homes go by the
   `tiers` of the programmes that pay it (`sc.funding.programmes`, those in force in its award month), each weighted
   by the grant-equivalent it pays. One paying programme has weight 1 and `fundBundle` is not called.
   Several are priced by `fundBundle` as an affordable project, whose price reads `AFFORDABLE` and no
   prototype, and the weight of programme `k` is its `grantEquivalent` over the bundle's. When every weight
   is 0 (every paying item a loan or guarantee that saves the project nothing), the programmes
   count equally: this is a tier 4 convention, named so in `TIER_SOURCES`. The shares are
   memoised in `ctx.weights` by the sorted ids. No `funding`, or no paying programmes, makes every
   home `unrecorded`; an id missing from `ctx.programmes` throws, because the ids come from the
   same input and a miss is a defect.
2. **Any other simulated project** (a private one, funded or not): `inclusionaryUnits(units)` of the
   finance model, the rest `aboveModerate`. A density-bonus project (`Schedule.bonus`) takes
   `inclusionaryUnits(min(units, bonus.base))`: the on-site affordable homes of its base, the most
   homes it could build within the limit; its other homes are above moderate (tier 4, invented, its
   own entry in `TIER_SOURCES`). The rates are held at their November 2026 level for the
   whole run and the tenure is rental (`ASSUMED_TENURE`), so the schedule's dates do not enter.
3. **A pipeline project** that is not an affordable project (a phase and an unenriched multi-phase
   row included):
   `unrecorded = min(affordableHomes, units)`, the rest `aboveModerate`. A null or absent
   `affordableHomes` counts as none: the homes are above moderate, because counting them as
   `unrecorded` would claim they are income-restricted and the record does not say that either.
   A recorded 0 is also none, but the Planning field is never blank in the source (53,747 zeros,
   945 positives on the 2026-10-17 lock), so a 0 may mean "not stated" rather than "none". A
   master's count is allocated over its phases in proportion to `phases[j].units`, by largest
   remainder, ties to the lower phase (`allocatePhases`; a phase's id is `<id>:phase:<j + 1>`); an
   unenriched multi-phase row takes its count whole.

**Worked example.** A 101-home affordable project is paid by programme `a` (grant-equivalent
600,000 a home; `tiers` very low 0.6, low 0.4) and `b` (200,000 a home; very low 0.2, low 0.5,
moderate 0.3). The weights are 0.75 and 0.25; the shares very low 0.5, low 0.425, moderate 0.075.
Exact homes 50.5, 42.925, 7.575; the floors 50, 42, 7 (99); the two homes left go to the largest
remainders, low (0.925) and moderate (0.575): 50 / 43 / 8 / 0 / 0, summing to 101. A tie: 3 homes,
two programmes of equal weight with `tiers` all very low and all low, exact 1.5 and 1.5; the home
left over goes to the earlier tier: 2 and 1.

**The rounding rule** (`splitByShares`): each field gets `floor(n × share + 1e-9)`; the homes left go
one each to the largest fractional remainders, remainders within 1e-9 a tie, ties to the earlier
field in the order above (`unrecorded` last). The 1e-9 is a floating-point tolerance, not a model
number.

**Existing homes** are netted against above moderate, in the series: the dataset carries counts of
existing homes, not their income restriction, and netting them against any other tier would be a
guess. So `aboveModerate` can be negative in a month, as `completedNet` can.

## The tier series and the baseline

The world's chunks hold the tier series (`score/chunk.ts`); the whole-history fold `tierSeries(schedules, ctx, asOf, horizon, months)` in `score/test/oracles.ts` is what the specs compare them with. Both have the month rules of `addNet`: at a construction start after `asOf`, `existingUnits` come off `aboveModerate`; at
completion `tiersOf` is added; both at `idx(day)` with no clamp. The five fields of month `i` sum
to `completedNet`: the equivalence, asserted by the tests and by the e2e case. Nothing is added for a master.

`unrecorded` homes belong to no tier's fraction. They count in the total (so in the RHNA total's
progress) and a page may show them as their own line; they are never spread over the tiers. The
four tier fractions, weighted by their targets, sum to less than the total's progress by
`(baseline.unrecorded + completed[i].unrecorded) / 82,069`.

There are no comparison-world tiers: the "vs FZP" comparison stays on the total.

**The baseline.** `tierBaselineOf(rhnaCompletedNet)` passes `rhnaCompletedNet.byTier` through (all
zeros when a file has none). It is net completions since 30 June 2022 from the housing-production
records, and `tierBaselineLabel(since)` says so: "completed since 30 June 2022 (net)". It will
not match the Budget Analyst's Exhibit D, which reports 9,581 homes of progress "as of 2025" where
this baseline is 8,709 on the live data: the two measure different things (Exhibit D's figures are,
by inference, the City's annual progress reports, which count permits). Exhibit D is not used as
data. Each tier's `fraction[i]` is `(baseline + completed[i]) / target.units`, uncapped, against
`RHNA_TIER_TARGETS` (82,069 in all), with the RHNA deadline.

## The ledger and its series

The plan world's ledger ([world-funding.md](world-funding.md), "The ledger protocol") feeds the
series. The events, one per programme of a project, `in` with `programme: null`:

| Moment                                | Event                                                       |
| ------------------------------------- | ----------------------------------------------------------- |
| The dataset date                      | `commit` of each recorded commitment and recorded award     |
| An inflow reaches a balance pool      | `in`                                                        |
| A site bought, a predevelopment loan  | `commit` and `spend` the same day                           |
| A round won, a City commitment        | `commit` of its grant, loan principal and guarantee reserve |
| A gap settled lower at the bond award | `release` of the held dollars above the City's new part     |
| It enters construction                | `spend` (the grant is paid, the loan principal goes out)    |
| It completes                          | `repay` (loan), `release` (guarantee reserve)               |

An affordable project never exits, so no `loss` is written under current law; the series keep the
kind for the instruments. An event is classed by the instrument of its `programme` in
`finance.programmes` (`poolSeries` throws on an unknown pool or programme: a defect). Only the order
of events within a day matters to the series, which are end-of-month sums.

Each pool gets seven series, one value per month at its end, in whole constant dollars, in
`finance.pools` order. With `C, R, S, P, L` the cumulative `commit`, `release`, `spend`, `repay`,
`loss` and a subscript for the instrument:

| Series       | Kind       | Definition                                        |
| ------------ | ---------- | ------------------------------------------------- |
| `received`   | cumulative | `in`                                              |
| `committed`  | stock      | `C - R - S`: committed, not yet spent or released |
| `out`        | stock      | `S_loan - P - L_loan`: loan principal outstanding |
| `spent`      | cumulative | `S_grant`: grants paid                            |
| `repaid`     | cumulative | `P`                                               |
| `lost`       | cumulative | `L_grant + L_loan + L_guarantee`: every `loss`    |
| `lostCredit` | cumulative | `L_loan + L_guarantee`                            |

A round pool's `received` is 0 throughout: it has no balance. Its `committed` and `spent` are its
awards' dollars, booked at the award and spent at construction as a grant's are. Each round pool also
carries `round: true` and, per calendar month, `applications` and `awards` (counts, not running
totals); a balance pool carries `round: false`.

**Identities**, asserted on every pool and month by the property tests:

- I1. `received`, `spent`, `repaid`, `lost` and `lostCredit` never decrease; `committed` and `out`
  are never negative.
- I2. `C = R + S + committed`.
- I3. `S_loan = out + repaid + L_loan`.
- I4. For every balance pool, `leverage x received - committed - spent - out - lostCredit >= 0`,
  except a City pool loaded below zero by the recorded commitments, which stays below until its
  arrivals bring it above ([finance-engine.md](finance-engine.md), Sources below zero at the start).
  For a round pool, `committed` equals awards less spent.
- I5. `lost = lostCredit + L_grant`, and `L_grant <= spent`.

## Funded homes

`fundedHomes[i]` sums `finalUnits - existingUnits` over every affordable row that completed by month
`i` and holds a bond and credit award with a closing day, counted at completion. A row loaded in
construction is not counted: its closing is `NO_DAY`, its public money was spent before the dataset
date and is in no ledger event.

**Money before the dataset date** (tier 4, the model's own). Money a recorded project took before the
dataset date is on its card and in no total: the ledger starts on the dataset date, and a project
already in construction is not among the funded homes. On `2026-12-04-fd00b53d`, 18 rows with 2,540
homes load in construction.

## Homes waiting and the City's pipeline

- `waiting[i]`: the homes of affordable rows ready and not yet awarded at the month's end. A row in or
  past construction is never in it; a sponsor's own row is, once ready.
- `pipeline[i]`: the City's pipeline, the homes of City-backed rows started and not yet in
  construction at the month's end. "Pipeline" has this one meaning in the money results: the site
  call's count and the record check's `pipelineHomes` are the same quantity.

`SeriesChunk.waiting` and `.pipeline` carry them, and `TimelineView.waitingMoney` and
`.pipelineMoney` ([world-score.md](world-score.md)).

## Public money per funded home

`publicSpent[i]` is `spent + lostCredit` over **every** pool (City, State, federal, public bank): the
money that is gone, grants paid plus loans and guarantee calls not recovered. Outstanding loans and
committed money are not in it. `cityOf(money, i)` is the same sum over `CITY_POOL_KINDS` (`goBond`,
`cop`, `generalRevenue`, `dedicatedTax`, `bank`): whose money it is. That is not the City tier, the
pools that share a project's gap, which leaves a bank pool out.

`perFundedHome(money, i, 'all' | 'city')` is that money over `fundedHomes[i]`, rounded to whole
dollars; null when no funded home is complete. **It reads high early in a run:** money spent on
projects not yet complete is in the numerator while their homes are not yet in the denominator, and
the figure falls as projects finish.

## Repayment owed

`owed` has one entry per pool with `debt` (the `goBond` and `cop` pools), in pool order, a pool of
principal 0 included: `principal` is the pool's last `received` (money borrowed is owed whether
or not it was spent), `repayment` is `debtService(principal, debt).total` (the level yearly payments, payments after
the horizon included) and `nominal: true`: the one figure not in constant dollars. **`owed` covers
every debt pool**, the baseline's `city-debt` bond pool included: money borrowed is owed whoever
decided to borrow it. `owedAt(entry, received)` scales the repayment by `received / principal`
(0 when the principal is 0), within a dollar of `debtService` at that principal, so the page needs
no debt terms.

## In the step engine

[world-score.md](world-score.md) reads the same figures from the step engine's world events. `owed`
and `perFundedHome` are read at `filledThrough`; `perFundedHomeByMonth` gives the figure at each
month. `limits` come from `scoreStaticsOf`, independent of the ledger: the same in every world, fixed
as the forecast fills; debt terms live in `ScoreStatics.debts`.

## The first ten years

Current law at the end of model month 120 (`scripts/ten-year-homes.ts`, outlook `controller-low`).
An affordable row's income tiers are filed by its programmes, whatever its origin (closing-34).

On `2026-12-04-fd00b53d`, month 120 ending 2036-12-31:

| Rows                                    | Very low | Low   | Moderate | Funded homes |
| --------------------------------------- | -------- | ----- | -------- | ------------ |
| Simulated affordable (15 projects)      | 863      | 775   | 136      | 1,786        |
| Recorded affordable (36 rows, 18 close) | 2,391    | 2,143 | 377      | 2,307        |
| Inclusionary on market rows             | 0        | 448   | 106      | none         |
| Total                                   | 3,254    | 3,366 | 619      | 4,093        |

Funded homes take in no project already in construction on the dataset date.

`main` at `bfa1440b` (`2026-11-28-ecffeb9a`, month 120 ending 2036-11-30): 1,879, 2,059 and 381;
3,633 funded homes. Its count takes in the awards of the funding line (3,885 homes less 252
existing), and its recorded rows file no tiers.

Like with like is the simulated affordable projects:

| Run                   | Projects | Homes | Sizes (median, mean)  | Very low | Low   | Moderate |
| --------------------- | -------- | ----- | --------------------- | -------- | ----- | -------- |
| `main`                | 15       | 3,885 | 108 to 505 (220, 259) | 1,879    | 1,683 | 296      |
| `2026-12-04-fd00b53d` | 15       | 1,786 | 36 to 238 (135, 119)  | 863      | 775   | 136      |

`main`'s inclusionary homes are 376 low and 85 moderate. Month 120 ends a month later here (dataset
dates 2026-12-04 against 2026-11-27): three market rows of 516 homes complete in December 2036,
inside this run's ten years and after `main`'s, and add 72 low and 21 moderate inclusionary homes.

## The limit statements

**`limits` measure only the borrowing the policy adds**, never the baseline's own bond programme
(already authorised and held level). `limits = limitStatements(addedBorrowing(plan, baseline,
asOf, horizon))`; the statements, their order and their texts are the finance model's. They are
consequences, never limits: nothing here changes a run.

`addedBorrowing(plan, baseline, asOf, horizon)`, for each `goBond` or `cop` pool of `plan.pools`
with a `debt`, in order: what the pool receives from `asOf` to `horizon` (the sum over its inflows
of the dollars of each `inflowArrivals` arrival), less what the same pool in `baseline` (the
twin's unscaled pools) receives, never below 0; a pool not in `baseline` is added whole. It is the
**net over the whole run, computed from the inflows**, not arrival by arrival, because a bond
authorisation and the Charter cap are totals: a scale of 0.5 until 2029 and 2 after it adds only
the net. An entry is emitted only when the principal is above 0. It is computed from the policy's
input and not from the ledger, so the statements are the same in every seed.

**Off days are skipped, as the engine does.** For a pool of `plan.pools`, `addedBorrowing` drops
every arrival on a day inside that pool's `plan.off` spans (`to` inclusive, null no end,
overlapping spans their union, the engine's `isOff` rule, which needs a whole `FinanceIndex` the
score's partial plans do not always have). The baseline pools have no off spans of
their own, so their arrivals all count. `limits` therefore agree with `owed` (from the ledger)
whatever F7 does to the inflows: the result is identical when F7 zeroes them.

**The default policy states no limit:** `plan.finance` equals the twin's, every baseline
difference is 0, and `limits` is `[]`.

## Sources

`TIER_SOURCES` (the page's "Homes by income level"), in order: the RHNA tier targets (tier 1); funded
affordable homes (tier 2; the equal-weight fallback named a tier 4 convention); private projects
(`INCLUSIONARY` and `ASSUMED_TENURE` provenance from the finance model; tier 2, the weaker of the two); density-bonus projects
(tier 4, invented: the base's on-site homes); pipeline projects (tier 0, the `affordableHomes`
convention above); existing homes (tier 2); the baseline. **Builder's call:** entry 7 is a constant tier 0 statement, because a constant cannot hold dataset data: the
dataset's own `rhnaCompletedNet.provenance` and `tierBaselineLabel(since)` are rendered beside it
by the page.

`MONEY_SOURCES` (the page's "Money details"), in order: the engine's `PIPELINE_RECORDED` (tier 0,
imported from `rules/funding.ts`; About's "Projects already in the pipeline"); "Public money per funded home" (tier 2: money spent, grants paid
and loans and guarantees lost, over the homes funded projects have completed); repayment owed (tier
2: level yearly payments, the Budget Analyst's Exhibit 40 method, nominal dollars). The limit
statements carry their own provenance.

## Which runs carry what

The plan world's chunks carry `tiers` on every run and `money` when `finance` has a pool
(`score/chunk.ts`, `moneyRowsOf`); the comparison world's carry neither. `TierCtx` is built when the
loaded input changes (a lever revision), not per chunk.

## The budget

Tiers are linear in schedules and months plus one `fundBundle` call per distinct set of paying
programmes; money is linear in events and in 7 x pools x months, plus two counts per round pool and
month. The posted money is at most 20
pools x 7 series x 483 months, about 68,000 numbers a post. The chunk's cost is held by
`score/chunk.perf.spec.ts` (`npm run test:perf`, not in signoff).

The e2e case (`e2e/sim.spec.ts`, "a run carries homes by tier and, with the baseline funding, money
with no limits") runs the shipped path against `fixture-0`: four tier targets, the five fields of
the last month summing to `completedNet`, pools present and `limits` empty.
