# The Bay Bridge's western span, measured in the 2023 LiDAR

**Verdict.** The scan is good enough to build the whole western span from. Where this page and its last section, [Settled for the model](#settled-for-the-model), differ, the last section holds. The scan shows both cables, all four suspender ropes at each panel point, truss diagonals and posts, tower leg sections and bracing. The main surprise: the lower deck drawn today is not the road. It sits on the truss's bottom chord, 1.3 m (up to 2.1 m) below the real lower road.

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
| Walkway on the frame between the legs, over the top strut | 141.6 | 155.15 | 155.15 | 141.55 |
| Saddle housings (X ±2.4, abs(Y) 8.75 to 11.15) | 143.35 | 156.95 | 156.85 | 143.35 |
| Beacon base / top, Y = 0 | 144.45 / 146.0 | 157.95 / 159.5 | 157.95 / 159.5 | 144.35 / 146 |

- **Taper:** two straight slopes and no steps. The outer face moves in 0.048 m/m below the bend and 0.021 above. Fit residuals are 0.01 to 0.02 m on 900 to 2,500 points a face.
- **Leg depth across Y:** about 3.7 m for the core and 2.05 m for the wings, seen only above the deck. The wing's outer face is 0.75 m inside the core's (1.6 m at the base).
- **Leg centres apart:** about 20.5 m at the top, about 26 m at the base (inner face there inferred).
- **Published height:** W3 and W5 reach 523 ft at the beacon, 515 ft at the housings. W2 and W6 are 44 ft lower (470 ft, beacon 479).

**Bracing.** Members are 1.8 m deep and 2.6 m wide above the deck, 2.2 m deep below it. These are heights of the top surface at the axis (crossing) and at the legs:

| | Three X above the deck | Two X below | Strut above the pier |
|---|---|---|---|
| W2, W6 | cross 128.0, 107.0, 85.1; legs 118.5, 97.0, 74.7 | cross 28.7 and about 46.4 (projected); legs 38.9, 20.4 | 14.35 to 18.05 (both) |
| W3, W5 | cross 141.5, 120.6, 98.7; legs 132.1, 110.5, 88.3 | cross 33.8 and about 57.3 (projected); legs 47.5, 23.4 | 15.0 to 19.3 |

- Slope is 1.10 everywhere except W2 and W6 below the deck (0.80).
- No X stands between the two decks.

**Piers**
- Pedestal: chamfered corners, 15.1 to 15.7 m along X by 36.5 m (W2) to 38.8 m (W5). Tops are 11.9 at the legs and 10.05 between them.
- W3, W5, W6 stand on a pointed-oval base about 30 to 33 m by 57 m. It slopes from 5.9 at the rim to 7.4 at the pedestal.
- W2 has no such base. It stands in a wharf deck at 3.76.

## Central anchorage W4
- **Base:** rim X ±36, abs(Y) 21.7, corners rounded. It rises from 5.9 to 7.45.
- **Body:** seven tiers, with corner pylons that stand forward at the ends. The table is in the last section.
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
- **Apparent diameter:** 1.0 to 1.1 m. The laser spot widens it. The drawing gives 28 3/4 inches, 0.730 m (H356).
- Two hand ropes run 1.0 m above each cable, 0.5 m to each side.
- **Between W1 and the San Francisco anchorage** the cables go down inside the land trusses, through both roads, and under the truss to X -1693, z 13.5 at the top. They sag: the slope is 0.144 at the anchorage and 0.194 at W1. No ropes hang there.
- **At Yerba Buena** they pass over saddles that stand on the walk beside the upper road. The hoods over these run from X 1444.4 to 1450 and come down from 56.3 to the walk.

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
- **W1 is a pier, not the anchorage.** Two shafts with a thin wall between them, not one block. X -1446.5 to -1434.6 (narrower above z 41: -1444.4 to -1436.5). abs(Y) is 15.65 at the base and 14.9 at z 40. Top 57.2, ground 3.8. The cables bend over it. An arched frame over the road (59.9 to 62) is a sign.
- **Land trusses, W1 to the anchorage:** deeper and wider. abs(Y) 10.8 to 12.1, bottom chord -10.4 to -11.5, top chord 0.1 to 1.25 ABOVE the road, panel 9.6 m, lower road still 8.05 m down.
- **Steel tower:** legs at X -1588.3 and -1559, abs(Y) 12, X-braced from z 22 to 38. Lower bracing on the cross faces.
- **Anchorage:** X -1747 to -1693. Two buttresses at the front lean from X -1694 (z 12) to -1702 (z 34.6); the middle stands back. The lower road enters it, and three openings a side stand between the roads. abs(Y) is 14.9 at the base and 13.0 at z 40; the rear block is 15.4, top 48.3.

## Yerba Buena end
- **Anchorage:** X 1431 (foot, z 25) to 1476.5, wider from 1461.7 on. abs(Y) 14.1 to 14.9, a step at 42.5, top 55.4 falling to 54.7 (1.3 m over the road).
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
- W6 below the deck is thin, but its strut and its legs are seen.

## Settled for the model

Each number carries its source: **scan**, **drawing** (State drawings in the HAER record, H### as in [published.md](published.md)) or **guess**. v is the height over the upper road at the same X. Errors are for the group they stand with. Scan faces and tops are good to 0.05 m and other scan numbers to 0.1 m where nothing is said. A drawing number is good to 0.1 m where it is written on the sheet and to 0.3 m where I scaled it.

The scripts are in `scripts/bay-bridge-west/`, those that import `sb.py`. `points.py` writes the points they read. The shapes below are drawn over the points in `fig/bay-bridge-settled-*.png`.

### 1. Yerba Buena: what the cables end in

They do not end in a face. Each cable passes over a cast saddle on the walk beside the upper road. A sloping steel hood covers the saddle. From there the cable dives through the slab into the anchorage, out of sight (H377, H376).

| Part | Numbers | Source |
|---|---|---|
| Cable top up to the hood | 56.2 at X 1438, 56.10 at X 1443.5 | scan |
| Hood, side profile (X, z) | (1444.4, 54.25) (1444.4, 56.32) (1446, 56.16) (1447, 55.85) (1448, 55.28) (1449, 54.51) (1450, 54.1) | scan, 0.03; both sides alike |
| Hood, abs(Y) | 9.35 to 10.65 | scan |
| Walk it stands on | z 54.25, abs(Y) 8.7 to 11.5 | scan |
| Upper road there | 54.14 at X 1438, 54.00 at 1444, 53.85 at 1450 | scan |

For the model: run the cable to X 1444.4 and close it with the hood as a prism. Nothing under the slab is needed.

### 2. Pier W1

Two shafts, one under each cable, joined by a thin wall. Each shaft is a main block with lower, longer wings. The upper road passes between the shafts' tops. The lower road lies on a beam between them.

| z | Main block X | Outer abs(Y) | Wings X | Wings abs(Y), west / east |
|---|---|---|---|---|
| 6.2 to 11 | -1445.08 to -1435.81 | 15.65 | -1447.0 to -1434.16 | 14.34 / 14.1 |
| 11 to 14 | -1444.37 to -1436.17 | 15.33 | -1446.6 to -1434.46 | 14.03 / 13.77 |
| 14 to 20 | -1444.49 to -1436.60 | 15.10 | -1446.42 to -1434.70 | 13.8 / 13.5 |
| 20 to 30 | -1444.32 to -1436.70 | 15.02 | -1446.31 to -1434.81 | 13.71 / 13.41 |
| 30 to 42 | -1444.30 to -1436.81 | 14.92 | -1446.18 to -1434.93, tops 39.95 / 41.35 | 13.57 / 13.27 |
| 42 to 46.4 | -1444.28 to -1436.51 | 14.85 | none | |
| 46.4 to 57.23 | -1443.93 to -1436.9 | 14.5 | none | |

All of that table is scan, 0.05.

| Part | Numbers | Source |
|---|---|---|
| Foot under the shafts | X -1450 to -1432.9, to abs(Y) 17.9, top 6.15; ground 3.6 | scan |
| Shafts' inner faces, up to z 46.4 | abs(Y) 7.28 | drawing H365; scan 7.2 to 7.3 at z 14 to 30 |
| Upper blocks' inner faces, z 46.4 up | abs(Y) 11.1 | scan, 0.15 |
| Wall between the shafts | X -1440.5 ±0.61; ±1.83 below about z 11 | drawing |
| Beam under the lower road | z 41.5 to 46.1, X -1440.5 ±1.83 (±2.34 at its ends) | drawing; scan sees its east face at -1438.7 |
| Cable bent, a post under each cable | X -1440.3, abs(Y) 10.06, 1.54 square, z 44 to 55 | drawing H366 |
| Strut between the two posts | z 50.87 to 52.1 | top scan and drawing, depth drawing |
| Saddle, top (X, z) | (-1443.3, 55.7) (-1443, 56.08) (-1441.5, 56.28) (-1440.4, 56.4) (-1438.5, 56.18) | scan, 0.05 |
| Saddle, abs(Y) | 9.55 to 10.6 | scan |
| Cable top east of it | 56.25 at X -1437.75, 56.29 at -1434.75, 56.44 at -1430.25 | scan |

The arch over the road at z 59.9 to 62.2 is a sign. Leave it out.

### 3. The land cables

Top of the cable: `z = 1.01034e-4 (X + 1570)² + 0.168885 (X + 1570) + 32.7425`, from X -1693 to -1443. Scan: 14,941 points, typical miss 0.03, greatest 0.06. A straight line would miss by 1.0. The centre is 0.37 under the top.

| X | -1693 | -1660 | -1620 | -1580 | -1540 | -1500 | -1460 | -1443 |
|---|---|---|---|---|---|---|---|---|
| Top | 13.50 | 18.36 | 24.55 | 31.06 | 37.90 | 45.06 | 52.54 | 55.82 |

- abs(Y) is 10.06, as over the bay (scan, 0.03). The cable runs inside the land truss, whose inner face is at 10.8 to 11, and outside the lower road at 9.3.
- Its centre passes the level of the truss's bottom at X -1521.5, the lower road at -1502.5 and the upper road at -1452.
- The upper road makes room for it. From X -1463.3 to W1 the road's edge steps in from abs(Y) 10.5 to 8.7 (scan).
- It enters the San Francisco anchorage's front at X -1693 to -1695, z 13 to 14 (scan). Run it 2 m into the block.
- No ropes hang from it.

### 4. The land trusses and the steel tower

A Warren truss with a post at every node, as over the bay, but its top chord stands above the road like a parapet.

| Part | Numbers | Source |
|---|---|---|
| Nodes, anchorage to leg A | X = -1703.66 + 9.605k, k 0 to 12, to -1588.41; even k low, odd k high | scan, 0.05 |
| Nodes over the steel tower | -1578.8 and -1569.0, both high; the panel between them has an X, crossing at -1573.9 | scan, 0.15 |
| Nodes, leg B to W1 | X = -1559.31 + 9.604k, k 0 to 12, to -1444.06; even k low, odd k high | scan, 0.05 |
| Bottom chord | v -10.38 to -11.5, abs(Y) 10.8 to 12.1 | scan |
| Top chord | v +0.1 to +1.25, abs(Y) 10.8 to 12.1 | scan |
| Diagonals and posts | 0.96 wide, abs(Y) 11 to 12 | scan |
| Ends of the chords | X -1705 on the anchorage's seat (34.58), X -1443 on W1's west wing | scan; seat's height drawing H360 |

The steel tower has two legs a side, A at X -1588.3 and B at X -1559.1.

| Part | A | B | Source |
|---|---|---|---|
| Leg, along X | -1589.13 to -1587.45 | -1559.93 to -1558.25 | scan |
| Leg, abs(Y) | 10.8 to 11.95, upright | the same | scan |
| Leg's foot and top | 9.95 to 38.0 | 10.85 to 38.8 | scan |
| Shoe: X ±1.7, abs(Y) 10.5 to 12.45, top | 9.95 | 10.85 | scan |
| Footing: X ±2.1, abs(Y) 9.5 to 13.7, top | 7.55 | 8.35 | scan |
| Ground | 5.5 | 5.5 | scan, 0.5 |
| Strut across, top; 0.8 along X | 9.85 | 10.65 | scan; its depth of 0.8 is a guess |
| Bars that rise from the feet to the middle, top | z = 24.04 - 1.27 abs(Y) | z = 24.8 - 1.25 abs(Y) | scan, 0.1; 0.7 deep, 0.85 along X |
| Bars from the middle up to the legs' tops | from z 24 at Y 0 to z 38 at abs(Y) 11 | from 24.8 to 38.8 | **guess**: the X mirrored |
| Strut across at the top | top 38.0 | top 38.85 | 26 scan points; depth a guess |

On each long side one X joins the legs: from A at 22.7 to B at 38.05, and from A at 37.2 to B at 23.7, crossing at X -1573.9 (scan, 0.1). Its bars are 1.0 deep and lie at abs(Y) 11 to 11.8.

### 5. San Francisco anchorage

All scan, both sides alike, except where it says otherwise.

| z | Main part, X -1729.4 to -1705, abs(Y) | Rear block, X -1747.4 to -1730, abs(Y) | Buttresses, abs(Y) |
|---|---|---|---|
| ground to 11.45 | 14.88 | 16.37 | 6.2 to 13.97 |
| 11.5 to 14.85 | 14.54 | 16.0 | 6.8 to 13.6 |
| 15.85 to 20 | 14.00 | 15.55 | 7.3 to 13.09 |
| 20 to 25 | 13.88 | 15.5 | 7.3 to 12.97 |
| 25 to 30 | 13.74 | 15.46 | 7.7 to 12.83 |
| 30 to 34.6 | 13.62 | 15.40 | 7.7 to 12.5 |
| 34.8 to 37.6 | 13.42 | 15.30 | none |
| 39 to 46 | 13.0 | 14.93 | none |
| 46 to the top | none | 14.65 | none |

- **Ground:** 4 at the front, rising to about 6 at the rear, higher on the banks.
- **Buttress front:** upright at X -1693.22 up to 11.45. Ledges at 14.85 and 15.85, X -1694.1 to -1695.5. Above that x = -0.334 z - 1690.77 to the seat at 34.58 (seat: drawing).
- **Between the buttresses:** the wall stands back at X -1700.2 up to z 11 (scan), then leans 1 in 8 (drawing; the scan is thin here).
- **Top:** side walls 45.75 to 45.95 at abs(Y) 10.4 to 13.0. Rear blocks beside the road 48.15 (X -1746) to 48.6 (X -1731) at abs(Y) 10.26 to 14.65. Front blocks X -1705.7 to -1699.1, abs(Y) 10.0 to 13.05, top 47.45.
- **Lower road's mouth:** abs(Y) under 10.36, z 38.2 to about 44.4 (drawing H360, H361).
- **Side openings between the roads, three a side:** X -1727.8 to -1722.6, -1721.0 to -1716.4 and -1714.6 to -1710.1, z 38.95 to 43.9.

### 6. Yerba Buena anchorage

| Part | Numbers | Source |
|---|---|---|
| Two front pylons | abs(Y) 6.71 to 13.41; face x = 0.2496 z + 1424.84 (1431.1 at z 25), top 41.85 | widths drawing H376, face scan |
| Wall between them | X 1434.4 at z 21 to 1436.7 at z 41.9 | drawing; not seen |
| Second front, abs(Y) 14.1 to 14.85 | X 1434.6 at z 28 to 1437.3 at z 42, top 42.55 | scan |
| Front above 42.55 | X 1437.6, abs(Y) 11.6 to 14.1 | scan |
| Sides | abs(Y) 14.85 up to 42.55, 14.5 up to 46.3, 14.2 above | scan, 0.1; +Y side 0.1 less, -Y side 0.1 more |
| Tops of the side walls | abs(Y) 11.5 to 14.1, z 55.42 at X 1439, 54.93 at 1460 | scan |
| Wider part | X 1461.7 to 1476.5, abs(Y) 16.75 below 45.35 and 16.35 above, top 54.75 | scan |

- The truss ends at X 1436.98. The lower road passes over the front wall and in between the side walls, at 8.05 under the upper road.
- Ground beside it, +Y / -Y (scan): X 1430 24.1 / 27.4; 1442 32.7 / 34.5; 1454 40.3 / 39.7; 1466 45.6 / 42.5; 1472 45.4 / 43.8.

### 7. The main truss's nodes, and where it ends

Every diagonal was found. Each span starts and ends on a low node at its support, with high nodes between and a post at each. X = first + panel × k; even k is low, odd k is high (scan, 0.03).

| Span | First | Panel | k | Last |
|---|---|---|---|---|
| W1-W2 | -1437.15 | 9.2375 | 0 to 38 | -1086.12 |
| W2-W3 | -1081.25 | 9.2027 | 0 to 76 | -381.85 |
| W3-W4 | -376.97 | 9.2372 | 0 to 38 | -25.95 |
| W4-W5 | 25.91 | 9.2378 | 0 to 38 | 376.95 |
| W5-W6 | 381.83 | 9.2016 | 0 to 76 | 1081.15 |
| W6-Yerba Buena | 1085.88 | 9.2395 | 0 to 38 | 1436.98 |

- **At the towers** the chords stop 2.4 m from the tower's centre. They do not run on through it (drawing: 2.32).
- **At W4** they stop at X ±25.9, over the ledge at 67.75 and just short of the walls at ±24.3.
- **Ropes:** a group at every node but the two end ones, so the first is 11.6 to 11.8 m from a tower's centre (scan, wherever a rope is over 3 m long). Near the low points ropes under about 1 m between cable and barrier cannot be told apart from it. That there are groups there too is from the drawing's regular spacing.

### 8. Towers, piers and W4

**Leg section by height.** A core 2.4 m wide along X (±1.2) and a wing piece crossing it. Scan, 0.05, both legs and both towers of a pair together.

| z | W2, W6: core outer abs(Y) | wing outer abs(Y) | wing half X | W3, W5: core outer abs(Y) | wing outer abs(Y) | wing half X |
|---|---|---|---|---|---|---|
| 14 | 15.26 | 13.83 | 4.68 | 15.84 | 14.07 | 4.82 |
| 20 | 14.91 | 13.63 | 4.27 | 15.51 | 13.89 | 4.47 |
| 29.5 | 14.45 | 13.43 | 3.86 | 14.98 | 13.69 | 4.00 |
| 41 | 13.98 | 13.18 | 3.48 | 14.47 | 13.45 | 3.60 |
| 47 | 13.81 | 13.06 | 3.34 | 14.25 | 13.34 | 3.45 |
| 60 | 13.59 | 12.81 | 3.15 | 13.85 | 13.10 | 3.27 |
| 90 | 12.90 | 12.14 | 2.89 | 13.21 | 12.48 | 2.92 |
| 114 | 12.39 | 11.63 | 2.59 | 12.69 | 11.99 | 2.66 |
| 129 | 12.08 | 11.32 | 2.43 | 12.40 | 11.68 | 2.52 |
| 147 | none | none | none | 12.03 | 11.29 | 2.34 |

- **Inner faces above the roads:** the wing is 2.14 deep across Y (W2, W6) or 2.28 (W3, W5); the core is 3.65 or 3.77 (scan, 0.1).
- **Inner faces below the roads:** thinly seen. At the foot the core is 5.22 deep (W2, W6) or 5.79 (W3, W5) and the wings keep their depth (drawing H382). Take the depth as running evenly from there to the road.

**Tower top.** All four are alike. h is the height over the leg-top walkway: 136.8 (W2, W6) or 150.4 (W3, W5). Scan, 0.07, unless stated.

| Part | X from the centre | abs(Y) | h |
|---|---|---|---|
| Top strut, a plate girder | ±1.35 | 0 to 7.9 | -1.15 to 1.3 (depth of 2.45 drawing H386, scan agrees) |
| Low girder on it | ±1.3 | 0 to 7.9 | 1.3 to 2.2 |
| High girder | ±1.3 | 0 to 7.9 | 4.75 to 5.65 |
| Two posts between the girders | ±1.3 | 3.9 to 5.1 | 2.2 to 4.75 |
| Beacon's pillar | ±1.3 | 0 to 0.95 | 1.3 to 7.57 |
| Housing, inner shoulder | ±1.2 | 7.9 to 8.75 | up to 5.65 |
| Housing, middle | ±2.4 | 8.75 to 11.15 | up to 6.53, sloping to 6.2 at its two ends from X ±1.6 |
| Housing, outer shoulder | ±1.2 | 11.15 to 11.93 | up to 5.55, 5.33 at the edge |
| Cover where the cable enters | 2.4 to 3.5 | 9.2 to 10.9 | top 3.55 to 3.2; its underside, 1.2, is a guess |

The openings between the girders are real holes, 2.5 m high. The beacon's lamp and rail reach 9.15. Leave them out.

**Struts**

| | W2, W6 | W3, W5 | Source |
|---|---|---|---|
| Over the pier, z | 14.35 to 18.05 | 15.05 to 19.35 | scan; W6 alone reads 14.4 to 18.0 |
| Over the pier, X | ±1.25 | ±1.25 | scan |
| At the upper road, centre and depth | 63.8, 1.54 | 77.4, 1.54 | drawing H382; hidden by the floor |
| At the lower road, centre and depth | 54.8, 2.45 | 68.4, 2.45 | drawing H382; not seen |

**Piers**

| | W2 | W3 | W5 | W6 | Source |
|---|---|---|---|---|---|
| Lower step, half X / half Y, top 10.05 | 7.55 / 18.25 | 7.85 / 18.83 | 7.85 / 19.4 | 7.55 / 18.55 | scan |
| Upper step round each leg, half X / outer abs(Y), top 11.9 | 7.25 / 17.95 | 7.55 / 18.5 | 7.55 / 19.05 | 7.25 / 18.2 | scan |
| Upper step begins at abs(Y) | 7.4 | 7.4 | 7.4 | 7.4 | scan, 0.2; W6 from W2 |
| Corners cut from (half X, abs(Y)) to (abs(X), half Y) | 16.1 to 3.7 | 16.4 to 3.7 | 17.1 to 3.7 | 16.4 to 3.8 | scan, 0.15 |
| Stands on | the wharf, 3.76 | its base | its base | its base | scan |

The side between the legs stands back 0.4 (W2: 0.4 to 0.9). That may be left out.

The bases of W3, W5 and W6 have an upright wall from the water to 5.85, then a slope up to 7.4.

| | W3 | W5 | W6 |
|---|---|---|---|
| Sides, X from the pier's centre, to abs(Y) 18 | -16.55 / +16.85 | ±14.7 | -15.6 / +16.0 |
| Half X at abs(Y) 20 / 22 / 24 / 26 / 28 | 15.8 / 14.4 / 11.7 / 8.5 / 5.1 | 14.3 / 13.3 / 10.9 / 7.5 / 4.3 | 15.0 / 13.8 / 11.3 / 7.9 / 4.3 |
| Tip, abs(Y) | 28.8 | 28.4 | 28.35 |
| The slope's top edge, abs(Y) / abs(X) | 21 / 9.5 | 22 / 8.5 | 21 / 8.5 |

All scan, 0.1.

**W4.** The corners of the body are square, not rounded. At each corner a pylon stands forward at the ends and a little back at the sides. Each tier leans in slightly; these are the faces at mid-height (scan, 0.05).

| z | Side abs(Y), middle / corner | End abs(X), pylons / between them |
|---|---|---|
| 7.45 to 20.85 | 13.50 / 13.19 | 29.67 / 28.4 |
| 20.85 to 26.95 | 13.16 / 12.86 | 29.17 / 27.77 |
| 26.95 to 30.65 | 12.96 / 12.66 | 28.77 / 27.28 |
| 30.65 to 62.95 | 12.35 / 12.04 | 28.08 / 26.6 |
| 62.95 to 67.75 | 12.04 / 11.73 | 27.55 / 26.0 |
| 67.75 to 70.45 | 11.87 / 11.58 | 24.6 (scan, 10 points) |
| 70.45 to 72.45 | 11.38 / 11.32 | 24.55 |

- **Where the faces change:** on the sides at abs(X) 22.75, 20.5 in the tier from 62.95 and 18.3 in the one from 67.75 (scan). At the ends at abs(Y) 5.2 (foot) to 6.1 (top) (drawing H370).
- **Ends between the pylons above z 40:** not seen. They follow the pylons' lean (guess, 0.2).
- **Walls beside the upper road:** abs(Y) 9.1 to 11.12, X ±24.3, from 72.45 up. Top 84.46 at X ±23, 84.53 at ±20, 84.96 at ±2.5, falling to 83.55 at ±24. Four ribs a side at X ±5 and ±15 stand 0.3 to 0.5 further out and 0.7 higher. All scan. They hold the cables from X ±24.
- **Base:** X -36.5 to +35.75, Y -21.5 to +21.8, corners round with a radius of 6.1, an upright wall to 5.87. It slopes from there to 7.45 at abs(Y) 15.5 and abs(X) 30.3 (scan, 0.1; radius scan and drawing).

### The lower road

Confirmed: 8.05 m under the upper road from X -1693 to 1447. Half of the readings lie within 0.05 of it and 98 in 100 between 7.95 and 8.10.

| Stretch | Land | W1-W2 | W2-W3 | W3-W4 | W4 | W4-W5 | W5-W6 | W6-Yerba Buena |
|---|---|---|---|---|---|---|---|---|
| Middle value | 8.08 | 8.02 | 8.05 | 7.98 | 8.03 | 8.05 | 8.05 | 8.05 |

- `scripts/bay-bridge-west/lower-road.csv` holds the thinned readings: `x,z,count,under_upper`, 104 rows of 20 m, 22,334 points. Only points inside the kerb count, abs(Y) under 8.6. The truss's chord starts at abs(Y) 9.5 and is 1.2 m lower.
- Nothing is seen in some stretches. The long ones are X -1548 to -1454, -1403 to -1198, -805 to -637, -165 to -24, 473 to 694 and 1021 to 1362.
- **Width:** 9.3 to each side is right over the bay. Over land the real road is wider, to abs(Y) 10.4, with barriers to 11 (scan). There 9.3 leaves a gap of 1.5 m to the truss, but it keeps the road clear of the land cables.

### What is still a guess

- The upper half of the X on the steel tower's two cross faces, and the depths of its struts.
- The underside of the cable covers on the tower tops.
- W4's end walls between the pylons above z 40.
- How the legs' depth changes between the foot and the roads.

Everything else comes from the scan or a drawing.
