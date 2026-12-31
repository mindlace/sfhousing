# The ground surface

One grid of ground heights for the whole map area, locked as the `ground-surface` artifact and served as two files: `terrain.pmtiles`, elevation tiles for MapLibre, and `ground.bin`, the grid itself. The map draws its hills and their shading from the first (`buildStyle`); if either file fails, `SimMap` draws the flat map from then on, with one warning. A terrain request that fails before any heights have come is made again after 1, 3 and 9 s (`ground/terrain-retry.ts`), and only the last failure, or a 404, makes the map flat. The mesh worker asks for `ground.bin` again after 1 and 3 s in the same way (every building waits for it, so two tries, not three); a file that does not decode is not asked for again. Until the ground is drawn with heights at the view's centre (not at the first tile that loads: MapLibre may draw from another), or the map is idle with none in view and no retry waiting, the page's grid is held back (`MapGround.hold`): existing buildings are drawn flat, simulated ones, bars and limits wait, and all of them take the hills in one step. The mesh worker reads the second, stands every existing building and cleared lot on it, and gives the page its copy. `npm run pipeline -- ground` makes the artifact; `build` only reads it.

The grid is the zoom 15 tiles over the pipeline's `BBOX`: 18 by 18 tiles from 5231, 12658, so 4,608 by 4,608 samples, each about 3.8 m across. Heights are decimetres, NAVD88. A second, coarse grid holds the ground past it for the terrain tiles ([Past the edge](#past-the-edge)).

## What it is made of, in order

`pipeline/lidar-raster/sfh_ground/compose.py` takes the city's LiDAR tiles (`usgs-lidar-sf`, 1 m ground cells), the point cloud they came from, the USGS 1/3 arc-second elevation (`usgs-3dep-13`), the land, piers and lakes of the basemap (`pipeline/lib/ground/masks.ts`) and the lines of the bridge decks (`bridge-decks`, [decks.md](decks.md)).

1. **Deck fill.** The ground cells under bridge decks are filled again, and one street is laid by hand (below).
2. **City samples.** Each sample is the mean of 16 reads of the 1 m cells.
3. **USGS samples.** One read a sample, for everything the survey does not cover.
4. **Cover.** The survey covers a sample when a ground point falls in it, or when it lies in a gap up to `surveyGapM` wide or in an enclosed hole. The LiDAR tiles are not enough to tell: they carry their edge values out into the sea and Daly City as false flats.
5. **Blend.** Covered land is the city's height, unchanged. Past it is USGS, plus the city's offset from USGS at the nearest covered sample, fading to nothing over `blendM`.
6. **Behind piers.** Land whose gap closes only when the drawn piers count as survey takes the city's height, where USGS has it below `seaM` and the city has it at or above. This is for sheds: a roof leaves no ground points, and a gap open to the bay is no enclosed hole. The case is -122.36988, 37.74036, 24,573 m², which stood at 1.0 m and now stands at 2.3.
7. **Water.** A lake takes the `lakeRimShare` quantile of the ground touching it, or `seaM` where it touches the sea. A pier takes the median of its measured surface, at least `seaM`. All that is not land takes `seaM`, and so does low land joined to it, as a beach is at low tide. A hollow with higher land round it stays as measured.
8. **Slits.** An enclosed group of up to 8 samples of sea is a gap between a pier's outline and the land's, and takes the median height round it (`SLIT_SAMPLES`, `surface.py`). The largest slit had 5 samples; the smallest real dock has 34.

### Open water that the basemap draws as land

