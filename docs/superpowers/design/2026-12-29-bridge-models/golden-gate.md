# The Golden Gate Bridge, measured in the 2023 LiDAR

**Verdict.** The scan is good enough to build the whole bridge from: towers, cables, ropes, truss, arch, pylons and bents all show. My corridor (75 m each side) holds 32.9 M points in all classes. The one part you must take from elsewhere is the towers' bracing below the deck, which it does not show. Unless marked "inferred", numbers are measured, and I looked at the pictures behind them.

## Frame
- `+proj=aeqd +lat_0=37.8197541 +lon_0=-122.4785486 +ellps=WGS84`, then turned. +x = u, along the axis at bearing 354.705° (north). +y = v, to the left (west). z is NAVD88 m.
- The origin is midway between the tower shafts. Tower centres are u = ±640.21, v = 0 ±0.05 (span 1280.4).
- Error of a sharp face or flat top is about ±0.05 m (scatter and agreement between towers, not a survey check). Open steelwork is ±0.1 to 0.2.
- **Drawn deck line against the scanned road:** median 0.015 m, 5th to 95th centile ±0.07. So "road" below is the drawn deck top.
- **Road z by u:** -1090 63.2 | -985 66.3 | -640 74.9 | -320 79.8 | 0 81.64 | 320 80.1 | 640 74.95 | 985 66.4 | 1090 66.9. In the main span, z = 81.67 + 2.5e-4u - 1.687e-5u² (rms 0.05).

## 1. Towers (the two agree to 0.1 m)
Each leg is a stepped cross, a union of rectangles given as |du| ≤ a, |v| from b to c:

| z | core | middle | outer | points on legs, S / N |
|---|---|---|---|---|
| 13.3-20.4 (base) | 8.0, 11.2-16.35 | 4.8, to 17.4 | 2.7, to 18.5 | 3.0k / 2.0k |
| 21.3-121.6 | 6.92, 12.07-15.3 | 3.74, 11.03-16.36 | 1.6, 10.0-17.42 | 45k / 22k |
| 122.5-161.4 | 5.86, 12.07-15.34 | 2.65, 11.0-16.42 | 1.6, 10.0-17.44 | 18k / 11k |
| 162.2-193.8 | 4.79, 12.07-15.36 | 2.66, 11.05-16.43 (inner step stops at 178) | none | 6.5k / 7.3k |
| 194.6-223.7 | 3.73, 12.07-15.36 | none | none | 5.8k / 7.4k |

- **Setbacks** are sloped ledges at 20.4-21.3, 121.6-122.5, 161.4-162.2 (outer step 162.4-163.2) and 193.8-194.6 (outer step 194.6-195.4).
- **Collars** stand about 0.5 m proud at 126.5-127.9 and 166.5-168.0.
- **Leg spacing** is 27.4 between core centres (v = ±13.7). The clear opening is 24.1 between cores, about 20 between the outer steps low down.
- **Leg cap:** 223.7-225.1 (|du| ≤ 4.4, |v| 11.5-16). The cable housing rises to 227.4; the light on top reaches 230.2 (scattered points to 231.9). Cap top = road + 150.2, light = road + 155.
- **Four struts above the deck.** Each is a flat web at |du| 2.3 with flanges at |du| 2.55 (3rd and 4th: 2.2 and 2.3), so 4.6 to 5.1 m thick:

| strut | bottom | top at middle | top at the legs | top above road |
|---|---|---|---|---|
| 1 | 110.0 | 121.1 | 122.4 | 46 |
| 2 | 149.6 | 160.2 | 161.5 | 85 |
| 3 | 183.3 | 192.5 | 193.7 | 118 |
| 4 | 214.4 | 222.7 | 223.7 | 148 |

- The strut tops rise in steps at |v| 5.5, 8 and 9.5 (4th: 7.5 and 11).
- **Haunches** under the struts (|v|, z). Strut 1: (5.5, 109) (7.3, 106) (8.5, 103) (8.8, 100) (9.2, 94). Strut 2: (6, 148.6) (8, 147.5) (9, 145) (9.3, 142). Struts 3 and 4 have small ones only (|v| 10.2-12 at z 178-181; 11.4-12 at z 207-212).
- **Bracing below the deck is not shown.** The two towers together give under 50 points between the legs at z 17-66, though the legs themselves show from 13 to about 55-60.
- **Platform round the legs:** underside z 64.9, |du| < 11.5. The sidewalk goes round the outside of each leg to |v| 21, z 75.5.
- **Piers (both):** top 13.2. Half sizes at the top are 9.9 along by 20.4 across, at the water 10.8 by 21.2. The ends are chamfered (18.6 at |du| 7-10, 20.7 at |du| < 4). The north pier stands at the shore.
- **South fender:** a closed ring, pointed east and west, top 4.43 (35k points), about 3 m wide:

| v | 0 | 10 | 20 | 25 | 30 | 35 | 40 | 43 |
|---|---|---|---|---|---|---|---|---|
| \|du\| inner-outer | 20.6-23.5 | 20.7-23.5 | 19.7-22.9 | 18.5-21.6 | 15.7-19.5 | 11.5-15.8 | 4.9-10.8 | to 6.3 |

- The fender's tips are at v = ±45.3. It carries a hut at du 19.8-23.3, v -1..3.5, top 17.1. A footbridge at du = -8 joins the pier on the south tower's side.

## 2. Main cables (top of cable; the centre is about 0.5 lower)
Cables run at v = ±13.71 ±0.03, so 27.42 apart. Mean of the two (they differ by ≤0.02 in the side spans, by 0.17 at midspan with the east one higher):

| u | -980 | -940 | -900 | -860 | -820 | -780 | -740 | -700 | -660 |
|---|---|---|---|---|---|---|---|---|---|
| S side | 69.39 | 83.83 | 99.42 | 116.1 | 133.9 | 152.8 | 172.8 | 194.0 | 216.4 |

| u | -600 | -540 | -480 | -420 | -360 | -300 | -240 | -180 | -120 | -60 | 0 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| main | 210.0 | 185.8 | 164.3 | 145.5 | 129.3 | 115.7 | 104.6 | 96.0 | 89.8 | 86.1 | 84.9 |

- The north half mirrors these to +0.1 to 0.35 m. The north side span reads +0.1 to 0.2.
- **Low point:** top 84.92, centre about 84.4, road + 2.8 for the centre. **At the tower axis:** top 227.8, centre about 227.3 (extrapolated over the last 5 m). Sag 142.9.
- **Fit of the top, main span:** a plain parabola 84.74 + 3.471e-4u² has rms 0.21 and is up to 0.65 low at the towers. With t = u/640.21, z = 84.97 + 0.37t + 139.91t² - 0.29t³ + 2.91t⁴ has rms 0.058.
- **Side spans:** 746.95 + 1.0363u + 3.520e-4u² south and 744.90 - 1.0310u + 3.488e-4u² north, rms 0.02.
- **Apparent diameter** is 1.2 to 1.3, blurred by the beam. The real figure is about 0.93 (from memory, not the scan).
- **South end:** the cable meets pylon S2 at u -981, z 69. It bends slightly and runs straight under the deck through the arch: centre 65.0 at u -992 to 33.5 at u -1091, where it enters pylon S1. That it ends in the anchorage behind S1 is inferred.
- **North end:** it passes pylon N1 at z 69, then 65.4 (u 992) to 59.6 (u 1010), where it enters the housing's sloped face.
- Two hand ropes run 1.0 m above each cable, 0.5 to each side.

## 3. Suspenders
They are visible: about 9 points a metre, median 370 a rope group, 97k in all. Every one longer than about 5 m is there but one (west, u 945).
- **Spacing:** 15.217 in the main span (u = 15.217i - 0.10, i = -41..41), 15.20 in the side spans, and 16.1 from tower axis to the first.
- **Side spans:** S from -656.2 to -945.0, N from 656.2 to 945.1.
- Each is a group of ropes in a footprint of 0.6 by 0.55 (|v| 13.43-13.99). Single ropes cannot be told apart. Within |i| ≤ 9 they are too short to judge.

## 4. Stiffening truss
It is a Warren truss with verticals, and the diagonals are clear. Same section in all three spans, following the road.
- **Heights against the road:** top chord -0.45 to about -1.6, bottom chord -8.22 to -9.3. So 8.8 overall and about 7.7 between chord centres. The drawn slab's underside (-1.5) meets the top chord's underside.
- **Width:** chord faces |v| 13.3 and 14.35, so 28.7 outside. The slab ends at |v| 13.3, just inside.
- **Panel:** 7.61. Diagonals meet at the top at each suspender and at the bottom midway.
- **Deck across:** curb at |v| 9.7, sidewalk +0.33 out to 13.1, outer rail +1.5, inner rail +1.6 at |v| 10, median barrier +0.8.
- It ends at pylons S2 and N1 and stops short of each tower (|du| about 11).

## 5. South end
- **Pylons,** each a pair of shafts joined below the deck. Above the road each shaft has three stepped tops:

| | u | outer \|v\| | tops: low / middle / high | high block |
|---|---|---|---|---|
| S1 | -1101.1..-1091.2 | 18.6 at z 8 to 17.6 at z 62 | 69.1 / 70.9 / 72.6 | u -1098.7..-1093.6, \|v\| 13.6-16.2 |
| S2 | -991.4..-981.3 | 18.9 at z 8 to 17.6 at z 62 | 72.3 / 74.2 / 75.9 | u -988.9..-983.8, \|v\| 13.6-16.2 |

- The low blocks lie at |v| 14.5-17.4. The middle block reaches in to |v| 12.2. S2's base is at z 5. S2 has an opening between v -6 and 6 at least below z 28; S1's middle is hidden.
- **Arch:** two ribs at |v| 15.2-16.1, 13 panels of 7.5 between u -1090.05 and -992.55. The springing is at about z 10.5, 1 m from the pylon faces. Tops of the chords at nodes 0-6 (the other half mirrors):

| node | 0 | 1 | 2 | 3 | 4 | 5 | 6 |
|---|---|---|---|---|---|---|---|
| lower | ~10.5 | 24.4 | 32.2 | 37.6 | 41.2 | 43.5 | 44.8 |
| upper | 28.2 | 34.7 | 40.0 | 43.6 | 46.2 | 48.0 | 48.9 |

- The crown is 16 below the road. Verticals stand at every node up to the deck truss (|v| 15.2-16.1, top -0.85, bottom chord top -8.45). The deck is wider here, |v| to 15.
- **South bents** (corner points): A (-1147.5, 8.8) (-1138.2, 9.6) (-1136.7, -9.5) (-1146.0, -10.2), 9.3 by 19.1, turned 4.5°, standing on 27.6. B (-1193.9, 1.5) (-1184.6, 3.6) (-1180.5, -15.1) (-1189.7, -17.2), 9.5 by 19.2, turned 12.5°, on 27.6, seen to 51. A third near u -1262..-1240, ground 41 to z 50, is only roughly seen. Cross-members on A at 36.5, on B at 36.1 and 42.8. Truss bottom chord about road - 9 (329 points, weak).
- **South anchorage housing:** flat top 27.55 (82k points) from u -1200 to -1101, rising to 31.5 against S1. West wall at v 16.9; from u -1159 to -1200 it steps out to 21.4 (22.5 at the foot). East wall at v -17, buried in the hill south of about u -1175.

## 5b. North end
- **N1:** u 982.0..991.1, |v| 11.8-16.3 above z 57 and 17.5 below, tops 72.2 / 74.1.
- **N2:** u 1081.7..1090.7, |v| 18.3-23.4, tops 72.8 / 74.7.
- **Housing** between them: walls |v| 19.24 up to the road. Its south face leans from u 998.5 at z 34 to 1011.6 at z 63. A lower ledge at z 50.7, |v| 22.9, runs u 1048-1082.
- **Bents,** 16.0 by 23.55, turned 0°, 0° and 13°: u 1142.5-1158.5; u 1211.1-1227.2; and corners (1279.4, -2.3) (1274.1, 20.7) (1289.7, 24.3) (1295.0, 1.3). The first two span v -8.7..14.8 with leg lines at -8.5, 7.1 and 14.4. That is **off centre under a deck centred on v 0**; I checked it in plan.
- Their cross-members, first bent 25.0, 31.6, 38.0, 44.5, 50.9, 57.4; second 23.3, 30.5, 37.5, 44.7, 51.7, 58.8; third 27.7, 34.2, 40.6, 47.2, 53.6, 60.1. Ground 14-24.

## 6. To leave out
- **Nets** (or the owner's choice): |v| 15-21, road - 6.7 rising to -6.2 outside, on nearly the whole length. Gaps at the south tower (west side also about u 660-680).
- **Work platforms** under the truss, out to |v| 23 and down to road - 14: u -932..-912, -612..-582, -520..-500, -8..14, 606..~625, and one at 684..696.
- **East walkway** at |v| 16-24, z 53-63, beside the arch and both viaducts. I read it as temporary, which is inferred.
- **Scaffold** on the south tower, z 179-198, du +5..+10.
- Vehicles, loose points in the air near both towers, trees, Fort Point (z 5-22, u -1070..-1010), and cars and sheds on the housing.
- **Lamps** are real: every 45.6 at u = ±22.8, ±68.5 and so on, |v| 13 with arms in to 10.7, top road + 7.9.

## What the scan does not show
Tower bracing below the deck, single ropes, true cable thickness, the truss's inside and the floor beams (3 points a metre), S1's middle, and the upper parts of the south bents.
