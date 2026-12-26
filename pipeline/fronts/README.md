# House front readings

`readings.tsv` holds what was read of 25,379 San Francisco houses from street photos: one house a line, tab separated, a header line first, sorted by lot. The build uses it to give those houses the kind of front they have, and to guess the rest. `pipeline/lib/fronts/readings.ts` reads it.

## How it was made

Mapillary street photos were flattened onto the known street line of each lot and read by a language model that reads pictures, following [guide.md](guide.md). The guide names every field and code. A house is in the table when all of these hold:

- the photo's position passed its own check (`self_check` at least 0.1);
- the reader could tell which house belongs to the lot (`align` is `ok` on every line);
- the reader gave a type;
- the City's data gives the building's height and lot.

No photo is stored here. The table is finished: no command remakes it.

`guess-model.json` beside it is the model fitted to these readings, from which the other houses are guessed. `npm run pipeline -- fronts --refit` writes it; see [house-fronts.md](../../docs/dev/house-fronts.md#refitting).

## Columns beyond the guide

| column       | what it is                                                                                                                                                                                                                                                                                                                            |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lot`        | The City's block and lot number, the guide's `label`.                                                                                                                                                                                                                                                                                 |
| `cnn`        | The street the photos were taken from, by the City's centerline number (DataSF Streets, `3psu-pn9h`), so the front that was read is the one on that street. It was added afterwards from the lists of photo pages given to the reader: each page is one side of one street, and every lot here is on the pages of exactly one street. |
| `self_check` | How well the photo's position agreed with the buildings around it; higher is better.                                                                                                                                                                                                                                                  |
| `photos`     | The one or two clearest photos, as Mapillary image id and year (`id:year`), separated by `;`.                                                                                                                                                                                                                                         |

The guide's `number` (the house number) is left out as a column. A few notes still quote one.

## How far to trust it

| check                                             | result                                            |
| ------------------------------------------------- | ------------------------------------------------- |
| Two readers agree on the type                     | 83%                                               |
| Two readers agree on floors                       | 98%                                               |
| Two readers agree on the garage                   | 96%                                               |
| Two readers agree on a pitched or flat roof       | 97%                                               |
| The wrong house was read, judged by house numbers | 2 of 137                                          |
| The photo sits 1 to 2.5 m to one side             | about 15% of houses, a count by eye on 63 of them |

So left and right are hints only, and no position is measured from a photo. A `?` means the reader could not see it.

## Types

| type  | readings | type | readings |
| ----- | -------- | ---- | -------- |
| `FCB` | 5,644    | `SS` | 1,455    |
| `AP`  | 2,835    | `SH` | 1,298    |
| `MR`  | 2,428    | `DH` | 1,226    |
| `MB`  | 2,187    | `PB` | 995      |
| `OG`  | 1,720    | `CT` | 849      |
| `GB`  | 1,696    | `CO` | 824      |
| `FC`  | 1,692    | `OT` | 530      |

The design's table of types counts only the readings whose lot has a build year on record, 182 fewer in all.

## Credit

Read from street photos by Mapillary contributors, [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/), <https://www.mapillary.com/>.
