# Hand-made towers

One file a building, `<first lot>_<building id>.json`, in the format `sfh-shape/2`. Each holds one shape, `shape`, which the map draws at every zoom: the building's masses and every real change in its surface. `pipeline/lib/towers/shape.ts` reads, checks and writes the files; `solids.ts` turns their solids into closed meshes. The writer (`formatShapeFile`) owns the files' form, so Prettier leaves them alone.

The design is the addendum "Hand-made towers" in `docs/superpowers/specs/2026-12-19-realistic-lot-meshes-design.html`. The pilot, its scripts and its pictures are in `docs/superpowers/design/2026-12-22-tower-shapes/`; its files hold a plain and a detailed shape, which the tools no longer read.

To model one tower, follow [The work order](#the-work-order).

## The file

```json
{
  "format": "sfh-shape/2",
  "bid": "8a0c28c7-f9c6-4ec2-ba97-5e4f675592ee",
  "lots": ["3719003", "3719450"],
  "name": { "text": "181 Fremont", "source": "https://en.wikipedia.org/wiki/181_Fremont" },
  "sources": ["LiDAR", "City aerial p2023_rgb8cm"],
  "guesses": [
    { "what": "how far the core stands back", "value": "5.5 m", "why": "the floors hide it" }
  ],
  "frame": { "crs": "EPSG:7131", "origin": [52815.284, 28415.071], "angle": 44.9 },
  "pastFootprintM": 8,
  "shape": { "solids": [{ "name": "tower", "box": [-18, -23, 0, 12, 15, 147] }] }
}
```

| key              | what it says                                                                                                                                                            |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bid`            | The building's id in the dataset.                                                                                                                                       |
| `lots`           | Every lot the building stands on, sorted. The first names the file, so it can differ from the lot a person would look up.                                               |
| `name`           | Optional. Only with an open source: Wikipedia, Wikidata, OpenStreetMap or a City record.                                                                                |
| `sources`        | What the shape was read from: the LiDAR, the City's aerial photos, openly licensed photos. Never Google Earth, Google Maps or Street View.                              |
| `guesses`        | Everything drawn that no source settles: `what`, the `value` drawn, and `why` nothing settles it. An empty list says there is none.                                     |
| `frame`          | Metres. `origin` is a point of EPSG:7131, and +x is `angle` degrees anticlockwise of its east, turned so that most walls run along x or y. z is above the lot's ground. |
| `pastFootprintM` | How far the shape passes the mapped footprint. `score` measures and writes it.                                                                                          |
| `replaces`       | Optional. Other buildings the model stands in for: `[{ "bid": "...", "alsoOn": ["<lot>"] }]`. `alsoOn` lists the lots such a building has outside `lots`.               |
| `outside`        | Optional. Parts that have to stand over 2 m past the building's lots and footprint, up to 8 m: `[{ "part": "<solid's name>", "why": "..." }]`. Not in the file's hash.  |
| `accepted`       | Optional, for a landmark: who accepted it and when. It is drawn whatever its scores, and may have `"join": false`.                                                      |
| `join`           | Optional, only `false`: the solids are drawn as they are, not joined into one. Only for an accepted landmark on one lot.                                                |
| `shape`          | The building: its `solids` (see Solids).                                                                                                                                |
| `scores`         | Written by `score`, never by hand (see The scores). Left out of the file's hash.                                                                                        |

## Solids

A shape is a list of solids, each with a `name`. They are joined later, so they may overlap freely: start a roof box at the roof or below it. Nothing can be cut away: use `holes` for a courtyard, or build round the void.

**`levels`** is a stack from the bottom up. A level has a height `z` and, when its outline is new, an `outline` (corners, anticlockwise from above) or a `rect` (`[x0, y0, x1, y1]`), with `holes` if any.

- Upright wall: the next level has only a `z`. The outline and its holes carry on.
- Slope: the next level is higher and has its own outline with the same number of corners in the same order; corner 1 joins corner 1. Holes are repeated too.
- Ledge: close the wall below with its own `z`, then give a level at the same `z` with another outline, of any number of corners. Where the two outlines share a side, give it the same numbers. A ledge about a hundredth of a millimetre wide is refused (`its ledge at 12 m is too thin to close`).

```json
{
  "name": "tower",
  "levels": [
    { "z": 0, "rect": [-20, -15, 20, 15] },
    { "z": 90 },
    { "z": 90, "rect": [-16, -15, 16, 15] },
    { "z": 130, "rect": [-12, -12, 12, 12] }
  ]
}
```

A gable or a hip is a slope up to a strip about 0.1 m wide.

**`curved`**, beside `levels`, marks walls that are round in the building, so that their faces can be shaded as one surface. `true` marks every side wall, those of holes too. A list of pairs marks parts of the outline: `[[4, 10]]` is the walls from corner 4 on to corner 10, counted from 0, and a pair may run past the last corner to the first. Pairs count the corners of every outline the solid has, so the file is refused when its outlines differ in how many they have: split such a solid. Where the count stays the same, keep the numbering the same too. A shape may have 253 curved walls at most: a `true` is one, and so is each pair. `check` faults more, and `solids` draws today's shape.

**`box`** is `[x0, y0, z0, x1, y1, z1]`.

**`bar`** is a square beam between two points: `{ "name": "brace", "bar": { "from": [x, y, z], "to": [x, y, z], "width": 1.2 } }`, `width` across each way, its ends cut square to it. Two of its sides are upright planes; on a bar that stands nearly upright, two of them face x.

## The landmarks

Sutro Tower, Salesforce Tower and the Transamerica Pyramid were models in code that the owner accepted, and their files began as copies of them. `pipeline/test/towers-landmarks.test.ts` holds what may not change:

- **Sutro Tower** keeps the model's shape, with one change the owner asked for (2026-12-25): the six arms past the top belt that hold the mast cables, where the model had one plain bar. Do not change it without asking the owner.
- **Salesforce Tower and the Transamerica Pyramid** are open to better models: the owner wants the first's ribs and the second's deeply set windows. The test holds only that each stands where it stood: its centre and its top within 0.5 m. A new model keeps `accepted`: it stands up to 2 m off the footprint the points are moved to, so the contest with today's shape is not a fair one. `"join": false` is only for a shape on one lot, so drop it if the new one is cut or should be joined.

- All three stand where the LiDAR has them; other files stand on the mapped footprint, which the tools move the points onto. So `score` and `look` show these three 0.7 to 2 m off the points. That is the building's LiDAR shift, not a fault in the shape.
- Salesforce Tower's file replaces nothing: the transit centre (`4d399567`) stands partly on its lot and stays on the map. Sutro Tower's does not name `b2d8068d`, a shed on its lot and on 2719C011 that it has no shape for.

## The tools

`npm run pipeline -- towers <command> <lot or building id>`. They need `uv` and the raw files the lock names (`npm run pipeline -- fetch --restore`). LiDAR points not in the shared cache are downloaded into it. The first command after the sources change reads the city, about a minute; after that each takes seconds. Before several people or agents start at once, run one command and let it finish: it installs the Python environment and reads the city, and two first installs side by side can fail, and the read takes about 5 GB, while other runs wait for it. After that twenty at once are safe, each with its own `--work`: a run takes 0.6 to 1.6 GB, twenty about 13 GB, and a file they share is put in place whole.

A lot is any lot the building stands on. When a lot has two towers (40 m or more, or with a file here), the command names them and stops: give the building's id. Pictures and working files go to `pipeline/.cache/towers/<building id>/`, or the folder `--work <dir>` names; open the pictures and look at them.

| command                                          | gives                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `list [--json]`                                  | the towers still to model, tallest first: building id, height, footprint area, today's triangles, lots. These are the buildings of 60 m or more, and those of 40 m or more that the boxes cut into slabs, that no file here draws or replaces, less `NOT_TOWERS` in `pipeline/steps/towers.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `list <lot>`                                     | the buildings on a lot, each with its height, its lots and its file, or `no file`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `profile <lot> [--step 6]`                       | plan area, x and y extents by height, steps, roof heights, neighbours                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `walls <lot> <z0> <z1> [--turn deg] [--tol 0.5]` | the lines the wall points gather on between two heights (positions to use directly), and the LiDAR outline halfway. `--turn` for walls not along the axes; `--all` keeps the points well inside too                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `photo <lot> [--year 2023 2025] [--margin 12]`   | the City's aerial from above, the footprint in green                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `new <lot>`                                      | a file to start from, with the frame. Never writes over one                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `check <lot>`                                    | open solids, solids of 0.01 m³ or less, places where the clean-up moves or doubles a face, walls lit another way than they face ([what `check` covers](../../docs/dev/towers.md#what-check-covers)), a building another file draws or replaces too (a `FAULT`), outlines that cross themselves, twisted slopes, parts over 2 m past the building's lots and footprint that `outside` does not name (a `FAULT`), corners past the footprint and the furthest, a top the far zooms lose (a `FAULT`), a roof over a court in the footprint (a `note`: nothing else asks whether the court is open), solids thinner than 0.3 m, triangles once cleaned against the limit (25,000; over is a `FAULT`), over 253 curved walls (a `FAULT`) and the fewest its faces need. Exits 1 on a `FAULT`; a `note` is to read |
| `score <lot> [--dry-run]`                        | today's shape and the file's on the same points, then where the file's is wrong; writes the scores into the file, or nothing with `--dry-run`. Several lots, `--all` or `--stale` (only files changed since they were scored) give a line a tower                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `look <lot> [slices\|sides\|roof\|3d]`           | the pictures, with or without a file. `slices`: points and outline at the heights in `--z 5 40 90`. `sides`: two elevations. `roof`: heights from above, and LiDAR minus model; `--above 100` spends the colours on the top. `3d`: points, today, model                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

One building, one file. A building with a file of its own may not be in another's `replaces`, nor may two files replace the same one: `check` faults both files, `score` refuses them and `solids` stops.

For a file that `replaces` other buildings, the tools count their ground as part of the footprint, not as neighbours, and their shapes as part of `today`.

Never change the frame `new` writes: +x, -x, +y and -y name the sides, and each picture has a north arrow. Points count within 1 m of the mapped footprint or of the file's outline, less the neighbours' ground (the others are grey in the slices). So where the footprint is wrong, draw the walls where the points stand and score again: the points there then count, for today's shape too.

## The scores

`score` keeps in the file, all measured on the same points:

- `today`, `model`: the wall and the roof error in metres, and the triangles. `points` is how many points there were.
- `pastFootprintM`: the furthest the shape passes the mapped footprint, at a corner or anywhere along an edge (to 1 cm); a court the footprint encloses counts as inside it. Also written to the file's own key. When the shape passes its lots and footprint together by over 8 m, nothing is written.
- `pastSupportM`: whether points stand by the walls that are over 1 m past the footprint and over 4 m up. Each metre of such a wall is taken at the 10 m of height where the points are nearest, or at its top edge when points draw an edge within 1 m of it, as on glass. The mean distance to a point is averaged over the walls, and an invented one near the tower's own height mostly reads over 1. Here every point counts, unlike in the errors: those on a neighbour's ground, and those the survey calls noise. But a point has to stand by a step in the heights, so a neighbour's flat roof bears out no wall drawn through its block. A blind wall against a taller neighbour has no such step. It is taken at its top edge when the neighbour's wall goes on up from there for 10 m, and points of a roof at the edge's height run from the footprint out to it without a gap over 0.35 m, over no more than 1.5 m, whoever that ground is mapped to: further out the roof may be a neighbour's. An invented wall beside real edges can still pass, and a low one, no higher than what stands there, often does: look at the pictures. Null when no wall stands so far out.
- `pastSilentShare`: the share of those walls, 0 to 1, with no point within 1 m. It decides nothing. High with a low `pastSupportM`, the walls are right where they were seen, mostly near the top, and the LiDAR says nothing of the rest: look at the photos.
- `hashes`: of the shape file, of today's meshes and of what decides the points (the survey, the building's ground and shift, the footprint, the neighbours and `SCORE_RULES`). When one no longer matches, the scores are old: `score --stale` finds and scores those files. The hashes do not see the code, so raise `SCORE_RULES` in `pipeline/lib/towers/scores.ts` when a change to it can change a score: the mesh a file makes (`solids.ts`, `join.ts`), the point set or a measure (`sfh_towers`, `pastFootprint` in `check.ts`). Two tests on made shapes fail when it was forgotten.

