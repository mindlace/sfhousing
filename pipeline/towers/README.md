# Hand-made towers

One file a building, `<first lot>_<building id>.json`. It says what was built, in solids: the building's masses and every real change in its surface. The map draws that shape at every zoom in place of the one made from the LiDAR. That is, when it is closer to the scan's points than that shape is, and a reviewer does not find it worse.

This page is for whoever models a building. How a shape gets on to the map, what decides whether it is drawn, and every limit are in [docs/dev/towers.md](../../docs/dev/towers.md); how the tools work is in [docs/dev/assayer.md](../../docs/dev/assayer.md).

## The work order

You model one building, whose id you are given. Someone who did not make the model [reviews it](../../docs/dev/model-review.md), and someone else commits it. A model whose verdict is `fix` comes back to you with what is wrong: mend that, by the same steps.

**Your files** are the building's one JSON file here and its work folder, `pipeline/.cache/towers/<building id>/`. You run no `git`, change no tool, edit no other file and start nothing in the background. Score your own building only, by its id: `score --stale` and `score --all` write into files others work on. Report a fault in a tool; do not work round it. A script of your own goes into the building's work folder too, where `sheet.png` is, never into a folder that others use: they write scripts of the same name.

**The tools** are the commands of `scripts/assay`. All of them take the building's id. A lot works too, unless two towers stand on it. `scripts/assay --help` tells every option. Others may use the tools at the same time: the jobs wait their turn, and a command that waits for long says so.

| command                             | gives                                                                                               |
| ----------------------------------- | --------------------------------------------------------------------------------------------------- |
| `scripts/assay profile <id>`        | plan area and extents by height, the steps, the roofs' heights, the neighbours                      |
| `scripts/assay photo <id>`          | the City's photos of 2023 and 2025 from above, the footprint in green                               |
| `scripts/assay review <id>`         | for others, not for your own model: a folder to judge it by ([how](../../docs/dev/model-review.md)) |
| `scripts/assay look <id> slices`    | the points in plan at some heights. Also `sides`, `roof` and `3d`                                   |
| `scripts/assay walls <id> 20 60`    | the lines that the wall points gather on between two heights, to use as positions                   |
| `scripts/assay new <id>`            | a file to start from, with its frame, and the building's space. Never writes over one               |
| `scripts/assay try <id>`            | one round: what is wrong with the file and how it stands against the points                         |
| `scripts/assay ask <id> height 0 0` | one question to the points, answered in one line                                                    |
| `scripts/assay score <id>`          | the errors of today's shape and of the file's, written into the file, and which is drawn            |

**The steps**

1. `profile`, `photo`, `look` at slices, sides and roof. Open every picture. The LiDAR is from 2023: compare it with the 2025 photo for scaffolding, a crane, a building half built then, an addition or a demolition since. Model the finished building, and name in `guesses` what the points do not show.
2. Decide what was designed: the masses, straight walls, setbacks, tapers and crown. Then `walls` in a band of heights inside each mass, away from its setbacks.
3. `new`, then write the big forms.
4. `try`. Read what it says and open `sheet.png`. Fix the biggest difference first, and `try` again. Add the relief when the big forms are right. `try` does not look at whether points stand by the walls past the mapped footprint. When yours has such walls, look for the points beside them (`ask <id> near`, `look <id> slices`): the reviewer is told how far off they are.
5. Stop after about 6 rounds, or sooner when what is left may be left standing.
6. `score`, last: a later edit makes it old. Its line says `draws the model`, or `draws today's shape` and why.
7. Report. You do not review your own model, nor write a verdict.

**Sources.** Sizes come from the LiDAR; photos only say what a form is. Use the City's photos (`photo`) and openly licensed ones: public domain, CC0, CC BY or CC BY-SA, each in `sources` with its page, author and licence. No Google Earth, Google Maps or Street View, and no photo without an open licence.

**The bar**

- `try` has no `FAULT`: closed solids, 25,000 triangles at most, nothing outside the space that `outside` does not name.
- It is the building: whoever knows it would take the shape for it from across the street. The reviewer judges that, by pictures and by the places where the shape and the points are apart.
- It is closer to the points than today's shape, on its walls and on its roofs (`score`). Never add a corner only to win that. It may lose by a tree in the points: say so. Once a reviewer has named the tree, its points no longer count.
- Walls within 0.3 m of the points: `try` names a wall that is further off as `WALL OFF`, where the points show one. The points also hold trees, cranes and neighbours, so a shape may be right where it differs from them: say what stands there.
- Every guess is in `guesses`. `name` is given only with an open source.
- When the shape cannot meet the bar, leave the file at its best and say so: today's shape then stays on the map.

