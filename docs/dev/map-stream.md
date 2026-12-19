# The map feed from a stepped world

`createMapStream(deps, windowMonths)` (`src/lib/sim/world/map-stream.ts`) turns the plan world's events into the map's whole-cell `TimelineUpdate`s (spec `docs/superpowers/specs/2026-11-13-map-stream-design.md`, S17). It is worker-safe and under the determinism rule (no transcendental `Math`).

`MapStreamDeps`: `massing` (a `MassingCtx`: `records` answer for every parcel of every ready cell, `input.parcels` places cells and gives the city feed its label points), `cellReady(cellId)` (the cell's chunk records are loaded), `warnOnce(key, msg)`, `now?()` (budget clock, default `performance.now`), `massingCap?` (test seam, default 60,000), `flagsOf?(world, statics, row)` (the row's `SLOT_FLAG` bits, asked when its cell is packed and when its marker is read; default 0).

## Host calls

- Buffer `createWorld`'s events and replay them to `onEvent` once it returns. `onEvent(e, world, statics)` for every event of the plan's world; it marks the project's cell dirty and packs nothing.
- `flush(world, statics, budgetMs)` between steps: packs dirty cells, oldest first, until about `budgetMs` has passed. Returns one update, or null when nothing changed.
- `rewind(world, statics)` after restoring the plan's world.
- `snapshot(world, statics)` for `resyncMap`.
- `cellsFor(wanted)`: a pure query for the cells outside `wanted` of multi-parcel projects anchored in it. Call it after each non-null `flush` and on a viewport change, and add the result to the chunk loader's wants; an anchor cell waits until those chunks are ready.

## Rules

- A slot is a project. Its cell is the cell of its smallest `ParcelId`; its pick parcel is its largest-area parcel.
- A cell is packed whole from `scheduleAt(world, statics, row, lastDay)` of every project in it (`lastDay` = last day of `world.month`). A live project has the stage days known so far, `NaN` for stages not entered, and an open end.
- A cell whose chunks are not loaded waits and stays dirty.
- Revision 0 is the first update and every `snapshot`; every other update is the next number, across rewinds.
- Demolitions: a lot and the day a project enters construction on it. Revision 0 carries all known; later updates carry those new or changed in `demolish`. Sent as soon as known, even while the lot's cell waits for its chunk, so the old building can disappear before the new one is drawn (revision 0 already does). The page's map turns each into a lot day, a window the shader tests against the clock, and writes it in the swap of the mesh that draws the replacement ([mesh-lots.md](mesh-lots.md), "Lot days"). A lot can appear in `demolish` more than once; its windows merge ([map-interfaces.md](map-interfaces.md), "Timeline demolitions after revision 0").
- Flags: each slot carries `flagsOf`'s answer for its row in `slotFlags`, read at pack time. They are part of the row's sent key (`scheduleKey(s, flags)`: the stage days, end, revisions with their options and `|f<flags>`), so a rewind repacks a cell whose row kept its schedule but changed its flags.
- `rewind` compares the projects last sent with the restored world. A project gone or with a changed row (its schedule or its flags) dirties its cell; a cell left with no project goes into `removedCells`. A lot whose demolition no longer holds goes in `restore`; a lot whose day changed goes in `restore` and then `demolish`. On the map `restore` drops the lot's windows (`LotDays.amend`) and the `demolish` after it adds the new one, both committed with the swap of the lot's mesh. Unchanged cells are not sent again.
- `snapshot` is unbudgeted. Cells waiting on chunks stay dirty. Pending restore and removals are superseded.
- Pipeline projects at the dataset date go out in the first updates.

### The city feed

The stream composes `createCityFeed` (`src/lib/sim/world/city-feed.ts`, worker-safe, under the determinism rule) with `anchorOf` = the row's `place(...).anchor` and the stream's `flagsOf`. It sends one marker per row with a T11 lot in `TimelineUpdate.city` (the wire contract and sizes: [map-interfaces.md](map-interfaces.md), "The citywide feed"). The page reads it for Activity and the controller for its debug counts; no layer draws it.

- `onEvent` touches the event's row, whether its cell is ready or not. Nothing else runs per world step.
- `flush` takes the touched rows and sends those whose marker differs from the one sent, ascending, read at `lastDay` through `scheduleAt` (so a marker's days are its slot's whenever both exist). An update goes out for city rows alone; a flush with no changed row and nothing else pending returns null.
- Revision 0 (the first flush and every `snapshot`) carries every marker of the world, whatever was touched.
- `rewind` runs the feed's rewind after the stream's own, and every row whose marker now differs from the one sent (a day, the homes, the existing homes or the flags) is resent. When a marker at or past the restored world's `n` was sent, `n` is the drop floor; a surviving row whose sent marker is now null (it lost its lot) lowers the floor to that row, since only `from` takes a marker off the page (the lowest over the rewinds since the last flush). The next update's `city.from` carries it, even with no row in it and no event since, and that update also carries every row with a marker from the floor to the world's row count then: the refill's loud steps may re-create rows there before the flush, touched or not, with a lot or not, and the page forgets every marker at or past `from` first.
- Days are the world's as of `lastDay`, ahead of the playhead too: the page and its shaders hide what the clock has not reached.

## Massing memo

One massing per project revision, keyed by the revision's content (its day, units, stories and, on a simulated revision, its option), so never stale. A simulated revision draws its option (`generateForm` at the option's form and stories, see [building-choice.md](building-choice.md)). Kept to 60,000, then LRU. After a rewind, massings of removed projects stay until evicted.

## Draining and `complete`

The slicing unit is one project's massing work: a cell's massings are spread over several flushes and the cell is sent only whole. So with a finite budget `flush` can return null while a cell is part-done. Drain with an `Infinity` budget, or until an update has `complete: true`; never until null.

Every update sent while `world.month >= windowMonths` and no ready dirty cell is left carries `complete: true` (a cell waiting on chunks does not block it). When nothing else is pending, one update with no cells is sent just to say so, once; a rewind or a later update with `complete: false` re-arms that.

Open items for `ensemble-runner`, both past the 50 ms slice limit on the live city: one project's massing costs up to about 635 ms cold (`CASE:2007.0946PRX:phase:3`), for example warm massings ahead of time; `snapshot` is unbudgeted and costs about 1,165 ms cold, so answer `resyncMap` in slices or from a warm memo.

## Numbers

Seed 1, 480 months, quiet machine (lock held), Apple M5 Pro.

- Measurement 1 (`.superpowers/sdd/map-stream/measurement-1.md`). Live `2026-11-10-6ee5a23d`: 124 cells, every cell packed more than once, total packing 1.37 s, p95 flush 3.8 ms, p95 cells per update 22. Bench city: 256 cells, total 4.7 s, p95 cells per update 121.
- `map-stream.perf.spec.ts`. Bench city: worst flush 22.5 ms, p95 20.1 ms (bar met); snapshot cold 532 ms, warm 62 ms. Live `2026-11-10-6ee5a23d`: longest flush 631 ms (month 9); snapshot cold 1,165 ms, warm 6.3 ms.
- Still owed (ensemble-runner, timeline-ui): the controller's cost to apply one update of 22 (live) and 121 (bench) cells, and `npm run bench:map` while a fill streams (plan Task 9).

## Tests

`map-stream.spec.ts`, `map-stream.rewind.spec.ts`. Timing: `map-stream.perf.spec.ts` (`npm run test:perf`), `scripts/map-stream-measure.ts`, `scripts/map-stream-live.ts`.
