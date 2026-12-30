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
- **Leg cap:** 223.7-225.1 (|du| ≤ 4.4, |v| 11.5-16). On it, narrower (section 7): a saddle to 226.15, a post to 229 and the light to 230.2 (scattered points to 231.9). Cap top = road + 150.2, light = road + 155.
- **Four struts above the deck.** Each is a flat web at |du| 2.4, 2.35, 2.15 and 2.2 with flanges 0.5 deep at |du| 2.55 (3rd and 4th: 2.3), so 4.6 to 5.1 m thick:

| strut | bottom | top at middle | top at the legs | top above road |
|---|---|---|---|---|
| 1 | 110.0 | 121.1 | 122.4 | 46 |
| 2 | 149.6 | 160.2 | 161.5 | 85 |
| 3 | 183.3 | 192.5 | 193.7 | 118 |
| 4 | 214.4 | 222.7 | 223.7 | 148 |

- The strut tops rise in steps at |v| 5.5, 8 and 9.5 (3rd: 6.5, 9 and 10.5; 4th: 7.5 and 11).
- **Haunches** under the struts (|v|, z). |du| 2.3 for struts 1 and 2, 2.0 for 3 and 4. Strut 1: (5.5, 108.6) (7.5, 107.2) (8, 105.7) (8.4, 103.9) (8.8, 101.5) (9.2, 99.4) (9.3, 94). Strut 2: (6, 148.6) (8, 147.5) (9, 145) (9.3, 142). Struts 3 and 4 have small ones only (|v| 10.2-12 at z 178-181; 11.4-12 at z 207-212).
- **Bracing below the deck is not shown.** The two towers together give under 50 points between the legs at z 17-66, though the legs themselves show from 13 to about 55-60.
- **Floor round the legs:** z 64.85, |du| < 11.6, |v| to 18.6, a rail 1.1 over its edge. A work floor of 2023, not the bridge's (section 6). The sidewalk goes round the outside of each leg to |v| 21, z 75.5.
- **Piers (both):** top 13.2. Half sizes at the top are 9.9 along by 20.4 across, at the water 10.8 by 21.2. The ends are chamfered (18.6 at |du| 7-10, 20.7 at |du| < 4), and there is a shoulder at z 4.2 (section 7). The north pier stands at the shore.
- **South fender:** a closed ring, pointed east and west, top 4.43 (35k points), about 3 m wide, its middle 0.17 north and 0.1 east of the tower's (a finer ring is in the table of sizes):

| v | 0 | 10 | 20 | 25 | 30 | 35 | 40 | 43 |
|---|---|---|---|---|---|---|---|---|
| \|du\| inner-outer | 20.6-23.5 | 20.7-23.5 | 19.7-22.9 | 18.5-21.6 | 15.7-19.5 | 11.5-15.8 | 4.9-10.8 | to 6.3 |

- The fender's tips are at v = ±45.45, inside ±42.4. It carries a hut at du 19.7-23.4, v -1..3.5, top 7, and a mast on it to 17.1. A footbridge at v = -8.3 (|du| 10 to 20.7, floor z 3.2) joins it to the pier, on the tower's north side.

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
- It ends at pylons S2 and N1 and stops short of each tower (|du| about 11). The diagonal of each short end panel keeps the others' slope, so it meets the end post part of the way down.

## 5. South end
- **Pylons,** each a pair of shafts joined below the deck. Above the road each shaft has three stepped tops:

| | u | outer \|v\| | tops: low / middle / high | high block |
|---|---|---|---|---|
| S1 | -1101.2..-1091.15 | 18.8 at z 8 to 17.62 at z 62 | 69.1 / 70.9 / 72.6 | u -1098.75..-1093.5, \|v\| 13.55-16.25 |
| S2 | -991.45..-981.36 | 18.85 at z 8 to 17.65 at z 62 | 72.3 / 74.2 / 75.9 | u -988.9..-983.8, \|v\| 13.55-16.25 |

- |v| here is from the pylons' own middle, 0.13 east of the axis. A notch 3.8 wide is cut into the outer faces from the top, and a slot 1.3 wide below it: their feet are in section 7.
- The low blocks lie at |v| 14.33 out to the face. The middle block runs from |v| 12.37 out and stands 1.2 in from both faces: u -990.2..-982.5 on S2, -1099.9..-1092.4 on S1. S2's base is at z 5. S2 has an opening between v -6 and 6 at least below z 28; S1's middle is hidden.
- **Where the truss meets S2:** its top chord runs on past the face, to the middle block (195 points at |v| 13.3-14.35, to u -982.3). Its bottom chord ends in the shaft.
- **Arch:** four ribs. The outer two are at |v| 15.2-16.1; the inner two have their middle at |v| 6.475 (published 12.95 apart; 6,943 points, densest at 6.4 to 6.8), and their chords, posts and diagonals at the outer ribs' heights. All have 13 panels of 7.5 between u -1090.05 and -992.55. The springing is at about z 10.5, 1 m from the pylon faces. Tops of the chords at nodes 0-6 (the other half mirrors):

| node | 0 | 1 | 2 | 3 | 4 | 5 | 6 |
|---|---|---|---|---|---|---|---|
| lower | ~10.5 | 24.4 | 32.2 | 37.6 | 41.2 | 43.5 | 44.8 |
| upper | 28.2 | 34.7 | 40.0 | 43.6 | 46.2 | 48.0 | 48.9 |

