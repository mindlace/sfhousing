# Building choice

A lot has a list of buildings, not one per height. The pipeline lists the buildings the lot could hold,
each a construction type, a form, a story count and the homes the generator masses for it, and a
developer's choice picks one at run time from those the cap allows. This page covers the option
set, the pruning the dataset bakes, the tiers of the choice's parameters and the `sfh-options/1`
codec. Design: `docs/superpowers/specs/2026-11-26-building-choice-design.html`; plan:
`docs/superpowers/plans/2026-11-26-building-choice.html`.

## The option set (`src/lib/sim/choice/options.ts`)

`candidatesOf(rec, seed)` (`seed = fnv1a32(rec.id)`) gives every option of a lot, unpruned and
uncapped: for each type, each of its forms (`TYPE_FORMS`) at each story count of the type's range
(`TYPE_STORIES`), up to the lot's physical maximum (`physicalMaxStories`; 80 for a district),
the building `generateForm` masses. A form that does not fit, gains no home, or comes back lower
than the stories asked gives no option there, so each (type, form, stories) appears once. The
list is sorted by (stories, type code, form code). It is the input to capacity and `hostable`,
which pruning never changes.

| Type | Forms                 | Stories                                  |
| ---- | --------------------- | ---------------------------------------- |
| V    | plex, walkup, podium  | 1 to 6                                   |
| III  | podium, midrise       | 4 to 8                                   |
| I    | midrise, block, tower | 1 to the physical maximum; tower from 13 |

`block` is the midrise massing at `BLOCK_COVERAGE` to any height; `tower` is a podium with
as many plates as the lot holds (`plates` counts them; 1 for a single tower). Types II and IV are
not modelled. A district masses every lot at the same type, form and stories and sums them, so a
district row has one option per (type, form, stories), not each lot's own set.

## Pruning

`pruneOptions(options)` is what the dataset bakes. It drops an option only when another option of
the same type, the same form and the same cost series has homes ≥ and stories ≤ its own; of two
equal options the lower index survives, and the order is kept. The cost series
(`costSeriesOf`) is `E` for Type V under 25 homes and the type otherwise, so the survivor is
always priced on the same dated step series as the option it drops and is allowed at every cap
that allows it: no price step can change the drop. Pruning never compares cost or value across
types or forms, and it keeps the most-homes option at every cap. It still removes the tower
cliff: a taller option of the same type and form with fewer homes always goes.

Two helpers exist for the report only and never shape a baked row:

- `eCrossings(options)`: how many more options would go if the 25-home line were ignored
  (`options.e_crossings`).
- `pruneByCost(options, prices, time, upTo)`: the cost-based pruning the spec first proposed
  (stories ≤, homes ≥, cost per home with carrying ≤, value per home ≥ and construction months ≤,
  at one price step), to report how much the rows grow without it. Quadratic in the row.

`lotConstants(options, prices, time, upTo)` gives a lot's constants at one price and
height-time step, over all its options whatever the cap: `breakEvenValue`, the least
(costPerHome + carryPerHome) ÷ valuePerHome; `meanOptionHomes`; and `meanOptionCost`, the
mean cost per home without carrying. An empty row gives `Infinity`, 0 and 0.

## The choice rule (`src/lib/sim/choice/choose.ts`)

For an option on a lot, with its homes after the unit cap (`optionHomes`, `capHomes`: clipped
to the cap, none when the cap is at or below the homes there now) and its `costPerHome`, `valuePerHome` and `carryPerHome` at the cost step:

```
residualLandValue(o, v) = homes × (v × valuePerHome − costPerHome − carryPerHome)
choiceValue(lot)        = max(locationValue, breakEvenValue)
share(o)                ∝ exp(residualLandValue(o, choiceValue) ÷ (choiceSpread × meanOptionHomes × meanOptionCost))
margin(lot)             = max over gaining options of residualLandValue(o, choiceValue) ÷ (meanOptionHomes × meanOptionCost)
```

`breakEvenValue`, `meanOptionHomes` and `meanOptionCost` are `lotConstants`, taken over all
the lot's options whatever the cap, so a higher cap never moves `choiceValue` and never changes
the odds between options already allowed. `meanOptionCost` is the mean `costPerHome` without
carrying: it only makes `choiceSpread` unitless, and the spec names it apart from
`carryPerHome`. A lot below break-even is treated as at it (a developer who starts knows
something the model does not), so there the option that pays best per dollar wins; above it the
margin times homes decides. The row maximum is subtracted before `exp`, so the row stays finite
at any `locationValue` and size, and as `choiceSpread` goes to 0 the rule becomes the argmax.

- `choiceCtxOf(t, m, ht)` is memoised per table and models. Its steps start on `from`, the
  union of the price and height-time series' `from` days; `step(i)` resolves each series at
  `from[i]` on its own through `stepAt` and holds `price` (`costPerHome`, `valuePerHome`,
  `carryPerHome` per option, 3 × total) and the three lot constants. It is built on first use.
  `choiceStepAt(ctx, day)` is the step in force on a day. With one shipped step each, there is
  one step.
- `allowedCount(t, lot, stories)`: the options a story cap allows, the row's prefix.
- `choiceRow(ctx, step, lot, n, cap, existing, rule, out)` fills `out[0..n)` with cumulative
  probabilities over the first n options. An option gaining no home over `existing` has
  probability 0; the last gaining option and every one after it are exactly 1. It returns false,
  with the row 0, when none gains. `'market'` is the share above; `'most-homes'` (rule A, the
  affordable rule when the cohort check calls for it) puts 1 on the first gaining option with the
  most homes.
- `pickOption(cum, n, u)`: the first k with `u < cum[k]`, or -1. The world draws `u` from the
  lot's size stream (`drawOn(stream, P.SIZE, 0)`).
- `expectations(ctx, step, lot, n, cap, existing)`: the expected homes after the cap and stories
  under the market row, and `margin`; all 0, with `gains: false`, when no option gains.
- `mostHomes(t, lot, n, cap, existing)`: the most-homes option's index in the row, or -1.
  Capacity is `max(0, homes − existing)` of that option.

## Parameters and their tiers

Tiers: 0 per-record, 1 official aggregate, 2 inference, 3 literature, 4 invented. Costs, values,
durations, `choiceSpread` and `locationValue` are data (`calibration.json`, `options.bin`),
not constants read at run time; the Controller's figures stay sourced in
`src/lib/sim/finance/prototypes.ts`.

