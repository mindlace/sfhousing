# Hand-made towers

The LiDAR boxes draw a tall building as a stack of flat slabs. They lose its tapers, crown, open floors and ribs. A hand-made tower is a shape file that says what was built, read from the LiDAR and photos and drawn in place of the slabs. Each file holds one shape, and the map draws that one at every zoom.

- **The files** are `pipeline/towers/<first lot>_<building id>.json`, one a building. The mini fixture has its own in `pipeline/test/fixtures/mini/towers/`.
- **The format**, the style, the work order for one tower and how to read a score are in [pipeline/towers/README.md](../../pipeline/towers/README.md). This page does not repeat them.
- **The code** is `pipeline/lib/towers/` (files, solids, join, scores, cut). The tools that read the points, measure and draw are the assayer, `rust/` and `pipeline/assayer/` ([assayer.md](assayer.md)). The limits are `TOWERS` in `pipeline/solids-config.ts`.
- **The artifact and the tiles** are in [lot-solids.md](lot-solids.md) ("Hand-made towers", "Mesh tiles"), and how the page draws them in [mesh-lots.md](mesh-lots.md) ("Mesh tiles", "Stored normals", "Landmarks").
- **Not only towers**: the files also hold the larger buildings that are not houses (museums, schools, piers, halls, warehouses), at less detail: the README, "Buildings that are not towers", and `docs/superpowers/specs/2026-12-24-other-buildings-design.html`.
- **The design** is the addendum "Hand-made towers" of `docs/superpowers/specs/2026-12-19-realistic-lot-meshes-design.html`.

## The tools

