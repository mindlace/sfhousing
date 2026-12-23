# Hand-made towers

One file a building, `<first lot>_<building id>.json`, in the format `sfh-shape/1`. Each holds two shapes: `plain`, the building's masses, and `detailed`, every real change in its surface. `pipeline/lib/towers/shape.ts` reads, checks and writes the files; `solids.ts` turns their solids into closed meshes. The writer (`formatShapeFile`) owns the files' form, so Prettier leaves them alone.

The design is the addendum "Hand-made towers" in `docs/superpowers/specs/2026-12-19-realistic-lot-meshes-design.html`. The pilot, its scripts and its pictures are in `docs/superpowers/design/2026-12-22-tower-shapes/`.

## The file

```json
{
  "format": "sfh-shape/1",
  "bid": "8a0c28c7-f9c6-4ec2-ba97-5e4f675592ee",
  "lots": ["3719003", "3719450"],
  "name": { "text": "181 Fremont", "source": "https://en.wikipedia.org/wiki/181_Fremont" },
  "sources": ["LiDAR", "City aerial p2023_rgb8cm"],
  "guesses": [
    { "what": "how far the core stands back", "value": "5.5 m", "why": "the floors hide it" }
  ],
  "frame": { "crs": "EPSG:7131", "origin": [52815.284, 28415.071], "angle": 44.9 },
  "pastFootprintM": 8,
  "plain": { "solids": [{ "name": "tower", "box": [-18, -23, 0, 12, 15, 147] }] },
  "detailed": { "solids": [{ "name": "tower", "box": [-18, -23, 0, 12, 15, 147] }] }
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
| `pastFootprintM` | How far the shapes pass the mapped footprint, 0 to 8. `score` measures and writes it.                                                                                   |
| `replaces`       | Optional. Other buildings the model stands in for: `[{ "bid": "...", "alsoOn": ["<lot>"] }]`. `alsoOn` lists the lots such a building has outside `lots`.               |
| `accepted`       | Optional, for a landmark: who accepted it and when. It allows `"detailed": null` (the plain shape is drawn near too) and `"join": false`.                               |
| `join`           | Optional, only `false`: the solids are drawn as they are, not joined into one. Only for an accepted landmark on one lot.                                                |
| `scores`         | Written by `score`, never by hand (see The scores). Left out of the file's hash.                                                                                        |

## Solids

A shape is a list of solids, each with a `name`. They are joined later, so they may overlap freely: start a roof box at the roof or below it. Nothing can be cut away: use `holes` for a courtyard, or build round the void.

**`levels`** is a stack from the bottom up. A level has a height `z` and, when its outline is new, an `outline` (corners, anticlockwise from above) or a `rect` (`[x0, y0, x1, y1]`), with `holes` if any.

- Upright wall: the next level has only a `z`. The outline and its holes carry on.
- Slope: the next level is higher and has its own outline with the same number of corners in the same order; corner 1 joins corner 1. Holes are repeated too.
- Ledge: close the wall below with its own `z`, then give a level at the same `z` with another outline, of any number of corners.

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

**`curved`**, beside `levels`, marks walls that are round in the building, so that their faces can be shaded as one surface. `true` marks every side wall, those of holes too. A list of pairs marks parts of the outline: `[[4, 10]]` is the walls from corner 4 on to corner 10, counted from 0, and a pair may run past the last corner to the first. Pairs count the corners of every outline the solid has, so the file is refused when its outlines differ in how many they have: split such a solid. Where the count stays the same, keep the numbering the same too.

**`box`** is `[x0, y0, z0, x1, y1, z1]`.

**`bar`** is a square beam between two points: `{ "from": [x, y, z], "to": [x, y, z], "width": 1.2 }`, `width` across each way, its ends cut square to it. Two of its sides are upright planes; on a bar that stands nearly upright, two of them face x.

## The landmarks

Sutro Tower, Salesforce Tower and the Transamerica Pyramid were models in code that the owner accepted. Their files hold the same shapes, one each: every corner is one of the model's, within 0.7 mm on Sutro Tower's beams and to the millimetre elsewhere. `pipeline/test/towers-landmarks.test.ts` holds the files to those corners. Do not improve them without asking the owner.

- They stand where the LiDAR has them; other files stand on the mapped footprint, which the tools move the points onto. So `score` and `look` show these three 0.7 to 2 m off the points. That is the building's LiDAR shift, not a fault in the shape.
- Salesforce Tower's file replaces nothing: the transit centre (`4d399567`) stands partly on its lot and stays on the map. Sutro Tower's does not name `b2d8068d`, a shed on its lot and on 2719C011 that it has no shape for.

## The tools

`npm run pipeline -- towers <command> <lot or building id>`. They need `uv` and the raw files the lock names (`npm run pipeline -- fetch --restore`). LiDAR points not in the shared cache are downloaded into it. The first command after the sources change reads the city, about a minute; after that each takes seconds. Before several people or agents start at once, run one command and let it finish: it installs the Python environment and reads the city, and two first installs side by side can fail.

A lot is any lot the building stands on. When a lot has two towers (40 m or more, or with a file here), the command names them and stops: give the building's id. Pictures and working files go to `pipeline/.cache/towers/<building id>/`, or the folder `--work <dir>` names; open the pictures and look at them.

| command                                                  | gives                                                                                                                                                                                                                                                                                                                              |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list [<lot>]`                                           | every file here, or the buildings on a lot                                                                                                                                                                                                                                                                                         |
| `profile <lot> [--step 6]`                               | plan area, x and y extents by height, steps, roof heights, neighbours                                                                                                                                                                                                                                                              |
| `walls <lot> <z0> <z1> [--turn deg] [--tol 0.5]`         | the lines the wall points gather on between two heights (positions to use directly), and the LiDAR outline halfway. `--turn` for walls not along the axes; `--all` keeps the points well inside too                                                                                                                                |
| `photo <lot> [--year 2023 2025] [--margin 12]`           | the City's aerial from above, the footprint in green                                                                                                                                                                                                                                                                               |
| `new <lot>`                                              | a file to start from, with the frame. Never writes over one                                                                                                                                                                                                                                                                        |
| `check <lot>`                                            | open solids, outlines that cross themselves, twisted slopes, corners past the footprint and the furthest, solids thinner than 0.3 m, triangles once cleaned against the limits (1,500 plain, 1,346 for Sutro Tower's, 25,000 detailed; over is a `FAULT`) and the fewest its faces need. Exits 1 on a `FAULT`; a `note` is to read |
| `score <lot> [--dry-run] [--version plain]`              | today's shape and both of the file's on the same points, then where the detailed one (or the plain one) is wrong; writes the scores into the file, or nothing with `--dry-run`. Several lots, `--all` or `--stale` (only files changed since they were scored) give a line a tower                                                 |
| `look <lot> [slices\|sides\|roof\|3d] [--version plain]` | the pictures, with or without a file. `slices`: points and outline at the heights in `--z 5 40 90`. `sides`: two elevations. `roof`: heights from above, and LiDAR minus model; `--above 100` spends the colours on the top. `3d`: points, today, plain, detailed                                                                  |

The order of work:

1. `profile`, `photo`, `look`. Read the slices, sides, roof and photo.
2. Decide what was designed, then `walls` in a band of heights inside each mass, away from its setbacks.
3. `new`, edit the file (a short script that writes it is fine), `check`, `score --dry-run`, `look`.
4. Fix what the score names, the biggest first. Stop after about four rounds, or when what is left is noise.
5. `score`, last: any later edit makes the scores old.

For a file that `replaces` other buildings, the tools count their ground as part of the footprint, not as neighbours, and their shapes as part of `today`.

Never change the frame `new` writes: +x, -x, +y and -y name the sides, and each picture has a north arrow. Points count within 1 m of the mapped footprint or of either shape's outline, less the neighbours' ground (the others are grey in the slices). So where the footprint is wrong, draw the walls where the points stand and score again: the points there then count, for today's shape too.

## The scores

`score` keeps in the file, all measured on the same points:

- `today`, `plain`, `detailed`: the wall and the roof error in metres, and the triangles. `points` is how many points there were.
- `pastFootprintM`: the furthest either shape passes the mapped footprint, at a corner or anywhere along an edge (to 1 cm), also written to the file's own key. Over 8 m, nothing is written.
- `pastSupportM`: whether points stand by the walls that are over 1 m past the footprint and over 4 m up. Each metre of such a wall is taken at the 10 m of height where the points are nearest, and the mean distance to a point is averaged over the walls. An invented wall has no points at any height, so it reads over 1. Null when no wall stands so far out.
- `pastSilentShare`: the share of those walls, 0 to 1, with no point within 1 m. It decides nothing. High with a low `pastSupportM`, the walls are right where they were seen, mostly near the top, and the LiDAR says nothing of the rest: look at the photos. Both figures are those of the worse of the two shapes.
- `hashes`: of the shape file, of today's meshes and of what decides the points (the survey, the building's ground and shift, the footprint, the neighbours and `SCORE_RULES`). When one no longer matches, the scores are old: `score --stale` finds and scores those files. The hashes do not see the code, so raise `SCORE_RULES` in `pipeline/lib/towers/scores.ts` when a change to it can change a score: the mesh a file makes (`solids.ts`, `join.ts`), the point set or a measure (`sfh_towers`, `pastFootprint` in `check.ts`). Two tests on made shapes fail when it was forgotten.

