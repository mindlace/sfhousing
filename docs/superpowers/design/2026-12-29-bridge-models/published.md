# Published sizes of the two bridges

**Verdict.** Both bridges can be modelled at true size from primary drawings.
- **Bay Bridge west span:** openly usable. HAER CA-32 has 20 measured drawings plus photographs of the State's own drawings. LOC note: "No known restrictions on images made by the U.S. Government; images copied from other sources may be restricted". The State-drawing copies may fall under the second half.
- **Golden Gate (GG):** HAER CA-31 has NO measured drawings (41 photos, 6 transparencies). The dimensioned plates are in Strauss's Chief Engineer's report, readable on archive.org, but no licence is stated there. Take the numbers; do not redistribute the plates.

"READ" = I read it on the page or drawing. "INF" = my sum, scaling or inference. m = ft x 0.3048. Nothing in the repo changed.

**Datum (READ).** Every drawing elevation on both bridges is above MLLW = 0.00. [NOAA 9414290](https://api.tidesandcurrents.noaa.gov/mdapi/prod/webapi/stations/9414290/datums.json?units=metric), epoch 1983-2001, in NAVD88: MLLW +0.018 m, MSL +0.969, MHW +1.612, MHHW +1.798. So NAVD88 = ft x 0.3048 + 0.02. The [1960-78 epoch](https://api.tidesandcurrents.noaa.gov/mdapi/prod/webapi/stations/9414290/supersededdatums.json?units=metric) gives MLLW -0.045 m, so the 1930s datum is probably about 0.1 m lower than today's (INF). I found no published tie of either bridge to NAVD88.

**Sources**
- REP = [Chief Engineer's report, 1970 reprint](https://archive.org/details/goldengatebridge1970gold). Pages open at `.../page/n78`; plates at `https://archive.org/download/goldengatebridge1970gold/page/n255_w6000.jpg`
- P4 = [tower elevations, Plate IV](https://archive.org/download/goldengatebridge1958gold/page/n195_w6000.jpg) (1958 book; missing from the 1970 scan)
- STATS = [District statistics](https://www.goldengate.org/bridge/history-research/statistics-data/design-construction-stats/); FAQ = [District FAQ](https://www.goldengate.org/bridge/history-research/statistics-data/faqs/)
- SEIS = [1990 seismic evaluation](https://archive.org/details/C123303273), pages n16-17, n114
- H### = HAER photo of a State drawing: `https://tile.loc.gov/storage-services/master/pnp/habshaer/ca/ca1300/ca1352/photos/<###+192604>pu.tif`. [H382 towers](https://tile.loc.gov/storage-services/master/pnp/habshaer/ca/ca1300/ca1352/photos/192986pu.tif), [H356 general data](https://tile.loc.gov/storage-services/master/pnp/habshaer/ca/ca1300/ca1352/photos/192960pu.tif), [H389 suspended structure](https://tile.loc.gov/storage-services/master/pnp/habshaer/ca/ca1300/ca1352/photos/192993pu.tif), [H370 Pier W4](https://tile.loc.gov/storage-services/master/pnp/habshaer/ca/ca1300/ca1352/photos/192974pu.tif)
- HT = [HAER CA-32 text](https://tile.loc.gov/storage-services/master/pnp/habshaer/ca/ca1300/ca1352/data/ca1352data.pdf)

## Golden Gate (metres; elevations above MLLW)
| Item | Value | Source |
|---|---|---|
| Tower | cable at top El 746 ft = 227.38; cap plate 734.33 = 223.82; beacon platform 229.14; steel base El 44 = 13.41 | REP n78, n255, n285; P4 |
| Above road | 500 ft = 152.4; road crown at towers 246.08 = 75.01 | STATS; REP n255 |
| Road crown | midspan 266.70 = 81.29 (design); at pylons 218.07 = 66.47; low steel midspan 236 = 71.93 | REP n255 |
| Legs | vertical, 90 ft = 27.43 c-c; cells 3'-6" = 1.067 | P4; REP n273 |
| Leg plan, along x across bridge (union of rectangles) | 13.41-21.26: 16.03x5.36 + 9.63x7.49 + 5.36x9.63 (103 cells) | REP n273 x P4 (levels INF) |
| | 21.26-122.45: 13.89x3.23 + 7.49x5.36 + 3.23x7.49 | same |
| | 122.45-162.08: 11.76x3.23 + 5.36x5.36 + 3.23x7.49 | same |
| | 162.08-178.54: 9.63x3.23 + 5.36x5.36 | same |
| | 178.54-194.74: 9.63x3.23 + 3.23x5.36 | same |
| | 194.74-223.82: 7.49x3.23 (21 cells); short bevels at steps | same |
| Struts above road | 4, no X; centres 218.2, 188.0, 154.5, 114.8; chord c-c depth 6.71, 6.71, 9.14, 9.14. Casing is taller: top one about 8.9 (scaled, INF) | P4; REP n281, n285 |
| Below road | struts at 72.2, 47.7, 23.2; 2 X panels of 24.49 | P4 |
| Cables | 27.43 c-c; dia 36 3/8 in = 0.924 | STATS; REP |
| Spans, sag | main 4,200 = 1,280.16; sides 1,125.41 = 343.02; sag 470 = 143.26; side-span sag about 75 = 22.9 | REP n255; SEIS n17 |
| Suspenders | every 50 ft = 15.24; 4 ropes of 2 11/16 in = 0.068 | SEIS n17 |
| Truss | 25 ft = 7.62 deep, panel 7.62, 27.43 wide | SEIS n17 |
| Deck | road 62 ft = 18.90, two 10 ft = 3.05 sidewalks | STATS; SEIS n17 |
| SF pier | top El 13.41, 134x65 ft = 40.84x19.81; pointed-oval fender 91.28x47.24, top El 4.57, wall 3.05 at top | REP n259 |
| Marin pier | top El 13.41; shaft from El -10 ft; plan NOT found | REP n138 |
| Fort Point arch | 319'-7" = 97.41 c-c bearings, rise 113 = 34.44; 4 ribs, inner pair 12.95 apart, outer pair 31.24 | REP n118 |
| Pylons (typical, pre-retrofit) | top 249.72 = 76.11, shoulder 72.28; 34.75 wide at top, 37.76 at base; 9.75 thick; opening 11.73 | SEIS n114 |
| Anchorages | 583 ft = 177.7 behind the south pylon tie-down, 215 = 65.5 behind the north; Marin housing about 97.5x36.6x30.5 | SEIS |
| SF approach | arch, trusses 2x38.10 + 53.34, girders 3x21.64 | REP n118 |
| Marin approach | 5 trusses x 53.34, on a 312.4 radius curve | REP n118 |

## Bay Bridge west span (metres; elevations above MLLW)
| Item | Value | Source |
|---|---|---|
| Cap plate (bottom) | W3/W5 498.163 ft = 151.84; W2/W6 453.512 = 138.23; steel base El 40 = 12.19 | H382 |
| Cable at towers | W3/W5 502.402 = 153.13; W2/W6 457.791 = 139.53 | H356 |
| Top of centre post | about 158.2 / 144.6; beacon about 1.8 more (INF) | H382 |
| Above upper deck | W3/W5: 73.3 to cap plate, about 79.7 to post (INF) | H382 |
| Leg (cruciform) at top | 15 ft along x 12 ft across: arms 4.57x2.13 + 2.44x3.66 | H382 |
| Leg just below deck | 21'-3 3/4" x 12' = 6.50x3.66 | H382 |
| Leg at base | W3/5 32'x19' = 9.75x5.79; W2/6 30'-4" x 17'-1 1/2" = 9.25x5.22; arm widths stay 2.13 and 2.44 | H382 |
| Leg taper | straight to El about 55.0 (W3/5), 51.0 (W2/6), parabolic flare below (levels INF) | H382 |
| Legs c-c | 66 ft = 20.12 at top; base 85'-0" = 25.91 (W3/5), 83'-1 1/2" = 25.34 (W2/6) | H382 |
| Bracing | 3 X panels above decks, 2 below; struts at top, both decks, bottom | H382 |
| W3/5 levels (INF sums) | top strut 150.6; diagonals meet legs at 129.0, 107.6, 85.1; deck struts 77.4, 68.4; leg node 43.6; bottom strut 17.7 | H382 |
| W2/6 levels (INF sums) | 137.0; 115.4, 94.0, 71.5; 63.8, 54.8; 35.9; 16.3 | H382 |
| Member depths | top strut 2.45; upper-deck 1.54; lower-deck 2.45; bottom 4.29 / 3.68; diagonals 1.84 above, 2.30 / 2.15 below; about 2.50 along bridge | H382 |
| Cables | 20.12 c-c; dia 28 3/4 in = 0.730 | H356, sheet 5 |
| Spans | W2-W3 and W5-W6 2,310 = 704.09; W1-W2 1,171 = 356.92; other sides 1,160 = 353.57; W4 pin to pin 170 = 51.82; SF anchorage-W1 863 = 263.04 (deck truss over bents A, B) | H356 |
| Sag | about 230 ft = 70: search summary of a [1935 article](https://www.usni.org/magazines/proceedings/1935/april/golden-gate-and-san-francisco-bay-bridges); the page gave me 403. On no drawing I read | unverified |
| Suspenders | every panel, 30'-2 1/4" = 9.20; 4 ropes of 2 1/4 in = 0.057 | H389 |
| Truss | 30 ft = 9.14 chord c-c, about 10.1 overall (INF); 20.12 wide; Warren with verticals | H389 |
| Decks | upper to lower 26.417 = 8.05; upper road 58 ft = 17.68 between curbs | H356, H382 |
| Upper deck gutter El | SF anch. 46.29, W1 54.18, W2/W6 64.89, W3/W5 78.50, W4 79.48, YBI 54.28 | H356 |
| Fender plans | W3 33.45x57.68; W4 72.01x43.05; W5 29.34x56.77; W6 31.62x56.77; El -1.83 to 6.10, apron to 7.62, pedestals to 12.19 | H356, H367 |
| W2, W1 | W2 15.85x36.98; W1 17.07x34.14, top 57.42 | H356, H365 |
| W4 centre anchorage | 58.5x26.2 at El 7.62; tiers break at 18.9, 25.0, 63.1, 67.9, 70.6; about 55.6x24.4 at 63; masonry top 71.68; steel cable shrouds 48.30 long to 85.88 | H370 |
| End anchorages | SF 56.24x32.92, top 48.75; YBI 47.70x31.01, top 55.54 | H356 |

## Drawings
- [HAER CA-32 record](https://www.loc.gov/item/ca1352/). Measured sheets at `.../ca1352/sheet/0000Na.tif`: [4 elevations](https://tile.loc.gov/storage-services/master/pnp/habshaer/ca/ca1300/ca1352/sheet/00004a.tif), [5 suspension spans](https://tile.loc.gov/storage-services/master/pnp/habshaer/ca/ca1300/ca1352/sheet/00005a.tif), [9 tower and truss](https://tile.loc.gov/storage-services/master/pnp/habshaer/ca/ca1300/ca1352/sheet/00009a.tif), [10 foundations](https://tile.loc.gov/storage-services/master/pnp/habshaer/ca/ca1300/ca1352/sheet/00010a.tif); also 7, 11, 12 (anchorages).
- More H photos: 357 SF approaches, 360/361 SF anchorage, 371 W4 sections, 383 tower base, 384 bracing, 386 tower top, 387 lower-deck strut. I did not read 357, 360 or 361.
- GG plates in REP: n255 plan and elevation, n259 SF pier, n273 leg cells, n277 bases, n281 strut 2, n285 tower tops, n289-297 floor and truss. [HAER CA-31](https://www.loc.gov/item/ca1355/) is photos only.

## Visible additions
- **GG net** ([District](https://www.goldengate.org/district/district-projects/suicide-deterrent-net/), [Jan 2024](https://www.goldengate.org/january-2024-update-on-the-golden-gate-bridge-suicide-deterrent-system/)): both sides, nearly the full 1.7 miles; 6.1 m below the sidewalk, 6.1 m out. From above, about 12 m wider in all (INF).
- **GG wind retrofit** ([District](https://www.goldengate.org/district/district-projects/suicide-deterrent-net/bridge-sounds-during-high-wind-events/)): WEST sidewalk only, between the towers: 12,000 thin vertical slats, plus a fairing just below sidewalk level. It is not from 2021: the sounds began in spring 2020; December 2021 is the approval of the clips that quiet it. Sizes not found.
- **Bay Bridge:** only [The Bay Lights](https://illuminate.org/2026/02/19/the-bay-lights-to-return-friday-march-20-2026/), on the north cable plane, 2013 to 2023 and announced to return 20 March 2026. I found no net or fairing; no change to the silhouette (INF).

## Disagreements
- **GG midspan road:** 266.70 ft design vs 270.9 ft in a 1992 survey (FAQ) = 82.57 m, 1.28 m higher. Use the survey, or your LiDAR; the sag is then probably about 1.3 m less (INF), though SEIS still says about 470 ft.
- **GG clearance 220 ft:** above MLLW in REP's table, above MHHW in REP's text, Plate I and STATS. MHHW fits.
- **GG approach trusses:** 125/175 ft (REP) vs "about 200 ft" (SEIS). **Road:** 60 ft (REP) vs 62 (STATS, SEIS). **Base cells:** 103 (REP) vs 97 ([1935 booklet](https://archive.org/details/goldengatebridge00mens), which also gives sag 475).
- **Bay truss depth:** 30 ft c-c (H389) vs 35 (HT). **Cable:** 28 3/4 in (drawings) vs 26 (HT). **Leg spacing at base:** 85'-0" / 83'-1 1/2" vs 83 (HT). Prefer the drawings.
- **Bay tower "heights":** HT's 458/502 ft are cable elevations above water; 414/458 are steel above the pier. HT says "towers 3 and 4" where the drawings show 3 and 5.
- **HAER sheets' metric figures are slightly off** (498.163 ft printed as 151.94 m; it is 151.84). Convert the feet.

## Not found
Bay sag on a drawing; GG Marin pier plan; GG pylon heights one by one; casing heights of GG struts 2-4; GG slat and fairing sizes; Bay span lengths between the SF anchorage, bents A, B and W1; an open licence for the GG plates. The Bay SF approach viaduct is drawn as in 1936; I believe it has been rebuilt since (from memory, not checked). I did not open Caltrans retrofit papers, so steel added in the retrofit is not covered.
