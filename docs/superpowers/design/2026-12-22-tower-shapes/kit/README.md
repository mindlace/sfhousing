# Modelling a tower

Make one clean model of one building: its shape and every real change in its surface, no textures. Write `shapes/<lot>.json`. Do not edit `lib/`, `data/` or another tower's files. Worked example: `shapes/3719450.json` (181 Fremont).

| lot | bid | what it is |
| --- | --- | --- |
| 3719450 | 8a0c28c7 | done, the example |
| 0259026 | 3225016c | 238 m, setbacks, sawtooth bay walls |
| 3722080 | f724852a | 134 m, notched, setbacks |
| 3725129 | ecb28ae9 | 134 m, two heights on a podium |
| 3748033 | 655077b8 | drawn 100 m, really about 85 m, two towers |
| 3736A001 | 0d06ccfb | 136 m, podium |
| 0240003 | e94fb188 | 68 m, courtyard |
| 0234017 | 7f4fa3a7 | 82 m, sloping stepped terraces |

## The frame

Metres. The origin is the footprint's centroid; +x is turned `angle` degrees anticlockwise from grid east, chosen so most walls run along x or y (plots carry a north arrow). z is above the building's ground. Sides are named +x, -x, +y, -y. `tower new` writes the frame: never change it.

## The format

```json
{
  "format": "sfh-shape/0", "lot": "3719450", "bid": "8a0c28c7-...", "name": "181 Fremont",
  "sources": ["LiDAR", "City aerial p2023_rgb8cm"],
  "frame": {"crs": "EPSG:7131", "origin": [0, 0], "angle": 44.9},
  "solids": [
    {"name": "tower", "levels": [
      {"z": 0,   "rect": [-20, -15, 20, 15]},
      {"z": 90},
      {"z": 90,  "rect": [-16, -15, 16, 15]},
      {"z": 130, "rect": [-12, -12, 12, 12]}]},
    {"name": "court block", "levels": [
      {"z": 0, "outline": [[-30,-15],[-20,-15],[-20,15],[-30,15]], "holes": [[[-27,-5],[-23,-5],[-23,5],[-27,5]]]},
      {"z": 20}]},
    {"name": "plant", "box": [-5, -5, 130, 5, 5, 135]}
  ]
}
```

- A solid is a stack of levels from the bottom up. A level has an `outline` (list of corners) or a `rect` `[x0,y0,x1,y1]`, and `holes` if any. The join follows from the levels:
  - **Upright wall:** the next level has only a `z`; the outline (and holes) carry on.
  - **Slope:** the next level has its own outline at a higher z, with the **same number of corners in the same order**; corner 1 joins corner 1, and so on. Repeat `holes` too.
  - **Ledge:** first close the wall below with its own `z` level (`{"z": 90}`), then the next level has the **same z** and another outline, any number of corners. This is a setback (or an overhang). Leave the closing level out and the walls slope to the new outline instead.
- `box` is `[x0, y0, z0, x1, y1, z1]`.
- Solids are unioned: overlap them freely, and start roof boxes at (or below) the roof. There is no subtraction: use `holes` for a courtyard, or build around the void from several solids. A courtyard with a raised floor is a ring with a hole plus a low solid filling the hole.
- **Sloped roof:** a slope whose top outline is a thin strip. Lean-to rising to x=0: `{"z":20,"rect":[0,0,10,30]}, {"z":26,"rect":[0,0,0.05,30]}`. A gable's top is a 0.05 m strip along its middle.
- `ground_outline` (optional, top level): the building's true outline on the ground, only where the drawn footprint is plainly wrong and no neighbour (purple in the slices) is there. LiDAR in it is then counted too, for all three shapes. Say so in your report.

Only straight and corner-to-corner solids are allowed, so a shape converts to CAD mechanically.

## Commands

Run `./tower <command> <lot>`; each takes seconds. Images go to `out/<lot>_*.png`: open them with Read.

| command | gives |
| --- | --- |
| `profile <lot> [--step 6]` | plan area, x and y extents by height, steps, roof heights |
| `walls <lot> <z0> <z1> [--turn deg] [--tol 0.5]` | the lines wall points gather on between two heights (positions to use directly), and the LiDAR outline at the middle. `--turn` for walls not along the axes; `--all` keeps points inside too |
| `photo <lot> [--year 2023 2025]` | City aerial from above, footprint in green |
| `new <lot>` | a starter `shapes/<lot>.json` with the frame |
| `check <lot>` | closed solids, crossing or twisted outlines, corners over 0.5 m outside the footprint, triangles |
| `score <lot>` | model, today and automatic on the same measures, then where the errors are |
| `look <lot> [slices\|sides\|roof\|3d] [--z 5 40 90] [--above 100]` | PNGs, with or without a model. `slices`: points and outline at the heights in `--z`. `sides`: two elevations. `roof`: heights from above and LiDAR minus model; `--above` spends the colours on the top. `3d`: points, today, automatic, model |

`check`, `score` and `look` take `--model file.stl [--scale 0.001]` instead of the JSON: same frame, z up, scale to metres.

## Workflow

1. `profile`, `photo`, `look`. Read the slices, sides, roof and photo.
2. Decide what was designed: how many masses, straight walls, square corners, symmetry, true setbacks, real taper. Then `walls` in a band of heights inside each mass, away from its setbacks.
3. `new`, write the JSON (a short Python script that dumps it is fine), `check`, `score`, `look`.
4. Fix what the score names, biggest first. Stop after about 4 rounds, or when what is left is noise.

## Style

- Model every real change in the surface the LiDAR can place, about 0.3 m deep or more: bays, piers, fins, balconies, recesses, slots, cornices, parapets, setbacks, exposed bracing, open floors, recessed lobbies, spires. Leave out flat things: glazing, window grids, joints, colour. Measure it, keep it regular where the building is regular, and never add relief the points don't show. Still no slivers under 0.3 m, spikes or ragged edges.
- Walls straight and continuous unless the building really steps, slopes or folds. Square corners and mirrored numbers when it is square and symmetric.
- Not part of the building: trees, cars, cranes, window-washing rigs, thin aerials.
- Roof plant: plain boxes, when over about 3 m tall and clearly visible from the air.
- Never add a corner only to win score.

## Reading the score

- Area error: cells where the LiDAR plan and the model's disagree, averaged over height. It never reaches zero: the LiDAR plan includes the points' own scatter and street clutter. The automatic shape, which follows the points closely, gets 2 to 8% on most of the eight; the example, a glass tower, 7.6%. Do not swell the walls to chase it: trust the **wall offsets by side** (aim for under 0.3 m).
- Glass is hard: beams go through it and hit floors inside, or bounce and leave stray points outside. An EXTRA patch where the walls plainly stand in the slices is a hole in the LiDAR, not a fault of yours. So are thin MISSING patches along a wall near the street (trees, cars, canopies).
- Points beyond 1 m of the footprint are not counted (grey in the slices), and `outside` is the model's mean plan area there.
- `surface > 1.5 m from points` high for the model: a wall or roof you made up, or a blind wall against a neighbour.
- In the photo tall roofs lean away from their foot: read form from it, positions from the LiDAR.
- LiDAR gives dimensions; photos only inform form. City aerials and openly licensed photos (note the source in `sources`) are fine. No Google Earth, Google Maps or Street View.

## Report

Rounds and minutes, the score's three lines, triangles, what you simplified, what still looks wrong in your own render.