**Report** the line of `score`, the last lines of `try`, the triangles, the rounds, the guesses, what was left out, what you left standing and why, and what still looks wrong.

## The frame

Everything is in the frame that `new` writes: metres, +x and +y along most of the walls, z over the building's ground. All commands ask and answer in it, and the pictures have a north arrow. +x, -x, +y and -y also name the building's sides. Never change the frame.

## The space

A building stands in its own space: its lots and its mapped footprint together. `new` prints how far that reaches, with the 2 m that a part may go past it for bays, cornices and overhangs.

`try` faults a part that goes further. Look why. If the part is a neighbour's or a slip, draw it back. If the map is wrong and the points or a photo show the part there, name it in `outside`, up to 8 m past:

```json
"outside": [{ "part": "east wing", "why": "the map ends 4 m short; the points show the roof out to x 31" }]
```

`part` is the solid's `name`, and `why` says what shows it. A part that you cannot show is not named: it is left out. More than 8 m past, nothing helps: end the part there and say so in `guesses`.

Points count within 1 m of the mapped footprint or of your own outline, less the neighbours' ground. So where the footprint is wrong, draw the walls where the points stand: the points there then count too.

## A round of try

First come the faults, each with its place and the solids there. Then how far the walls and roofs are off on average, and where the walls stand by the points. Then where the shape and the points are apart, the largest first.

**A right model may leave every one of those places standing.** The points hold trees, cars, cranes, awnings and neighbours, and they lack what the beams did not reach. A line says what the points show and what the model has. You decide whose it is.

| line             | what it says                                                         | what to do                                                                                           |
| ---------------- | -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `MISSING`        | the points stand higher than the model                               | add the part if it is the building's. Leave out a tree, a car, a canopy, a crane, a neighbour's wall |
| `EXTRA`          | the model stands higher than the points                              | lower it or take it out. Leave it where the slices show its walls or a photo its roof                |
| `NO POINTS`      | the model has a part, and no point is there                          | look at a photo, and leave the part if it is there                                                   |
| `ON A NEIGHBOUR` | the model stands on a neighbour's ground, and no points bear it out  | draw it back                                                                                         |
| `WHOSE?`         | the points and the map do not agree on whose it is                   | look at a photo before you change anything. Add or keep it only if the photo shows it is this one's  |
| `narrow`         | a word before the size: the place is under 2 m wide, a wall or a fin | look at the slices                                                                                   |

- **`not measured`** in place of a wall or a roof error: the model's walls or roofs end at 4 m or lower, and only points over 4 m count, so a number would be of something else, such as a tree over it. `ask height` and the slices show whether it is right.
- **`WALL OFF`** names one wall of yours that the points have 0.3 to 1 m further out (`+`) or in (`-`), with its place. A blind reader looked at 40 named walls and could settle 31: 27 of those were off. The line shows where points form a wall, not whose wall it is, so look at a slice through it before a move. When the line is the wall, move only the wall: the roof's edge stays where the points show it, also when that is further out than the wall. Then the wall and the roof are two solids, or two levels with a ledge. Leave the wall when the line is a screen, a row of columns, a rail or a neighbour's. A wall that is not named may still be off: of the walls known to be off, `try` named 4 in 10.
- **`walls by side`** gives one number a side, that of about the middle wall there; a wall that is off has its own line. `none` means that the points form no one line within 1 m, which is common: it says neither right nor wrong, so look at the slices and `ask near`. The points there are few, or in two lines, or spread by a tree, a hedge or floors behind glass. The wall may also stand over 1 m off, and no patch need tell that. `no line` counts such walls on each side and gives their length, also where another wall gave the side its number. `no wall to look for` is a side on which no wall of yours is 3 m long and over 3 m high with 1.25 m free before it. `under an eave` is how far the wall stands in under a roof's edge that you drew right: do not pull the edge in.
- **A wall against a neighbour** may show its inner face, 0.1 to 0.6 m in. `try` says so, and it is no reason to move the wall. Where it says `settle it by a photo`, look.
- **`SHARED GROUND`** names another shape file whose solids stand on the same ground as yours at 2.5 m, from 4 m² on and 0.3 m wide on average. It gives the size, where it is in your frame, and the heights where both stand, over your ground. It is no fault: it is a place to settle, and the reviewer sees it too. Where the points show the shared wall, end your shape at that wall; where they do not, at the mapped line. The other file is another agent's, so never change it: when it is the one that should move, say in your report which file, where and why. A file that is being written cannot be read, and `try` says that your shape was not held to it.
- **Glass is hard.** Beams go through it and hit floors inside. An EXTRA where the walls plainly stand in the slices is a hole in the LiDAR, not a fault of yours.
- **A roof over a court** is told in a `note`: only the points there tell whether the court is open. Draw the roof only when they show one.
- `try` names four places of a kind; `--all` names every one. It does not name a place under 1.2 m wide, nor a strip up to 2 m wide beside a wall of the same height: look at the slices for those.