A building with eaves under 4 m has no wall error, since lower points are not counted: `wallM` is null for both shapes, and the roofs alone decide. A roof error that no point measures is not written, and neither are the scores of a file that changed while it was measured. Of several towers, each that fails is named, the rest go on, and the command exits 1.

The filter that drops stray points also drops real points on a wall in a narrow court, where few beams reach. It drops them for every shape alike, so the contest is fair, but such a wall can be right and read as silent.

`drawnVersions` decides from them. The model is drawn, at every zoom, when both its errors are lower than today's; a tie is not lower. With no wall error, the roofs decide. Otherwise today's shape stays. An accepted landmark is drawn whatever its scores.

## Cut by lot

The map colours, hides and picks buildings by lot, so `pipeline/lib/towers/pieces.ts` makes a shape into one closed piece a lot on the tile grid (steps of 0.118 m, heights to 0.1 m). A shape on one lot is not cut. On several, the cut follows the lines between them, and ground outside all of them goes to the nearest.

`modelBuilding` checks first. When the shape fails, today's stays on every lot. The reasons, in order: `curved` (over 253 curved walls, the most a mesh keeps apart), `score`, `triangles`, `past` (over 8 m past its lots and footprint), `support` (`pastSupportM` over 1), `open`, `cut`, and `sum` (the pieces' volumes miss the whole's by over 0.1%; a part lost to rounding under that is in `leftOut`). An accepted landmark skips `score` and `support`. A file that throws is `failed`, with its message. V43 fails the build on every reason but `score` and `support`. The limits are `TOWERS` in `pipeline/solids-config.ts`.

