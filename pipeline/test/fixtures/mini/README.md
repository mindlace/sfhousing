# Mini fixture

Hand-made, SODA-shaped dataset that every SQL/chunk/tiles test and the e2e `fixture-0` are built from.
`make-fixture.ts` generates `raw/*.geojson`, `raw/*.csv` and `sources.lock.json` deterministically (fixed
key and row order, coordinates rounded to 1e-7 deg, so re-running yields byte-identical files):

```
npx tsx pipeline/test/fixtures/mini/make-fixture.ts
```

Shapes are in local metres from origin O = (-122.4195, 37.7600) in EPSG:7131, converted to lng/lat. Lot _i_
spans x in [10(i-1), 10i], y in [0, 30] unless stated; lots 15–17 are placed against the shoreline at
x = E (below), lot 18 lies directly behind lot 13, lot 19 lies beside the fixture I-80, and lots 20–25
(ids `3512020`–`3512024` and `3513001`) are the road-like rule's public strips and yards, placed as stated. SODA conventions are mimicked: lower-case property
names, numbers as strings, booleans as JSON booleans, null properties omitted. The four CSV sources follow SODA
CSV export: a quoted header, every value quoted, null as an empty unquoted field, booleans `"true"`/`"false"`,
dates `"2024-06-30T00:00:00.000"`, and numeric roll columns as `"2.0"` (`closed_roll_year` and
`year_property_built` as plain integers, as live `wv5m-vpq2` writes them). The raw files are read by
`name` from `raw/`; their sha256 is verified against `sources.lock.json`. The lock also lists the committed
binary `protomaps-basemap` (`pmtiles extract` of build 20261009 over the fixture bbox,
with the overpass's road added: Bridge deck, below) and `protomaps-fonts`
(Noto Sans glyph PBFs + OFL.txt at the pinned basemaps-assets commit); `make-fixture.ts` hashes them but does
not download them. `lidar.lock.json` (the synthetic LiDAR) sits beside the lock.

## Lots

| lot | id(s)                                            | parcel rows                                                     | land use rows                                                | buildings (Overture unless noted)                                                                | exercises                                                                                                                                                    | zoning    | height district                | roll (use/class, built, stories, units, area, land/impr)                                 |
| --- | ------------------------------------------------ | --------------------------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------- | ------------------------------ | ---------------------------------------------------------------------------------------- |
| 1   | `3512001`                                        | 1, Mission                                                      | RESIDENT, resunits 2, res 2000, totalcomm 0                  | b01 h=12 (`hs=0`), drawn with the City's outline                                                 | basic; colliding orphan target                                                                                                                               | RH-2      | `40//65-R-4`                   | SRES/F 1912, 2 st, 2 u, 2000 sf, 400k/300k; 2025+2024                                    |
| 2   | map lot `3512002`                                | 3 condo rows `3512101/102/103`; `3512103` polygon 0.2 m shorter | RESIDENT, 6 units                                            | b02 h=15                                                                                         | condo dedupe (smallest blklot), sub-lot warning                                                                                                              | RH-2 (x3) | `40//65-R-4`                   | 3 condo rows `3512101/102/103` SRES/Z 1975, 3 st, 1 u, 800 sf, 200k/300k each; 2025+2024 |
| 3   | `8711023C`                                       | 1                                                               | MIXRES 4 u res 3000 comm 500; RETAIL/ENT 0 u res 0 comm 4000 | b03 no height, num_floors 0 -> `hs=3`                                                            | duplicate rows summed; default height                                                                                                                        | NCT       | `40//65-R-4`                   | `8711023C` COMH/H1 hotel 1920, 3 st, 5000 u, 3000 sf, 500k/500k; 2025+2023 (no 2024)     |
| 4   | `0026T001A`                                      | 1                                                               | MIXED 3 units                                                | b04 no height, num_floors 4 -> `hs=2`                                                            | 9-char id; floors rule                                                                                                                                       | NC-1      | `40//65-R-4`                   | `0026T001A` MRES/A 1925, 3 st, 3 u (2024: 900 u), 3000 sf, 300k/600k; 2025+2024+2023     |
| 5   | `3512005`                                        | 1 MultiPolygon: A x[40,50] y[0,18], B x[40,50] y[22,30]         | RESIDENT 1 unit                                              | none                                                                                             | multipart ring order                                                                                                                                         | RH-1      | 40% `40//65-R-4`, 60% `65-X`   | SRES/D 1950 (2024: `"0"`), 1 st, 1 u, 1000 sf, 300k/100k; 2025+2024                      |
| 6   | `3512006`                                        | polygon with hole x[53,57] y[10,20]                             | RESIDENT 2 units                                             | b06 courtyard h=9 (outer x[51,59] y[5,25], hole x[54,56] y[12,18]); besri 1.2 m x 1.2 m h=4      | holed parcel; sliver dropped                                                                                                                                 | RM-1      | `65-X`                         | MRES/F 1940, 2 st, 2 u, 2200 sf, 350k/250k; 2025+2024                                    |
| 7   | `3512007`                                        | 1                                                               | OPENSPACE 0 units                                            | the City's 6 x 10 m x[62,68] y[8,18] h=8 (`city-0000007`, `hs=1`; Overture has none)             | ineligible; a building only the City has                                                                                                                     | P         | `65-X`                         | MISC/V built empty, 0 st, 0 u, 0 sf, 100k/0; 2025+2024                                   |
| 8   | `3512008` (x 70-80, straddles Mission/Noe at 75) | 1, analysis_neighborhood explicit Mission                       | landuse null, resunits 12, res 0, comm 0                     | none                                                                                             | `UNKNOWN` eligible; floor-area rule 3 (12x80)                                                                                                                | RH-2      | `65-X`                         | MRES/A 1960, 4 st, 12 u, 10000 sf, 800k/1.2M; 2025+2024                                  |
| 9   | `3512009`                                        | 1, analysis_neighborhood null (lies in Noe Valley)              | none                                                         | none                                                                                             | `NONE` ineligible; rule 4 (0); nhood spatial fallback                                                                                                        | P         | `65-X`                         | none                                                                                     |
| 10  | `3512010`                                        | 1                                                               | RESIDENT 3 units                                             | b10 x[95,105] y[5,25] h=18 (shared with 11)                                                      | spanning building -> 2 pieces                                                                                                                                | RH-3      | 70% `65-X`, 30% `85//120-R-4`  | MRES/F 1930, 2 st, 3 u, 3000 sf, 400k/400k; 2025+2024                                    |
| 11  | `3512011`                                        | 1                                                               | RESIDENT 3 units                                             | (b10)                                                                                            |                                                                                                                                                              | RH-3      | `85//120-R-4`                  | GOVT/X status `N` 1955, 3 st, 0 u, 6000 sf, 0/0; 2025+2024                               |
| 12  | `3512012`                                        | 1                                                               | none of its own                                              | none                                                                                             | orphan reassigned here                                                                                                                                       | P         | `Special Height District`      | none of its own (retired `3512099`)                                                      |
| 13  | `3512013`                                        | 1                                                               | RESIDENT 5 units                                             | b13 no height/floors; DataSF `mblr` `SF3512013` identical polygon, `hgt_median_m` 21.3 -> `hs=1` | IoU height rule; floor-area rule 2                                                                                                                           | C-3-O     | `120/400-R-2  //  140/520-R-2` | MRES/A 1970, 3 st, 5 u, 5000 sf, 500k/500k; 2024 only                                    |
| 14  | `3512014`                                        | 1                                                               | MIXRES 40 units res 30000 comm 5000                          | b14 h=60 (USGS Lidar)                                                                            | max height                                                                                                                                                   | C-3-G     | `120/400//120/650-R4`          | MRES/A 2015, 6 st, 40 u, 30000 sf, 3M/9M; 2025+2024                                      |
| 15  | `3512015` x[E−30, E+10]                          | 1, Bayview Hunters Point                                        | VACANT 0 units                                               | bbay x[E+2, E+8] y[10, 20] h=6, on the water side                                                | shoreline crossing: `clipped` to 2 dry pieces (land part and bbay), ~960 m²                                                                                  | RH-2      | `65-X`                         | MISC/V built empty, 0 st, 0 u, 0 sf, 100k/0; 2025+2024                                   |
| 16  | `3512016` x[E+20, E+40]                          | 1, Bayview Hunters Point                                        | VACANT 0 units                                               | none                                                                                             | wholly in the water: `underwater`, outline and 600 m² kept, ineligible, its homes kept                                                                       | RH-2      | `65-X`                         | SRES/D 1950, 1 st, 2 u, 1200 sf, 300k/100k; 2025+2024                                    |
| 17  | `3512017` x[E−30, E+0.1] y[40, 70]               | 1, Bayview Hunters Point                                        | VACANT 0 units                                               | none                                                                                             | grazes the shoreline (3 m² < 5 m²): `jitter`, geometry kept; height limit under 40 ft (§207.11(c)(2))                                                        | RH-2      | `30-X`                         | MISC/V built empty, 0 st, 0 u, 0 sf, 100k/0; 2025+2024                                   |
| 18  | `3512018` x[120, 130] y[30, 60]                  | 1, Noe Valley                                                   | RESIDENT 2 units, res 1600, totalcomm 0                      | none                                                                                             | directly behind lot 13 (shares its rear edge, no street frontage of its own); no historic row                                                                | RM-1      | `120/400-R-2  //  140/520-R-2` | MRES/A 2001, 2 st, 2 u, 1600 sf, 300k/400k; 2025+2024                                    |
| 19  | `3512019` x[-40, 40] y[62, 72]                   | 1, Mission                                                      | VACANT 0 units                                               | none                                                                                             | freeway land: unbuildable in every run; freed by hwy as one site with the I-80 ROW piece it touches (Task 4)                                                 | P         | `40//65-R-4`                   | MISC/V built empty, 0 st, 0 u, 0 sf, 100k/0; 2025+2024                                   |
| 20  | `3512020` x[-58, -53] y[10, 50]                  | 1, Mission                                                      | VACANT 0 units                                               | none                                                                                             | road-like rule: a 5 m strip (radius 2.5 m), 18 m from Mission St; nearest centreline Mission St                                                              | P         | `40//65-R-4`                   | none                                                                                     |
| 21  | `3512021` x[-50, -30] y[-16, 0]                  | 1, Mission                                                      | VACANT 0 units                                               | none                                                                                             | road-like rule: straddles Mission St (all within 10 m); public by roll class only                                                                            | RH-2      | `40//65-R-4`                   | MISC/VPUB, built empty, 0 st, 0 u, 0 sf, 0/0; 2025+2024                                  |
| 22  | `3512022` x[45, 73] y[40, 53]                    | 1, Mission                                                      | VACANT 0 units                                               | broad x[47, 53] y[43, 49] h=4 (cover 36/364 ≈ 10%)                                               | road-like rule: R3 alone (28.5 m from I-80, its nearest centreline); 7 m below the hwy band, outside its 6 m access strip but within 40 m of its freed sites | P         | `65-X`                         | none                                                                                     |
| 23  | `3512023` x[-59, -47] y[60, 80]                  | 1, Mission                                                      | VACANT 0 units                                               | none                                                                                             | road-like rule: public by City Lands only (L0003); 53 m from I-80; 7 m short of lot 19                                                                       | RH-1      | `40//65-R-4`                   | none                                                                                     |
| 24  | `3512024` x[-58, -40] y[84, 100]                 | 1, Mission                                                      | VACANT 0 units                                               | none                                                                                             | road-like rule: City Lands L0004 (no list word); a `road` row of the override file                                                                           | P         | `40//65-R-4`                   | none                                                                                     |
| 25  | `3513001` x[-58, -53] y[-60, -20]                | 1, Mission                                                      | VACANT 0 units                                               | none                                                                                             | road-like rule: a 5 m strip on block 3513, kept by the override file's `keep` row                                                                            | P         | `40//65-R-4`                   | none                                                                                     |

Shoreline: the basemap extract has z15 `earth` in tile columns 5240 and 5241 only, so the east edge of
tile 5241 (lng −122.40966796875) is the fixture's shoreline: east of it there is no land. `E` is that
meridian's local x at y = 15 m, computed in `make-fixture.ts` through the projection (≈ 866.4 m). All three
shoreline lots lie outside the tiles read in part or whole, so `land.outside_tiles` is 3.

Extras:

- Retired parcels (`active=false`): `3512099` inside lot 12 (land use RESIDENT 7 units, reassigned to lot 12);
  `3512098` inside lot 1 (land use RESIDENT 9 units, dropped since lot 1 has its own row).
- Retired parcel `3512096` x[E+3, E+7] y[22, 28] (`date_rec_drop` 2024-06-30, no land use or roll row):
  its centroid lies in lot 15's water part, so lineage matches it to lot 15 on the original polygon.
- One active parcel with no `mapblklot` (`blklot` `3512097`, x[150,160]): dropped and counted.
- Overture extras: `bpier` x[20,40] y[-40,-32] h=6 (outside parcels, inside neighborhoods, kept; its part `ppier` and LiDAR tower are Salesforce in small, see Parts and LiDAR);
  `bunder` in lot 1 with `is_underground=true` (dropped); `bmarin` y[400,410] (outside neighborhoods,
  dropped); `besri` in lot 6 (piece < 2 m2, dropped); `bbay` on lot 15's water side (its dry piece).
- Footprints: `mblr` `SF3512013` (lot 13, exactly b13), `SF3512001` on lot 1 with IoU < 0.5 vs b01 (unused),
  `CN0000001` right-of-way (ignored, `mblr` not `SF%`). As in live ynuv-fyni, `mblr` is `'SF'` + mapblklot and
  `sf16_bldgid` is a numeric-looking id (e.g. `201006.0000013`).
- Neighborhoods: `Mission` x[-60,75] y[-100,100]; `Noe Valley` x[75,220] y[-100,100]; `Bayview Hunters
Point` x[E−50, E+50] y[-100,100].
- Height and bulk districts (`datasf-height-bulk`, h9wh-cg3m; `height`, `gen_hght` as strings), all
  y[-100,100]: x[-60,44) `40//65-R-4` `"65"`; [44,97) `65-X` `"65"`; [97,110) `85//120-R-4` `"120"`;
  [110,120) `Special Height District` `"4444"`; [120,130) `120/400-R-2  //  140/520-R-2` `"520"`; [130,140)
  `120/400//120/650-R4` `"650"`. Over x[E−50, E+50) the district is split at y = 35: y[-100, 35) `65-X`
  `"65"` and y[35, 100) `30-X` `"30"`, so lot 17 (y[40, 70]) has a height limit under 40 ft. The null-id
  parcel (x[150,160]) lies in no district. Lot 18 lies in `120/400-R-2  //  140/520-R-2` like lot 13.
- Parcel attributes (`datasf-parcel-attrs`, acdm-wktn CSV): one row per parcel row above, in the same order,
  with the zoning in the lot table; retired rows `RH-2`, null-id row `P`. `centroid_latitude`/`_longitude`
  are each row's polygon centroid through the same projection. `date_rec_drop` is `2024-06-30` for `3512099`
  and `3512096`, and `2019-03-01` for `3512098`; `date_rec_add` is empty throughout (mostly empty in live acdm-wktn).
  Lot 4 is `NC-1` (ruling C2): an NC lot inside R-4 that is not Local Program, so its pre-FZP cap (4)
  differs from its FZP cap (none, form-based density).
- Assessor roll (`datasf-assessor-roll`, wv5m-vpq2 CSV): roll years 2025, 2024, then 2023, `status_code`
  `NA` unless stated in the lot table. Lots 9 and 12 have no rows; lot 13 has no 2025 row; retired `3512099`
  (centroid in lot 12) has a 2024 row only: MRES/A 1910, 2 st, 7 u, 5600 sf, 300k/200k. Lot 2's condos are
  built 1975, not 1985 as in scenario-data spec §4.11 (ruled), so the condo rule of the rent-control
  exclusion is exercised.
- Roll year 2023 has rows for lots 3 and 4 only: they carry the RA1 units cases of scenario-data spec
  §4.11. Lot 3's 5,000 units (2023 and 2025) exceed its capacity of 90 (300 m² × 3 stories / 10 m²) in
  every year, so `sd.roll.units-capacity` replaces both with its LUDB 4 (bit 3), and its missing 2024 is
  carried from 2023 (`sd.roll.year-gap`, bits 3 and 5); T11 `existingUnits` is 4. Lot 4's 900 in 2024
  fails the same rule, and the tie between 2023 and 2025 goes to the earlier year (3); the spike rule
  never sees it. `scenario.units.total` is 74 (`FIXTURE_PROFILE.scenarioUnitsRange`): 70 plus underwater lot
  16's 2 and lot 18's 2. Lot 18's 2001 also enters the 2024 RESIDENT year-built median, which is 1950 (lot 5's
  imputed 2024 year).

