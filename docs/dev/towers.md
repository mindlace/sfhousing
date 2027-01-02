# Hand-made towers

The LiDAR boxes draw a tall building as a stack of flat slabs. They lose its tapers, crown, open floors and ribs. A hand-made tower is a shape file that says what was built, read from the LiDAR and photos and drawn in place of the slabs. Each file holds one shape, and the map draws that one at every zoom.

- **The files** are `pipeline/towers/<first lot>_<building id>.json`, one a building. The mini fixture has its own in `pipeline/test/fixtures/mini/towers/`.
- **The format**, the style and the work order for one tower are in [pipeline/towers/README.md](../../pipeline/towers/README.md). This page does not repeat them.
- **The code** is `pipeline/lib/towers/` (files, solids, join, comparisons, reviews, cut). The tools that read the points, measure and draw are the assayer, `rust/` and `pipeline/assayer/` ([assayer.md](assayer.md)). The limits are `TOWERS` in `pipeline/solids-config.ts`.
- **The artifact and the tiles** are in [lot-solids.md](lot-solids.md) ("Hand-made towers", "Mesh tiles"), and how the page draws them in [mesh-lots.md](mesh-lots.md) ("Mesh tiles", "Stored normals", "Landmarks").
- **Not only towers**: the files also hold the larger buildings that are not houses (museums, schools, piers, halls, warehouses), at less detail: the README, "Buildings that are not towers", and `docs/superpowers/specs/2026-12-24-other-buildings-design.html`.
- **The design** is the addendum "Hand-made towers" of `docs/superpowers/specs/2026-12-19-realistic-lot-meshes-design.html`.

## The tools

