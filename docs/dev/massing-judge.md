# The massing judge

`massing/` scores how San Francisco-like simulated buildings look, against real buildings since 1901, and compares the generator's strategies by that score. It is a report, never a gate, and it is outside the dataset version: nothing in `src/` or `pipeline/` imports it (`massing/boundary.spec.ts`).

## Commands

| Command                                                                                              | Does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npx tsx massing/cli.ts build [--force] [--write-sample]`                                            | The real buildings into `<cache root>/massing/population/<key>/`; reused while the key holds, `--force` builds again; `--write-sample` writes `massing/test/sample.json`; prints `other`'s share of built floor per band (Parts). Exit 2 when a raw file does not match the lock (`npm run pipeline -- fetch --restore`).                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `npx tsx massing/cli.ts score [<strategy>...] [--seed <n>] [--reuse] [--group <g>] [--write-report]` | Each strategy (default every one in `STRATEGIES`) over the five folds, its run and score to `<cache root>/massing/runs/<population key>-<measures key>-<seed>/<strategy>.v<version>.json.gz` (`--reuse` reads a file of the strategy's current version instead of running it), and the report with the real-against-real control beside it; `--write-report` also writes `massing/data/report.md`, and is refused (exit 2) unless every strategy in `STRATEGIES` is scored, so the committed report is never replaced by some of them. Seed 0 by default. `--group <g>` (0 to 4) runs and scores one hidden group, its control on the same group, into the run folder `…-<seed>-g<g>`; it is refused with `--write-report` (exit 2: the committed report holds five groups). |
| `npx tsx massing/cli.ts pairs [--port <n>] [--new] [--file <path>]`                                  | The blind pairs page on `http://127.0.0.1:4180/` (Blind pairs): resumes the latest set in `massing/data/picks/` (from its judged file: no run file needed), `--new` starts another beside it, `--file` names one elsewhere (a spot sheet too); a set it makes gets its judged file at once (Blind pairs, the judged file). Exit 1 when the port is taken, 2 when the population or a strategy's seed-0 run for these measures is missing or the picks file no longer matches them.                                                                                                                                                                                                                                                                                           |
| `npx tsx massing/cli.ts pairs --new --strategies <a,b> --per-strategy <10\|20>`                      | A new set of those strategies only (`--new` required), 10 or 20 pairs each (20 by `SHEET_BY_BAND`, 8, 6 and 6 from bands 1 to 3; another number exits 2), leaving out every lot of every set in `massing/data/picks` and `massing/data/spot` (`shownLots`); its judged file is kept at once.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `npx tsx massing/cli.ts spot sheet <strategy> [--group <g>]`                                         | A sheet of 20 blind pairs of one strategy's seed-0 run (`--group` reads the one-group run `…-0-g<g>`) into `massing/data/spot/`, its judged file kept at once, and its pictures into `<cache root>/massing/spot/<set name>/`; prints both. Exit 2 when the strategy's run file is missing (the message names the `score` line).                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `npx tsx massing/cli.ts spot pictures <set>`                                                         | Draws a set's pictures again (a path, or a file name in `massing/data/spot` or `massing/data/picks`; the first 40 too), from the set's judged file for the tree's measures.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `npx tsx massing/cli.ts spot take <set> --reader <name> [--model <id>] <file>`                       | Keeps a reader's reading of a set (one line a pair, Spot checks) as `massing/data/spot/<set's folder>-<set name>.reading-<reader>.json`, once; exit 2 when a pair is missing, repeated or unknown or a line is not a pick.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `npx tsx massing/cli.ts spot leads <set> --reader <name\|partner>`                                   | Prints the reader's share right, its agreement with the partner (when the set holds the partner's picks) and its leads, one line each (Spot checks). Reads the set's judged file; nothing is scored.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `npx tsx massing/cli.ts pairs keep [--rejudge] [--file <path>]`                                      | Writes the judged file of a set made before judged files (default the newest set), from the run files it was made on, once; exit 2 when a pair's form no longer matches its digest, the set's runs are not the tree's, or the file exists. `--rejudge` writes the set's file for the tree's measures instead (`<set>.judged-<measures key>.json.gz`), from the tree's seed-0 runs and scores (Blind pairs, the judged file); the same refusals.                                                                                                                                                                                                                                                                                                                              |
| `npx tsx massing/cli.ts proof [--checks 1,2,3,4] [--file <set>]`                                     | The proof checks named (default 1 to 3, with a line saying check 4 needs `--checks 4`), one line per result; the first check that fails stops the run, exit 1. Check 4 reads the partner's newest finished picks (or the set `--file` names, any folder; `--file` without check 4 exits 2) and their judged file, the tree's measures' when one is kept, never the cache; exit 2 with none, or when the judge it checked is not the tree's.                                                                                                                                                                                                                                                                                                                                  |
| `npx tsx massing/cli.ts flair [--run <runs dir name>]`                                               | Edge flair by size band for the real sample and for each strategy's run lots (from its run file in the folder, default the tree's seed 0; a strategy with none prints `<id>: no run file` to stderr and is left out): the share of buildings with a strict bay, the strict bays and loose features per 10 m of street face, the share with a loose feature, street jogs per 10 m, the share with a small roof part. Reads the repository and the cache only; a report, never a gate.                                                                                                                                                                                                                                                                                         |
| `npx tsx massing/cli.ts sides sheet [--seed <n>]`                                                    | A sheet of 60 lots of groups 1 to 4 (Sides, The sheet) into `massing/data/sides/<date>-sheet.json` and one picture a lot, `lot-01.png` …, into `<cache root>/massing/sides/<date>/`; prints both. Refused (exit 2) when that day's sheet exists, or when the population's work database is missing (the message names `build`).                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `npx tsx massing/cli.ts sides take <sheet> --reader <name> [--model <id>] <file>`                    | Keeps a reader's reading of a sheet (one line a lot) as `<sheet>.reading-<reader>.json`, once; exit 2 when a lot is missing, repeated or unknown, a label is not street, side or rear, or a side is not one of the lot's.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `npx tsx massing/cli.ts sides report <sheet> --reader <name>`                                        | Prints lots and lots wrong by pattern, each wrong lot with its note, and `PASS` when at most 3 of the 60 are wrong, else `FAIL` (exit 1).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `npx tsx massing/cli.ts imagery look [--sizes <file>] <tile-index>...`                               | Per tile index (`--sizes` names a file of `<tile name> <bytes>` lines for an index with no sizes; shapefile, zipped shapefile, GeoPackage or GeoJSON): the population's lots one tile holds whole, of how many, the share, and the tiles holding at least one lot with names, sizes and their total. Exit 2 with no index, no population or an unreadable index.                                                                                                                                                                                                                                                                                                                                                                                                             |

## The real buildings

`massing/population/` builds the population every later step learns from and is judged against. It reads six locked sources from the shared raw cache and never writes there: `datasf-parcels`, `datasf-neighborhoods`, `datasf-assessor-roll`, `overture-buildings` (each through the pipeline's `normalise`), `datasf-housing-production` (`readRows`) and the `building-boxes` artifact's `boxes.parquet`. Each raw file is checked against the lock first (`verifyRaw`).

- **Lots** are the map's: `05_macros.sql` and `10_parcels.sql` run on the normalised parcels and neighborhoods, so a lot is one `parcels` row (one per `mapblklot`, EPSG:7131, the map's label point).
- **Homes and year** (`lots.ts`, SQL): the latest `closed_roll_year` per `parcel_number`, joined by blklot to the lot (condo sublots included). Homes are the sum of `number_of_units`, year the earliest `year_property_built`, last year the latest; a year outside 1850 to its roll year is no year. Residential when a parcel's use is `SRES` or `MRES` or its class `RH`. Admitted: lot under 20,000 m², 2 or more homes, year 1901 or later, last year 2022 or earlier. The completion record adds a lot only where the roll shows fewer than two homes: homes summed, year of the first completion 1990 or later, the last 2022 or earlier, 2 or more homes.
- **`RH`** is "Residential Hotel & SRO" in the City's roll (use `COMH`), read on 2026-12-16 from `https://data.sf.gov/resource/wv5m-vpq2.json?$select=property_class_code,property_class_code_definition,use_code&$where=property_class_code='RH'&$group=property_class_code,property_class_code_definition,use_code`.
- **Shape** (`adapters.ts`, `boxesAdapter`): the Overture buildings sharing more than 15 m² and more than 30% of themselves with the lot; their box rows other than `front`, the whole footprint where the box geometry is NULL, clipped to the lot; boxes become columns tallest first. A lot whose buildings have no box row has no LiDAR shape. Box rows with an unreadable or non-positive height are refused when read and counted (`boxes.height-unreadable`).
- **The plain form** (`DETAIL`, `flat-3.1m-20m2-tidy`; `plainForm` in `geom/clean.ts`): steps under one story merged into the larger neighbour's top, roof parts under 20 m² folded in, then the outline tidy every strategy's solids get (`cleanSolids`, by hole-free pieces), then merged again, as a run reads a strategy's solids. Every real building and neighbour is kept in it, so the library, the hidden buildings and everything cut or drawn from them share one form. One more pass through splitHoles, `cleanSolids`, `solidsToMassing` and `simplifyToDetail` moves built ground and floor area by under 1% (`massing.spec.ts`). The tidy (`cleanSolids`) works a level (solids sharing a bottom) at a time. Each group (equal bottom, top and stories, tallest first) holds its rings in the lot, less what is taken and on its support. The level's ground is then simplified and opened whole, and a piece the opening takes stays unless it is on the building's outside: it stays when it touches no open ground outside, or when it touches a court or light well of 4 m² or more (a thin wall closing it), so nothing inside opens and no court opens or fills. The outline may straighten outward by the simplify, never into a hole. A group keeps each of its pieces with a body (4 m² or more after the opening); a piece too thin or small goes to the touching column of the level whose top is nearest its own (the longest shared edge breaks a tie), or stays when it touches none. So a tongue inside a building stays with its own column. Cracks under a centimetre that clipper's millimetre leaves between pieces go to the piece beside them, and corners beside edges under 5 mm that lie on the line are dropped. Rings under 1 cm² are dropped going into and out of clipper (`rings.ts`): one, a hole of collinear points, kept its union running until memory ran out. Properties held over the sample, odd lots and random stacks (`massing.spec.ts`): no new hole, every court of 4 m² or more kept, ground raised a story or more under 0.1%, no staircase run with a corner off the input's edges. `splitHoles` fills a hole under 0.01 m² rather than cut around it.
- **Street sides and front** (`street.ts`): a side is a street side when, at 20%, 50% and 80% along it, the points 2.5 m and 5 m outward both fall in no map lot (the lot itself included), at two places of the three. The front is the side direction (outward normals within cos 0.95) with the most street length, and in it the longest side. With no street side the longest side is the front, marked a street side, and the lot counts as a frame fallback.
- **Twin lots** (`sameGroundGroups`): two map lots are the same ground when they share more than half of the larger lot's area, so more than half of both (`sameGroundSql`, the one test for merging and for neighbours); any chain of such pairs is one building (a condo split over mapblklots, a lot drawn inside another). Before any rule its homes are summed over every lot of the group, its years are the earliest and latest, it is residential when any lot is, and completion rows on any of its lots count for it; it is kept once under the lowest lot id, the others in `twinIds`, and takes the largest lot's outline, label point and block (`outlineId`). A lot drawn over several others (a container) is the same ground as none of them; nor are lots that touch or overlap a little. One hand-kept exception, `NOT_SAME_GROUND` in `lots.ts`: 0300021 and 0300025 pass the rule but 0300025 is a container lot that also holds 0300022, its own building; the build warns when a listed pair no longer passes the rule.
- **Floor area** is the DETAIL massing's columns, area times top over 3.1 m (columns are disjoint: a merge closes only the seam between the two columns and never takes another's ground); it sets the band and the floor-per-home guard. Real and simulated buildings are sized the same way, at the level they are compared. The built share is the 1 m raster's built cells over its lot cells.
- **Removals**, each lot's first fault in this order, counted: no LiDAR shape; under 20% built; floor per home outside 15 to 320 m².
- **Sample** (`sample.ts`): in the two smaller bands the first 600 of each era by `fnv1a32('massing-sample:' + id)`, the two larger whole. Groups are `fnv1a32('massing-group:' + block) % 5`, the block as `SQL_BLOCK_OF`.
- **Neighbours**, for the sample only: the buildings of every map lot within 0.5 m of the outline, in the lot's frame, at DETAIL, never the building's own group or a lot on the same ground (counted, `neighbours.same-ground-lot`); twins beside it come once, by their outline lot. Each neighbour is cut back to what stands outside the lot and pieces under 15 m² are dropped, so a container lot over this one never brings this building back as its own neighbour. `neighbourLots` names the map lot each neighbour column stands on.

### The cache

`<cache root>/massing/population/<key>/` holds `population.json.gz` (the sample with its lots, massings and neighbours, and the counts), `lots.json.gz` (id, band, era and EPSG:7131 outline of every lot in the filtered population: `loadAllLots`), `report.md` (the tables below) and `work/` (the DuckDB file, the normalised parquet and links to the raw files under their lock names). The key is the sha256 of the six sources' file sha256s, `POPULATION_RULES_VERSION` and `DETAIL.id`; `loadPopulation` refuses a population drawn at another detail level, and `--force` normalises the parquet again. The geometry code is not hashed: `build.spec.ts` pins a digest of fixture boxes through `boxesToMassing`, `plainForm` and `rasterize`, and when it moves, raise `POPULATION_RULES_VERSION`, rebuild with `--force` and re-pin.

`massing/test/sample.json` (committed, about 120 KB) is 3 buildings a band, each from another group, chosen by `fnv1a32('massing-test-sample:' + id)`, rings to the millimetre.

### The run on 2026-12-16

