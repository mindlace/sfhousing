# House fronts

The live dataset has no house fronts since 30 December 2026: the owner dropped them for now, and a new approach is to replace them. About this model no longer credits the street photos, so a live build refuses a lock with a `building-fronts` entry; one without builds. To ship fronts again, first bring back the credit ("House fronts read from street photos by Mapillary contributors, CC BY-SA 4.0", linked to mapillary.com) in Data and licences, then take the refusal out of `frontsLiveProblem` (`pipeline/lib/fronts/artifact.ts`), which must then still refuse fronts made with `--hide`. The code that makes and draws fronts stays, tested on the mini, which keeps its own; the rest of this page describes it.

Every house gets one small record of its street front: the type, the floors, the roof edge, the bay, the door, the garage. A record is read from street photos or guessed. `npm run pipeline -- fronts` makes the records and locks them as the `building-fronts` artifact. Every number is in `pipeline/fronts-config.ts`; the design is [the house fronts spec](../superpowers/specs/2026-12-24-house-fronts-design.html).

## Readings

`pipeline/fronts/readings.tsv` holds what was read of 25,379 houses from Mapillary photos ([its README](../../pipeline/fronts/README.md); the codes are in [guide.md](../../pipeline/fronts/guide.md)). `readReadings` (`pipeline/lib/fronts/readings.ts`) parses it. The table is finished: no command remakes it.

## Street sides

`streetSides` (`pipeline/lib/fronts/sides.ts`) gives a building's sides on public streets, each a line from left to right as seen from the street:

- `main` is the front. `corner` is a second street or a wing set back on the same one, `other` the rest. A building with no `main` side has no front.
- Two stretches of front are one side when their streets have the same centreline or name, or when they are parallel and either one also faces the other's street. The second case is a front along a street that changes name.
- `toLotLineM` is the least distance from the side to its lots' street line. `pavementM` is the ground 1 m past that distance, every metre along the side, in absolute metres from the ground surface ([ground.md](ground.md)). Under a bridge that is the ground beneath the deck ([decks.md](decks.md)), never the deck, but for the places that the ground's own fill misses ([ground.md](ground.md), "What it misses"). It is one distance for the whole side, so a door's place (`pavementPlace`) and its level always belong together. Where the lot line jumps outwards along a side, the levels behind the jump are of the lot's own ground. A lot that runs on over its street (all of Treasure Island's houses stand on one) ends before it for this: the pavement stays 3 m from the centreline. Side coordinates are EPSG:7131 metres; `lngLatOf` (`place.ts`) converts them for `groundAt`.

Centrelines are the ones the building boxes use: no freeways, private streets or park paths; and here no tunnels either, public or private: a name whose last word, the street's type, is `TUNL` or `TUNNEL` (`STOCKTON TUNL`, `ROBERT C LEVY TUNL`), and not `TUNNEL AVE`. A side is dropped when, at more than half of its steps, the point 1 m past the lot line there lies on another lot.

The sides and the main one among them are chosen on the lots as they are mapped; the end before the street is only for `toLotLineM` and the levels. In a development whose one lot covers its streets, a back wall would otherwise look over free ground of its own lot and could become the front. The one exception is a main side whose lot line is over 30 m (`streetM`) away, as on Treasure Island: its sides are chosen again on the land that ends before the street, and there one with another building before more than half of it is dropped, as long as another is left. A building that has no side on the lots as mapped gets none this way.

**The second try.** `citySides` (`city.ts`) runs `streetSides` for every building, then tries again for a building of at least 40 m² that has no side, when no other building on its lots has one or is a tower. This time:

- private streets count (`src_streets` layer `PRIVATE`);
- another lot is in the way only when a building stands on it and less than 10 m of public centreline runs over it, because common land and streets are often mapped as lots;
- the pavement stays at least 3 m from the centreline, on the house's side, because a lot can run over its own private street. Where the wall itself is within 4 m of the centreline, the pavement is 1 m from the wall instead, nearer than 3 m.

It never changes a side the first try found. Two buildings on one lot that both had no side can both get a front. It does not look at what stands between the wall and the street, so a few of its houses front another building or vacant land. The numbers are `FRONTS.sides.second`.

## Houses and types

`housesOf` (`houses.ts`) joins each main side to its lot, the assessor's year and use, the street roof edge and the reading. A building on a lot with no homes gets no record.

The guesses come from a small model, fitted once and kept in the repository as text: `pipeline/fronts/guess-model.json`. It gives first a likelihood for each type, then one for each field given the type. Python makes and reads it (`pipeline/fronts-model`, run by `python.ts` through uv). Beside its trees the file holds what else a guess depends on: the order of the facts, the land uses it knows, and a table of the houses it was fitted to (block, place, year, type), from which it knows what the houses nearby are. There is no correction of the mix to keep: types are drawn by likelihood.

So a guess stays put. `fronts` never fits: it asks the file about each house, one at a time, and a house whose own facts have not changed gets the same likelihoods and the same draw, whatever changed elsewhere. Two things still change a guess: another fact of the house itself (its street side, height, year or use), and its run. A run of like houses shares one type, so it follows a reading made in it or a house that joins or leaves it.

A new photo reading counts at once for the house it reads and for its run. The other guesses learn from it at the next refit, and `fronts` warns until then that the readings are newer than the model.

### Refitting

`npm run pipeline -- fronts --refit` is the only way the file changes. It fits the model to all readings, grades it (a read house's likelihoods come from models that never saw its block) and holds it to the two bars below. If it passes it writes the file, then makes the records from it and locks them. The file keeps its numbers, the day, the hash of the readings and the locked inputs it was made of; they reach the report and V47 in every later run.

Refit when readings were added or corrected, when a fact is added or computed otherwise (`features.py`: `fronts` then stops, naming the features that differ), or when the rules changed enough that the kept numbers no longer describe them. The numbers are of the refit: a change to the rules alone does not measure them again. Expect many guessed houses to change type, about one in seven when the inputs hardly moved, so do not refit as part of another change. Commit the model file, then run `fronts` once more, since the file is part of its code hash.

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

`npm run pipeline -- fronts [--refit] [--force] [--lock <path>] [--hide <block,…>] [--fixture]` needs uv, the fitted model and current `building-outlines`, `building-boxes` and `ground-surface` entries. It takes a few minutes and reads no network once the Python packages are installed.

- It stops before reading anything when the model file is missing or was fitted on other features.
- It prints the report, then checks two bars: the hidden type is guessed right for at least 55% of read houses, and no type's share differs from the readings' by more than 5 points. A run that misses one exits 1 and locks nothing; with `--refit` it leaves the model file as it was.
- `--refit` fits the model anew ([Refitting](#refitting)). It is never reused, and goes with neither `--hide` nor `--fixture`.
- `--hide` takes the readings of those assessor's blocks as unread, to compare guesses with photos. It needs a scratch lock (`--lock`). It guesses from a model fitted for that run without those readings, and never writes the file.
- An earlier run with the same code, config, inputs and hidden blocks is restored from `fronts-index/` in the shared cache (`fronts: reused <key>`). `--force` runs in full. A run or a reuse with the records, sides and report the lock already has keeps the entry's `retrievedAt`.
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

A lock with no `building-fronts` entry builds, with no front on any house and no warning; solids made with fronts are then refused, naming `solids`. A live build stops on any `building-fronts` entry and says to take it out or bring the credit back. A build from a scratch lock takes one, with a warning when it was made with `--hide`, and so does a fixture build, which says nothing. `build` also stops on a report without its two numbers. It also stops when the lock's `building-outlines`, `building-boxes`, `overture-buildings`, `datasf-parcels` or `ground-surface` is not the one recorded. Another streets, assessor, land-use, parcel or address file, code or config only warns, on live builds. Each message names `fronts`. The code hash covers `FRONTS_CODE_PATHS` (`pipeline/lib/version.ts`), the readings, the model and the tower files included. Commit a change to those before the run.

## Carving

`npm run pipeline -- solids` ([lot-solids.md](lot-solids.md)) cuts the front metre off each house with a record and puts a front from the kit in its place (`pipeline/lib/front-kit/`; every size is in `pipeline/front-kit-config.ts`). `pieces.parquet` stays as it is without fronts: today's shape is what a house falls back to.

- **The body** (`clean-body.ts`, `contest.ts`). See [The body behind the front](#the-body-behind-the-front). Below, the house's body is the one that wins: roof edge, fill and roof plan all read it.

- **Layout.** `siteOf` measures the site and the body's roof behind the front, and `frontOf` lays out the record's type on it: solids to add, spaces to cut, and a face for each wall with its windows. [The types and their parts](#the-types-and-their-parts) are below. A corner side gets a plain wall with windows, 0.5 m behind its line and so behind the main front. Over a garage its lowest floor has them under about every second column, where the sill is a metre or more over the pavement and 2.2 m are left up to the next floor; beside a shop it has none. Where the two roof edges are within 0.5 m of each other, both take the main front's.
- **The front's ends** (`runOn` in `house.ts`). Where the house's own side lies 0.3 to 1 m past the end of the line, the front runs on to it, unless a neighbour's building stands there. Where another of its street sides begins within 3 m of the end, the wall in between must be straight: a cut corner is not filled. Elsewhere it may slant, as the cheek of a bay does, if the side is straight from 2 to 4 m back. A corner side's front ends where the house's own wall does (`trimmed`): an end over 0.3 m long with no wall within 1 m behind the line is taken off, or it would stand as a fin beside a main front that is forward of it. A corner side with no such wall anywhere, or under 3 m long once trimmed, is left out (`corner_left_out`). The main front is not trimmed: there such an end is as often a notch for the front to close.
- **Join** (`join.ts`, manifold-3d). Each piece of the house's body loses the metre behind the front line and the openings, and gains the part of the front on its lot. What stands over the pavement goes to the nearest lot. A lot with less than 0.3 m of the front gets none of it: many houses pass their lot line by a hand's breadth. Nor does a lot whose piece has no shape today (`collapsed`), since no tile draws that piece; the lot beside it takes the share. Edges that move the shape by less than 2 cm are taken out, since a body rounded to the grid would otherwise cost a dozen slivers. Where that moves the bounds of the shape by more than a grid step it is not done (`solids.fronts.untidied` counts these pieces): on a wall that is all but flat the library can put a corner kilometres away. A corner over 5 m under the base, and under the pavement, goes down to the foot.
- **Filled behind** (`fill` in `body.ts`). The front stands at the foremost wall. Where the house's own wall lies further back than the front reaches, a closed block fills the space between them, up to the roof edge there, less 0.1 m. A gap deeper than 2.5 m is filled only that far, and the block stops at the house's own ends: it never goes past the body's sides. The block becomes part of the body before anything is cut, so doors, stairs and garages go through it. It is shared out by lot as the front is, and a part of it in a neighbour's building, or on a lot that is not the house's, is left out. Land on no lot may be filled, and so may a strip of another lot under 0.3 m wide.
- **Body and front.** The result is two meshes, closed together but not each alone. The body is an ordinary mesh with its foot at 0. The front holds the kit's faces, and any wall with a corner between the foot and the base (kind `plain`). Its heights are signed, with `FRONT_FOOT_DM` for the foot. Both stand on the building's `ground_m`, or on the pavement at the middle of the front where that is null.
- **Tried again** (`house.ts`). What counts as in a neighbour's building is the front as it is drawn: moved to the ends of its body, outside today's shape whatever body it stands on, and once more after rounding to the grid, a step inside the neighbour's outline. A front that only the move to the body's ends takes there keeps its own ends. A front that enters a neighbour's building is tried once more with its door at the pavement, then with up to 1.5 m taken off the end that stands there. One that adds over 250 triangles is tried once more with the record's own floors, where tall ones were drawn as more (`tall_floors`; `tall_floors_parts` is not of this kind, see Tall floors below), then without the low windows of its corner sides (`corner_windows`), then once with less on the whole of it: one garage, no cornice and no roof over the door; else a bay fewer; else nothing on its roof edge. The kit itself aims for 150; cuts at lot lines and blocks behind the front add the rest. A corner side that cannot be built is left out rather than the main front: at once when it is known to be at fault, else after the others. The main front then starts again from its full record.

### The body behind the front

Today's shape is often a ragged fit of the LiDAR's points. For each house with a front `solids` also makes a clean body, and takes it unless the LiDAR says that it is much further off.

- **The clean body** (`cleanRuns`, `cleanBody`) is the building's outline in one to three flat-topped runs from the main street back. Its heights are the survey raster's (`measuredCells` in `pipeline/lib/roofs/roof-error.ts`), read in rows 0.25 m deep and parted where the cells are least off the runs' medians; a run's top is its median. One more run must bring the mean error down by 0.1 m, be 1.5 m deep and differ by 0.5 m from the next, so a chimney or a parapet is not a run. Jogs of the outline under 0.35 m go, always inwards; a narrow notch, an L and a light well stay. The sizes are `FRONT_KIT.cleanBody`.
- **The contest** (`contestOf`). Both bodies are measured without their fronts over the same cells, by the mean height error (`meanM`). The clean one is taken while its error is at most `CLEAN_BODY_WORSE_M` (0.3 m) over today's (`bodyOf`). Today's also stays under 40 measured cells, or where they cover less than a quarter of the footprint (`leastCells`, `leastSeenShare`).
- **A low street edge** (`lowFrontM`). Where the clean body's roof edge at the street is more than 2 m lower than today's, before any false front, today's body stays: the first run is then a stoop, a yard or a low garage, and the front would stand on that with the house behind it bare.
- **Why today's body stands** (`KEPT_REASONS`). Each house has one reason, the first that holds in this order: too few cells, no clean body, a roof too far off, not on the house's lots, a low street edge; and last, given up by the front (below).
- **False fronts** (`withFalseFront`). Where today's roof edge at the street is 0.3 to 2 m over the clean one, and the LiDAR has the wall too, the first half metre of the clean body stands as high: the kit's front, which takes the wall's place, is as tall as the parapet. The LiDAR has it where today's edge is no more than 0.5 m under the median of the cells in the first 0.8 m behind the wall, nor over their 90th percentile. The strip ends a grid step inside what the main front takes off (`cutDepth`, 0.55 to 1.25 m), so nothing of it is left beside or behind the front. Where the front is then shortened at a neighbour, the house is built again on the clean body without a false front, which would stand on over the part given up.
- **A low part before the front line** (`lowBefore` in `low-before.ts`, sizes in `FRONT_KIT.before`). A stair, a landing or a porch is often mapped as a part of the building, and either body draws it as tall as the house, before the door. Where half of the LiDAR's cells over such a part are under 3 m and under half the house's height, the body gives its ground up from the front line on, and 0.3 m around it, and the kit's own stair and door stand there (`solids.fronts.stair_cleared`). A part stays when it is taller (an enclosed entry, a wing, or a stair with a tree or a roof over half of it), when it is a low room (the middle half of its cells within 0.5 m of one height, and that over 2 m: a flight slopes), under 1.5 m², more than 1 m past the front's ends, or seen by the LiDAR on under 40% of its cells. Where no front can be built without it, the house is built again with it. The corner sides are placed and trimmed on the body as the clearing leaves it: one that lies on the cleared ground is left out, and one that runs past the main line ends where the house does. A neighbour is still held to the whole shape.
- **The door at a measured stair** (`recordAtStair` in `measured-stair.ts`). A guessed house takes its door at the side nearest to such a part (left, centre or right), and a stair if its type can have one (`RAISED_DOOR_TYPES`): `solids.fronts.stair_moved_door` and `.stair_given`. A read house keeps its reading. The locked records keep the guess: the rule is in the kit, since only `solids` reads the survey there, and one measurement then both clears the ground and places the door. Where no front can be built so, the recorded door is tried on the cleared ground before the part is put back.
- **By lot** (`cleanPieces`). Each piece of the house gets the part of the clean body on its lot. A strip of a lot that the straight walls leave nothing on keeps the outline as it was, since every lot of a house must be drawn.
- **Tried again.** Where the clean body cannot be put on the lots, or no front can be built on it for any reason, the house goes back to today's shape and starts again: `today_off_lots` and `today_given_up`, the second with what went wrong in the row's `why`.
- **Triangles** are counted against today's shape whichever body is drawn, so the limit of 250 is over what the map draws without fronts. A clean body has about half of today's triangles: the house may have more on its front, or fewer in all.
- **The survey** (`roof-survey.ts`) is read from the shared raw cache, 10,000 houses at a time in order of place. With no LiDAR lock, or a tile missing from the cache or not as locked, `solids` stops on the committed lock before anything is made, naming each tile. From a scratch lock or the mini's no contest is held: `solids` says so, every house is counted `no_lidar`, and the artifact records no survey, which a build that ships refuses. `npm run pipeline -- fetch --restore --lidar` gets the tiles ([building-boxes.md](building-boxes.md)).

What it does not do: a roof that rises by a metre or less may become flat, since that is within 0.3 m on average.

### The types and their parts

`frontOf` (`types.ts`) builds every type of the list from its layout (`layouts.ts`), its floors (`levels.ts`), its door and garages (`openings.ts`), parts for the wall (`parts.ts`) and one plan for the roof edge (`roof-plan.ts`, `roofs.ts`):

| type  | its front                                                                                   |
| ----- | ------------------------------------------------------------------------------------------- |
| `GB`  | a steep gable to the street over a bay, a small roof over the door, stairs to an upper door |
| `CT`  | as `GB`, a floor or so over a garage or basement, the gable lower                           |
| `DH`  | a gable or a hip, a wider wall, a small roof over the door; the gaps at its sides are kept  |
| `FC`  | flat; one wide window a floor and a narrow one over the door; a thin cornice, drawn only    |
| `FCB` | one bay beside the door, a cornice                                                          |
| `SH`  | a shop's glass and door at the pavement, an awning, bays above                              |
| `MR`  | a half over the door and a wide half with a bay, a rail or a tile strip                     |
| `SS`  | stairs to an arched entry, one wide window over the garage                                  |
| `OG`  | the upper floor 0.5 m forward over a garage, a low wing with the entry beside it            |
| `PB`  | two flat planes, larger windows; no cornice, bay, trim or awning, whatever the record says  |
| `MB`  | big panes or balconies, no ornament                                                         |
| `AP`  | bays in a row, the door between them                                                        |
| `CO`  | one floor with a shop; without one, wide windows and one entry                              |
| `CR`  | a roof that slopes to the street with one dormer, a porch across the front, a low stair     |

- **The ground floor** is a shop where the record has one (and always on `SH` and a `CO` of one floor); such a front has no garage. A shopfront over 7.5 m, or one along which the pavement climbs over 0.6 m, is parted in two. `SS`, `OG` and `PB` always stand over a garage's floor.
- **Floors** (`levels.ts`) are counted from the pavement at the door to the roof edge at the street, 2.4 to 4.5 m each. Where the wall ends lower, at the eaves of a gable, a floor may be 2 m. With rooms on the lowest floor and a door up a stair, the plinth is at least 0.55 m as far as the floors can spare it, so that there is a stair. A `CT` or a `CR` of about 4 m or more with a garage, but too low for a floor over a whole garage, has one floor of rooms, 2.4 m or more up to the roof edge, over a basement of 1.6 to 2 m, with a garage door only where one 1.7 m high fits. A lower house, or one with no room for the stair, has one floor.
- **Tall floors.** Upper floors of 4 m or more (`tallM`), as where the record has few floors for the height, look like a missing row of windows: they are drawn as one floor more, or as many as it takes to be under 4 m, but none under 2.6 m (`leastPartedM`). So one upper floor of up to 5.2 m stays as it is. The lowest level keeps its height, less what it had taken of floors over 4.5 m. It is done in `levelsOf` alone, from which windows, bays and balconies are all counted. A corner side under the main one's roof edge follows it: it gets the main one's rows where they come out at 2.6 m or more there, and its tall floors are never parted into more than the main one has. It can still have a row more by the record alone, as its floors are counted from its own pavement: where that is lower, by 0.3 m or by a storey, the record's floors may be over 4.5 m there and not on the main front, or may fit at 2.4 m each there and not on the main front. A front that would lose a bay, its stair or its door for the new row keeps the record's rows (`tall_floors_parts`); it may lose trim, a balcony, a roof part, or its garage door where the street climbs across the front: the new row leaves the ground floor its least height, and over the higher end of the pavement no garage door fits under it. A `CO` of one floor is left alone. This is what is drawn: the record's floors do not change.
- **The roof edge** follows today's roof. Over a flat roof the record's gable, hip, slope, tile strip or shaped parapet is raised, as far back as the body is as wide and its roof no lower. Where today's roof is a gable to the street (0.8 m or more of rise) the front metre is closed as its gable end, and no second gable is put over it. Where today's roof rises from the street a wedge runs up to it. A cornice, a tile strip or a parapet on a pitched house is a false front, as they were built.
- **Triangles.** `frontOf` estimates what the joined front will add (`joiningTriangles`), and over 150 takes parts off in this order (`GIVEN_UP`): a corner side's low windows, garages past the first, the solid cornice (it is then drawn), a door's small roof, an awning and a porch's piers, balconies, a dormer or a parapet's shape, the roof of a porch across the front, windows beside a garage, the bays the type does without, a stair's run inside the house (the door comes down to the pavement), the other bays. The part that makes a type goes late: `SS`, `CT`, `DH` and `FC` give up every bay before the stair and `GB` all but one; `SH` keeps its awning, and `MR` and `MB` their balconies, until only bays are left. A `CR` gives up the windows beside its garage before its dormer. An awning hangs 0.25 m or more under the bays, or is left out.

A house keeps today's shape for one of these reasons:

| `fallback`  | why                                                                                                                                                |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `narrow`    | the front is under 3 m wide                                                                                                                        |
| `low`       | the roof edge is under 2.4 m over the pavement, or there is no roof behind the front line                                                          |
| `bent`      | the walls stray over 2 m from the front line, or over more than 20% of the front no wall of the house stands within 2 m behind it (separate wings) |
| `neighbour` | over 0.1 m² of the front, outside the house's own footprint, is in another building's                                                              |
| `bare`      | something of the front over 3.5 m high, its stairs apart, is over 2.5 m from the house's body: a wall with no house behind it                      |
| `triangles` | the front adds over 250 triangles                                                                                                                  |
| `open`      | today's shape, or the joined one, does not close                                                                                                   |
| `cut`       | the library gave an error, or nothing was left of a piece                                                                                          |
| `failed`    | another error anywhere in the house's work, which `why` holds                                                                                      |

An error after which the library cannot be trusted (`isTrap`: a trap, or a stack overflow) stops the command, naming the building.

`building-solids/fronts.parquet` has one row a piece of every building with a record, in the order of `pieces.parquet`. A building that a shape file names, as its own or as one it replaces, has none, drawn or not. Where the locked fronts still have a record of one, made before the file, `solids` stops at its start and names `fronts`; V47 would otherwise miss the house at the end of the build. The columns:

- `parcel_id`, `bid`, `ordinal`, `type`, `source`, `fallback` and `why` (null for a house with its front, but for one whose front could not be built on the clean body: `clean body: ` and what went wrong);
- `added_triangles`, of this piece;
- `level_m`: what body and front stand on, in absolute metres. It is `ground_m`, or the pavement at the middle of the front where that is null. Null on a fallback;
- `body`, `clean` or `today` (on a fallback too), and the blobs `body_vertices`, `body_indices` (as `pieces.parquet`), `front_vertices`, `front_indices`, `front_faces` (`front-kit/blob.ts`), all null on a fallback;
- `door_lng`, `door_lat`, `door_zero_m` and `garage_lng`, `garage_lat`, `garage_zero_m`: the places on the pavement before the main side's door and first garage, and the level of each there in absolute metres. The same on every piece; null without one.

`solids` prints `solids.fronts` (houses with a front) with `.read`, `.guessed` and `.type.<type>`; `.fallback.<reason>` and `.retry.<what>`; `.body.clean`, `.today` and `.no_lidar`, which sum to `solids.fronts`; `.body.today_few_cells`, `.today_no_clean`, `.today_worse`, `.today_off_lots`, `.today_low_front` and `.today_given_up`, which sum to `.body.today`; `.stair_cleared` (houses whose body gave up a low part before the front line), of its guessed ones `.stair_moved_door` (the door was guessed elsewhere) and `.stair_given` (no stair was guessed); of the cleared, `.stair_not_drawn` (the front has no stair all the same: a read house without one, a type that has none, or no room for it) and in that `.stair_missed` (a guessed house of a type that can have one); `.body.false_front`, a part of `.clean`; `.untidied` (pieces); and `.added_triangles`, `.added_mean_x10` and `.max_added` a house.

## The report

`npx tsx scripts/front-report.ts <lockPath> [--json]` prints the locked report, one line a count:

- houses read and guessed, how many of them the second try found (`second_try`), and buildings with no record by why (`no_side`, `not_residential`, `tower`);
- records of each type, read and guessed;
- `model_fitted`: the day of the fit, where the guesses are of a model fitted earlier;
- `held_out_type_pct`: how often a read house's type is guessed right with its block hidden, measured at the fit;
- `mix_pct` and `worst_mix_points`: each type's share of the read houses as read, and as the rules draw it with the readings hidden. The two cover the same houses. The guessed records' own mix differs from the readings' because unread houses stand elsewhere;
- from the locked solids, `fronts.drawn` by type, and `fronts.fallback.<reason>.<type>` with the first ten buildings of each.

## Live build

2026-12-26, dataset `2026-12-26-dc0944c4`.

- **`fronts`** (101 s): 149,483 records, 24,673 read and 124,810 guessed. No record: 8,274 houses with no street side, 2,546 not residential, 2,430 with a shape file. The type is guessed right for 59.04% of the read houses with their block hidden, and the worst share is 1.34 points off (`GB`).
- **`solids`**: 148,029 houses drawn, 24,493 read and 123,536 guessed. The other 1,454 keep today's walls: low 736, over the triangles 588, bent 73, neighbour 38, cut 11, bare 7, open 1; none failed.
- **Triangles**: a front adds 74 to a house on average and 250 at most. The design hoped for 60; the owner accepts the cost until staging has been tried.
- **Bodies**: 115,805 cleaned and 32,187 as today, 28,883 of them since the clean one is further from the LiDAR.
- **Second tries**: 1,425 corner sides left out, 938 simpler fronts, 197 without corner windows, 159 shortened, 138 with the tall floors kept, 75 with the door lowered.

## Pictures

`npx tsx scripts/front-views.ts <read version> <guessed version> --out <dir> [--only <street,…>]` takes the pictures from which the look of the fronts is judged, as `tower-views.ts` does for the towers. Both datasets must be in local R2; it builds the app with `VITE_E2E=1` and serves on port 4174. `--only` takes a street's name, or the block of a name that ends in one (`waller,0928`), and leaves the other streets' pictures as they are; the page leaves out what was never taken.

- `FRONT_STREETS` are the twelve streets of the design's trial. The readings hold no house of eight of them, so there both pictures are guesses. `READ_BLOCKS` are four blocks of the same streets where most houses were read. Each part of the page says how many were.
- Each street is seen at zoom 15.5, 17 and 18 in both themes, the dataset as it is beside the one with the readings hidden, and once more at zoom 14.4 and 15.1, on either side of the change from zoom 14's tiles to zoom 15's.
- `FRONT_DETAILS` are the points asked about by name (gables, shopfronts, balconies, a sliver at a lot line), each on one house at zoom 18; the page shows the middle of the picture, enlarged.
- Each row of `index.html` has the line to paste in the console of a dev build to stand in the same place.

The second dataset comes from a scratch lock of its own, with the readings of the blocks that hold any hidden (`--hide` refuses a block without one):

```bash
npm run pipeline -- fronts --lock <guessed lock> --hide <block,…>
npm run pipeline -- solids --lock <guessed lock>
npm run pipeline -- build --lock <guessed lock>
npm run pipeline -- upload <guessed version> --local --lock <guessed lock>
```