## Derived row counts (`src_*` after normalisation)

| table                | rows | derivation                                                                                                      |
| -------------------- | ---- | --------------------------------------------------------------------------------------------------------------- |
| `src_parcels`        | 31   | 25 lots, lot 2 has 3 rows (27), + 3 retired + 1 null-id                                                         |
| `src_landuse`        | 26   | lots 1, 2, 3 (x2), 4, 5, 6, 7, 8, 10, 11, 13, 14, 15–25 = 24, + 2 orphans                                       |
| `src_footprints`     | 6    | SF3512013, SF3512001, SF3512002 (x2), SF3512007, CN0000001                                                      |
| `src_neighborhoods`  | 3    | Bayview Hunters Point, Mission, Noe Valley                                                                      |
| `src_overture`       | 14   | b01 b02 b03 b04 b06 b10 b13 b14 broad + bpier bunder bmarin besri bbay                                          |
| `src_overture_parts` | 6    | p10, p14a, p14b, p14c, p14leg, ppier (see Parts)                                                                |
| `src_height_bulk`    | 8    | the eight districts                                                                                             |
| `src_parcel_attrs`   | 25   | as `src_parcels`                                                                                                |
| `src_roll`           | 41   | 2025: 19 (lots 1, 2 x3, 3–8, 10, 11, 14–19, 21); 2024: those less 3, + 13 + `3512099` = 20; 2023: lots 3, 4 = 2 |
| `src_streets`        | 5    | the five centerlines below                                                                                      |
| `src_addresses`      | 9    | lots 1, 2, 3, 4, 6, 10, 11, 13, 14, one each                                                                    |
| `src_city_lands`     | 4    | the four City Lands polygons below                                                                              |
| `src_historic`       | 21   | lots 1, 2 (3 condo rows), 3–17, 19 = 20, + retired `3512099`                                                    |
| `src_sb79_exempt`    | 3    | `3512012` permanent, unmatched `3512999` permanent, `3512015` temporary                                         |