Key `89d52a5c7206…` (rules version 4), 3 min 55 s on this machine (the frame and shape of 31,113 lots about 2 min, the sample's neighbours about 1.5 min). Rebuilt on 2026-12-17 at rules version 6 (key `2b6b94b912ec…`, 4 min 23 s; columns kept apart, neighbour lots named): every count below is unchanged, no building changed band, and 951 sample buildings changed floor area, at most 3747091 by −290 m² (−1.1%, overlapping columns no longer counted twice). Rebuilt again at rules version 7 (key `7437690b9d6f…`, 4 min 36 s; the tidy in the plain form): population 30,390 (3 lots left, 10 joined) and sample 4,448 (7 left, 5 joined); 61 lots changed band; in each band the median sample building lost under 0.04% of its floor, the 95th percentile at most 1.1%. Rebuilt at rules version 8 (key `a56acd892912…`, 4 min 47 s; courts, seams and heights kept through the tidy): the same counts. Against the rules version 6 detail form, no band gains a hole, hole area holds (20,237 m² in the largest band both times), ground raised a story or more is at most 0.02% of a band's ground, the median floor moves under 0.01%, and the buildings that lose over 5% (eight, all under 1,000 m²) lose parts under 1.5 m wide on their outside. The tables below are rules version 6's. The filtered population is 30,383 (the spec's 30,386):

| Size band (floor area) | 1901 to 1945 | 1946 to 1989 | 1990 to 2022 |    All |
| ---------------------- | -----------: | -----------: | -----------: | -----: |
| Under 500 m²           |       13,410 |        4,488 |          713 | 18,611 |
| 500 to 3,000 m²        |        7,451 |        2,789 |          682 | 10,922 |
| 3,000 to 10,000 m²     |          313 |          164 |          158 |    635 |
| 10,000 m² or more      |           16 |           80 |          119 |    215 |
| 42 m or taller         |           12 |           40 |           39 |     91 |

Candidates 31,113 (roll 31,010, completion record 103). Removed: no LiDAR shape 144, under 20% built 57, floor per home outside 529. Frame fallbacks 177, residential hotels 62, from the completion record 92. Twin groups 500 (1,006 lots), 323 of them kept, 132 in the sample. The sample is 4,450.

The spec's table counts the roll only. Without the 92 completion-record lots (44, 26, 12 and 10 in the four bands, all 1990 to 2022, 4 of them 42 m or taller) every band cell is within 4% of it but one building: 0304020 (twin 0304024, whose year is earlier) moves from 1946 to 1989 into 1901 to 1945, 16 against 15 in the largest band. The 42 m row's 1901 to 1945 cell is 12 against 14: floor area at DETAIL takes two over 320 m² a home (0097008: 319 raw, 328 at DETAIL; 0222009: 309 and 337).

## The judge

`massing/judge/` tells simulated buildings from real ones and says how, by guards beside the score. Nothing here is fitted on a building the judge then sees as real.

- **The forest** (`forest.ts`, `FOREST`): 100 trees of depth 8, leaves of 5 rows or more, the square root of the measures tried at each split, 16 thresholds drawn from the node's own values; seeded, no dependency. Each tree draws half its rows from each class, so a fold that leans to one class does not push its held rows' scores the other way. A row is one building's measures (every measure, `logHomes` included), real (0) or simulated (1).
- **Folds and libraries** (`folds.ts`, `library.ts`): the five groups by block. For each group in turn the other four are the library, the only buildings a strategy sees, and every table fitted to real buildings (floor per home, its band percentiles, the scaler, the near-copy distance) is fitted on them alone and carries `fittedOn`. Library buildings are frozen: a strategy copies before it changes one. A lot's neighbours are context, never a shape source.
- **The leak rule**: the judge trains and tests only inside the hidden group, again split five ways by block (`outOfFoldScores`), so a building a strategy could have copied is never one the judge knows as real. The five groups' out-of-fold scores are pooled.
- **A run** (`run.ts`): the strategy on every hidden lot, with the homes its fold's library wants for the real building (`homesWanted`; the real building gets the same homes) and the seed `fnv1a32(lotId) ^ seed`. A lot that throws is caught and counted; one that returns nothing or no solids gives no building, and counts as told apart for certain (`NOTHING_SCORE`, see Honest grading). Solids the judge cannot make a height field of are the judge's failure: the lot is invalid, with the message, and counts the same way.
- **Distances** between buildings (variety, sameness, odd, near copies) are `distanceBetween` on the fold library's scaler over every measure but `logHomes`, each difference counted at most 3 spreads.

### Scores

Every interval is 95%, from 1,000 draws of city blocks with replacement; the report gives each band's pairs, the blocks they stand on and the draws skipped (a draw where a band holds one class only). On pure noise over blocks as uneven as the real ones, the intervals ran slightly narrow: they held 0.50 in 92 to 96% of runs.

