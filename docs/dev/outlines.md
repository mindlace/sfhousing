# Building outlines

Where a building stands and what form it has. Two sources draw San Francisco's buildings: the City (DataSF building footprints, `datasf-footprints`) and Overture (`overture-buildings`). The City's outlines are the nearer to the walls for most buildings, but they stand about a metre off the 2023 laser survey, and they lack what was built since. So the `outlines` command takes the City's outline wherever it can, Overture's where that one is better or the only one, and puts every outline where the survey has the building. All later steps read the outlines it locks and move nothing any more.

The design is `docs/superpowers/specs/2026-12-29-city-outlines-design.html`. The readers' answers have a page of their own, [pipeline/outlines/README.md](../../pipeline/outlines/README.md).

## The command

`npm run pipeline -- outlines [--force] [--lock <path>] [--fixture]` (`pipeline/steps/outlines.ts`)

It locks `building-outlines`: `outlines.parquet`, one row a building with its outline, source, move and why, and `inputs.json`. A run with the same inputs as an earlier one is reused, and writes no report; `--force` runs in full. Any other run makes only the slow work that changed (below).

It writes `pipeline/.cache/outlines/report.json`, also when it fails: the counts, and lists of what somebody should look at. A `--fixture` run writes over the same file.

It exits 1 and locks nothing when fewer than 150 buildings tell the City's offset, when a building has an empty outline, two or none, or when two outlines stand on the same ground.

The numbers are `OUTLINES` in `pipeline/outlines-config.ts`; the code is `pipeline/lib/outlines/`.