| command                                                                                    | use                                                                                                                                                                                                                                                                       |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scripts/assay <command>`                                                                  | Model and score a tower: `try`, `look`, `ask`, `profile`, `walls`, `photo`, `new`, `fold`, `list`, `score` ([assayer.md](assayer.md)). Review one: `review`, `verdict` ([model-review.md](model-review.md)). Needs the raw files (`npm run pipeline -- fetch --restore`). |
| `npx tsx scripts/tower-report.ts <lockPath> [--json]`                                      | What the locked solids did with each file: its verdict, by whom and when, what is drawn and why, metres past the footprint, neighbours it stands in. Exit 2 when it cannot run.                                                                                           |
| `npx tsx scripts/tower-views.ts <version> --out <dir> [--only <lot,…>] [--zooms <zoom,…>]` | Pictures of the towers on the map, from above and tilted, light and dark, with an `index.html`. Builds the app; the dataset must be in local R2 and port 4174 free.                                                                                                       |

`tower-report` reads the artifact, not the files alone: when the artifact is older than the tree it says so on stderr, and a file added since reads `the solids were made without this file`.

## How a file is read

A file is `sfh-shape/2`, a flat list of solids, or `sfh-shape/3`, a list of items: solids and groups that may be cut, stood on a wall, moved, mirrored and repeated, with floors and sums. Both are read, and what is in a version 2 shape means the same in version 3. `new` writes version 3.

**Items are written out when the file is parsed** (`writeOut`, `pipeline/lib/towers/items/write-out.ts`). `parseShapeFile` works out every sum, makes every copy, and gives a flat list of solids in `shape.solids`, with what is cut away in `shape.cuts`. So the meshes, the checks, the measures and the cut by lot read one form, whatever the version. All of it is done on the numbers, before any mesh is made. The items as the file has them are kept in `described`, which is no key of the file: `formatShapeFile` writes a version 3 file from it, never from the solids. A solid that comes from an item knows the names of the items it is in, its own label, and its `basis` or that of the nearest item about it. The label of a group is on none of its solids: read labels from `described`, where each thing is there once. Nothing drawn goes by either. The folder `items/` imports nothing of Node.

**The file's hash** (`shapeHash`) is taken without `review`, `comparison` and `outside`. For version 2 it covers the rest of the file as written: names of solids and their order too. For version 3 it takes the solids written out in place of the items, with what is cut from them, rounded to a millionth of a metre, sorted, and without names, labels and `basis`. So those can be changed, and the same solids described in another way, and the review and the comparison stay in date. The other keys of the file, such as `guesses`, count in both.

**`scripts/assay fold <id>`** writes a version 2 file again as version 3 with its copies as repeats (`pipeline/assayer/fold-file.ts`, `items/fold.ts`). It finds three or more solids of one form and of one name but for the numbers in it, and gives no labels. It writes only when the new file comes to the same solids, number for number, has no fault, and its surface is within 5 mm of the old one's. A review and a comparison that were in date stay so. 279 files have over 50 solids, and they hold 74% of all. They are folded once the shapes have moved to the new footprints, since that move writes every shape file too.

## Which shape is drawn

Where there is a scan, a model is drawn only when it is closer to it than the plain shape, which a program makes from the same points (the boxes or the roof fit, never a model; `solids` and `tower-report.ts` print it as today's shape, and the files have it as `today`). `drawnShape` (`pipeline/lib/towers/comparison.ts`) asks in this order:

1. **The review says `worse`**, by whomever: the plain shape.
2. **The review is the owner's `draw` and in date**: the model, whatever the comparison says. An agent's `draw` does not do this.
3. **The comparison** in the file ([below](#the-comparison)): the model when it is closer on the walls and on the roofs. A tie is not closer. With no wall error, on a building too low for one, the roofs alone decide.

So a building with no scan would be the reviewer's to decide, but a file for one cannot be built yet: `score` needs points. [model-review.md](model-review.md) says how a review is made and what each verdict means.

The model also has to pass every other check of `modelBuilding` (`pipeline/lib/towers/pieces.ts`): the limits below, a closed mesh, and pieces that add up to the whole. When one fails, the plain shape stays on every lot of the building, and so do the buildings the file would replace. The reason is `model_reason` in the artifact.

**An old review.** A review keeps hashes of the shape, of `outside` and of what decides the points: the survey, the building's ground and shift, the footprint, the neighbours and `REVIEW_RULES`; its lengths count to 1 mm. When one no longer matches, the review is old. That stops nothing, but its trees count again and an owner's `draw` no longer decides, so a model that loses the comparison leaves the map. `solids` prints how many shapes are not reviewed as they are now, and names each whose old review says `worse`, since the plain shape stays until it is reviewed again, and each whose owner's `draw` lapsed while the comparison keeps the model off. A lapsed `draw` on a model that the comparison draws anyway is only counted; `tower-report` marks both `out of date`. An edit of the file or of its `outside` does this to one building, new outlines or boxes to all that moved: carry the reviews over first ([model-review.md](model-review.md#when-the-ground-moves)). The hashes do not see the code, so raise `REVIEW_RULES` in `pipeline/lib/towers/review.ts` when a change to it can change what a verdict rests on: the mesh a file makes (`solids.ts`, `join.ts`), the point set or a measure (`rust/measure`, `pastFootprint` in `check.ts`), or the limits of a packet. It makes every comparison old too. `towers-review.test.ts` and `rust/measure/tests/measures.rs` hold the meshes and the measures on made shapes, and fail when it was forgotten.

**A tower never drops out unseen.** The build only counts a file that its review or its comparison keeps off (`worse`, `score`). Any other reason is a fault in the file or the code. V43 then fails the build and names each such file with its reason (`solids.modelled.not_drawn.<reason>.<file>` in the counts). A file that throws while it is modelled does not stop `solids`: its reason is `failed: <the message>`, the others are drawn, and V43 fails on it. A cancelled run and one out of memory still stop, and name the file that was being modelled.

**The boundary** (`pipeline/lib/towers/boundary.ts`). A building stands in its own space: its lots and its mapped footprint as one region (`spaceOf`). The footprint's own courts are filled. A hole in the lots is not: a common lot can run round a row of houses, and their lots are not this building's. A part, which is every solid of one name, may pass it by 2 m, for bays, cornices and overhangs. One that has to stand further out, mostly because the map is wrong, is named in the file's `outside` with why, and may go up to 8 m. An entry may name any item, by its name or by its path without the copies' numbers (`balcony / rail`), and covers all that is in it, copies too. The 2 m are measured on the solid before its cuts. `try`, `score` and the build measure the 8 m alike, along edges too, and all allow 0.12 m over, since the build measures the shape rounded to the map's grid (`pastFallback`). `try` faults any other, by its name, and prints a note for each named one. `outside` has a hash of its own in a review, so a new entry makes the review old. The parts that already stood outside when the boundary came in (2026-12-25) were named by a script, and nobody has looked at them since.

**Past the footprint** is measured too, from the footprint with its enclosed courts filled (`pastFootprint` and `filled`, `check.ts`), but limits nothing: `try` prints it as a note, and `solids` keeps it in the artifact. A roof over a light court is inside the building, although the mapped outline leaves the court out. So is a court ringed by parts of the footprint that only touch. A yard that is open on one side is not filled.

**Nothing refuses a roof over a court that is open to the sky.** The boundary does not see it, and the errors leave out points under 4 m. `try` prints a note for each court that the shape covers further than 0.5 m from its walls: the area, the furthest reach and where. Look at the points there (`look <id> roof`) and draw the roof only when they show one.

## The comparison

`scripts/assay score` measures the plain shape and the file's on the same LiDAR points: the wall and the roof error of each in metres, the mean distance from the points to the shape, each point's capped at 5 m. It writes both into the file's `comparison` and prints them, with how many points were left out as trees and which shape is drawn and why. For a building with no file it prints how the plain shape stands. It writes no other part of the file, and `verdict` writes none but the review.

- `today`, `model`: `wallM`, `roofM` and the triangles. `points` is how many points there were.
- `trees`: how many places were left out and how many of the building's points stood there, or null when all count.
- `hashes`: of the shape, of the plain shape's meshes (`today`), of what decides the points (as in a review, with `REVIEW_RULES`) and of the trees. When one no longer matches, or there is no comparison, `solids` stops and names the file and the command. `scripts/assay score --stale` finds and scores those files.

**Trees are left out for both shapes.** The survey does not know a tree from a wing, and a plain shape that draws the tree would win by it. A review in date that excuses a place with the name `tree` takes that ground out of the points at every height. A bridge, a crane, a ship or a vehicle stays counted, and so does a tree that the review leaves unexplained, that is, one named with a lower share than an excuse asks. With no review, or an old one, all points count, and the line says so.

**A review keeps only a place's kind, area and bounds**, in the file's frame. `score` works the places out again as `review` did and looks for each tree (`rust/assay/src/commands/trees.rs`). It takes the one with the same numbers. When there is none, it takes the only place of the same kind whose four sides are each within 0.5 m and whose area is within a fifth. That counts only when every other place of the review is found again too, each as a place of its own, and no cell of the tree is within the bounds of one. Else it stops with exit 1 and writes nothing: review the building again. So a review can be carried over to a moved outline with renewed hashes. Its bounds stay as they are when the file's origin moves by as much as the building's shift falls: they are in the file's frame and move with it ([model-review.md](model-review.md#when-the-ground-moves)). What it cannot tell, for whoever carries reviews over: a new place that stands where the tree stood, of its kind and size, is taken for the tree, and so is ground that joined the tree within its bounds, up to a fourth of the tree's area. That is ground that no place of the review is on, but for a thin edge: once ground has moved, the outermost 2% of another listed place, or a strip of it up to 0.5 m wide, can still go out with the tree, since a place is held to its bounds and not to its cells.

- A building with eaves under 4 m has no wall error, since lower points are not counted.
- `no points` means that nothing measured it: it is not a good score.
- `surface >1.5 m from points`, when it is high for a model, is a wall or roof made up, or a blind wall against a neighbour.
- `area err` is the cells where the LiDAR's plan and the shape's disagree, averaged over height. It never reaches zero, since the LiDAR's plan holds the points' scatter and the street's clutter, and it marks down a shape that shows open floors: do not swell the walls to chase it.
- `outside` is the shape's mean plan area on a neighbour's ground, where points do not count.

A roof error that no point measures is not written, and nothing is written to a file that changed while it was measured. When the shape passes its lots and footprint together by over 8 m, nothing is written either. Of several buildings, each that fails is named, the rest go on, and the command exits 1. `scripts/assay score --all` measures all files, one after the other: 32 minutes for the 2,375 (29 December 2026, Apple M5 Pro, other work beside it). `--stale` measures only what moved, but works out the hashes of every file, 4 minutes.

## Walls past the footprint

A packet tells whether points stand by the walls that are over 1 m past the footprint and over 4 m up: `pastSupportM`, their mean distance to a point, and the share of them with no point within 1 m. The reviewer weighs it.

- **How it is measured.** Each metre of such a wall is taken at the 10 m of height where the points are nearest, or at its top edge when points draw an edge within 1 m of it, as on glass. An invented wall near the tower's own height mostly reads over 1. Every point counts here, unlike in the errors: those on a neighbour's ground, and those the survey calls noise. But a point has to stand by a step in the heights, so a neighbour's flat roof bears out no wall drawn through its block.
- **A blind wall against a taller neighbour** has no such step. It is taken at its top edge when the neighbour's wall goes on up from there for 10 m, and points of a roof at the edge's height run from the footprint out to it without a gap over 0.35 m, over no more than 1.5 m, whoever that ground is mapped to: further out the roof may be a neighbour's.
- **What it misses.** An invented wall beside real edges can still pass, and a low one, no higher than what stands there, often does: look at the pictures. A high share without points beside a low distance means that the walls are right where they were seen, mostly near the top, and that the LiDAR says nothing of the rest: look at the photos.

The filter that drops stray points also drops real points on a wall in a narrow court, where few beams reach: such a wall can be right and read as silent.

## What a check covers

`scripts/assay try` checks the shape before it measures anything. It exits 1 on a `FAULT` and names the place in the file's frame and the solids there. It asks what the tests ask of a committed file, by the same code (`solidFaults` in `pipeline/lib/towers/check.ts`, `cleaningFaults` and `pieceFaults` in `faults.ts`), so a new limit goes there and not into a test.

- **Each solid**: closed, outlines that do not cross themselves, no twisted slope, and over 0.01 m³. A smaller one is a sliver: make it part of the solid beside it. Until every solid passes, nothing is joined and the checks below do not run.
- **Each cut**: it takes away 0.01 m³ or more, counted after the cuts before it, and leaves as much. `try` tells every bad cut at once, each with the others left out; the pipeline refuses the shape at any (`BadCuts`, `join.ts`). What is cut away is checked as a solid too. `try` notes a solid of a cutter whose bounds touch nothing that it cuts.
- **The clean-up**: it may not move the surface, move a corner off it, turn a face or lay one face over another (`cleaning adds 2.17 m2 to the face at …`). This happens where two solids nearly meet, a millimetre apart or at a slight angle. Put both on the same number, or at least 0.1 m apart.
- **The pieces**, cut by lot and rounded to the grid: closed, on the file's own `lots`, adding up to the whole, no wide fold, and every wall lit within a degree of how it lies. `lit 8.8 degrees off the face` on a curved wall means that a flat jog is marked as part of it: end the `curved` pair before the jog and start another after it. These are asked last, when the rest is sound.
- **The far zooms**: a top that the z12 or z13 grid loses (`the top at 26 m is lost at zoom 12`), such as a thin post or cross, or a lot's whole piece. It is V43's own rule (`onFarGrid`, `pipeline/steps/mesh-tile-checks.ts`), so what passes here passes in `build`. Make the part wider, or leave it out.
- **The boundary** and the other limits below, and a building that another file draws too.

Of each kind it writes four faults and how many more there are; the number on the last line counts them all.

The comparison is left to `score` and `solids`. Two things are left to the tests: how much of the outline the z12 and z13 grids keep, and a mesh over 1.25 times the fewest triangles its faces need, which `try` only notes from 1.05. How far the points are from walls past the footprint is left to the review. The check of most files takes under 0.2 seconds, and of the slowest, the transit centre (`4d399567`), about 22.

## The clean-up and the cut

`shapeMesh` joins the file's solids into one closed mesh, with no hidden faces inside. Solids with a cut are joined by themselves first, less what is taken away, and go into the join as one, in the place of the first of them (`joinSolids`). So a cut reaches nothing outside its item, and another solid can fill the hole. `shapeMesh` then lays each flat face out anew, within 5 mm, so that the corners the join left on it are gone. How many triangles are left depends a little on the order of the solids: 0241018 has 24,978 in its file's order and 24,978 to 26,238 in twelve others. The file's order is fixed, so its mesh is the same each time; near the limit, moving a solid in the list can go over it, and `try` says so. A file with `"join": false` (only a landmark on one lot that the owner has reviewed) is drawn as its solids stand, and cannot have a cut.

The map colours, hides and picks by lot, so a shape on several lots is cut into one closed piece a lot, along the lines between them. Ground outside every lot goes to the nearest, and laps that lot's own by about 1 mm (`LAP_STEPS`, `pieces.ts`): edges that only met left a slit, a wall inside the piece. Each piece is rounded to the z15 grid (about 0.12 m, heights to 0.1 m). Triangles that rounding flattens or turns over are taken into their neighbours. The normals are those of the shape before rounding, so a narrow wall keeps its light.

**The lots are the building's own and those of the buildings the file `replaces`** (`lots` and every `alsoOn`; `modelInputs`, `draw.ts`, and `onLots`, `faults.ts`, for `try`). The part on a lot where the model's own building does not stand is drawn on the row of the replaced building there, so a press on it picks that lot and a new building on the lot clears it ([lot-solids.md](lot-solids.md#hand-made-towers)). The site (`siteOf`) keeps the building's own lots alone: they are in the hashes of a review and a comparison, and bound the building's space, so the lots of a replaced building make no review old.

`modelBuilding` checks first, and the plain shape stays on every lot when one fails. The reasons, in order: `curved` (over 253 curved walls), `worse` (the review says so), `score` (no closer to the points), `triangles`, `past` (over 8 m past its own lots and footprint), `open`, `cut`, and `sum` (the pieces' volumes miss the whole's by over 0.1%; a part lost to rounding under that is in `leftOut`). V43 fails the build on every reason but `worse` and `score`.

A wall or band keeps the direction it was drawn with, and so its light, whatever rounding does to its corners. Relief shallower than a grid step may still lose its depth, and a strip under one wide may lie at a slant. A curved wall is blended piece by piece, so a cut through one would show as a crease; none of the files has that.

## One shape at every zoom

The same shape is in the tiles of zooms 12 to 15, and the z15 tile is drawn at every closer zoom. There is no plain shape for far and no switch. The owner had the switch removed on 2026-12-23: open floors came and went as it changed, and the detail showed only from very near. It saved little. The city already draws about 22 million triangles, and the towers' files add about 2.5 million.

**The far tiles.** Other buildings are in `mesh-tiles.pmtiles` at z14 and z15 only. At z12 and z13 the archive holds just the lots with a hand-made tower or a building one replaces, with every building on them, and the page leaves those lots out of `buildings.pmtiles`' tile. Corners there are rounded to coarser grids: about 0.24 m at z13 and 0.47 m at z12.

## The limits

| limit                           | where                                                      | past it                                                             |
| ------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------- |
| 25,000 triangles a shape        | `TOWERS.triangles`, once cleaned                           | `try` faults; the plain shape is drawn                              |
| 5,000 solids written out        | `MOST_SOLIDS`, `items/types.ts`, those cut away among them | the file is refused, before any mesh is made                        |
| items nested 8 deep             | `MOST_DEEP`, `items/types.ts`, groups and cuts             | the file is refused                                                 |
| 50,000 items worked through     | `MOST_ITEMS`, `items/types.ts`, those of no solid too      | the file is refused                                                 |
| 253 curved walls a shape        | `MOST_CURVED_WALLS`, `pieces.ts`                           | `try` faults; the plain shape is drawn                              |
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
5. Have it reviewed by someone who did not make it, and record the verdict: `review`, then `verdict` ([model-review.md](model-review.md)). A later edit makes the review old.
6. `score <id>`, last: an edit of the shape, or a review that names another tree, makes the comparison old. `--dry-run` prints the same and writes nothing. The line ends in `draws the model`, or `draws the plain shape`, and why.
7. Run the tests: `npm run pipeline -- towers`, which checks every file here and records the pass, and `npm run test:pipeline -- pipeline/test/towers`, the other tower tests.
8. Run `npm run pipeline -- solids`: it makes the models whose files changed and keeps the rest ([lot-solids.md](lot-solids.md#what-is-kept)). The live lock has no house fronts, so `fronts` is not run. What makes the locked solids old is another shape, a file more or less, or a verdict or score that changes which shape is drawn; the words of a review do not ([lot-solids.md](lot-solids.md), "The gate, the content check and reuse"), and it does not matter whether the files are committed. `solids` prints a line for each file it does not draw, and how many are not reviewed.
9. Commit the files with `pipeline/sources.lock.json`. The code hash of the mini fixture's fronts covers the shape files here, and its solids name those fronts: run `npm run pipeline -- fronts --fixture`, `npm run pipeline -- solids --fixture`, then `npm run pipeline -- fixture --update-golden`, and commit what changed (only hashes, unless the mini's own tower did). Run `npx tsx scripts/tower-report.ts pipeline/sources.lock.json` and look on the map at each overlap marked `look`.
10. `npm run pipeline -- build`. Only the map runs: the artifact is in the map's key and not in the simulation's. Every invariant must pass, V43 included.
11. `npm run pipeline -- upload <version> --local`, then `npx tsx scripts/tower-views.ts <version> --out <dir> --only <lot>`, and look at the pictures.
12. The dataset version has changed: finish as [pipeline.md](pipeline.md) says ("Finishing a branch that changes the dataset", from step 3). The simulation has not, so `checks` does not run the three checks where their pass is recorded, and the verdicts stay as they are. It runs the towers' tests again, as `solids` has changed the lock since step 7; `upload` asks for their pass.

One agent can model two or three small buildings side by side, and one reviewer can judge eight by their packets.

## The landmarks

Sutro Tower, Salesforce Tower and the Transamerica Pyramid were models in code that the owner accepted, and their files began as copies of them. `pipeline/test/towers-landmarks.test.ts` holds what may not change:

- **Sutro Tower** keeps the model's shape, with one change the owner asked for (2026-12-25): the six arms past the top belt that hold the mast cables, where the model had one plain bar. Do not change it without asking the owner.
- **Salesforce Tower and the Transamerica Pyramid** are open to better models: the owner wants the first's ribs and the second's deeply set windows. The test holds only that each stands where it stood: its centre and its top within 0.5 m. A new one needs the owner's `draw` again. `"join": false` is only for a shape on one lot that the owner has reviewed, so drop it if the new one is cut or should be joined.

- All three stand where the LiDAR has them, and since the outlines do too ([outlines.md](outlines.md)), so does every other file. The tools show them on the points.
- Salesforce Tower's file replaces nothing: the transit centre (`4d399567`) stands partly on its lot and stays on the map. Sutro Tower's does not name `b2d8068d`, a shed on its lot and on 2719C011 that it has no shape for.

## The tests

- `towers-files-1` to `towers-files-8` hold every committed file: every solid is closed and has size, its shape is clean, cuts by lot, and keeps its height and outline on the coarser grids of the z13 and z12 tiles. The eight share the files out so that they run side by side; the checks are in `tower-files.ts`. The first to start makes the city's tables in this worktree's `pipeline/.cache/towers/`, and the others wait at the lock beside them. `towers-review` holds what follows from a review, the meshes of made shapes, and that every file has a comparison of the shape it holds. `npm run test:towers` runs these (4 to 5 minutes).
- `npm run pipeline -- towers` runs them too and records the pass on this machine, under a key of the towers, the code that checks them and the lock (`pipeline/steps/tower-checks.ts`); with a pass recorded it runs nothing. `checks <v>` runs it beside the three other checks, `upload` refuses a live version without that pass ([pipeline.md](pipeline.md), step 3), and it is the signoff step `test:towers`, for a change of the code that makes or checks a shape. Without the raw files the checks on the lots are left out, and no pass is recorded.
- `SFH_TOWERS_SAMPLE_FROM=<commit> npm run test:towers` checks the towers whose file is not as it was at that commit and 200 others (`tower-sample.ts`), and prints how many; `towers-review` still reads every file. The 200 are drawn by a hash of everything the tests read but the towers, so a rerun checks the same ones and a change of the code others. It is the signoff step `test:towers:sample`, for any other change. It records nothing, and `npm run pipeline -- towers` refuses to run (exit 2) while the variable is set.
- `npm run test:pipeline` runs the rest: `towers-comparison` (which shape is drawn), `towers-solids` (what each kind of solid comes to), `towers-far` (Sutro Tower's thin parts), `towers-landmarks`, `towers-join`, `towers-boundary`, `towers-items` with `-repeat`, `-sums`, `-kinds`, `-cut` and `-walls` (what a version 3 file comes to), `towers-readme` (every example of the README is read), `assayer-check` (the faults, one made shape each) and the other `assayer-*` tests of the tools.

## Known to be missing

`npx tsx scripts/tower-report.ts pipeline/sources.lock.json` tells which files keep the plain shape and why. What was said of a building is in its file: `rg -l '"verdict": "fix"' pipeline/towers` lists those to mend, and the same with `unsure` or `worse` the others. `"by": "owner"` marks the owner's own.

In dataset `2026-12-31-33121df4` 2,343 of the 2,369 files are drawn. The other 26 are no closer to the points than the plain shape and have no owner's `draw` in date; several are new since the outlines moved to the survey. The counts below are of the days they name.

**Buildings that are not towers.** Every building of 5,000 m³ or more (drawn height times footprint) with neither a house front nor a tower file was looked at on 2026-12-24: 1,624 of them, leaving out four gantry cranes and three on no lot. 1,604 have a file, and 1,600 of those are drawn: 1,517 are closer to the LiDAR than the boxes' shape, and the owner accepted the other 83. The rest:

- **The owner accepted 83 that were no closer than the plain shape** (`draw` by the owner, 2026-12-25). With the trees that their reviews name left out, 22 are closer now, West Portal station among them, and 61 are not. The form is right in the pictures, but trees that no review excuses, a freeway or bridge deck overhead, cranes or a neighbour's roof stand in the points, and the boxes' shape draws them as building: the California Academy of Sciences and the sheds under the freeway decks are among them.
- **Four that an agent had found right and that lost** have the owner's `draw` since 2026-12-30. Three are drawn by it, no closer than the plain shape: an open sand yard beside a warehouse (`4ca026ef`), the open yards of a zoo building (`b94732d6`) and a low building on lot 7083010 (`f48592ba`). The fourth, a shed at Fort Scott (`e7301746`), is closer now that the outlines stand at the survey.
- **Four were unfinished in the 2023 points** (`c1f88146`, `5e17f033`, `e7588e9d`, `a8095eae`). The plain shape draws a tower crane as a shaft on some.
- **Gone or not a building**: demolished or replaced since 2023, storage tanks, a tent, an open plaza under trees, the bridge tower.
- **`4112d5fc`** is mapped about 14 m off the building, past the 8 m limit as it was, from the footprint alone. The limit counts from the lots too now: look at it again. **Battery Chamberlin** (`adb6f2a1`) is 3.7 m tall, and no point under 4 m is measured.
- The 10,776 skipped buildings under 5,000 m³ keep the boxes' shape.

**Buildings a house front was guessed for.** That list left out every building with a front record. 1,736 of those of 5,000 m³ or more stand only on lots with no homes in the City's land use (Mission High School is one): schools, hospitals, offices, shops. 500 were looked at on 2026-12-25: the 410 on lots with school, civic or medical use, the 86 largest of the others, and Mission High School, the Mission Dolores Basilica, the building beside it and the old mission chapel, which is under the size but a landmark. 491 have a file and all are drawn: 468 are closer to the LiDAR than the plain shape, and the owner accepted the other 23. Of these and the rest:

- **The owner accepted 23 that were no closer** (`draw` by the owner, 2026-12-25). Six are closer now without their trees, and 17 are not: the form is right, and what costs them the comparison is mostly trees over the roof, or eaves whose underside is not measured. Lick-Wilmerding High School and the Sunset Branch Library are among them.
- **The Mission Neighborhood Health Center** (`427bb0ab`) is drawn since its two trees are left out: 0.471 against 0.477 m on its walls, 0.254 against 0.651 m on its roof. The owner's verdict is `fix`, which does not keep a model off: the points show the roof rising 2.4 m to a ridge, but the file has no parapet across the end, so the roof ends there in an open gable.
- **Seven are housing**, whatever the land use says, and keep their front. One is an open parking deck.
- **St. Ignatius College Preparatory** (`d5c51b54`) has no file: its mapped footprint is several parts that touch round a court, which `filled` (`check.ts`) did not see as enclosed. It does now, so the school can be modelled.
- The other 1,237 are still to do.

**The mapped footprint is wrong by more than 8 m.** Part of these buildings stands further out than a shape could go when the 8 m were from the footprint alone, so that part is cut short or left out. The file's `guesses` say where. The 8 m are from the lots too now, so a new model may reach further.

| lot     | building                        | what is missing                                                  |
| ------- | ------------------------------- | ---------------------------------------------------------------- |
| 3701065 | Dolby Laboratories              | the low block beside the tower, which goes on up to 20 m past it |
| 3732101 | 921 Howard Street               | the last 3 m of the podium                                       |
| 0277025 | Saint Francis Memorial Hospital | the east edge of the terrace podium                              |

**The tower's shape is right and no closer to the points.** This one is drawn because the owner accepted it (2026-12-22 and 23). It loses for a reason that is not in the shape.

| lot      | building | loses on | why                                                                                                       |
| -------- | -------- | -------- | --------------------------------------------------------------------------------------------------------- |
| 8719A009 | Verde    | walls    | it was still being built when the LiDAR was flown in 2023: the points show its crane and stop at floor 18 |

The owner also accepted Sutro Tower and Salesforce Tower, which lost while the points were moved to the mapped footprint, the Transamerica Pyramid, One Maritime Plaza, which lost by the trees on its podium, and 350 Bush Street (`d0ab9cb6`), whose mapped ground takes in walls of the Russ Building. All five are closer than the plain shape by now.

All 280 towers are drawn. Every building of 60 m or more has a file, but for one tower of the Bay Bridge (`b7712d6a`, lot 9900024), which `scripts/assay list` still names. It needs none: the bridge's own model stands for it (`BRIDGE_BUILDINGS` in `pipeline/lib/towers/bridges.ts`; [decks.md](decks.md), "Made models").