| command                                                                                    | use                                                                                                                                                                                                 |
| ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scripts/assay <command>`                                                                  | Model and score a tower: `try`, `look`, `ask`, `profile`, `walls`, `photo`, `new`, `fold`, `list`, `score` ([assayer.md](assayer.md)). Needs the raw files (`npm run pipeline -- fetch --restore`). |
| `npx tsx scripts/tower-report.ts <lockPath> [--json]`                                      | What the locked solids did with each file: errors, triangles, what is drawn and why, metres past the footprint, neighbours it stands in. Exit 2 when it cannot run.                                 |
| `npx tsx scripts/tower-views.ts <version> --out <dir> [--only <lot,…>] [--zooms <zoom,…>]` | Pictures of the towers on the map, from above and tilted, light and dark, with an `index.html`. Builds the app; the dataset must be in local R2 and port 4174 free.                                 |

`tower-report` reads the artifact, not the files alone: when the artifact is older than the tree it says so on stderr, and a file added since reads `the solids were made without this file`.

## How a file is read

A file is `sfh-shape/2`, a flat list of solids, or `sfh-shape/3`, a list of items: solids and groups that may be cut, stood on a wall, moved, mirrored and repeated, with floors and sums. Both are read, and what is in a version 2 shape means the same in version 3. `new` writes version 3.

**Items are written out when the file is parsed** (`writeOut`, `pipeline/lib/towers/items/write-out.ts`). `parseShapeFile` works out every sum, makes every copy, and gives a flat list of solids in `shape.solids`, with what is cut away in `shape.cuts`. So the meshes, the checks, the scores and the cut by lot read one form, whatever the version. All of it is done on the numbers, before any mesh is made. The items as the file has them are kept in `described`, which is no key of the file: `formatShapeFile` writes a version 3 file from it, never from the solids. A solid that comes from an item knows the names of the items it is in, its own label, and its `basis` or that of the nearest item about it. The label of a group is on none of its solids: read labels from `described`, where each thing is there once. Nothing drawn goes by either. The folder `items/` imports nothing of Node.

**The file's hash** (`shapeHash`) is taken without `scores` and `outside`. For version 2 it covers the rest of the file as written: names of solids and their order too. For version 3 it takes the solids written out in place of the items, with what is cut from them, rounded to a millionth of a metre, sorted, and without names, labels and `basis`. So those can be changed, and the same solids described in another way, and the scores stay in date. The other keys of the file, such as `guesses`, count in both.

**`scripts/assay fold <id>`** writes a version 2 file again as version 3 with its copies as repeats (`pipeline/assayer/fold-file.ts`, `items/fold.ts`). It finds three or more solids of one form and of one name but for the numbers in it, and gives no labels. It writes only when the new file comes to the same solids, number for number, has no fault, and its surface is within 5 mm of the old one's. Scores that were in date stay so. 279 files have over 50 solids, and they hold 74% of all. They are folded once the shapes have moved to the new footprints, since that move writes every shape file too.

## Which shape is drawn

`scripts/assay score` measures today's shape (the boxes or the roof fit, never a model) and the file's on the same LiDAR points. It writes the wall and the roof error of each into the file.

The model is drawn when it is closer than today's shape on the walls and on the roofs; a tie is not closer (`drawnVersions`, `pipeline/lib/towers/scores.ts`). It also has to pass every other check of `modelBuilding` (`pipeline/lib/towers/pieces.ts`): the limits below, points standing by its walls past the footprint (`support`), a closed mesh, and pieces that add up to the whole. When one fails, today's shape stays on every lot of the building, and so do the buildings the file would replace. The reason is `model_reason` in the artifact.

**A tower never drops out unseen.** The points may decide against a file: `score` or `support` leaves today's shape, and the build only counts it. Any other reason is a fault in the file or the code. V43 then fails the build and names each such file with its reason (`solids.modelled.not_drawn.<reason>.<file>` in the counts). A file that throws while it is modelled does not stop `solids`: its reason is `failed: <the message>`, the others are drawn, and V43 fails on it. A cancelled run and one out of memory still stop, and name the file that was being modelled.

**The boundary** (`pipeline/lib/towers/boundary.ts`). A building stands in its own space: its lots and its mapped footprint as one region (`spaceOf`). The footprint's own courts are filled. A hole in the lots is not: a common lot can run round a row of houses, and their lots are not this building's. A part, which is every solid of one name, may pass it by 2 m, for bays, cornices and overhangs. One that has to stand further out, mostly because the map is wrong, is named in the file's `outside` with why, and may go up to 8 m. An entry may name any item, by its name or by its path without the copies' numbers (`balcony / rail`), and covers all that is in it, copies too. The 2 m are measured on the solid before its cuts. `try`, `score` and the build measure the 8 m alike, along edges too, and all allow 0.12 m over, since the build measures the shape rounded to the map's grid (`pastFallback`). `try` faults any other, by its name, and prints a note for each named one. `outside` is not in the file's hash, so adding an entry leaves the scores in date. The parts that already stood outside when the boundary came in (2026-12-25) were named by a script, and nobody has looked at them since.

**Past the footprint** is measured too, from the footprint with its enclosed courts filled (`pastFootprint` and `filled`, `check.ts`), but limits nothing: `try` prints it as a note, and the file keeps it as `pastFootprintM`. A roof over a light court is inside the building, although the mapped outline leaves the court out. So is a court ringed by parts of the footprint that only touch. A yard that is open on one side is not filled. `support` is stricter: it still asks for points by a wall that stands in a court.

**Nothing refuses a roof over a court that is open to the sky.** The boundary does not see it, the errors leave out points under 4 m, and `support` looks only at walls. `try` prints a note for each court that the shape covers further than 0.5 m from its walls: the area, the furthest reach and where. Look at the points there (`look <id> roof`) and draw the roof only when they show one.

**`accepted`** says who accepted a landmark and when. It is the owner's to give. Such a file skips the contest and the `support` check, and nothing else: it still needs scores in date and has to be within every limit. The key is part of the file's hash, so score again after adding it.

## The scores

`score` keeps in the file, all measured on the same points:

- `today`, `model`: the wall and the roof error in metres, and the triangles. `points` is how many points there were.
- `pastFootprintM`: the furthest the shape passes the mapped footprint, at a corner or anywhere along an edge (to 1 cm); a court the footprint encloses counts as inside it. Also written to the file's own key. When the shape passes its lots and footprint together by over 8 m, nothing is written.
- `pastSupportM`: whether points stand by the walls that are over 1 m past the footprint and over 4 m up. Each metre of such a wall is taken at the 10 m of height where the points are nearest, or at its top edge when points draw an edge within 1 m of it, as on glass. The mean distance to a point is averaged over the walls, and an invented one near the tower's own height mostly reads over 1. Here every point counts, unlike in the errors: those on a neighbour's ground, and those the survey calls noise. But a point has to stand by a step in the heights, so a neighbour's flat roof bears out no wall drawn through its block. A blind wall against a taller neighbour has no such step. It is taken at its top edge when the neighbour's wall goes on up from there for 10 m, and points of a roof at the edge's height run from the footprint out to it without a gap over 0.35 m, over no more than 1.5 m, whoever that ground is mapped to: further out the roof may be a neighbour's. An invented wall beside real edges can still pass, and a low one, no higher than what stands there, often does: look at the pictures. Null when no wall stands so far out.
- `pastSilentShare`: the share of those walls, 0 to 1, with no point within 1 m. It decides nothing. High with a low `pastSupportM`, the walls are right where they were seen, mostly near the top, and the LiDAR says nothing of the rest: look at the photos.
- `hashes`: of the shape file, of today's meshes and of what decides the points (the survey, the building's ground and shift, the footprint, the neighbours and `SCORE_RULES`). When one no longer matches, the scores are old and `solids` stops, naming the file: `scripts/assay score --stale` finds and scores those files. The hashes do not see the code, so raise `SCORE_RULES` in `pipeline/lib/towers/scores.ts` when a change to it can change a score: the mesh a file makes (`solids.ts`, `join.ts`), the point set or a measure (`rust/measure`, `pastFootprint` in `check.ts`). `towers-scores.test.ts` and `rust/measure/tests/measures.rs` hold both on made shapes, and fail when it was forgotten.

A building with eaves under 4 m has no wall error, since lower points are not counted: `wallM` is null for both shapes, and the roofs alone decide. A roof error that no point measures is not written, and neither are the scores of a file that changed while it was measured. Of several towers, each that fails is named, the rest go on, and the command exits 1.

The filter that drops stray points also drops real points on a wall in a narrow court, where few beams reach. It drops them for every shape alike, so the contest is fair, but such a wall can be right and read as silent.

**What the text of `score` says besides.** The errors are the mean distance in metres from the points to the shape, each point's capped at 5 m. `no points` means that nothing measured it: it is not a good score. `surface >1.5 m from points`, when it is high for a model, is a wall or roof made up, or a blind wall against a neighbour. `area err` is the cells where the LiDAR's plan and the shape's disagree, averaged over height. It never reaches zero, since the LiDAR's plan holds the points' scatter and the street's clutter, and it marks down a shape that shows open floors. It decides nothing: do not swell the walls to chase it. `outside` is the shape's mean plan area on a neighbour's ground, where points do not count.

## What a check covers

`scripts/assay try` checks the shape before it measures anything. It exits 1 on a `FAULT` and names the place in the file's frame and the solids there. It asks what the tests ask of a committed file, by the same code (`solidFaults` in `pipeline/lib/towers/check.ts`, `cleaningFaults` and `pieceFaults` in `faults.ts`), so a new limit goes there and not into a test.

- **Each solid**: closed, outlines that do not cross themselves, no twisted slope, and over 0.01 m³. A smaller one is a sliver: make it part of the solid beside it. Until every solid passes, nothing is joined and the checks below do not run.
- **Each cut**: it takes away 0.01 m³ or more, counted after the cuts before it, and leaves as much. `try` tells every bad cut at once, each with the others left out; the pipeline refuses the shape at any (`BadCuts`, `join.ts`). What is cut away is checked as a solid too. `try` notes a solid of a cutter whose bounds touch nothing that it cuts.
- **The clean-up**: it may not move the surface, move a corner off it, turn a face or lay one face over another (`cleaning adds 2.17 m2 to the face at …`). This happens where two solids nearly meet, a millimetre apart or at a slight angle. Put both on the same number, or at least 0.1 m apart.
- **The pieces**, cut by lot and rounded to the grid: closed, on the file's own `lots`, adding up to the whole, no wide fold, and every wall lit within a degree of how it lies. `lit 8.8 degrees off the face` on a curved wall means that a flat jog is marked as part of it: end the `curved` pair before the jog and start another after it. These are asked last, when the rest is sound.
- **The far zooms**: a top that the z12 or z13 grid loses (`the top at 26 m is lost at zoom 12`), such as a thin post or cross, or a lot's whole piece. It is V43's own rule (`onFarGrid`, `pipeline/steps/mesh-tile-checks.ts`), so what passes here passes in `build`. Make the part wider, or leave it out.
- **The boundary** and the other limits below, and a building that another file draws too.

Of each kind it writes four faults and how many more there are; the number on the last line counts them all.

Four things are left to the tests: the scores, how much of the outline the z12 and z13 grids keep, and a mesh over 1.25 times the fewest triangles its faces need, which `try` only notes from 1.05. `try` does not fault `pastFootprintM`: it prints what it measures beside what the file says, and `score` writes it. The tests hold the two to 0.05 m. `try` does not look at `support` either; the last line of `score` does. The check of most files takes under 0.2 seconds, and of the slowest, the transit centre (`4d399567`), about 22.

## The clean-up and the cut

`shapeMesh` joins the file's solids into one closed mesh, with no hidden faces inside. Solids with a cut are joined by themselves first, less what is taken away, and go into the join as one, in the place of the first of them (`joinSolids`). So a cut reaches nothing outside its item, and another solid can fill the hole. `shapeMesh` then lays each flat face out anew, within 5 mm, so that the corners the join left on it are gone. How many triangles are left depends a little on the order of the solids: 0241018 has 24,978 in its file's order and 24,978 to 26,238 in twelve others. The file's order is fixed, so its mesh is the same each time; near the limit, moving a solid in the list can go over it, and `try` says so. A file with `"join": false` (only an accepted landmark on one lot) is drawn as its solids stand, and cannot have a cut.

The map colours, hides and picks by lot, so a shape on several lots is cut into one closed piece a lot, along the lines between them. Ground outside every lot goes to the nearest. Each piece is rounded to the z15 grid (about 0.12 m, heights to 0.1 m). Triangles that rounding flattens or turns over are taken into their neighbours. The normals are those of the shape before rounding, so a narrow wall keeps its light.

`modelBuilding` checks first, and today's shape stays on every lot when one fails. The reasons, in order: `curved` (over 253 curved walls), `score`, `triangles`, `past` (over 8 m past its lots and footprint), `support` (`pastSupportM` over 1), `open`, `cut`, and `sum` (the pieces' volumes miss the whole's by over 0.1%; a part lost to rounding under that is in `leftOut`). An accepted landmark skips `score` and `support`. V43 fails the build on every reason but those two.

A wall or band keeps the direction it was drawn with, and so its light, whatever rounding does to its corners. Relief shallower than a grid step may still lose its depth, and a strip under one wide may lie at a slant. A curved wall is blended piece by piece, so a cut through one would show as a crease; none of the files has that.

## One shape at every zoom

The same shape is in the tiles of zooms 12 to 15, and the z15 tile is drawn at every closer zoom. There is no plain shape for far and no switch. The owner had the switch removed on 2026-12-23: open floors came and went as it changed, and the detail showed only from very near. It saved little. The city already draws about 22 million triangles, and the towers' files add about 2.5 million.

**The far tiles.** Other buildings are in `mesh-tiles.pmtiles` at z14 and z15 only. At z12 and z13 the archive holds just the lots with a hand-made tower or a building one replaces, with every building on them, and the page leaves those lots out of `buildings.pmtiles`' tile. Corners there are rounded to coarser grids: about 0.24 m at z13 and 0.47 m at z12.

## The limits

| limit                           | where                                                      | past it                                                             |
| ------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------- |
| 25,000 triangles a shape        | `TOWERS.triangles`, once cleaned                           | `try` faults; today's shape is drawn                                |
| 5,000 solids written out        | `MOST_SOLIDS`, `items/types.ts`, those cut away among them | the file is refused, before any mesh is made                        |
| items nested 8 deep             | `MOST_DEEP`, `items/types.ts`, groups and cuts             | the file is refused                                                 |
| 50,000 items worked through     | `MOST_ITEMS`, `items/types.ts`, those of no solid too      | the file is refused                                                 |
| 253 curved walls a shape        | `MOST_CURVED_WALLS`, `pieces.ts`                           | `try` faults; today's shape is drawn                                |
| 2 m past its lots and footprint | `TOWERS.boundaryM`                                         | `try` faults, unless the file's `outside` names the part            |
| 8 m past them for a named part  | `TOWERS.pastFootprintM`                                    | `try` faults and `score` writes nothing, so `solids` stops          |
| 65,536 vertices a tile part     | `MAX_PART_VERTICES`, `mesh-tile.ts`                        | the next lot starts a new part; a lot alone over it is still stored |
| 12 MiB a stored tile            | `meshTileMaxBytes`, `pipeline/config/map.ts`               | V43 fails the build                                                 |

V43 also holds each piece to the 25,000, after the cut by lot has added faces. A shape near the limit on several lots can pass `try` and fail there.

## Adding or changing a tower

1. `scripts/assay list` gives the towers still to model, tallest first (60 m or more, or sliced by the boxes and 40 m or more), and `list <lot>` the buildings on a lot. Use the building id from here on, since a lot can hold two towers.
2. Read the building: `profile`, `photo`, `look`, then `walls` for the positions.
3. `new <id>` writes a file to start from. To change a tower, edit its file. The format and the style are in [the README](../../pipeline/towers/README.md).
4. Repeat `try` until the shape is right. Open its `sheet.png`. The README says what each line asks for and what may be left standing.
5. `score <id>`, last: any later edit makes the scores old. `--dry-run` prints the same and writes nothing. Its last line says `draws the model`, or `draws today's shape` and each reason the scores give.
6. Run the tests: `npm run test:towers`, which checks every file here, and `npm run test:pipeline -- pipeline/test/towers`, the other tower tests.
7. Commit the file, then run `npm run pipeline -- fronts`, then `npm run pipeline -- solids`. A building that a shape file draws or replaces has no house front, and `solids` stops while the locked fronts have a record of one. The shape files are in the solids code hash, and an uncommitted tree hashes differently ([lot-solids.md](lot-solids.md), "The gate, the content check and reuse"). `solids` prints a line for each file it does not draw.
8. Commit `pipeline/sources.lock.json` with both entries. The mini fixture's fronts and solids name the shape files too: run `npm run pipeline -- fronts --fixture`, `npm run pipeline -- solids --fixture`, then `npm run pipeline -- fixture --update-golden`, and commit what changed (only hashes, unless the mini's own tower did). Run `npx tsx scripts/tower-report.ts pipeline/sources.lock.json` and look on the map at each overlap marked `look`.
9. `npm run pipeline -- build`. Only the map runs: the artifact is in the map's key and not in the simulation's. Every invariant must pass, V43 included.
10. `npm run pipeline -- upload <version> --local`, then `npx tsx scripts/tower-views.ts <version> --out <dir> --only <lot>`, and look at the pictures.
11. The dataset version has changed: finish as [pipeline.md](pipeline.md) says ("Finishing a branch that changes the dataset", from step 3). The simulation has not, so `checks` runs nothing where its pass is recorded, and the verdicts stay as they are.

