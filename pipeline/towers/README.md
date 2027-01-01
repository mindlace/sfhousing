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
| `scripts/assay score <id>`          | the errors of the plain shape and of the file's, written into the file, and which is drawn          |

**The steps**

1. `profile`, `photo`, `look` at slices, sides and roof. Open every picture. The LiDAR is from 2023: compare it with the 2025 photo for scaffolding, a crane, a building half built then, an addition or a demolition since. Model the finished building, and name in `guesses` what the points do not show.
2. Decide what was designed: the masses, straight walls, setbacks, tapers and crown. Then `walls` in a band of heights inside each mass, away from its setbacks.
3. `new`, then write the big forms.
4. `try`. Read what it says and open `sheet.png`. Fix the biggest difference first, and `try` again. Add the relief when the big forms are right, and then the bays, piers, floors and windows of each front, where they have depth (Style). `try` does not look at whether points stand by the walls past the mapped footprint. When yours has such walls, look for the points beside them (`ask <id> near`, `look <id> slices`): the reviewer is told how far off they are.
5. Hold the model against a photo from the street: open `3d.png` beside it. Is what is seen first in the photo what is seen first in the model? The errors do not tell: rows of windows that are not there change them by millimetres. Take out what hides it.
6. Stop after about 6 rounds, or sooner when what is left may be left standing.
7. `score`, last: a later edit makes it old. Its line says `draws the model`, or `draws the plain shape` and why.
8. Report. You do not review your own model, nor write a verdict.

**Sources.** Sizes come from the LiDAR; photos only say what a form is. Use the City's photos (`photo`) and openly licensed ones: public domain, CC0, CC BY or CC BY-SA, each in `sources` with its page, author and licence. No Google Earth, Google Maps or Street View, and no photo without an open licence.

**The bar**

- `try` has no `FAULT`: closed solids, 25,000 triangles at most, nothing outside the space that `outside` does not name.
- It is the building: whoever knows it would take the shape for it from across the street. The reviewer judges that, by pictures and by the places where the shape and the points are apart.
- It is closer to the points than the plain shape (the one a program made from the same points), on its walls and on its roofs (`score`). Never add a corner only to win that. It may lose by a tree in the points: say so. Once a reviewer has named the tree, its points no longer count.
- Walls within 0.3 m of the points: `try` names a wall that is further off as `WALL OFF`, where the points show one. The points also hold trees, cranes and neighbours, so a shape may be right where it differs from them: say what stands there.
- Every guess is in `guesses`. `name` is given only with an open source.
- When the shape cannot meet the bar, leave the file at its best and say so: the plain shape then stays on the map.

**Report** the line of `score`, the last lines of `try`, the triangles, the rounds, the guesses, what was left out, what you left standing and why, and what still looks wrong.

## The frame

Everything is in the frame that `new` writes: metres, +x and +y along most of the walls, z over the building's ground. All commands ask and answer in it, and the pictures have a north arrow. +x, -x, +y and -y also name the building's sides. Never change the frame.

## The space

A building stands in its own space: its lots and its mapped footprint together. `new` prints how far that reaches, with the 2 m that a part may go past it for bays, cornices and overhangs.

`try` faults a part that goes further. Look why. If the part is a neighbour's or a slip, draw it back. If the map is wrong and the points or a photo show the part there, name it in `outside`, up to 8 m past:

```json
"outside": [{ "part": "east wing", "why": "the map ends 4 m short; the points show the roof out to x 31" }]
```

