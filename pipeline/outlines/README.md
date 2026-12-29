# Answers about building outlines

Two sources draw San Francisco's buildings: Overture and the City (DataSF building footprints). Where they differ much, somebody looked at both outlines on the City's 2023 aerial photo and the 2023 laser survey's heights, and said which one is the building. `answers.tsv` holds those answers: one a line, tab separated, a header line first, sorted by the outlines' ids. `pipeline/lib/outlines/answers.ts` reads it and refuses a line that is wrong, naming it.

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

## Where the first answers came from

3,581 places were looked at in December 2026. `scripts/import-outline-answers.ts <look.json> --date <day>` turned the look's file into this table. The readers had other words for a building only the City has; the word stands at the start of the reason: `missing:` and `misplaced:` became `add`; `shed:`, `drawn:`, `none:` and `unclear:` became `not-add`. The script writes the whole file, so running it again removes every answer added since.
