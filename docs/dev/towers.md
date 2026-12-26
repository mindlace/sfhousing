# Hand-made towers

The LiDAR boxes draw a tall building as a stack of flat slabs. They lose its tapers, crown, open floors and ribs. A hand-made tower is a shape file that says what was built, read from the LiDAR and photos and drawn in place of the slabs. Each file holds one shape, and the map draws that one at every zoom.

- **The files** are `pipeline/towers/<first lot>_<building id>.json`, one a building. The mini fixture has its own in `pipeline/test/fixtures/mini/towers/`.
- **The format**, the style, the work order for one tower and how to read a score are in [pipeline/towers/README.md](../../pipeline/towers/README.md). This page does not repeat them.
- **The code** is `pipeline/lib/towers/` (files, solids, join, scores, cut), `pipeline/steps/towers.ts` (the command) and `pipeline/lidar-raster/towers/` (Python: the points, the measures, the pictures). The limits are `TOWERS` in `pipeline/solids-config.ts`.
- **The artifact and the tiles** are in [lot-solids.md](lot-solids.md) ("Hand-made towers", "Mesh tiles"), and how the page draws them in [mesh-lots.md](mesh-lots.md) ("Mesh tiles", "Stored normals", "Landmarks").
- **Not only towers**: the files also hold the larger buildings that are not houses (museums, schools, piers, halls, warehouses), at less detail: the README, "Buildings that are not towers", and `docs/superpowers/specs/2026-12-24-other-buildings-design.html`.
- **The design** is the addendum "Hand-made towers" of `docs/superpowers/specs/2026-12-19-realistic-lot-meshes-design.html`.

## The tools