## Parts

`overture-building-parts` (optional source; same release as `overture-buildings`, both `fixture` here) has
six parts. Local metres, as the lots:

| part     | building | extent                  | height | other                                                      | exercises                                                        |
| -------- | -------- | ----------------------- | ------ | ---------------------------------------------------------- | ---------------------------------------------------------------- |
| `p14a`   | `b14`    | x[132,138] y[5,25]      | 20     |                                                            | podium over the whole footprint                                  |
| `p14b`   | `b14`    | x[133,137] y[15,24]     | 60     | `roof_shape` `pyramidal`, `roof_height` 8, `min_height` 20 | tower with a roof                                                |
| `p14c`   | `b14`    | x[132,134] y[5,7]       | none   |                                                            | a part without a height (not counted)                            |
| `p14leg` | `b14`    | x[138.1,139.1] y[26,27] | 10     |                                                            | outside the footprint, inside lot 14, where b14's move leaves it |
| `p10`    | `b10`    | x[95,99.87] y[5,25]     | 18     |                                                            | covers the half of `b10` on lot 10, once moved                   |
| `ppier`  | `bpier`  | x[20,40] y[-40,-32]     | 20     | `roof_shape` `skillion`, `roof_height` 10 (drawn top 15)   | under the LiDAR (median 36): disputed and rejected (boxes)       |

