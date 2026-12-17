# The massing judge

`massing/` scores how San Francisco-like simulated buildings look, against real buildings since 1901, and compares the generator's strategies by that score. It is a report, never a gate, and it is outside the dataset version: nothing in `src/` or `pipeline/` imports it (`massing/boundary.spec.ts`).

## Commands

| Command                                                                      | Does                                                                                                                                                                                                                                                                                                                      |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npx tsx massing/cli.ts build [--force] [--write-sample]`                    | The real buildings into `<cache root>/massing/population/<key>/`; reused while the key holds, `--force` builds again; `--write-sample` writes `massing/test/sample.json`; prints `other`'s share of built floor per band (Parts). Exit 2 when a raw file does not match the lock (`npm run pipeline -- fetch --restore`). |
| `npx tsx massing/cli.ts score [<strategy>...] [--seed <n>] [--write-report]` | Each strategy (default every one in `STRATEGIES`) over the five folds, its run and score to `<cache root>/massing/runs/<population key>-<measures key>-<seed>/<strategy>.json.gz`, and the report with the real-against-real control beside it; `--write-report` also writes `massing/data/report.md`. Seed 0 by default. |
| `npx tsx massing/cli.ts proof [--checks 1,2,3,4]`                            | The proof checks named (default 1 to 3, with a line saying check 4 is not built), one line per result; the first check that fails stops the run, exit 1.                                                                                                                                                                  |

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
- **A run** (`run.ts`): the strategy on every hidden lot, with the homes its fold's library wants for the real building (`homesWanted`; the real building gets the same homes) and the seed `fnv1a32(lotId) ^ seed`. A lot that throws is caught and counted; one that returns nothing or no solids gives no building, and its real building is dropped too, so both sides hold as many. Solids the judge cannot make a height field of are the judge's failure: the lot is invalid, with the message, and dropped the same way.
- **Distances** between buildings (variety, sameness, odd, near copies) are `distanceBetween` on the fold library's scaler over every measure but `logHomes`, each difference counted at most 3 spreads.

### Scores

Every interval is 95%, from 1,000 draws of city blocks with replacement; the report gives each band's pairs, the blocks they stand on and the draws skipped (a draw where a band holds one class only). On pure noise over blocks as uneven as the real ones, the intervals ran slightly narrow: they held 0.50 in 92 to 96% of runs.

- **Telling apart**: the AUC of the pooled out-of-fold scores in each size band (the real building's band); the headline is the plain mean of the four bands, its interval from the same draws. 0.50 is a coin toss, lower is better.
- **Without size**: the same, by a second forest without floor area, height and density (`size` in `MEASURES`).
- **By era**: the AUC of the rows whose real building is of that era.
- **Variety**: the share of hidden real buildings whose nearest simulated building of another block is no farther than their nearest real one of another block. Real against real reads about 0.5.
- **What gives it away**: each measure's own AUC folded about 0.5, the top five, lot area, homes and having neighbours left out, in words with both medians.
- **Sameness nearby**: of pairs within 200 m (`centre7131`) hidden in the same fold, the share that are near copies (under the library's near-copy distance), simulated against real.
- **Odd**: a simulated building farther from every hidden real building of its fold (its own lot's included) than the 99th percentile of real buildings' distance to their nearest other real one of the fold.
- **Compare**: the first strategy's headline less the second's over the same block draws; "too close to call" while the interval holds zero. Scores from different populations, sources or detail levels are never compared (the report refuses them too); runs of different seeds are.

### Guards

Counts beside the score, most with the same test on the hidden real buildings of the lots that gave a building:

- **Invalid**: a solid outside the lot, overlapping or unsupported (`checkSolids`), a source outside the library, or solids the judge cannot read (**unreadable**).
- **Nothing** and **errors**: lots that gave no building, and those that threw.
- **Floor per home outside**: floor area over homes outside the library's 5th to 95th percentile for the building's own band; the real rate is over the hidden 1990 to 2022 buildings and their roll homes.
- **Near copies**: under the near-copy distance from one library building. **Neighbour copies**: against one adjoining lot at a time, the building moved so the two bounding boxes in the lot's frame line up (each corner and the centre), the ground both build with tops within one story is over 95% of each one's built ground; a house that only fits inside a larger one next door does not count. Turned or mirrored copies are not counted. Real buildings beside their like still do: 466 of 4,450, nearly all under 3,000 m².
- **Over 8 solids**, **over 128 corners**, **staircase runs** (the simulated solids; the real buildings' column outlines), and the median and slowest milliseconds a lot.

A strategy is unfit, whatever its score, above 2% invalid lots or when its floor per home falls outside more than twice as often as real buildings'.

The judge's own failures on the simulated side (a guard's geometry throwing on odd solids) count the lot as invalid with the message and drop it whole, as unreadable solids do; the report lists invalid lots by reason.

## Scores

`massing/strategies/registry.ts` (`STRATEGIES`) lists the strategies `score` runs, in the report's order.

- **Today's generator** (`today.ts`): the lot as the map's parcel record (`parcelRecordOf`: rings in EPSG:7131 less the label point, to the centimetre, largest part first, `eligible`, nothing on it); `candidatesOf` with the generator seed `fnv1a32(lot.id)`, as the map passes it; of the options within log 1.1 of the closest option's distance from the homes wanted (in log homes), one picked by `rngFor('today', seed)`, so every form shows up; `generateForm` at that form and stories; parts with `role: 'roof'` dropped; footprints back through `fromLngLat` and `label7131` into the lot's frame; then `cleanSolids`. It copies no building (`sources` empty) and returns nothing when the lot holds no option.
- A run file holds `{ run, score }`, typed arrays as plain arrays.

## Parts

`massing/parts/` cuts a building's 1 m raster into parts by what they do (`cutParts(grid, lot, homes = 0)`), in floor voxels (a cell's stories), so the built parts partition `gridFloorAreaM2` exactly; `voxelPart[cell × maxStories + story]` names each voxel's part, −1 where nothing is built. Real and simulated buildings take the same cut, inside `measureBuilding`. The rules (`PART_RULES`) were set by looking at group 0's library (groups 1 to 4) only, by picture sheets and the `other` share, then frozen; a rule is code, so it is not refitted per fold.

The front distance is the nearest street side (`toStreet`), or y on a lot with none; street sides within cos 0.95 of one direction are one side. In order:

1. **Base**: the lowest h of 1 or 2 stories where the cells of h stories or more are at least half the built cells, cells over h stand on under half of them, and the top is at least h + 2. Its voxels are every built cell's up to story h.
2. **Tower**: going up the building's story levels, a 4-connected plate (cells at that level or more) whose box has both sides 12 m or more, a long side under 2.5 times the short, fills 40% of its box or more (a cross plan fills about 45%), holds 1,600 m² or less, and rises 4 stories or more above the median of the built cells round it; with nothing built round it, 8 stories or more. It holds under half the built cells, unless it has 8 stories and the building covers under half its lot (a tower on open ground). The lowest such level wins. Its voxels are from the base up.
3. **Stepped top**: in each tower and each connected mass of the rest, the lowest story whose plate is under 80% of the plate below and set back from that plate's street face by 1.5 m or more, or inside it on every side; its voxels from there up, and again within it, one part a step.
4. **Bars and wings**, over the rest's voxels below any stepped top, by plan:
   - **Street bar**: the built share of each 1 m band of front distance; the bar starts at the first band at half the peak share or more (within 8 m of the street, else no street bar) and ends where the share falls under half the peak, at most 30 m deep; every cell in front of its end. A piece behind it 3 m deep or less is its ragged back edge.
   - **Rear bar**: the same from the rear (within 8 m of it, at most 30 m deep), of what no street bar took; a piece that meets no street, is the building's back (from most of its back edge nothing is built further from the street) and is longer than deep or across 60% or more of the lot where it stands.
   - **Side wing**: a piece left that touches a bar, at most 15 m wide (area over its length back) and no wider than long.
   - A piece left that is no wing whole is taken apart by runs of cells: a strip at most 15 m across and longer back is a wing where it touches a bar; one at most 15 m back and longer across is a rear bar when it is the building's back; the rest is **other**.
   - A piece of a bar, wing or `other` under 20 m² (DETAIL's roof part) joins the touching piece it shares most cell sides with.
5. **Open ground**: a 4-connected piece of open lot cells is a **court** when, for three of the four directions or more, half its cells or more see a built cell that way before the lot's edge; else, when it reaches the rear (a cell within 1 m), its cells nearer the rear than the street are a **rear yard**. Other open ground is no part.

Each part has its cells, first and last story (0 for open ground), floor area, plate, frontage (cells within 1 m of a street, in metres), lit sides (`all` for towers and stepped tops; else `street`, `yard`, `court`, `rear` by what it touches), the parts it joins (voxels touching across a face; open ground the first story beside it) and `homesHeld`, homes by share of floor (no measure reads it). Width and depth are the box's along x and y, except: street bar depth to its farthest cell's far edge and width plate over depth; wing length back and width plate over length; rear bar depth from the rear and width plate over depth; court width twice the most steps from a court cell to the nearest cell outside it.

**Change**: a part is `repeated` when another of its kind on the same stories has a plate within 15% of its own; else by kind (`CHANGE_BY_KIND`): a kind whose size along its run (a street bar's frontage, a wing's length, a rear bar's length, else the long side) spreads from p5 to p95 over twice as much as its size across is `stretched`. On group 0's library only street bars do (9.2 times against 3.9: wings 7.1 against 4.2, rear bars 9.4 against 6.9); every other kind is `kept`.

**Recipe** (`recipeOf`): the parts by level, lowest first, like parts counted, open ground last, in the manner of Proc-GS (arXiv 2412.07660): `L1-2: base | L3-15: tower`, `L1-5: street-bar×2, side-wing, rear-bar | ground: court`.

**Library**: `makeLibrary` records every part of every library building (`partRecordsOf`, from the cut its measures were taken from) and fits `partRanges` (`fitPartRanges`): each kind's p5 to p95 width, depth and stories, with `fittedOn`. A kind the library never shows gets [0, 0]: no size to lay it at.

**Measures** (kind `part`, each 0 when the part is absent): `streetBarDepth` (street; floor-weighted mean depth of street bars), `wingWidth` (floor-weighted mean width of side wings), `baseHeight` (roof; the base's stories), `towerPlate` (the largest tower plate, m²), `courtWidth` (court; the widest court). The other 21 measures are unchanged (636 sample buildings, every value equal). Run files sit under a measures key (`fnv1a32` of the measure ids, `PART_RULES` and `CHANGE_BY_KIND`), so runs scored with other measures are never read as these.

**Cost**: the cut takes 1.3 ms a building against 3.2 ms for the raster and 5.2 ms for all measures; a score run of today's generator took 92.5 s against 76.2 s before, on the same busy machine.

### `other` and the kinds, by band

Share of built floor (buildings holding the kind) over every building of the sample, 4,448 (the cache holds massings for the sample only), on 2026-12-17. Courts and rear yards hold no floor.

| Band               | Buildings |   `other` | Street bar    | Side wing  | Rear bar   | Base      | Tower      | Stepped top | Court | Rear yard |
| ------------------ | --------: | --------: | ------------- | ---------- | ---------- | --------- | ---------- | ----------- | ----- | --------- |
| Under 500 m²       |     1,800 | 0.4% (13) | 95.7% (1,775) | 1.7% (46)  | 1.5% (69)  | 0.2% (5)  | 0          | 0.5% (39)   | (343) | (1,782)   |
| 500 to 3,000 m²    |     1,800 | 0.6% (27) | 90.8% (1,772) | 2.4% (117) | 4.9% (264) | 0.6% (19) | 0          | 0.7% (45)   | (653) | (1,713)   |
| 3,000 to 10,000 m² |       633 | 2.9% (72) | 83.6% (614)   | 2.8% (102) | 6.9% (262) | 1.4% (13) | 1.6% (9)   | 0.7% (145)  | (296) | (525)     |
| 10,000 m² or more  |       215 | 9.2% (95) | 54.2% (193)   | 1.7% (73)  | 5.8% (123) | 0.8% (8)  | 25.5% (59) | 2.7% (118)  | (123) | (143)     |

On group 0's library alone `other` is 0.4%, 0.5%, 2.4% and 9.2%; on group 0 itself 0.1%, 1.0%, 4.9% and 9.3%. Under 10% in every band, but the largest band only just.

Shapes with no kind of their own, left as they fall: a slab covering its whole lot is a street bar to 30 m and a rear bar or `other` behind; a block set back from every street is a rear bar when it is the building's back, else `other`; the commonest `other` in the largest band is the wide middle of deep buildings behind their street bars, slabs with plates over 1,600 m² (3702A002, 47 × 95 m, 17 stories) and rows of bars between courts. Known misreads: the base rule rarely fires (27 library buildings), so a tall tower over a one-story podium covering more than half of it reads as a one-story street bar under a 19-story stepped top (0215001); bars running across a lot whose street is on its side can read as rear bars (0850012).

## Proof

`massing/proof/` shows the judge works before strategies are compared. `proof` runs the checks in order and stops at the first that fails.

1. **Real against real** (`control.ts`, `realControl`): in each hidden group the real buildings of half the blocks (`rngFor('control', block)() < 0.5`) are labelled simulated, each one row with its own homes wanted and lot, scored like any strategy. Passes when the headline is 0.45 to 0.55 and each band's interval, widened to 98.75% (four bands at once), holds 0.50. Beside it, the **path control** (`pathControl`): each hidden building's copy sent down the path every strategy's solids take (`copyStrategy`: its columns as solids, `cleanSolids`, then the run's height field and detail level) and scored against the real one; it passes at 0.45 to 0.55 overall and in each band, and only when every copy was scored (a lot that gave nothing or that the judge failed on fails it). The copy's source is the hidden building itself, outside the library by design: it never enters the strategy registry and its guards are not read. Both must pass. On the rules version 8 population: real against real 0.51 (bands 0.48, 0.50, 0.54, 0.53), the path 0.50 overall and in every band (before the tidy was part of the plain form, the copies read 0.65, 0.86 in the largest band).
2. **Today's generator**: a run at seed 0 scores 0.90 or more overall.
3. **Damage** (`damage.ts`): real buildings spoiled at DETAIL in four known ways, each through the path a simulated building takes (`asSimulated`: solids, `cleanSolids`, height field, detail) and measured with the same homes:
   - `fill-courts`: open ground (no column of a story) the lot's edge cannot be reached from, 4 m² or more, raised to the lowest roof beside it;
   - `level-roofs`: every column of a story or more at their mean top weighted by ground (lower columns, walls and sheds, stay as they are and are no roof level), so the floor area moves by under a story of the footprint, rounded to whole stories;
   - `push-front`: every column 3 m away from the front, into the lot, clipped to it;
   - `other-lot`: a library building of another size band, its lot's bounding box scaled onto this lot's, heights kept, clipped (Task 11's warp replaces the scale).

   A building is in a damage's set only when the damage changes it (`damage` returns null for no court, one roof level, nothing left); one whose damage throws is counted as the judge's failure and left out. At shares 0.25, 0.5 and 1 the first share of the set, by `rngFor('damage-share', id, lot)`, gets its damaged twin, the rest themselves with the same homes; a larger share holds the smaller. Passes when, for every damage, telling apart rises and variety falls across the shares (point estimates, strictly), and for courts, roofs and fronts a measure tagged `court`, `roof` or `street` is among the top three giveaways at share 1.

4. **The partner's picks**: with Task 16.