**Ask** when a number is missing, and write no program against the points. Give a place in the frame:

| question                                               | answers                                                                                         |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| `scripts/assay ask <id> near -18 -23 -18 15 --z 20 60` | where a wall is: how far the points stand from a line you give                                  |
| `scripts/assay ask <id> height 0 0`                    | how high the roof is at a place                                                                 |
| `scripts/assay ask <id> box 11 -23 5 13 15 60`         | what is in a box, `x0 y0 z0 x1 y1 z1`, its low corner and then its high one: bounds and heights |
| `scripts/assay ask <id> section 100`                   | the plan of what is as high as that, as corners. It is not a cut                                |

**More than two questions go in one call**, one a line. No loop of `ask` in the shell: each call is a turn of yours, and one whose building is not in the server's memory waits in the line.

```bash
scripts/assay ask <id> - <<'END'
# the west wall, low and high
near -18 -23 -18 15 --z 2 20
near -18 -23 -18 15 --z 20 60
height 0 0
END
```

The answers come one a line, in the questions' order. A question asked wrongly has `{"asked": …, "error": …}` in its place, the rest are answered, and the exit code is 2. Empty lines and lines that start with `#` are passed over. A call takes 200 questions at most.

`asked` says your question back: see there that it is the box you meant. `count` is how many points an answer rests on, and `null` means that none tells it. A height near `neighboursHighest` is likely the neighbour's. `scripts/assay ask --help` explains the rest.