## LiDAR

`usgs-lidar-sf` is locked in `lidar.lock.json` (never in `sources.lock.json`) and its sfhl/1 tile is
`raw/usgs-lidar-sf/101_50.sfhl`, which holds the whole window x[-70,300] y[-110,120] around O (written by
`synthTile`; `E` is about 866 m east, so no tile holds the shoreline lots and `bbay` has no LiDAR: the
`no_lidar` fallback). The scene is in absolute EPSG:7131 metres, with the LiDAR sitting at footprint +
(1.0, -0.3) m; b10's at (0.05, -0.3), so that it stays half on lot 10 and half on lot 11. Heights are above
local ground, extents as the footprints are mapped.

| what    | scene                                                                                                                                                                                |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| ground  | `miniGround` (below): level under every building but `b14`, whose part heights do not read the LiDAR                                                                                 |
| `b01`   | flat 12 m                                                                                                                                                                            |
| `b02`   | 15 m; its Mission-St face (y = 5, Mission St at y = -8) stands 1.5 m higher (16.5 m) over a 1.2 m band                                                                               |
| `b03`   | hag 0 (a building newer than the flight)                                                                                                                                             |
| `b04`   | 12 m (4 floors) with a veg tree x[36,40] y[12,16] overhanging its roof by 2 m at +5 m (hag 17 m)                                                                                     |
| `b06`   | 9 m courtyard (the hole x[54,56] y[12,18] stays at hag 0)                                                                                                                            |
| `b10`   | 18 m, with a 4 x 9 m region (36 m2) at 26 m over x[100.5,104.5] y[10,19], inside the uncovered half                                                                                  |
| `b13`   | gable: eave 6 m, ridge 10 m, ridge along y (x = 125)                                                                                                                                 |
| `b14`   | drawn as its parts: 20 m podium, tower body 52 m under an 8 m pyramidal roof (apex 60 m)                                                                                             |
| lot 7   | 8 m, the building only the City has                                                                                                                                                  |
| `broad` | 4 m                                                                                                                                                                                  |
| `bpier` | Salesforce in small: 12 m over its footprint x[20,40] y[-40,-32], then 24, 36, 48 and 60 m over x[22,38], [24,36], [26,34] and [28,32], full depth: four terraces 2 m per side apart |

`make-fixture.ts` writes `sources.lock.json` from scratch, so it drops the derived artifacts' entries; it then
prints the commands that bring them back (the order under Building boxes).

## Ground

