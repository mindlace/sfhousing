# Answers about building outlines

Two sources draw San Francisco's buildings: Overture and the City (DataSF building footprints). Where they differ much, somebody looked at both outlines on the City's 2023 aerial photo and the 2023 laser survey's heights, and said which one is the building. `answers.tsv` holds those answers: one a line, tab separated, a header line first, sorted by the outlines' ids. `pipeline/lib/outlines/answers.ts` reads it and refuses a line that is wrong, naming it. `moves.tsv` says of single outlines how far they have to move (below).

## Columns

| column     | what it is                                                                                                             |
| ---------- | ---------------------------------------------------------------------------------------------------------------------- |
| `overture` | the Overture ids, sorted, with commas between; empty for a building only the City has                                  |
| `city`     | the City's `sf16_bldgid`s, sorted, with commas between; pieces under 10 m² (measured in EPSG:7131) are left out        |
| `choice`   | the answer, below                                                                                                      |
| `better`   | with `neither`, the one that is less wrong: `city` or `overture`                                                       |
| `sure`     | `high`, `medium` or `low`                                                                                              |
| `reason`   | the reader's few words                                                                                                 |
| `date`     | the day the answers were taken in                                                                                      |
| `reader`   | who looked                                                                                                             |
| `seen`     | a hash of the outlines as published, at 7 decimals of a degree; when a source changes one of them, the answer is stale |
| `piece`    | for a roof left over, `lon,lat,m2`: a point inside it and its area                                                     |
| `to`       | with `part`, the id of the building that the roof belongs to                                                           |

In a reason, "yellow" and "cyan" are the colours of the two outlines on the reader's sheet. Which source was which changed from row to row, and the readers were not told; `choice` has it decoded.

## Choices

| choice           | meaning                                                                                    |
| ---------------- | ------------------------------------------------------------------------------------------ |
| `city`           | the City's outline is nearer to the building                                               |
| `overture`       | Overture's is nearer                                                                       |
| `same`           | both are good                                                                              |
| `neither`        | both are badly wrong, and somebody should draw it; `better` says which to use until then   |
| `gone`           | no building stands there                                                                   |
| `unclear`        | the pictures do not tell                                                                   |
| `add`, `not-add` | a building only the City has: it is missing from the map, or it is not (or is only a shed) |
| `drop`           | an Overture outline that is no building of its own                                         |
| `join`, `split`  | the City's outlines; its pieces that touch are one building, or one a lot                  |
| `part`           | a roof that no chosen outline holds: it is part of the building in `to`                    |
| `own`            | such a roof that is a building of its own                                                  |
| `leave`          | such a roof that is neither                                                                |

There is one answer for a set of outlines, and one for each `piece`.

A building only the City has is asked about from 50 m² (`addMinM2`), but an `add` about a smaller one counts too. It is drawn when a point on it is in a neighborhood or on a City lot; `report.json` lists the others in `outsideTheCity` ([pipeline.md](../../docs/dev/pipeline.md), "Which outlines stand in the city").

## Where the first answers came from

3,581 places were looked at in December 2026. `scripts/import-outline-answers.ts <look.json> --date <day>` turned the look's file into this table. The readers had other words for a building only the City has; the word stands at the start of the reason: `missing:` and `misplaced:` became `add`; `shed:`, `drawn:`, `none:` and `unclear:` became `not-add`. The script writes the whole file, so running it again removes every answer added since.

## The later looks

Three more looks followed on 29 and 30 December 2026, at what the first run of `npm run pipeline -- outlines` left open. Their readers are named `look12-`, `look12b-` and `look12c-`, with the batch.

- `look12`: 1,312 places. Outlines that the rules could not settle, outlines cut by a neighbour, buildings that are gone, and every roof left over.
- `look12b`: 481 places. What the next run left open, the 114 buildings of 50 m² or more that only the City has and nobody had been asked about, and 95 roofs beside towers, whose first pictures showed low roofs too faintly. Also 251 outlines of 300 m² or more that seemed to stand beside their building; most of the rows in `moves.tsv` come from these.
- `look12c`: 67 places. The 18 roofs that the moved outlines left open, and 49 outlines that changed beside them, which gave no rows.

