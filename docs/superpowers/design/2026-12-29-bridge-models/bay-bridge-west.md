# The Bay Bridge's western span, measured in the 2023 LiDAR

**Verdict.** The scan is good enough to build the whole western span from. It shows both cables, all four suspender ropes at each panel point, truss diagonals and posts, tower leg sections and bracing. The main surprise: the lower deck drawn today is not the road. It sits on the truss's bottom chord, 1.3 m (up to 2.1 m) below the real lower road.

## Frame (verified)
- Origin: lng -122.3778393, lat 37.7981885. This is the plan centre of W4, on the line midway between the cables.
- +X bears 40.3652° towards Yerba Buena. +Y is to its left (NW). Heights are NAVD88 metres. The water was at -0.01 on scan day.
- 49.5 M points within 70 m of the axis. The bridge is straight to about 0.1 m over 2.5 km.
- Faces and flat tops below are good to about 0.05 m, others about 0.1 m, unless stated.

## Roads against the deck lines
| X | -1700 | -1450 | -1084 | -748 | -379 | 0 | 379 | 748 | 1084 | 1435 | 1570 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Upper road | 46.4 | 53.8 | 64.8 | 73.7 | 78.3 | 79.3 | 78.3 | 73.5 | 64.7 | 54.2 | 52.3 |

- **Upper:** the drawn line is within 0.05 m (4.8 M points).
- **Lower:** the real road is 8.05 m below the upper (5th to 95th percentile 7.98 to 8.09; 9,585 points at 184 stations, only its edge strips are seen). The drawn line is about 9.3 m below. It also bends the wrong way at both ends: 2 m low at X -1470, about 0.7 m high at 1438.
- `bay-bridge-west` covers X -1470 to 1490 only. Unnamed deck lines carry on over the land spans and to the tunnel.

## Towers
X is the leg centre at the base. The legs have a cross-shaped section: a core about 2.4 m wide along X, with wings to each side.

| | W2 | W3 | W5 | W6 |
|---|---|---|---|---|
| X | -1083.7 | -379.4 | 379.3 | 1083.6 |
| Outer face of core, abs(Y), at z 14 / bend / z 130 | 15.2 / 13.95 (z 40) / 12.05 | 15.75 / 14.1 (z 48) / 12.35 | 15.8 / 14.1 (z 48) / 12.35 | 15.2 / 13.95 (z 40) / 12.05 |
| Wing half-width along X at z 14 / z 42 / z 130 | 4.5 / 3.4 / 2.4 | 4.75 / 3.5 / 2.5 | 4.8 / 3.5 / 2.4 | 4.6 / 3.45 / 2.4 |
| Leg-top platform | 136.8 | 150.4 | 150.4 | 136.8 |
| Top strut between the legs | 141.6 | 155.15 | 155.15 | 141.55 |
| Saddle housings (X ±2.5, abs(Y) 7.7 to 11.3) | 143.35 | 156.95 | 156.85 | 143.35 |
| Beacon base / top, Y = 0 | 144.45 / 146.0 | 157.95 / 159.5 | 157.95 / 159.5 | 144.35 / 146 |

- **Taper:** two straight slopes and no steps. The outer face moves in 0.048 m/m below the bend and 0.021 above. Fit residuals are 0.01 to 0.02 m on 900 to 2,500 points a face.
- **Leg depth across Y:** about 3.7 m for the core and 2.05 m for the wings, seen only above the deck. The wing's outer face is 0.75 m inside the core's (1.6 m at the base).
- **Leg centres apart:** about 20.5 m at the top, about 26 m at the base (inner face there inferred).
- **Published height:** W3 and W5 reach 523 ft at the beacon, 515 ft at the housings. W2 and W6 are 44 ft lower (470 ft, beacon 479).

**Bracing.** Members are 1.8 m deep and 2.6 m wide above the deck, 2.2 m deep below it. These are heights of the top surface at the axis (crossing) and at the legs:

| | Three X above the deck | Two X below | Strut above the pier |
|---|---|---|---|
| W2, W6 | cross 128.0, 107.0, 85.1; legs 118.5, 97.0, 74.7 | cross 28.7 and about 46.4 (projected); legs 38.9, 20.4 | 14.3 to 18.0 (W6 not separately read) |
| W3, W5 | cross 141.5, 120.6, 98.7; legs 132.1, 110.5, 88.3 | cross 33.8 and about 57.3 (projected); legs 47.5, 23.4 | 15.0 to 19.3 |

- Slope is 1.10 everywhere except W2 and W6 below the deck (0.80).
- No X stands between the two decks.

**Piers**
- Pedestal: chamfered corners, about 15.3 m along X by 36.5 m (W2) to 39 m (W5). Tops are 11.9 at the legs and 10.05 between them.
- W3, W5, W6 stand on a pointed-oval base about 30 to 33 m by 57 m. It slopes from 5.9 at the rim to 7.4 at the pedestal.
- W2 has no such base. It stands in a wharf deck at 3.76.

## Central anchorage W4
- **Base:** rim X ±36, abs(Y) 21.7, corners rounded. It rises from 5.9 to 7.45.
- **Body:**

| z | abs(X) | abs(Y) |
|---|---|---|
| 9 to 14 | 29.7 | 13.5 |
| 16 to 30 | 29.15 | 13.3 |
| 30 to 60 | 28.1 | 12.35 |
| 62 to 68 | 27.5 | 12.05 |
| 70 to 79 | not separated | 11.15 |

- Ledges at 20.85, 26.95, 30.65, 62.95, 67.75, 70.45, 72.45.
- The roads run through it. Beside the upper road stand walls, X ±24, abs(Y) 9.1 to 11.1, top 84.5 to 85.7. The cables end in them at z 81.5.

## Cables
Centres at Y = +10.06 and -10.06 (20.13 apart). Heights are the cable's TOP. Left and right agree to 0.1 m. About 450,000 points in all.

| Span | Parabola (top) | Greatest residual | Ends |
|---|---|---|---|
| W1-W2 | 6.131e-4 (x+1454.1)² + 56.21 | 0.14 | 56.35 / 140.3 |
| W2-W3 | 5.714e-4 (x+748.4)² + 75.92 | 0.08 | 140.2 / 153.8 |
| W3-W4 | 6.122e-4 (x+35.8)² + 81.51 | 0.10 | 153.8 / 81.5 |
| W4-W5 | 6.088e-4 (x-34.8)² + 81.51 | 0.12 | 81.5 / 153.8 |
| W5-W6 | 5.729e-4 (x-748.5)² + 75.72 | 0.14 | 153.8 / 140.1 |
| W6-YBI | 6.163e-4 (x-1452.5)² + 56.37 | 0.08 | 140.2 / 56.4 |

- Fifteen heights a span: rerun `final.py`, which prints them. The parabolas give them to 0.14 m.
- The low points are 2.2 m above the upper road.
- **Saddle tops read directly:** 140.2 (W2, W6) and 153.8 (W3, W5).
- **Apparent diameter:** 1.0 to 1.1 m. The laser spot widens it. The published 0.73 m is from my memory, not checked.
- Two hand ropes run 1.0 m above each cable, 0.5 m to each side.
- **Between W1 and the San Francisco anchorage** the cables go down through the deck and under the truss, nearly straight, to X -1693, z 13.2 (4,905 and 2,309 points). Slope 0.154, slight sag.
- **At Yerba Buena** they go into the anchorage at X 1447 to 1450, z 56.

## Suspenders
- Visible: about 72,000 points. Four ropes at every panel point, 0.54 m apart along X and 0.92 m across (abs(Y) 9.6 and 10.5).
- Spacing is the truss panel. The first are 11.8 m from the tower centres.
- Ropes under about 3 m long near the low points were not separated.

## Stiffening truss (levelled to the upper road at 0)
- **Type:** a Warren truss with a post at every panel point, clearly seen on both sides.
- **Panels:** 9.20 m in the main spans, 9.24 m in the side spans (±0.005).
- **Low nodes (X):** -1062.8 + 18.406k (W2-W3), 400.3 + 18.402k (W5-W6), -1418.8 + 18.48k, -358.6 + 18.48k, 44.35 + 18.48k, 1104.4 + 18.48k.