`part` is the `name` of a solid or of any item, such as a group, and then covers all that is in it and every copy. `why` says what shows it. A part that you cannot show is not named: it is left out. More than 8 m past, nothing helps: end the part there and say so in `guesses`.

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
  "format": "sfh-shape/3",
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
| `format`     | `sfh-shape/3`. For a file of `sfh-shape/2` see [Older files](#older-files).                                                                                                                                                                                                                          |
| `bid`        | The building's id in the dataset.                                                                                                                                                                                                                                                                    |
| `lots`       | Every lot the building stands on, sorted. The first names the file, so it can differ from the lot a person would look up.                                                                                                                                                                            |
| `name`       | Optional. Only with an open source: Wikipedia, Wikidata, OpenStreetMap or a City record.                                                                                                                                                                                                             |
| `sources`    | What the shape was read from: the LiDAR, the City's aerial photos, openly licensed photos. Never Google Earth, Google Maps or Street View.                                                                                                                                                           |
| `guesses`    | Everything drawn that no source settles: `what`, the `value` drawn, and `why` nothing settles it. An empty list says there is none.                                                                                                                                                                  |
| `frame`      | Metres. `origin` is a point of EPSG:7131, and +x is `angle` degrees anticlockwise of its east, turned so that most walls run along x or y. z is above the lot's ground.                                                                                                                              |
| `replaces`   | Optional. Other buildings the model stands in for: `[{ "bid": "...", "alsoOn": ["<lot>"] }]`. `alsoOn` lists the lots such a building has outside `lots`. Their ground then counts as this one's. No two files may draw or replace one building.                                                     |
| `outside`    | Optional. Parts that have to stand over 2 m past the building's space: `[{ "part": "<item's name>", "why": "..." }]` (see The space).                                                                                                                                                                |
| `join`       | Optional, only `false`: the solids are drawn as they are, not joined into one. Only for a landmark on one lot that the owner has reviewed, with no `cut`.                                                                                                                                            |
| `shape`      | The building: its `solids` (see Solids and Items) and, if you give them, its `floors`.                                                                                                                                                                                                               |
| `review`     | What the reviewer said: the verdict, by whom, when and why, the places where the shape and the points were apart, and hashes of what was judged. Written by `scripts/assay verdict`, never by hand ([the verdicts](../../docs/dev/model-review.md#the-verdicts)). An edit of the shape makes it old. |
| `comparison` | The wall and roof errors of the plain shape and of this one on the same points, how many were left out as trees, and hashes of what was compared. Written by `scripts/assay score`, never by hand ([what it means](../../docs/dev/towers.md#the-comparison)).                                        |

## Solids

A shape is a list of solids, each with a `name`. They are joined later, so they may overlap freely: start a roof box at the roof or below it. How to repeat, cut and group them is under Items.

**`levels`** is a stack from the bottom up. A level has a height `z` and, when its outline is new, an `outline` (corners, anticlockwise from above) or a `rect` (`[x0, y0, x1, y1]`), with `holes` for its courts, if any.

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

The map draws nothing under z 0. Where the ground falls away, a wall's foot may be at z 0 or under it, but a slope ends at z 0 or higher: one that goes on below is drawn bent, and a flat roof below is raised to z 0. `try` says so.

**`curved`**, beside `levels`, marks walls that are round in the building, so that their faces can be shaded as one surface. `true` marks every side wall, those of holes too. A list of pairs marks parts of the outline: `[[4, 10]]` is the walls from corner 4 on to corner 10, counted from 0, and a pair may run past the last corner to the first. Pairs count the corners of every outline the solid has, so the file is refused when its outlines differ in how many they have: split such a solid. Where the count stays the same, keep the numbering the same too. A shape may have 253 curved walls at most: a `true` is one, and so is each pair and each vault, in every copy. `try` faults more.

**`box`** is `[x0, y0, z0, x1, y1, z1]`.

**`bar`** is a square beam between two points: `{ "name": "brace", "bar": { "from": [x, y, z], "to": [x, y, z], "width": 1.2 } }`, `width` across each way, its ends cut square to it. Two of its sides are upright planes; on a bar that stands nearly upright, two of them face x.

## Items

**Match the evidence first.** All of this only makes a file shorter, and plain solids with plain numbers are as good. If two bays differ by 10 cm in the points, write two. Never make two things equal to have one repeat, one label or one floor height.

`solids` is a list of items. Each has a `name` and exactly one kind: `box`, `levels` or `bar` (above), `rim`, `roof` or `group` (below). `try` says how many solids they come to: 5,000 at most, those that are cut away among them. Items may be nested 8 deep.

Any item may also have these. They are done in the order of the table. For another order, put the item in a group.

| key      | does                                                                                                                                       |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `cut`    | takes a list of items away from this one, and from nothing else                                                                            |
| `on`     | stands it on a wall                                                                                                                        |
| `move`   | `{ "by": [x, y, z], "turn": degrees }`: turns it anticlockwise about x 0, y 0, not about its middle, then moves it. Either may be left out |
| `mirror` | `{ "x": 7.5 }` or `{ "y": 7.5 }`: keeps it and adds its mirror image across that line                                                      |
| `repeat` | copies it                                                                                                                                  |

```json
"shape": {
  "floors": { "from": 0, "ground": 4.2, "height": 3.1, "count": 5, "basis": "photo" },
  "solids": [
    { "name": "body", "levels": [{ "z": 0, "rect": [0, 0, 15, 22] }, { "z": "top" }] },
    { "name": "parapet", "rim": { "rect": [0, 0, 15, 22], "z": ["top - 0.1", "top + 1"], "in": 0.3 } },
    { "name": "street bay", "label": "bay",
      "group": [
        { "name": "body", "levels": [
          { "z": 0, "outline": [[0, 0.1], [0, 0], [0.6, -0.9], [2.4, -0.9], [3, 0], [3, 0.1]] },
          { "z": "top - f2" }] },
        { "name": "cornice", "box": [0.5, -1.1, "top - f2 - 0.3", 2.5, 0, "top - f2"] }
      ],
      "on": { "of": "body", "corner": 0, "along": 1.5, "z": "f2" },
      "mirror": { "x": 7.5 } }
  ]
}
```

With a `count` of 6 this house has one more floor, and its parapet and both bays follow.

### Repeat

- **By axis**: any of `x`, `y` and `z`, each a list of distances from where the item is written, or `{ "step": 4.3, "count": 7 }`. Several axes make a grid. A list has to hold 0 if the item itself is to stand.
- **Along a line**: `{ "step": [0, 0.28, 0.18], "count": 12 }`, as for the treads of a stair.
- **By floor**: `{ "floors": [2, "last"] }`, one on each floor from the second to the last.

```json
{ "name": "west, pier 1", "box": [-17.23, -12.55, 20.6, -16.62, -10.4, 142.45] },
{ "name": "west, band 1", "box": [-17.23, -10.4, 29.95, -16.62, -8.05, 31],
  "repeat": { "z": [0, 12.9, 16.15, 29.55, 32.7, 54.75, 61.1, 67.65, 74.15, 80.65, 87.15, 100.35, 107.75] } }
```

The copies and mirror images are numbered from 1: `balcony 2 / rail` is the rail of the second balcony, and `try` names it so. The number counts copies, not floors: by floor from the second, copy 1 is on floor 2. A lone copy has none. A count of 0 leaves the item out, but it is still checked.

### Floors and sums

`floors` is optional, since the points often do not show them. It is even, as in the example: `from` is the level of the ground floor, `ground` how high that floor is, `height` how high each one over it is, and `count` counts them all. Or it is a list of heights that ends with the top: `{ "z": [0, 4.2, 7.3, 10.4] }` is three floors. A group may have its own, for a wing whose floors are at other heights.

Wherever a number of metres, degrees or copies stands, there may be a sum in quotes, with `+ - * /`, brackets and these names:

- `f1`, `f2` and so on are the heights of the floors, `top` is the top of the last, and `last` is how many there are.
- `storey` is how high a copy's own floor is, up to the next, in an item repeated by floor. Write such an item as if its floor were at z 0: a bay from 0 to `storey` fits floors of any height.

### On a wall

Write the item as if on a south wall at y 0: x runs along the wall, left to right as seen from outside, y below 0 is outside, z is up. Let it reach 0.1 m into the wall. Then say which wall:

- `{ "of": "body", "corner": 0, "along": 1.5, "z": "f2" }`: the wall from corner 0 of `body` to the next, 1.5 m along it. Corners count from 0 in the outline as written. The walls 0 to 3 of a `box` or a `rect` face -y, +x, +y and -x.
- `{ "line": [[0, 0], [15, 0]], "along": 1.5, "z": 4.2 }`: a line, with outside on its right.

`along` and `z` are 0 when left out. `z` counts from z 0 of the list that the item is in, not from the body's foot. This puts a balcony on each floor from the second, on the wall that is there, so the balconies step back where the building does:

```json
{
  "name": "balcony",
  "group": [
    { "name": "slab", "box": [0, -1.5, 0, 3, 0.1, 0.3] },
    {
      "name": "rail",
      "rim": { "rect": [0, -1.5, 3, 0.1], "z": [0.2, 1.3], "in": 0.3, "sides": [[3, 2]] }
    }
  ],
  "on": { "of": "body", "corner": 0, "along": 1.5 },
  "repeat": { "floors": [2, "last"] }
}
```

- The body is a `box` or `levels` in the same list, neither mirrored nor repeated. It may be moved, and what stands on it follows. Its cuts do not change its walls.
- On a slope the item stands upright. At the height of a setback it stands on the upper wall.
- By floor, `z` counts from each floor and `along` from the corner that is there. Where a setback moves that corner, the copies over it shift sideways too: write them apart, or give a `line`, when the points show them in one column.
- `on` and `move` do not go together: put the item in a group for one of them.
- `mirror`, and `repeat` by axis or line, go by the list's x and y, not along the wall. For a row along a slanted wall, repeat the item by `x` in a group and stand the group.
- An `along` past the wall's end is not told: look at `sheet.png`.

### Cut

A cut is written in the item's own coordinates, and moves, turns and repeats with it. To cut through several solids, group them and cut the group. A light well and a row of deep windows:

```json
{
  "name": "block",
  "box": [0, 0, 0, 20, 30, 18],
  "cut": [
    { "name": "light well", "box": [8, 12, 4, 12, 18, 18.1] },
    {
      "name": "windows",
      "box": [1, -0.1, 5, 2.5, 0.6, 7],
      "repeat": { "x": { "step": 3, "count": 6 }, "z": [0, 4, 8] }
    }
  ]
}
```

- A cutter runs at least 0.1 m past the face it opens. One that stops flush can leave a film.
- Another item that stands in the hole fills it again.
- A cutter cannot stand on the item it cuts: give its `on` a `line`.
- Many cutters go in one group or one repeat. Each entry of `cut` has to take away 0.01 m³, counted after the cuts before it, and leave something. `try` notes a cutter that is clear of the item, but not one in a court or a notch of it.
- A corner outside [the space](#the-space) is a fault even where a cut takes it away: shape the solid instead.
- The wall of a round hole is shaded as round when the cutter is marked `curved`.

### Rim and roof

**`rim`** is a wall that follows an outline: a parapet, a cornice, a railing. It has an `outline` or a `rect`, `z` as from and to, and how far it goes `in` and `out` from the outline, one or both. Its corners are mitred. `sides` takes pairs of corners, as `curved` does, for one that does not go all the way round. It is refused where a wall of the outline is too short for how far it goes in or out: write that part as solids. Nothing tells when `out` along some sides runs into a wall across a court.

**`roof`** stands on a `rect` and is solid from `base` up to `eave` and `ridge`, which are heights. Turn it with `move`. One with all its keys: `{ "name": "roof", "roof": { "kind": "gable", "along": "y", "rect": [0, 0, 9, 14], "base": 7, "eave": 8, "ridge": 11, "eaves": { "out": 0.5, "thick": 0.2 } } }`.

| `kind`  | besides `rect`, `base`, `eave` and `ridge`                                                                                                                                             |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `gable` | `along`, `"x"` or `"y"`: the way the ridge runs                                                                                                                                        |
| `hip`   | `along`, and `slope`: how far the ridge ends stand in from the ends of the rect, in metres                                                                                             |
| `shed`  | `high`, `"+x"`, `"-x"`, `"+y"` or `"-y"`: the high side. A sawtooth is a shed repeated                                                                                                 |
| `vault` | `along`, and `steps`, 4 to 12: how many flats make the curve. It is shaded as one surface. With an odd number its top is flat, a little under `ridge`. It rises at most half its width |

`eaves` is optional and carries the slopes on past the walls, so they come out lower than `eave`: their underside has to stay over `base`. Make any other roof with `levels`: a slope that ends in a strip about 0.1 m wide.

### Groups and labels

**`group`** is a list of items, handled as one. Group what was built as one thing. A balcony's slab and rail are a group. Two things that only stand side by side are not.

**`label`** says what a thing is, where its name says which one it is: `"name": "west, bay 3", "label": "bay"`. It goes on any item. It is yours to give or leave out, and nothing about the shape depends on it: `try` neither asks for one nor judges it. Any words will do. Common ones, so that most people write the same: bay, balcony, stair, entrance, canopy, parapet, cornice, dormer, chimney, roof plant, pier, band, storefront, garage door, wing, tower, podium. Something else gets the word that fits it.

**`basis`** says what an item or `floors` rests on: `measured`, `photo`, `drawing`, `guess` or `generated`. What is inside an item has the item's, unless it says otherwise. One that says nothing is unknown, not measured. A guess still goes in `guesses`, with the why.

The names, labels and `basis` of items can change after `score`: the comparison stays in date.

### Older files

A file of `sfh-shape/2` holds only `box`, `levels` and `bar`, with plain numbers. All of it means the same in version 3, so change `format` to use the rest, then `score` again. `scripts/assay fold <id>` does that and writes copies as repeats, with the same solids, and a review and a comparison that were in date stay so. Each repeat keeps the name of its first copy: rename it as you like.

## Style

- Decide what was designed first: how many masses, straight walls, square corners, true setbacks, real taper. Mirrored numbers where the building is symmetric.
- Look at the street walls side by side, in the points and in a photo. Where two have the same design, give them the same bays: often one is the other's mirror image. Where the beams reached only one of them, the other still gets its bays, with `basis` `guess` unless a photo shows them.
- The shape has every change in the surface that the LiDAR can place, about 0.3 m deep or more: bays, piers, fins, balconies, recesses, parapets, setbacks, bracing, open floors, spires.
- **Name what is seen first** of the building from across the street, before you draw any relief: the stripes of a tower of glass bays, the bands of its floors, a grid of deep windows, a crown. Say it in the report. It has the deepest relief and runs unbroken where it does in the building. No smaller relief may cut across it or hide it.
- Err toward more detail, where it is real. A front with bays, piers, ribs, floor bands or windows that stand forward or back shows them: a plain wall there is a fault of the model. Take the depth from the points, and else from a photo: a shadow, a reveal, a side face that is seen. Count the bays and floors, and space them by the walls and heights you measured. Write it with `repeat`, as recesses cut into the wall or as piers and bands that stand out from it. Where a photo shows depth and nothing gives how much, make it 0.3 m, with `basis` `photo` and a line in `guesses`: the map rounds to about 0.12 m, so less may be lost. No front that neither the points nor a photo show gets one, but for a street wall that matches another.
- **Flush glass stays flat.** Where windows and panels lie in one face, as in a curtain wall, cut nothing into it, however plain the rows of windows are in a photo: they are colour, not form. Never draw depth only to make floors show.
- An overhang, a canopy, a porch or a link that is open below is open in the model: draw the walls and the roof as solids of their own, never one block down to the ground. `ask` for points under it when you are not sure.
- An entrance, its steps and its columns go down to the ground.
- **A wing that runs on past the map is not a stub.** The pictures show points only a few metres past the footprint. Where the aerial photo shows that a wing, a link or a pavilion joined to this building goes on beyond them, the mapped outline is wrong. Do not close the wing with a wall where the points stop: leave it out, and begin the report with `outline incomplete`, what is missing and on which side.
- Never add a corner only to win score, and no slivers under 0.3 m, spikes or ragged edges.
- Never bend or move a real form to pass a rule or to save triangles. When a shape is over the limit, leave out the shallowest relief, evenly over the whole building. Windows cost the most: write each floor of a front as one long recess in place of a window a bay, on all the fronts alike, before you leave a front out. When a true wall fails a check, leave it where the points are and report it.
- Leave out what is flat (flush windows, glazing bars, joints, colour) and what is not the building (trees, cranes, window-washing rigs and their rails, thin aerials).
- Roof plant is plain boxes, where it is over about 3 m tall and clearly visible from the air.
- Two faces are either flush, on the same numbers, or clearly apart (0.1 m). A gap or an overlap of a few centimetres leaves slivers when the solids are joined, and one of a millimetre can fold a face over: `try` faults that.

## Buildings that are not towers

Museums, schools, halls, piers and warehouses are modelled in the same files with the same tools and the same bar, at less detail. Where this section and the rest differ, this one wins for a building under 40 m that people do not know by its crown.

- **The outline** as designed: straight walls, wings, courts, the walls within about 0.3 m of the points.
- **Every roof level and the true roof form**: gable, hip, sawtooth, vault, dome, monitor, a parapet over 0.6 m. The roof is most of what is seen of a low building. A `roof` gives most of them. A vault has four to six steps, a dome three to five rings of 12 to 16 corners marked `curved`.
- **Relief from about 0.6 m** deep, wide enough to see from across the street: porticos, recessed entrances, big canopies. No fins, window grids or railings, whatever Style says of a front's rhythm.
- **Roof plant** over 2 m tall and 3 m wide, as boxes; many small units are one or a few.
- **100 to 800 triangles** as a rule, about 3,000 for a landmark.
- **About three rounds** of `try`, five at most.
- **No file** for a crane, ship, bridge, tent, or a building gone in the 2025 aerial, nor for one unfinished in the 2023 points whose finished height nothing gives.

Trees beside a low building count as wall points, and under an open canopy or in a court they can make the right shape lose to a solid block. Leave the honest shape and say so: a review that names the trees takes their points out for both shapes, and only the owner accepts a file that still loses.

## The landmarks

Sutro Tower, Salesforce Tower and the Transamerica Pyramid have rules of their own: [the landmarks](../../docs/dev/towers.md#the-landmarks).