The reader `cutlook` came after these, on 30 December 2026. It looked at the buildings that lost ground to a neighbour's outline, at those whose height changed much and at those that were dropped, on the photos of 2023 and 2025 and the survey's heights. Its 75 answers and 38 moves put back outlines that had slid onto a neighbour or had given way to a City outline drawn too wide.

The reader `outlines-next` came on 31 December 2026, with the outlines that the makers and judges of the hand-made models had called wrong, each held to its model's plan, the survey and the photos of 2023 and 2025. It then searched the Overture outlines of 60 m² or more that the survey shows as open ground for buildings newer than the survey, and looked at those that had lost over 50 m²: 11 were such buildings and had given way to a site hut or to what stood there before. Those that had lost less were not looked at.

The reader `city-edge` looked on the same day, on the photos of 2023 and 2025 and the survey's heights, at two garages that only the City has and that nobody had been asked about, since they are under 50 m², and changed how sure `gone` is for a building that is partly standing.

Where a later look disagrees with an earlier answer, the later one stands here and the earlier row is gone. In a row that begins "the City's ... takes its place", an Overture outline goes because the City's outline of the same building was added. An open grandstand counts as a building.

## Moves

Some outlines stand metres beside their building: the survey did not tell where they belong and a guess was used, or the City's offset near them does not hold for that one building. A reader can say in `moves.tsv` where such an outline stands. It is one outline a row, tab separated, a header line first, sorted by source and outline; `pipeline/lib/outlines/moves.ts` reads it and refuses a line that is wrong, naming it.

| column                             | what it is                                                                               |
| ---------------------------------- | ---------------------------------------------------------------------------------------- |
| `source`                           | `overture` or `city`                                                                     |
| `outline`                          | the Overture id, or the City's `sf16_bldgid`                                             |
| `dx`, `dy`                         | metres east and north in EPSG:7131, up to 3 decimals, at most 10 either way              |
| `sure`, `reason`, `date`, `reader` | as in `answers.tsv`                                                                      |
| `seen`                             | the hash of that one outline as published; when the source changes it, the move is stale |

`dx` and `dy` are the whole move, from the outline as published to where it stands in the survey. They are not a step on top of the program's own move, so a later change of the offsets does not move the outline twice. A step that was read off a sheet has to be added to the program's own move first.

- A move is made after the outlines are chosen: it changes no choice, no group and no answer about a set of outlines. The cut by neighbours, the roofs left over and the heights all go by the new place. An answer about a roof left over (`piece`) names a point and an area, so it can go stale when an outline there moves.
- A move does not keep an outline from being cut or dropped, as the answer `overture` does.
- A building made of several City outlines needs a row for each.
- An Overture outline's move also moves its building parts, also where the City's outline is drawn.
- `pipeline/.cache/outlines/report.json` lists `moved` (with `step`, what the move adds to the program's own), `staleMoves` (not made: the outline changed or is not in the data) and `unusedMoves` (made, but the outline is not drawn).

## Still to draw

`to-draw.tsv` lists what no answer can put right, as found by 31 December 2026: an outline to draw, a join across the two sources, or a building that neither source has. It is a list for people: no program reads it, and an edit asks for no new run. Take a row out when its building is right.

| column                   | what it is                                                                                                             |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| `kind`                   | `draw`; `join` with the outline in `with`; `gap`, ground lost to a neighbour and kept by nobody; `missing`, no outline |
| `outline`                | the building's id, empty for `missing`                                                                                 |
| `lot`                    | its lot, where the look named one                                                                                      |
| `at`                     | longitude, latitude: the outline's middle, the lot's for `missing`                                                     |
| `missing_m2`, `extra_m2` | roof outside the outline and open ground inside it; empty where not measured                                           |
| `note`                   | what is seen; x and y are metres in the frame of the building's hand-made shape (`pipeline/towers`)                    |

The lock's `answers=` is a hash of both tables, so an edit of either asks for a new `npm run pipeline -- outlines`.