| Part | abs(Y) | Height |
|---|---|---|
| Edge slab | to 11.1 | -0.2 |
| Barrier top | 9.7 to 10.1 | +1.0 |
| Kerb | 8.7 | +0.25 |
| Bottom chord | 9.55 to 10.5 (flange to 10.95) | -9.28 to -10.2 |
| Diagonals and posts, 0.95 m wide | 9.6 to 10.55 | meet near -9.6 and -0.6 |
| Upper floor beams, underside | full width | -2.05 |
| Lower road barrier top | 9.3 to 9.6 | -6.8 |

- The top chord is hidden under the edge slab. Its centre at about -0.6 is inferred from the diagonals, so the truss is about 9 m deep.
- The lower deck drawn as 1.5 m thick (-9.3 to -10.8) hides the bottom chord.

## San Francisco end
- **W1 is a pier, not the anchorage.** Solid, X -1446.5 to -1434.6 (narrower above z 41: -1444.4 to -1436.5). abs(Y) is 15.65 at the base and 14.9 at z 40. Top 57.2, ground 3.8. The cables bend over it. An arched frame over the road (59.9 to 62) is probably a sign.
- **Land trusses, W1 to the anchorage:** deeper and wider. abs(Y) 11 to 12.1, bottom chord -10.4 to -11.5, panel 9.6 m, lower road still 8.05 m down.
- **Steel tower:** legs at X -1588.3 and -1559, abs(Y) 12, X-braced from z 22 to 38. Lower bracing on the cross faces.
- **Anchorage:** X -1747 to -1693, solid. The front face leans from X -1693 (z 11.5) to -1703 (z 34). abs(Y) is 14.85 at the base and 13.2 at z 40; the rear block is 15.4, top 48.3.

## Yerba Buena end
- **Anchorage:** X 1432 (foot, z 25) to 1461, abs(Y) 14.3 to 14.9, a step at 42.5, top 55.3 (1 m over the road).
- The road then runs on ground and walls to about X 1538.
- **Tunnel face:** X 1571.5, top 70.9. The opening's crown is 66.2 over a road at 52.3, and it is over 10 m to each side. The side walls step back.

## Mapped buildings
**Western span**
- `b7712d6a-ed17-481b-8363-33fd5dd5a925` is **W2**. Footprint X -1089.3 to -1079.2, Y -13.6 to 16.3 (286 m²). It is drawn as prisms from ground 1.5 with steps at 61.6, 133.7 and 141.3, so its top is at 142.8. A model must replace it.
- Mapped but with no solid in our artifact, so not drawn: `bffe497c` (W3), `f2033c5e` (W4), `359429ef` (W5), `37ed7828` (W6).
- Drawn under the deck, well clear of it: `efd56cbb` (X -1518 to -1472), `55e0e560` (X -1363 to -1143), `4d9c931c` (Pier 24 area).
- `52775c62` and `7f2b5942`: two 7 m² pieces at the tunnel's wing walls. They clash only if the portal is modelled.

**Golden Gate**
- Both towers are mapped but not drawn: `ae5b43e7`, `d79d767d`.
- Fort Point is `59cfc9ae` (top about 20 NAVD88, 698 m² under the deck). Keep it; the arch must clear it.
- No footprint for a pylon was found.
- The toll plaza is about 90 m south of where our deck line starts, so it clashes only if the model reaches it: `a456ff69` (canopy), `415372e1`, `0f017591`, `d1001e1a`, `da87514a`, `ce2d2f0d`, `b2ab50ab`, `3f7da42e`, `1239b213`. Beside it: `1fa7b17d`, `9d399952`.

## Leave out
- A work platform hung round the truss at X 800 to 917, to abs(Y) 13.9 and 11 m below the road.
- Smaller platforms near X -1120, -450, -90, 360 and 1390.
- Vehicles, and a barge at W4 (Y below -25). W2's wharf is your choice.
- A fan of stray points at X -1260 to -1080. I take these for noise.
- Optional: light poles 12 m high every 46 m a side, staggered; a sign frame over W4 (86.4 to 89).

## Not seen by the scan
- The top chord, the middle of the lower road, and the underside of anything.
- The upper crossing of the lower bracing, and the legs' inner faces below the deck.
- W6 below the deck is thin.