- The crown is 16 below the road. Verticals stand at every node up to the deck truss (|v| 15.2-16.1, top -0.85, bottom chord top -8.45). The deck is wider here, |v| to 15.
- **The arch's bars:** south to north, with 5c's letters, `FFFFFFXRRRRRR`: each falls towards the crown, and the middle panel has both. A panel has 180 to 316 points on its bar on an outer rib and 15 to 124 on an inner one; in the middle one 230 and 231. The truss over the arch has `RFRFRFXRFRFRF`: 65 to 219 points on each bar, 168 and 103 in the middle.
- **The arch's end panels** have more, mirrored at the north end. All four ribs: a bar from the end post at z 19.3 to node 1's lower chord (260 and 305 points outside, 129 and 137 inside) and a short one from z 18.7 on the post down to the lower chord at about u -1087, z 17.3 (85 and 84 outside, 14 and 36 inside). The inner ribs alone: a bar from the post at z 38.9 to node 1's upper chord at z 34.8 (45 and 32 points; none on the outer ribs).
- **The arch's end posts** are wider than the others (about 0.6): u -1090.42..-1089.37 outside (491 points), -1090.25..-1089.55 inside (70), mirrored at the north end.
- **Level struts** cross from rib to rib at both chords' nodes, and at the bottom chord of the truss over the arch: top at road -8.7, seen from |v| 11 to 14 at nodes 1 to 8, 11 and 12 (10 to 24 points each).
- **Ledges** carry the outer ribs' feet, against S1 (u to -1089.1) and S2 (u from -993.5): |v| out to 17.7, top 9.3 at the pylon and 8.2 at the edge (175 and 162 points).
- **South legs** A and B stand on this housing, a third on the hill behind it. They and the road's truss are in 5c.
- **South anchorage housing:** flat top 27.55 (82k points) from u -1200 to -1101. Two blocks stand on it against S1, at |v| 12.2-15.1: level at 29.3 from u -1113.1, then rising 0.306 a metre from u -1109.5 to 31.9 at S1's face (1,993 points in the west, 806 in the east; between u -1103.6 and -1101 the mean is 31.5). The roof between the blocks stays at 27.55. West wall at v 16.86 north of u -1133, then out to 18.1 at -1160; south of there a block steps out to 21.33 (22.25 at z 12), its faces leaning. East wall at v -17.02, out to -20.5 at u -1175 and -26.5 at -1200, buried in the hill south of about u -1175.

## 5b. North end
- **N1:** u 982.15..991, |v| 11.78-16.27 above a ledge that slopes from z 57 to 55.3, 17.5 below. Four corners stand to 72.2 round a block, u 983.4..989.8, |v| 12.37-15.1, to 74.1.
- **N2:** u 1081.75..1090.75, |v| 18.3-23.35 (23.65 at z 30: the face leans). Corners to 72.75 round a block, u 1083..1089.5, |v| 19.42-22.15, to 74.7.
- **Housing** between them: walls |v| 19.24 up to the road. Its south face leans from u 1002.55 at z 35 to 1011.65 at z 63. A lower ledge at z 50.7, |v| 22.9, runs from u 1049.7 to 1082; its south end leans out to 1045.6 at z 38.
- **Two walls between N1 and the housing:** flat outer faces at |v| 11.63, from N1's north face (u 991.1) to the housing's leaning one. The west one shows from the ground (55.2) to its top edge, z 63.2 at u 992 and 62.9 at 1008, 3.0 under the road all the way (1,215 points). The east one shows from 33 to 54.2, and at 60.4 beside N1 (757 points). No point lies between them.
- **N2's seat:** a block between the shafts, top z 56.55, v out to 8.55, u to 1090.57. The wall between the shafts has its face at u 1089.53, seen from z 27 to 65, and a thin walk at 50.6 (left out).
- **The bents' zigzags:** on each side of a bent, one line of bars runs up between a leg and the thinner post beside it and turns at every cross-member: at the post at the 1st, 3rd and 5th, at the leg at the 2nd, 4th and 6th. Between the west and the middle legs they turn at the west leg at the odd ones. Each lowest bar was fitted, 55 to 337 points. It meets its leg at (south leg, north leg):

| bent | west | middle | east |
|---|---|---|---|
| first | 23.6, 20.0 | 21.1, 16.8 | 16.8, 14.9 |
| second | 18.7, 19.3 | 17.9, 17.8 | 14.9, 14.9 |
| third | 22.5, 23.6 | 21.7, 23.2 | 20.5, 23.1 |