A wall or band keeps the direction it was drawn with, and so its light, whatever rounding does to its corners. Relief shallower than a grid step may still lose its depth, and a strip under one wide may lie at a slant. A curved wall is blended piece by piece, so a cut through one would show as a crease; none of the files here has that.

## Into the map

Run `npm run pipeline -- fronts`, then `npm run pipeline -- solids`: a building that a file here draws or replaces has no house front, and `solids` stops while the locked fronts have a record of one. `solids` draws every file here ([docs/dev/lot-solids.md](../../docs/dev/lot-solids.md), Hand-made towers). It stops, naming each file at fault, when a building or a replaced one is not in the data, the lots differ from the data's, or the scores are old. The scores' `today` is the shape without the model, before and after the tower is on the map. Then `npx tsx scripts/tower-report.ts pipeline/sources.lock.json` says what became of each: look on the map at every overlap it marks `look`.

The shape files are in the code hashes of both: after a change to one `build` warns until `fronts` and `solids` have run again. Commit first, then run them. This README is not in it.

## The work order

For one modelling agent on one tower. The conductor gives the building id and its lots, has a second agent look at the result, and commits.

**Read** this file, and `3719003_8a0c28c7-f9c6-4ec2-ba97-5e4f675592ee.json` (181 Fremont) as the example.

