# Bridge decks

Every bridge of the map area is drawn as a slab at its own height, with its road, path or rails painted on it, over the ground of [ground.md](ground.md). `npm run pipeline -- decks` finds the bridges and reads their heights and widths from the LiDAR, and locks them as the `bridge-decks` artifact. `build` lands their ends on the ground and writes `decks.bin`. The map takes the bridges off the ground and draws the decks (`src/lib/map/decks/`).

One rule makes them all; no deck is drawn by hand. A great bridge with two roads takes their place from [a row typed by hand](#structures). A hand-made model may join a bridge's decks or stand in for them ([Made models](#made-models)). The counts here are of the live build `2026-12-31-7af643d4`.

## Which bridges

`pipeline/lib/decks/`. The bridges come from Overture's roads (`overture-roads`: OpenStreetMap and TomTom), and from the basemap's own bridges where Overture has none within `matchM`: it has no busways. Pieces are chained into runs, one road going straight on. `level` never splits a run: it only orders the decks that lie over each other. Bridges under construction are left out. Each run gets its road past both ends (`approachM`), which may come down to the ground later than the mapped bridge does.

A stretch with no bridge flag between two bridges of a line (a **gap**) is offered up to `gapM`, or at any length where `joinedGaps` lists it. It is joined where the list has it, or where both ends stand over 3 m up and the cloud has bridge points on over half of it. 52 were offered and 9 joined.

### Structures

`STRUCTURES` (`pipeline/structures.ts`) names the decks of a great bridge by place, not by id: `golden-gate-bridge` and `bay-bridge-west`. A run is cut where it enters or leaves one: a stretch of 100 m or more within `withinM` of its line `along`.

`twoRoads` marks a structure with two roads, one over the other, whose place is measured; only `bay-bridge-west` has it. `along` is then the axis. Each road's sides lie `upperSideM` (11.1) or `lowerSideM` (9.3) from it, and the lower road lies `lowerDownM` (8.05) under the upper one. The request to Python carries this as `placed` (`runs.ts`):

- The road of the lower level is the lower one. A gap that runs on from it is part of it up to the structure's edge, however short.
- An end of the lower road that is no cut at that edge, and that no other part of it goes on from, is inside an anchorage: closed, with no road past it.
- The lower road's height is the upper one's less `downM`, whatever the cloud shows there (that is the truss). The sides of both are as given, not measured.

Where a structure's bridge roads are not of exactly two levels, `decks` prints a line, exits 1 before any Python and locks nothing. No road there at all is no fault.

### Which ends are met

An end that another deck goes on from is met: it is cut off square. Any other end may follow its road down to the ground. `ends.ts` works this out, and the request carries it as `closedBy`: for each end the sets of runs that close it, each set while all its runs are bridges (a gap may turn out not to be one).

- A path's end is met by any other run there; a rail's by any road or rail.
- A road's end is met by a road that passes through the point, or that it goes on into (a turn of 60° or less).
- Of road ends that do neither, one keeps its way down and meets the others: the one that turns least into the road beyond it (then the lower id). An end with no road beyond is met by every road.
- Two roads that would not meet it alone, and go on into each other, meet it together.

## Heights

`pipeline/lidar-raster/sfh_decks/`. A station every `stationM` along each run and its approaches reads the point cloud across the line. The cheapest path along the whole run picks one surface a station; the ground is the dearest:

| Reading   | What it is                                                                                                                                              |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| measured  | the bridge class of the survey (class 17)                                                                                                               |
| recovered | an unclassified surface that is flat, dense and continuous (`strip`); trees and roofs fail it                                                           |
| lower     | the deck under another that shares its line (`lower`): as far down as its structure gives, else the layer seen at its shoulder, else `elseM` down       |
| ground    | the ground class. Never within 10 m of a road or rail that the bridge crosses                                                                           |
| none      | worked out: from the readings on both sides (up to `fillM`), its ends, what it crosses (`clearM`) and, last, the USGS elevation where there is no point |

All runs are then solved together: bends cost (`smoothing`), readings count by how sure they are, and decks that meet share a height. A path or rails on a road's deck are **carried**: they take its height and have paint and no slab. A run never over `onGroundM` above the ground has no slab either.

A line's `rule` is the one most of its stations follow:

| Rule         | Decks | Metres |
| ------------ | ----- | ------ |
| `measured`   | 398   | 73,327 |
| `recovered`  | 89    | 4,615  |
| `lower`      | 4     | 4,365  |
| `worked-out` | 67    | 6,387  |
| `carried`    | 93    | 12,434 |

`measured` takes in the ground reading too: 127 of its decks (2,064 m) stay within 1 m of the ground and have no slab.

So of 651 decks and 101,128 m, 6% of the length is in decks whose height is mostly worked out. `DECK_RULES` and `DECK_PAINTS` are in `src/lib/data/decks-codec.ts`.

## `DECKS` (`pipeline/decks-config.ts`)

The numbers are hashed into the artifact: a change needs a `decks` run.

| Name         | Value                                              | From                                                                                                            |
| ------------ | -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `landedM`    | 0.3                                                | An end this near the ground has landed                                                                          |
| `stationM`   | 2                                                  |                                                                                                                 |
| `approachM`  | 100                                                | Four ends come down only after 74, 86, 88 and 96 m                                                              |
| `matchM`     | 5                                                  | A basemap bridge this near one of Overture's is the same                                                        |
| `gapM`       | 150                                                | The gaps of the Golden Gate are 108 m on four lines, of the Bay Bridge's lower deck 120 to 132 m                |
| `joinedGaps` | Sterling Street's ramp (-122.39127, 37.78564)      | Looked at one by one. The 218 m of the Transbay bus ramp at (-122.394, 37.785) lie on the ground: not listed    |
| `fillM`      | 150                                                | Holes cut in measured decks and filled again: the 90th percentile of the error is 0.03 m at 40 m, 0.19 m at 150 |
| `freeGrade`  | 0.1                                                | 13 places run at 10 to 15%                                                                                      |
| `smoothing`  | 60                                                 | The second difference over 4 m, beside a reading                                                                |
| `simplifyM`  | 0.1                                                |                                                                                                                 |
| `onGroundM`  | 1                                                  |                                                                                                                 |
| `strip`      | 2 to 20 m up, 8 points within 0.25 m, 60% of all   | A plainer test took trees and roofs                                                                             |
| `lower`      | 5.5 to 10.5 m down, 8 m where nothing shows        | The lower decks that were read lie 7.0 to 8.6 m down                                                            |
| `clearM`     | road and rail 6.4, path 3.5                        | The lowest tenth of the measured decks; the path's is assumed                                                   |
| `widthM`     | highway 14.8, link 9.3, streets 10.3, rail, path 3 | Medians of the measured widths, for a deck with none                                                            |

## The artifact

The lock entry `bridge-decks`, licensed ODbL as its roads are:

| File            | Holds                                                                                                                                                                                                                                                                                                                                                                    |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `decks.json`    | Schema `decks/2`, a line a deck: `id` (its OpenStreetMap ways), `structure`, `paint`, `slab`, `rule`, `stations` (`[lng, lat, topM, leftM, rightM]`, metres NAVD88 and to each side), and for each end its `approaches`, whether it is `square` (cut off where it stands: [In `build`](#in-build), step 2) and whether its approach stops at the edge (`approachAtEdge`) |
| `measured.json` | The highest class 17 surface along each run. Only V46 reads it                                                                                                                                                                                                                                                                                                           |
| `unseen.json`   | The stations of a slab over 2 m up with no point of the cloud within 1 m of the top, each with why: `under a deck`, `no point` or `not seen`                                                                                                                                                                                                                             |
| `inputs.json`   | The hashes of code, config and inputs                                                                                                                                                                                                                                                                                                                                    |

**The command.** `npm run pipeline -- decks [--force] [--jobs <n>] [--lock <path>] [--fixture]`. It needs uv, the roads, the basemap and the USGS elevation locked and in the raw cache, and the network for points not yet in `ept/`. It never reads the ground surface. `--lock` runs it on a scratch lock, as it does `ground`. A run that fails locks nothing. 136 to 156 s and 6 to 8 GB over 8 processes; `--jobs 5` takes 260 s and 4.7 GB for the same bytes. Without `--jobs` it starts up to 8 (fewer under a smaller chreode core allowance). `--fixture` locks the mini's one overpass from `pipeline/test/fixtures/mini/decks.json`, with no Python.

**The gate.** `build` stops when the roads or the basemap in the lock are not those recorded, and says to run `decks`. Another USGS file, LiDAR lock, code or config only warns, on live builds. The code hash covers `DECKS_CODE_PATHS` (`pipeline/lib/version.ts`) with uncommitted changes, so commit before a run; `land.ts` and `sides.ts`, which only `build` runs, are not in it.

**Reuse.** An earlier run with the same code, config and inputs is restored from `decks-index/<key>.json` in the shared cache (`decks: reused <key>`). `--force` runs in full.

## In `build`

`pipeline/steps/deck-files.ts`, with `landDecks` (`pipeline/lib/decks/land.ts`). It needs the ground surface too; the locked lines do not move when the ground does, only their landings.

1. **Straight sides** (`straightSides`, `sides.ts`). The measured widths jump where the cloud's points run on past the deck: at a crossing, a sign, a neighbour. Each side takes the median over 80 m, loses a flare or a notch shorter than 40 m, and moves by at most 1 m in 5. The taper comes out of the wide part, so a widening of 60 m keeps about half of its width. Decks that touched still touch, unless one would hide a road just under the other: a side stops before that, over the whole stretch between two stations. Footbridges and lines with no slab stay as measured. The numbers are `SIDES`, beside the code and not in `DECKS`: a change there needs a build, never a `decks` run.
2. **Ends.** An end over the ground follows its approach to the first station within `landedM` of it (`landed`). With the approach used up it ends in a solid face (`solid`), or `square` where the map's edge cuts the road. An end that is [met](#which-ends-are-met), lies on another's deck, lies inside an anchorage or closes a loop is `square`, as is a footbridge's that does not land (it leads into a building). Of the ends 745 are landed, 548 square and 9 solid.

`decks.bin` (48,269 B; `src/lib/data/decks-codec.ts`: `SFHD`, a version, a JSON table, then the stations in columns, raw-deflated) is named in the manifest as `decks: { file, bounds }`. The bounds are the ground grid's.

## On the map

`src/lib/map/decks/`. The mesh worker fetches `decks.bin` only for a map with a ground and makes one mesh of it; the mesh layer draws it.

- **Slab.** 1.5 m thick, in the `deck` colour, lit as the buildings are. No zoom fade and no fog. It is drawn at least as wide as its road is painted. Near the ground it is drawn nearer, as whatever lies on the ground is ([mesh-lots.md](mesh-lots.md), "On the ground"), and less so with height.
- **Landings.** From a `landed` end the slab goes from nothing to whole over 30 m (`LANDING_FADE_M`, at most a third of the deck), its sides and end with it: cut off square on the ground it was a line across the land beside the road. It is whole sooner where the middle of the road is 2 m over the ground (`LANDING_HIGH_M`), so that no water or street shows through. Only its look: a press finds the whole slab. The road on it does not fade.
- **Paint.** The road, path or rails, with the casing, as the basemap's own style has them at the zoom (`deckPaint` reads the style's layers and throws on a property it does not know). `DECK_PAINTS` is the order they are drawn in.
- **Off the ground.** `withoutBridges` (`bridges.ts`) takes the bridges inside the bounds out of the basemap's line layers. A basemap line merged with one that reaches past the bounds stays whole on the ground: at zoom 12 to 14 that is 1.8 to 2.6 km, most of it the Bay Bridge's east end.
- **Names stay on the ground**, by ruling: without them the Golden Gate has no name. Beside a high deck in a tilted view the name lies next to the bridge, on the water.
- **Plazas under the water.** `landuse_pedestrian` is painted under `water` on every map (`pedestrianUnderWater`, `src/lib/map/basemap.ts`). Over it, the outlines of the Golden Gate's and the Bay Bridge's walks lay on the bay as pale strips. On land nothing changes.
- **Picking.** A deck is nothing to press, and hides what is under it from a press and from the stop tooltip ([mesh-lots.md](mesh-lots.md), "Picking").
- **When they fail.** The file is asked for again after 1 and 3 s, but not when it is missing (a 404) or does not decode. Then, or when the program does not compile, the map says once `map decks: <reason>; bridge roads are on the ground`, and the basemap's bridges go back. A flat map does the same. A dataset with no `decks` keeps its bridges on the ground.
- `meshStats().decks` counts the decks drawn.

## Made models

`STRUCTURE_MODELS` (`src/lib/map/structures.ts`) is the table of bridges with a hand-made model. How they are drawn and what to mind: [mesh-lots.md](mesh-lots.md), "Made bridge models".

| Structure            | Model, in `src/lib/map/bridges/`                          | Triangles | Decks  |
| -------------------- | --------------------------------------------------------- | --------- | ------ |
| `golden-gate-bridge` | `golden-gate.ts`, sizes in `golden-gate-sizes.ts`         | 38,952    | `keep` |
| `bay-bridge-west`    | `bay-bridge-west.ts`, sizes in `bay-bridge-west-sizes.ts` | 39,852    | `keep` |

**A mapped building that a model stands for** is listed in `BRIDGE_BUILDINGS` (`pipeline/lib/towers/bridges.ts`), and `solids` draws nothing for it: tower W2 of the Bay Bridge (`b7712d6a`, lot 9900024). `solids` stops when the data lacks a listed building or has it on other lots, when a shape file draws or replaces it, or when it has a house front.

**To add one:**

1. `pipeline/structures.ts`: a row in `STRUCTURES`, with `twoRoads` where [it has two](#structures). A new or changed row needs a `decks` run and what follows it ([What to run again](#what-to-run-again)).
2. `src/lib/map/bridges/<name>-sizes.ts`: every size, each with its source (`sized.ts`).
3. `src/lib/map/bridges/<name>.ts`: the builder, with `BridgeBuilder` (`parts.ts`) and `truss.ts`. No measured number goes in it. At most 40,000 triangles, held by a spec of its own. The kinds of part decide what is widened: [mesh-lots.md](mesh-lots.md), "Thin parts".
4. `src/lib/map/structures.ts`: a row in `STRUCTURE_MODELS`, with `load` and `generatedDecks`, `keep` or `replace`. What `at`, `baseM` and `bearingDeg` mean: the comments of `StructureModel` and [mesh-lots.md](mesh-lots.md), "The frame". Add the id to `structures.spec.ts`, which lists them.
5. `scripts/bridge-fit/<name>.ts`: a `FittedBridge` (`bridge.ts` says what each field is), added to `BRIDGES` there under the name the command takes. Its numbers are typed from the measurements, never read from the model or its table.
6. `src/lib/map/bridges/<name>.gpu.svelte.spec.ts`: calls `steadinessTests` (`test/steady.ts`).
7. An entry in `BRIDGES` of `e2e/bench/bridge-models.bench.ts` gives it pictures, build time and speed cases. The check that two bridges are built in tasks of their own looks at the first two only.
8. A mapped building that is part of it: `BRIDGE_BUILDINGS`, then `solids`.

**Left out.** Lamps, railings, hand ropes, signs, vehicles, work platforms, and colour, lights and traffic.

- **Golden Gate:** also scaffolds, safety nets, ledges under 0.5 m and the east walkway beside the arch and viaducts ([golden-gate.md](../superpowers/design/2026-12-29-bridge-models/golden-gate.md), section 6). Seen in the laser scan and not built: the sway bracing between the arch's ribs, and at pylon N2 a slot in its outer faces, a thin walk and a notch in its inner faces.
- **Bay Bridge, western span** ([measurements](../superpowers/design/2026-12-29-bridge-models/bay-bridge-west.md)): also the walks round the legs at the roads and on the towers' tops, the groove under the coping of W4's walls, the walks and bearings at the trusses' ends at W1, and at the San Francisco anchorage the ledge's nosing and the set-back corners of the rear blocks. One bar stands for the four ropes of a group.

### The fit

`npx tsx scripts/bridge-fit/cli.ts <golden-gate|bay-bridge-west> [--dataset <dir>] [--json]` holds a model to the laser scan, both ways: the scan's points to the model, and the model's faces to the points. A check passes when 95% of its 1 m cells (a cable's: 5 m) are within the limit each way, and enough of the model is seen. Exit 1 past a limit, 2 when it cannot run. The first run needs uv and fetches the scan's points (400 to 600 MB) into `scratch/bridge-fit/`, with the request beside them; they are fetched again when the bridge's frame, line or reach asks for others.

With `--dataset` (a folder from `npm run data:local -- <version> --out <dir>`) it also holds the model to the drawn decks: each road's height within 0.2 m, and no truss face nearer than 0.29 m to a slab's edge. For the Bay Bridge also each road's edges from the axis (upper 10.9 to 11.3 m, lower 9.1 to 9.5 m), and the lower road against its points in the scan (`lower-road.csv` beside the measurements' scripts).

**Golden Gate**, 54 checks, all pass. The lowest share of any check in each group:

| Parts             | Checks | Limit, m | Points to model, % | Model to points, % |
| ----------------- | ------ | -------- | ------------------ | ------------------ |
| cables            | 6      | 0.3      | 98.6               | 100.0              |
| tower legs        | 10     | 0.3      | 96.1               | 98.5               |
| tower struts      | 2      | 0.3      | 96.1               | 95.4               |
| tower tops        | 2      | 0.3      | 95.8               | 95.9               |
| ropes             | 2      | 0.5      | 99.9               | 100.0              |
| truss             | 3      | 0.5      | 96.0               | 96.2               |
| arch              | 3      | 0.5      | 95.8               | 95.7               |
| viaducts          | 15     | 0.5      | 95.7               | 95.3               |
| piers and fender  | 3      | 0.3      | 95.6               | 97.5               |
| pylons            | 4      | 0.3      | 96.4               | 96.2               |
| housings, N walls | 4      | 0.3      | 97.6               | 95.1               |

Every check, the masks and the sizes are in [golden-gate.md](../superpowers/design/2026-12-29-bridge-models/golden-gate.md), section 7.

**Bay Bridge, western span**, 58 checks, all pass (on `2026-12-31-7af643d4`):

| Parts                      | Checks | Limit, m | Points to model, % | Model to points, % |
| -------------------------- | ------ | -------- | ------------------ | ------------------ |
| cables                     | 14     | 0.3      | 96.7               | 100.0              |
| tower legs                 | 8      | 0.3      | 96.0               | 95.3               |
| tower tops                 | 4      | 0.3      | 95.5               | 97.4               |
| tower bracing              | 7      | 0.3      | 96.3               | 97.9               |
| tower piers                | 4      | 0.3      | 96.3               | 96.2               |
| central anchorage (W4)     | 3      | 0.3      | 95.8               | 97.3               |
| pier W1                    | 1      | 0.3      | 95.7               | 98.4               |
| ropes                      | 2      | 0.5      | 100.0              | 98.9               |
| truss                      | 6      | 0.5      | 96.7               | 95.4               |
| land truss and steel tower | 3      | 0.5      | 97.3               | 96.7               |
| end anchorages             | 6      | 0.3      | 97.0               | 96.8               |

The drawn upper road is at most 0.12 m off the model's height and the lower 0.10 m. Their edges lie 10.91 to 11.29 m and 9.11 to 9.49 m from the axis. The nearest truss face is 0.44 m from a slab's edge. The command prints every check and every mask.

The scan has four ropes in each group, so the model's bar is held to the points at four places round it (`standsFor`). A box of a rope check with nothing of the model in it is told, so a group left out is found. A cable's place across is held span by span.

**The least "seen".** Each check has its own figure for the share of the model's cells that the scan sees, in `SEEN` (in the bridge's file), and passes down to 1 point under it (`SEEN_LESS`, `boxes.ts`). A part built where nothing is lowers the share. A right change to a shape can too: then type into `SEEN` the figure the run now prints under `seen`, with nothing taken off.

**Not checked,** on either: sizes that are guesses, where the model is built off the scan on purpose (`BUILT_OFF`), and the places in `UNLOOKED` (under water, in the ground, under the road, or too thin to judge). The command prints all three.

- **Golden Gate:** both towers' bracing, the third south leg and the arch's struts. The arch's inner ribs over z 47, and the ropes within 152 m of the middle. The south viaduct's east truss, top chords, posts and bars, and the north viaduct's middle and east trusses. The guesses: `strutEnds`, `haunchPairing`, `bracingStrutEnds`, `bracingMembers`, `cableHousingEnds`, `cableStations`, `ropeFoot`, `trussEnds`, `trussWeb`, `trussWestOut`, `archMembers`, `archTrussChord`, `archStruts`, `archFeetUnseen`, `pylonSouthMiddle`, `pylonN1Middle`, `northWallsUnseen`, `southTrussAtA`, `southTrussTopFoot`, `southWeb`, `southTrussBars`, `southBracingUnseen`, `northThirdWestLegs`, `northLegMembers`, `northTrussBars`.
- **Bay Bridge** (X is metres along its axis from the middle of W4, positive to Yerba Buena): how many ropes a group has and how thick; the ropes under about 7 m near the low points; the truss's top chord; the crossings under the lower road; the legs' inner faces under the road; W6's bracing under the roads; the land cables from X -1561 to -1451; W1's cable bent, wall and beam (from the drawings); W4's inner sides between the roads; a few points under the lowest X of every tower, not identified. The guesses: `legDepthAtBend`, `bracingUnseen`, `lowerRoadStrutHalf`, `cableCoverFoot`, `w4EndsUnseen`, `trussTop`, `w1Strut`, `steelTowerStruts`, `steelTowerUnseen`, `sfHall`, `sfCoverFoot`, `ybHall`.

**What the check cannot see:**

- A small piece of a large part, under the 5% that a check may miss. On the Bay Bridge a rope group under 2 m long may be moved, and one under about 7 m left out.
- Golden Gate: a tower's struts with their bottoms 1 m too low (faces that look down are left out), the middle step of a tower's legs 0.6 m too wide under z 122, and an invented part so small that it costs its check under 1 point of "seen".
- Anything inside the places in `UNLOOKED`.

## V46

`checkV46` (`pipeline/steps/check.ts`; the measuring is in `pipeline/steps/deck-checks.ts`) holds `decks.bin` to the basemap and to the cloud:

- **Every bridge has a deck.** Each bridge the basemap draws at zoom 15 on the ground grid, read every 5 m, has a deck of its group (road, path, rail) within 2 m. At 5 m the Bay Bridge's lower deck could be lost and its neighbour be taken for it. `EXCUSED_BRIDGES` lists the stretches with none, by ruling, both of the Transbay busway: 113 m under the freeway at (-122.39445, 37.78392), which the LiDAR does not see, and 47 m at (-122.39296, 37.78512), where the ramp's deck stands for both. An entry that is not needed fails, and a new one needs a ruling.
- **They are at the measured height.** In each group at most 5% of the length in `measured.json` is over 0.5 m off, 0.75 m for paths.
- **No single deck is off.** One off by more than that on over half of its own measured places is named and fails. It needs 5 places.

On this build 95,323 m of bridges are looked at; 12 of 58,334 m of road, 10 of 14,164 m of path and no rail are off. **320 decks (18,323 m) are not judged one by one**: they have under 5 measured places of their own, being lower decks, slabs the LiDAR does not mark, or short. 26 decks (408 m) could be missing with no fault raised, since another stands within 2 m; none is a bridge anyone would look for.

The report lists what no check can judge (`report.json`, `decks`), to look at by hand:

| List               | Holds                                                                                                                                                                                                   |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `workedOutLongest` | The ten longest decks whose height is mostly worked out (rule `worked-out`). First three tracks at Daly City BART (886, 872 and 853 m), then a street south of the city (286 m at -122.39919, 37.68767) |
| `notSeen`          | 43 stretches of slab over 2 m up where the cloud shows nothing, 216 m in all. Another 4,634 m lie under a deck and 3,314 m where there is no point                                                      |
| `lowCrossings`     | Bridges under 2 m over a road they cross. Two: 18th Street at (-122.39299, 37.76279), 0.07 m over, and the path beside it, 0.64 m                                                                       |

## What to run again

| Changed                                                    | Run                                                                                                                                    |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| The roads (`fetch --only overture-roads --release <ov>`)   | `decks`, `ground`, `solids`, commit the lock, `build`; `scripts/decks-diff.ts` shows a fork whose ends changed                         |
| The basemap or the USGS elevation                          | the same; `scripts/decks-diff.ts` shows a fork whose ends changed                                                                      |
| The LiDAR lock                                             | `boxes`, `roofs`, `scripts/assay score --stale`, then the same                                                                         |
| `DECKS`, `GROUND.grid`, or code in `DECKS_CODE_PATHS`      | the same, and for the fixture `decks --fixture`, `ground --fixture`, `fronts --fixture`, `solids --fixture`, `fixture --update-golden` |
| `sides.ts`, `land.ts`, `deck-files.ts` or `deck-checks.ts` | `build`, and `fixture --update-golden`                                                                                                 |
| `src/lib/map/decks/`                                       | nothing in the pipeline: `decks-check.bench` ([map-perf.md](map-perf.md), "Bridge checks") for pictures                                |
| `decks` gave new heights or edges                          | `bridge-fit` for both bridges, with `--dataset <dir>`; the road line and the west chord in `golden-gate-sizes.ts` follow the decks     |
| `src/lib/map/bridges/`                                     | `bridge-fit` for that bridge, and the pictures of `bridge-models.bench` ([map-perf.md](map-perf.md), "Bridge models")                  |
| `BRIDGE_BUILDINGS` (`pipeline/lib/towers/bridges.ts`)      | `solids`, commit the lock, `build`, and `solids --fixture`, `fixture --update-golden`                                                  |

`ground` is needed only when `decks.json` moved; it is reused when not. `solids` follows a new ground; `build` names it when it is due. `build` refuses a live lock that has `building-fronts`, so `fronts` is not run there; in the fixture it reads its pavements from the ground and comes before `solids` ([house-fronts.md](house-fronts.md)). After a `decks` run compare the ground grids: 1.6% of the length that goes into the ground's fill is a guess inside a measured line, and one that moves can move the ground (at (-122.42595, 37.78413), 1 m of deck moved it by 3 m).

## Comparing two datasets

`npx tsx scripts/decks-diff.ts <before> <after> [--json]` says what differs between the decks and the ground of two datasets, each a folder with `decks.bin` and `ground.bin` (`pipeline/out/<v>`, or one that `data:local --out` wrote):

- ends that differ, with their sort before and after and how far they moved;
- stretches whose top moved over 0.05 m or a side over 0.3 m, and metres of deck gone and added;
- ground samples that differ by over 0.1 m, in groups of 4 or more.

Decks are matched by place. They are compared once a metre, so a shorter change may be missed; names, structures, slabs and rules are not compared; and a deck over 2 m to the side of where it was is gone and added. A report, never a gate: exit 0, or 2 when it cannot run.

## Known limits

**Heights and places**

- The three Daly City BART tracks are guesses at 86.5, 89.8 and 91 m in one station, with no platform between them.
- The cloud has no point south of 37.7028 (37.7039 at the BART tracks), nor on three footbridges in Marin, at (-122.4745, 37.8339) and (-122.5291, 37.8159): 3,314 m of slab, whose heights rest on the USGS elevation. It does cover the Golden Gate to its north end, and Yerba Buena.
- One height a station: no cross slope, and stairs come out as ramps.
- A data refresh that gives a `twoRoads` structure other than exactly two levels stops `decks` until someone looks. The Bay Bridge's road edges have 7 mm of room in the fit's ranges, so a refresh may make the fit exit 1.
- Footbridges whose end is wrong: Alcatraz (-122.42197, 37.82709) ends 13.4 m up, `w941869561` 7.5 m up. Piers at (-122.39700, 37.80245), (-122.39739, 37.80064), (-122.41499, 37.80933) and Treasure Island's jetties are drawn as bridges.
- Two Embarcadero Center footbridges are off: `w944870404` follows a canopy, 3 m high, and `w775423368` slopes where it is level.

**Edges**

- Gaps of 0.5 to 2.6 m between slabs that touched, about 150 m of seam in all. Most lie where a ramp leaves a road that is a little lower and has no station for 20 to 80 m: a side can only be narrowed at a station, so it is narrow all the way. The widest are beside the ramp on Yerba Buena (-122.36172, 37.81364), over 7th Street on 80 (-122.40616, 37.77538) and by the Presidio (-122.46930, 37.80126). A station where the limit lies would close them.
- A deck still hides a road just under it at 4 places, 17 m read every metre (158 m with the measured widths), and no rail: 10 m of a ramp at (-122.40527, 37.74936) and 7 m of the cross street at John Daly Boulevard (-122.47098, 37.70507). They lie on approaches, which are added after the sides are straightened. None was clear with the measured widths.
- At the Golden Gate's ends the slabs' edges have steps, and thin dark lines show between the slabs of both viaducts. Both are the decks': they are there with the bridge's model off.
- Two decks are drawn narrower than they are: 280 at (-122.39534, 37.74495), its corner cut by up to 5 m, and the road on Yerba Buena at (-122.36449, 37.81051), by up to about 8 m on its south-east side.
- Both drawn roads of the Bay Bridge lie up to 0.19 m south-east of its axis at mid-bridge, 0 at the ends. Python lays a run's stations on a line straight in metres, and `pointAt` (`pipeline/lib/decks/polyline.ts`, as `lines.ts` uses it) puts them back on one straight in degrees. Any long straight road segment has it.
- The Bay Bridge's land cables are drawn through the upper slab near X -1452 (X as in [The fit](#the-fit)). Over land the drawn roads keep 11.1 and 9.3 m to each side. The real upper road is 10.5 there, and 8.7 from X -1463 to W1 where it makes room for the cables; the real lower road is 10.4.
- The decks stop at the edge of the ground grid, a step in the Bay Bridge at zoom 14 to 17; the basemap's road goes on at the level of the water.

**Looks**

- Names of streets under a deck print over it, as they do over buildings.
- The canopies in the Geary underpass are solid blocks: they are buildings, drawn as everywhere.
- The Bay Bridge's first tower (W2) is drawn by its model alone: without the model (a flat map, a load that fails) it is missing.
- Below about zoom 14.2 roads are painted wider than they are, so the Bay Bridge's road is drawn over its central anchorage (W4), and at zoom 13 over W1 and the end anchorages too.
- A light line one pixel high crosses W4's wall at road height, read as a ledge. Likely the slab shader's `gl_FragDepth`; not proved.
- At both anchorages of the Bay Bridge one-pixel dashes show where two deck pieces meet, at zooms 17 and 18.
- In the dark theme the decks are lighter patches when far away, and the Bay Bridge's approach has a broken dark line at zoom 17.
- Ramps have no road width under zoom 13: they are thin, broken slabs.
- With height limits on, a press on a deck on the simulation opens the zoning area under it: the area is found by place, not by the pick.
