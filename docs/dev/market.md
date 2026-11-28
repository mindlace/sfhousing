# Today's market

The start model in `calibration.json` is fitted on 2007-2025 and so describes the **average
market** of those years. `calibration.market` adds a separate shift to every lot's log-odds of
starting a project, so the simulation runs on today's slower market instead. This page covers that
shift and its fade, the enrichment file behind its cross-check, the affordable-cohort flag, the
engine contract and report section 11. Design: `docs/superpowers/specs/2026-11-09-market-baseline-design.md`.

The market is the world, not the policy: it is carried by `SimInput.market`, never by the levers
(see [sim-levers.md](sim-levers.md)).

## The quantities (`calibration.market`)

`market` follows `phaseGap` in `calibration.json` (keys keep declaration order; `finance-data`'s
keys follow `market`). `parseCalibration` validates it when present; absent is valid and means
shift 0. All live values are rounded with `sig6` (6 significant digits). `implied` is rounded first,
the two levels are computed from the rounded `implied`, and every later quantity from the rounded
`today.private`, so the shipped fields agree exactly.

| Field                       | Formula                                                                                                                                                             | Tier |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| `today.years`               | `[L - 2, L]`, `L` the last panel year (`RECENT_YEARS = 3`)                                                                                                          | 2    |
| `today.implied`             | `I = sig6(sum of impliedPerYear[y])` over the years: the starts the published model implies (lot-months)                                                            | 2    |
| `today.observed.all`        | `O = sum of observedPerYear[y]`: every panel event, both bases                                                                                                      | 0    |
| `today.observed.private`    | `O_p = O - A`, `A` the recent panel starts whose cohort is `'affordable'`                                                                                           | 0, 2 |
| `today.all`                 | `sig6(ln(O / I))`                                                                                                                                                   | 2    |
| `today.private`             | `sig6(ln(O_p / I))`, the same denominator                                                                                                                           | 2    |
| `crossCheck.logOdds`        | `beta_c x (C_H - C_R) + beta_p x (P_H - P_R)`, never applied                                                                                                        | 3    |
| `persistence.yearly`        | least-squares slope through the origin of each year's residual on the year before's, held to [0, 1]                                                                 | 2    |
| `persistence.standardError` | that slope's: `sqrt((sum (r - yearly x r_before)^2 / (n - 1)) / sum r_before^2)`                                                                                    | 2    |
| `persistence.years`         | the consecutive-year pairs fitted from                                                                                                                              | 0    |
| `slope.perCostShare`        | `meanGain / typicalUncoveredShare`, read from the start model's `valueOverCost` term; read by the funded start odds and parking                                     | 2    |
| `slope.crossChecks.*`       | `costCoefficient = -beta_c x C_H`; `priceCoefficient = beta_p x P_H x typicalCostOverValue`; `fromResidual = -today.private / typicalUncoveredShare`; never applied | 3    |

`today` is measured against the **published** model (the one the engine runs), on the last three
panel years, with `years`, `observed` and `implied` shipped so the page can say what it compares.
It is not measured against the hold-out (OD-F11): the hold-out is fitted on 2007-2022 only, so it
expects about three times today's starts, and the published model already contains part of the
slowdown. Applying the hold-out ratio on top would count that part twice. The hold-out ratio is a
report-only diagnostic and is in no field of `calibration.json`; changing the hold-out does not
change `market`.

The denominator of `today.private` stays the implied starts of every kind: the published model was
fitted on all starts, and the private level must restore the all-starts average when public money
closes the gap.

`typicalUncoveredShare = sum over prototypes p of w_p x uncoveredPerHome('market', p) / p.costPerHome`,
where `w_p` is the priced private starts of 2021-2025 at price `p` over all priced private starts
of those years. The prices are `PROTOTYPES` ([finance-model.md](finance-model.md)), A to E, then
one row per Type I price between or above the anchors (`I<n>`, by stories) that a typed start has. `typicalCostOverValue = sum w_p x costPerHome / (costPerHome - shortfallPerHome)`.

`marketModel` also counts the recent years' `PanelStart`s and throws when the count differs from
`O`, so the cohort split is always of the same events.

### The slope and its three cross-checks