An error that no point measures is not written, and neither are the scores of a file that changed while it was measured. Of several towers, each that fails is named, the rest go on, and the command exits 1.

The filter that drops stray points also drops real points on a wall in a narrow court, where few beams reach. It drops them for every shape alike, so the contest is fair, but such a wall can be right and read as silent.

`drawnVersions` decides from them. A shape is drawn when both its errors are lower than today's; a tie is not lower. If the plain one is not, today's shape stays at every zoom; if only the detailed one is not, the plain one is drawn near too. An accepted landmark is drawn whatever its scores.

## Cut by lot

The map colours, hides and picks buildings by lot, so `pipeline/lib/towers/pieces.ts` makes a shape into one closed piece a lot on the tile grid (steps of 0.118 m, heights to 0.1 m). A shape on one lot is not cut. On several, the cut follows the lines between them, and ground outside all of them goes to the nearest.

`modelBuilding` checks first. When the plain shape fails, today's shape stays on every lot; when only the detailed one does, the plain one is drawn near too. The reasons, in order: `score`, `triangles`, `past`, `support` (`pastSupportM` over 1), `open`, `cut`, and `sum` (the pieces' volumes miss the whole's by over 0.1%; a part lost to rounding under that is in `leftOut`). An accepted landmark skips `score` and `support`. The limits are `TOWERS` in `pipeline/solids-config.ts`.

