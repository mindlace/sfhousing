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
| `pastFootprintM` | How far the model may pass the mapped footprint, 0 to 8.                                                                                                                |
| `replaces`       | Optional. Other buildings the model stands in for: `[{ "bid": "...", "alsoOn": ["<lot>"] }]`. `alsoOn` lists the lots such a building has outside `lots`.               |
| `accepted`       | Optional, for a landmark: who accepted it and when. It allows `"detailed": null` (the plain shape is drawn near too) and `"join": false`.                               |
| `join`           | Optional, only `false`: the solids are drawn as they are, not joined into one. Only for an accepted landmark on one lot.                                                |
| `scores`         | Optional, written by a command, never by hand. Left out of the file's hash.                                                                                             |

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

**`curved`**, beside `levels`, marks walls that are round in the building, so that their faces can be shaded as one surface. `true` marks every side wall, those of holes too. A list of pairs marks parts of the outline: `[[4, 10]]` is the walls from corner 4 on to corner 10, counted from 0, and a pair may run past the last corner to the first. Pairs count the corners of every outline the solid has, so use them only where the outlines share their numbering.

**`box`** is `[x0, y0, z0, x1, y1, z1]`.

**`bar`** is a square beam between two points: `{ "from": [x, y, z], "to": [x, y, z], "width": 1.2 }`. It is read and checked, but `solidMeshes` cannot mesh it yet.

## What to draw

- Decide what was designed first: how many masses, straight walls, square corners, true setbacks, real taper. Mirrored numbers where the building is symmetric.
- `detailed` has every change in the surface that the LiDAR can place, about 0.3 m deep or more: bays, piers, fins, balconies, recesses, parapets, setbacks, bracing, open floors, spires. Never relief the points do not show.
- Leave out what is flat (glazing, window grids, joints, colour) and what is not the building (trees, cranes, window-washing rigs and their rails, thin aerials).
- Roof plant is plain boxes, where it is over about 3 m tall and clearly visible from the air.
- Two faces are either flush, on the same numbers, or clearly apart. A gap or an overlap of a few centimetres leaves slivers when the solids are joined.
- Sizes come from the LiDAR. Tall roofs lean in the aerial photos: read form from them, not positions.

`pipeline/test/towers-solids.test.ts` checks that every solid of every file here is closed and has size.