**What is kept.** Three works take most of the time, and each keeps its results ([Kept results](pipeline.md#kept-results); `pipeline/lib/outlines/kept.ts`):

| step             | one result for                              | made again when                                                         |
| ---------------- | ------------------------------------------- | ----------------------------------------------------------------------- |
| `outline-fit`    | a group of touching buildings: its place    | an outline or height of the group, who is in it, or its laser tiles     |
| `outline-match`  | an Overture outline and the City's under it | one of the two outlines                                                 |
| `outline-ground` | the wrong ground of a group of both sources | a placed outline of it, or of another group on its ground, or its tiles |

No answer and no reader's move is in any of them, so an edited row of `answers.tsv` or `moves.tsv` makes none again. The offset of its place is part of a placed City outline: a source outline that changes can shift its neighbours by a millimetre, and their ground is then made again. All else is made for the whole city in every run: the groups, the City's offsets, the choice, the readers' moves, the overlaps and the roofs left over. A change to the code of the three works, or to `OUTLINES`, makes all of them again.

**What runs after it**: `boxes`, `roofs`, `scripts/assay score --stale`, `decks`, `ground`, `solids`, then `build`. `decks` and `ground` do not read the outlines and are reused when only those changed. When buildings that have a hand-made shape moved, `npx tsx scripts/move-shapes.ts` goes before `score` ([model-review.md](model-review.md#when-the-ground-moves)).

## Where an outline stands

- **Overture's** are fitted to the survey by groups of touching buildings (`fit`). A group with no sure fit goes by its match with the City's outline and the City's offset there (`city-match`), and with neither by a guess (`guess`).
- **The City's** move by the offset near them: the median, east and north apart, over the 150 nearest sure buildings of other groups. Sure is a building that both sources have one to one, with a good fit, and whose outlines share 80% or more. On 4,000 sure buildings held out, this was 0.10 m off at the median and 0.24 m at the 90th percentile; one offset for the whole city was 0.21 and 0.62 m off.
- **A reader's move** (`moves.tsv`) takes the place of either (`answer`).

So a building's shift is 0 from here on, with the source `survey`: `boxes` fits nothing ([building-boxes.md](building-boxes.md#outlines-at-the-survey)), and a new hand-made shape is made at the survey. Overture's building parts move by their building's move, also where the City's outline is drawn.

## Which outline

Outlines of the two sources belong together when they share half of the smaller. For such a group (`choose.ts`):

1. An answer in `answers.tsv` decides, while it is in date.
2. Otherwise the wrong ground of both is measured on the survey: open ground that only this outline covers, and built ground (2.5 m or more over the bare earth) that only the other covers. The outline that is less wrong by 10 m² or more, and by 8% of the smaller, is taken (`city-clearly`, `overture-clearly`).
3. When neither is, and they differ by over 40 m² and 30%, somebody has to look (`look`). Until then the City's is used, or Overture's where one City outline covers several of them.
4. All others take the City's (`city-alike`).

A building that only Overture has keeps its outline (`overture-kept`). One that only the City has comes in only on an `add` answer; those of 50 m² or more are listed.

The rule cannot tell a yard from a building put up after the survey. Such buildings need an answer.

**Joining and splitting.** The City often draws one building in pieces. Pieces that touch (0.1 m) and stand mainly on the same lot are one building; pieces on different lots are different ones. `join` joins pieces across lots and `split` parts one lot's. Pieces under 10 m² are left out. A split of a building over 500 m² with a height step under 0.5 m at the line is listed under `splitsToLook`.

**Ids.** The piece that shares the most ground with Overture's outline keeps its id, so lots, hand-made shapes and readings still find it. The others, and buildings only the City has, get `city-<number>` from the City's `sf16_bldgid` (`201006.0143795` is `city-0143795`). A roof that is a building of its own gets `piece-<8 hex>`. When one City outline takes the place of several of Overture's, the main one keeps its id, and the others have a row with the source `none`.

## Overlaps

Two outlines never hold the same ground (`overlaps.ts`).

- A City outline cuts Overture's. Strips under 1 m wide and rests under 10 m² go.
- An Overture outline that lost 30% or more, and stands mostly on open ground, is dropped; one that is mostly built is listed under `cutToLook`. Open ones within 1.5 m of a dropped one go too: rows that Overture drew beside their houses.
- Of two outlines of one source the larger cuts the smaller.
- An `overture` answer keeps an outline from being dropped, not from being cut.

## Roofs left over

Where an outline was not chosen, it may hold a roof that no chosen one has. Every such patch of 20 m² and 2 m width is asked about (`leftover.ts`): `part` of a building, a building of its `own`, or `leave`. With no answer it is not drawn, only counted. The answer names a point and an area, and holds while the patch has that point and 10% of that area.

An answer can uncover a new patch. Look at the report after each run.

## What stands in the city

[pipeline.md](pipeline.md#lock-and-datasetversion) has the rule ("Which outlines stand in the city"). An added outline that stands nowhere in it is not drawn, and is listed under `outsideTheCity`.

## Answers, and how to add one

`pipeline/outlines/answers.tsv` and `moves.tsv` are read at every run. The columns and the words are in [their README](../../pipeline/outlines/README.md).

1. Run `outlines` and read `report.json`: `unanswered`, `staleAnswers`, `cutToLook`, `roofsUnanswered`, `cityOnlyToLook`, `overtureOnlyToLook`, `severalUnderCity`, `splitsToLook`, `staleMoves`, `unusedMoves`.
2. Look at the building on the City's photos of 2023 and 2025 and on the survey's heights, with both outlines. The photo of 2025 tells what is newer than the survey.
3. Write the row. `seen` is the hash of the outlines as published (`seenHash`, `answers.ts`): when a source changes one of them, the answer is stale and does not count. A line that is wrong stops the run and is named.
4. Run `outlines` again, then what comes after it.

`scripts/import-outline-answers.ts` made the first table and writes the whole file anew. Do not run it again.

## Heights

A building's City height comes from the City outline it shares the most ground with, measured after the move, at half of their joint ground or more (`heights.ts`). It does not matter whose outline is drawn.

## The gate, and V48

`boxes`, `roofs`, `fronts`, `solids`, `scripts/assay` and `build` stop when the lock has no `building-outlines`, or one made from other `overture-buildings`, `datasf-footprints`, answers or moves, and name the command. An edit of either table therefore asks for a new run. Other code, laser tiles, lots or neighborhoods only warn. `npm run pipeline -- doctor` tells it too.

The artifacts made from the outlines record what was chosen, not how. A run that gives the same outlines leaves them in date.

**V48** fails a build in which a building has no outline, or two outlines share over 5 m². Two Overture outlines that shared as much as mapped are excused. It quotes the roofs left over with no answer.

## The last run

31 December 2026, for the lock's `building-outlines`: 166,025 rows, 165,654 of them drawn.

| what                                                   | count   |
| ------------------------------------------------------ | ------- |
| City's outline                                         | 149,373 |
| City's, several pieces joined                          | 1,363   |
| Buildings only the City has, and parts split off       | 3,253   |
| Overture's outline                                     | 11,630  |
| Roofs left over that are buildings                     | 39      |
| No outline: gone, dropped or held by another's         | 367     |
| Answers used                                           | 4,968   |
| Moves used                                             | 170     |
| Questions with no answer, stale answers or stale moves | 0       |

The City's offset is 1.13 m east and 0.28 m south at the median. Over the city it runs from 0.24 m west to 1.46 m east, and from 0.90 m south to 0.39 m north (1st to 99th percentile).

| step, on 31 December 2026               | time   |
| --------------------------------------- | ------ |
| `outlines`, the whole city (6.4 GB)     | 21 min |
| `outlines`, one answer changed (6.6 GB) | 4 min  |
| `boxes`, the whole city                 | 18 min |
| `boxes`, 35 outlines changed            | 67 s   |
| `roofs`, the whole city                 | 24 min |
| `roofs`, 38 tiles                       | 11 min |
| `solids`                                | 9 min  |

## Known, and left for later

The numbers are of dataset `2026-12-31-33121df4`, beside `2026-12-30-6c2c4397` before it.

- **Outlines still to draw by hand.** `pipeline/outlines/to-draw.tsv` lists 128 buildings whose outline is wrong in both sources, or needs a join or ground that no answer can give, with where, how much and what is seen. In `answers.tsv` there are more: the 117 `neither`, and 55 `leave` whose reason begins with `draw:` (`toDraw` in the report).
- **Buildings with no outline.** They stand in neither source, so the map leaves them out and their lots read as emptier than they are: on lots 2690008, 2885020, 3514029, 3521093, 3736184, 3995163, 4108003F, 4730018, 5557022, 5858052, 5896062, 6243009, 7107063 and 7114056, and three more places. They are the rows `missing` of the same list. 3995163 holds 36 homes.
- **Low roofs drawn too high.** 107 of the 658 roofs that the answers added to a building, on 92 buildings, are drawn 5 m or more too high, 67 of them 10 m or more (`aea393e6` on lot 8709027: a wing of 4.9 m drawn at 23.2 m). A building's first box covers its whole outline at the height of the main roof, and steps only go up from it. A low roof gets a box of its own only from a quarter of the building on.
- **The other way about on lot 0338025** (`dedd10e2`): its terrace of 656 m² is over that quarter, so the first box fell from 24.2 m to 8.3 m, and the main roof is a step on it. The mend for both: an added roof well below the main one gets its own box and does not count for the first.
- **Busier plain buildings.** The outlines have more corners, 20 on average against 12.7 where the form is another, and the walls show each. Most of the change since the fronts went is not from the outlines: the clean body, which straightens a house's walls (`pipeline/lib/front-kit/clean-body.ts`), is made only for houses with a front record, though all it needs is the street sides.
- **Trees drawn as boxes.** On 163 buildings a tall box stands mostly on vegetation; 54 of them are new.
- **A stub beside lot 5262009.** The hand-made shape `b899e1b3` holds a covered walk and a duct that led to a building that is gone (`58b486d9`). They now end in the open.
- **Buildings newer than the survey.** The readers looked at Overture's outlines of 60 m² or more on open ground that had lost over 50 m². Those that lost less were not looked at.
- **Small buildings too tall.** About 19 small buildings on open ground are probably drawn over 6 m too high, at the height the City or Overture gives; `314dc9a3`, `27b06880` and `6f7a5ced`, near the southeast shore, are 28 to 31 m where they were under 3.
- **Shape files.** `f5ac83ee`'s garage deck ends at y 17.3; the garage it replaces (`6ba1c1ba`) runs to about y 20.
- **The tools.** Empty `moved-shapes.json` before the next move of the outlines: else `move` counts every file as moved already and carries no review over. `scripts/import-outline-answers.ts` writes `answers.tsv` anew and would drop the later answers. `boxes` and `solids` write back the lock as they read it at the start, so run no other step that locks beside them. The `outlines` step tests the lot rule on lots cut to dry land, the build on whole lots, so a building at the shore can be reported as left out and still be drawn.
- **The massing study.** `npx tsx massing/cli.ts build` stops on the new shapes ("no polygon holds the hole at 10.85868, 119.959"): one building has a hole in no polygon. Nothing the app or the dataset uses reads it; mend it before the study goes on.
- **Hand-made buildings that give a lot away; mend before the next production release.** `modelInputs` (`pipeline/lib/towers/draw.ts`) cuts a model only over the lots its own outlines stand on, not over those of the outlines it `replaces`. Where a split or added outline is the only one on a lot, the model's part there belongs to a neighbouring lot. On 71 lots of over 300 m³ before, 60 of them hostable with room for homes (0711031, 4310004, 3778048, 3721084, 5203040 and 5285A005 the largest by homes), a press picks the neighbour, a new building stands inside the old part, and building on the neighbour clears it. The sizes under `reference/data/sizes` are wrong there too. The part has to go on the replaced building's own row, since `mesh-tiles.ts` refuses a row with no render piece; then `solids`, the map's `build`, `sizes lots` and `sizes` run again, not `outlines`, `boxes` or `roofs`.