**Your files** are the tower's one JSON file here, and one work folder, `pipeline/.cache/towers/<building id>/`, named with `--work` in every command. Give the tools the building id, not a lot. You run no `git`, change no tool, edit no other file and start no command in the background. Your scripts stay in your work folder. Score only your own building, by its id: `--stale` and `--all` write into the files others are working on. A fault in a tool is reported, not worked round.

**Sources.** Measures come from the LiDAR; photos only say what a form is.

- The City's aerials, through `towers photo`.
- Openly licensed photos: public domain, CC0, CC BY or CC BY-SA. Each goes in `sources` with its page, author and licence.
- No Google Earth, Google Maps or Street View, and no photo without an open licence.

**What matters.** The one shape is seen from zoom 12 to zoom 20. Its big forms come first: the masses, open floors, setbacks, tapers, the crown. Relief comes after, from about 0.3 m deep: ribs, piers, bays, fins, balconies, deeply set windows. Leave out what is shallower.

**What to look for first.** The LiDAR is from 2023. Compare it with the 2025 aerial: scaffolding, a crane or a building half built then, an addition or a demolition since. Model the finished building, and say in `guesses` what the points do not show.

**The steps**

1. `profile`, `photo`, `look`. Open the pictures: the slices, sides, roof and photo.
2. Decide what was designed: the masses, straight walls, setbacks, tapers and crown. Then `walls` in a band of heights inside each mass, away from its setbacks.
3. `new`, then write the big forms (a short script in your work folder that writes the file is fine). `check`, `score --dry-run`, `look`.
4. Fix what the score names and the pictures show, the biggest first. Add the relief when the big forms are right.
5. Stop after about 6 rounds of `check`, `score --dry-run` and `look`, or sooner when what is left is noise.
6. `score`, last: any later edit makes the scores old.

**The bar**

- The shape beats today's on wall error and on roof error. Aim for walls within 0.3 m on each side. Never add a corner only to win score.
- `check` has no `FAULT`: solids closed, 25,000 triangles at most, no part over 2 m past the lots and footprint. Where the map is wrong and a part has to stand further out, up to 8 m, name it in `outside` and say why.
- The last line of `score` says `draws the model`. Where it says `draws today's shape`, it names each reason: `score` (an error is no lower), `triangles` or `support` (no points where a wall stands past the footprint). `check` does not look at support.
- Every guess is in `guesses`. `name` is given only with an open source.
- When the shape cannot meet the bar, leave the file at its best and say so: today's shape then stays on the map.

**Report** the score lines and the triangles, the rounds, the guesses, what was left out, what still looks wrong, and every neighbour the tower stands in by over 5 m² as far as the pictures show it.

## Style