`perCostShare` is the log-odds shift for public money equal to a project's whole construction
cost. Each priced private start of 2021-2025 gains the start model's `valueOverCost` coefficient
at the bin of `valueOverCost / (1 - s)` less that at its own bin, `s = typicalUncoveredShare` (a
grant closing share `s` of a typical project's cost); `meanGain` is the mean gain and
`perCostShare = meanGain / s` (`meanGainOf`, `slopeOf`, `market.ts`). The engine reads it as
`SimInput.finance.slope` ([finance-engine.md](finance-engine.md)) and parking as its odds shift per
dollar ([cars.md](cars.md)). The three cross-checks are reported, never applied: the Controller's
cost coefficient, its price coefficient, and `fromResidual`, closing a typical private project's
whole uncovered cost returning its odds to the all-starts average. The fixture ships
`fromResidual` as its slope. A slope at 0 or below ships as fitted, with a report line giving the
term's bins, coefficients and standard errors.

### Persistence and the fade

Each panel year's residual is `ln(observed / implied)`, each cell at its own basis as the back-cast
by year sums them (`yearlyResiduals`, `ownBasisPerYear`). `persistenceOf` fits `yearly` over the
consecutive-year pairs; under `PERSISTENCE_MIN_PAIRS` 5 pairs, or with every earlier residual 0,
it is 1, tier 4 ("held: too few years"). The fixture ships 1 (held).

The engine's market steps follow the residual's fade (`residualPath`,
`src/lib/sim/world/input/market.ts`): today's level on the dataset date, then the level times
`yearly` each year, in at most 10 steps on model month starts, reaching 0 once `yearly^years`
falls under a tenth (at most 40 years). Persistence outside [0, 1] clamps, and a persistence that
is not finite reads as one. A `yearly` of 1, or a level of 0, gives one step: today's level held.
An outlook may hold or scale the residual instead ([outlook.md](outlook.md)).

### Pricing a start: its type, else the binning

Each panel start carries the history's cohort, gross homes, `storiesProposed` and construction
type: `projectTypes` (`panel.ts`) gives a project the type of its permit with the most proposed
homes among those recording I, III or V (ties to the earliest filed, then the lowest permit
number); II and IV are not modelled and count as untyped. A typed start is priced as the engine
prices an option (`optionPrototype` on the anchors with the shipped step's `aboveTopCostRatio`):
Type V as A (E under 25 homes), Type III as B, Type I as C, D or between them; a Type I start with
no recorded stories is left out ("stories not recorded"). Only an untyped start is binned as
below (building-choice spec, "Funded and affordable projects"). The report gives the typed and
binned counts (`typedStarts`, `binnedStarts`). Homes are the
first positive of `unitsAt.filed`, `unitsAt.permitFiled`, `unitsAt.complete` (gross proposed homes,
which is what a prototype's `homes` counts), else `null`.

- **Homes < 25 with no recorded stories is prototype E**, through `prototypeFor(0, homes)` at one
  named call site: the function's signature takes a number, and homes < 25 gives E whatever the
  stories (spec 4.3). `prototypeFor` itself is untouched.
- **Homes >= 25 and no recorded stories is unbinned**: left out of the weights and counted in the
  report ("stories not recorded"). So is a start whose homes are `null` ("homes not recorded").
  There is no sourced way to place them, and imputing a prototype would invent a mix.

## The affordable-cohort flag

`pipeline/lib/affordable-cohort.ts` exports `startCohort`, `isAffordableCohort` and
`AFFORDABLE_COHORT_SHARE = 0.95`. `finance-data` imports them from there and defines no test of its
own. `history()` in `pipeline/project-records/derive.ts` sets `planningProposed` from the primary
Planning record (`{ units, affordable }`, or `null`), emitted after `quality` in
`project-histories.json`.

`startCohort(p)`:

- `p` null or absent: `'noRecord'`.
- `p.units` null or <= 0 (0 is "not recorded", ruling F1a), or `p.affordable` null: `'unknown'`.
- `p.affordable >= 0.95 x p.units`: `'affordable'` (19 of 20 is in; 18 of 20 is out). Tier 2 proxy
  for "publicly funded": the records carry no funding field.
- otherwise `'private'`.

**Counting.** A start counts as private unless its cohort is `'affordable'`: `'noRecord'` and
`'unknown'` count as private. The flag is a positive identification of the affordable cohort, and
the report states how many starts fell in each cohort so the choice is visible. Only the recent
years and the weight years read the cohort, so pre-2015 permit-basis starts are classified but
never read.

## Live and fixture values

**Fixture** (`fixture-0`, tier 4, labels begin `fixture:`): the fixture's start model is a fixed
hazard of 0.05 a month, so its implied starts measure nothing and the fixture market is fixed:
`years = [2023, 2025]`, `observed = { all: 10, private: 9 }`, `implied = 20`, so
`today.all = -0.693147` (ln 0.5) and `today.private = -0.798508` (ln 0.45). No reproduction check
and no hold-out diagnostic. `crossCheck` comes from `market.json` as live; `typicalUncoveredShare`
uses the live weights on the fixture panel's priced private starts of 2021-2025, or equal weights
of 0.2 when there are none; `slope.perCostShare` is `fromResidual`, and `persistence.yearly` 1.

**Expectations from the spec** (build `2026-11-04-bbb2eba1`, calibration report section 5,
"Plausibility"; these are the spec's readings, not this release's output): `observed.all` is the sum
of the three years, 33 + 40 + 56, which is 129; `implied` = 81.6109 + 81.7087 + 82.2016 = 245.521; `today.all` = ln(129 / 245.521) =
-0.643571 (a factor of 0.525 on the odds); hold-out expectation 386.399, ln(129 / 386.399) =
-1.09706 (report only).

**Release 1 live values** (dataset `2026-11-10-3532a348`, built 2026-11-10; calibration report
section 11):

| year | observed | affordable cohort | private | implied (published hazard) | hold-out predicted |
| ---- | -------- | ----------------- | ------- | -------------------------- | ------------------ |
| 2023 | 33       | 2                 | 31      | 81.4854                    | 128.113            |
| 2024 | 40       | 3                 | 37      | 81.5714                    | 128.603            |
| 2025 | 56       | 4                 | 52      | 82.0688                    | 129.505            |

- `today.all` = ln(129 / 245.126) = -0.64196 (a factor of 0.526 on the odds); `today.private` =
  -0.714281 (`observed.private` 120 against the same `implied`).
- The recent starts by cohort: affordable 9, private 114, no Planning record 4, counts not recorded 2.
- Reproduction check: 129.019 against 129 observed (+0.015%); no market warning.
- Hold-out (report only): 386.22 predicted, ln(129 / 386.22) = -1.09659.
- `slope.perCostShare` = 1.65118 (typicalUncoveredShare 0.432588, from 209 binned private starts of
  2021-2025: A 3, B 15, C 2, D 10, E 179; 10 of 25 homes or more had no stories); cross-check slopes
  `costCoefficient` 11.4345, `priceCoefficient` 2.01297.
- `crossCheck.logOdds` = -1.28933; the gap to `today.all` is 0.64737.

**Live values** (dataset `2026-11-28-31c227cb`; calibration report section 11):

| year | observed | affordable cohort | private | implied (published hazard) | hold-out predicted |
| ---- | -------- | ----------------- | ------- | -------------------------- | ------------------ |
| 2023 | 33       | 2                 | 31      | 53.3143                    | 57.1246            |
| 2024 | 39       | 4                 | 35      | 53.37                      | 57.1892            |
| 2025 | 53       | 3                 | 50      | 48.6162                    | 52.6115            |

- `today.all` = -0.217045; `today.private` = -0.291769 (`observed` 125, private 116; `implied`
  155.3).
- The recent starts by cohort: affordable 9, private 110, no Planning record 4, counts not
  recorded 2.
- Reproduction check: 125.007 against 125 observed. Hold-out (report only): 166.925 predicted,
  ln(125 / 166.925) = -0.289232.
- `persistence.yearly` 0.652609, standard error 0.183364, 18 year pairs (tier 2).
- `slope.perCostShare` 1.55003: mean gain 0.648526 over `typicalUncoveredShare` 0.418396, over 201
  priced private starts of 2021-2025 (124 typed, 77 binned). Cross-checks: `costCoefficient`
  11.4345, `priceCoefficient` 1.97698, `fromResidual` 0.697352. `valueOverCost` against the
  slope's cost share: r = -0.1205.
- `crossCheck.logOdds` = -1.28933; the gap to `today.all` is 1.07229, so the build warns
  (`market: today.all -0.217045 differs from the Controller cross-check -1.28933 by more than 1`).

**Acceptance 7.3.** `|today.all - (-0.643571)| <= 0.10` (tier 4 tolerance). Outcome: met. The live
value is -0.64196, 0.00161 from the expectation; observed is 129 as expected, and `implied` is
245.126 against the spec's 245.521 (each year's implied is about 0.13 lower), so no difference needs
stating.

## The enrichment file

`pipeline/enrichment/market.json`, committed; schema `pipeline/enrichment/market-schema.ts` (zod,
pipeline only). The calibration step reads it (`calibrate` does no I/O), and fixture builds read the
same file because the cross-check does not depend on the mini city. It holds the source
(_Family Zoning Plan: Economic Impact Report_, Items 250700 and 250701, 2025-10-29), the lag in
years (2, slide 30), the two coefficients (slide 31, verified) and the two indices.

- **Coefficients** are verified values from slide 31: `Construc_Cost_Real` -0.0992 and
  `Zillow_Price_Real` +0.0143.
- **The cost index is yearly**, one value per index year 2005 to 2023 inclusive, one decimal, read
  from the chart (tier 3, approximate). Its sources (BEA and Census QWI) are public data, so a
  yearly series may be committed. The schema rejects a missing year. A re-read changes a value only
  where it differs from the committed reading by more than 1 index point, and each change is logged
  in the release PR and here with the old and new values.
- **The price index is two period means only**, 2005-2020 and 2021-2023. It is Zillow's, which is
  not openly licensed, so no yearly price value is committed, shipped or printed (acceptance 7.7).
  The schema requires exactly two periods, and the code asserts that the second is the recent years
  minus `lagYears` and the first the panel years before them minus `lagYears`, so together they
  cover 2005-2023.
- **The reference mean `P_R` is their year-weighted mean**, `(16 x mean_2005-2020 + 3 x
mean_2021-2023) / 19`, which is exact for an equal-weight mean. Two adjacent periods are kept,
  not one 2005-2023 mean, so the file stays a plain quotation of what the chart shows.
- The calibration ships only derived scalars (`crossCheck.logOdds`,
  `crossChecks.priceCoefficient`); a provenance `method` may quote the coefficients and means,
  which is quotation of published figures, not a series.

The cross-check uses means of the indices lagged two years, as the Controller's model does:
`H` = recent years (index years 2021-2023) and `R` = all panel years (index years 2005-2023).
It is reported and never read into a run (acceptance 7.6). Its comparison with the simulation is
as odds ratios only: the Controller's model is annual, on a lot producing housing; ours is monthly,
on a project's first filing.

## The engine contract

`SimInput.market?: MarketStep[]` (`{ from, logOdds }`, declared in `src/lib/timelapse/types.ts` and
`src/lib/sim/world/input/types.ts`). `[]` and absent both mean shift 0.

- **Contract.** Steps are finite, strictly ascending by `from`, and the first is not after `asOf`; the caller keeps it (`marketSteps` builds them that way).
- **Steps in force.** The last step with `from <= asOf` gives the starting shift `s0`; steps after
  `asOf` apply from their `from`. **Month granularity**: a month falls under the step in force on
  its first day, `r + 1 + floor((T - 1) x MONTH_DAYS)`, as `regimes` already apply it.
- **Precompute** (`precomputeOf`): `initiationLogit` (`src/lib/timelapse/model.ts`) returns the
  linear predictor `z`; `initiationHazard` is unchanged because `model-golden.json` locks it.
  `hazard = 1 / (1 + exp(-(z + s0)))`; with `s0 = 0`, `z + 0` is `z`, so hazards are bit-identical
  to the unshifted ones. Each later step (the fade's) adds a `Float64Array` of `ln(1 - hazard)`,
  built on its first read (`stepLog1mh`).
- **Composition with `regimes`.** The segment boundaries are the union of the regime days and the
  later step days, sorted and merged; each segment has a `(view, step)` pair and
  `precomputeOf` fills the per-segment rates from it (`world/input/build.ts`). With no later steps there is one segment.
- **`skipAbove`** stays a safe bound: `skipBounds` reads the same merged boundaries and rate
  arrays as the exact path, so a draw at or below the bound always takes the exact computation.
- **Memoisation** is by `SimInput` identity: a different `market` array is a different input and
  has its own precompute.
- **What does not read it**: in-flight rows, multi-phase masters and phases, size draws, revisions
  and stage steps. Only the initiation month of simulated starts does.
- **Candidates**: the unshifted rule, unless a hazard underflows to 0 under the shift.

Pass-through: `applyPolicies`, `bare()`, `twinInput` (both twins) and `load.ts` all carry `market`
unchanged ([sim-levers.md](sim-levers.md)); `applyOutlook` replaces it with the outlook's residual
steps ([outlook.md](outlook.md)).

## `marketLevel`: the one rule for the level

`marketLevel(calibration)` (`src/lib/sim/world/input/market.ts`) returns `'all'` or `'private'`. It
returns `'private'` exactly when the calibration has both `market` and `baselineFunding`, which
is exactly when `buildSimInput` also sets `finance` ([finance-engine.md](finance-engine.md)).
`buildSimInput` calls `residualPath(calibration.market, projects.asOf, marketLevel(calibration))`
and **omits the key** when there is no market, so an input with no market stays deep-equal to one built without it. When `calibration.market` is absent it warns once
(`calibration.json: no market model; the run uses the 2007-2025 average market`). The page's
sentence and the dialog's "In force" line call the same function, so the engine and the page cannot
state different levels.

## The report: section 11, "Today's market"

`calibration-report.md` section 11 (after section 10; section 5 is unchanged) holds, in order: a
per-year table (`observed`, affordable cohort, private, implied, hold-out predicted); `today.all`,
`today.private`, years, counts and the cohort counts; the reproduction check; the hold-out
diagnostic; the weights table with the unbinned counts, `typicalUncoveredShare`, the slope and the
Controller's two cross-check slopes; the cross-check with its four means and the gap to
`today.all`; any market warning; the slope with its mean gain and the correlation of
`valueOverCost` with the slope's cost share; persistence with its standard error and year pairs.
Fixture mode prints its fixed-levels line and the cross-check, warnings, slope and persistence
lines.

- **Reproduction check** (report only): `X = sum exposure x logistic(z + today.all)` over the recent
  years' cells. It is close to `O` but not equal, because `logistic(z + s)` is not exactly
  `e^s x logistic(z)`. A warning fires when `|X - O| > 0.02 x O` (`BACKCAST_TOL`, tier 4); on the
  spec's build `X` is expected near 129 (Release 1 build `2026-11-10-3532a348`: 129.019). Live builds only.
- **Hold-out diagnostic** (report only, never in `calibration.market`):
  `ln(holdOut.observed / holdOut.predicted)`. If the hold-out refit failed, the report prints the
  error and a warning fires; the build does not fail.
- **Live failures** (`CalibrationError`, the market is load-bearing): no starts, no private starts,
  non-positive `implied`, a `PanelStart` count differing from `O`, no binned private start,
  non-positive `typicalUncoveredShare` or prototype value, an unparseable `market.json`, and price
  periods not matching the panel years minus `lagYears`.
- **Live warnings** (do not fail): `today.all` outside [ln 0.1, ln 2]; `|today.all -
crossCheck.logOdds| > 1`; the reproduction check; the hold-out failure.

Count keys added to the build's counts (and so to `report.json`; they are not fields of the
`calibration.market` object): `recentStarts`, `recentPrivate`, `recentAffordable`, `recentNoRecord`,
`recentUnknown`, `weightStarts`, `typedStarts`, `binnedStarts`, `unbinnedHomes`, `unbinnedStories`.

## Hashed code

`src/lib/sim/finance/` is in the dataset version (`PATHS` in `pipeline/lib/version.ts`; chreode's
`dataset` rule covers it): the calibration step imports the
prototypes for the slope. Any change there is a dataset change, made at a release.
`src/lib/fzp/market-view.ts` is page code and stays outside the hashed paths.

## The page

See [fzp-mode.md](fzp-mode.md) ("Today's market in About"): About's `src-market` section (on
the simulation in the dialog over the map). Details carries no market paragraph since slice 9.