- **Telling apart**: the AUC of the pooled out-of-fold scores in each size band (the real building's band); the headline is the plain mean of the four bands, its interval from the same draws. 0.50 is a coin toss, lower is better.
- **Without size**: the same, by a second forest without floor area, height and density (`size` in `MEASURES`).
- **By era**: the AUC of the rows whose real building is of that era.
- **Variety**: the share of hidden real buildings whose nearest simulated building of another block is no farther than their nearest real one of another block. Real against real reads about 0.5.
- **What gives it away**: each measure's own AUC folded about 0.5, the top five, lot area, homes and having neighbours left out, in words with both medians.
- **Sameness nearby**: of pairs within 200 m (`centre7131`) hidden in the same fold, the share that are near copies (under the library's near-copy distance), simulated against real. Each side has its 95% interval: every lot carries its pairs and the near copies among them (a pair counts at both ends), and the block bootstrap resamples lots by block.
- **Odd**: a simulated building farther from every hidden real building of its fold (its own lot's included) than the 99th percentile of real buildings' distance to their nearest other real one of the fold.
- **Compare**: the first strategy's headline less the second's over the same block draws; "too close to call" while the interval holds zero. Scores from different populations, sources or detail levels are never compared (the report refuses them too); runs of different seeds are.

### Guards

Counts beside the score, most with the same test on the hidden real buildings of the lots that gave a building:

- **Invalid**: a solid outside the lot, overlapping or unsupported (`checkSolids`), a source outside the library, or solids the judge cannot read (**unreadable**).
- **Nothing** and **errors**: lots that gave no building, and those that threw.
- **Floor per home outside**: floor area over homes outside the library's 5th to 95th percentile for the building's own band; the real rate is over the hidden 1990 to 2022 buildings and their roll homes.
- **Near copies**: under the near-copy distance from one library building. **Neighbour copies**: against one adjoining lot at a time, the building moved so the two bounding boxes in the lot's frame line up (each corner and the centre), the ground both build with tops within one story is over 95% of each one's built ground; a house that only fits inside a larger one next door does not count. Turned or mirrored copies are not counted. Real buildings beside their like still do: 471 of 4,448 in the recorded score run (`massing/data/report.md`, Guards), 458 of them under 3,000 m².
- **Over 8 solids**, **over 128 corners**, **staircase runs** (the simulated solids; the real buildings' column outlines), and the median and slowest milliseconds a lot.

A strategy is unfit, whatever its score, above 2% invalid lots or when its floor per home falls outside more than twice as often as real buildings'.

The judge's own failures on the simulated side (a guard's geometry throwing on odd solids) count the lot as invalid with the message and drop it whole, as unreadable solids do; the report lists invalid lots by reason.

## Scores

`massing/strategies/registry.ts` (`STRATEGIES`) lists the strategies `score` runs, in the report's order.

- **Today's generator** (`today.ts`): the lot as the map's parcel record (`parcelRecordOf`: rings in EPSG:7131 less the label point, to the centimetre, largest part first, `eligible`, nothing on it); `candidatesOf` with the generator seed `fnv1a32(lot.id)`, as the map passes it; of the options within log 1.1 of the closest option's distance from the homes wanted (in log homes), one picked by `rngFor('today', seed)`, so every form shows up; `generateForm` at that form and stories; parts with `role: 'roof'` dropped; footprints back through `fromLngLat` and `label7131` into the lot's frame; then `cleanSolids`. It copies no building (`sources` empty) and returns nothing when the lot holds no option.
- **A whole real building refitted** (`refit.ts`, shared parts in `shared.ts`, which the next strategies use too):
  - **Floor wanted** (`floorWanted`): the homes times the floor per home, in whole stories, of a library building like them (`forHomesInWholeStories`: the building `forHomes` draws, its columns' area times their stories over its homes), drawn by `rngFor('floor-wanted', lot, homes, seed)`. A strategy builds whole stories only, and a real top carries about 1.2 m of roof, so top / 3.1 would ask for about 7% more.
  - **Pick** (`nearestLibrary`, `candidatesOf`, `pickSource`): the library ranked by the trial's score, |log(homes / lot area) − theirs| × 1.3 + |log of the lot-area ratio| + 0.6 |log of the width-over-depth ratio| + 0.35 when one lot is a corner and the other not, a library building's homes being `homesWanted`. The 15 nearest are warped in rank order, each with the mirror it would get, and kept when they build at least 2/3 of their own lot's built share on this lot: the rank compares lot areas, the warp bounding boxes, so an irregular lot of the right area can be crushed into the middle of the box. Warping stops at the fifth kept; `rngFor('refit-pick', …)` picks one of those kept (among fewer when fewer are), and with none kept the one keeping the largest share is taken.
  - **Corners** (`cornerSideOf`): street sides running more across the front than along it, 2 m or more, on the left or right half. A mid-block lot is mirrored on `rngFor('refit-mirror', …) < 0.5`; a corner lot never at random, but a source cornered on the other side is mirrored so its corner meets the lot's.
  - **Warp** (`warpRing`, `warpColumns`): from the source lot's bounding box in its frame onto this lot's, per axis, 20 m (`WARP_KEEP_M`) kept true at each edge and the middle stretched, break lines inserted as vertices first so straight edges stay straight; on an axis under 40 m either side, 45% of the shorter length is kept at each edge, as the trial did, and the middle takes the rest. One-to-one, so courts and separate buildings survive and columns stay apart. Clipped to the lot.
  - **Settle** (`settleFloors`): every roof level scaled by wanted over held, up to 8 times while more than 4% off, then one floor at a time to the level whose ground best fits the gap (under twice it). Levels stay apart and in order, each moves one floor at most after the scaling, and none rises past the peak (`peakOf`: the source's tallest stories times the floor wanted over its own whole-story floor, rounded up), so ground the warp crushed on a short lot is not made up in height. With more roof levels than the peak has stories, the two closest in height merge first, into the one with more ground, until they fit; a building with few levels keeps them all. Settling changes floors only: a source whose ground alone holds more than the floor wanted stays over it at one story (0709027: 4,120 m² of ground for 1,758 wanted).
  - Then one solid per column from the ground, and `cleanSolids`. When under 4 m² of the warped building lands on the lot, or the tidy leaves nothing, a bar 15 m deep on every street side, 3 stories, settled with no peak (`streetBar`); it names no source.
- **Growth from 15 m pieces** (`pieces.ts`), the trial's `grow` in vectors, the baseline for growth from parts:
  - **Pieces** (`piecesOf`): 15 m squares of the 18 `nearestLibrary` buildings, origins every 3 m from the lot box's low corner to two steps short of its far side, so squares run past the lot. Each holds the columns clipped to it (`intersect`, cut when first read), its distances from its middle to the nearest street side and other side, its share in its lot and mean stories. The lot frame's 3 m cells (ground in the lot, whole-story floor) are worked out once per building (`areaInBox`, Sutherland-Hodgman, exact for any ring) and each piece reads its 25.
  - **Spots**: every 9 m of the lot box, ordered by 9 m bands of distance to a street (read 4.5 m in, kept 1.5 m inside the box), then along the front from the corner side (from the left mid-block) plus half the depth.
  - **Score** (`scorePiece`), the trial's, cell by cell over the spot's cells in the lot, weighted by their ground: 1.2 for the ground the piece's cell has outside its lot (a cut cell taken to cover from the same side); over the rest 0.5 of the street and 0.3 of the side disagreement (10 m, at most 1; side read to 25 m; both read at the middle of the spot's ground in the lot and the same part of the piece); where laid, 1.6 times the stories' disagreement with what is laid (in the larger of 2 and 0.3 of the source's tallest, at most 1.5). Height compared on a mean over the whole square instead made one open piece pull every later piece open: lots gave nothing or one 1,000-story column.
  - **Laying** (`layPieces`): at each spot the best of 900 draws (`rngFor('pieces-draw', …)`); its built columns over the square's ground not yet laid. The whole square's ground in the lot is laid, open ground too, as the trial did: no later piece fills a yard or court an earlier one left open. Stops at the floor wanted; `sources` are the buildings laid.
  - **Finish**: roofs within the larger of one story and 13% of the roof above merge (`mergeRoofs`); patches of one height, open ground included, under 45 m² join the patch they share most edge with (`joinSmall`: a small court is built over, a small built piece left open); `settleFloors` with no peak; `cleanSolids`. Null when nothing is built.
  - No height limit: stories come from the pieces laid and `settleFloors` has no peak, so part of what separates it from the other strategies is height, not only how pieces are cut. Scores, guards and times are in the recorded score run (below) and `massing/data/report.md`.
- **Growth from parts** (`parts-growth.ts`, `planParts`; shapes in `part-shapes.ts`): one source's parts, each with its own outline, where the source's arrangement puts them, then grown or cut back to the floor the homes take:
  - **Source**: one of the 5 `nearestLibrary` buildings (`rngFor('parts-pick', …)`), turned over as the refit turns its source (`mirrorFor`).
  - **Shapes** (`arrangementOf`): the source cut as its measures were (`DETAIL`, the 1 m raster, `cutParts`). A part's ground is its cells' box grown a cell each way, less the overlap with another part on any of the same stories that has more cells there; its shape is that ground over the building's columns as tall as its first story. So its sides are the building's own and its seams straight lines of the frame, never cell edges. An upper part stands on the part whose top is the story under it and whose box overlaps it most; its stories are its own over that part's top. A street bar, deep block or base faces the street side its box is nearest within 8 m.
  - **Places** (`placePart`): across the front (x) by share of the lot's width, so a part over 70% of its street side is over 70% here; back from the front (y) by the shared warp (the front and rear 20 m, or 45% of the shorter depth, true). A part stretches along its axis (a street bar, deep block or base along its street side, a side wing back, a rear bar across, an upper part as what it stands on, else its longer side); across it keeps its size and its setback from its own street side (else the end nearer the lot's side). A tower or a court keeps its size, its middle where its middle goes. A stretched outline keeps its ends true and stretches its middle (`warpRing`).
  - **Laying**: each part at its place on the lot, within what it stands on, at the band's stories (`partRangesFor`: `fitPartRanges` on the library's parts of the band of the floor wanted, the pooled range for a kind the band never shows); one whose place along its axis passes the band's longest and its own length in the source is laid as like copies (counted repeated) at its gap in the source (below), filling that place: the fewest within the longest, all of one length, one fewer when they would fall under the shortest; a part no longer than in its source stays whole, and so does a part that carries others (stretched whole past its range, counted `passed`). A part with no ground of its own on the lot is dropped with what stands on it, after laying, before each growth step and at the end; no step raises a part that adds no floor, and when none can, growth stops and the plan says it fell short (`short`). The rear yard keeps the depth open behind the source. A street side the source has no counterpart for takes the longest street bar facing it of the nearest library building with one (40 deep, turned over when on the other side); a rectangle of the band's median bar depth and stories when none has, the only rectangle laid (`rectangles`).
  - **Too little room**, in order, each only while the floor has no place: bars and wings stretched from their free end into open ground (not into another part, the rear yard or a court two parts still face), within their range, no further than the floor needs; a wing or bar repeated at the source's spacing, its size and its gap in the source to the nearest part beside it on the same line, or with none twice its smaller gap to its side lines there (none for a rectangle), copies going on away from the side it stands nearer, none overlapping a part, a court or the yard or leaving the lot; the rear yard shallower, as far as the floor needs and no shallower than the 5th percentile of the open depth behind the 40 library buildings with a yard on lots nearest in depth (`rearYardLow`), a rear bar at it moving back and the parts that run back to it running on; a story more on every bar, wing, block and the rest together, those on a base too (their own stories over it; the base keeps its height), up to the band's p95 (the last round the largest first); a tower (the source's own up to the p95, else, when the band's library parts include towers, a band record's tower by the seed where its building places it, on its base if it has one, the fewest stories that hold the floor; never in a band whose library shows none); last, bars, wings, blocks, the rest (on the ground or a base) and towers together past their range, counted (`passed`). Then what the floor does not need is taken back, the floor kept at or over the floor wanted: bars and wings shortened from a free end within their range (`shorten-back`), then single stories off the parts growth raised, the largest first, until none can come off (`stories-back`).
  - **Too much room**, in order, each while the rest still holds the floor, until the building is over the floor wanted by no more than half its top level's plate: the longest bars and wings shortened from a free end, not under their range; bars, wings, blocks and the rest (those on a base too; the base keeps its height) and towers a story less together, not under the band's p5, the smallest first at the last; repeated wings dropped (one kept); rear bars dropped; wings dropped, the smallest first.
  - A part stands within what it stands on, which carries it when it rises. A stepped top comes only from the source. Then the height field (the taller part takes shared ground, the earlier on a tie), one solid per column from the ground, `cleanSolids`; the floor held is counted from those columns' polygons (`groundPolygons`: `polygons`, and only when clipper leaves a ring it cannot place, that ring or a hole no outline holds dropped). Sources: the source and every building a part came from.
- A run file holds `{ run, score }`, typed arrays as plain arrays.

## Honest grading

- **A library cannot reach a hidden building.** Library buildings lose neighbours on hidden lots before anything is fitted (`makeLibrary`'s `hiddenLots`, `withoutHiddenNeighbours`; `foldsOf` passes `hiddenLotsOf(hidden)`: every id, lot id, outline id and twin id). In the real population 26 sample buildings hidden in one fold were neighbours of another fold's library lots. `score` walks every library on the real population first (`hiddenReached` in `judge/reach.ts`) and stops, `CannotRun`, naming the first ten ids, when any hidden id or object is reachable. A hidden building keeps its own neighbours.
- **Giving up never helps.** A lot a strategy returns nothing for, throws on, or whose solids the judge cannot read keeps its real row and gets a simulated row marked `nothing` (`JudgeRow.nothing`), scored `NOTHING_SCORE` (2, above every forest score): told apart for certain. Marked rows are never trained on or predicted by the forests and are left out of variety, odd, sameness and the giveaways; the guards count them as before ("Gave nothing", invalid). `judged.ts` keeps the flag.
- **Work in progress is scored on one group.** While layout is being worked on, `score --group 0` runs only group 0's hidden lots, scores them (`StrategyRun.groups`, `StrategyScore.groups`; a run file or kept score with no `groups` reads as all five), runs the real-against-real control on the same group, and writes its run files to the `-g0` folder (`runsDirName`), apart from the five-group runs. The five-group score is run once per recorded version. Scores of different groups are never compared: `compare` and `reportMarkdown` throw (`sameGroups`: `scores of groups 0 and 0,1,2,3,4 are never compared`), the report's first line names the groups when they are not all five, and `--write-report` with `--group` exits 2.
- **A changed strategy cannot hide under an old name.** `Strategy.version` is copied into `StrategyRun.version` and names the run file: `<cache root>/massing/runs/<population key>-<measures key>-<seed>/<strategy>.v<version>.json.gz` (`run-files.ts`; a one-group run adds `-g<group>` to the folder). `versions.spec.ts` pins each strategy's output on the committed sample (`sampleWithCopies()`, every lot run against the library of the fold that hides it, seed 0; `sampleDigest`: solids to the millimetre, sources, and mesh when given) as a sha256 in `PINNED`. Changed output fails the spec; the fix is a new `version` and a new `PINNED` entry, never an edit to an old one. `score --reuse` reads a run file of the current version instead of running the strategy.
- **Strategy code imports a short list.** `massing/strategies/imports.spec.ts` reads every non-spec `.ts` file under `massing/strategies`, `sides`, `layout` and `pieces` (a missing folder is skipped) and refuses any relative import outside `massing/geom`, `parts`, `mesh` and those four folders, `src/lib/generator`, `src/lib/sim/choice`, `massing/lib/rng.ts`, `massing/population/types.ts`, `massing/judge/fitted.ts`, `src/lib/data/parcel.ts` and `src/lib/plan/types.ts`. `massing/judge/library.ts` is allowed by `import type` only. The population build, the folds, the measures, the forest and the committed sample are refused.

### The re-score

`time npx tsx massing/cli.ts score today refit pieces parts` at commit `89323bf98`, 2026-12-18: exit 0, 7 min 17.5 s; the reach walk found no hidden building reachable from any library (37.7 s). Against the recorded score run (`massing/data/report.md`, not rewritten here: it is rewritten once, with the second judge), `today`, `refit` and `parts` are the same in every table: telling apart, without size, by era, variety, sameness, odd and the guards. Only `pieces` moved, because its 8 lots given nothing now count against it (pairs 4,440 to 4,448). No variety, odd or near-copy figure moved in any strategy.

| Strategy | All bands, before | All bands, now   | Three larger bands, before | Three larger bands, now |
| -------- | ----------------- | ---------------- | -------------------------- | ----------------------- |
| `today`  | 0.99              | 0.99             | 0.99                       | 0.99                    |
| `refit`  | 0.72              | 0.72             | 0.69                       | 0.69                    |
| `pieces` | 0.82 (0.81–0.83)  | 0.82 (0.81–0.84) | 0.82 (0.80–0.84)           | 0.83 (0.81–0.84)        |
| `parts`  | 0.76              | 0.76             | 0.73                       | 0.73                    |

`pieces` by band: under 500 m² 0.81 both times, 500 to 3,000 m² 0.82 to 0.81, 3,000 to 10,000 m² 0.82 both times, 10,000 m² or more 0.83 to 0.85.

## Parts

`massing/parts/` cuts a building's 1 m raster into parts by what they do (`cutParts(grid, lot, homes = 0)`), in floor voxels (a cell's stories), so the built parts partition `gridFloorAreaM2` exactly; `voxelPart[cell × maxStories + story]` names each voxel's part, −1 where nothing is built. Part ids are an `Int16Array`: a cut that would hold more than 32,767 parts throws (`MAX_PARTS`; the sample's most is 43). Real and simulated buildings take the same cut, inside `measureBuilding`. The rules (`PART_RULES`, `rules.ts`) were set by looking at group 0's library (groups 1 to 4) only, by picture sheets and the shares below, then frozen; a rule is code, so it is not refitted per fold. The files: `state.ts` (the front distance, voxels and drafts the stages share), `levels.ts` (base, towers, stepped tops), `plan.ts` (deep blocks, bars, wings), `ground.ts` (courts, rear yards), `finish.ts` (sizes, joins, change), `raster.ts` (cell-set helpers), `cut.ts` (the order).

The front distance is the nearest street side (`toStreet`), or y on a lot with none; street sides within cos 0.95 of one direction are one side. On a lot with no street side the front bar is still called `street-bar`, with no frontage and no `street` among its lit sides (pinned in `cut.spec.ts`). In order:

1. **Base**: the lowest h of 1 or 2 stories where the cells of h stories or more are at least half the built cells, the top is at least h + 2, and the cells over h stand on under half of them, or on up to 80% when their median rises 4 stories or more above h (a podium under a tower or a slab). A row house with a one-story rear addition gains no base (the front rises 2). Its voxels are every built cell's up to story h.
2. **Tower**: going up the building's story levels, a 4-connected plate (cells at that level or more) whose box has both sides 12 m or more, a long side under 2.5 times the short, fills 40% of its box or more (a cross plan fills about 45%), rises 4 stories or more above what it stands on (the median of the built cells round it, or the base), and rises at least 0.8 times its box's short side in metres (3.1 m a story): a compact plate rising well. With nothing built round it, 8 stories or more. With no base under it, it holds under half the built cells, unless it has 8 stories and the building covers under half its lot (a tower on open ground), or it is a high-rise: 22 stories or more (`towerHighStories`) and at least as tall as its longer side. A compact mid-rise filling its lot is no tower. The lowest such level wins. Its voxels are from the base up.
3. **Stepped top**: in each tower and each connected mass of the rest, the lowest story whose plate is under 80% of the plate below, set back from that plate's street face by 1.5 m or more or inside it on every side, and rising fewer than 4 stories of its own (up to the next step); its voxels from there up, and again within it, one part a step. What rises 4 stories or more is no stepped top: a tower, or what the plan makes of it.
4. **By plan**, over the rest's voxels below any stepped top:
   - **Deep block**: of each connected mass of the rest on a street (starting within 8 m of it), what holds a disc 25 m across (`barLitDepthM`, the bar depth), so its middle is far from light: the mass is opened by the disc (cells the disc fits round, then every cell those discs cover) and grown back over the mass by 3 m at most (`barRaggedM`). A piece of the mass left outside, lying wholly within 8 m of the opened core (`coreReachM`), is the block's too (the disc's rounded corners, a diamond's points); a piece running farther out is a leg for the rules below. A hole the mass encloses no wider than 4 m inside (`wellMaxM`) is a light well, solid for this test only. What the disc cannot reach (the legs of an L or a U, thin ends, anything under 25 m across, a row house through a lot) goes to the rules below. The test reads the mass alone: not how many streets the lot has or which is nearest, and a disc is the same turned.
   - **Street bar**: of the rest no deep block took, the built share of each 1 m band of front distance; the bar starts at the first band at half the peak share or more (within 8 m of the street, else no street bar) and ends where the share falls under half the peak; every cell in front of its end. There is no depth cap: a narrow deep house is a bar. A piece behind it 3 m deep or less is its ragged back edge.
   - **Rear bar**: the same from the rear (within 8 m of it), of what no street bar took; a piece that meets no street, is the building's back (from most of its back edge nothing is built further from the street) and is longer than deep or across 60% or more of the lot where it stands.
   - **Side wing**: a piece left that touches a bar or a deep block, at most 15 m wide (area over its length back) and no wider than long.
   - A piece left that is no wing whole is taken apart by runs of cells: a strip at most 15 m across and longer back is a wing where it touches a bar; one at most 15 m back and longer across is a rear bar when it is the building's back; the rest is **other**. Interior bars between courts, masses set back more than 8 m from every street and odd fragments stay `other`.
   - A piece of a bar, block, wing or `other` under 20 m² (DETAIL's roof part) joins the touching piece it shares most cell sides with.
5. **Open ground**: a 4-connected piece of open lot cells is a **court** when, for three of the four directions or more, half its cells or more see a built cell that way before the lot's edge; else, when it reaches the rear (a cell within 1 m), its cells nearer the rear than the street are a **rear yard**. Other open ground is no part.

Why these values, on group 0's library: 25 m is the bar depth, the smallest band's street bars at p95 (24 m), not tuned. 4 m for a light well: of the 119 holes enclosed by buildings in the library's two largest bands, 74 are 2 or 4 m wide inside (44 and 30), then the count falls (6 m: 9, 8 m: 6); a slot 4 m wide lights only the rooms on its walls. With deep blocks off the masses go back to bars and `other` by band is 0.4%, 0.5%, 2.1% and 7.7% on the library (7.7% with them), 0.4%, 0.5%, 2.7% and 8.8% on every building (8.1% with them), and 0.1%, 0.7%, 5.0% and 12.6% on group 0 (9.4% with them): on group 0's largest band `other` is under 10% only with deep blocks. The high-rise floor of 22 stories: on the library, the lot-filling compact masses that are at least as tall as their longer side run 8 (3), 10, 11 (4), 12 (2), 13 (2), 14 (4), 15, 16, 17, 19, 22, 23, 38 and 40 stories; the mid-rises crowd 8 to 14 and thin out above, and the widest gap under the tallest is 19 to 22, so 22 takes 3749059 (40 stories, 29 × 39 m), 0265003 (38, 64 × 34), 0125026 (23, 26 × 17) and 0222A001 (22, 48 × 20), and no library building below it reaches it with two more stories (19 + 2 = 21); 0566024 (11 stories on 61 m) is no tower. On group 0 it takes 3736190 (35 stories, 52 × 21 m). The tower's 0.8: Parkmerced's 12-story Y plans (7326011, box 60 × 44 m) rise 0.83 to 0.85 times their short side and are towers; a 6-story slab over a podium (0743202, 0.78) and 8-story blocks 34 to 42 m across (3768021 0.73, 0059005 0.62) are not; a 5-story block 58 × 59 m (0.21) is far from it, and 0215001's 20 stories on 2,017 m² over a one-story base (1.9) is one. The share rules stay for towers with no base: without them a building two stories taller turns from bars into one tower and "without size" sees the height (0.56 against 0.5 in `score.spec.ts`).

Each part has its cells, first and last story (0 for open ground), floor area, plate, frontage, lit sides (`all` for towers and stepped tops; else `street`, `yard`, `court`, `rear` by what it touches), the parts it joins (voxels touching across a face; open ground the first story beside it) and `homesHeld`, homes by share of floor (no measure reads it). **Frontage** (`frameOf`) is a part's length along its street side or sides: at each 1 m position along a side, take the part's nearest cell to it; the position counts when that cell is within 8 m of the side and nothing else is built between them, so a bay, stoop or notch changes nothing (2844003 reads 21 m). It is summed over sides, 0 only when no street side is in reach. **Width and depth** are its own spans of cells along and across its main street side, the one it has most frontage on (with none, the one most of its cells are nearest; on a lot with no street side, the lot's front along x), cell edge to cell edge; they never read a second street. A street bar's leave its ragged edge out; a court's width is the widest it is inside (twice the most steps from a court cell to the nearest cell outside it). Width × depth is within a factor of 2 of the plate for every deep block and tower; past it are L- and ring-shaped pieces, by kind: rear yards 1,010 of 4,436, courts 323 of 2,339 (their width is inscribed), street bars 249 of 6,055, side wings 84 of 596, stepped tops 49 of 375, rear bars 43 of 640, `other` 25 of 371, bases 13 of 90 (campus bases, 7343001).

**Change**: a part is `repeated` when another of its kind on the same stories has a plate within 15% of its own; else by kind (`CHANGE_BY_KIND`), frozen from group 0's library: a kind is `stretched` when real parts of it come in many lengths, the p95 of its long-axis size 3 times its p5 or more, else `kept`. The long axis is the one the part runs along: frontage for street bars, deep blocks and bases, the run back for side wings, the width across the lot for rear bars, the longer side for towers, stepped tops and the rest. p5 and p95 by linear interpolation, as `fitPartRanges`:

| Kind        | Parts | Long axis   | p5 (m) | p95 (m) | Ratio | Change      |
| ----------- | ----: | ----------- | -----: | ------: | ----: | ----------- |
| Street bar  | 4,787 | frontage    |    6.0 |    51.0 |   8.5 | `stretched` |
| Deep block  |   151 | frontage    |    6.0 |   140.5 |  23.4 | `stretched` |
| Base        |    62 | frontage    |    7.1 |   389.2 |  55.2 | `stretched` |
| Side wing   |   450 | run back    |    5.0 |    41.0 |   8.2 | `stretched` |
| Rear bar    |   480 | across      |    5.0 |    39.0 |   7.8 | `stretched` |
| Tower       |    75 | longer side |   20.7 |    57.9 |   2.8 | `kept`      |
| Stepped top |   299 | longer side |    6.0 |    47.1 |   7.9 | `stretched` |
| Other       |   281 | longer side |    6.2 |    55.0 |   8.8 | `stretched` |
| Court       | 1,802 | longer side |    2.0 |    42.0 |  21.0 | `stretched` |
| Rear yard   | 3,515 | longer side |    3.0 |    36.2 |  12.1 | `stretched` |

Frontage is summed over sides, so a corner part's runs past its width; the kinds did not change. Of 6,055 street bars, 110 (1.4% of street-bar floor) record under half their width: bars on a corner or a curve whose ends lie past 8 m from the side, or behind another part (a tower's foot, a base's edge).

**Recipe** (`recipeOf`): the parts by level, lowest first, like parts counted, open ground last, in the manner of Proc-GS (arXiv 2412.07660): `L1-2: base | L3-15: tower`, `L1-5: street-bar×2, side-wing, rear-bar | ground: court`.

**Library**: `makeLibrary` records every part of every library building (`partRecordsOf`, from the cut its measures were taken from) and fits `partRanges` (`fitPartRanges`): each kind's p5 to p95 width, depth and stories, with `fittedOn`. A kind the library never shows gets [0, 0]: no size to lay it at.

**Measures** (kind `part`, each 0 when the part is absent): `streetBarDepth` (street; floor-weighted mean depth of street bars), `wingWidth` (floor-weighted mean width of side wings), `baseHeight` (roof; the base's stories), `towerPlate` (size; the largest tower plate, m²), `courtWidth` (court; the widest court). The other 21 measures are unchanged (636 sample buildings, every value equal). These are the first judge's 26; the second judge adds four (The second judge, New measures). Run files sit under a measures key (`fnv1a32` of the measure ids, `PART_RULES` and `CHANGE_BY_KIND`), so runs scored with other measures are never read as these.

**Cost**: the cut takes about 1.7 ms a building against 3.5 ms for the raster and 6.0 ms for all measures (measured on 2026-12-17 on the built population); a score run of today's generator took 92.5 s against 76.2 s before, on the same busy machine.

### `other`, deep blocks and the kinds, by band

Share of built floor (buildings holding the kind) over every building of the sample, 4,448 (the cache holds massings for the sample only), on 2026-12-17. Courts and rear yards hold no floor. No stepped top has 4 stories or more.

| Band               | Buildings |   `other` | Deep block | Street bar    | Side wing  | Rear bar   | Base      | Tower      | Stepped top | Court | Rear yard |
| ------------------ | --------: | --------: | ---------- | ------------- | ---------- | ---------- | --------- | ---------- | ----------- | ----- | --------- |
| Under 500 m²       |     1,800 | 0.4% (13) | 0          | 95.7% (1,775) | 1.7% (46)  | 1.5% (68)  | 0.2% (5)  | 0          | 0.5% (39)   | (343) | (1,782)   |
| 500 to 3,000 m²    |     1,800 | 0.5% (24) | 0.6% (4)   | 91.3% (1,764) | 2.3% (109) | 3.7% (172) | 0.8% (27) | 0.3% (5)   | 0.4% (41)   | (653) | (1,713)   |
| 3,000 to 10,000 m² |       633 | 2.7% (65) | 13.7% (90) | 70.4% (535)   | 3.0% (104) | 4.3% (147) | 2.3% (29) | 3.0% (15)  | 0.6% (143)  | (296) | (525)     |
| 10,000 m² or more  |       215 | 8.1% (78) | 27.2% (77) | 25.7% (154)   | 2.3% (89)  | 3.9% (95)  | 2.5% (29) | 29.6% (57) | 0.6% (111)  | (123) | (143)     |

On group 0's library alone `other` is 0.4%, 0.5%, 2.1% and 7.7%; on group 0 itself 0.1%, 0.7%, 5.0% and 9.4%. The band 1 deep blocks are 4 masses 25 to 31 m both ways (2449026, 3614064, 0460A030, 3654042); band 0 has none. Of the floor in street bars, the share whose back faces mostly touch more building (the reviewer's test) is 5.8%, 20.9%, 38.7% and 39.6% by band; leaving out a bar's turn at a corner meeting the next street's bar it is 1.1%, 3.7%, 12.8% and 19.7%: through-lot houses, the legs of Ls and Us, and masses under 25 m across, which the deep-block rule now leaves to the bars.

The commonest `other` in the largest band is masses set back more than 8 m from every street (Parkmerced, 0602012) and rows of bars between courts (3756003). Known misreads: a deep block's flank running more than 8 m past its disc stays a leg, so a diamond lot's long flank is a street bar (3542041, 3542061), a straight edge past the disc becomes wings (0602012), and a 20 m deep street mass between three discs is thin street bars with `other` behind (3773200A); a Y-plan tower's street front reads 28 m of its 44 m, its V notch and outer arms lying past 8 m (7330012); a corner where two 15 m bars meet in a head 30 × 27 m is a deep block (0501038); a 9-story compact building standing alone is one tower (0688042); bars running across a lot whose street is on its side can read as rear bars (0850012).

## Proof

`massing/proof/` shows the judge works before strategies are compared. `proof` runs the checks in order and stops at the first that fails.

1. **Real against real** (`control.ts`, `realControl`): in each hidden group the real buildings of half the blocks (`rngFor('control', block)() < 0.5`) are labelled simulated, each one row with its own homes wanted and lot, scored like any strategy. Passes when the headline is 0.45 to 0.55 and each band's interval, widened to 98.75% (four bands at once), holds 0.50. Beside it, the **path control** (`pathControl`): each hidden building's copy sent down the path every strategy's solids take (`copyStrategy`: its columns as solids, `cleanSolids`, then the run's height field and detail level) and scored against the real one; it passes at 0.45 to 0.55 overall and in each band, and only when every copy was scored (a lot that gave nothing or that the judge failed on fails it). The copy's source is the hidden building itself, outside the library by design: it never enters the strategy registry and its guards are not read. Both must pass.
2. **Today's generator**: a run at seed 0 scores 0.90 or more overall.
3. **Damage** (`damage.ts`): real buildings spoiled at DETAIL in known ways (`DAMAGES`, from `damagesFor`), each through the path a simulated building takes (`asSimulated`: solids, `cleanSolids`, height field, detail) and measured with the same homes:
   - `fill-courts`: open ground (no column of a story) the lot's edge cannot be reached from, 4 m² or more, raised to the lowest roof beside it;
   - `level-roofs`: every column of a story or more at their mean top weighted by ground (lower columns, walls and sheds, stay as they are and are no roof level), so the floor area moves by under a story of the footprint, rounded to whole stories;
   - `push-front`: every column 3 m away from the front, into the lot, clipped to it;
   - `other-lot`: a library building of another size band warped onto the lot as a refit warps one (`warpColumns`, 20 m kept true at each edge, never mirrored), heights kept, clipped;
   - `straighten-faces`: each column's rings simplified at 2 m (`STRAIGHTEN_M`), the columns made disjoint tallest first and clipped to the lot; none for a footprint with no flair feature and no edge jog;
   - `clear-roofs`: each column that is a small roof part (`isSmallRoofPart`) takes the top of the column it stands on (`underTopM`); none with no small roof part;
   - `shuffle-parts`: of the cut's repeated parts (two or more of one kind on the same stories), each part's ground (its cells as 1 m squares, unioned, simplified at 0.25 m) moves along the frame's x by `(rngFor('shuffle', id, k)() - 0.5)` times the group's median spacing, clipped to the lot with the other columns' ground taken out; the ground it left drops to the base's top, else is open; none with no repeated group. It runs only while `mirrorFit` is a measure (`damagesFor`), so it leaves with it.

   A building is in a damage's set only when the damage changes it (`damage` returns null for no court, one roof level, nothing left); one whose damage throws is counted as the judge's failure and left out. At shares 0.25, 0.5 and 1 the first share of the set, by `rngFor('damage-share', id, lot)`, gets its damaged twin, the rest themselves with the same homes; a larger share holds the smaller. Passes when, for every damage, telling apart rises and variety falls across the shares (point estimates, strictly), and for courts, roofs and fronts a measure tagged `court`, `roof` or `street` is among the top three giveaways at share 1, and for faces, small roof parts and symmetry every measure tagged `face` (`streetFeatures`, `edgeJogs`), `roof-part` (`smallRoofParts`) or `symmetry` (`mirrorFit`) is.

4. **The partner's picks** (`pairs/agreement.ts`, `checkPartner`; `proof/checks.ts`, `partnerCheck`): the newest finished picks file of the source in `massing/data/picks/` and the strategies' scores kept in its judged file (Blind pairs; the file for the tree's measures key when one is kept beside the set, else the set's own); the cache is never read and nothing is scored again. Its first line names the judge it checked: the judged file's population and measures keys, shortened, and its commit. When the tree's population or measures key is not the judged file's, the lines are printed all the same, a last line says they are for the judge as it was and the current judge has not been checked against these picks, and the exit is 2. A set with no judged file, or one whose kept shapes are not the ones the picks name, cannot run (exit 2). A pair is **fooled** 1 when the partner took the simulated side for real, 0.5 for can't tell, 0 for the real one; a strategy's share is the mean over its pairs, its 95% interval from the judge's own bootstrap (`blockInterval`, 1,000 draws, seed 1, percentile) with each pair its own block. For two strategies the partner's difference is the first's share less the second's, each strategy's pairs resampled apart (`differenceInterval` with `independent`); the judge's is the second's telling apart less the first's over bands 1 to 3 (`compare` with `LARGER_BANDS`, the same block draws for both). Both read above 0 as the first ahead: ahead is better at passing for real (a lower telling-apart score, a higher fooled share). A pair of strategies is a **DISAGREE** when both intervals leave out zero and name different strategies ahead, **agree** when both leave it out and name the same one, and **too close to call** otherwise. The check passes when no pair is a DISAGREE.

### The recorded run

`npx tsx massing/cli.ts proof --checks 1,2,3` at commit `e43b7a9d0`: every check passed, exit 0, about 5 min 53 s (a little over 6 min of CPU; the machine was not fully quiet at the start, so the time is approximate). Source `building-boxes`, detail `flat-3.1m-20m2-tidy`, population key `a56acd892912b3e28ed12794ba3651f4e29ca1dd891fa808c9857675b517fe3a` (rules version 8, 30,390 lots, sample 4,448; the lock's sha256 is `0f522c1c…`). These supersede the numbers of the earlier smoke run, taken before the measures were final.

**Check 1, real against real** (100.2 s). Needs 0.45 to 0.55 overall and each band's 98.75% interval to hold 0.50.

| Band               | Score | Interval, 98.75%   | Holds 0.50 |
| ------------------ | ----: | ------------------ | ---------- |
| All bands          |  0.51 | 0.48 to 0.54 (95%) | yes        |
| Under 500 m²       |  0.48 | 0.43 to 0.52       | yes        |
| 500 to 3,000 m²    |  0.48 | 0.44 to 0.53       | yes        |
| 3,000 to 10,000 m² |  0.54 | 0.48 to 0.61       | yes        |
| 10,000 m² or more  |  0.54 | 0.42 to 0.64       | yes        |

The path control scored 0.50 overall (0.50 to 0.50) and 0.50 in every band, every lot scored, against 0.45 to 0.55: it holds.

**Check 2, today's generator** (61.2 s). Needs 0.90 or more overall.

| Band               |               Score |
| ------------------ | ------------------: |
| All bands          | 0.99 (0.99 to 0.99) |
| Under 500 m²       |                1.00 |
| 500 to 3,000 m²    |                0.99 |
| 3,000 to 10,000 m² |                0.98 |
| 10,000 m² or more  |                0.98 |

**Check 3, damage** (191.3 s). Telling apart rises and variety falls across the shares 0.25, 0.5 and 1 for every damage, and each damage's named measures are in the top three at share 1.

| Damage        | Buildings | Telling apart    | Variety          | Top three at share 1                                                                       |
| ------------- | --------: | ---------------- | ---------------- | ------------------------------------------------------------------------------------------ |
| `fill-courts` |       112 | 0.61, 0.69, 0.98 | 0.82, 0.70, 0.15 | `enclosedCourt` 0.99, `wallPerArea` 0.85, `courtWidth` 0.83 (a court measure)              |
| `level-roofs` |       828 | 0.63, 0.75, 1.00 | 0.77, 0.53, 0.15 | `roofLevels` 0.95, `stepPerArea` 0.91, `crownShare` 0.79 (a roof measure)                  |
| `push-front`  |     4,448 | 0.60, 0.71, 0.92 | 0.76, 0.55, 0.14 | `builtNearStreet` 0.90, `frontLineUp` 0.84, `builtRear` 0.63 (a street measure)            |
| `other-lot`   |     4,448 | 0.60, 0.69, 0.90 | 0.77, 0.57, 0.25 | `builtMiddle` 0.60, `builtNearStreet` 0.60, `courtWidth` 0.58 (no measure is named for it) |

**The figure to aim for.** Real against real reads variety 0.49 (0.47 to 0.51), sameness nearby 0.3% (0.1% to 0.6%) and 24 of 2,220 odd, from `score refit` on the same population (the proof does not print it). A strategy's variety is as good as it comes near 0.49; each strategy's is in the recorded score run below.

### The recorded check 4

`npx tsx massing/cli.ts proof --checks 4` at the commit that adds the code that keeps the judged file (`2f38174cb`; the file itself came in `6ab1875dc`), 2026-12-17: check 4 passed, exit 0, 15.1 s, read from the judged file (the scores are the recorded score run's, kept, not made again). Picks `massing/data/picks/2026-12-18-building-boxes.json` (40 pairs, 10 a strategy, none can't tell; run `a56acd89…-e2f68c3a-0`, source `building-boxes`, detail `flat-3.1m-20m2-tidy`). The lines after the judge line are, to the character, those of the first run at the commit that adds `pairs/agreement.ts`, which read the run files (15.0 s). Every line:

```
check 4 passed (15.1 s)
  judge: population a56acd89, measures e2f68c3a, commit 2f38174cb
  today fooled 0.10 (0.00 to 0.30) of 10 pairs; judge 0.99 (0.98 to 0.99) over the three larger bands
  refit fooled 0.50 (0.20 to 0.80) of 10 pairs; judge 0.69 (0.67 to 0.71) over the three larger bands
  pieces fooled 0.20 (0.00 to 0.50) of 10 pairs; judge 0.82 (0.80 to 0.84) over the three larger bands
  parts fooled 0.30 (0.10 to 0.60) of 10 pairs; judge 0.73 (0.71 to 0.75) over the three larger bands
  today and refit: partner's difference -0.40 (-0.80 to 0.00), judge's -0.29 (-0.31 to -0.27) (above 0 puts today ahead): too close to call
  today and pieces: partner's difference -0.10 (-0.40 to 0.20), judge's -0.16 (-0.18 to -0.15) (above 0 puts today ahead): too close to call
  today and parts: partner's difference -0.20 (-0.50 to 0.10), judge's -0.25 (-0.27 to -0.23) (above 0 puts today ahead): too close to call
  refit and pieces: partner's difference 0.30 (-0.10 to 0.70), judge's 0.13 (0.11 to 0.15) (above 0 puts refit ahead): too close to call
  refit and parts: partner's difference 0.20 (-0.20 to 0.60), judge's 0.04 (0.02 to 0.06) (above 0 puts refit ahead): too close to call
  pieces and parts: partner's difference -0.10 (-0.50 to 0.30), judge's -0.09 (-0.11 to -0.07) (above 0 puts pieces ahead): too close to call
```

No pair of strategies disagrees. With 10 pairs a strategy the partner's intervals are wide, 0.30 to 0.60 across, and no pair of strategies is separated by the partner's picks: all six are too close to call (the judge separates all six). In every pair the partner's estimate points the same way as the judge's (refit most fooling, `today` least), so the picks do not contradict the judge; they are too few to confirm it. The hand count (fooled `refit` 5 of 10, `parts` 3, `pieces` 2, `today` 1) is the shares above. One edge: `today` against `refit` reads partner -0.40 with the interval's high end at 0.00 to two places, so it holds zero.

### The recorded score run

The committed `massing/data/report.md` is now the second judge's run (see The second judge, The new baseline). What follows records the first judge's run, whose report is in the history at `addaef509`.

`time npx tsx massing/cli.ts score today refit pieces parts --write-report` at commit `addaef509` (sameness intervals), 2026-12-17: exit 0, 7 min 47.0 s in all (the machine at a load of about 3.3), on the proof's population (key `a56acd89…`, source `building-boxes`, detail `flat-3.1m-20m2-tidy`, seed 0, 4,448 lots). The tables are in `massing/data/report.md` (telling apart by band, without size, by era, variety, sameness, odd, what gives it away, guards, every comparison over all bands and over the three larger bands, with the real-against-real control beside them).

| Strategy |    Time | Median a lot | Slowest lot       |
| -------- | ------: | -----------: | ----------------- |
| `today`  | 105.6 s |       0.9 ms | 4715013, 815 ms   |
| `refit`  |  68.8 s |       1.0 ms | 3552048, 125 ms   |
| `pieces` | 104.4 s |       2.2 ms | 4591A011*, 813 ms |
| `parts`  | 121.9 s |       1.9 ms | 7340001, 2,125 ms |

Run times, not scores, vary between runs: the run before at `113865d69` read 98.2, 62.4, 91.9 and 105.0 s, medians 0.9, 0.9, 2.0 and 1.6 ms and slowest lots of 792, 120, 728 (7343001) and 1,816 ms, and one before that 633, 122, 731 and 1,707 ms. Every score is the same in both: only the sameness intervals are new, and "1 stories" reads "1 story".

- Telling apart (all bands, lower is better, real against real 0.51): `today` 0.99, `pieces` 0.82, `parts` 0.76, `refit` 0.72. Over the three larger bands: 0.99, 0.82, 0.73, 0.69 (real against real 0.52).
- Every pair of strategies is separated, over all bands and over the three larger bands: no interval holds zero. Each is also separated from real against real.
- Variety (real against real 0.49): `refit` 0.37, `parts` 0.35, `pieces` 0.34, `today` 0.11.
- No strategy is unfit. `pieces` gave nothing on 8 lots and 1 was invalid (overlapping solids); the others none.

For a reader of the scores:

- `pieces` has no height limit, as in the trial it repeats, so part of what separates it from the others is height, not only how pieces are cut.
- `parts` had a first version laid as bare rectangles that scored 0.97. Real buildings with their own parts squared to rectangles score 0.85. The version scored keeps real outlines and its source's arrangement.
- Faults left in `parts`: towers hold about 15% of floor in the 3,000 to 10,000 m² band against 3% in real buildings (15.6% against 3.0%, from the last run that gives the share, the smoke run at `d8a0d551e`; no later run measured it), an added tower can land on the source's parts, and buildings stand a story too tall (it rises to 4 stories where real ones rise to 3).

## Blind pairs

`massing/pairs/` puts 40 pairs before the partner, one at a time: the same lot, neighbours and view, one real building and one a strategy's, and records which they take for real. Their picks hold the judge to an eye (proof check 4, above).

- **Choosing** (`select.ts`, `selectPairs`): for each strategy, 4, 3 and 3 lots from bands 1, 2 and 3 of the seed-0 runs, 40 different lots. A lot is taken only when the strategy gave a building the guards pass (no error, a height field, solids inside the lot, none overlapping or floating, no source from the lot's own group) and its form is not the real one's (footprints and floor areas within 1 m²). `SHOWN_LOTS` leaves out the 16 lots the partner has already seen labelled, and a later set leaves out the lots of every earlier one. Lots come in a seeded order per strategy and band (`rngFor('pairs', seed, strategy, band)`); each strategy has the real building left five times and right five times; the 40 are then shuffled together. The seed is the number of sets already in the folder.
- **Both sides alike** (`draw.ts`, `silhouetteSvg`): each side is the form the judge measures, `simplifyToDetail` of the population's massing or of the run's height field (`judgedForm`). `pairView` fits one scale to the lot, its street and both buildings whole. The viewer stands from the lot alone: 15° round from in front of the street side, or off the corner on a corner lot, looking down at about 53° (0.8 of ground, 0.6 of height). Columns are cut into convex pieces (below) and painted farthest first; for pieces that are convex and apart, "in front" along one direction never runs in a circle. Walls are shaded by facing, with lines along tops, feet and corners where the outline turns more than 20°, so a wall cut at a bend reads as one. Neighbours are drawn the same way in lighter greys; the street is a darker band 8 m wide. No text, ids or titles: the two drawings differ only in the building's own elements.
- **Drawn at the judge's 1 m** (`smooth.ts`, `smoothForDrawing`): the judge sees a building on a 1 m raster, but the detail form keeps the scan's teeth and steps under a metre, which a simulated building never has; drawn as they are, they tell the real side at a glance. So both sides and the neighbours go through one call with one setting (`DRAW_DETAIL_M`, 1 m) before they are drawn. For each roof height, from the lowest, the ground built at least that high is closed and opened by a 1 m disc, straightened at 0.25 m and kept inside the level below; a strip of the level below narrower than 1 m beside it goes up with it, so no ledge is left between roofs, and a tail or fin no 1 m disc reaches stays at the level below. A hole under 1 m² is filled (a court the raster sees, 4 m² or more, stays open). Every level is then kept to where its drawing may stand (`DrawBounds`: a building inside its lot, a neighbour outside it). Each level less the one above is a column; a crumb under 0.5 m² of it joins the roof above it when it touches that roof, else the nearest roof below it touches, so no spot of drawn ground is left to neither roof and no crumb is a column of its own. Straight walls, real corners, an L, a court of 3 m and a stepped roof keep their corners (`smooth.spec.ts`). Drawing only: the digests, runs, judge, picks and the forms' sha256 never see it.
- **Pieces** (`draw.ts`, `convexPieces`): a column is cut along the view's depth through every corner and every crossing of its edges, and in each slab the edges are paired far to near into trapezoids, merged across cuts while the same two edges bound them; the corners are taken on the cuts themselves, so the pieces cover their column (to the square centimetre, `draw.spec.ts`), and each piece is the hull of its corners, so every piece is convex by construction, however clipper left the ring (a ring crossing itself by a millimetre, which `triangulateD` refuses, is one such). There is no other path: nothing is drawn in outline order. Pieces are painted farthest first; two that only touch at a cut are ordered by their fronts there. A wall cut where a piece ends runs 0.15 m on under the next piece, and an edge line about 3 px, along its own outline edge only. Where a roof is cut, a browser leaves a seam between two pieces through which whatever was painted before shows: so with each piece's top the roof is painted again 1.5 px either side across it (`seamCovers`, about the size the page draws at), on that piece and on the pieces of its column still to be painted, never elsewhere, so the cover lies under the seam and every part of it is painted over by a top. A wall's corner line on a piece's side edge is drawn half a line inside it. A wall that faces the viewer but is narrower than half a pixel at the page's size (760 by 600) is seen edge on and drawn would show only as a faint line, so it is left out, with its corner lines; walls side by side count as one, so a run of them is left out only while the whole run is under half a pixel. Where the walls either side of a run left out turn by 20° or more and one of them faces the viewer, one corner line stands at the run, not inset, from the foot of its nearest point to the roof over its farthest, drawn by the last painted piece that holds a point of the run but never after a piece that stands in front of the corner over its line (left out when no such piece can draw it), and none where the run's outside lies in a taller column of the same massing (the corner is inside the building); where they run on with no turn, none. A piece's share of a wall that is seen, under half a pixel and no longer than the 0.15 m the next piece runs on under it, draws no face either (its corner lines stay); over the 80 drawings no wall that is seen is left with a gap of half a pixel.
- **The page** (`server.ts`): `node:http` on 127.0.0.1, plain forms, no script. `GET /` shows "Pair n of 40", the two drawings side by side and "Left is real", "Right is real", "Can't tell"; `POST /pick` writes the pick at once (temp file and rename) and redirects. `GET /back` shows the last picked pair again; a new pick there replaces it in place, so the file holds one pick per pair, in order, and keeps no record of the change. Only the next pair or the last picked one can be picked; nothing after the 40th. Until then no page, header or console line names a lot, strategy, band or the real side, and the picks file's path is printed only after the 40th pick.
- **A reason line** (`server.ts`): the form has one optional text field, "Why (optional)" (`name="reason"`, `maxlength="200"`), taken with the pick: whitespace squeezed to one line, an empty one left out of the pick (`Pick.reason`), one over 200 characters refused (400, nothing written). Going back shows the reason kept so far. The reveal page lists each reason beside the pick.
- **Opening a set** (`PairsState`: `file`, `formsOf`, `neighbourhoodOf`): the page takes the pairs' forms from a function. `formsFromRuns` reads them from the population and the runs (a new set); `formsFromJudged` reads them from the set's judged file. `pairs` on a set that exists (the newest, or `--file`, which may be under `massing/data/spot/`) opens it from its judged file for the tree's measures key (`treeJudgedPath`, `readJudged`) and needs neither the population nor a run file; only a new set reads the runs. Every drawing is still checked against the pair's digests.
- **The answers**: after the 40th pick `GET /` lists every pair with both drawings small, the pick, the real side, the strategy, the lot and its neighbourhood, under the share fooled per strategy (`fooledByStrategy`: took the strategy's building for real, can't tell as half).
- **The picks file** (`PicksFile`): `massing/data/picks/<made>-building-boxes.json` (`<made>-<n>-` beside one of the same day), committed. `run` is `<population key>-<measures key>-<seed>`, the runs the pairs came from; each pair holds the sha256 of both forms. `openPicks` refuses a file whose source, detail, population, runs or any pair's forms no longer match, names no lot or strategy, and leaves the file as it is: start another set with `--new`.
- **The judged file** (`judged.ts`, `JudgedFile`): `<set>.judged.json.gz` beside the picks file, committed, written once when `pairs` makes the set (`pairs keep` for a set made before). It keeps, per pair, both plain forms as the page drew them before smoothing (each form's sha256 must be the pair's digest, or nothing is written or read), the lot with its street sides and neighbours, and the homes asked for: enough to draw the pair again and measure it. Beside them, per strategy, what check 4 reads of its score (each row's id, block, band, era and label, and its out-of-fold score; not the measures), with the population key, the measures key, the seed, the run and the commit it was written at (`+changes` when code under `massing/` differed from it). A set can also be judged again under other measures: `pairs keep --rejudge` writes `<set>.judged-<measures key>.json.gz` beside it (`keepRejudged`), from the tree's seed-0 runs, once; the pairs' forms in those runs must be the picks' digests, the runs' population and seed the picks', and the file's measures key is its name's; it is always the five-group score (a one-group run's file is refused), and a set's own measures are refused as a rejudge. The first judge's own file is never rewritten. A later `score` can write over the run files; the picks stay checkable from this file. Scoring a later judge on the kept shapes is not built; they are kept for it. The first set's judged file was written by `pairs keep` at `2f38174cb` from the recorded score run's files (655,173 bytes; all 80 shapes match their digests, every score is the run file's).

From the first look at seed 0 (scratch picks, not the partner's): 15 of the 40 pairs have some of either building behind a neighbour, a mean of 3.5% of the building's drawn area over the 80 drawings, 22% at most; at the first view tried (30° round, about 33° down) it was 12% and up to 60%. Over the 80 drawings of the set, smoothing moves each side's built ground by 0.02% and 0.10% in all and floor by 0.14% and 0.12%, no drawing by more than 2.1% (none over 3%); the outline corners drop from 8,346 to 2,679 on one side and from 2,615 to 1,316 on the other, so one side still has about twice the corners of the other at 1 m. 6,982 pieces are drawn, all convex, and a sampled check of which piece is nearest at each point of the 80 drawings finds the painter's order right at all 1,160,505 points. After fix round 2 the 80 drawings were rendered at device pixel ratios 1, 2 and 3 and the lines inside a flat roof at least 20 grey levels darker than it counted (pixels): at ratio 1 they fell from 585 and 406 to 197 and 61 (`today`: 140 and 0 to 12 and 0), at ratio 2 from 116 and 13 to 100 and 12, at ratio 3 from 124 and 235 to 51 and 26. Most of what was left at ratio 1 on the one side was in one drawing: a 10 cm jog where two levels' outlines nearly meet, its wall seen edge on. With walls too thin to see left out (fix round 3) ratio 1 holds 83 and 29 (`today` 12 and 0), that drawing none; ratio 2 is unchanged. Of the 180 real corners beside a run left out, 37 had lost their line at fix round 3; with the run's own corner line (fix round 4) 1 is lighter by 30 levels than before fix round 3, a line that falls across two pixel columns, and the lines inside flat roofs are as before.

## Spot checks

A spot check gives a reader (the partner, or a model given only pictures) one strategy's pairs to take the real building out of, with no score and no strategy shown. A sheet is 20 pairs of one strategy from the seed-0 run, 8, 6 and 6 from bands 1 to 3 (`SHEET_BY_BAND`), ten with the real building on each side, on lots no set has shown (`shownLots`: every pair's lot in `massing/data/picks` and `massing/data/spot`, besides `SHOWN_LOTS`).

- **Where it lives** (`pairs/spot.ts`, `makeSpotSheet`): `massing/data/spot/<made>-building-boxes.json` (`<made>-<n>-` beside one of the same day), in the picks file's form, with its judged file beside it, kept at once and never rewritten (`keepJudged`). The set's name, like a picture's, names no strategy; the strategy and each pair's real side are in the picks file, the answer key, which a reader is never given.
- **The pictures** (`pairPictureHtml`, `spotPictures`, `lib/pictures.ts`): each pair is one page of the two drawings as the blind pairs page draws them (`pairDrawings`), side by side, captioned Left and Right and nothing else, rendered to `<cache root>/massing/spot/<set name>/pair-01.png` and on, in the set's order, through chromium (`chromiumRenderer`). A reader is given that folder only. Nothing in a page, its file name or the picture says a lot, a strategy, a digest or which side is real; `spot.spec.ts` checks the pages and paths against every lot, strategy and digest of the set.
- **Readers and readings** (`pairs/readings.ts`): a reader is the partner or a model given the picture folder alone. A model's answer is a text file of one line a pair (a cue is 60 characters at most, a reason 200, no control characters; a cue is grouped without regard to case), `pair-<n>: <left|right|cant-tell> [<cue>] <reason>` (`pair-01` reads as `pair-1`; blank lines are skipped), every pair of the set once; `parseReading` refuses a missing, repeated or unknown pair, an unknown pick, an empty cue or any other line, naming the pair. The cue is the reader's short name for what it went by (`roof clutter`, `flat faces`). `spot take <set> --reader <name> [--model <id>] <file>` keeps it as `massing/data/spot/<set's folder>-<set name>.reading-<reader>.json` (`Reading`: the set's folder and name, a sha256 of its pair ids and digests, reader, model, the time read and each pair's pick, cue and reason), whatever folder the set is in (the folder is in the name because a spot sheet and a picks set can share a name), once; a reading is refused, naming both sets, when it is read or written against a set other than its own; `partner` is not a reader name, it is the set's own picks. A reading holds only what the reader could know: the answer key is a separate file and is joined to a reading in code, after.
- **Leads** (`readerReport`, `spot leads <set> --reader <name|partner>`): the judge is wrong on a pair when the simulated row scores under the median of its strategy's real rows (`judgeWrong`; lower reads real). A reader is right on a pair when it picks the real side; can't tell is not right. A cue on the pairs the reader got right and the judge got wrong is listed; **a lead is a cue on at least 3 of them**. The command prints one line each: the share right, the agreement with the partner (when the set holds the partner's picks; same pick on the pairs both gave) and each lead. For `--reader partner` the reason typed with a pick is its cue. A lead is a thing to measure, never a result: it is measured before it is believed. A reader gives leads and never a score; nothing it says changes a judge's score or a check.
- **Commands**: `spot sheet`, `spot pictures`, `spot take`, `spot leads` and `pairs --new --strategies … --per-strategy …` (Commands above).

### The Opus reader, checked

2026-12-18, at commit `9dbc38475`. The first 40 pairs (`massing/data/picks/2026-12-18-building-boxes.json`, 10 a strategy, the partner's picks already in it) were drawn with `spot pictures` and given to one subagent on Opus 5.5 (`claude-opus-5-5`) as 40 picture paths and the reader's brief, nothing else. Its reply is kept as `massing/data/spot/picks-2026-12-18-building-boxes.reading-opus-1.json`.

| Strategy | Opus right, of 10 | Opus fooled | Partner fooled | Judge, three larger bands |
| -------- | ----------------: | ----------: | -------------: | ------------------------: |
| `today`  |                 9 |           1 |              1 |                      0.99 |
| `pieces` |                 7 |           3 |              2 |                      0.84 |
| `parts`  |                 4 |           6 |              3 |                      0.75 |
| `refit`  |                 4 |           6 |              5 |                      0.70 |

- Right on 24 of 40 (60%); the partner was right on 29. One can't tell (two plain boxes).
- The same pick as the partner on 28 of 40 pairs.
- The order of the strategies is the judge's and the partner's: `today` least fooling, `refit` and `parts` most. The reader is fit to read sheets: it is not a coin toss on `today` and `pieces`, and it is fooled where the partner and the judge say the buildings are closest to real.
- Leads: none. The reader was right where the judge was wrong on one pair only (pair 40, `pieces`, cue "bays and notches"), so no cue reaches three pairs.
- What it went by, read by eye and not a lead: on most pairs it took the side with small uneven jogs, a ragged roof or court outline, or bays as real, and the side that is a plain box or has evenly paired notches as generated. Those are the things the second judge's `edgeJogs`, `streetFeatures` and `smallRoofParts` measure.
- A limit of this reading: every cue was free text, so no two were the same words. From the next sheet on the reader's brief gives a fixed list of cues to pick from (`plain box`, `even notches`, `ragged outline`, `bays`, `roof clutter`, `detached part`, `follows neighbour`, `odd height`, `other`), so a cue can repeat.

## Comparison

For the partner. Four ways of making a building for a lot were tried against real San Francisco buildings from 1901 to 2022 (4,448 lots, four of every five under 3,000 m² of floor). A statistical judge scores how well each one passes for real, and you picked the real building in 40 blind pairs, 10 for each way. The numbers are from `massing/data/report.md` and the recorded runs above (the score run, check 4); "the picks" is `massing/data/picks/2026-12-18-building-boxes.json`. All four proof checks passed (checks 1 to 3: the recorded run; check 4: above). Nothing here says which way to take further: you choose.

The ways: `today` is the map's current generator; `refit` takes one real building of a similar lot and fits it to this lot; `pieces` lays 15 m squares cut from real buildings; `parts` takes one real building's parts (street bar, side wing, tower and so on) and places them on this lot.

### How to read the scores

"Telling apart" is how often the judge picks the simulated building of a lot and its real one: 0.50 is a coin toss, 1.00 always, **lower is better**. Real against real reads 0.51 (all bands) and 0.52 (three larger bands). "Fooled" is your side: the share of a strategy's 10 pairs where you took the simulated building for real (can't tell counts half), **higher is better**. Intervals are 95%.

| Strategy | Telling apart, all four bands | Over the three larger bands | Fooled (your picks) |
| -------- | ----------------------------- | --------------------------- | ------------------- |
| `today`  | 0.99 (0.99 to 0.99)           | 0.99 (0.98 to 0.99)         | 0.10 (0.00 to 0.30) |
| `refit`  | 0.72 (0.70 to 0.73)           | 0.69 (0.67 to 0.71)         | 0.50 (0.20 to 0.80) |
| `pieces` | 0.82 (0.81 to 0.83)           | 0.82 (0.80 to 0.84)         | 0.20 (0.00 to 0.50) |
| `parts`  | 0.76 (0.74 to 0.77)           | 0.73 (0.71 to 0.75)         | 0.30 (0.10 to 0.60) |

Telling apart by size band (report, "Telling apart"):

| Strategy | Under 500 m² | 500 to 3,000 m² | 3,000 to 10,000 m² | 10,000 m² or more |
| -------- | -----------: | --------------: | -----------------: | ----------------: |
| `today`  |         1.00 |            0.99 |               0.98 |              0.98 |
| `refit`  |         0.79 |            0.77 |               0.68 |              0.64 |
| `pieces` |         0.81 |            0.82 |               0.82 |              0.83 |
| `parts`  |         0.83 |            0.80 |               0.74 |              0.66 |

The judge's order, best first, is `refit`, `parts`, `pieces`, `today`, and your picks fall in the same order (10 pairs each; see below). Across your 40 picks 11 took the simulated building (28%) and 29 the real one. Variety, how often a real building has a simulated one as near as its nearest real one (real against real 0.49, report): `refit` 0.37, `parts` 0.35, `pieces` 0.34, `today` 0.11.

### What gives each away

The judge's top giveaways (report, "What gives it away"; a score is that measure's own telling apart):

- `today`: fills 100% of the simplest outline around it (real 96%, 0.89); builds on 50% of the ground within 7 m of the street (real 80%, 0.84); builds on 61% of the rear 30% of the lot (real 24%, 0.76); 0.8 stories shorter than its neighbours (real 0.3 taller, 0.74); rises to 2 stories (real 3, 0.74).
- `refit`: nothing stands out: its top five measures read 0.52 each, near real against real (0.53 at most).
- `pieces`: builds on 6% of the rear 30% of the lot (real 24%, 0.57); 1 m shallower than its neighbours (real 0 m, 0.57); covers 56% of the lot (real 62%, 0.57).
- `parts`: rises to 4 stories (real 3, 0.64), the same in average stories and 1 story taller than its neighbours (real 0.3, 0.64); builds on 75% of the ground 7 to 14 m from the street (real 84%, 0.62) and within 7 m of it (real 80%, 0.59).

### Facts about the ways

- `pieces` has no limit on height, so part of what separates it from the others is height, not only how its pieces are cut.
- `parts` had a first version, bare rectangles laid from the street inward. It scored 0.97 and was revised once; its scores in order were 0.97, 0.75, 0.77, 0.76 (the build record of this branch; the last is the recorded 0.76). The version scored keeps real outlines and its source's arrangement.
- `parts` plants too many towers: 15.6% of floor in towers in the 3,000 to 10,000 m² band against 3.0% in real buildings. That figure is from a smoke run (`d8a0d551e`), not the recorded run; no later run measured it. It also stands a story too tall.
- For the blind pairs both sides were drawn smoothed at 1 m, the judge's own grid: the raw scan's teeth and steps under a metre would have given the real side away at a glance. The judge itself sees the unsmoothed form at its detail level.

### Which differences are too close to call

With 10 pairs a strategy, your picks cannot separate the strategies: each strategy's interval is 0.30 to 0.60 across, and **all six pairs of strategies are too close to call on your picks** (check 4 above, the partner's difference column). The judge, on its 4,448 lots, separates every pair (no interval holds zero). The picks and the judge agree on the direction in all six pairs; that is all they can say together. Nothing disagrees.

| Pair (first less second) | Your difference       | Judge's, first ahead above 0 | Verdict           |
| ------------------------ | --------------------- | ---------------------------- | ----------------- |
| `today` and `refit`      | -0.40 (-0.80 to 0.00) | -0.29 (-0.31 to -0.27)       | too close to call |
| `today` and `pieces`     | -0.10 (-0.40 to 0.20) | -0.16 (-0.18 to -0.15)       | too close to call |
| `today` and `parts`      | -0.20 (-0.50 to 0.10) | -0.25 (-0.27 to -0.23)       | too close to call |
| `refit` and `pieces`     | 0.30 (-0.10 to 0.70)  | 0.13 (0.11 to 0.15)          | too close to call |
| `refit` and `parts`      | 0.20 (-0.20 to 0.60)  | 0.04 (0.02 to 0.06)          | too close to call |
| `pieces` and `parts`     | -0.10 (-0.50 to 0.30) | -0.09 (-0.11 to -0.07)       | too close to call |

`today` against `refit` comes closest on your side: its interval reaches zero at the upper end. `refit` against `parts` is the smallest gap on the judge's side (0.04). More pairs would narrow your side; a later set leaves out the lots of every earlier one.

### Your notes on the pairs

Yours, in plain words, as leads for the next round; the judge did not find them.

- A low share picked right is a good sign.
- Very simple geometry is hard to believe, even when it is real.
- Irregular rooftop structures (equipment, AC units) were a strong tell for the real side. They survive the plain form when they are 20 m² or more and a story high, so the judge sees them too; no strategy puts any on a roof.
- Lot 1128001 (Western Addition; a `parts` pair, band 2): some symmetry on a larger lot is more believable than a jumble.
- Lot 7546102 (Glen Park; a `parts` pair, band 3): following the road on a large lot, more so a curved one, is more plausible.
- Lot 3737042 (Financial District/South Beach; a `today` pair, band 3): you wish we could produce buildings as complex as the real one.

## The second judge

### The face finder

`massing/geom/faces.ts` reads bays, notches, jogs and small roof parts off a building's outline in its lot's frame (x along the front, y into the lot). It is the research's finder (`feat.ts`) written into the repository, with the same steps and numbers; its raster helpers are not ported.

- **What it reads.** `footprintOf` unions the columns of one story or more. `faceProfiles(footprint, street)` takes each of the frame's four directions (`FACE_DIRECTIONS`: front, rear, left, right), turns the face by its edges' length-weighted median tilt, and samples the distance to the first wall every 0.1 m. Gaps (no wall) split the face into runs. `streetDirections(lot)` gives 'front' always, and each direction a street side of 3 m or more faces (outward normal within 45°); a profile's `street` says whether its direction is in that set.
- **The constants** (`FACES`): samples every 0.1 m (`sampleM`); depths within 0.3 m are one plane (`planeToleranceM`); a plane under 0.5 m wide is absorbed by the neighbour closest in depth (`minPlaneM`); a boundary is a jog only where the wall moves 0.15 m or more within 0.25 m either side of it (`jogMinStepM`, `jogProbeM`: 17° or more off the face), so a gently skewed wall stays one plane.
- **A feature** is a plane with planes on both sides, both behind it (a projection) or both in front of it (a recess); its depth is the smaller offset. A boundary between planes is a feature of kind 'jog' (width 0, depth the step). `isFlair`: a projection or recess 1 to 6 m wide and 0.3 to 2 m deep.
- **A strict bay** (`isStrictBay`) is the research's: a projection or a recess 1.5 to 5 m wide and 0.5 to 2 m deep. A strict recess counts, as it did in the research's table, so figures stay comparable with it.
- **An edge jog** (`isEdgeJog`) is a boundary of kind 'jog' with a step of 0.3 to 2 m.
- **A small roof part** (`roofParts`, `isSmallRoofPart`) is a column under 40 m² that rises one or two stories (`storiesOf`) above the lower column it shares most edge with, and shares 40% or more of its perimeter with lower columns (a Massing's columns are disjoint, so a part stands on a column with a hole where it stands).

A known limit: a V-notch with splayed (45°) sides is counted by edge jogs, not as a street feature, because each ramp is a plane of its own; the finder is kept as the research had it so the re-measured table stays comparable.

The footprint builders the specs share (`bayHouseMassing`, `vNotchMassing`, `lightWellMassing`, `onRoof`, `uPlanMassing`, `lPlanMassing`, `threeWingsMassing` and the buildings on them) are in `massing/test/fixtures.ts`.

### New measures

Four measures of kind `outline` (`massing/measures/outline.ts`, `measureOutline`, ids in `OUTLINE_MEASURE_IDS`) follow `depthOverNeighbours` in `MEASURES`. They read the plain form's outline (`simplifyToDetail`, vector), not the 1 m grid, with the face finder above. None is size.

| Measure          | Damage      | Is                                                                                                                             | Words                                              |
| ---------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------- |
| `streetFeatures` | `face`      | `isFlair` features on street faces over their total span, times 10; 0 with no street span                                      | "has 0.27 bays or notches per 10 m of street face" |
| `edgeJogs`       | `face`      | `isEdgeJog` on all four faces over the footprint's outer perimeter, times 10                                                   | "steps its walls 0.96 times per 10 m"              |
| `smallRoofParts` | `roof-part` | the count of `isSmallRoofPart`                                                                                                 | "carries 1 small roof part" / "carries none"       |
| `mirrorFit`      | `symmetry`  | the footprint's area shared with its mirror image across x = (minX + maxX) / 2, over the footprint's area; 0 with no footprint | "mirrors 82% of its ground"                        |

`mirrorFit` is on trial until the admission test of Task 13; it is one id, one function (`mirrorFitOf`) and its own tests in `outline.spec.ts`, so it can be taken out. The measures key changes with the four ids (run files and judged files of the first judge are not read as the second's); the population key and `POPULATION_RULES_VERSION` do not. Each inside corner that steps a wall by 0.3 to 2 m counts once, though two faces can see it (`countEdgeJogs`): a face reads a jog's inside corner at the boundary and the deeper plane's depth, and the face's own turn of the outline (`FaceProfile.tiltRad`: each face turns the outline by its walls' median tilt before it is read) is undone, so the readings of adjacent faces land on the same point in the lot's frame even when their walls are not square to each other. Two readings of different faces are one jog when each is the other's nearest reading of another face and they lie within 0.35 m; no reading joins more than one other, so a chain cannot form. A corner that steps twice counts two; two separate notches never join. The perimeter is the outer rings' only, so a court does not lower the rate. On the committed fixtures a bay house reads four jogs and an L plan's `mirrorFit` is 66 of 87 m².

### Flair, measured again

`npx tsx massing/cli.ts flair` at commit `2f7d05871`, 2026-12-18 (25.9 s), on the population and the seed-0 runs of the re-score. The design's figures came from a research script; these are the committed finder's, and they are the ones used from here on. Every cell equals the research table's but one (`parts`, 3,000 to 10,000 m², street jogs 1.72 against 1.71).

| Band               | Source   | Buildings | Strict, any | Strict /10 m | Loose, any | Loose /10 m | Street jogs /10 m | Small roof part, any |
| ------------------ | -------- | --------: | ----------: | -----------: | ---------: | ----------: | ----------------: | -------------------: |
| Under 500 m²       | real     |     1,800 |       14.4% |         0.20 |      19.8% |        0.31 |              0.96 |                 0.3% |
| Under 500 m²       | `today`  |     1,800 |        0.1% |         0.00 |       0.3% |        0.00 |              0.14 |                 0.0% |
| Under 500 m²       | `refit`  |     1,800 |       13.3% |         0.18 |      19.1% |        0.29 |              1.04 |                 0.1% |
| Under 500 m²       | `pieces` |     1,794 |       11.3% |         0.15 |      16.5% |        0.24 |              0.78 |                 0.0% |
| Under 500 m²       | `parts`  |     1,800 |       13.2% |         0.17 |      19.3% |        0.27 |              1.05 |                 0.6% |
| 500 to 3,000 m²    | real     |     1,800 |       17.7% |         0.20 |      23.8% |        0.32 |              0.82 |                 0.6% |
| 500 to 3,000 m²    | `today`  |     1,800 |        0.2% |         0.00 |       0.5% |        0.00 |              0.31 |                 0.1% |
| 500 to 3,000 m²    | `refit`  |     1,800 |       16.9% |         0.17 |      23.4% |        0.27 |              0.95 |                 0.7% |
| 500 to 3,000 m²    | `pieces` |     1,798 |       11.6% |         0.11 |      15.7% |        0.17 |              0.73 |                 0.0% |
| 500 to 3,000 m²    | `parts`  |     1,800 |       15.7% |         0.16 |      21.3% |        0.26 |              0.99 |                 1.3% |
| 3,000 to 10,000 m² | real     |       633 |       22.0% |         0.16 |      27.6% |        0.28 |              1.52 |                12.3% |
| 3,000 to 10,000 m² | `today`  |       633 |        2.5% |         0.00 |       5.7% |        0.01 |              1.20 |                 0.2% |
| 3,000 to 10,000 m² | `refit`  |       633 |       26.5% |         0.15 |      31.6% |        0.28 |              1.56 |                 9.0% |
| 3,000 to 10,000 m² | `pieces` |       633 |       20.7% |         0.12 |      24.8% |        0.21 |              1.35 |                 0.0% |
| 3,000 to 10,000 m² | `parts`  |       633 |       24.6% |         0.15 |      31.3% |        0.29 |              1.72 |                 7.4% |
| 10,000 m² or more  | real     |       215 |       39.1% |         0.15 |      45.6% |        0.24 |              1.13 |                24.7% |
| 10,000 m² or more  | `today`  |       215 |        2.3% |         0.00 |       4.7% |        0.00 |              1.46 |                 0.0% |
| 10,000 m² or more  | `refit`  |       215 |       37.7% |         0.11 |      46.5% |        0.18 |              1.33 |                17.7% |
| 10,000 m² or more  | `pieces` |       215 |       40.0% |         0.08 |      51.2% |        0.15 |              1.03 |                 0.0% |
| 10,000 m² or more  | `parts`  |       215 |       47.4% |         0.14 |      57.2% |        0.22 |              1.25 |                11.2% |

The design's figures beside these: "about 1 real building in 5 under 3,000 m² has a feature on a street face" (19.8% and 23.8%), "28% at 3,000 to 10,000 m²" (27.6%), "46% above" (45.6%); "0.24 to 0.32 per 10 m" (0.24 to 0.32); `today` near none (0.00 to 0.01 per 10 m); `pieces` "about two thirds of the real rate" (0.53 to 0.77 of it by band); small roof parts on "12% and 25%" of real buildings in the two largest bands (12.3% and 24.7%). None is off by more than 0.02 or 2 points.

### The recorded proof

`time npx tsx massing/cli.ts proof --checks 1,2,3` at commit `6572ee320`, 2026-12-18: exit 0, 8 min 53 s. The judge here has 30 measures: the first judge's 26 and `streetFeatures`, `edgeJogs`, `smallRoofParts` and `mirrorFit`.

```text
check 1 passed (116.9 s)
  overall 0.51 (0.48 to 0.54), needs 0.45 to 0.55: holds
  under 500 m²: 0.48, 98.75% interval 0.43 to 0.52, holds 0.50
  500 to 3,000 m²: 0.49, 98.75% interval 0.45 to 0.54, holds 0.50
  3,000 to 10,000 m²: 0.53, 98.75% interval 0.47 to 0.59, holds 0.50
  10,000 m² or more: 0.54, 98.75% interval 0.43 to 0.66, holds 0.50
  path 0.50 (0.50 to 0.50); under 500 m² 0.50; 500 to 3,000 m² 0.50; 3,000 to 10,000 m² 0.50; 10,000 m² or more 0.50, needs 0.45 to 0.55 overall and in each band and every lot scored: holds
check 2 passed (68.9 s)
  today 0.99 (0.99 to 0.99), needs 0.90 or more; under 500 m² 1.00; 500 to 3,000 m² 0.99; 3,000 to 10,000 m² 0.98; 10,000 m² or more 0.99
check 3 passed (346.9 s)
  fill-courts (112 buildings): telling apart 0.63, 0.69, 0.97 rising; variety 0.83, 0.66, 0.19 falling; top three at 1: enclosedCourt 0.99, wallPerArea 0.85, courtWidth 0.83 (a court measure)
  level-roofs (828 buildings): telling apart 0.62, 0.74, 1.00 rising; variety 0.78, 0.55, 0.16 falling; top three at 1: roofLevels 0.95, stepPerArea 0.91, crownShare 0.79 (a roof measure)
  push-front (4448 buildings): telling apart 0.60, 0.70, 0.92 rising; variety 0.76, 0.55, 0.15 falling; top three at 1: builtNearStreet 0.90, frontLineUp 0.84, builtRear 0.63 (a street measure)
  other-lot (4448 buildings): telling apart 0.60, 0.69, 0.90 rising; variety 0.78, 0.58, 0.26 falling; top three at 1: builtMiddle 0.60, builtNearStreet 0.60, courtWidth 0.58
  straighten-faces (3281 buildings): telling apart 0.59, 0.69, 0.91 rising; variety 0.81, 0.63, 0.31 falling; top three at 1: edgeJogs 0.79, hullFill 0.70, streetFeatures 0.64 (a face measure)
  clear-roofs (147 buildings): telling apart 0.61, 0.73, 1.00 rising; variety 0.80, 0.50, 0.08 falling; top three at 1: smallRoofParts 1.00, stepPerArea 0.74, roofLevels 0.61 (a roof-part measure)
  shuffle-parts (268 buildings): telling apart 0.51, 0.53, 0.61 rising; variety 0.86, 0.73, 0.49 falling; top three at 1: builtNearStreet 0.57, edgeJogs 0.57, mirrorFit 0.56 (a symmetry measure)
```

All four measures are let in; none was tried and left out. Real against real stays a coin toss (0.51, each band's interval holds 0.50), the four damages of the first judge are still noticed, and each new damage is noticed by its own measures: `straighten-faces` by `edgeJogs` and `streetFeatures`, `clear-roofs` by `smallRoofParts`, `shuffle-parts` by `mirrorFit`. `shuffle-parts` is the weakest of the seven (telling apart 0.61 at full strength, on 268 buildings): `mirrorFit` is in its top three, at 0.56, which is what the test asks and no more.

### The new baseline

`time npx tsx massing/cli.ts score today refit pieces parts --write-report` at commit `d7eed7c71`, 2026-12-18: exit 0, 7 min 33.6 s (runs 70.2, 70.1, 98.4 and 113.4 s), under the second judge (measures key `d096edbd`, 30 measures), on the same population (key `a56acd89…`, seed 0, 4,448 lots). `massing/data/report.md` is this run. Scores under the first judge and the second are never compared: a strategy is held only to other strategies under the same judge.

| Strategy          | All bands | Under 500 m² | 500 to 3,000 m² | 3,000 to 10,000 m² | 10,000 m² or more | Three larger bands | Variety |
| ----------------- | --------: | -----------: | --------------: | -----------------: | ----------------: | -----------------: | ------: |
| `today`           |      0.99 |         1.00 |            0.99 |               0.98 |              0.99 |               0.99 |    0.10 |
| `refit`           |      0.72 |         0.79 |            0.77 |               0.69 |              0.64 |               0.70 |    0.37 |
| `pieces`          |      0.83 |         0.81 |            0.81 |               0.84 |              0.86 |               0.84 |    0.35 |
| `parts`           |      0.77 |         0.83 |            0.80 |               0.75 |              0.69 |               0.75 |    0.35 |
| real against real |      0.51 |         0.48 |            0.49 |               0.53 |              0.54 |               0.52 |    0.48 |

Guards: no strategy is unfit. `pieces` gave nothing on 8 lots (counted as told apart) and 1 was invalid (overlapping solids); the others none. Near copies 0, 4, 2 and 1 (`today`, `refit`, `pieces`, `parts`; real 5); neighbour copies 65, 27, 30 and 20 (real 471). Odd buildings 10, 69, 119 and 103. `refit` is the strategy to beat: 0.72 over all bands, 0.70 over the three larger.

### Judge versions

| Judge  | Measures key | Measures | `today` | `refit` | `pieces` | `parts` | Real against real | Recorded                                   |
| ------ | ------------ | -------: | ------: | ------: | -------: | ------: | ----------------: | ------------------------------------------ |
| First  | `e2f68c3a`   |       26 |    0.99 |    0.72 |     0.82 |    0.76 |              0.51 | the re-score under honest grading, above   |
| Second | `d096edbd`   |       30 |    0.99 |    0.72 |     0.83 |    0.77 |              0.51 | the new baseline, `massing/data/report.md` |

### Check 4 under the second judge

`npx tsx massing/cli.ts pairs keep --rejudge --file massing/data/picks/2026-12-18-building-boxes.json` wrote `massing/data/picks/2026-12-18-building-boxes.judged-d096edbd.json.gz` (every digest matched: no strategy's shape moved), then `proof --checks 4 --file` on the same picks, 2026-12-18, exit 0:

```text
check 4 reads 2026-12-18-building-boxes.json
check 4 passed (15.4 s)
  judge: population a56acd89, measures d096edbd, commit d7eed7c71
  today fooled 0.10 (0.00 to 0.30) of 10 pairs; judge 0.99 (0.98 to 0.99) over the three larger bands
  refit fooled 0.50 (0.20 to 0.80) of 10 pairs; judge 0.70 (0.68 to 0.72) over the three larger bands
  pieces fooled 0.20 (0.00 to 0.50) of 10 pairs; judge 0.84 (0.82 to 0.85) over the three larger bands
  parts fooled 0.30 (0.10 to 0.60) of 10 pairs; judge 0.75 (0.73 to 0.76) over the three larger bands
  today and refit: partner's difference -0.40 (-0.80 to 0.00), judge's -0.29 (-0.31 to -0.27) (above 0 puts today ahead): too close to call
  today and pieces: partner's difference -0.10 (-0.40 to 0.20), judge's -0.15 (-0.17 to -0.13) (above 0 puts today ahead): too close to call
  today and parts: partner's difference -0.20 (-0.50 to 0.10), judge's -0.24 (-0.26 to -0.22) (above 0 puts today ahead): too close to call
  refit and pieces: partner's difference 0.30 (-0.10 to 0.70), judge's 0.14 (0.12 to 0.16) (above 0 puts refit ahead): too close to call
  refit and parts: partner's difference 0.20 (-0.20 to 0.60), judge's 0.05 (0.03 to 0.07) (above 0 puts refit ahead): too close to call
  pieces and parts: partner's difference -0.10 (-0.50 to 0.30), judge's -0.09 (-0.11 to -0.07) (above 0 puts pieces ahead): too close to call
```

No pair of strategies disagrees. The partner's side is the same 40 picks; only the judge's scores are new, and each of the judge's differences moved by 0.01 at most from the first judge's.

## Sides

`massing/sides/` reads a lot's outline as labelled sides, the coordinates the `layout` strategy reads real buildings in and rebuilds them on other lots. It uses the lot's own `streetSides` (`population/street.ts`), the data the face finder and the measures use, so the judge and the strategy agree on where the street is.

- A side is a run of edges of `Lot.outer` with one label and one direction. A side ends where the street flag changes or an edge's direction differs by more than `SIDES.sideTurnDeg` (50°) from the side's first edge, so a 40° bend stays in one side and a 60° one is cut. A curved frontage is one street side of many edges (`labelSides`, `label.ts`).
- Labels: `street` (the lot's street edges), `rear` (a non-street run whose normal is within `SIDES.rearFacingDeg` (45°) of the frame's back), `side` (the rest). A corner lot has two street sides, a through lot streets front and back and no rear, a flag lot's pole is not a street side of its own (only its end edge faces the street). An edge shorter than `SIDES.minEdgeM` (0.05 m) joins the side before it.
- Roles (`front`, `back`, `left`, `right`) name the nearest of the four directions to the side's normal in the frame, the front being the frame's. With no street side at all (`frameFallback`) the longest edge is the street side, role `front`, and the other roles turn with it.
- The three constants are builder's calls, to be set on group 0's library (Task 21).
- Coordinates (`coords.ts`): `sideCoords(side, p)` gives `alongM`, the arc length along the side's path from its first point, and `inM`, the distance inward (negative outside), taken from the nearest segment; beyond an end a point projects on the end segment's line. `sidePoint` is its inverse and `nearestSide` picks the side whose path is nearest.
- Patterns (`patterns.ts`): `mid-block`, `corner`, `through`, `curved` (a street side of several edges turning more than 15°), `flag` (a non-street side facing the front) and `fallback`.

### The sheet

`sides sheet` draws 60 lots to be read by eye, the check SIDES is tuned against (Task 21). The lots are buildings of groups 1 to 4 only: group 0's hidden lots are never on it. Corner, through, curved, flag and fallback lots are taken first, up to 10 of each, by the hash of the seed and the lot id; mid-block lots fill the rest, one size band after another. Each picture (`sideSheetHtml`) shows the lot in its own frame (front at the bottom, not north-up; on a fallback lot the longest side stands for the street), the neighbouring parcels in grey so the streets show as the gaps, each side in its label's colour, dash and word (`S1 street`, `S2 side`, `S3 rear`), the lot's id and pattern in the caption, and no building.

A reading is one line a lot, in the order of the sheet: `lot-<n>: ok`, or `lot-<n>: wrong S<k>=<label>[, S<j>=<label>] <note>`, where `<label>` is what the reader says the side is and `S<k>` counts from 1 as the picture does. The report holds at most 3 lots wrong of 60.

- The code is guarded by `strategies/imports.spec.ts` like the strategies.

## Before adding a strategy

The checklist a new strategy follows.

- One function in `massing/strategies/`, `version: 1`.
- One line in `STRATEGIES` (`registry.ts`), in the report's order.
- One `PINNED` entry in `versions.spec.ts` with the digest the spec prints; update its report-order list in the same spec.
- `--write-report` needs every strategy scored.

## Imagery

`imagery look` (`massing/imagery/look.ts`) is the first step of the imagery test: before any image is fetched it asks whether NOAA's tile index covers the population's lots at all. `readTileIndex` reads an index with DuckDB's spatial extension and turns each tile's outline into EPSG:7131; a tile is named by its URL's file name (else a name column) and sized by a size column when the index has one (else `null`). `coverage` counts a lot covered when one tile holds its whole outline: every corner strictly inside, no side crossing the tile's, so a lot on a tile's edge or cut by it is not covered. A lot held by two tiles counts once and counts for both. The test stops when fewer than half the lots are covered.

### The look, 2026-12-17

Both mosaics cover more than half the population, so the look does not stop the imagery test. The index files are kept in `<cache root>/massing/imagery/index/2022/` and `.../2025/`, each with a `sizes.txt` of the tile sizes. The 27 covering tiles were fetched on 2026-12-17: see "The imagery tiles" below.

The limit: an index says a tile exists over a lot, not that it holds pixels there. NOAA flew shoreline lines, and a 3 km tile's square can be mostly empty inland. So the share is an upper bound until a tile is read.

### The imagery tiles

On 2026-12-17 the 27 covering tiles (14 of 2022, 13 of 2025) were fetched whole into `<massingCacheDir()>/imagery/tiles/{2022,2025}/`, 11,472,716,631 bytes (11.5 GB) in all, each file checked against its size in the index's `sizes.txt` (27 of 27 match). The imagery test itself, reading about 60 buildings against the photos, was not run on this branch and is still to do.

### 2022 mosaic

Index `https://coastalimagery.blob.core.windows.net/digitalcoast/SanFranciscoCA_RGBN_2022_9784/tileindex_SanFranciscoCA_RGBN_2022.zip` (a zipped shapefile). The look covers 28,599 of 30,390 lots (94.1%) with 14 tiles, 6,080,661,498 bytes in all (6.08 GB). Sizes are from HTTP HEAD requests on each tile's `url` (the index has no size column); lots are held whole by the tile.

| Tile                  | Bytes       | Lots  |
| --------------------- | ----------- | ----- |
| `543000e4182000n.tif` | 458,674,840 | 3,991 |
| `543000e4185000n.tif` | 530,049,000 | 260   |
| `546000e4182000n.tif` | 245,539,167 | 5,655 |
| `546000e4185000n.tif` | 553,400,968 | 1,454 |
| `549000e4176000n.tif` | 1,152,744   | 651   |
| `549000e4179000n.tif` | 129,040,815 | 3,450 |
| `549000e4182000n.tif` | 387,650,461 | 4,297 |
| `549000e4185000n.tif` | 582,924,023 | 5,806 |
| `552000e4176000n.tif` | 464,707,668 | 424   |
| `552000e4179000n.tif` | 570,861,636 | 845   |
| `552000e4182000n.tif` | 574,511,392 | 959   |
| `552000e4185000n.tif` | 526,222,112 | 973   |
| `555000e4176000n.tif` | 604,332,593 | 8     |
| `555000e4179000n.tif` | 451,594,079 | 3     |

### 2025 mosaic

Index `https://coastalimagery.blob.core.windows.net/digitalcoast/SanFranciscoCA_RGBN_2025_10318/tileindex_SanFranciscoCA_RGBN_2025.zip` (a zipped shapefile). The look covers 27,762 of 30,390 lots (91.4%) with 13 tiles, 5,392,055,133 bytes in all (5.39 GB). Sizes are from HTTP HEAD requests on each tile's `url` (the index has no size column); lots are held whole by the tile.

| Tile                  | Bytes       | Lots  |
| --------------------- | ----------- | ----- |
| `543000e4182000n.tif` | 446,694,088 | 3,939 |
| `543000e4185000n.tif` | 421,889,324 | 253   |
| `546000e4182000n.tif` | 231,682,755 | 5,604 |
| `546000e4185000n.tif` | 541,856,604 | 1,403 |
| `549000e4179000n.tif` | 100,170,804 | 3,418 |
| `549000e4182000n.tif` | 367,030,226 | 4,261 |
| `549000e4185000n.tif` | 575,051,429 | 5,760 |
| `552000e4176000n.tif` | 400,431,410 | 416   |
| `552000e4179000n.tif` | 580,849,753 | 811   |
| `552000e4182000n.tif` | 531,962,393 | 940   |
| `552000e4185000n.tif` | 450,733,720 | 946   |
| `555000e4176000n.tif` | 391,678,268 | 8     |
| `555000e4179000n.tif` | 352,024,359 | 3     |