| Parameter                                  | Value                                                                                                                                                                                                                         | Source                                                                                                                                                                                       | Tier                                           |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| Type V stories                             | 1 to 6                                                                                                                                                                                                                        | DBI permits of 10 or more homes issued 2005 on: Type V maximum 6, p95 5 (n = 213); IBC 2021 Table 504.4                                                                                      | 0 (limit), 3 (code)                            |
| Type III stories                           | 4 to 8                                                                                                                                                                                                                        | DBI: Type III maximum 8, p95 7 (n = 77)                                                                                                                                                      | 0                                              |
| Type I stories                             | 1 to the physical maximum                                                                                                                                                                                                     | DBI: every building of 13 stories or more is Type I (n = 105); Type I also at 5 to 12 (267 of 427)                                                                                           | 0                                              |
| Type I tower                               | 13 and above                                                                                                                                                                                                                  | as Type I                                                                                                                                                                                    | 0                                              |
| Cost per home, Type V                      | 729,700 (A, 5 stories, 45 homes); 959,700 under 25 homes (E, its three cost rows; [outlook.md](outlook.md))                                                                                                                   | Controller, Triennial Review of Economic Feasibility 2026 (`PROTOTYPES`)                                                                                                                     | 1                                              |
| Cost per home, Type III                    | 736,700 (B, 8 stories)                                                                                                                                                                                                        | Controller 2026                                                                                                                                                                              | 1                                              |
| Cost per home, Type I at 13 and 24 stories | 857,700 (C), 918,700 (D)                                                                                                                                                                                                      | Controller 2026                                                                                                                                                                              | 1                                              |
| Cost per home, Type I below 13 stories     | C's value                                                                                                                                                                                                                     | same construction type as C; cross-check Terner Center, The Hard Costs of Construction (2020), Table 3                                                                                       | 2 (3 for the cross-check)                      |
| Cost per home, Type I, 13 to 24 stories    | linear from C to D                                                                                                                                                                                                            | interpolation                                                                                                                                                                                | 2                                              |
| Cost per home, Type I above 24 stories     | D × `aboveTopCostRatio`, the ratio of median permit valuation per home above 24 stories to 13 to 24, fitted in the pipeline                                                                                                   | DBI permit valuation (only the ratio is used)                                                                                                                                                | 2, weak: flagged                               |
| Value per home                             | cost − shortfall: A 552,700; B 584,700; C 651,700; D 626,700; E 606,700; interpolated by stories as cost                                                                                                                      | Controller 2026 residual land value (`shortfallPerHome`)                                                                                                                                     | 1                                              |
| `locationValue` per lot                    | the neighbourhood median of assessed value per m² of buildings of 5 or more homes completed 2015 on, each ÷ its roll year's median (3-year window under 10 buildings), shrunk to 1 by n ÷ (n + 10); 1 without a neighbourhood | Assessor roll (wv5m-vpq2), Analysis Neighborhoods (j2bu-swwd); `pipeline/lib/location-value.ts`                                                                                              | 0 data, 2 index, 4 (invented) the shrinkage 10 |
| Construction time by height band           | per stage interval, refitted; raw pull, first construction document to completion: 26.2 (≤ 4 stories), 29.3 (5 to 7), 28.6 (8 to 12), 27.4 (13 to 20), 34.7 (21+) months                                                      | DBI permits (n = 705, censored); the pipeline refits with `completed_date`                                                                                                                   | 0                                              |
| Carrying cost of time                      | `constructionRate` 0.085 on `AVERAGE_DRAWN` 0.55 of cost, for the months beyond the anchor's own band                                                                                                                         | `MARKET_TERMS` (`terms.ts`); `AVERAGE_DRAWN` is the partner's assumption R11                                                                                                                 | as sourced there (R11 is 4)                    |
| `choiceSpread`                             | fitted                                                                                                                                                                                                                        | DBI and Planning records: built stories ÷ `baseStoriesAtFiling`                                                                                                                              | 2                                              |
| Block coverage above 12 stories            | `BLOCK_COVERAGE` 0.92                                                                                                                                                                                                         | median footprint ÷ lot of the 32 lots with a 13 to 80 story building built 2005 to 2016: DataSF footprints (ynuv-fyni, 2016 LiDAR) over the roll (wv5m-vpq2), `pipeline/lib/coverage-fit.ts` | 0                                              |
| Several towers: plate size                 | `TOWERS_PLATE_MAX_M2` 12,000 gross ft² (1,114.8 m²)                                                                                                                                                                           | Planning Code Sec. 270(h)(3)(A)(i)                                                                                                                                                           | 1                                              |
| Several towers: spacing                    | `TOWERS_SEPARATION_M` 115 ft (35.05 m)                                                                                                                                                                                        | Planning Code Sec. 132.4(d)(3)(A), Central SoMa (Ord. 296-18); Rincon Hill Area Plan Policy 3.4                                                                                              | 1                                              |
| Single tower plate and spacing             | `TOWER_PLATE_MAX_M2` 900, `TOWER_SEPARATION_M` 6                                                                                                                                                                              | existing generator constants                                                                                                                                                                 | 4: invented                                    |

The spec's table gave 0.75 (tier 4) for block coverage and the single-tower constants for several
towers; Task 2 fitted the coverage and sourced the several-tower constants, as the spec asked.

## Fits from the permit records

Both permit sources select DBI `proposed_construction_type`; the parse reads the codes `1` to `5`
(and the numerals) as I to V (`constructionTypeOf`), and `permits.parquet` carries
`proposed_stories`, `valuation` (Rulings E2, PV1) and `construction_type` per permit.

**Stage time by height band** (`fitHeightTime`, `pipeline/lib/fzp-cal/height-time.ts`, tier 0).
Bands of proposed stories ≤ 4, 7, 12, 20 and 999 (`HEIGHT_BANDS`, the raw pull's bands). The
multipliers scale the model's own permit-side stages (ruling F8): `permitIssued`, issued to first
construction document, and `construction`, first construction document to completion. For each
stage a band's multiplier is the median of its completed spells over the pooled median of that
stage; `constructionMonths` is the band's construction median in months (`carryPerHome` reads
it). Spells are the calibration's (`buildSpells`), entered in the fit window, joined to their
history's `storiesProposed`; censored spells, exits, histories without stories and spells whose
start or end the records do not hold (a gap the normalisation imputed) are left out, and a no-FCD
completion has no spell. A pooled median of 0 days gives multiplier 1. A band with fewer than `sizeMinN` completed spells in
either stage merges into the band below (the first into the one above), the rule the retired
fill-level size model used.
The model has one step, from `asOf`. `filedToIssued` reports the filing-to-issue medians on the
same bands; no multiplier is fitted for it. With no completed spell at all: one band, multiplier
1, 0 months, tier 4.