`miniGround(x, y)` in `mini-ground.ts` is the ground in metres at local metres. The LiDAR tile's ground and
`ground.bin` (`encodeGround`'s bytes, raw-deflated, z15 tiles x 5240 to 5242, y 12666 to 12668) are both drawn from it. It is
20 m plus three parts, linear between the points and level outside them:

- eastward: 0 to x 41; +2 over x[46,60]; +6 over [94,106]; +9 over [121,130]; +10 from 140 (the 1:10 ramp under
  `b14`). From x 300 the ground falls to 3 m at the shoreline (`E`); past it, 1 m;
- northward: −4 up to y −31; 0 over y[3,27]; +3 from 42;
- a cone 60 m high and 200 m across at (−300, 300), under no building.

| building                | ground, m                    |
| ----------------------- | ---------------------------- |
| `b01` `b02` `b03` `b04` | 20                           |
| `b06` `besri`           | 22                           |
| `b10`                   | 26                           |
| `b13`                   | 29                           |
| `b14`                   | 29.6 (median), 29.3 (lowest) |
| `bpier`                 | 16                           |
| `broad`                 | 25                           |

`npm run pipeline -- ground --fixture` locks `ground.bin` in `raw/ground-surface/` (with no
refills and no far grid), the fixture's `ground-surface` artifact; it runs no Python. Rerun it
whenever the LiDAR tile, the ground code (`GROUND_CODE_PATHS` in `pipeline/lib/version.ts`) or
`GROUND` changes. `ground-fixture.test.ts` checks that it is current, that it is `miniGround` and
that each building's `ground_m` is the grid's.

## Bridge deck

One overpass, `w1`, in `mini-decks.ts`: a `major` road along y = 130 from x −60 to 80, its top level at 29.2 m, 8 m to
each side. It crosses San Carlos Street (x −51) and Mission Street with its rails (x 16), where the ground is 23.0 m,
and covers no lot (they lie south of y = 90). Its approaches stay at 29.2 m:

| end  | approach                          | the build ends it                                               |
| ---- | --------------------------------- | --------------------------------------------------------------- |
| west | to x −80, where the road stops    | `solid`, at x −80                                               |
| east | to x 140, while the ground climbs | `landed`, at x 94, the first station within 0.3 m of the ground |

`make-fixture.ts` writes the line to `decks.json`; `npm run pipeline -- decks --fixture` locks it in
`raw/bridge-decks/`, the fixture's `bridge-decks` artifact, and `build` lands it and writes `decks.bin`.

Its road is in `raw/protomaps-basemap.pmtiles`. `make-overpass.ts` added three `major_road` lines (`kind_detail` `primary`,
`min_zoom` 12) to the `roads` layer at zooms 12 to 15, along y = 130: x −80 to −60, −60 to 80 (`is_bridge`) and 80 to 160.
Every other feature is as extracted. It was run once, with tippecanoe 2.79.0, and refuses a file that already has them;
after a new extract, run it again before `make-fixture.ts`:

```
npx tsx pipeline/test/fixtures/mini/make-overpass.ts
```

## House fronts

`fronts/` stands in for the photos and the Python model: `readings.tsv` has b01 read as FCB and b02 as AP
with `?` floors; `guesses.json` has each house's likelihoods, `default` for those it does not name (b06 is
MR, b10 AP). `npm run pipeline -- fronts --fixture` makes the `building-fronts` artifact from them. b14 is a
tower, so it has no record. Rerun it after the boxes or the ground change, or after a change to
`FRONTS_CODE_PATHS` or `pipeline/fronts-config.ts`; `fronts-artifact.test.ts` checks that it is current.

## Outlines

`raw/building-outlines/` (`outlines.parquet`, `inputs.json`) is the fixture's locked `building-outlines` artifact: the
outline of each building, chosen and placed at the LiDAR by `npm run pipeline -- outlines --fixture` with the answers
in `outlines/answers.tsv` (`outlines/moves.tsv` has no row). The mini has too few sure buildings for an offset of its own, so the City's outlines move by
`OUTLINES.startOffsetM`, (1.15, -0.28); b01's and b02's are published so that they come to stand on the LiDAR.

| building       | outline                                                                         |
| -------------- | ------------------------------------------------------------------------------- |
| `b01`          | the City's, by the rules                                                        |
| `b02`          | the City's two halves, joined, by the rules                                     |
| `b13`          | the City's, by an answer (the rules alone would keep Overture's)                |
| `city-0000007` | the City's alone, on lot 7, by an answer (`add`)                                |
| `b03` `bbay`   | Overture's as mapped: the LiDAR has neither, so their place is a guess of (0,0) |
| `bpier`        | Overture's, moved by a guess, (1.24, -0.32)                                     |
| the others     | Overture's, moved onto the LiDAR: about (0.9, -0.36), b10 (0.125, -0.37)        |

An answer names the outlines it was given for by a hash of their published corners, so it goes stale when
`make-fixture.ts` moves them.

## Building boxes

`raw/building-boxes/` (`boxes.parquet`, `roofs.parquet`, `inputs.json`) is the fixture's locked
`building-boxes` artifact, derived from the files above by `npm run pipeline -- boxes --fixture` and listed
in `sources.lock.json` with `retrievedAt` 2026-10-10 (the fixture's date, so `builtAt` stays put). The
derivation is deterministic: rerunning on the same inputs gives the same bytes. Regenerate in this order
whenever a raw file, the outlines' answers, code or `OUTLINES`, the boxes code (`BOXES_CODE_PATHS` in
`pipeline/lib/version.ts`) or `BOXES` changes:

```
npx tsx pipeline/test/fixtures/mini/make-fixture.ts   # only when the raw files change
npm run pipeline -- outlines --fixture
npm run pipeline -- boxes --fixture
npm run pipeline -- roofs --fixture
npx tsx pipeline/test/fixtures/mini/make-towers.ts
npm run pipeline -- decks --fixture
npm run pipeline -- ground --fixture
npm run pipeline -- fronts --fixture
npm run pipeline -- solids --fixture
npm run pipeline -- fixture --update-golden
```