- **Bents,** 16.0 by 23.55, turned 0°, 0° and 13°: u 1142.5-1158.5; u 1211.1-1227.2; and corners (1279.4, -2.3) (1274.1, 20.7) (1289.7, 24.3) (1295.0, 1.3). The first two span v -8.7..14.8 with leg lines at -8.5, 7.1 and 14.4 (the legs' own centres: -8.3, 6.95 and 14.3, see 5c). That is **off centre under a deck centred on v 0**; I checked it in plan.
- Their cross-members, first bent 25.0, 31.6, 38.0, 44.5, 50.9, 57.4; second 23.3, 30.5, 37.5, 44.7, 51.7, 58.8; third 27.7, 34.2, 40.6, 47.2, 53.6, 60.1. Ground 14-24.

## 5c. The viaducts

Made by `scripts/golden-gate/viaducts.py`, which stands alone. It prints the readings; sums, differences and guesses are made here. "Points" counts the points behind a row, all of them the scan's. **Measured:** the thing shows and could be read again. **Weak:** a few points, or it follows from something else that shows. **Guess:** nothing shows it. **From the drawing:** set by a published length, not read. **Choice:** decided for the model.

- **The truss is straight from leg to leg,** under a road that curves. Joints are therefore given in (u, v), to be joined by straight lines. A constant distance from the road's centre line would be up to 1.3 m out.
- **Heights** marked "road" are against the drawn road at the centre line, on both sides: the trusses do not tilt with the road.
- **Chords' heights** follow one rule: the top is the height where the points over the chord are densest, the underside is where its outer face ends.
- **Bars:** R is a diagonal that rises to the north, F one that falls to the north, X both.
- Class 17 points within 5 m of the centre line stand a median 0.02 m under the drawn road (192,240 south, 232,226 north).

### Centre line of the drawn deck

Midway between the outer edges of the two drawn carriageways. Where a drawn side is cut back beside the walk (north, in places along u 1154-1248 on the east side, 1146-1186 and 1268-1301 on the west) its width is carried across. Read every 40 m, the scanned outer rails stand 13.2 to 13.4 to each side of it from u -1240 to 1140 (13.8 and 13.4 at -1280), then widen to 14.2 and 14.5 at 1260.

| u     | v      | road  | u    | v     | road  |
| ----- | ------ | ----- | ---- | ----- | ----- |
| -1300 | -55.19 | 56.93 | 1100 | -0.05 | 67.11 |
| -1280 | -43.84 | 57.63 | 1120 | -0.05 | 67.52 |
| -1260 | -33.23 | 58.26 | 1140 | -0.08 | 67.94 |
| -1240 | -23.65 | 58.93 | 1160 | 0.08  | 68.37 |
| -1220 | -16.07 | 59.64 | 1180 | 0.29  | 68.79 |
| -1200 | -10.02 | 60.27 | 1200 | 0.43  | 69.20 |
| -1180 | -5.40  | 60.83 | 1220 | 0.83  | 69.66 |
| -1160 | -2.20  | 61.41 | 1240 | 2.24  | 70.09 |
| -1140 | -0.41  | 62.06 | 1260 | 4.89  | 70.48 |
| -1120 | 0.03   | 62.55 | 1280 | 8.61  | 70.89 |
| -1100 | -0.13  | 62.95 | 1300 | 13.57 | 71.32 |

Straight lines between these places are up to 0.2 m inside the curve; use a curve through them. The rows are within 0.1 of the middle of the drawn edges (0.17 at most between rows), and about 0.2 of the real road's.

### South truss, S1 to the third leg

Two trusses, about 9.3 either side, narrower than the deck. The two spans whose ends can be read, A to B and B to C, are within 0.1 m of the drawings' 38.10 and 53.34.

**The west chord does not run through its legs' centres:** as read, its middle stands 0.18 (A north), 0.29 (B north), 0.17 (B south) and 0.07 (third, north) outside them. The joints follow the chord, the legs keep their own centres.

| Item                           | Value                                                                                                                                                                                                                                                          | Points | Trust            |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ---------------- |
| West truss, middle             | its joints are below; 9.4 to 9.6 west of the centre line at the legs, 8.4 in the middle of the last span                                                                                                                                                       | 1,051  | measured         |
| West truss at A, south leg     | not read; set 0.18 outside the leg, the mean of the other four. The line from there to B then passes 0.01 from the chord read at u -1179                                                                                                                       | 0      | guess            |
| West bottom chord, width       | 0.90, 1.00 and 0.95 near S1, before B and over B: 0.95. From B to the third leg 0.55 on average, as the deck hides its inner side in mid-span; at both ends of that span 0.8 shows. Its outer face is one straight line, and the middle is set 0.475 inside it | 1,051  | measured         |
| West bottom chord, heights     | top road - 8.8 near S1, - 9.05 from B on; underside - 9.1 near S1, - 9.2 over B, - 9.3 beyond                                                                                                                                                                  | 780    | measured         |
| Top chords                     | top road - 1.3 on both sides, seen only through the slit at the curb                                                                                                                                                                                           | 228    | weak             |
| Top chords, underside          | road - 1.9 (as deep as the north's)                                                                                                                                                                                                                            | 0      | guess            |
| East truss, middle             | through the centres of the east legs, 8.4 to 9.1 east; the top chord's edge shows 9.5 to 9.8 east. It may stand 0.1 to 0.3 outside them, as the west one does                                                                                                  | 90     | weak             |
| East bottom chord              | the west one's heights and width; the east walkway hides it                                                                                                                                                                                                    | 0      | guess            |
| Spans, west                    | A to B 38.09, over B 9.04, B to the third leg 53.29 (along the chord); over A 8.7 and over the third 9.05 (by the legs)                                                                                                                                        | 601    | measured         |
| North end                      | u -1100.38: leg A and the drawing's 38.10. It falls 0.7 inside S1's face. No point shows the end itself                                                                                                                                                        | 0      | from the drawing |
| Joints, west, S1 to A          | one shows, u -1116.4 to -1114.9, where the third step of 7.62 from leg A falls (-1115.6). A single point lies at -1108.2, by the next step                                                                                                                     | 11     | weak             |
| Joints, all others             | 5, 5 and 7 equal panels a span (7.61 to 7.64), one over each pair of legs                                                                                                                                                                                      | 0      | guess            |
| Bars, from south to north      | 7 panels: R F F X R R F, as the north spans; 5 panels: R F X R F; X over A and B                                                                                                                                                                               | 0      | guess            |
| Bar over the third leg, west   | one, from the bottom at its north leg up to the top at its south leg (z 48.7 to 52.2 seen); no bottom chord beside it                                                                                                                                          | 66     | measured         |
| Something at road - 3.9, - 4.4 | flat lines 7.6 to 9.5 west and 8.7 to 9.1 east, through the same slit. Not known what; leave out                                                                                                                                                               | 605    | weak             |

Span ends, (u, v). West: on the chord. East: the legs' centres.

| Place                                     | West truss         | East truss         |
| ----------------------------------------- | ------------------ | ------------------ |
| S1                                        | (-1100.38, 9.27)   | (-1100.38, -9.33)  |
| A, north leg                              | (-1138.48, 9.21)   | (-1138.55, -9.25)  |
| A, south leg                              | (-1147.13, 8.52)   | (-1144.49, -9.72)  |
| B, north leg                              | (-1184.86, 3.29)   | (-1182.30, -15.12) |
| B, south leg                              | (-1193.66, 1.21)   | (-1188.18, -16.41) |
| Third, north leg                          | (-1244.40, -15.05) | (-1239.07, -32.64) |
| Third, south leg (its centre, both sides) | (-1252.74, -18.57) | (-1245.21, -35.18) |

Beyond the third leg the drawings have girders, 3 of 21.64. One leg of the next support shows at u -1268.0 on the line, 10.2 west, z 46.6 to 52.2 (55 points, measured). Not measured further.

### North truss, N2 to the third bent

**It is off centre, as its legs are, and it changes at the first bent.** From there on its west truss stands at v 14.35: outside the deck's edge (13.4) as far as about u 1205, then under it, as the deck widens and turns (at the third bent 12.7 from the centre line, where the rail is past 14). Between N2 and the first bent no such truss exists. The flat bars that run in from the west truss cross at v 10.9, so they run on to v 7.5, half a metre from the middle legs' line at 6.95: a third, middle truss.

**The model ends at the third bent's north legs.**

| Item                             | Value                                                                                                                                                                                                                          | Points | Trust            |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------ | ---------------- |
| West truss, middle               | v 14.33 from the first bent to u 1227, then straight pieces bearing 7.3, 12.9 and 18.7 degrees; joints below                                                                                                                   | 7,175  | measured         |
| West truss, faces                | bottom chord 0.75 wide, so 0.4 either side of the middle                                                                                                                                                                       | 7,175  | measured         |
| West top chord                   | top road - 1.0 to u 1200, - 1.1 to 1226, underside - 1.6. Farther north the deck hides the top and only the outer face shows, its foot at - 1.7; taken as the same                                                             | 5,715  | measured         |
| West bottom chord                | top road - 8.6 at the first bent to - 8.8 past the third; underside - 9.25 to - 9.4                                                                                                                                            | 7,252  | measured         |
| East truss, middle               | v -8.3, over the east legs, to u 1226.8, then leg to leg. Its outer face shows 0.5 outside that line all the way from u 1212 to 1262, so the chord is straight between legs and its middle about 0.1 outside theirs (left out) | 371    | measured         |
| East bottom chord                | top road - 8.8; width and underside as the west one. The net's beams lie against its outer face at road - 9.3                                                                                                                  | 155    | measured         |
| Middle truss, middle             | v 6.95, over the middle legs, then leg to leg. Only the crossing of the flat bars speaks for it, and that puts it at 7.5                                                                                                       | 86     | weak             |
| Between N2 and the first bent    | two trusses, the middle and the east one. The west of the two has its outer face inside v 8.2, or it would show                                                                                                                | 0      | guess            |
| East and middle, other heights   | as the west truss                                                                                                                                                                                                              | 0      | guess            |
| Spans                            | first bent to second 53.3; second to third 53.4 (east), 50.0 (middle), 48.0 (west); over the bents 15.2 to 15.4 by the legs, 15.6 along the west chord at the third                                                            | 5,892  | measured         |
| South end                        | u 1089.6: the first bent and the drawing's 53.34. That falls on N2's ledge (29 points: top z 56.55, v out to 9.0, u to 1091.4); no point shows the end itself                                                                  | 0      | from the drawing |
| Joints and bars, east and middle | 7 equal panels a span, R F F X R R F, and 2 over a bent, R F                                                                                                                                                                   | 0      | guess            |
| North end of the model           | a choice: the west truss ends at its joint (1289.60, 23.96), the middle and east ones over the third bent's north legs, (1291.14, 16.66) and (1294.60, 1.71). The real one runs on past u 1309 (754 points)                    | 0      | choice           |

Joints of the west truss, each with a post, and the bar from it to the next one (measured, 41 to 163 points a post; the one at 1289.60 has none and is set by the bent). The last three are beyond the model's end: read, not to be built, nor the bar R after 1289.60:

| u       | v     | bar | u       | v     | bar | u       | v     | bar |
| ------- | ----- | --- | ------- | ----- | --- | ------- | ----- | --- |
| 1142.93 | 14.35 | R   | 1203.96 | 14.35 | F   | 1261.75 | 18.85 | R   |
| 1150.58 | 14.35 | F   | 1211.44 | 14.35 | R   | 1269.32 | 19.82 | F   |
| 1158.12 | 14.35 | R   | 1219.19 | 14.35 | F   | 1274.43 | 20.45 | R   |
| 1165.80 | 14.35 | F   | 1226.78 | 14.35 | R   | 1282.01 | 22.20 | F   |
| 1173.37 | 14.35 | F   | 1231.48 | 14.95 | F   | 1289.60 | 23.96 | R   |
| 1181.07 | 14.35 | X   | 1239.08 | 15.93 | F   | 1294.52 | 25.66 | F   |
| 1188.63 | 14.35 | R   | 1246.57 | 16.89 | X   | 1301.53 | 28.02 | F   |
| 1196.26 | 14.35 | R   | 1254.15 | 17.87 | R   | 1308.93 | 30.51 |     |

Span ends of the other two, (u, v), the legs' centres:

| Place              | Middle truss     | East truss       |
| ------------------ | ---------------- | ---------------- |
| N2                 | (1089.59, 6.95)  | (1089.59, -8.30) |
| First bent, south  | (1142.93, 6.95)  | (1142.93, -8.30) |
| First bent, north  | (1158.12, 6.95)  | (1158.12, -8.30) |
| Second bent, south | (1211.44, 6.95)  | (1211.44, -8.30) |
| Second bent, north | (1226.79, 6.95)  | (1226.79, -8.30) |
| Third bent, south  | (1276.41, 13.13) | (1279.79, -1.71) |
| Third bent, north  | (1291.14, 16.66) | (1294.60, 1.71)  |

The three north bents also have a thinner post midway between their south and north legs, in all three rows, and one midway between the middle and east legs (89 to 770 points each, measured).

### South legs

Each group is a **trapezoid, not a rectangle:** the west pair of legs stands 8.7 to 9.0 apart, the east pair 5.9 to 6.6, centre to centre, 18.2 from west to east. "Corner" is its outer corner, as read. "Centre" is 0.4 inside it both ways, for a leg 0.8 square: see the sizes below.

| Leg       | Corner             | Centre             | Points | Trust    |
| --------- | ------------------ | ------------------ | ------ | -------- |
| A, NW     | (-1138.12, 9.47)   | (-1138.48, 9.04)   | 120    | measured |
| A, SW     | (-1147.55, 8.70)   | (-1147.12, 8.34)   | 117    | measured |
| A, NE     | (-1138.12, -9.61)  | (-1138.55, -9.25)  | 46     | measured |
| A, SE     | (-1144.85, -10.15) | (-1144.49, -9.72)  | 52     | measured |
| B, NW     | (-1184.49, 3.49)   | (-1184.79, 3.01)   | 143    | measured |
| B, SW     | (-1194.10, 1.35)   | (-1193.62, 1.05)   | 151    | measured |
| B, NE     | (-1181.82, -15.42) | (-1182.30, -15.12) | 46     | measured |
| B, SE     | (-1188.47, -16.89) | (-1188.18, -16.41) | 42     | measured |
| Third, NW | (-1244.16, -14.60) | (-1244.38, -15.12) | 69     | weak     |
| Third, SW | (-1253.26, -18.35) | (-1252.74, -18.57) | 70     | measured |
| Third, NE | (-1238.55, -32.86) | (-1239.07, -32.64) | 21     | weak     |
| Third, SE | (-1245.43, -35.70) | (-1245.21, -35.18) | 14     | weak     |

The third's NW leg is inside a scaffold: it is placed by its footing and by the crossing of the X bars beside it. Its east legs are placed by their footings along and by A's and B's 18.2 across.

| Item                            | A                                                                                          | B                                                                                     | Third                                                                                                                                 |
| ------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| West side bears, by the centres | 4.6 degrees                                                                                | 12.6                                                                                  | 22.4                                                                                                                                  |
| Ground at the foot              | 27.55 (873, measured)                                                                      | 27.47 (1,661, measured)                                                               | 39.9 (784, measured)                                                                                                                  |
| Footing's top                   | 28.6 (199, measured)                                                                       | 28.6 (216, measured)                                                                  | 41.9 west, 41.7 east (167, measured)                                                                                                  |
| Corners at the top              | as at the foot (guess above z 44)                                                          | as at the foot (measured to 49 in the west, guess above 45 in the east)               | as at the foot (SW measured to 52.3, the others guess)                                                                                |
| Lean                            | none: 0.05 in 10 m at most (335, measured to z 43)                                         | none: 0.13 in 10 m at most (382, measured to z 49)                                    | not read; upright (guess)                                                                                                             |
| Cross-members, top              | 36.5 (218, measured), 43.7 (72, measured), 50.9 (guess, from B's)                          | 36.1 (195, measured), 42.8 (160, measured), 49.6 = road - 11.05 (140, measured)       | 42.4 (92, measured), 47.4 = road - 11.4 (96, measured); west side only                                                                |
| A tie just over the footing     | 29.3 (163, measured)                                                                       | 29.3 (172, measured)                                                                  | none seen                                                                                                                             |
| X bars between them             | on every side, crossing midway: z 33.1, 40.3 (716 in the west, measured; above z 44 guess) | z 32.9, 39.6, 46.4 (891 in the west, measured)                                        | west side, crossing at z 44.9 (180, measured); others guess                                                                           |
| Top of the legs                 | the bottom chord's underside, z 52.8 (guess)                                               | the bottom chord's underside, z 51.4, over a shoe 0.9 high (51, measured in the west) | NW and NE the same, z 49.6 (guess); SW and SE run on up to the top chord as the truss's end (SW seen to 52.3, 70, measured; SE guess) |

### Sizes of the members

What a face shows is read; the depth behind it never is.

| Member                     | Size to build               | What was read                                                                                           | Points | Trust                        |
| -------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------- | ------ | ---------------------------- |
| Legs, south                | 0.8 by 0.8                  | along the viaduct 0.65 to 0.95 on the nine legs that show, 0.76 on average; across, only the outer face | 787    | measured along, guess across |
| Cross-members, south       | 0.3 high, 0.3 deep          | 0.3 from top to foot of the face, on four members                                                       | 448    | measured high, guess deep    |
| X bars, south              | 0.3 by 0.3                  | 0.25 and 0.30 wide, A's and B's lowest pair                                                             | 456    | measured wide, guess deep    |
| Bottom chords, south       | 0.95 wide, 0.3 high         | see the truss's table                                                                                   | 1,051  | measured                     |
| Top chords, south          | 0.95 wide, 0.6 high         | nothing: the bottom chord's width, the north's height                                                   | 0      | guess                        |
| Posts and diagonals, south | 0.65 and 0.35, as the north | nothing                                                                                                 | 0      | guess                        |
| Chords, north              | 0.75 wide, 0.6 high         | the west truss, bottom and top                                                                          | 7,175  | measured                     |
| Posts, north               | 0.65 by 0.65                | 0.65 wide from the side, west truss                                                                     | 284    | measured wide, guess deep    |
| Diagonals, north           | 0.35 by 0.35                | 0.35 wide from the side, west truss                                                                     | 3,686  | measured wide, guess deep    |

## 6. To leave out
- **Nets** (or the owner's choice): |v| 15-21, road - 6.7 rising to -6.2 outside, on nearly the whole length. Gaps at the south tower (west side also about u 660-680).
- **Work floor round the legs of both towers**, z 64.85: dense, flat (scatter 0.08), with a rail 1.1 over its edge. Photographs say that it stood for a time only (for the building of the nets, which is inferred). Nothing like it is at the legs on [24 August 2019](https://commons.wikimedia.org/wiki/File:Golden_Gate_Bridge,_north_tower_detail.jpg) (north tower) and in [2025](https://commons.wikimedia.org/wiki/File:GoldenGateBridge_BatteryEastTrail(2025).jpg) (south tower, only the nets' rods); on [3 December 2023](https://commons.wikimedia.org/wiki/File:Golden_Gate_Bridge_December_3,_2023.jpg) grey scaffold floors hang round the south tower's legs there.
- **Work platforms** under the truss, out to |v| 23 and down to road - 14: u -932..-912, -612..-582, -520..-500, -8..14, 606..~625, and one at 684..696.
- **East walkway** at |v| 16-24, z 53-63, beside the arch and both viaducts. I read it as temporary, which is inferred.
- **Work platforms** on the south viaduct's west side: a floor 11 to 16 from the centre line, road - 3.8, u -1175..-1119 on that line, and a short one 12 to 14.5 out at road - 1.3, u -1194..-1189.
- **Scaffold** round the third south leg's north-west leg (3.4 m wide, z 41.5-52.7) and a scaffold or shoring tower south of it, u -1259..-1251 on the viaduct's centre line, both sides, z 42-52. Levels about 2 m apart; that it is temporary is inferred.
- **Scaffold** on the south tower, z 179-198, du +5..+10.
- Vehicles, loose points in the air near both towers, trees, Fort Point (z 5-22, u -1070..-1010), and cars and sheds on the housing.
- **Lamps** are real: every 45.6 at u = ±22.8, ±68.5 and so on, |v| 13 with arms in to 10.7, top road + 7.9.

## 7. The model against the scan
Measured 2026-12-29 with `npx tsx scripts/bridge-fit/cli.ts golden-gate --dataset <dir>` on 32,909,839 points and dataset 2026-12-26-aa5f38e3, in 31 s. All 54 checks pass, no checked part leaves its boxes, and both checks of the decks pass.

**How it is measured.** By cells of 1 m (a cable's: 5 m of it), each the median of its own; a cell of under 3 is left out. A check passes with 95% of its cells within the limit both ways and no fewer of the model's cells seen than the table has, less 1 point (`SEEN` in the script): a part built where nothing is lowers that figure.

- **Points to model:** the distance to the nearest face of the whole model that a laser above can see.
- **Model to points:** places every 0.5 m on the part's faces, less those inside another part and those that look down. What counts is how far the nearest point lies **off the face**, not along it. The scan has 1 to 9 points a square metre, so by plain distance even a perfect model would have only 10% of its cells within 0.3 m at 1 point a square metre, 30 to 41% at 2 and 90% at 6. Off the face it has 97 to 100% at 1.
- **A main cable's cell** is also held to the cable's place across: the middle of its points' v against its axis.
- **Out of its boxes:** a part with faces in none of its checks' boxes and under no mask fails, but where `UNLOOKED` in the script names the place: under the water, in the ground, under the road, or too thin to judge. The run prints them.
- **Not seen:** no point within 2 m, or the nearest is over 0.7 m along, or lies on (within 0.1 m of) another face. The far side of something thin, whose points lie on its near side, is left out.

**Checks with a rule of their own.** Six take 0.2 for the 0.1: the truss in the main span, the arch's inner ribs, both south legs and the second and third north bents. Points on open steelwork scatter by 0.1 to 0.2, and on a member under a metre wide it is a point on the outer side that tells that the inner one is hidden: at 0.1 the hidden sides counted as 0.6 to 0.8 off. The truss in the main span also keeps 1 m along for the 0.7, as its chords' inner sides show 9 (top) and 5 (bottom) points a square metre, against 27 to 29 and 7 to 10 in the side spans; at 0.7 it comes to 94.96%, just under the bar. With 0.1 and 0.7 these six had 89.4 to 93.7% from model to points.

**What it finds, of faults planted in the model:**

- By place: the south tower's legs 0.35 m along or 0.5 m too wide, a cable 0.5 m up, down or aside, the truss 0.8 m down or 0.6 m out, the outer ribs 0.6 m up, N1 0.4 m aside, struts 0.4 m up, the ropes 0.8 m along, and the fender, the arch truss or a tower's struts left out.
- By what is seen: the fender's hut built to 17.1 (92.4, least 96.4), a strut too many (62.3, least 65.9), a fin on the south tower's legs (91.3, least 92.9), a chord too many over the main span (96.9, least 97.4).
- By its boxes: a block 3 m high on N1.
- Where the checks were added last: the feet of S1 0.6 m and of N2 0.65 m too wide, by their places (67.2 and 76.6), and two members too many across the first north bent (seen 59.4, least 61.2).
- **Only just:** the inner ribs 0.6 m up (53.4, least 54.2). A fin on S1 lost 1.0 of "seen", right at its least, before that check reached down to z 10; the one planted also left the boxes.

**What it does not find:** a tower's struts with their bottoms 1 m too low (faces that look down are left out, and "seen" rises); the middle step of a tower's legs 0.6 m too wide under z 122 (over it, it is found); anything inside the places named in `UNLOOKED`; an invented part so small that it costs its check under 1 point.

| Check | Limit, m | Points to model, % | Model to points, % | Seen, % | Cells, points / model |
|---|---|---|---|---|---|
| south tower legs, z 13 to 21 | 0.3 | 99.5 | 99.7 | 73.7 | 416 / 499 |
| south tower legs, z 21 to 122 | 0.3 | 98.6 | 99.3 | 70.2 | 4,657 / 6,454 |
| south tower legs, z 122 to 162 | 0.3 | 98.3 | 99.5 | 93.9 | 2,429 / 2,494 |
| south tower legs, z 162 to 194 | 0.3 | 97.9 | 99.3 | 89.5 | 1,457 / 1,604 |
| south tower legs, z 194 to 224 | 0.3 | 96.8 | 99.0 | 85.5 | 854 / 1,013 |
| south tower struts | 0.3 | 96.2 | 96.3 | 66.9 | 1,888 / 2,851 |
| south tower top | 0.3 | 97.6 | 95.9 | 99.5 | 293 / 219 |
| south pier | 0.3 | 98.1 | 98.7 | 90.7 | 1,525 / 1,678 |
| north tower legs, z 13 to 21 | 0.3 | 100.0 | 100.0 | 58.9 | 326 / 499 |
| north tower legs, z 21 to 122 | 0.3 | 98.3 | 98.5 | 54.4 | 3,353 / 6,445 |
| north tower legs, z 122 to 162 | 0.3 | 98.6 | 99.4 | 93.2 | 2,349 / 2,490 |
| north tower legs, z 162 to 194 | 0.3 | 98.0 | 99.1 | 90.8 | 1,671 / 1,668 |
| north tower legs, z 194 to 224 | 0.3 | 96.1 | 99.6 | 92.3 | 1,027 / 1,013 |
| north tower struts | 0.3 | 96.1 | 95.4 | 74.0 | 1,912 / 2,850 |
| north tower top | 0.3 | 95.8 | 97.7 | 99.6 | 311 / 223 |
| north pier | 0.3 | 97.4 | 98.3 | 83.5 | 1,465 / 1,852 |
| fender | 0.3 | 95.6 | 97.5 | 97.4 | 3,364 / 1,752 |
| west cable, south span | 0.3 | 100.0 | 100.0 | 100.0 | 70 / 204 |
| west cable, main span | 0.3 | 100.0 | 100.0 | 100.0 | 254 / 762 |
| west cable, north span | 0.3 | 98.6 | 100.0 | 100.0 | 71 / 205 |
| east cable, south span | 0.3 | 98.6 | 100.0 | 100.0 | 71 / 204 |
| east cable, main span | 0.3 | 100.0 | 100.0 | 100.0 | 254 / 762 |
| east cable, north span | 0.3 | 98.6 | 100.0 | 100.0 | 71 / 205 |
| truss, south span | 0.5 | 97.3 | 97.2 | 90.4 | 5,157 / 5,993 |
| truss, main span | 0.5 | 99.2 | 96.2 | 98.4 | 19,382 / 22,636 |
| truss, north span | 0.5 | 96.0 | 96.3 | 82.1 | 4,278 / 6,003 |
| west ropes | 0.5 | 100.0 | 100.0 | 88.2 | 5,913 / 7,537 |
| east ropes | 0.5 | 99.9 | 100.0 | 88.4 | 5,086 / 7,537 |
| arch, outer ribs | 0.5 | 100.0 | 95.7 | 88.1 | 1,697 / 2,873 |
| arch, inner ribs | 0.5 | 100.0 | 96.5 | 55.2 | 627 / 1,516 |
| arch truss | 0.5 | 95.8 | 95.7 | 95.3 | 1,251 / 1,409 |
| pylon S1 | 0.3 | 97.5 | 99.5 | 85.1 | 1,747 / 2,376 |
| pylon S2 | 0.3 | 97.9 | 99.0 | 64.1 | 2,151 / 4,387 |
| pylon N1 | 0.3 | 97.0 | 96.2 | 77.3 | 920 / 1,150 |
| pylon N2 | 0.3 | 96.4 | 96.8 | 59.1 | 1,539 / 2,886 |
| south housing, walls | 0.3 | 98.3 | 99.7 | 97.8 | 2,340 / 2,139 |
| south housing, blocks | 0.3 | 100.0 | 100.0 | 89.3 | 107 / 103 |
| north housing | 0.3 | 97.6 | 99.7 | 96.0 | 2,209 / 2,065 |
| north walls | 0.3 | 100.0 | 95.1 | 56.6 | 274 / 472 |
| south viaduct's west truss, bottom chord | 0.5 | 100.0 | 95.3 | 56.4 | 139 / 227 |
| south legs A | 0.5 | 100.0 | 100.0 | 59.9 | 98 / 187 |
| south legs B | 0.5 | 100.0 | 97.3 | 77.4 | 112 / 190 |
| south leg members A | 0.5 | 98.0 | 99.1 | 69.3 | 202 / 166 |
| south leg members B | 0.5 | 97.0 | 100.0 | 88.8 | 236 / 170 |
| north viaduct's west truss | 0.5 | 95.7 | 97.3 | 95.7 | 1,097 / 964 |
| north legs, first bent | 0.5 | 99.7 | 95.4 | 75.0 | 300 / 521 |
| north legs, second bent | 0.5 | 99.3 | 99.4 | 83.4 | 279 / 429 |
| north legs, third bent | 0.5 | 99.7 | 98.1 | 82.5 | 305 / 441 |
| north leg members, first bent | 0.5 | 99.8 | 97.5 | 84.9 | 841 / 477 |
| north leg members, second bent | 0.5 | 99.9 | 99.1 | 91.4 | 835 / 501 |
| north leg members, third bent | 0.5 | 97.3 | 99.4 | 90.3 | 1,076 / 528 |
| north leg members, across the first bent | 0.5 | 100.0 | 97.8 | 62.2 | 530 / 503 |
| north leg members, across the second bent | 0.5 | 99.8 | 98.3 | 70.0 | 416 / 496 |
| north leg members, across the third bent | 0.5 | 97.7 | 99.2 | 66.5 | 431 / 562 |

**The decks.** The road's line is at most 0.09 m from the mean of the two drawn carriageways, at u 900 (limit 0.2). The nearest truss face to a drawn slab's edge that looks the same way is 0.30 m off, at u 1188 (limit 0.29).

### Sizes corrected
| Size | Was | Is |
|---|---|---|
| Strut webs, half width, 1st to 3rd | 2.3, 2.3, 2.2 | 2.4, 2.35, 2.15 |
| Strut flanges, depth | 0.9 (guess) | 0.5 |
| Third strut, steps at \|v\| | 5.5, 8, 9.5 | 6.5, 9, 10.5 |
| Haunches, half width | 1.6 (guess) | 2.3 (1st, 2nd), 2.0 (3rd, 4th) |
| First haunch, (\|v\|, z) | (5.5, 109) (7.3, 106) (8.5, 103) (8.8, 100) (9.2, 94) | (5.5, 108.6) (7.5, 107.2) (8, 105.7) (8.4, 103.9) (8.8, 101.5) (9.2, 99.4) (9.3, 94) |
| Legs' base, inner edges of the middle and outer steps | 10.4, 9.3 (guess) | 9.9, 9.05 |
| Leg cap over 223.7 | one block du 4.4 to 225.1, a taper and a thin light (guess) | floor du 4.35 to 223.85; block du 3.35, \|v\| 12.1-15.3 to 225.1; saddle du 3.5, 12.6-14.8 to 226.15; post du 0.8, 12.55-14.45 to 229; light du 1.25, 12.85-14.55 to 230.2; a cover over the cable, \|v\| 13.1-14.3, sloping up from du 4 at 226.15 to du 0.8 at 227.62 |
| Pier outline | one, scaled (guess) | four: at the water, under and over a shoulder at z 4.2, at the top |
| Platform | du 11.5, z 64.9 to 66.2 (guess) | none: a work floor (section 6) |
| Fender | centred on the tower, tips 45.3 and 42.4 | middle (0.17, -0.1), rings read anew, tips 45.45 and 42.4 |
| Fender's hut | du 19.8-23.3 to z 17.1 | du 19.7-23.4 to z 7, and a mast du 21.1-23.3, \|v\| 0.9 to 17.1 |
| Footbridge | du -22..-8, \|v\| 1.5, z 3.6-4.4 (guess) | du 10..20.7, v -8.8..-7.7, z 3-4.2 |
| Truss, end panels' diagonals | down to the bottom chord | to the end post part of the way down |
| Truss, ends at the towers and N1 | 629.2, 651.2, 982.2 (guess) | 628.9, 651.4 (clear of the drawn walk), 982.45 |
| S1 | u -1101.1..-1091.2, outer 18.6 to 17.6 | u -1101.2..-1091.15, outer 18.8 to 17.62 |
| S2 | u -991.4..-981.3, outer 18.9 to 17.6 | u -991.45..-981.36, outer 18.85 to 17.65 |
| S1 and S2, middle at v | 0 | -0.13 |
| S1 and S2, inner edge of the low and the middle block | 14.5, 12.2 | 14.33, 12.37 |
| S1 and S2, high block | \|v\| 13.6-16.2; S1 u -1098.7..-1093.6 | \|v\| 13.55-16.25; S1 u -1098.75..-1093.5 |
| S1 and S2, notch and slot in the outer faces | none | half widths 1.9 and 0.65; feet, sloping, S1 63.1-65.4 and 54.2-56.5, S2 66.5-68.8 and 57.8-59.9 |
| N1 | u 982..991.1, \|v\| 11.8-16.3, ledge flat at 57 | u 982.15..991, \|v\| 11.78-16.27, ledge 57 to 55.3 |
| N1, higher block | u 984..989, \|v\| 13-15.4 (guess) | u 983.4..989.8, \|v\| 12.37-15.1, four corners round it to 72.2 |
| N2 | u 1081.7..1090.7, \|v\| 18.3-23.4 | u 1081.75..1090.75, \|v\| 18.3-23.35, 23.65 at z 30 |
| N2, higher block | u 1083.7..1088.7, \|v\| 19.4-22.4 (guess) | u 1083..1089.5, \|v\| 19.42-22.15, four corners round it to 72.75 (was 72.8) |
| N2's seat | \|v\| 9, u to 1091.4 | \|v\| 8.55, u to 1090.57 |
| N2, wall between the shafts | at the shafts' face, to z 50.6 | face at u 1089.53, to z 65 |
| North housing, leaning face | (998.5, 34) to (1011.6, 63) | (1002.55, 35) to (1011.65, 63) |
| North housing, ledge's south end | upright at u 1048 | leaning, 1045.6 at z 38 to 1049.7 at 50.7 |
| South housing, west wall | v 16.9, a step at u -1159 to 21.4 (foot 22.5) | six places from 16.86 to 18.1; the step leans on three sides, 21.33 (foot 22.25) |
| South housing, east wall | v -17 | eight places from -17.02 to -26.5 |

**Moved for the drawn decks, not for the scan.** Where the edge of a drawn slab is nearer than 0.29 to a top chord's outer face, that face alone moves, and the chord stays at the height that was read. West: 0.4 out at u 1165.8 to 1188.63, 0.25 at 1219.19 to 1231.48, 0.3 at 1261.75 to 1268. East: 0.1 in at 1219.12 to 1229.5. From u 1268 the slab lies over the west chord, which stands there with its middle 2.2 under the road, not 1.4.

### Points left out
A point counts once, for the first mask over it, and only where a check looks.

| Mask | Points |
|---|---|
| the decks | 89,473 |
| vehicles | 87 |
| hand ropes | 118,572 |
| rails on the piers | 6,062 |
| work floor round the legs | 3,960 |
| walks round the towers | 19,466 |
| rails on the towers' tops | 5,266 |
| nets | 120,004 |
| rails under the truss | 4,099 |
| the nets' inner edge | 65,988 |
| frames beside the posts | 8,529 |
| floor and nets outside the north tower | 471 |
| shore at the north pier | 1,202 |
| Fort Point | 3,516 |
| walkway east of the ends | 16,328 |
| walk under the road at N2 | 693 |
| rails beside the pylons | 2,943 |
| sway bracing between the arch's ribs | 249 |
| the end of the north west top chord, built under the slab | 3 |
| walk at the north pylon | 4,081 |
| rail on the fender | 2,469 |

- **They hide no more than they must.** Taking a mask away changes no check's "model to points" for the better by more than 1. A mask leaves out the model's own places too: 35% of the legs' at z 13 to 21 (the rails on the piers), 26% of the north housing's and 21% of the arch truss's (the east walkway), under 14% elsewhere. The hand ropes' mask is two bands, one to each side: over the whole width it hid a cable built 0.5 m too high.
- What section 6 names and no check feels has no mask: lamps, work platforms under the truss, scaffolds, and the floors on the south viaduct.

### Built off the scan on purpose
The checks stop short of these, or take them in at their limit.

- `southHousingRoof`: at 28.3 over the drawn ground, where the scan has 27.55.
- `archFeetTop`: the ledges under the arch at S1, at 9.7 over the drawn ground; 9.3 in the scan.
- `northHousingTop`: under the drawn slab, which hides it.
- `northWallsTop`: as the housing between them; the scan has the west one 1.15 lower.
- `trussIntoS2`: run on into the block of S2.
- `northTrussClear`: the top chords 0.25 to 0.4 out in the west, 0.1 in in the east, clear of the slabs.
- `northTrussUnderSlab`: the west top chord 0.8 lower on from u 1268, under the drawn slab.
- `landFeet`: under the ground.
- `pierFoot`: under the sea.
- `fenderFoot`: under the sea.

### Not checked
- **Guesses:** `strutEnds`, `haunchPairing`, `bracingStrutEnds`, `bracingMembers`, `cableHousingEnds`, `cableStations`, `ropeFoot`, `trussEnds`, `trussWeb`, `trussWestOut`, `archMembers`, `archTrussChord`, `archStruts`, `archFeetUnseen`, `pylonSouthMiddle`, `pylonN1Middle`, `northWallsUnseen`, `southTrussAtA`, `southTrussTopFoot`, `southWeb`, `southTrussBars`, `southBracingUnseen`, `northThirdWestLegs`, `northLegMembers`, `northTrussBars`.
- **South tower bracing:** the scan does not show it.
- **North tower bracing:** the scan does not show it.
- **Third south leg:** weak in the scan, inside a scaffold.
- **Arch struts:** a guess; the scan shows ten of them, thinly.
- **The arch's inner ribs over z 47:** under the road.
- **The ropes within 152 m of the middle:** too short, among the rails.
- **The south viaduct's east truss, top chords, posts and bars:** hidden by the deck and a walkway.
- **The north viaduct's middle and east trusses:** hidden by the deck.
- **Seen and left out:** a slot 1.6 wide in N2's outer faces, z 62.8 to 68.4; the thin walk at N2, z 50.6; a notch in N2's inner faces at |v| 19.

## What the scan does not show
The inner ribs' posts above z 47 (the deck hides them) and what they and the outer ribs' feet stand on inside |v| 13.6. **Seen but not built:** the sway bracing between the ribs, X bars and struts at both ends of the arch and single struts and bars at the other nodes. Tower bracing below the deck, single ropes, true cable thickness, the truss's inside and the floor beams (3 points a metre), and S1's middle. On the viaducts: the posts and diagonals of the south truss, its east bottom chord, both trusses between N2 and the first north bent, the north truss's middle line, and the upper 7 m of leg A (5c says what stands in for each).
