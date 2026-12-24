# House fronts

Every house gets one small record of its street front: the type, the floors, the roof edge, the bay, the door, the garage. A record is read from street photos or guessed. `npm run pipeline -- fronts` makes the records and locks them as the `building-fronts` artifact. Every number is in `pipeline/fronts-config.ts`; the design is [the house fronts spec](../superpowers/specs/2026-12-24-house-fronts-design.html).

## Readings

`pipeline/fronts/readings.tsv` holds what was read of 25,379 houses from Mapillary photos ([its README](../../pipeline/fronts/README.md); the codes are in [guide.md](../../pipeline/fronts/guide.md)). `readReadings` (`pipeline/lib/fronts/readings.ts`) parses it. The table is finished: no command remakes it.

## Street sides

`streetSides` (`pipeline/lib/fronts/sides.ts`) gives a building's sides on public streets, each a line from left to right as seen from the street:

- `main` is the front. `corner` is a second street or a wing set back on the same one, `other` the rest. A building with no `main` side has no front.
- Two stretches of front are one side when their streets have the same centreline or name, or when they are parallel and either one also faces the other's street. The second case is a front along a street that changes name.
- `pavementM` is the ground 1 m outside the lot's street line, every metre along the side, in absolute metres from the ground surface ([ground.md](ground.md)). Side coordinates are EPSG:7131 metres; `lngLatOf` (`place.ts`) converts them for `groundAt`.

Centrelines are the ones the building boxes use: no freeways, private streets or park paths. A side whose pavement lies on another lot is dropped.

**The second try.** `citySides` (`city.ts`) runs `streetSides` for every building, then tries again for a building of at least 40 m² that has no side, when no other building on its lots has one or is a tower. This time:

- private streets count (`src_streets` layer `PRIVATE`);
- another lot is in the way only when a building stands on it and less than 10 m of public centreline runs over it, because common land and streets are often mapped as lots;
- the pavement stays at least 3 m from the centreline, on the house's side, because a lot can run over its own private street. Where the wall itself is within 4 m of the centreline, the pavement is 1 m from the wall instead, nearer than 3 m.

It never changes a side the first try found. Two buildings on one lot that both had no side can both get a front. It does not look at what stands between the wall and the street, so a few of its houses front another building or vacant land. The numbers are `FRONTS.sides.second`.

## Houses and types

`housesOf` (`houses.ts`) joins each main side to its lot, the assessor's year and use, the street roof edge and the reading. A building on a lot with no homes gets no record.

The guesses come from a small Python model (`pipeline/fronts-model`, run by `python.ts` through uv). It learns from the readings: first a likelihood for each type, then one for each field given the type. A read house's own likelihoods come from a model that never saw its block; they grade the guesses.

To run the model's own tests, name the venv, so that none is made inside the project:

```bash
UV_PROJECT_ENVIRONMENT="$PWD/pipeline/.cache/fronts-venv" \
  uv run --project pipeline/fronts-model --frozen pytest pipeline/fronts-model/tests
```

## Rules

`pipeline/lib/fronts/rules.ts`:

- **Years.** A type is guessed only for the build years in `FRONT_TYPE_YEARS`. A house with no year may have any type. A reading keeps its type whatever the year.
- **Rows.** Neighbours on one street, at most 1 m apart, within one year and 1 m of height, are a run and share a type. An unread house takes the type of the nearest read one in its run. A run with no reading draws one type by its houses' mean likelihoods. A house with no year is a run of one.
- **Draws** are by likelihood, not the likeliest, so rare types keep their share. A draw is a hash of the lot, so the same inputs give the same city.
- **Floors** must be 2.4 to 4.5 m each, from the pavement to the street roof edge. A read count that does not fit is replaced by a guess that does. A roof under 2.4 m above the pavement gets one floor: most are houses below the street or small buildings at the back of a lot.
- **Fields.** A guess is the likeliest value that agrees with what is known (no bay has no bays; a door at the pavement has no outside stair). Door side, roof edge and tone vary along a run, among values at least 15% likely. The door side follows the nearest read house of the run.
- **CR**, the Craftsman house, is not in the guide: `trainingType` makes it from the reading, year, floors and roof.

A house read as OT has no matching front and gets the likeliest type its year allows.

## The command

`npm run pipeline -- fronts [--force] [--lock <path>] [--hide <block,…>] [--fixture]` needs uv and current `building-boxes` and `ground-surface` entries. It takes about 200 seconds and reads no network once the Python packages are installed.

- It prints the report, then checks two bars: the hidden type is guessed right for at least 55% of read houses, and no type's share differs from the readings' by more than 5 points. A run that misses one exits 1 and locks nothing.
- `--hide` takes the readings of those assessor's blocks as unread, to compare guesses with photos. It needs a scratch lock (`--lock`).
- An earlier run with the same code, config, inputs and hidden blocks is restored from `fronts-index/` in the shared cache (`fronts: reused <key>`). `--force` runs in full.
- `--fixture` makes the mini fixture's records from its own readings and `guesses.json`, with no Python and no bars.

Buildings that a tower file draws or replaces (`pipeline/towers/`) have no side and no record.

## The artifact

| file             | what it holds                                             |
| ---------------- | --------------------------------------------------------- |
| `fronts.parquet` | a `FrontRecord` a house (`record.ts`), sorted by building |
| `sides.parquet`  | a `StreetSide` a row, houses or not, by building and side |
| `report.json`    | the report below                                          |
| `inputs.json`    | the code, config, hidden blocks and source hashes         |

`readFronts` (`artifact.ts`) loads them all. Columns have the names of the TypeScript fields.

`build` stops when the lock's `building-boxes`, `overture-buildings`, `datasf-parcels` or `ground-surface` is not the one recorded. Another streets, assessor, land-use, parcel or address file, code or config only warns, on live builds. Each message names `fronts`. The code hash covers `FRONTS_CODE_PATHS` (`pipeline/lib/version.ts`), the readings, the model and the tower files included. Commit a change to those before the run.

## The report

`npx tsx scripts/front-report.ts <lockPath> [--json]` prints the locked report, one line a count:

- houses read and guessed, how many of them the second try found (`second_try`), and buildings with no record by why (`no_side`, `not_residential`, `tower`);
- records of each type, read and guessed;
- `held_out_type_pct`: how often a read house's type is guessed right with its block hidden;
- `mix_pct` and `worst_mix_points`: each type's share of the read houses as read, and as the rules draw it with the readings hidden. The two cover the same houses. The guessed records' own mix differs from the readings' because unread houses stand elsewhere.