- Decide what was designed first: how many masses, straight walls, square corners, true setbacks, real taper. Mirrored numbers where the building is symmetric.
- The shape has every change in the surface that the LiDAR can place, about 0.3 m deep or more: bays, piers, fins, balconies, recesses, parapets, setbacks, bracing, open floors, spires. Never relief the points do not show.
- Never add a corner only to win score, and no slivers under 0.3 m, spikes or ragged edges.
- Never bend or move a real form to pass a rule or to save triangles. When a shape is over the limit, leave out the shallowest relief, evenly over the whole building. When a true wall fails a check, leave it where the points are and report it.
- Leave out what is flat (glazing, window grids, joints, colour) and what is not the building (trees, cranes, window-washing rigs and their rails, thin aerials).
- Roof plant is plain boxes, where it is over about 3 m tall and clearly visible from the air.
- Two faces are either flush, on the same numbers, or clearly apart (0.1 m). A gap or an overlap of a few centimetres leaves slivers when the solids are joined, and one of a millimetre can fold a face over: `check` faults that.
- Sizes come from the LiDAR. Tall roofs lean in the aerial photos: read form from them, not positions.

## Buildings that are not towers

Museums, schools, halls, piers and warehouses are modelled in the same files with the same tools and the same bar, at less detail. Where this section and the rest differ, this one wins for a building under 40 m that people do not know by its crown.

- **The outline** as designed: straight walls, wings, courts, the walls within about 0.3 m of the points.
- **Every roof level and the true roof form**: gable, hip, sawtooth, vault, dome, monitor, a parapet over 0.6 m. The roof is most of what is seen of a low building. A sawtooth is a slope to a strip along one side, a vault four to six steps, a dome three to five rings of 12 to 16 corners marked `curved`.
- **Relief from about 0.6 m** deep, wide enough to see from across the street: porticos, recessed entrances, big canopies. No fins, window grids or railings.
- **Roof plant** over 2 m tall and 3 m wide, as boxes; many small units are one or a few.
- **100 to 800 triangles** as a rule, about 3,000 for a landmark.
- **About three rounds** of `check`, `score --dry-run` and `look`, five at most.
- **No file** for a crane, ship, bridge, tent, or a building gone in the 2025 aerial, nor for one unfinished in the 2023 points whose finished height nothing gives.

Trees beside a low building count as wall points, and under an open canopy or in a court they can make the right shape lose to a solid block. Leave the honest shape and say so: only the owner accepts a file that loses.

One agent can model two or three small buildings side by side, and one reviewer can judge eight from their pictures.

## Reading the score

- Wall and roof errors are the mean distance in metres from the points to the shape, each point's capped at 5 m. Both have to beat today's for the shape to be drawn. `no points` means nothing measured it: it is not a good score.
- `surface >1.5 m from points`, when it is high for a model: a wall or roof you made up, or a blind wall against a neighbour.
- Trust the wall offsets by side: aim for under 0.3 m.
- `area err` is the cells where the LiDAR's plan and the shape's disagree, averaged over height. It never reaches zero, since the LiDAR's plan holds the points' scatter and the street's clutter, and it marks down a shape that shows open floors and balconies. It is not used to choose: do not swell the walls to chase it.
- Glass is hard: beams go through it and hit floors inside, or bounce and leave stray points outside. An EXTRA patch where the walls plainly stand in the slices is a hole in the LiDAR, not a fault of yours. So are thin MISSING patches along a wall near the street (trees, cars, canopies).
- `outside` is the shape's mean plan area on ground where points do not count: a neighbour's.
- Tall roofs lean away from their foot in the photo.

The first half of the tools is `pipeline/steps/towers.ts` (the building, the meshes, `check`), the second a Python project, `pipeline/lidar-raster/towers/` (the points, the measures, the pictures), with its own lock so the pipeline's other Python keeps its. Between them is `<work>/request.json`, described at `TowerRequest`.

`pipeline/test/towers-command.test.ts` holds the tools' tests. The faults of a shape are in `pipeline/lib/towers/check.ts` and `faults.ts`, for `check` and the tests alike. `pipeline/test/towers-solids.test.ts` checks that every solid of every file here is closed and has size, and `towers-files-1` to `towers-files-8` that every shape is clean, cuts by lot, and keeps its height and outline on the coarser grids of the z13 and z12 tiles (steps of 0.24 m and 0.47 m). The eight share the files out so that they run side by side; the checks are in `tower-files.ts`. The first to start makes the city's tables in this worktree's `pipeline/.cache/towers/`, and the others wait at the lock beside them. A lock whose process has died is taken away by the next that asks. `towers-far.test.ts` holds Sutro Tower's thin parts. `npm run test:towers` runs `towers-files-*`, `towers-scores` and `towers-command`; `npm run test:pipeline` runs the others.