At -122.3624, 37.7311 and -122.3632, 37.7317 (two piers at Hunters Point) and at -122.3579, 37.7293 (past a wharf's end) the basemap has land and aerial photos show water. They stay at sea level: USGS has the water there, no survey point covers them, and no pier closes the gap. The LiDAR tiles invent ground at 3 to 4 m there, so step 6 without its pier condition would raise them. It would also stand single samples of the Marin beach at 11 and 15.9 m.

### Past the edge

Zoom out and a terrain tile reaches past the grid: to Marin, the East Bay and down the Peninsula. `GROUND.far` is a second grid for that, zoom 11 pixels (about 60 m) over the four zoom 8 tiles the city's grid touches (40 and 41 by 98 and 99). `far_ground` (`surface.py`) reads USGS at each sample where the basemap has land at zoom 10, and has `seaM` elsewhere and past the USGS file. It is in the artifact as `far.bin`, read by `build` only: `ground.bin`, its bounds, the decks' ends and the bridge roads' filter stay the city's grid.

- **The seam.** A tile's pixel on the city's grid is the mean of its samples; any other is `far.bin`, bilinear (`withFar`, `terrain.ts`). The grid ends between pixels at every zoom from 8. On the grid of 2026-12-22 the step across the edge was about as large as those between pixels beside it.
- **Where it ends.** The basemap extract has four tiles at zoom 10: -122.70 to -121.99, 37.44 to 38.0. A tile it lacks is sea, so the hills stop there, up to 639 m high. From the city their far side is out of sight.
- **Below the sea.** The land is not raised to `seaM` as the city's is: the quarry at -122.4533, 37.9867 is a hole 103 m deep.
- **With no `far.bin`** (the mini fixture, and an artifact from before it) the grid's edge rows are drawn on, as combed land.

## The numbers

`GROUND` in `pipeline/ground-config.ts`; its hash is in the artifact.

| Number         | Value | Why                                                                                                                                                                             |
| -------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `abutmentM`    | 2     | Ground less than this below the deck is its abutment. Filling from it made a ridge under Geary at Fillmore, 3.4 m off the grade; without it, 0.23 m                             |
| `shadowM`      | 4     | A deck shades a strip 2 to 3 m wide beside it that has no ground points either                                                                                                  |
| `rimCells`     | 2     | The width, in 1 m cells, of the measured ground round a deck that the fill is drawn from                                                                                        |
| `lowShare`     | 0.1   | With less of the rim than this below the abutment, or under 3 cells, the deck lies on the ground and is left alone. Otherwise a deck with one low corner has a pit dug under it |
| `scanDepth`    | 7     | The deepest point cloud level read to find decks and the survey's edge                                                                                                          |
| `surveyGapM`   | 60    | Closes the gaps of all but the largest buildings. 200 would also reach the shed, but adds 2,127 samples elsewhere                                                               |
| `blendM`       | 100   | The city is 0.4 m under to 1.3 m over USGS along Daly City (10th to 90th percentile)                                                                                            |
| `seaM`         | 1     | The sea and the bay, flat at about their mean level                                                                                                                             |
| `lakeRimShare` | 0.1   | Banks rise within one sample, so a median reads high. Gives Lake Merced 5.7 m                                                                                                   |

`streetsUnder` is beside them: the streets laid by hand ([The deck fill](#the-deck-fill)).

## The deck fill

The LiDAR tiles fill unmeasured ground from every point round it. Under an overpass that takes in the abutments, so the street beneath rises towards the deck. `refill.py` takes a deck to be a group of class 17 cells and the unmeasured cells within `shadowM`, finds the measured cells round it, drops the abutments, and fills between the low ones at a straight grade. Cells past them whose nearest neighbour is abutment keep the old fill. The fill never changes a measured cell. A deck across tile edges is filled in one window.

**Decks the LiDAR does not mark.** By length, about 18% of street, 32% of foot and cycle and 40% of rail bridges have no class 17 point. For these `add_unseen_decks` (`compose.py`) lays locked `bridge-decks` lines into the deck cells, each cell at its line's height and inside its line's own width. The lines are those with a slab whose height was read at most of its stations; a line whose rule is `worked-out` stays out. The fill tells abutment from low ground by the deck's height to within `abutmentM`, so a guessed height would decide which is which: at Daly City's BART station three guessed tracks made part of the platform beside them pass as low ground, and dug a dent beside it. A cell stays as it was where a class 17 cell lies under the same line within 10 m along it, and past the survey. The fill then treats both alike. So `ground` needs `decks` to have run, and `decks` never reads the ground.

**A street laid by hand.** `GROUND.streetsUnder` lists streets to lay (`lay_street`, `refill.py`): a straight grade between the median measured ground within 3 m of each end, over the street's width, after the fill. Unlike the fill it writes over measured cells: at the street's sides these are the embankment's face, and kept they would stand in the street (13 cells at Blanken Avenue, 0.8 to 13.1 m lower). There is one, Blanken Avenue under 101 at -122.3955, 37.7109. The strip with no points there is wider than `shadowM`, so the fill sees only the embankment, 10 m above the street; `shadowM` 6, 8 and 10 do not mend it, and the deck has its class 17 points, so no line is laid there. It runs from 8.6 to 7.4 m. `refills.json` does not list it; the command prints its two ends.

`refills.json` has a record a deck, the largest change first: `lngLat`, `cells`, `changeM`, `rule` (`grade` or `as-measured`), `lowRim` and `rim`. The live run finds 220 decks, grades 179 and refills 833,871 cells.

What it misses:

- **Two levels.** Where decks cross, only the higher is seen, so an abutment of the lower can pass as low ground.
- **Decks with a guessed height** and no class 17 point: the ground under them stays the tiles' own.

## The files

**`ground.bin`** is the codec's bytes (`src/lib/data/ground-codec.ts`), raw-deflated:

| Bytes            | Content                                                             |
| ---------------- | ------------------------------------------------------------------- |
| 0 to 3           | `SFHG`                                                              |
| 4 to 23          | u32 little endian: version (1), `x0`, `y0`, `width`, `height`       |
| `width × height` | the low byte of each sample's value, row by row from the north-west |
| `width × height` | the high byte of each                                               |

`x0`, `y0` is the north-west sample's pixel in the zoom 15 world of 2^23 pixels; a sample is its pixel's centre. A value is the zigzag of the sample less its prediction (west + north - north-west), modulo 2^16.

```ts
const grid = decodeGround(await inflateRawBody(body)); // src/lib/data/column-file.ts
groundAt(grid, lng, lat); // metres, bilinear
groundUnder(grid, rings); // { medianM, minM } of the samples in a footprint
```

**`terrain.pmtiles`** is the same heights as Terrarium tiles in lossless WebP, zoom 8 to 15, 474 tiles (`pipeline/lib/ground/terrain.ts`). Zoom 15 is the grid exactly; each zoom out is a mean of 2 by 2, with the far grid past the edge. Its bounds are the city's grid, so MapLibre asks for no tile that is all outside. MapLibre draws a terrain tile from the level below its zoom, and one of zoom 7 or less at sea level.

Both are optional manifest entries, `terrain` and `ground`, present when the lock has the artifact.

**Buildings.** Features of `buildings.pmtiles` carry `groundM` and `groundMinM` from zoom 14 only. With them at 12 and 13 too, the larger features (27% at zoom 12) made tippecanoe drop more small buildings in nearly every tile, small tiles included: 19.0% of the parcels at zoom 12 and 22.3% at 13. The mesh worker reads `groundUnder` the footprint there.

## The command

`npm run pipeline -- ground [--force] [--jobs <n>] [--fixture]`. It needs uv, the three sources and the bridge decks locked and in the raw cache (without the decks, or with decks of another roads file or basemap, it says to run `decks`), and the network for points not yet in `ept/`. `--jobs` is the number of processes, up to 12 unless given (fewer under a smaller chreode core allowance); the bytes do not depend on it. `--fixture` locks the mini fixture's ground from `pipeline/test/fixtures/mini/ground.bin` and runs no Python.

**The artifact** is the lock entry `ground-surface`: `ground.bin`, `far.bin` (the same codec, in `GROUND.far`'s pixels), `refills.json` and `inputs.json`. Its `upstreamVersion` (`ground/1 code=<12> config=<12> protomaps-basemap=<12> usgs-3dep-13=<12> bridge-decks=<12> usgs-lidar-sf=<12>`) has a hash prefix of each input, the decks' of `decks.json` alone. `code` covers `GROUND_CODE_PATHS` (`pipeline/lib/version.ts`), uncommitted changes included, so commit a change to those files before the run. The terrain tiles and the probes are outside it.

**The gate.** `build` stops when the basemap, the USGS file or the decks' lines in the lock are not those recorded. After `decks` has moved a line, run `ground`, then `solids` (no `fronts`: `build` refuses a live lock that has `building-fronts`). Another LiDAR lock, code or config only warns, on live builds. Each names `ground`. A `far.bin` whose bounds are not `GROUND.far`'s stops the build too. An artifact without one builds, with the edge held; it has another code and config, so `build` warns and `ground` runs again, never reused.

**Reuse.** An earlier run with the same code, config and inputs is restored from `ground-index/<key>.json` in the shared cache (`ground: reused <key>`). `--force` runs in full.

**Time and size** (M5 Pro, 12 processes, points cached): 214 to 262 s, beside other work on the machine; 157 s and 6.0 GB at the peak over all processes on a quiet one, before it read the deck lines and the 37 tiles that only they cross. `ground.bin` is 4,216,171 B, `far.bin` 667,395 B (4 s of the run) and `terrain.pmtiles` 8,345,410 B. 80.4% of the land samples are covered by the survey; heights run from -6.2 to 399.2 m.

## V44

`checkV44` (`pipeline/steps/check.ts`) holds:

- the lowest ground to -15 m or more and the highest to 420 m or less;
- every zoom 15 sample of `terrain.pmtiles`, read back, to `ground.bin`'s;
- the median difference from the buildings' stored ground to 0.1 m;
- on a live build: 474 terrain tiles, the corners of `BBOX` on the grid, some buildings compared, and no probe off.

The probes are in `pipeline/ground-probes.ts`; a warning names each that is off.

| Probe                               | Live grid        | Held to              |
| ----------------------------------- | ---------------- | -------------------- |
| Ocean, bay                          | 1.00             | 1, exactly           |
| Lake Merced                         | 5.70             | 5.7 ± 0.5            |
| Twin Peaks                          | 280.48           | 281 ± 2              |
| Mount Davidson                      | 284.09           | 283 ± 2              |
| Pier 30-32                          | 3.80             | 3.8 ± 0.5            |
| Geary under Fillmore, off its grade | 0.20, 0.22, 0.21 | 0.5 on each of three |
| Blanken Avenue under 101, the same  | 0.04             | 0.5                  |

**The building comparison** is each building's stored ground less the grid's median under its footprint: 162,732 buildings, median 0.05 m by size, 90% within 0.26, 99% within 0.79, the largest 3.66. V44 quotes how many are over 1 m, 794, and does not judge it. 783 of them are over 1 m off the LiDAR tiles' own ground too, so the surface's rules did not cause them. The LiDAR shift explains most: they stand on slopes, and their stored ground was read at the footprint moved by that shift (1.4 m, median). Read there, 759 of the first run's 795 agree within 0.25 m. The other 11 are on or beside piers, where the pier's level or the flat sea applies.

About 20 houseboats on Mission Creek stand at 1.0, the water's level, where about 0 is stored.

## After a change

- A LiDAR, basemap or USGS change: run `decks`, `ground`, then `solids`, commit the lock, then `build`; for a new LiDAR lock `boxes`, `roofs` and `scripts/assay score --stale` come first ([pipeline.md](pipeline.md), "Finishing a branch that changes the dataset"). New bridge decks, or a change to `GROUND` or `GROUND_CODE_PATHS`: the same from `ground`. `build` stops until `solids` has followed a new ground. It refuses a live lock that has `building-fronts`, so `fronts` is not run; in a lock with fronts, which read their pavements from the ground, `fronts` comes before `solids` ([house-fronts.md](house-fronts.md)). For code or `GROUND`, also `ground --fixture`, `fronts --fixture`, `solids --fixture` and `fixture --update-golden` ([pipeline.md](pipeline.md), Fixture).
- Compare the new grid with the old one. List each connected place that changed, and look at the large ones on an aerial photo: the basemap and the LiDAR tiles are both wrong in places along the shore.
- `npx tsx scripts/scenario-diff.ts <datasetDir> --against <version>` shows that the simulation's files did not move.
- `npx tsx scripts/low-zoom-gate.ts --before <pmtiles> --after <pmtiles>` shows that zooms 12 and 13 lost no buildings.
