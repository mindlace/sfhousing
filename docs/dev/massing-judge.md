# The massing judge

`massing/` scores how San Francisco-like simulated buildings look, against real buildings since 1901, and compares the generator's strategies by that score. It is a report, never a gate, and it is outside the dataset version: nothing in `src/` or `pipeline/` imports it (`massing/boundary.spec.ts`).

## Commands

| Command                                                   | Does                                                                                                                                                                                                                                                              |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npx tsx massing/cli.ts build [--force] [--write-sample]` | The real buildings into `<cache root>/massing/population/<key>/`; reused while the key holds, `--force` builds again; `--write-sample` writes `massing/test/sample.json`. Exit 2 when a raw file does not match the lock (`npm run pipeline -- fetch --restore`). |

## The real buildings

`massing/population/` builds the population every later step learns from and is judged against. It reads six locked sources from the shared raw cache and never writes there: `datasf-parcels`, `datasf-neighborhoods`, `datasf-assessor-roll`, `overture-buildings` (each through the pipeline's `normalise`), `datasf-housing-production` (`readRows`) and the `building-boxes` artifact's `boxes.parquet`. Each raw file is checked against the lock first (`verifyRaw`).

- **Lots** are the map's: `05_macros.sql` and `10_parcels.sql` run on the normalised parcels and neighborhoods, so a lot is one `parcels` row (one per `mapblklot`, EPSG:7131, the map's label point).
- **Homes and year** (`lots.ts`, SQL): the latest `closed_roll_year` per `parcel_number`, joined by blklot to the lot (condo sublots included). Homes are the sum of `number_of_units`, year the earliest `year_property_built`, last year the latest; a year outside 1850 to its roll year is no year. Residential when a parcel's use is `SRES` or `MRES` or its class `RH`. Admitted: lot under 20,000 m², 2 or more homes, year 1901 or later, last year 2022 or earlier. The completion record adds a lot only where the roll shows fewer than two homes: homes summed, year of the first completion 1990 or later, the last 2022 or earlier, 2 or more homes.
- **`RH`** is "Residential Hotel & SRO" in the City's roll (use `COMH`), read on 2026-12-16 from `https://data.sf.gov/resource/wv5m-vpq2.json?$select=property_class_code,property_class_code_definition,use_code&$where=property_class_code='RH'&$group=property_class_code,property_class_code_definition,use_code`.
- **Shape** (`adapters.ts`, `boxesAdapter`): the Overture buildings sharing more than 15 m² and more than 30% of themselves with the lot; their box rows other than `front`, the whole footprint where the box geometry is NULL, clipped to the lot; boxes become columns tallest first. A lot whose buildings have no box row has no LiDAR shape. Box rows with an unreadable or non-positive height are refused when read and counted (`boxes.height-unreadable`).
- **Street sides and front** (`street.ts`): a side is a street side when, at 20%, 50% and 80% along it, the points 2.5 m and 5 m outward both fall in no map lot (the lot itself included), at two places of the three. The front is the side direction (outward normals within cos 0.95) with the most street length, and in it the longest side. With no street side the longest side is the front, marked a street side, and the lot counts as a frame fallback.
- **Twin lots** (`sameGroundGroups`): two map lots are the same ground when they share more than half of the larger lot's area, so more than half of both (`sameGroundSql`, the one test for merging and for neighbours); any chain of such pairs is one building (a condo split over mapblklots, a lot drawn inside another). Before any rule its homes are summed over every lot of the group, its years are the earliest and latest, it is residential when any lot is, and completion rows on any of its lots count for it; it is kept once under the lowest lot id, the others in `twinIds`, and takes the largest lot's outline, label point and block (`outlineId`). A lot drawn over several others (a container) is the same ground as none of them; nor are lots that touch or overlap a little. One hand-kept exception, `NOT_SAME_GROUND` in `lots.ts`: 0300021 and 0300025 pass the rule but 0300025 is a container lot that also holds 0300022, its own building; the build warns when a listed pair no longer passes the rule.
- **Floor area** is the DETAIL massing's columns, area times top over 3.1 m; it sets the band and the floor-per-home guard. Real and simulated buildings are sized the same way, at the level they are compared. The built share is the 1 m raster's built cells over its lot cells.
- **Removals**, each lot's first fault in this order, counted: no LiDAR shape; under 20% built; floor per home outside 15 to 320 m².
- **Sample** (`sample.ts`): in the two smaller bands the first 600 of each era by `fnv1a32('massing-sample:' + id)`, the two larger whole. Groups are `fnv1a32('massing-group:' + block) % 5`, the block as `SQL_BLOCK_OF`.
- **Neighbours**, for the sample only: the buildings of every map lot within 0.5 m of the outline, in the lot's frame, at DETAIL, never the building's own group or a lot on the same ground (counted, `neighbours.same-ground-lot`); twins beside it come once, by their outline lot. Each neighbour is cut back to what stands outside the lot and pieces under 15 m² are dropped, so a container lot over this one never brings this building back as its own neighbour.