**Look at a photo** before you model, at every `NO POINTS`, `WHOSE?` and `settle it by a photo`, and where the building may have changed since 2023. Tall roofs lean away from their foot in it: read form from it, not positions.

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
  "shape": { "solids": [{ "name": "tower", "box": [-18, -23, 0, 12, 15, 147] }] }
}
```

| key          | what it says                                                                                                                                                                                                                                                                                         |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bid`        | The building's id in the dataset.                                                                                                                                                                                                                                                                    |
| `lots`       | Every lot the building stands on, sorted. The first names the file, so it can differ from the lot a person would look up.                                                                                                                                                                            |
| `name`       | Optional. Only with an open source: Wikipedia, Wikidata, OpenStreetMap or a City record.                                                                                                                                                                                                             |
| `sources`    | What the shape was read from: the LiDAR, the City's aerial photos, openly licensed photos. Never Google Earth, Google Maps or Street View.                                                                                                                                                           |
| `guesses`    | Everything drawn that no source settles: `what`, the `value` drawn, and `why` nothing settles it. An empty list says there is none.                                                                                                                                                                  |
| `frame`      | Metres. `origin` is a point of EPSG:7131, and +x is `angle` degrees anticlockwise of its east, turned so that most walls run along x or y. z is above the lot's ground.                                                                                                                              |
| `replaces`   | Optional. Other buildings the model stands in for: `[{ "bid": "...", "alsoOn": ["<lot>"] }]`. `alsoOn` lists the lots such a building has outside `lots`. Their ground then counts as this one's. No two files may draw or replace one building.                                                     |
| `outside`    | Optional. Parts that have to stand over 2 m past the building's space: `[{ "part": "<solid's name>", "why": "..." }]` (see The space).                                                                                                                                                               |
| `join`       | Optional, only `false`: the solids are drawn as they are, not joined into one. Only for a landmark on one lot that the owner has reviewed.                                                                                                                                                           |
| `shape`      | The building: its `solids` (see Solids).                                                                                                                                                                                                                                                             |
| `review`     | What the reviewer said: the verdict, by whom, when and why, the places where the shape and the points were apart, and hashes of what was judged. Written by `scripts/assay verdict`, never by hand ([the verdicts](../../docs/dev/model-review.md#the-verdicts)). An edit of the shape makes it old. |
| `comparison` | The wall and roof errors of today's shape and of this one on the same points, how many were left out as trees, and hashes of what was compared. Written by `scripts/assay score`, never by hand ([what it means](../../docs/dev/towers.md#the-comparison)).                                          |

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

The map draws nothing under z 0. Where the ground falls away, a wall's foot may be at z 0 or under it, but a slope ends at z 0 or higher: one that goes on below is drawn bent, and a flat roof below is raised to z 0. `try` says so.

**`curved`**, beside `levels`, marks walls that are round in the building, so that their faces can be shaded as one surface. `true` marks every side wall, those of holes too. A list of pairs marks parts of the outline: `[[4, 10]]` is the walls from corner 4 on to corner 10, counted from 0, and a pair may run past the last corner to the first. Pairs count the corners of every outline the solid has, so the file is refused when its outlines differ in how many they have: split such a solid. Where the count stays the same, keep the numbering the same too. A shape may have 253 curved walls at most: a `true` is one, and so is each pair. `try` faults more.

**`box`** is `[x0, y0, z0, x1, y1, z1]`.

**`bar`** is a square beam between two points: `{ "name": "brace", "bar": { "from": [x, y, z], "to": [x, y, z], "width": 1.2 } }`, `width` across each way, its ends cut square to it. Two of its sides are upright planes; on a bar that stands nearly upright, two of them face x.

## Style

- Decide what was designed first: how many masses, straight walls, square corners, true setbacks, real taper. Mirrored numbers where the building is symmetric.
- The shape has every change in the surface that the LiDAR can place, about 0.3 m deep or more: bays, piers, fins, balconies, recesses, parapets, setbacks, bracing, open floors, spires. Never relief the points do not show.
- No slivers under 0.3 m, spikes or ragged edges.
- Never bend or move a real form to pass a rule or to save triangles. When a shape is over the limit, leave out the shallowest relief, evenly over the whole building. When a true wall fails a check, leave it where the points are and report it.
- Leave out what is flat (glazing, window grids, joints, colour) and what is not the building (trees, cranes, window-washing rigs and their rails, thin aerials).
- Roof plant is plain boxes, where it is over about 3 m tall and clearly visible from the air.
- Two faces are either flush, on the same numbers, or clearly apart (0.1 m). A gap or an overlap of a few centimetres leaves slivers when the solids are joined, and one of a millimetre can fold a face over: `try` faults that.
- Sizes come from the LiDAR. Tall roofs lean in the aerial photos: read form from them, not positions.

## Buildings that are not towers

Museums, schools, halls, piers and warehouses are modelled in the same files with the same tools and the same bar, at less detail. Where this section and the rest differ, this one wins for a building under 40 m that people do not know by its crown.

- **The outline** as designed: straight walls, wings, courts, the walls within about 0.3 m of the points.
- **Every roof level and the true roof form**: gable, hip, sawtooth, vault, dome, monitor, a parapet over 0.6 m. The roof is most of what is seen of a low building. A sawtooth is a slope to a strip along one side, a vault four to six steps, a dome three to five rings of 12 to 16 corners marked `curved`.
- **Relief from about 0.6 m** deep, wide enough to see from across the street: porticos, recessed entrances, big canopies. No fins, window grids or railings.
- **Roof plant** over 2 m tall and 3 m wide, as boxes; many small units are one or a few.
- **100 to 800 triangles** as a rule, about 3,000 for a landmark.
- **About three rounds** of `try`, five at most.
- **No file** for a crane, ship, bridge, tent, or a building gone in the 2025 aerial, nor for one unfinished in the 2023 points whose finished height nothing gives.

Trees beside a low building count as wall points, and under an open canopy or in a court they can make the right shape lose to a solid block. Leave the honest shape and say so: a review that names the trees takes their points out for both shapes, and only the owner accepts a file that still loses.

One agent can model two or three small buildings side by side, and one reviewer can judge eight by their packets.

## The landmarks

Sutro Tower, Salesforce Tower and the Transamerica Pyramid were models in code that the owner accepted, and their files began as copies of them. `pipeline/test/towers-landmarks.test.ts` holds what may not change:

- **Sutro Tower** keeps the model's shape, with one change the owner asked for (2026-12-25): the six arms past the top belt that hold the mast cables, where the model had one plain bar. Do not change it without asking the owner.
- **Salesforce Tower and the Transamerica Pyramid** are open to better models: the owner wants the first's ribs and the second's deeply set windows. The test holds only that each stands where it stood: its centre and its top within 0.5 m. A new model stands up to 2 m off the footprint the points are moved to, so its packet shows it off the points on every side, and the comparison with today's shape is not a fair one: tell the reviewer, and the owner, whose `draw` it needs again. `"join": false` is only for a shape on one lot that the owner has reviewed, so drop it if the new one is cut or should be joined.

- All three stand where the LiDAR has them; other files stand on the mapped footprint, which the tools move the points onto. So `try` and `look` show these three 0.7 to 2 m off the points. That is the building's LiDAR shift, not a fault in the shape.
- Salesforce Tower's file replaces nothing: the transit centre (`4d399567`) stands partly on its lot and stays on the map. Sutro Tower's does not name `b2d8068d`, a shed on its lot and on 2719C011 that it has no shape for.