A wall or band keeps the direction it was drawn with, and so its light, whatever rounding does to its corners. Relief shallower than a grid step may still lose its depth, and a strip under one wide may lie at a slant. A curved wall is blended piece by piece, so a cut through one would show as a crease; none of the files here has that.

## Into the map

`npm run pipeline -- solids` draws every file here ([docs/dev/lot-solids.md](../../docs/dev/lot-solids.md), Hand-made towers). It stops, naming each file at fault, when a building or a replaced one is not in the data, the lots differ from the data's, or the scores are old. The scores' `today` is the shape without the model, before and after the tower is on the map. Then `npx tsx scripts/tower-report.ts pipeline/sources.lock.json` says what became of each: look on the map at every overlap it marks `look`.

The shape files are in the solids code hash: after a change to one `build` warns until `solids` has run again. Commit first, then run it. This README is not in it.

## Style

- Decide what was designed first: how many masses, straight walls, square corners, true setbacks, real taper. Mirrored numbers where the building is symmetric.
- `detailed` has every change in the surface that the LiDAR can place, about 0.3 m deep or more: bays, piers, fins, balconies, recesses, parapets, setbacks, bracing, open floors, spires. Never relief the points do not show.
- Never add a corner only to win score, and no slivers under 0.3 m, spikes or ragged edges.
- Leave out what is flat (glazing, window grids, joints, colour) and what is not the building (trees, cranes, window-washing rigs and their rails, thin aerials).
- Roof plant is plain boxes, where it is over about 3 m tall and clearly visible from the air.
- Two faces are either flush, on the same numbers, or clearly apart. A gap or an overlap of a few centimetres leaves slivers when the solids are joined.
- Sizes come from the LiDAR. Tall roofs lean in the aerial photos: read form from them, not positions.

## Reading the score

- Wall and roof errors are the mean distance in metres from the points to the shape, each point's capped at 5 m. Both have to beat today's for a shape to be drawn. `no points` means nothing measured it: it is not a good score.
- `surface >1.5 m from points`, when it is high for a model: a wall or roof you made up, or a blind wall against a neighbour.
- Trust the wall offsets by side: aim for under 0.3 m.
- `area err` is the cells where the LiDAR's plan and the shape's disagree, averaged over height. It never reaches zero, since the LiDAR's plan holds the points' scatter and the street's clutter, and it marks down a shape that shows open floors and balconies. It is not used to choose: do not swell the walls to chase it.
- Glass is hard: beams go through it and hit floors inside, or bounce and leave stray points outside. An EXTRA patch where the walls plainly stand in the slices is a hole in the LiDAR, not a fault of yours. So are thin MISSING patches along a wall near the street (trees, cars, canopies).
- `outside` is the shape's mean plan area on ground where points do not count: a neighbour's.
- Tall roofs lean away from their foot in the photo.

The first half of the tools is `pipeline/steps/towers.ts` (the building, the meshes, `check`), the second a Python project, `pipeline/lidar-raster/towers/` (the points, the measures, the pictures), with its own lock so the pipeline's other Python keeps its. Between them is `<work>/request.json`, described at `TowerRequest`.

`pipeline/test/towers-command.test.ts` holds the tools' tests. `pipeline/test/towers-solids.test.ts` checks that every solid of every file here is closed and has size, and `pipeline/test/towers-far.test.ts` that every plain shape keeps its height and outline on the coarser grids of the z13 and z12 tiles (steps of 0.24 m and 0.47 m).