| command                                                                                    | use                                                                                                                                                                 |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run pipeline -- towers <command>`                                                     | Model and score a tower: `list`, `profile`, `walls`, `photo`, `new`, `check`, `score`, `look`. Needs uv and the raw files (`npm run pipeline -- fetch --restore`).  |
| `npx tsx scripts/tower-report.ts <lockPath> [--json]`                                      | What the locked solids did with each file: errors, triangles, what is drawn and why, metres past the footprint, neighbours it stands in. Exit 2 when it cannot run. |
| `npx tsx scripts/tower-views.ts <version> --out <dir> [--only <lot,…>] [--zooms <zoom,…>]` | Pictures of the towers on the map, from above and tilted, light and dark, with an `index.html`. Builds the app; the dataset must be in local R2 and port 4174 free. |

`tower-report` reads the artifact, not the files alone: when the artifact is older than the tree it says so on stderr, and a file added since reads `the solids were made without this file`.

## Which shape is drawn

`towers score` measures today's shape (the boxes or the roof fit, never a model) and the file's on the same LiDAR points. It writes the wall and the roof error of each into the file.

The model is drawn when it is closer than today's shape on the walls and on the roofs; a tie is not closer (`drawnVersions`, `pipeline/lib/towers/scores.ts`). It also has to pass every other check of `modelBuilding` (`pipeline/lib/towers/pieces.ts`): the limits below, points standing by its walls past the footprint (`support`), a closed mesh, and pieces that add up to the whole. When one fails, today's shape stays on every lot of the building, and so do the buildings the file would replace. The reason is `model_reason` in the artifact.

**A tower never drops out unseen.** The points may decide against a file: `score` or `support` leaves today's shape, and the build only counts it. Any other reason is a fault in the file or the code. V43 then fails the build and names each such file with its reason (`solids.modelled.not_drawn.<reason>.<file>` in the counts). A file that throws while it is modelled does not stop `solids`: its reason is `failed: <the message>`, the others are drawn, and V43 fails on it. A cancelled run and one out of memory still stop, and name the file that was being modelled.

**The boundary** (`pipeline/lib/towers/boundary.ts`). A building stands in its own space: its lots and its mapped footprint as one region (`spaceOf`). The footprint's own courts are filled. A hole in the lots is not: a common lot can run round a row of houses, and their lots are not this building's. A part, which is every solid of one name, may pass it by 2 m, for bays, cornices and overhangs. One that has to stand further out, mostly because the map is wrong, is named in the file's `outside` with why, and may go up to 8 m. `check`, `score` and the build measure the 8 m alike, along edges too, and all allow 0.12 m over, since the build measures the shape rounded to the map's grid (`pastFallback`). `check` faults any other, by its name, and prints a note for each named one. `outside` is not in the file's hash, so adding an entry leaves the scores in date. The parts that already stood outside when the boundary came in (2026-12-25) were named by a script, and nobody has looked at them since.

**Past the footprint** is measured too, from the footprint with its enclosed courts filled (`pastFootprint` and `filled`, `check.ts`), but limits nothing: `check` prints it as a note, and the file keeps it as `pastFootprintM`. A roof over a light court is inside the building, although the mapped outline leaves the court out. So is a court ringed by parts of the footprint that only touch. A yard that is open on one side is not filled. `support` is stricter: it still asks for points by a wall that stands in a court.

**Nothing refuses a roof over a court that is open to the sky.** The boundary does not see it, the errors leave out points under 4 m, and `support` looks only at walls. `check` prints a note for each court that the shape covers further than 0.5 m from its walls: the area, the furthest reach and where. Look at the points there (`look <lot> roof`) and draw the roof only when they show one.

**Hashes.** The scores hold three: of the shape file without its scores, of today's meshes, and of what decides the points (the survey, the footprint, the ground, the neighbours and `SCORE_RULES`). When one differs, the scores are old and `solids` stops, naming the file and the command to run. `npm run pipeline -- towers score --stale` scores every such file again. The hashes do not see the code: raise `SCORE_RULES` when a change to it can change a score, and every file is then old.

**`accepted`** says who accepted a landmark and when. It is the owner's to give. Such a file skips the contest and the `support` check, and nothing else: it still needs scores in date and has to be within every limit. The key is part of the file's hash, so score again after adding it.

## What `check` covers

`towers check` exits 1 on a `FAULT` and names the place in the file's frame and the solids there. It asks what the tests ask of a committed file, by the same code (`solidFaults` in `pipeline/lib/towers/check.ts`, `cleaningFaults` and `pieceFaults` in `faults.ts`), so a new limit goes there and not into a test.

- **Each solid**: closed, outlines that do not cross themselves, no twisted slope, and over 0.01 m³. A smaller one is a sliver: make it part of the solid beside it. Until every solid passes, nothing is joined and the checks below do not run.
- **The clean-up**: it may not move the surface, move a corner off it, turn a face or lay one face over another (`cleaning adds 2.17 m2 to the face at …`). This happens where two solids nearly meet, a millimetre apart or at a slight angle. Put both on the same number, or at least 0.1 m apart.
- **The pieces**, cut by lot and rounded to the grid: closed, on the file's own `lots`, adding up to the whole, no wide fold, and every wall lit within a degree of how it lies. `lit 8.8 degrees off the face` on a curved wall means that a flat jog is marked as part of it: end the `curved` pair before the jog and start another after it. These are asked last, when the rest is sound.
- **The far zooms**: a top that the z12 or z13 grid loses (`the top at 26 m is lost at zoom 12`), such as a thin post or cross, or a lot's whole piece. It is V43's own rule (`onFarGrid`, `pipeline/steps/mesh-tile-checks.ts`), so what passes here passes in `build`. Make the part wider, or leave it out.
- **The boundary** and the other limits below, and a building that another file draws too.

Of each kind it writes four faults and how many more there are; the number on the last line counts them all.

Four things are left to the tests: the scores, how much of the outline the z12 and z13 grids keep, and a mesh over 1.25 times the fewest triangles its faces need, which `check` only notes from 1.05. `check` does not fault `pastFootprintM`: it prints what it measures beside what the file says, and `score` writes it. The tests hold the two to 0.05 m. `check` does not look at `support` either; the last line of `score` does. Most buildings take 2 to 3 seconds, the most detailed about 7.

## The clean-up and the cut

`shapeMesh` joins the file's solids into one closed mesh, with no hidden faces inside. It then lays each flat face out anew, within 5 mm, so that the corners the join left on it are gone. How many triangles are left depends a little on the order of the solids: 0241018 has 24,978 in its file's order and 24,978 to 26,238 in twelve others. The file's order is fixed, so its mesh is the same each time; near the limit, moving a solid in the list can go over it, and `check` says so. A file with `"join": false` (only an accepted landmark on one lot) is drawn as its solids stand.

The map colours, hides and picks by lot, so a shape on several lots is cut into one closed piece a lot, along the lines between them. Ground outside every lot goes to the nearest. Each piece is rounded to the z15 grid (about 0.12 m, heights to 0.1 m). Triangles that rounding flattens or turns over are taken into their neighbours. The normals are those of the shape before rounding, so a narrow wall keeps its light.

## One shape at every zoom

The same shape is in the tiles of zooms 12 to 15, and the z15 tile is drawn at every closer zoom. There is no plain shape for far and no switch. The owner had the switch removed on 2026-12-23: open floors came and went as it changed, and the detail showed only from very near. It saved little. The city already draws about 22 million triangles, and the towers' files add about 2.5 million.

**The far tiles.** Other buildings are in `mesh-tiles.pmtiles` at z14 and z15 only. At z12 and z13 the archive holds just the lots with a hand-made tower or a building one replaces, with every building on them, and the page leaves those lots out of `buildings.pmtiles`' tile. Corners there are rounded to coarser grids: about 0.24 m at z13 and 0.47 m at z12.

## The limits

| limit                           | where                                        | past it                                                             |
| ------------------------------- | -------------------------------------------- | ------------------------------------------------------------------- |
| 25,000 triangles a shape        | `TOWERS.triangles`, once cleaned             | `check` faults; today's shape is drawn                              |
| 253 curved walls a shape        | `MOST_CURVED_WALLS`, `pieces.ts`             | `check` faults; today's shape is drawn                              |
| 2 m past its lots and footprint | `TOWERS.boundaryM`                           | `check` faults, unless the file's `outside` names the part          |
| 8 m past them for a named part  | `TOWERS.pastFootprintM`                      | `check` faults and `score` writes nothing, so `solids` stops        |
| 65,536 vertices a tile part     | `MAX_PART_VERTICES`, `mesh-tile.ts`          | the next lot starts a new part; a lot alone over it is still stored |
| 12 MiB a stored tile            | `meshTileMaxBytes`, `pipeline/config/map.ts` | V43 fails the build                                                 |

V43 also holds each piece to the 25,000, after the cut by lot has added faces. A shape near the limit on several lots can pass `check` and fail there.

## Adding or changing a tower

1. `npm run pipeline -- towers list` gives the towers still to model, tallest first (60 m or more, or sliced by the boxes and 40 m or more), and `list <lot>` the buildings on a lot. Use the building id from here on, since a lot can hold two towers.
2. Read the building: `profile`, `photo`, `look`, then `walls` for the positions.
3. `new <id>` writes a file to start from. To change a tower, edit its file. The format and the style are in [the README](../../pipeline/towers/README.md).
4. Repeat `check`, `score <id> --dry-run` and `look` until the shape is right. Open the pictures.
5. `score <id>`, last: any later edit makes the scores old. Its last line says `draws the model`, or `draws today's shape` and each reason the scores give.
6. Run the tests: `npm run test:towers`, which checks every file here, and `npm run test:pipeline -- pipeline/test/towers`, the other tower tests.
7. Commit the file, then run `npm run pipeline -- fronts`, then `npm run pipeline -- solids`. A building that a shape file draws or replaces has no house front, and `solids` stops while the locked fronts have a record of one. The shape files are in the solids code hash, and an uncommitted tree hashes differently ([lot-solids.md](lot-solids.md), "The gate, the content check and reuse"). `solids` prints a line for each file it does not draw.
8. Commit `pipeline/sources.lock.json` with both entries. The mini fixture's fronts and solids name the shape files too: run `npm run pipeline -- fronts --fixture`, `npm run pipeline -- solids --fixture`, then `npm run pipeline -- fixture --update-golden`, and commit what changed (only hashes, unless the mini's own tower did). Run `npx tsx scripts/tower-report.ts pipeline/sources.lock.json` and look on the map at each overlap marked `look`.
9. `npm run pipeline -- build`. Only the map runs: the artifact is in the map's key and not in the simulation's. Every invariant must pass, V43 included.
10. `npm run pipeline -- upload <version> --local`, then `npx tsx scripts/tower-views.ts <version> --out <dir> --only <lot>`, and look at the pictures.
11. The dataset version has changed: finish as [pipeline.md](pipeline.md) says ("Finishing a branch that changes the dataset", from step 3). The simulation has not, so `checks` runs nothing where its pass is recorded, and the verdicts stay as they are.

Sutro Tower, Salesforce Tower and the Transamerica Pyramid have rules of their own (the README, "The landmarks"). `pipeline/test/towers-landmarks.test.ts` holds them.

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

All 280 towers are drawn. Every building of 60 m or more has a file, but for one tower of the Bay Bridge (`b7712d6a`, lot 9900024), which `towers list` still names.