`boxes-command.test.ts` ("the committed mini artifact") fails when the committed artifact no
longer matches a fresh derivation.

`tiles-no-boxes/` holds main's buildings tiles from before the boxes work: `buildings.geojsonseq` (the
tippecanoe input) and `buildings.pmtiles` (byte-identical to main's `e2e/fixtures/data/fixture-0` copy,
tippecanoe 2.79.0). `tiles.test.ts` checks that the outlines as mapped, with no boxes, still give exactly
these bytes. Never regenerate them: a difference means the no-artifact path moved.

## Roof fits

`roof-fits.json` holds hand-made roof fits in place of roofer, so no test runs it; `make-roof-fits.ts`
writes it deterministically (faces drawn in local metres from O and converted to EPSG:7131 and lng/lat by
`make-fixture.ts`'s projection, then moved to where the outlines stand), one entry a bid with its LoD 2.2 fit (`detailed`) and its LoD 1.3
(`simpler`, or null):

```
npx tsx pipeline/test/fixtures/mini/make-roof-fits.ts
```

`npm run pipeline -- roofs --fixture` reads it and takes each candidate down the fit ladder against the
synthetic LiDAR (no Python, no roofer), writing `raw/building-roof-fits/` (`fits.parquet`, `inputs.json`):
the fixture's locked `building-roof-fits` artifact, listed in `sources.lock.json` with `retrievedAt`
2026-10-10 and no roofer pin. A candidate with no entry is `no_output`; an entry that is not a candidate
exits 2. Rerun it after the building boxes (the order above) whenever the roofs code
(`ROOF_FITS_CODE_PATHS` in `pipeline/lib/version.ts`), `ROOF_FITS` or `roof-fits.json` changes;
`make-fixture.ts` drops the entry with the others. `roofs-fixture.test.ts` checks it is current.

| Building       | Hand fit                                                                                                                                                              | Verdict                                                                                                                            |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `b01`          | flat box 6 x 20 m at 12 m                                                                                                                                             | fitted, rung `detailed`                                                                                                            |
| `b02`          | LoD 2.2: a faceted roof of 1,046 triangles (eaves 15 and 15.5 m), over the 1,024 budget; LoD 1.3: 15 m with the 1.2 m band at 16.5 m along y = 5, as the LiDAR has it | fitted, rung `simpler` (no fewer-planes fit)                                                                                       |
| `b04`          | a gable 12 to 16 m, ridge along y, over its flat 12 m roof                                                                                                            | fallback `roof_error` (2.45 m RMSE, 17% of cells within 1 m)                                                                       |
| `b06`          | the flat 9 m courtyard x[51,59] y[5,25] round x[54,56] y[12,18]                                                                                                       | fitted, rung `detailed`; solids cuts it through lot 6's hole x[53,57] y[10,20] into the lot's piece and the no-lot ring (`~b06/0`) |
| `b13`          | gable over x[122,128] y[5,25], eave 6 m, ridge 10 m along y at x = 125                                                                                                | fitted, rung `detailed`: the fixture's pitched roof                                                                                |
| `city-0000007` | none                                                                                                                                                                  | fallback `no_output`                                                                                                               |
| `broad`        | none                                                                                                                                                                  | fallback `no_output`                                                                                                               |

## Building solids

`raw/building-solids/` (`buildings.parquet`, `pieces.parquet`, `fronts.parquet`, `inputs.json`) is the fixture's locked
`building-solids` artifact: every building's render boxes on each lot meshed into one closed solid, derived
from the files above and the building boxes by `npm run pipeline -- solids --fixture` and listed in
`sources.lock.json` with `retrievedAt` 2026-10-10. The derivation is deterministic. Regenerate it after the
building boxes (the order above) whenever a raw file, the boxes, the solids code (`SOLIDS_CODE_PATHS` in
`pipeline/lib/version.ts`) or `SOLIDS` (`pipeline/solids-config.ts`) changes. The fixture draws b14 from
its shape file (below), bpier as a piece on no lot and b06 as one closed solid round its courtyard
(`solids-command.test.ts`).

## Hand-made tower

`towers/3512014_b14.json` is the fixture's one shape file ([format](../../../towers/README.md)); `solids
--fixture` reads this folder and never `pipeline/towers/`, and the real build never reads this one. Its shape
is the 20 m podium with a 60 m tower set back on it, the tower's north-east corner rounded and two fins on
each of its long sides. `make-towers.ts` writes it:

```
npx tsx pipeline/test/fixtures/mini/make-towers.ts
```

Its errors are made up, since `scripts/assay score` measures a point cloud and the fixture has only LiDAR rasters. Its
hashes are real: `solids` refuses the file when the shape, b14's own mesh, its ground or neighbours, or
`lidar.lock.json` has changed. So run it after `roofs --fixture` and before `solids --fixture` whenever one of
those does. Nobody has reviewed it, which `solids --fixture` counts.

## Streets

`datasf-streets` (3psu-pn9h, GeoJSON): `line` is a MultiLineString in local metres; `cnn` and `classcode` are
strings and `active` is `true`, as SODA writes them.

| cnn  | streetname  | classcode | layer       | line                                    |
| ---- | ----------- | --------- | ----------- | --------------------------------------- |
| 1000 | MISSION ST  | 3         | STREETS     | y = −8, x −60 → 95                      |
| 1001 | MISSION ST  | 3         | STREETS     | y = −8, x 95 → 148                      |
| 2000 | FIXTURE AVE | 5         | STREETS     | x = 148, y −60 → 28 (ends below lot 18) |
| 3000 | PAPER ST    | 0         | PAPER_WATER | y = −8, x E−60 → E+60                   |
| 4000 | I-80        | 1         | FREEWAYS    | y = 75, x 0 → 140                       |

## Addresses

`datasf-addresses` (ramy-di5m CSV): one address on Mission St for each of lots 1 to 14 with a building, at the
middle of the lot's front (x 10i − 5, y 5), number 2i − 1, on CNN 1000 west of x 95 and 1001 from there. Lot 2's
carries the condominium lot `3512101`; lot 4's carries no lot, so only its point says which lot it is.

## City Lands

`datasf-city-lands` (gtnh-hgvs, GeoJSON): `shape` is a Polygon in local metres; the other columns are text.

| land_id | land_name                       | category            | outline                 |
| ------- | ------------------------------- | ------------------- | ----------------------- |
| L0001   | MEDIAN STRIP AT MISSION ST      | Street Right of Way | x 0..10, y −3..3        |
| L0002   | UNDEDICATED STREET              | Street Right of Way | x −58..−50, y −100..−90 |
| L0003   | SLOPE PROTECTION AT FIXTURE AVE | Street Right of Way | x −59..−47, y 60..80    |
| L0004   | FIXTURE CORPORATION YARD        | Corporation Yard    | x −58..−40, y 84..100   |

L0003 and L0004 are the outlines of lots 23 and 24; L0001 covers 10% of lot 1 (under the 0.5 share) and L0002
names no lot, so `road_like.city_lands.unmatched` is 2.

`enrichment/road-lots.json` is the fixture override file (`ROAD_LOTS_JSON.fixture`, format in
`pipeline/lib/road-lots.ts`): a `keep` row for block `3513` (lot 25) and a `road` row for `3512024` (lot 24).
No road-like rule runs yet, so every one of lots 20–25 is eligible; the rule's expected reasons are lot 20
`r1n`, 21 `r2s`, 22 `r3`, 23 `r7`, 24 `override`, and 25 raw `r1n` kept by its block.

## Historic status

`datasf-historic-status` (3tsw-4idn CSV, `apn`, `ceqacode`, `ceqacodea10a11`), keyed by blklot:

| apn                          | ceqacode | ceqacodea10a11 |
| ---------------------------- | -------- | -------------- |
| `3512001` (lot 1)            | A        | A              |
| `3512101`, `3512103` (lot 2) | C        | C              |
| `3512102` (lot 2)            | A        | A              |
| `8711023C` (lot 3)           | B        | B              |
| `0026T001A` (lot 4)          | C        | C              |
| `3512013` (lot 13)           | A        | A\*            |
| retired `3512099`            | A        | A              |
| lots 5–12, 14–17 and 19      | C        | C              |
| lots 18 and 20–25            | no row   |                |

## Housing tiers and MOHCD rows

`datasf-housing-production` carries the four income-tier columns and `affordable_units` on every row (SODA
strings): the form-2 row (+3, 2023-05-10) has `extremely_low_income` 0, `very_low_income` 1, a blank
`low_income`, `moderate_income` 0 and `affordable_units` 1, the only in-window row with affordable homes
and positive net units, so it is the one that exercises `pr.rhna.tier-unrecorded`; the form-3 row (+2), the
form-6 row (-1) and the M25 row (2018) are all `'0'`. The mini `rhnaCompletedNet.byTier` is veryLow 0, low 0,
moderate 0, aboveModerate 3, unrecorded 1 (units still 4).

`datasf-mohcd-pipeline` (aaxw-2cb8 JSON, 3 invented rows, tier 4; every unlisted AMI band `'0'`):
`FIXTURE-MOHCD-1` (MOHCD 100% Affordable, 2 of 2: `_30_ami` 1, `_60_ami` 1), `FIXTURE-MOHCD-2` (same
programme, 6 of 6: `_50_ami` 2, `_80_ami` 2, `_120_ami` 1, `ami_undeclared` 1) and `FIXTURE-MOHCD-3`
(Inclusionary Housing, 10 of 10: `_80_ami` 10).

## Freeway land

`enrichment/freeway-land.json` is the fixture freeway-land catalog (`FREEWAY_LAND_JSON.fixture`,
format in `pipeline/lib/freeway-land.ts`): one segment `fx-i80` (I-80, CNN `4000`, curated by hand) listing lot 19 (`3512019`), with lot 18 (`3512018`, 2 homes) excluded. The
fixture build reads it, so lot 19 is scenario-ineligible and unhostable in `parcels.bin` while its T13 panel rows
stay hostable (calibration ignores the rule). Lot 19 lies in x[-60, 44), so its height district is `40//65-R-4`.

## Exemptions

`sfbos-sb79-exemptions` (Board File 260132) uses the path 2 layout of the live source: the lock holds two
stand-in originals, `raw/sfbos-sb79-exemptions.{permanent,temporary}.txt` (short text, not PDFs), and
`enrichment/sb79-exemptions.csv` is the transcription whose `# original <table> sha256=<hex> <url>` header names
their sha256, as `pipeline/enrichment/sb79-exemptions.csv` names the Board File PDFs'. Normalise checks the
lock's raw files against that header (`exemption transcription is stale` otherwise) and reads the rows:

| apn       | table     | lot                                          |
| --------- | --------- | -------------------------------------------- |
| `3512012` | permanent | lot 12 (zoned P)                             |
| `3512999` | permanent | no parcel: unmatched (`sd.exempt.unmatched`) |
| `3512015` | temporary | lot 15 (shoreline)                           |

## Transit

`make-fixture.ts` also writes three loose GTFS feeds, `raw/gtfs-{muni,bart,caltrain}/*.txt` (calendar,
calendar_dates, routes, stops, stop_times, trips), each one lock entry of six files. Every trip runs on the
weekday service `WKDY` (2026-09-01..2026-12-31) and calls at its stops one minute apart. Stop positions are in
local metres from O. The lock's newest `retrievedAt` is 2026-10-10, so the build targets Tuesday 2026-10-13.

| feed     | stops (local m)                                                                                                 | routes and trips                                                                                                                                                     |
| -------- | --------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Muni     | m1 (0,-50), m2 (0,-250), m3 (170,-50), m4 "Metro Fixture Station/Downtown" (100,100), m5 (300,300), mx (3000,0) | 22 bus m1-m2 both ways, every 10 min from 07:00 (12 trips) + 12:00; 14 bus m3-m1-mx every 15 min (8); N light rail m4-m5 every 12 min (10)                           |
| BART     | station FXST "Fixture Station" (120,110), platform FX-1 under it, FAR (6000,0)                                  | 7 "Red-S" FX-1-FAR every 15 min from 07:00 (8); bus bridge BB-A (route_type 3) is dropped                                                                            |
| Caltrain | station fixture_ct (-40,-80), platforms 70011 / 70012 under it, far_ct (0,-8000), far_ct_n (0,8000)             | 77119 Local Weekday, 70012-far_ct and far_ct-70011-far_ct_n, 40 trips each way every 25 min from 05:00: 80/day at the station, 5 per direction 07:00-09:00 (2.5 tph) |

Expected in `golden/transit.json`:

- 8 stops: m1 m2 m3 m4 m5 FX-1 70011 70012. mx, FAR, far_ct and far_ct_n lie more than 1 km outside the
  neighborhoods and are clipped.
- `calendar_dates` removes Muni's 2026-10-13, so Muni counts 2026-10-20 while BART and Caltrain count
  2026-10-13.
- m4 and FX-1 share a `place` (within 150 m, both named "Fixture Station").
- Pattern `muni:22:0:0`: 12 trips in the two-hour peak (6 tph, `tph` `[60, 0]` on the wire, which stores
  tenths) and `tpd` `[13, 13]`: peak `tph` counts departures only, so a trip's last stop (m2) adds
  none, while `tpd` counts every train serving the stop.
- V14 passes with the fixture profile: 8 stops, one heavy-rail stop (FX-1, "Fixture Station").

SB 79 as written (`policy.bin`, V32): tier 1 is FX-1 (heavy rail) and 70011 / 70012 (80 Caltrain trains a
day at `fixture_ct`, ≥ 72); tier 2 is m4 and m5 (N light rail); m1–m3 are plain bus stops (not in
`MUNI_TIER2_STOP_IDS`). Every lot lies within ½ mile of a tier-1 stop (`policy.sb79.tod_share` 10000):
lot 18 in the 200 ft band of FX-1 (9 stories, cap `unitsFor(160, 300)` = 12), lots 15 and 17 in its half band
(≈ 721 m, ≈ 718 m: 6 stories; lot 15 applies though temporarily exempt, ruling 3), the rest in the quarter band
of the Caltrain platforms (7 stories). Statuses: `applies` 1, 5, 11, 13, 15, 17, 18; `not-eligible` 7, 9,
16; `zone` 12 (P); `rent-control` 2, 3, 4, 8, 10 (`rentControlLikely` and more than 2 existing homes,
§65912.157(h)); `min-units` 6 and 14. Lots 1 and 6 have 2 pre-1979 homes, not more than two, so they are not
excluded; lot 6 (260 m²) then yields under 5 homes at full fill. Lot 14's 40 homes exceed its statute cap of
9, so every fill level is 0.

Current law (`policy.bin`, V33), §207.11 under Planning's (b)(8) reading (half the SB 79 density of the
lot's tier and band): `applies` 6, 17, 18; `exempt` 12 (permanent) and 15 (temporary); `no-limit` 1–4, 11,
13, 14 (no numeric FZP cap, base height 40 ft or more: Local Program on 1, 2, 11 and 14, form-based NCT,
NC-1 and C-3-O on 3, 4 and 13; (b)(3) comes before the R-4 and historic tests, so no lot is `r4` and lot
13's A\* is not reached); `meets-minimum` 5, 8, 10 (RH caps at or above half of 120 du/ac); `not-eligible`
7, 9, 16. Lot 17 (RH-2, `30-X`, half band of FX-1) goes to 40 ft (4 stories) with cap
`unitsFor(100, 903, 0.5, 'round')` = 11 and takes §207.11. Lot 18's RM-1 cap of 4 is below 6
(`unitsFor(80, 300)`, half the adjacent 160 du/ac), so it `applies` (not `meets-minimum`, as it would under the
literal 30 du/ac reading) with cap 6 and takes §207.11. Lot 6 applies but yields 0 either way, so it keeps FZP.

## Households and cars

`census-raw.ts` writes the mini city's Census population (make-fixture.ts locks it): ACS 2020-2024
block-group tables and B25044 margins, 160 PUMS 2024 households in one PUMA (`07507`), the
tract-to-PUMA row and a TIGER 2020 shapefile zip of three block groups in the made-up tract
`06075990100`: `…1` lots 1 to 6 and the lots west and north of them, `…2` lots 7 to 12, `…3` lots 13,
14 and 18 and the shoreline lots. All of it is invented test data. Each group's B25044 puts a sixth
or more of its households at 3+ cars, so each zone's few start households hold every car level (a
zone missing one sends the zone fit to infinity). The build reads `enrichment/parking.json` (an
invented, tier-4 cost per space, parsed by `parseFixtureParkingFile` only) and `enrichment/ami.json`
(SF AMI 2024), so fixture-0 carries `cars.bin`, `car-zones.json` and calibration `cars` with the
parking link on.