### The cache

`<cache root>/massing/population/<key>/` holds `population.json.gz` (the sample with its lots, massings and neighbours, and the counts), `lots.json.gz` (id, band, era and EPSG:7131 outline of every lot in the filtered population: `loadAllLots`), `report.md` (the tables below) and `work/` (the DuckDB file, the normalised parquet and links to the raw files under their lock names). The key is the sha256 of the six sources' file sha256s, `POPULATION_RULES_VERSION` and `DETAIL.id`; `loadPopulation` refuses a population drawn at another detail level, and `--force` normalises the parquet again. The geometry code is not hashed: `build.spec.ts` pins a digest of fixture boxes through `boxesToMassing`, `simplifyToDetail` and `rasterize`, and when it moves, raise `POPULATION_RULES_VERSION`, rebuild with `--force` and re-pin.

`massing/test/sample.json` (committed, about 120 KB) is 3 buildings a band, each from another group, chosen by `fnv1a32('massing-test-sample:' + id)`, rings to the millimetre.

### The run on 2026-12-16

Key `89d52a5c7206…` (rules version 4), 3 min 55 s on this machine (the frame and shape of 31,113 lots about 2 min, the sample's neighbours about 1.5 min). The filtered population is 30,383 (the spec's 30,386):

| Size band (floor area) | 1901 to 1945 | 1946 to 1989 | 1990 to 2022 |    All |
| ---------------------- | -----------: | -----------: | -----------: | -----: |
| Under 500 m²           |       13,410 |        4,488 |          713 | 18,611 |
| 500 to 3,000 m²        |        7,451 |        2,789 |          682 | 10,922 |
| 3,000 to 10,000 m²     |          313 |          164 |          158 |    635 |
| 10,000 m² or more      |           16 |           80 |          119 |    215 |
| 42 m or taller         |           12 |           40 |           39 |     91 |

Candidates 31,113 (roll 31,010, completion record 103). Removed: no LiDAR shape 144, under 20% built 57, floor per home outside 529. Frame fallbacks 177, residential hotels 62, from the completion record 92. Twin groups 500 (1,006 lots), 323 of them kept, 132 in the sample. The sample is 4,450.

The spec's table counts the roll only. Without the 92 completion-record lots (44, 26, 12 and 10 in the four bands, all 1990 to 2022, 4 of them 42 m or taller) every band cell is within 4% of it but one building: 0304020 (twin 0304024, whose year is earlier) moves from 1946 to 1989 into 1901 to 1945, 16 against 15 in the largest band. The 42 m row's 1901 to 1945 cell is 12 against 14: floor area at DETAIL takes two over 320 m² a home (0097008: 319 raw, 328 at DETAIL; 0222009: 309 and 337).