**Cost above 24 stories** (`aboveTopCostRatio`, `pipeline/lib/building-records.ts`, tier 2, weak).
The median valuation per home of permits for 10 or more homes issued 2015 on above 24 stories,
over that at 13 to 24; each permit counts once (its first row) and superseded permits are left
out. Fewer than 10 permits on either side gives 1 (tier 4). On the raw pull, one row per permit,
this is about 1.21 (n = 10 and 30). The raw pull repeats a permit once per address: counted per
row it gives 1.99, and the spec's 1.39 (21+ against 13 to 20 stories) is also a per-row figure
(1.21 per permit). The build fits it on `permits.parquet` (linked permits, one row each,
superseded ones out).

**Record targets** (`recordTargets`, `pipeline/lib/building-records.ts`). The calibration step
writes `pipeline/.cache/derived/<v>/record-targets.json` for the record check;
`upload` publishes it by its content, in the simulation's list
([data-serving.md](data-serving.md), "The groups' lists").
Its window is the latest ten record years to `asOf`, not before 2015. Each target holds
`stat`, `n`, `se` and `tol`, and `checked` is false (report only) below n = 30:

| Target                                           | Records                                                                                                                                     | SE and tolerance                                           |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `heightRatio` by limit bucket ≤ 4, 6, 8, 12, 999 | histories first recorded in the window: `storiesProposed ÷ baseStoriesAtFiling` (uncapped; `overLimit` counts r > 1)                        | mean: SD ÷ √n, tolerance 0.10; share ≥ 0.9: binomial, 2 SE |
| `constructionType`                               | issued permits by height band and type; `recordsOver` counts V above 6 and III above 8; `typeIShare8to12`                                   | binomial √(p(1−p)/n), 2 SE                                 |
| `stageMonths`                                    | completed `permitIssued` and `construction` spells by height band, in months                                                                | 1.25 × IQR ÷ (1.35 √n), 2 SE                               |
| `homesPerProject`                                | issued permits for 10 or more homes, median homes by height band                                                                            | as above                                                   |
| `largeLotTypeI`                                  | issued permits on lots of 1,500 m² or more (summed over the permit's parcels) with a base limit of 13 or more: Type I at 13 or more stories | binomial, 2 SE                                             |
| `cohort`                                         | `heightRatio` records split by `startCohort`: affordable and private means, `diff` = affordable − private, `se` = √(SEₐ² + SEₚ²)            | report only; Task 8's affordable rule reads it             |

Permit targets read permits issued in the window, not superseded, with stories of at least 1.

## Calibration: the spread, the affordable rule and the start features

The calibration step (`pipeline/lib/fzp-cal/calibrate.ts`) writes `calibration.choice` and
`calibration.heightTime`, one step each from `calibration.asOf` (the shipped step,
`shipped-step.ts`, the same one the options step's cost-pruned report prices on). It reads
`scenarios/fzp/options.bin`, `<derivedDir>/panel-options.bin` and the location value's
provenance; `scenario_panel.option_row` points each panel parcel-year into panel-options.bin.
`readPanelOptions` (`pipeline/steps/options.ts`) reads that file and stops the build when its hash
or its row count does not match `<derivedDir>/panel-options-keys.json`, one key a row.
The calibration writes no fill-level size model (`calibration.size`); `parseCalibration` ignores
a `size` key.
`calibration.method.sizeOverEnvelope` counts the choice records over their limit.

**Choice spread** (`fitChoiceSpread`, `pipeline/lib/fzp-cal/choice-fit.ts`, tier 2). Maximum
likelihood of each record's built stories under the market choice among its lot's options
allowed at its base stories at filing, scored through `choiceRow` itself (preflight F13), each
record at its own year's market (see "Each record at its own year's market" below);
golden-section search on ln choiceSpread in [0.001, 100]. Records
(`choiceRecords`): histories first recorded from 2015-01-01 to `asOf` with proposed and base
stories at filing of at least 1, on their largest parcel's panel row of the first record's roll
year, with that year's existing homes and base cap. A record over its limit is left out and
counted (`excludedOver`, the same histories `sizeOverEnvelope` counts); under the affordable
rule 'most-homes', records whose project is in the affordable cohort are left out and counted
(`marketRecords`), since they choose by rule A; a record whose stories
no gaining option has takes the options at the nearest stories. The panel options carry today's
locationValue, not the roll year's: the index is against each roll year's median, so the fit
assumes neighbourhoods kept their rank. Under `sizeMinN` records the spread is 1, tier 4
(invented). The report prints the log-likelihood at 0.01, 0.1, 1, 10 and 100: where most lots sit
at break-even (choiceValue = breakEvenValue), options differ little in residual and the
likelihood is flat above a few tenths, so the records fix only a lower bound. A fit at the upper
bound says so in its provenance.

**Each record at its own year's market** (`pipeline/lib/fzp-cal/era-market.ts`; owner ruling
2026-11-26). A record first recorded in year y is priced at the shipped step with every anchor's
value per home times V(y) ÷ V(ship) and cost per home times C(y) ÷ C(ship), where ship is
`asOf`'s year (`eraPrices`, `eraRatios`). The carrying cost follows the cost; the cost ratio
above the top anchor is kept. Each record year is one dated step of the fit's price series, so
the fit scores records through the same `choiceRow` on the step of their year. An index is held
at its nearest covered year outside its years (the value index has no 2026, so 2026 records take
2025's value). Only the fit reads these indices: the shipped simulation keeps today's one step,
and no index value is written to the dataset. The value index is public domain and sits in `era-market.ts` (`ERA_VALUE_INDEX`); the cost index's values are not in the repository: the calibration step reads them from the locked `dgs-ccci` source and passes them to `eraRatios`.

| Index       | Source                                                                                                                                                                                                                                                                  | Years                                        | Licence                                                                                                   | Tier                                         |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- | --------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| V(y), value | FHFA House Price Index for counties, all-transactions, annual, San Francisco County (06075), column F; read 2026-11-26 (<https://www.fhfa.gov/hpi/download/annual/hpi_at_county.csv>)                                                                                   | 2007 to 2025                                 | U.S. government work, public domain                                                                       | 1 (its use for new apartments: an inference) |
| C(y), cost  | DGS California Construction Cost Index (the average of ENR's Building Cost Index for San Francisco and Los Angeles), mean of the monthly values per year; the `dgs-ccci` lock entry, fetched into the raw cache (`pipeline/sources/dgs.ts`, [pipeline.md](pipeline.md)) | 2001 to the current year (its months so far) | not stated on the page; built from ENR data, so it is fetched, never committed, and used for the fit only | 1                                            |

The assessor roll was tried first for the value index (evidence order: per record before
official aggregates): the median value per square foot of buildings of 5 or more homes on their
first roll after completion, by roll year. It rises from 173 to 712 dollars a square foot from
roll year 2015 to 2025 (5 to 37 buildings a year), about four times, against the FHFA index's
1.34 times; no sales series shows that rise, so a new building's first assessment does not track
its market by year, and the roll is not used here (it still gives `locationValue`, an index
against each roll year's own median).

**The affordable rule** (`affordableRule`). 'most-homes' (rule A) exactly when the affordable
cohort's mean built height ÷ limit exceeds the private mean by more than 2 SE of the difference
(`record-targets.json` `cohort`), else 'market'. Without a measurable difference (no cohort
records) it is 'market' at tier 4.

**Start features** (`choiceFeatures` in `choose.ts`, one function for the panel, the fits and the
run time): `potentialRatio` = expected homes ÷ max(existing, 1), `storiesGap` =
expected stories − existing stories, and `valueOverCost` (`valueOverCostOf`) = the lot's
`locationValue` over the least (costPerHome + carryPerHome) ÷ valuePerHome among the allowed
options that gain a home after the cap: 1 is break-even, and a higher cap never lowers it. The
panel takes them at each row's base stories and base cap (`withChoiceFeatures`, `panel.ts`); the
FZP application at the envelope, with no cap on Local Program parcels and the base cap elsewhere.
With no gaining option all three come from empty expectations: ratio 0, gap −existing stories,
value over cost 0. `valueOverCost` bins start `[0, 0.6, 0.7, 0.8, 0.9, 1, 1.1, 1.25]` (tier 4).
The start model has no `choiceMargin` term: `choiceFeatures` still returns the margin, the
calibration check names a model that carries the term (`initiation: the start model has a
choiceMargin term`), and `parseCalibration` still reads one.

**The price lag** (`fitStartResponse`, `initiation.ts`). The panel prices `valueOverCost` at each
record year's market (`yearPricesContext`, `eraPrices`) taken `L` months before the roll year;
the fit runs at each lag of `VALUE_LAGS` (0, 12 and 24 months) and the lag with the highest
log-likelihood of the panel's cells ships as `initiation.valueLagMonths`, the shorter on a tie
within `LAG_TIE` 0.5 (tier 4). At run time a frame's start odds read the cost step in force
`valueLagMonths` before its month (`oddsStep`, read through `oddsStepOf` in `rates.ts`; step 0 at
the earliest), and sizes and prices read `choiceStep`. A calibration with no lag reads 0.

**Pooled falls** (`fitPooled`, `initiation.ts`). For `potentialRatio`, `storiesGap` and
`valueOverCost` in that order (`POOLED_FEATURES`), from the lowest bin, the first neighbouring pair
whose higher bin's coefficient is below the lower's is pooled, whatever the size of the fall, and
the model is refitted. The scan restarts after each pooling and ends on a pass that finds no fall,
so none of the three curves falls. The report lists every pooling with its fall and the standard
error of the difference before it. `initiation.keptFalls` ships empty; a calibration that carries
kept falls still parses. A feature pooled to one bin has no part in start odds.

## The run time

The world engine reads `options.bin` (`SimInput.options`, loaded and checked against parcels.bin
by `loadSimInput`) and `calibration.choice` and `heightTime` (`buildSimInput` refuses a
calibration without them). A view's cap per lot is `ScenarioParcels.fzpCap` (`NULL_CAP` none), the
parcels.bin column (`sfh-scenario/2`); `baseZoning` sets it to `baseCap`, a lever view to its
table's cap.

- **Precompute** (`precomputeOf`, `world/input/build.ts`). The choice context is
  `choiceCtxOf(options, choice, heightTime)`; its steps are the union of the price and
  height-time `from` days. Per step (`columns(step)`, built for the step in force at the dataset
  date with the precompute and for any other on its first call), every hosting lot keeps
  `expectations` at its envelope and cap against its existing homes (`expHomes`, `expStories`,
  `valueOverCost`, `gains`, `best`) and its initiation logit on `featuresOf` those expectations. A
  lot no allowed option gains on has no logit. `logit` is the step in force at the dataset date;
  later cost-step days join `segments.days`, each segment reading its own step's rates
  (`stepRates`). Frames carry `choiceStep` (the compiler's step on the month's first day) and,
  where it differs, `oddsStep`; start odds read that step's logits (`rates.ts` `logitsAt`,
  `oddsStepOf`); a change of step replans every free lot, as a market change does.
- **A start** (`world.ts`) builds the market choice row for the cost step of the frame of its
  lot-month's first day (`choiceStep`, the step the funded clocks and the shadows read) against
  the homes there now (0 once demolished), draws `u = drawOn(stream, P.SIZE, 0)` and starts
  `pickOption`'s option: units its clipped homes, stories and type its own. Where the density
  bonus is open (`bonusOpenOn`) it then draws `P.BONUS` and may take a bonus row instead
  ([world-core.md](world-core.md), [bonus.md](bonus.md)). The row keeps the option index (`level`,
  Uint16), `btype` and `optCap`; `top` is the most homes an allowed option holds. No gaining
  option makes the lot `LOT_DONE`.
- **Revisions** (`stage.ts`) keep the ratio draw: units = clamp(round(ratio × units), existing +
  1, most homes of the row's type among the allowed options); the row moves to the same-type
  option with the fewest homes that holds them.
- **Durations** (`heightMultiplier`): the band multiplier of the row's latest stories, on the
  `heightTime` step in force on the stage entry, scales the time still to run of `permitIssued`
  and `construction` (rows with unknown stories: 1).
- **Capacity** is rule A (`lotCapacity`, `netCapacity`, `capacityOf` in
  `levers/resolve.ts`): the most homes an allowed option holds after the cap less the homes there
  now. The room box, `leverCapacity` and the runner's `capacity()` all count it. A lever view
  hosts a lot only where an allowed option gains a home after the cap (`parcelsView`).
- **Levers** need no recompute: the gross table, the chunk recompute (`levers/recompute.ts`) and
  the compiler's `YieldSource` are gone; a lever envelope reads the same option rows.
- **Affordable sizes, prices and parking**: a market start's size is the market choice row's pick at
  the frame's step; an affordable start's follows `affordableRule` ('most-homes' or 'market';
  `sizeIn`, `src/lib/sim/world/affordable.ts`); either may take the bonus. A City site call and a
  sponsor's own project take their buildings from the same file: a City site builds its lot's own
  affordable building (`affordableBuilding`), a sponsor's own project the largest option of at most
  the homes drawn (`affordableUpTo`; [finance-engine.md](finance-engine.md)). A row of the money system is priced by its option on
  the price step of the cost step its size was drawn at (`money/price.ts`,
  [world-funding.md](world-funding.md)), and parking reads the priced prototype of the lot's most
  likely option at the frame's cost step (`columns(choiceStep).best`, [cars.md](cars.md)). Only recorded projects with no type keep `prototypeFor`'s binning; the
  build counts them as `projects.no_type`.

**The formats** (Task 9b). parcels.bin (`sfh-scenario/2`) carries `fzpCap` and no fill-level
yields, `potentialRatio` or `storiesGap`; policy.bin (`sfh-policy/2`) no yields and no FZP cap;
gross.bin is gone. Each decoder refuses the major before. The pipeline's hostable flags, the
panel's `base_yield` and `hostable_base`, the SB 79 and current-law layers and V17, V32 and V33
read the option rows (`envelope-row.ts` `topHomesAt` and `envelopeRow`). The hostable flags stay
cap-free (partner ruling, option c): a lot hosts where an option at or below its envelope has
more homes than now; the run time's view applies the cap (rule A).

**The drawn building** (Task 11). Each simulated revision carries its option (`Schedule.revisions[k].option`, from the revision table's `revLevel`), and `massingFor` masses it with
`generateForm` at the option's form and stories, so the map and the card draw exactly the
option's homes, stories and plates (`massing.footprint.spec.ts` checks every option of the mini
city). The memo key is `simKey(parcelId, form, stories, plates)`. A unit cap or a revision's
ratio draw can leave a project fewer homes than its option holds; the building drawn is still
the option's. Recorded projects keep `generateForUnits` at their stories. The paint preview draws
each lot's `mostHomes` option at the painted stories.

**Value over cost and the market slope.** Both read cost against value, so they can count one
change twice once costs move over time. The slope is read from the `valueOverCost` term itself
([market.md](market.md)), and report section 11 gives the Pearson correlation, over the priced
private starts of the slope's weight years, of `valueOverCost` with the slope's cost share of the
start's prototype (`uncoveredPerHome ÷ costPerHome`).

**Live figures** (dataset `2026-12-04-fd00b53d`, calibration report sections 5, 11 and 16):

- choiceSpread 0.0923412, tier 2, fitted inside the search, from 532 records (783 measured, 2
  without a panel row, 192 over their limit, 57 with no gaining option; the affordable rule is
  'market', so no cohort record is left out), each at its own year's market. Log-likelihood
  -1496.83 at 0.01, -698.335 at 0.1, -712.17 at 1, -713.62 at 10, -713.758 at 100; -698.181 at the
  fit.
- Affordable rule 'market': affordable mean 1.24753 (n = 37), private 1.07185 (n = 451), difference
  0.175682 against 2 SE = 0.198063.
- Price lag 0 months, shipped. Log-likelihood -12016.665 at lag 0, -12073.550 at 12 and -12096.373
  at 24.
- Poolings (feature, bins, fall, standard error): `potentialRatio` 1 and 1.5 (0.685272, 0.132150),
  then 0 with 1, 2, 3, 5, 10 and 20 in turn (0.127411, 0.225689; 0.0469163, 0.0927003; 0.323172,
  0.0961361; 0.265267, 0.0964672; 0.651565, 0.131853; 0.344529, 0.120736); `storiesGap` -100 and 0
  (0.222400, 0.110203), 1 and 2 (0.529789, 0.0859306), -100 and 1 (0.0909767, 0.0707695), -100 and
  3 (0.0291178, 0.0960139); `valueOverCost` 0.6 and 0.7 (0.198414, 0.146497), 1 and 1.1 (0.103527,
  0.0977715).
- `potentialRatio` ends as one bin, so it has no part in start odds. A change of room or stories
  acts through `storiesGap`, which ships on edges -100, 5, 10 (coefficients -0.305286, -0.135622,
  0.440908), and through `valueOverCost`, on edges 0, 0.6, 0.8, 0.9, 1, 1.25 (coefficients
  -1.54596, -0.257821, 0.131559, 0.319362, 0.662796, 0.690063).
- `valueOverCost` against the slope's cost share: r = -0.126087 over 201 priced private starts.
- Height bands merge to ≤ 4, 5 to 7 and 8+; construction months 25.96, 26.19, 23.69.
- `today.all` -0.32859, `today.private` -0.403313; persistence 0.664959 (SE 0.181036); slope
  1.26107 beside its cross-checks 11.4345 and 1.97493, and a gap to `today.all` of 0.96074
  ([market.md](market.md)).

**V25** (`choiceOutcomes`, `invariants.ts`) checks both keys: one step each from `asOf`, a
spread above 0, a known affordable rule, positive anchors and cost ratio, carrying in [0, 1],
band edges ascending to 999 with one positive multiplier and non-negative months per band, and
every provenance at tier 0 to 4 with tier 4 labelled invented.

## The record check and the cap report (`scripts/record-check.ts`, `scripts/cap-measure.ts`)

`record-check` is the spec's acceptance test. It loads a dataset directory, or a published version
(`--version <v> [--from <origin>]`), with the timeline host's
loader (`loadDataset`), compiles the empty document as the host does (brush lots resolved by
`resolveBrushRows`, as the host's brush service resolves them), and steps one world with the
dataset's core (funding and cars) on the host's seed through model month 120. Every simulated row
(`ORIGIN_SIM`) becomes a `SimProject`: its first stage's day, stories and homes now, the envelope
stories its start was allowed (`env`), its type (`btype`), its lot's area, its cohort (`kind`) and
the days it entered `permitIssued`, `construction` and `complete`. `simStats` then computes each
statistic over the window of those 120 months as `recordTargets` computes it over the records:

| Check                    | Simulated population                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Status                                   |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| Height ÷ limit by bucket | starts in the window: stories ÷ `env` (uncapped, as Task 5's records), by `LIMIT_BUCKETS`; mean (± 0.10) and share ≥ 0.9 (2 SE) against every record of the bucket; a report line per bucket gives the share of its records built over their limit, and two more give the same mean and share against the records built at or under their limit (`inLimitHeightRatio`)                                                                                                                                                     | checked where the records' n ≥ 30        |
| Code limits              | starts in the window: Type V above 6, Type III above 8                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | exact: any one misses                    |
| Type I at 8 to 12        | permits issued in the window (entered `permitIssued`) at 8 to 12 stories                                                                                                                                                                                                                                                                                                                                                                                                                                                   | checked (2 SE)                           |
| Type shares by band      | the same permits by `HEIGHT_BANDS` and type                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | report                                   |
| Stage medians by band    | `permitIssued` (issued to construction) and `construction` (construction to completion), over the run's market rows (the affordable rows' months to construction are reported apart, [testing.md](testing.md)): spells entered in the window and completed by its end (ruling F8), against targets on the spells the height-time fit uses (`stageMonthTargets`: entered 2015 on, purge-censored, both ends recorded; the spec's Call, fits and checks on the same intervals), not `record-targets.json`'s latest ten years | checked (2 SE)                           |
| Issued to completion     | the two stages summed per project, beside the raw pull's 28.4, 36.8, 36.5, 33.7 and 40.1 months                                                                                                                                                                                                                                                                                                                                                                                                                            | report                                   |
| Homes per project        | permits issued in the window for 10 or more homes, median by band                                                                                                                                                                                                                                                                                                                                                                                                                                                          | checked (2 SE)                           |
| Large lots               | permits issued on lots of 1,500 m² or more with `env` ≥ 13: Type I at 13 or more stories                                                                                                                                                                                                                                                                                                                                                                                                                                   | checked (2 SE) where n ≥ 30; report here |
| Cohorts                  | height ÷ limit, affordable (`kind` 1) and private, and their difference                                                                                                                                                                                                                                                                                                                                                                                                                                                    | report                                   |
| Over the limit by bucket | starts with bonus room: the share built over their limit and their median stories ÷ limit, against `overLimitTargets` ([bonus.md](bonus.md))                                                                                                                                                                                                                                                                                                                                                                               | checked where the records' n ≥ 30        |
| Funding                  | current law's homes with a bond and credit award a year, the mean of the first three calendar years after `asOf` (`fundingCheckLines`, `scripts/lib/funding-checks.ts`; [finance-engine.md](finance-engine.md))                                                                                                                                                                                                                                                                                                            | two checked, the rest report             |

The in-limit report lines are `recordTargets` run on the histories whose proposed stories are at
most their base stories at filing, read from `pipeline/.cache/derived/<v>/project-histories.json`
(with `--version`, from the published version; `--histories <file>` overrides it; an `asOf` other than the targets' is refused, exit 2). The run
is on the dataset's default outlook ([outlook.md](outlook.md)). A checked target that the
simulation has no project for misses. A miss listed in `scripts/record-check-accepted.ts` (the
owner-accepted lines below, by line key, with the ruling's date and dataset) prints as `accepted`
and does not fail the check; any other miss exits 1, and a listed line that passes again is
printed so it can be dropped. `checkLines(targets, sim, inLimit)`, `stageMonthTargets`,
`acceptMisses` and `recordExit(lines)` are the pure parts its spec tests. The record check is one
of the three upload checks, which run together ([pipeline.md](pipeline.md)).

`cap-measure` runs the same runner over the whole window (480 months) with the score series fed
as the ensemble's plain loop feeds it, so `rows[i].completedNet` is the view's row for row (its spec
checks this against `openEngine` on fixture-0; on `2026-11-27-3abc9cb0` the 480 current-law rows
agree exactly). The transit rule is one policy (`TRANSIT_RULE_ID`) with all four stop types at
805 m; "Every policy" is `catalogueDoc(cal, POLICY_KEYS)`, the game's twelve policies on, with every
band of its transit policies set to the cap, on the default outlook or `--outlook <id>`. The old
figures (`OLD_FIGURES`) are the taller-caps report's engine runs on `2026-11-25-76c90397`, whose
third row was the points game's full tree, not the catalogue.

**Live figures** (dataset `2026-12-04-fd00b53d`; records 2016-12-04 to 2026-12-04). Record check: 15
pass, 0 miss, 11 accepted, 91 report, exit 0. Against every record the height ÷ limit means are
1.028 (n 381), 1.232 (n 91), 1.159 (n 40), 1.103 (n 11) and 0.914 (n 37) for ≤ 4, ≤ 6, ≤ 8, ≤ 12 and
above 12, against sim 0.890 (n 205), 0.892 (n 64), 0.815 (n 28), 0.865 (n 14) and 0.522 (n 46) on
lots open to the bonus; starts on Local Program lots print apart (0.663, 0.678, 0.613, 0.417 and
0.295). The share of records built over their limit is 0.194, 0.495, 0.350, 0.273 and 0.324; the
share of starts over the limit on bonus-open lots is 0.185, 0.396, 0.280, 0.500 and 0.471. The code
limits pass (no V above 6, no III above 8 among 596 starts), as do every checked stage line, the
share at 0.9 or more at ≤ 8, the over-limit shares at ≤ 4, ≤ 6 and ≤ 8, homes per project at ≤ 4
(16, n 58, against 24 ± 10.0) and ≤ 7 (41, n 57, against 57 ± 24.4), and the checked money line
(homes awarded a year, 584.3 against 671.2 ± 226.5). Every median line (homes per project, the
median stories over limit, the stage months) is judged on two standard errors of the difference, 2 ×
√(se_t² + se_s²), the simulated side's from 1.25 × IQR ÷ (1.35 × √n) (conductor-12).

Cap report on `2026-12-04-fd00b53d` (`controller-low`), net completed homes beside
`2026-11-25-76c90397`'s (its 2040 and 2066 figures), a report line, never a gate:

| Run                      | December 2040 | 2040, old | November 2066 | 2066, old | Starts V / III / I (n)  |
| ------------------------ | ------------- | --------- | ------------- | --------- | ----------------------- |
| Current law              | 50,070        | 47,502    | 112,289       | 79,338    | 50% / 40% / 10% (3,611) |
| Transit rule, 12 stories | 61,541        | 63,092    | 174,313       | 138,298   | 18% / 49% / 33% (4,152) |
| Transit rule, 13 stories | 62,064        | 60,832    | 189,348       | 126,709   | 18% / 49% / 34% (4,183) |
| Transit rule, 16 stories | 65,003        | 61,648    | 213,891       | 135,976   | 17% / 47% / 36% (4,290) |
| Transit rule, 20 stories | 68,358        | 63,950    | 253,268       | 140,339   | 16% / 46% / 38% (4,411) |
| Transit rule, 40 stories | 80,208        | 68,106    | 342,306       | 156,754   | 16% / 44% / 39% (4,524) |
| Transit rule, 80 stories | 70,027        | 73,248    | 313,139       | 182,282   | 17% / 45% / 39% (4,539) |
| Every policy, 12 stories | 74,363        | 80,685    | 203,815       | 165,058   | 18% / 49% / 33% (4,194) |
| Every policy, 13 stories | 75,123        | 75,920    | 210,651       | 157,445   | 18% / 48% / 34% (4,226) |
| Every policy, 16 stories | 79,443        | 79,489    | 239,673       | 167,549   | 17% / 47% / 36% (4,337) |
| Every policy, 20 stories | 84,192        | 83,391    | 279,858       | 171,072   | 17% / 45% / 38% (4,459) |
| Every policy, 40 stories | 104,485       | 89,249    | 396,483       | 197,592   | 17% / 44% / 39% (4,563) |
| Every policy, 80 stories | 86,679        | 97,777    | 364,835       | 222,488   | 17% / 45% / 38% (4,575) |

## Known misses

These eleven lines are listed in `scripts/record-check-accepted.ts`, and the record check prints
them as `accepted`. Figures are on `2026-12-04-fd00b53d`. The height lines rest on ruling closing-21
(2026-11-28): each misses short and stays accepted only while its bucket's share over the limit, on
lots open to the bonus, passes or is a report line, and no bonus start stands above its envelope's
stories. Both hold on this dataset: 0.185, 0.396 and 0.280 pass at ≤ 4, ≤ 6 and ≤ 8, ≤ 12 and above
12 are report lines, and no bonus start stands above its envelope. The reasons are closing-21's:
**beyond the bonus envelope** (records built over their limit by waivers, special use districts or
the near-transit increase stand taller than any envelope; any bucket), **no room above the limit** (a
tall-limit lot's options end at its physical maximum; above 12 stories only) and **today's market**
(ordinary starts build lower against their limit than the records within theirs). Under closing-24
today's market covers a bucket's line only when the same line over starts within their limit also
misses short against records within theirs. `Type I share 8 to 12 stories` rests on ruling
closing-29: prototype B, which prices 8 stories, is a modified Type III, so a start may take Type III
there; it stays only while every non-Type-I start in the band is Type III at exactly 8 stories (on
this dataset the band's 23 starts are 21 Type I and 2 Type III). `height ÷ limit above 12: share ≥
0.9` rests on ruling closing-16 (on this dataset): it takes the reason and standing conditions of the
same bucket's mean line, and stays only while the report line over records within their limit does
not miss short (0.174 against 0.160).

| Line                                   | Sim           | Records               | Records within their limit | Reason                                                             |
| -------------------------------------- | ------------- | --------------------- | -------------------------- | ------------------------------------------------------------------ |
| height ÷ limit ≤ 4: mean               | 0.890 (n 205) | 1.028 ± 0.100 (n 381) | 0.902 (n 307)              | beyond the bonus envelope; today's market (closing-21)             |
| height ÷ limit ≤ 4: share ≥ 0.9        | 0.566 (n 205) | 0.761 ± 0.074 (n 381) | 0.704 (n 307)              | today's market (closing-21)                                        |
| height ÷ limit ≤ 6: mean               | 0.892 (n 64)  | 1.232 ± 0.100 (n 91)  | 0.843 (n 46)               | beyond the bonus envelope; today's market (closing-21, closing-24) |
| height ÷ limit ≤ 6: share ≥ 0.9        | 0.469 (n 64)  | 0.725 ± 0.146 (n 91)  | 0.457 (n 46)               | beyond the bonus envelope; today's market (closing-21, closing-24) |
| height ÷ limit ≤ 8: mean               | 0.815 (n 28)  | 1.159 ± 0.100 (n 40)  | 0.749 (n 26)               | beyond the bonus envelope (closing-21)                             |
| height ÷ limit above 12: mean          | 0.522 (n 46)  | 0.914 ± 0.100 (n 37)  | 0.548 (n 25)               | beyond the bonus envelope; no room above the limit (closing-21)    |
| height ÷ limit above 12: share ≥ 0.9   | 0.174 (n 46)  | 0.432 ± 0.219 (n 37)  | 0.160 (n 25)               | beyond the bonus envelope; no room above the limit (closing-16)    |
| over limit ≤ 4: median stories ÷ limit | 1.333 (n 38)  | 1.500 ± 0.123 (n 63)  | —                          | the affordable height rule (closing-28)                            |
| over limit ≤ 6: median stories ÷ limit | 1.200 (n 21)  | 1.500 ± 0.121 (n 38)  | —                          | beyond the bonus envelope (closing-21)                             |
| Type I share 8 to 12 stories           | 0.913 (n 23)  | 0.984 ± 0.033 (n 61)  | —                          | Type III at 8 stories (closing-29)                                 |
| homes per project ≤ 12 stories         | 66 (n 23)     | 101 ± 31.6 (n 54)     | —                          | market sizes; the City's sites (closing-27, closing-32)            |

**`over limit ≤ 4: median stories ÷ limit`, a stated limit** (ruling closing-28, given on
`2026-12-04-fd00b53d`, where the line read 1.333 against a floor of 1.377). An affordable building
takes its height by the dataset's affordable rule, a land-value draw, and not by most homes, so it
can stand under the top of its lot's envelope. The entry keeps the standing conditions of `over
limit ≤ 6: median stories ÷ limit`, and stays only while the line misses short and an affordable row
of the bucket, at or under the run's median, stands under the top of its lot's affordable bonus
envelope. On this dataset: rows 885 and 1046 each stand at 5 stories of a 7-story envelope; the
over-limit shares at ≤ 4 and ≤ 6 pass; 0 bonus starts stand above their envelopes. Where the line
misses with no such row, a question for the owner. A follow-up package takes up the City's site
heights (closing-32).

**`homes per project ≤ 12 stories`, a stated limit** (ruling closing-27, given on
`2026-12-04-fd00b53d`, where the line read 66 against a floor of 74.0). The line counts every row,
no kind left out. Two reasons: the market rows' homes in the band come from the building choice,
which is older than this package; and the City's sites are too few and smaller in the band, because
the site draw is even over the admitted lots (tier 4). The entry stays only while the line misses
short and both reasons hold, each read by a script in `scripts/`. The market part: the run's market
rows of the band alone have a median under the floor (62.5, n 18, against 69.4). The City part
(closing-32): `siteDraw` is null, and the run's call sites of the ten years are fewer in the band
than the record's by share (5 of 26, 0.192, against 6 of 10, 0.600), or smaller there by median
homes (102 against 131.5); the record's are the recorded call sites whose stories are on record.
Where the line misses and either part does not hold, a question for the owner with the scripts'
figures. A follow-up package takes up the building choice's market sizes and the City's site draw
(closing-27, closing-32).

The height ÷ limit lines leave out starts on lots the Local Program bars from the bonus; those
print as their own report lines.

Open notes:

- **The cost index's licence.** The DGS California Construction Cost Index page states no terms of
  use, and the index derives from ENR's Building Cost Index. Its values are fetched into the raw
  cache and pinned in the lock (`dgs-ccci`), never committed or shipped. Ruling: the CSV may be
  archived in R2 under `sources/`, a private cache copy that is not served (only `data/` is
  public); its values are never shipped.
- **Value over cost and the market slope.** `valueOverCost` correlates r = -0.126087 with the
  slope's cost share over 201 priced private starts (calibration report section 11).

## Location value (`pipeline/lib/location-value.ts`, `86_location_value.sql`)

`locationValueByLot(db)` runs after the scenario SQL, on `parcels` and `sc_roll_agg` (one row per
current parcel and roll year, condo units summed, `80_scenario.sql`). A building is a parcel whose
roll shows 5 or more homes (`LOCATION_VALUE.minHomes`: a multi-home developer does not sell
single-family homes) built in or after 2015 (`minYearBuilt`), read on its first roll after the
completion year: the roll of that year can assess a part-built building, and the next lien date
assesses it complete, at market value. Hotels, non-taxable parcels (status N) and parcels with no
assessed value are left out; a building with no floor area is counted
(`locationValue.no_area`) and left out.

Its value is (land + improvement) per m² of floor area (the roll's `property_area`), not per home:
unit sizes differ by neighbourhood, and an option's homes already carry its size. Its index is
that value over the reference of its roll year: the median of the buildings first assessed that
year, or, for a year with fewer than 10 (`poolMinN`), of those in the 3-year window centred on
it (at the ends of the roll, the years that exist). So prices over time drop out and the citywide
figure is 1.

Per Analysis Neighborhood the median index (`raw`, 1 with no building) is shrunk to 1:
`shrunk = (n × raw + 10) ÷ (n + 10)`. The 10 (`LOCATION_VALUE.shrink`) is tier 4, invented: it
keeps an area with a few new buildings near the citywide figure without a cliff. Every lot takes
its neighbourhood's `shrunk`; a lot with no neighbourhood takes 1. The build reports
`locationValue.buildings`, `locationValue.neighborhoods`, `locationValue.thin` (neighbourhoods
with n < 10) and `locationValue.no_area`.

The build calls it in the options step, which writes each lot's value into `options.bin`. A
district parcel is one lot id, so it takes its own value; no rule across its member lots is needed.
On `2026-11-27-b3038992` (live, unpublished): `locationValue.buildings` 114,
`locationValue.no_area` 9, `locationValue.neighborhoods` 41, `locationValue.thin` 38. Lot values
run from 0.919 to 1.378 over 155,020 lots; 25,552 lots sit at exactly 1 (no neighbourhood, or a
neighbourhood with no building).

## The codec (`src/lib/data/option-table.ts`, `sfh-options/1`)

`optionTableOf(datasetVersion, rows, rowsHash?)` packs one row per scenario row, each `{ options,
locationValue }`, into flat columns: `offset` (count + 1), per option `type` and `form`
(codes into `BUILDING_TYPES` and `BUILDING_FORMS`), `stories`, `plates` and `homes`
(`Uint16Array`; plates too, since a district tower sums its lots' plates), and per row
`locationValue` (`Float32Array`). It throws a RangeError for a row of more than
`OPTIONS_MAX_PER_LOT` (1,023) options, homes or plates above 65,535, stories above 255, or a
row whose stories fall; the run time reads a row's allowed options as the prefix
up to the cap.

Wire format (deflate-raw): ASCII `SFHO`, u8 version; then, in version 1, u8 length and the
ASCII `datasetVersion`, or, in version 2, which names no dataset version, u32le `idsHash`
(`column-file.ts`) of the ids of the table's rows; then u32le row count, then per row u16le n,
f32le `locationValue` and n options of (u8 type, u8 form, u8 stories, LEB128 plates, LEB128 homes).
The pipeline writes version 2, for live builds and fixtures; older published datasets hold
version 1, and the reader takes both. `optionTableOf` with a `datasetVersion` makes a version 1
table; with `null` it makes a version 2 one, which needs its `idsHash` (the third argument).
`decodeOptionPayload` gives `idsHash` null for version 1 and `datasetVersion` null for version 2, throws
`options: truncated …` on a short payload and rejects bad magic, versions, codes, row lengths,
story order and trailing bytes. `readOptionTable(body)` inflates and decodes;
`optionTableProblem(t, parcels)` names a table that does not belong to `parcels.bin`: another row
count, another `datasetVersion` where both name one, or another lot list where the table holds a
hash.

The ids are the `parcels.bin` lot ids for `options.bin`. The pipeline's own `panel-options.bin`
has a row for each roll year a lot's inputs changed, so its hash is over the entries of
`panel-options-keys.json`, each as JSON.