One agent can model two or three small buildings side by side, and one reviewer can judge eight from their pictures.

## The landmarks

Sutro Tower, Salesforce Tower and the Transamerica Pyramid were models in code that the owner accepted, and their files began as copies of them. `pipeline/test/towers-landmarks.test.ts` holds what may not change:

- **Sutro Tower** keeps the model's shape, with one change the owner asked for (2026-12-25): the six arms past the top belt that hold the mast cables, where the model had one plain bar. Do not change it without asking the owner.
- **Salesforce Tower and the Transamerica Pyramid** are open to better models: the owner wants the first's ribs and the second's deeply set windows. The test holds only that each stands where it stood: its centre and its top within 0.5 m. A new model keeps `accepted`: it stands up to 2 m off the footprint the points are moved to, so the contest with today's shape is not a fair one. `"join": false` is only for a shape on one lot, so drop it if the new one is cut or should be joined.

- All three stand where the LiDAR has them; other files stand on the mapped footprint, which the tools move the points onto. So `try` and `look` show these three 0.7 to 2 m off the points. That is the building's LiDAR shift, not a fault in the shape.
- Salesforce Tower's file replaces nothing: the transit centre (`4d399567`) stands partly on its lot and stays on the map. Sutro Tower's does not name `b2d8068d`, a shed on its lot and on 2719C011 that it has no shape for.

