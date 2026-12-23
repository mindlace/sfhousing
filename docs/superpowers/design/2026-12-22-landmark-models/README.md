# Landmark models (2026-12-22)

**Question.** Can we draw Sutro Tower, Salesforce Tower and the Transamerica Pyramid as outline models (the shape, no facade detail), and would the same work, done by many agents, cover the whole city?

**Short answer.** Yes to the first: three models in code, about 1,000 to 1,450 triangles each, measured from the 2023 LiDAR. For the city, no: the shapes are already in the LiDAR, and one rule reads most of a tower's shape in seconds. Hand modelling is worth it for the few shapes a rule cannot read: lattices, spires, domes, bridges.

![The three models among plain blocks](fig/models.png)

On the real map (dataset `2026-12-21-ca7f8fbc`), before above and after below:

![Before and after on the map](fig/before-after.png)

## How they were measured

Points came from the public USGS 3DEP cloud (`CA_SanFrancisco_1_B23`), 150 m square around each tower, cut into horizontal slices 1.5 to 3 m deep. The slices are clean outlines: the facades return enough points.

| Tower               | What the slices gave                                                                                                                              |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sutro Tower         | Leg spacing by height (matches the published 150 ft base, 60 ft waist, 100 ft top), five belts, brace crossings, mast positions, the building     |
| Salesforce Tower    | Radius from the axis every 7.5°, at 15 heights; the plan is four-fold symmetric                                                                   |
| Transamerica        | One straight taper (half-width 24.72 m − 0.0901 × height), turned 9.1°; wings 13.7 m out from 122 m to 206 m; six triangular struts a side to 19.5 m |

Total heights: 297.8 m (published; the LiDAR has stray points above the masts), 326.1 m and 260.4 m.

## How close they are

Distance from LiDAR points to the nearest model surface (`scripts/cmp.py`; points inside the building, seen through glass, count against the model):

| Tower            | Heights compared | Median | Within 1 m |
| ---------------- | ---------------- | ------ | ---------- |
| Sutro Tower      | 36 to 234 m      | 0.38 m | 79%        |
| Salesforce Tower | 45 to 326 m      | 0.27 m | 84%        |
| Transamerica     | 22 to 260 m      | 0.17 m | 95%        |

![LiDAR points in red over the models](fig/lidar-overlay.png)

The models stand on lots 2724003, 3720009 and 0207032, checked in that dataset's buildings tiles. A model hides everything its lot draws, so Sutro's holds the transmitter building and four sheds, and Transamerica's the low building beside it. Not kept: slivers of the transit centre's roof (20.8 m) that cross into Salesforce's lot, and two boxes under 3 m at Sutro's legs.

Left out: Sutro's small antennas and dishes, Salesforce's rooftop equipment. Sutro's fourth mast is placed by eye from the points.

## Would agents do the city?

`scripts/auto.py` is one rule run on the 36 tallest buildings: slice every 3 m, take the outer wall at each 2° of bearing, drop the slices a straight wall explains. It took 74 s for all 36, download included. The share of LiDAR points within 1 m of the shape rose from 22% (the footprint as one plain box) to 39% on average, and rose on 33 of 36; it fell slightly on 3 box-shaped towers. On the two towers modelled here it reached 74% (Salesforce) and 77% (Transamerica).

Limits of that test: the comparison is with a plain box, not with today's terraces, which are better than a box; points inside glass towers hold every score down; and one outline per bearing cannot draw a notched or L-shaped plan. It is a throwaway, not the loft stage.

So, in order:

1. **Ordinary buildings** : done by the fitted roofs of stage 2 (138,933 of 159,451 candidates fitted, #222). An agent each adds nothing the points do not already give.
2. **Tapering and stepped towers** (190 buildings are sliced today): the loft stage of `docs/superpowers/specs/2026-12-19-realistic-lot-meshes-design.html`, with outlines from point-cloud slices, which this work shows are clean.
3. **Landmarks**: a model by hand (or by an agent, one a building) where the loft's error stays high or the shape is no loft. Rank them by the loft's error and pick from the top.

The design listed hand-sourced landmark models as a non-goal and left an override to the owner; the owner asked for these three on 2026-12-22.

## Scripts

Throwaway Python (numpy, scipy, laspy with lazrs, shapely, pyarrow, matplotlib), written against `/tmp/w`: `ept.py` fetches the points, `sec.py`, `m1.py`, `m2.py`, `m3.py` and `fit_sf.py` measure, `dump.ts` writes the models out, `cmp.py` compares, `auto.py` is the rule for every tower (it reads an Overture buildings extract).