## The tests

- `towers-files-1` to `towers-files-8` hold every committed file: its shape is clean, cuts by lot, and keeps its height and outline on the coarser grids of the z13 and z12 tiles. The eight share the files out so that they run side by side; the checks are in `tower-files.ts`. The first to start makes the city's tables in this worktree's `pipeline/.cache/towers/`, and the others wait at the lock beside them. `towers-scores` holds the scores to their hashes and triangles. `npm run test:towers` runs these.
- `npm run test:pipeline` runs the rest: `towers-solids` (every solid of every file is closed and has size), `towers-far` (Sutro Tower's thin parts), `towers-landmarks`, `towers-join`, `towers-boundary`, `towers-items` with `-repeat`, `-sums`, `-kinds`, `-cut` and `-walls` (what a version 3 file comes to), `towers-readme` (every example of the README is read), `assayer-check` (the faults, one made shape each) and the other `assayer-*` tests of the tools.

## Known to be missing

**Buildings that are not towers.** Every building of 5,000 m³ or more (drawn height times footprint) with neither a house front nor a tower file was looked at on 2026-12-24: 1,624 of them, leaving out four gantry cranes and three on no lot. 1,604 have a file, and 1,600 of those are drawn: 1,517 are closer to the LiDAR than the boxes' shape, and the owner accepted 83 more. The rest:

- **83 lose the contest and are drawn because the owner accepted them** (`accepted`, 2026-12-25). The form is right in the pictures, but trees, a freeway or bridge deck overhead, cranes or a neighbour's roof stand in the points, and the boxes' shape draws them as building: the California Academy of Sciences, West Portal station and the sheds under the freeway decks are among them.
- **Four lose the contest and keep today's shape**, since their form is less certain: two zoo buildings (`23df32ff` under an earth roof, `b94732d6` open yards), a site half cleared in the points (`4ca026ef`) and a house hidden by trees (`dfff7cbc`).
- **Four were unfinished in the 2023 points** (`c1f88146`, `5e17f033`, `e7588e9d`, `a8095eae`). Today's shape draws a tower crane as a shaft on some.
- **Gone or not a building**: demolished or replaced since 2023, storage tanks, a tent, an open plaza under trees, the bridge tower. No file.
- **`4112d5fc`** is mapped about 14 m off the building, past the 8 m limit as it was, from the footprint alone. The limit counts from the lots too now: look at it again. **Battery Chamberlin** (`adb6f2a1`) is 3.7 m tall, and no point under 4 m is scored, so it cannot have a score.
- The 10,776 skipped buildings under 5,000 m³ keep the boxes' shape.

**Buildings a house front was guessed for.** That list left out every building with a front record. 1,736 of those of 5,000 m³ or more stand only on lots with no homes in the City's land use (Mission High School is one): schools, hospitals, offices, shops. 500 were looked at on 2026-12-25: the 410 on lots with school, civic or medical use, the 86 largest of the others, and Mission High School, the Mission Dolores Basilica, the building beside it and the old mission chapel, which is under the size but a landmark. 491 have a file and 490 of them are drawn: 467 are closer to the LiDAR than today's shape, and the owner accepted 23 more. The rest:

- **23 lose the contest and are drawn because the owner accepted them** (`accepted`, 2026-12-25): the form is right, and what costs them the contest is mostly trees over the roof, or eaves whose underside is not measured. Lick-Wilmerding High School and the Sunset Branch Library are among them.
- **The Mission Neighborhood Health Center** (`427bb0ab`) keeps today's shape. The points show the roof rising 2.4 m to a ridge, but the file has no parapet across the south end, so the roof ends there in an open gable, which the owner found further from the building than a plain box.
- **Seven are housing**, whatever the land use says, and keep their front. One is an open parking deck.
- **St. Ignatius College Preparatory** (`d5c51b54`) has no file: its mapped footprint is several parts that touch round a court, which `filled` (`check.ts`) did not see as enclosed. It does now, so the school can be modelled.
- The other 1,237 are still to do.

**The mapped footprint is wrong by more than 8 m.** Part of these buildings stands further out than a shape could go when the 8 m were from the footprint alone, so that part is cut short or left out. The file's `guesses` say where. The 8 m are from the lots too now, so a new model may reach further.

| lot     | building                        | what is missing                                                  |
| ------- | ------------------------------- | ---------------------------------------------------------------- |
| 3701065 | Dolby Laboratories              | the low block beside the tower, which goes on up to 20 m past it |
| 3732101 | 921 Howard Street               | the last 3 m of the podium                                       |
| 0277025 | Saint Francis Memorial Hospital | the east edge of the terrace podium                              |

**The tower's shape is right and loses the contest.** These three are drawn because the owner accepted them (`accepted`, 2026-12-23). Each loses for a reason that is not in the shape.

| lot                  | building           | loses on        | why                                                                                                       |
| -------------------- | ------------------ | --------------- | --------------------------------------------------------------------------------------------------------- |
| 8719A009             | Verde              | walls           | it was still being built when the LiDAR was flown in 2023: the points show its crane and stop at floor 18 |
| 0269001 (`d0ab9cb6`) | 350 Bush Street    | walls           | its mapped ground takes in walls of the Russ Building                                                     |
| 0204019              | One Maritime Plaza | walls and roofs | the trees on its podium count as building                                                                 |

All 280 towers are drawn. Every building of 60 m or more has a file, but for one tower of the Bay Bridge (`b7712d6a`, lot 9900024), which `scripts/assay list` still names.
