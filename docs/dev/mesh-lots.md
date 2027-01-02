# Mesh lots

Every building on every page is the mesh layer's: the map's existing buildings, the simulated buildings of the timeline, the generated buildings of `/p` and the paint preview, and the history's moved lot looks (sand, slabs, stalled floors). One WebGL2 custom layer, `mesh-lots` (`src/lib/map/mesh/`), draws them. The existing buildings are meshes of the buildings tiles with per-lot state in a texture: a lot's view, tint and clip change by writing one texel, with no re-mesh. The simulated and generated buildings are sim cells: meshes of the projects' own footprints, whose stage dates sit in a texture of project rows, so time passing is a uniform and a date change is a row write. Models (a project, a construction site) draw in place of a lot's box or a project's massing. Designs: `docs/superpowers/specs/2026-12-16-mesh-lots-design.html` (stage 1, the existing buildings) and `docs/superpowers/specs/2026-12-18-mesh-lots-stage-2-design.html` (stage 2, the rest); plans: `docs/superpowers/plans/2026-12-17-mesh-lots-stage-1.html` and `docs/superpowers/plans/2026-12-18-mesh-lots-stage-2.html`. What stays on deck.gl is under "What stays on deck".

## The layer

`MeshLotsLayer` (`layer.ts`, id `MESH_LAYER_ID = 'mesh-lots'`) is a MapLibre `CustomLayerInterface`. `SimMap` creates one `LotRuntime` (`createLotRuntime`) and one layer per map in `addMesh`, once the style has loaded, and adds the layer before `CHUNK_LAYERS[0]`. Stack: base, `transit-access`, cars, transit stops, roads, `mesh-lots`, chunk layers, labels, `overlay-anchor`. Deck's layer groups (the bars, halos, tape and dashes, the limits, the outlines and the brush ring) sit after it, beneath the labels.

- **Zooms.** Tiles z12 to z15 (`MIN_TILE_Z`, `MAX_TILE_Z`); beyond z15 the z15 meshes overzoom. The archive is the `buildingsTiles` PMTiles in the manifest, the same one the old `existing-buildings` layer read. With `meshTiles` in the manifest, z14 and z15 read `mesh-tiles.pmtiles` instead (`meshArchiveUrl`, see "Mesh tiles"); z12 and z13 read the buildings archive, and the lots with hand-made towers from the mesh archive.
- **One opaque pass at every zoom.** The z12 to z13 opacity ramp of the old fill-extrusion is a screen-door fade: a 4×4 ordered dither against `fadeForZoom` (0 at z12, 1 from z13) discards fragments. Pick uses the same discard, so a faded-out fragment never picks.
- **Draw order.** On the ground, first the sheets that lie on it (cleared lots, the simulation's flat footprints, the history's sand and slab): drawn nearer, tested for depth and leaving none, so whatever stands covers them; a tile part runs again for them only while a lot in it is cleared (`cleared-lots.ts`). On a flat map they draw with the rest. Then: tiles; one instanced draw per model; the bridge decks (they stand, so they write depth, and the ghosts blend over them); the sim cells' solid pass; the moved lot looks; the made bridge models' faint parts ("Thin parts"); the sim cells' ghost pass; the models again for their ghost fragments. Depth-tested against MapLibre's depth buffer (see "The passes").
- **`SimMap` keeps the layer informed.** `setTheme` on a theme switch (colours only, no rebuild); `pending` to the loading state; `retry()` on a failed archive. A sim program that fails to compile or link reports once (`onSimProgramError`); no sim cell is drawn then and the tiles keep drawing.

## Tiles, worker and cache

`tiles.ts`, `worker.ts`, `worker-core.ts`, `build.ts`.

- A worker (`worker.ts`) opens the archive and meshes each requested tile (`meshTile`): decode, group the features by lot, extrude each polygon. Coordinates stay in the tile's own extent (4096 here, not MapLibre's 8192); the layer scales when it draws.
- **Parts.** A tile is split into parts of at most `MAX_LOTS_PER_PART` (65,535) lots, so a vertex's lot index fits a uint16. The index is part-local; each part carries a lookup texture mapping it to the registry's global index. A mesh tile arrives already cut into parts by the pipeline.
- **Vertex** (`STRIDE` 12 bytes): int16 x, y; uint16 z in decimetres; uint16 part-local lot; the ground in three bytes (8 to 10): two 12-bit levels in decimetres from -60 m, the one the vertex is drawn from and the ground at its own place, all zero with no ground (`ground-bits.ts`; "On the ground"); uint8 gradient. Indices are uint16 up to 65,536 vertices, else uint32; the pipeline cuts mesh-tile parts at 65,536 vertices, so a part is 16-bit except one lot alone over it. Coordinates stay in the tile's own extent: 4096 for a tile meshed here, 8192 at z15 and 16384 at z12 to z14 for a mesh tile (`TileMeshData.extent`). A part may have its own (`MeshPart.extent`), as the towers' parts do in a z12 or z13 tile, and the layer sets the scale for each part.
- **A lot** (`TileLot`) is the features sharing a key (the `parcelId`, or `~z/x/y/featureIndex` for a feature with none). Its `heightM` is its tallest box, its `hs` the first non-null `hs` among its features, its centre the mean of its features' bbox centres.
- **Wanted tiles** come from `map.coveringTiles` with `tileZoomToHorizon` as `calculateTileZoom` (see Fog; "On the ground" for a lifted map). `planFrame` turns them into draw, request and cancel lists. A tile not yet loaded draws its nearest loaded ancestor, else its loaded children, so a pan shows no holes. At most `MAX_IN_FLIGHT` (6) requests; pending tiles neither wanted nor ahead are cancelled; a failed tile is not asked for again until `retry`.
- **GPU cache.** `TileCache` is LRU by bytes: 256 MB, or 96 MB when `deviceMemory` ≤ 4 or the pointer is coarse (`cacheCapBytes`). Tiles in the current draw plan are never evicted. A tile with no buildings counts 64 bytes. Tiles fetched ahead of the view leave by their own order (next).
- **Tiles ahead.** Once every tile the view wants is loaded, failed or in flight, the free slots go to the tiles just outside it, so a pan finds its buildings there.
  - **Which.** `tilesAhead`: those a pan of up to half the view's longer side (`AHEAD_VIEW_SHARE`) would make the view want. `panReach` works out how far each is from the view's own tests (`boxMeetsView`, `beyondFog`), with no search. They are asked for at the zoom of the wanted tile beside them and overlap no other tile. Past pitch 60 a pan also changes the zoom of tiles already in view; those are not fetched ahead, and are drawn at their old zoom until the new one is in.
  - **Order.** The soonest first. While the centre moves, and for 250 ms after (`TRAVEL_HOLD_MS`), those the present direction brings in come before the rest (`followTravel`). The ring is worked out again only when the camera, the canvas, the ground, the fog, the direction or the wanted tiles change.
  - **Slots.** A wanted tile with no slot takes one from the tile least ahead, which is cancelled. A tile in flight goes on while it is wanted or ahead, and is cancelled when it is neither.
  - **Upload.** Every arrived tile the view wants goes up in the next frame. One ahead goes up in a frame with no wanted one, and only one a frame, the soonest first. One that arrives when it is ahead no longer is dropped, unless the view asked for it itself and has just left it. When the last is in, the map is idle again.
  - **Memory** (`AheadMemory`, `aheadBudget`). A quarter of the 256 MB cache at most, and never more than the wanted tiles and those just seen leave of it. A tile is just seen for 5 s after the view last wanted or drew it (`JUST_SEEN_MS`). Tiles seen longer ago that lie in the ring's area count as part of the ring. Over the cap, tiles go in this order: those fetched ahead that are ahead no longer; those seen longest ago outside the ring's area; the ring's area from its far end, seen or not; and last, as with no ring, those just seen. A tile evicted while still ahead is not fetched ahead again until it has left the ring, so a full cache does not fetch one tile over and over.
  - **No ring in a crowded cache.** Once a tile just seen has to go, there is no ring for 5 s: the cache cannot hold what the view passes over, and each tile more costs one the view may turn back to. A large window over downtown gets there after some seconds of panning one way. The ring then helps less than in a small one, but turning back almost never misses more than with none. A map at rest asks for one frame when the 5 s are up, or when tiles that stop being just seen leave room, and only if the ring then has something to fetch (`wakeAtMs`); with its ring in, it draws none.
  - **None** with the 96 MB cache (a downtown view can fill it alone, and it is a phone's data), nor while the browser asks to save data (`navigator.connection.saveData`).
  - **What the page is told.** `pending`, `loads`, `onPendingChange`, `onTileLoaded` and `onArchiveError` speak of wanted tiles only. A tile ahead that loaded or failed is told when the view first wants it. A failed one is not asked for again until `retry`.
- **Mesh tiles.** The dataset can also carry `mesh-tiles.pmtiles` (manifest key `meshTiles`): every building at z14 and z15, and at z12 and z13 the lots with hand-made towers (the far tiles), in the layer's own vertex, made in the pipeline from the building solids ([lot-solids.md](lot-solids.md) for the format and how they are made). The page passes the manifest's URL as `meshArchiveUrl`; a dataset without `meshTiles` passes none, and the worker then never asks for a mesh archive.
  - **Worker.** `init` carries `url` (the buildings archive) and `meshUrl` (or null). A tile at z14 or z15, with a mesh archive open, is asked of it first: `tileMeshFromMeshTile` (`mesh-tile.ts`) decodes the tile with the shared codec (version 5, a compact stream the decoder expands into this vertex; [lot-solids.md](lot-solids.md) "Mesh tiles"), the ground is written into each vertex, and the bytes become the tile's parts, with no meshing. The worker times each decode and returns it in the tile reply as `decodeMs` (0 for a tile drawn from the buildings archive and for an empty one). A tile of an older version or a damaged one fails the decode and takes the fallback below. A tile the mesh archive does not hold is empty (`mesh`, no parts). When its fetch or decode fails, the worker asks the buildings archive for that tile and meshes it as before (`source: 'mvt'`). The fallback is per tile; the other tiles stay mesh tiles.
  - **Towers.** A hand-made tower has one shape, stored at every zoom in parts with `normals` (four signed bytes a vertex: x east, y south, z up and a 0) in the transfer list. The layer keeps them in a buffer of their own, which lights the part ("Lighting and parity", Stored normals). Every part of a drawn tile is drawn, at every zoom.
  - **Towers at z12 and z13.** With a mesh archive open, the worker asks both archives at once. It meshes the buildings tile without the lots the far tile names, then adds the far parts, each with its own `extent`, on the ground as at z14. A lot is left out by its parcel id alone, whether the far tile draws it or has only a row of it (a lot whose old boxes reach this tile over its edge). A feature with no parcel id is always drawn: nothing else has it. When the far tile is absent, fails or will not decode, nothing is left out and the tile is as it was without towers. The reply's `source` is `'mvt'` and no fallback is counted.
  - **A lot with a row and no vertex** (a far tile's) is in the registry and in `renderedBoxes()` with the whole lot's boxes, and its centre may lie outside the tile. It draws and picks nothing. Its state costs at most a second draw of the part, while it is cleared.
  - **Keys.** A lot's key is its parcel id, else `~<bid>/<ordinal>`; in a z12 or z13 tile a building on no lot has the buildings tile's `~z/x/y/featureIndex`.
  - **Overhang.** A piece is stored whole in the tile holding its centre and never cut, so it can reach past its tile's box by at most `MESH_TILE_OVERHANG` (2048 grid steps; the build counts pieces past it and V43 fails). In MapLibre's 8192 units a tile that is `meshOverhangUnits(z)`: 2048 at z15, halved with each zoom to 256 at z12. The fog cull widens a mesh tile's box by it (`beyondFog`'s margin, through `boxCorners`), so a tile whose box is past the fog but whose pieces are not is still drawn. A tile just off screen may hold a piece that reaches into view, so `meshNeighbours` adds, to the tiles MapLibre wants, the 8 neighbours of each whose box widened by the overhang meets the view (`boxMeetsView`). It never asks for a tile that overlaps another tile asked for or held, at any zoom: a neighbour inside a held tile is dropped, and one that holds a held tile gives way to its other children, each tested at its own zoom. The finest covering tiles' neighbours come first, as a z12 or z13 buildings tile is cut at its edge and would lose the buildings that reach over it.
  - **Degradation.** When one mesh tile fails, its buildings-archive fallback draws the tile's clipped parts, which overlap the whole pieces neighbouring mesh tiles hold across the edge, and a building centred in the failed tile loses the part of it that reaches into those neighbours. The tile counts in `meshFallbacks` and the rest of the map is unaffected. When a far tile (z12, z13) fails, its towers' lots are drawn from the buildings tile, in their old boxes. At an edge those overlap the neighbour's tower: the boxes of a lot that reach over the edge are drawn over it. A tower that crossed the edge from the failed tile would be cut there: three stand across an edge (the Westin St. Francis on 0307001, 0311005 and 3721089). Such a tile counts as loaded, not as a fallback or a failure, so Retry does not reload it: it stays until it is evicted or `reload()` runs. When the buildings tile fails instead, the far tile's fetch is stopped and the tile is a failed one, which Retry does ask for again.
- `MeshStats` (`stats()`): `tilesLoaded`, `tilesDrawn`, `pending` and `loads` (wanted tiles), `pendingAhead` and `tilesAhead` (tiles ahead on their way, and loaded but not yet wanted), `gpuBytes`, `triangles` (what the drawn tiles hold plus every model instance's: instances × the model's triangles), `frontTriangles` (of those, the drawn tiles' house fronts').
  `meshTiles` is the loaded tiles that came from the mesh archive (a tile the archive does not hold, an empty tile, is not counted, nor is it a decode); `meshFallbacks` the tiles at z14 and above that a dataset with `meshTiles` drew from the buildings archive after the mesh tile failed, since the layer started. Both are 0 when the dataset has no `meshTiles`.

## On the ground

`src/lib/map/ground/`. The files and the grid: [ground.md](ground.md). The mesh worker reads `ground.bin` once and sends the page the grid. Levels are worked out on the CPU, a tile's in the worker, a sim cell's and a model's on the page; no program reads the terrain.

- **The base.** A building stands level, at the median ground under it: the stored `groundM` of its tile feature, else read from the grid under its whole outline. In a sim cell a building is the parts that touch (within 0.3 m), and its base is the ground under the largest of them (`standsOf`, `stand.ts`).
- **The foot.** A wall's vertex at z 0 is drawn 10 m (`WALL_FOOT_M`) under the lowest ground under the building, or 5 m (`FAR_FOOT_M`) under the ground as drawn far off, at any terrain level down to 8, where that is lower (`far.ts`): on steep hills, tens of metres. So walls run into the slope, and the ground hides the rest. The gradient starts at the foot.
- **A roof's corner at z 0 is not a foot.** A vertex a sloping, upward face uses stands on the lower of the base and the ground at its own place, so the roof meets the ground, and the walls beside it still run down (`standVertices`). Two faults of this are accepted: 540 m² of roof in the whole city lies under the ground, by at most 0.96 m, at bumps between a roof's corners; and 89 bottom edges between two such corners stand open by more than 0.1 m, five by more than 0.5 m, 1.14 m at most (lot 0214022).
- **The lift.** Heights in a program (`a_z`, the clip, the floor cut) are above the building's base, and the level is added last, times `u_lift`: 1 with the ground in, 0 on a flat map. So when the ground fails, what was meshed on it draws flat with no re-mesh. A cleared lot takes the ground at each vertex, not the building's level, so its pad lies on the slope.
- **Drawn nearer.** MapLibre's terrain is a coarser mesh than the grid, off it by up to 2.2 m at zoom 15.5 and 9.7 m at 12.2 (`groundErrorM`, `depth.ts`). A sheet or a line on the ground is drawn nearer by the share of its eye distance that clears this (`nearerShare`, 0.2 at most; `depthNudge` turns it into clip z). What stands takes none: its sunk walls would show through the ground.
- **Culling.** While lifted, MapLibre's covering code and the layer's own tests (the fog, a mesh tile's neighbours) take every tile's box from `GROUND_MIN_M` (-21) to `TALLEST_M + GROUND_MAX_M` (290 m of ground), so a building on a hill is never culled by its height at sea level; it costs a tile or two a view. Up to pitch 60 the whole view keeps one tile zoom, as on a flat map (`tileZoomOnGround`), read from the steady zoom ([map-interfaces.md](map-interfaces.md), "The ground"), so a drag over a hill does not change the tiles.

## The lot registry

`registry.ts`. `LotRegistry` gives each lot key a session-scoped index from 1 (0 is "no lot"), the first time a tile or a write sees it. Indices are never reused and never saved. They address the state texture and the pick colour. A write to a lot no tile has carried yet still gets an index, so state set before the tile loads applies when it does.

## State

`lot-state.ts`. `LotStateStore` holds two sparse layers per lot, `city` and `sim`, and composes them into one RGBA8 texel per registry index. The texture is `STATE_W` (2048) texels wide; rows double as the registry grows. A write rewrites one texel and marks its row dirty; the layer uploads the dirty row range before the next draw. A texel write, and any change to a model's mesh or instances in `ModelRegistry`, calls that store's `onChange` (each has one), which the layer sets to `triggerRepaint` while it is added, so a change made while the map is idle is drawn without waiting for a pan.

| Texel | Holds                                                                                                          |
| ----- | -------------------------------------------------------------------------------------------------------------- |
| R     | view in the low 2 bits: 0 standing, 1 cleared, 2 hidden; bit 128 the sim layer set the view (`TEXEL_SIM_VIEW`) |
| G     | clip in 2 m steps (0 to 254); 255 is no clip                                                                   |
| B     | tint: palette entry (0 none, 1 `highlight`); the rest of the 8 are reserved                                    |
| A     | model hidden: 1 hides the lot's model                                                                          |

Cleared draws the lot's boxes flat on the ground in the `replaced` colour, and never picks; hidden draws nothing. Clip caps the lot's boxes at that height. A lot day ("Lot days") draws the lot cleared while the sim-view bit is clear.

**Composition** (`composeLot`): the sim layer's view wins over the city's, and any sim view hides the city's model. Tint and clip: the sim's if set, else the city's. A field a layer has not set is no say, not a value.

- Sim `resetAll` restores the city layer's state (the lots draw as the city layer says).
- `removeModel` restores the city view (the box stands again) and clears `modelHidden`.
- City `reset` and `resetAll` drop the lot from its model's instances.

## LotControl

`lot-control.ts`. `SimMap` owns one `LotControl` (`runtime.control`); the page reaches it through the handle.

- `city`: what stands today. `set`, `setMany`, `get`, `reset`, `resetAll(filter?)`, plus `assignModel(id, model, placement?)`, `removeModel`, `setModelHidden`, `modelOf`.
- `sim`: the simulation's say, the same without models.
- `composed(id)`: what the texel holds.
- `registerModel(mesh)` and `unregisterModel(model)`; unregistering also removes the model from every lot.
- A write touches only its own owner's layer. `patch` leaves a field alone when it is `undefined`; `null` clears it.
- The generated buildings' controller writes the sim layer: `set(id, { view: 'cleared' })` when a building replaces a lot, `reset` and `resetAll` to take it back, each riding with the swap of the mesh that draws the replacement ("SimBuildings"). The timeline's demolitions are not writes: they are lot days. No lot state is a feature-state any more.
- **The history page's hides** are lot days too (a `HideEntry` with `until` is a window that ends). SimMap's `historyLots` input, which under fill-extrusion moved those lots into their own filtered layer and a depth twin, adds nothing here: a hide is a window in the lot days and every lot draws in the one opaque pass, so no new owner, state bit or draw order is needed (map-interfaces.md "The history's hide lots").

## Models

`models.ts`, `glb.ts`.

- `readGlb(bytes)` reads a binary glTF 2.0 into a `ModelMesh` (positions, unit normals, indices; local metres, x east, y north, z up). It bakes node transforms and reads every mesh primitive. Errors start `readGlb:` and name the cause: not a glb, a version other than 2, no BIN chunk, a required `EXT_meshopt_compression` or `KHR_draco_mesh_compression`, sparse accessors, an accessor without a buffer view, a wrong component type, a primitive mode other than triangles, a primitive without `NORMAL`.
- `assignModel(id, model, { anchor?, bearingDeg?, scale?, whenSeen? })`. The anchor is `[lng, lat]`; by default the lot's first-seen tile centre (the mean of its features' bbox centres). With no anchor and no tile yet, the placement waits for the layer to report the lot's centre (`noteCentre`). Bearing is clockwise from north, default 0; scale defaults to 1. `whenSeen` waits for a tile to carry the lot even with an anchor, so a dataset without the lot shows no model.
- `ModelRegistry` keeps one packed instance list per model, `INSTANCE_BYTES` (36) each: six float32 (u, v, cos, sin, xy scale, z scale), a uint32 lot index and two float32 (base and foot, metres; 0 on a flat map). `put` and `drop` touch one slot (swap-remove), never a scan. `instances(id).data` is the live buffer, valid for `count × INSTANCE_BYTES` bytes, and is replaced when the list grows: read it at once, do not keep it.
- Instances draw in one reference tile's frame (`MODEL_REF_TILE`, z15), in one instanced call per model; the lot index in the instance reads the lot's texel, so a model takes the lot's tint, clip and `modelHidden`.
- **On the ground.** `place` stands an instance on the map's ground, read once, as it is placed:
  - **Level.** The mesh's z 0 stands at the median ground under its box, whatever the mesh's lowest point (the box is its x, y extent, scaled and turned; `standOfModel`, `ground/stand.ts`). That is the model's one level: a wide model on a slope can float or be buried away from its middle. The clip and a row's floor cut stay heights above it.
  - **Foot.** Every vertex within 0.05 m of the mesh's bottom is a foot, whatever face it is on: a wall, a strut, or a roof that comes down that far, which is then stretched into a spike (tiles spare such roofs, models do not). The shader lowers a foot straight down by the base less `footM`, so it ends at `footM` plus the mesh's own bottom, scaled. `footM` is 10 m under the lowest ground, as a wall's, or 5 m under the ground as drawn far off where that is lower (`footUnder`; `ground/far.ts`: over a cliff the coarse terrain tiles run well under the grid; the lowest of levels 11 and 10 on every mesh they are drawn with, made in the mesh worker and sent with the grid). A part that leans needs a vertex ring just over the 0.05 m, or it stands steeper all the way from the next ring up, and enters the ground out of place.
  - **Waiting.** An instance placed before the ground is in is held, not drawn, and `placeShare` (once a frame) places a share of `MODEL_GROUND_PER_FRAME`; the same bound holds with the ground in. When the ground fails they are placed at 0. A model that is not registered is refused at once.
- `put` takes an instance as it is: `placeInstance(anchor, placement, lot, stand)` keeps the stand its caller gives (`footM` equal to `baseM` for none under it), whatever the ground there.
- A model over `MODEL_TRIANGLE_WARN` (50,000 triangles) warns in dev.
- A mesh none of whose instances is a row is skipped in the ghost pass.
- `renderedBoxes()` lists the boxes of the drawn tiles (`parcelId`, `heightM`, `baseM`, `view`), each lot once.

## Bridge decks

`src/lib/map/decks/`; what they are, where they come from and what is known to be wrong: [decks.md](decks.md).

- **Load.** `init` carries `decksUrl`, null on a flat map. The worker asks for the ground and the decks together, and meshes the decks once it has both (`decks` or `decksFailed`). `DeckMesh` is one vertex buffer of 44 bytes a vertex for the whole map, kept on the page to be uploaded again after a context loss.
- **Draw.** `DeckBatch.draw`, only with the ground in: slabs, then casings, then fills, by paint in `DECK_PAINTS` order. The colour is the `deck` token, the light the buildings'. No lot state, no zoom fade, no fog.
- **Nearer.** Near the ground a deck is drawn nearer by `nearerShare` as a sheet is, and the share fades to none at `nudgeGoneM` over the ground (twice `groundErrorM`). The paint lies 0.6 m nearer than its slab, or 1/16 of `nudgeGoneM` where that is more.
- **Failure** is the decks' alone: `onDecksFailed` fires once, `SimMap` puts the basemap's bridges back (`returnBridges`), and the buildings go on.
- `stats().decks` counts the decks drawn last frame.

## Made bridge models

`src/lib/map/structures.ts`. `STRUCTURE_MODELS` is the table of bridges with a hand-made model: the Golden Gate (`golden-gate-bridge`) and the Bay Bridge's western span (`bay-bridge-west`). A row names a deck's `structure`, a `load` that gives its `ModelMesh`, where its origin stands (`at`, `baseM` in NAVD88 metres), its bearing and scale, and whether the bridge's generated decks are drawn with it (`keep`) or give way to it (`replace`). Each `load` imports its builder when asked (`bridges/golden-gate.ts`, `bridges/bay-bridge-west.ts`), which builds the mesh from its table of sizes (`golden-gate-sizes.ts`, 38,952 triangles; `bay-bridge-west-sizes.ts`, 39,852). How they are held to the laser scan: [decks.md](decks.md), "Made models".

- **Coming and going.** The mesh layer tells `SimMap` which structures its decks are of (`onDecks(structures)`), once they and the ground are in, and `SimMap` calls `placeStructures`. A model whose structure has no decks is not loaded, and a second call (a layer added again) does nothing. A flat map places none. The others are loaded and placed one at a time in the table's order, each but the first in a task of its own, so that the page runs between two builds; one that fails does not stop the next, but one whose load never settles holds back those after it. Each model is drawn once it is in, and with `replace`, `MeshLotsLayer.replaceDecks` takes its decks off in the same frame. If it fails to load or compile, one warning, and the decks stay as they are. The undo runs wherever the bridge roads go back on the ground (`returnBridges`) and when the map goes; a model still loading then never comes. With `replace` the bridge's roads stay off the ground: the model carries its own.
- **The instance.** One `ModelRegistry` instance under `s:<structure>`, its lot field `MODEL_STRUCTURE_BIT` (0x20000000): it reads no texel, no row and no ground. It is in the `existing` colour, lit as any model, with no zoom fade and no fog, and is drawn only on a map with ground, as the decks are. It picks as `PICK_DECK_ID`.
- **The frame.** x is east and y north of `at` (before the bearing and scale), in true metres on the WGS84 ellipsoid: PROJ's `+proj=aeqd +lat_0=<lat> +lon_0=<lng> +ellps=WGS84`. z is the height over `baseM` at each place, with no allowance for the Earth's curve. The Golden Gate's `at` is mid-span. Its x runs north along the bridge, to a bearing of 354.7053, and its y to the west, so `bearingDeg`, which turns the model's north, is 264.7053. The Bay Bridge's `at` is the middle of its central anchorage; x runs to Yerba Buena, to 40.3652, y to the north-west, and `bearingDeg` is 310.3652. A survey grid's north is not true north (UTM zone 10's is off by about 0.3° here): turn the model by the difference.
- **Laid out.** As it loads, `laidOut` moves each vertex level to where it belongs, and each thin part's axis with it. Unmoved, a model of 2 km would end up to 6.1 m from its place (9.3 m at 3 km), as other models' metres are a sphere's, all at the anchor's scale; over a building that is centimetres.
- **Making one.** `bridges/parts.ts` (`BridgeBuilder`) makes the closed shapes, `truss.ts` a truss. Every vertex keeps its height: none is a foot. Near the ground a model is not drawn nearer as a deck is, so far out the drawn ground can cover what stands under about 10 m over it; leave a landing to the generated decks.
- **Bench.** `__sfhMap.setBridgeModels(false)` draws no bridge model. Dev and e2e builds time `sfh-bridge-build:<structure>`, `sfh-bridge-programs:<structure>` and `sfh-bridge-place:<structure>` as performance measures; the second model's `programs` takes about no time, as the first has compiled them.

### Thin parts

Cables and ropes are under a pixel wide from far off, and would break up and crawl. A mesh may carry `thin` (`ThinParts`):

| Field       | Attribute | Holds, per vertex                                                                      |
| ----------- | --------- | -------------------------------------------------------------------------------------- |
| `axis`      | 4         | the offset it is widened by (x, y, z) and the thin side's half width, metres; 0: solid |
| `leastPx`   | 8         | the least width on the screen, device pixels                                           |
| `faintFrom` | none      | the index from which the triangles are of faint parts                                  |
| `ropesFrom` | none      | the index from which, of those, they are of ropes; the end when there are none         |

The two attributes use the places of the tiles' `gradient` and `ground`.

- **Least widths** (`LEAST_PX`, `parts.ts`): cable 1.5, brace 1, rope 1, truss 1. Only bars and tubes are widened.
- **The width rule.** Where a part's thin side would be narrower on the screen than its least width, the vertex shader moves each vertex out by its offset until it is that wide. A tube's offset is from the part's axis. A bar's is that of a square bar of its thin side, so a flat bar grows as much one way as the other: grown by its own section, it would hide what is beside it from afar. The pixel's size is taken at the depth of the axis.
- **Faint parts** (`FAINT`: ropes and trusses) also grow fainter as they are widened: their alpha is the thin side's real width over its drawn width. A flat bar's wide side grows by less than that, so seen on its wide side it is drawn too faint: at zoom 14, along the road, a Bay Bridge post (0.4 by 0.93 m) shows about 49% of its true strength, a Golden Gate post (0.5 by 0.9) about 62%. The builder puts their triangles last, the ropes' after the rest.
- **Programs.** A model with thin parts is drawn by the model program compiled with `THIN`: solid, faint and pick. `prepareThin()` compiles them, before the model is registered, so a model whose programs fail is never placed. After a context loss the layer makes them again; if that fails it warns once (`map structures: …; bridges are not drawn`).
- **The faint pass** (`#drawFaint`) comes after every solid thing (tiles, models, decks, sim solids), so that it blends over what lies behind, and before the sim and model ghosts, which it may hide. It goes twice: the trusses, then the ropes over them. Each time the depth goes first, with no colour, then the triangles are blended. So of two trusses or two ropes one behind the other only the nearer shows, whatever their order, and a truss shows through the ropes before it. Drawn all at once, a faint rope hid the stronger truss behind it, and the gaps between the ropes moved with the map. A pick draws the whole mesh, faint parts too.

### Steadiness

`bridges/test/steady.ts` holds the test; `bridges/golden-gate.gpu.svelte.spec.ts` and `bridges/bay-bridge-west.gpu.svelte.spec.ts` call it, with the measures in `map/test/steadiness.ts`. A bridge is drawn over water (#C7D3D6) at 1280 by 800, pixel ratio 1, 4 samples, pitch 60, at a slanted bearing and square on (Golden Gate 300 and 265, Bay Bridge 345 and 310), zooms 11, 13 and 16. The map is moved by thirds of a pixel. A cable has no break, is at most 3 px wide and at least 1.3 px wide on average. **Shimmer** is how much of what a kind of part adds to the picture changes between the moves, summed over 8 by 8 pixel blocks. From zoom 11 (cables), 12 (trusses) and 13 (ropes) a kind must change at least 20 pixels, so that none vanishes unseen. From zoom 14 every kind is judged; further out one that changes under 40 pixels is not.

Limits: cables 18%, ropes 20%, trusses 20%. Square on they are wider at the far zooms, because so little of these parts shows there: trusses 45% at zooms 11 and 12 and 25% at zoom 13, cables 30% and ropes 35% at zooms 11 and 12.

Shimmer in per cent, with the pixels changed in brackets; `-` is not judged. One run on an Apple graphics card; another card may sample differently.

**Golden Gate**

| Bearing | Zoom | Cables      | Ropes       | Trusses     | Limits, cable / rope / truss |
| ------- | ---- | ----------- | ----------- | ----------- | ---------------------------- |
| 300     | 11   | 10.0 (166)  | -           | -           | 18 / 20 / 20                 |
| 300     | 12   | 11.5 (391)  | -           | 12.7 (163)  | 18 / 20 / 20                 |
| 300     | 13   | 11.6 (958)  | 7.3 (604)   | 9.6 (948)   | 18 / 20 / 20                 |
| 300     | 14   | 9.2 (1988)  | 5.8 (3074)  | 7.3 (3479)  | 18 / 20 / 20                 |
| 300     | 15   | 11.1 (3985) | 4.8 (10374) | 6.8 (11773) | 18 / 20 / 20                 |
| 300     | 16   | 10.6 (6183) | 8.8 (20956) | 6.3 (21723) | 18 / 20 / 20                 |
| 265     | 11   | 18.1 (196)  | -           | -           | 30 / 35 / 45                 |
| 265     | 12   | 15.8 (445)  | -           | 28.0 (126)  | 30 / 35 / 45                 |
| 265     | 13   | 9.6 (1131)  | 11.6 (71)   | 16.3 (1017) | 18 / 20 / 25                 |
| 265     | 14   | 13.1 (2574) | 5.4 (3497)  | 6.9 (4372)  | 18 / 20 / 20                 |
| 265     | 15   | 14.9 (4593) | 6.2 (8737)  | 6.3 (12579) | 18 / 20 / 20                 |
| 265     | 16   | 15.5 (5899) | 9.3 (15043) | 6.0 (20273) | 18 / 20 / 20                 |

**Bay Bridge, western span**

| Bearing | Zoom | Cables      | Ropes       | Trusses     | Limits, cable / rope / truss |
| ------- | ---- | ----------- | ----------- | ----------- | ---------------------------- |
| 345     | 11   | 13.6 (236)  | -           | -           | 18 / 20 / 20                 |
| 345     | 12   | 12.2 (533)  | -           | 15.0 (172)  | 18 / 20 / 20                 |
| 345     | 13   | 11.4 (1347) | 11.8 (331)  | 10.6 (1016) | 18 / 20 / 20                 |
| 345     | 14   | 10.1 (3093) | 7.1 (2420)  | 8.1 (4616)  | 18 / 20 / 20                 |
| 345     | 15   | 10.7 (5584) | 6.6 (10336) | 6.1 (14421) | 18 / 20 / 20                 |
| 345     | 16   | 12.5 (5632) | 7.4 (13164) | 6.5 (21463) | 18 / 20 / 20                 |
| 310     | 11   | 20.9 (273)  | -           | -           | 30 / 35 / 45                 |
| 310     | 12   | 15.5 (617)  | -           | 18.4 (100)  | 30 / 35 / 45                 |
| 310     | 13   | 11.9 (1528) | 13.0 (69)   | 11.9 (1077) | 18 / 20 / 25                 |
| 310     | 14   | 10.6 (3860) | 8.7 (2364)  | 7.8 (5104)  | 18 / 20 / 20                 |
| 310     | 15   | 11.8 (5710) | 9.5 (6673)  | 7.0 (13724) | 18 / 20 / 20                 |
| 310     | 16   | 15.5 (5503) | 10.5 (7698) | 6.7 (19108) | 18 / 20 / 20                 |

The app's map has bounds, which stop zooming out at about 11.93 over the Golden Gate (at 1280 by 800). Its square-on view at zoom 11 is seen only with the bounds lifted, as in the test.

### Known limits

- Far out, a deck is drawn wider than it is. A bridge far out under a wide road can be hidden by it: the Golden Gate's truss cannot be made out under the road at zooms 11 and 12, square on.
- A faint part writes depth, so it hides a ghost behind it, however faint it is.

## Landmarks

Sutro Tower (lot 2724003), Salesforce Tower (3720009) and the Transamerica Pyramid (0207032) are not models: like the other hand-made towers they are shape files in `pipeline/towers/`, and the mesh tiles hold them ([lot-solids.md](lot-solids.md), "Hand-made towers"). Each takes its lot's state, light and ground as any building does. They have one shape for every zoom, with its normals, so Salesforce's curved walls are smooth at each. `pipeline/test/towers-landmarks.test.ts` holds Sutro Tower to the shape and place it was accepted at, and the other two, which are open to better models, to their place and height within 0.5 m; `scripts/tower-views.ts` takes pictures of them on the map. How the accepted shapes were measured: `docs/superpowers/design/2026-12-22-landmark-models/README.md`.

## The dev model hook

`window.__sfhMap.models`, in `npm run dev` and e2e (`VITE_E2E=1`) builds only; stripped from production. Same-origin URLs only (the CSP's `connect-src` is `'self'`); a model is kept per lot state and a failed load is tried again on the next call.

```js
const id = await __sfhMap.models.assign('0123001', '/models/tower.glb', {
  bearingDeg: 30,
  scale: 1.5
});
__sfhMap.models.remove('0123001'); // the box stands again
```

`load(url)` registers a glb without assigning it. `assign` loads the URL once, then calls the city layer's `assignModel`. Errors name the URL.

## Sim cells

`sim-build.ts`, `sim-frame.ts`, `types.ts`. A sim cell is the mesh of a packed cell's parts (a timeline cell, a `/p` cell or the paint preview), made in the same worker as the tiles (`worker-core.ts`: a `simCell` message in, a `simCell` mesh back, a `simCellError` with the key and `seq` when meshing throws).

- **Input.** `SimCellInput`: copies of the pack's rings (lng/lat), tops, slots, appearance, typology and each part's revision index. Nothing of the pack is transferred.
- **Vertex** (`SIM_STRIDE` 20 bytes): int16 x, y at 0 (frame steps, y south); uint16 z in decimetres at 4; uint16 slot at 6; int8×3 normal at 8; uint8 gradient at 11; uint16 revision index at 12; uint8 at 14 (typology × 8 + appearance code; a look's kind); uint8 tall ground at 15; int16 base in decimetres at 16 (the level the part stands at, which z counts from); uint16 sink in decimetres at 18 (how far under its base a foot is drawn). Base and sink are zero on a flat map, and in sand and slab, whose z is the ground's own. Walls and roofs come from the same `extrudePolygon` as the tiles. A part with no height extrudes 1 m.
- **The cell frame** (`CellFrame`, `frameOf`): the z15 tile holding the cell's box centre, the centre in that tile's units (`ox`, `oy`), the tile units per int16 step (`scale`) and the tallest top (`topM`). The int16 range covers the cell's box, so a 3 km cell keeps steps of about 5 cm. The vertex shader adds `u_cellOrigin` and scales by `u_cellScale` before the tile matrix of the frame's tile.
- **The slot** is the cell-local project index. A lookup texture (`u_slotRows`, R32UI, `STATE_W` wide) maps it to the project's row; a cell's `slotRows` is set when its op is queued.
- **Culling and the draw distance.** `cellInView(tileMatrix, frame, fogEndW)` tests the frame's box (`lowM`, its lowest foot, to `topM`) per cell: false when it is wholly behind the camera, wholly outside one clip plane, or wholly past the fog's end (`fogEndW` 0 with fog off: no distance limit). A box that straddles the view with no corner inside still counts. The fog band is the tiles' (the same `ign` thinning over the last `FOG_BAND`); there is no per-cell layer filter any more.
- **No zoom fade.** A sim part draws at every zoom, with no dither: the tiles' z12 to z13 screen-door fade does not apply, and below z12 the sim cells draw where the tiles do not.

## SimBuildings

`sim-buildings.ts`. `runtime.simBuildings` is the one writer of sim meshes and project rows; `TimelineController` and `GeneratedController` give it packed cells, `SimMap` gives it the preview, the lot looks and the slot map. The layer reads it each frame (`takeSwaps`, `cells`, `looks`).

- **Entries.** One per cell key: `t:<cellId>` (timeline), `g:<cellId>` (`/p`), `preview`. An entry has the mesh on the GPU (`live`), at most one queued op (a later request supersedes it), the newest pack, and the projects it holds a row reference for.
- **The diff** (`setTimelineCell`). Each project (slot) gets a shape key: two 32-bit FNV-1a-style hashes over its parts in order (vertex count, ring coordinates, top, appearance, typology, tall ground, revision index; `shapeKeys`). A cell whose projects all have the shapes the entry holds (the live mesh, or the queued op's target) is a **row write**: dates, flags and revisions go to the project rows and nothing is meshed (`rowOnly`). Any changed, new or dropped project re-meshes the whole cell in the worker (`remeshes`). A project whose shape differs from the live mesh keeps its old row until the swap (rows, revisions and lookups wait for the mesh that draws them).
- **`/p` and the preview** (`setGeneratedCell`, `setPreview`) are always meshed with no diff; their rows are complete from the start of time (`gen:<parcelId>` rows, one open revision). Slots at or after `rising.fromSlot` rise from the swap (see "The passes"). An opacity change on the preview posts nothing; a new pack goes through the queue.
- **The op queue.** Ops swap in request order, `takeSwaps(maxBytes)` at a time. An op swaps when its reply is in (or it is a removal); each swap carries what was deferred to it: its rows, row releases, lot-day commits and `onSwap` hooks. So a cell's dates, shape and demolitions change in one frame, and a lot is **never hidden before its replacement is drawn**: a lot's days (or a generated lot's sim-layer clear) ride with the last queued mesh that holds the lot, or with the row write when the shapes are unchanged, and a removed cell's lots ride with its removal. A `/p` slice queues its installs before its removals (a removal is always ready), so a cell it removes goes in the takeSwaps of the slice's last mesh, never before it. A superseded op's hooks run first at the swap that replaces it.
- **The upload budget.** `SIM_UPLOAD_BYTES_PER_FRAME` (`layer.ts`) is 16 MB of vertices and indices a frame; the first swap always goes, later ones wait for the next frame, and the layer repaints while `swapReady` or a `/p` rise is running. A cell's old buffers go in the frame its new ones arrive. Measured at 4, 8 and 16 MB: no frame that uploaded cells reached 50 ms at any, so the largest ([map-perf.md](map-perf.md), "Sim mesh cases").
- **The stepped hand-over.** `TimelineController` hands an update's cells over in steps, one a frame, each closing at `HANDOVER_BYTES_PER_STEP` (8 MB of packed cells) or at `STAND_PARTS_PER_STEP` (5,000 parts whose ground is still to be read; a shape measured before counts none), a cell over either alone, so a run swap is never one long task. The update's lot days go in with the first step, after its removals and before its cells, with `setHides(…, hold)`: a changed lot no queued op holds waits in SimBuildings until a step hands over a cell that holds it (`releaseHeld` on the last step takes what is left, after the leftovers' removals). The first step runs in the `applyTimeline` call; a later revision queues behind the steps, and a new revision 0 drops the steps not yet run.
- **Cells given before the ground is in** wait in the queue. Once it is, `takeSwaps` sends them to the worker in queue order, `STAND_PARTS_PER_STEP` parts a frame, and asks for a frame while any are left. A cell given meanwhile waits behind them; one replaced or removed never goes out as it was. When the ground fails they all go in the next frame, flat. A cell whose stands cannot be worked out is dropped as one the worker fails on.
- **The re-mesh share.** On a finished game in round 4, 92% of the cells a policy edit touches re-mesh (`share=0.918`, a second run 0.926; timer edits the same): an edit changes which projects start and when, so most cells change shape, and the row-only path covers about one in twelve. The two are counted in `simStats()` (`remeshes`, `rowOnly`).
- **A worker restart.** `attach(port)` posts again every op with no reply and the looks op in flight.

**Known limit.** Hides follow the pick parcels the wire names. A project that spans several lots has the others' lots cleared by their own entries, which can hide before its mesh swaps in.

## Project rows

`project-rows.ts`. `runtime.rows` (`ProjectRowStore`) holds one row per simulated project in a float texture: four RGBA32F texels a row (`ROW_TEXELS`), `ROWS_PER_LINE` (512) rows a line, lines doubling as rows are added. A row is acquired by key (a project id, `gen:<parcelId>`, or the preview's) and counted by the cells that hold it; the last release zeroes it. The CPU copy is the same `Float32Array` that is uploaded, so `read(row)` returns what the shader sees.

| Texel | R               | G              | B               | A                         |
| ----- | --------------- | -------------- | --------------- | ------------------------- |
| 0     | ghost from      | permit day     | ready day       | construction day          |
| 1     | complete day    | end day        | end kind        | typical construction days |
| 2     | stories         | flags          | rise start (ms) | stage model (reserved, 0) |
| 3     | revision offset | revision count | 0               | 0                         |

- **Revisions.** A project's parts have windows `[from, to)` (a part exists only between them). Each distinct window of a slot is a revision (`revisionsOf`: first-seen order); a part's vertex carries its revision index. The windows are RG32F texels (`STATE_W` a line) in one pool with a first-fit free list; a rewrite frees the old range first.
- **Flags** (`ROW_FLAG`): `zoning` 1 and `money` 2 are `SLOT_FLAG`'s; `model` 4 means a project model stands in and the massing draws nothing.
- Days are float32; an open end is `OPEN_DAY`, never NaN. `rise start` is `NO_RISE` (-1) for every row but a `/p` rise.
- `rowPartAttrs(row, revision, tallGround)` builds what the shader builds for a part, for the CPU reference and the tests.

## Lot days

`lot-days.ts`. Where the timeline hid a lot's surveyed building by a pump writing lot state as the day passed, a lot now carries its hidden windows and the shader tests them against the clock.

- **Windows.** A lot's entries (`HideEntry { parcelId, day, until? }`) merge into sorted `[from, until)` spans (`mergeWindows`; an entry that ends on or before its start hides nothing; `OPEN_DAY` for no end). Two texels: per registry index an offset and count (RG32F), and the windows (RG32F `[from, until)`, a pool with a free list).
- **The cap.** `MAX_LOT_WINDOWS` is 4, the loop bound in the shader (`lotDayCleared`, `LOT_DAYS_GLSL`). Measured on the committed history (key `da65ab52f01c794d`): the largest merged count on any lot is 2 and the 99th percentile 1. Over the cap the shortest gaps merge (the lot hides through them) and dev builds warn once.
- **Targets and commits.** `replace(list)` (revision 0) and `amend(add, restore)` (later revisions) set the targets and return the lots that changed; nothing is drawn until `commit(ids)` writes them, which SimBuildings does in the swap that draws the lots' replacements. `windows(id)`, `clearedAt(id, day)` and `counts(day)` read the committed side.
- **In the shader.** The tile and model programs read `u_lotDays`, `u_lotWindows` and `u_day` (the clock's day). A lot whose day is in a window draws as view `cleared`, and its city model is hidden, unless the sim layer set the view (texel R's sim-view bit, 128): the sim layer's view wins, so a `/p` clear and a lot day never fight. A cleared lot never picks.
- **`lotState(id)`** (the debug hook) composes the lot's day at the playhead the same way, so tests see what is drawn.

## The passes

`layer.ts` (`render`), `sim-shaders.ts`, `timeline-glsl.ts`. Six sim programs (solid, ghost, looks, and a pick twin of each) share one vertex shader. `tl_evalPart` (`timeline-glsl.ts`, shared with the tile programs) is a rule-for-rule port of `evalPart` in `timelapse/state.ts`: keep the rule order and names identical so the two diff.

1. **Solid.** Opaque state after the tiles and models, depth writes on, cull off (a constructing part's inner walls show above its floors). It draws complete parts and a constructing part below its floor cut (`tl_cutAt`). A hidden part (rule 1) and any part the fragment table would discard whole are dropped in the vertex stage.
2. **Looks** (the moved lot looks, below), after the solids.
3. **Ghost.** After every opaque draw of the frame: depth test on, no depth writes, unsorted, `SRC_ALPHA, ONE_MINUS_SRC_ALPHA`. It draws the parts that are not solid (planning, permit, ready ghosts, a constructing part above its floors, the dying fading) and the preview. A project model's row instances draw their ghost fragments in the model program's blended pass after it, so the nearest ghost wins in the pick.
4. **Preview.** `kind: 'preview'` cells draw only in the ghost pass, at `u_preview` (the opacity), the lit appearance colour whatever their rows say. It never picks.
5. **Pulse.** The win's sweep (`pulseBuilt`, `SimMap`'s clock): complete and constructing parts rise by `PULSE_RISE` (a third) and settle, by their ground point's distance on screen from the centre (`PULSE_FRONT_MS` 350). Ghosts and the dying do not rise, and neither do the tiles' buildings. The floor cut's measure stays in unraised metres.
6. **Rise.** A `/p` row with a rise start grows from flat over `RISE_MS` (400) with `easeOutCubic`, from the swap that first draws it; the layer repaints until it ends.

The uniforms for the clock (`u_clockMs`, `timelapse.*`), the light (`fillExtrusionLit`) and the fog band are the tile programs'.

## The moved lot looks

`setLotLooks` (the history page's `LotLooks`) splits by kind. `cleared` (sand), `slab` and `stalledFloors` go to the worker as one `looks` op; the mesh layer draws them. The rest (before outlines, tape, slab edges, floor lines, the unbuilt outline, marks and tags) stay on deck ([map-interfaces.md](map-interfaces.md), "Lot looks").

- **Parts.** `meshLooks` groups the moved records by the 3 km square (`SIM_CELL_M`, the history feed's `CELL_M`, kept equal by a test) of their first vertex, in parts of at most 65,535 records, each in its own frame. Sand and slab are polygons at `LOOK_FLAT_Z`, laid over the ground by `drapeSheet` in the worker; stalled floors are extruded from `baseM` to `topM` and stand level, base and foot as a building's (`LooksInput.stand`, from `lookStands`). A part's sheets come first in its index buffer (`sheetIndices`), so the sheets' pass and the floors' each draw a range. A part-local record index sits in the vertex's slot field; a lookup texture maps it to the global record.
- **Records.** `SimBuildings.looks()` is the live set plus a records texture, RGBA32F, 2 texels a record: [from, to, gate min zoom, gate max zoom] and [gate x, gate y (z15 tile units of the part's tile), lot registry index, the ground at the gate in metres (0 on a flat map)]. The kind is the vertex's. A new object whenever they change; the live looks stay until the new ones arrive, and `null` clears at once. The op waits for the ground as the cells do and goes out in a frame after their last share, so its stands never lengthen one.
- **In the shader.** `lookShown` ports `from <= day < to`; the gate zoom is the map's zoom less how much deeper (clip w) the record's gate point sits than the view's centre, as the far bars read theirs (`lw_zoomAt`), with the gate point at the ground's height. A hidden look's vertices go off screen, so it is neither drawn nor picked. Sand's dots are laid in the fragment shader from the gate point in metres (`SAND_DOT_M`, `SAND_DOT_STEP_M`, `SAND_DOT_MIN_PX`, `SAND_FADE_PX`).
- **Depth.** Sand and slab draw flat with the depth test and no depth write, so standing buildings hide them. Stalled floors write depth and are pushed back by `FLOOR_DEPTH_BIAS` (polygon offset) so deck's floor lines and slab edge, drawn after at the same height, win.
- **Picking.** A look picks as its global record with `PICK_LOOK_BIT`; `lookHit(record)` returns `{ projectId, parcelId }`.

## What stays on deck

deck.gl draws what is not a building: the stage bars (`timeline-bars`), the policy halos (`timeline-halos`), the lot looks' before outlines, tape, slab edges, floor lines, unbuilt outline, marks and tags (`timeline-lots`, the sublayers that remain), the height limits, the painted outlines and the brush ring (the overlay mux's slots). The mesh layer draws before them, so they sit over it. The stage bars' rebuild over a new run (about 50 ms, in the task of the last hand-over step) is a known long frame on a run swap; it predates stage 2 ([map-perf.md](map-perf.md)).

## Stage models

A project's model and the construction model are `ModelRegistry` instances keyed by project row, so they draw, tint and pick with the rest. Both are `SimBuildings`', not lot layers'.

- `assignProjectModel(projectId, model, placement?)` puts one instance on every row of the project (on the history page `setSlotProjects(slotOf)` maps a slot's row key to its project id, so a model stands in for every slot of the project). The row's `ROW_FLAG.model` is set and its massing draws nothing. The anchor is `placement.anchor`, else the pick parcel's first-seen tile centre, else the slot's footprint centroid until a tile reports the centre (`noteCentre` then moves it once). `removeProjectModel(projectId)` takes it back.
- `setConstructionModel(model | null)` puts one instance of `model` on every timeline row with a finite construction day, drawn only while the row constructs (`MODEL_BUILD_BIT`); `null` drops them. On a row with a project model it stands at that model's base, its foot under both.
- An instance's lot field carries the row with `MODEL_ROW_BIT` (0x80000000); compare with `>>> 0`, the bit is the sign bit. The model program reads the row for its dates, so an instance rises, ghosts and ends with its project. It picks as its row.
- The dev model hook adds `assignProject(projectId, url, placement?)` and `setConstruction(url | null)` to `__sfhMap.models` ("The debug hook").
- `forgetModel(model)` (after `unregisterModel`) drops every project and construction use of a model.

## Picking

`MeshLotsLayer.pick(x, y, ground)` is one colour-ID pass for everything the layer draws. The scene is drawn into an offscreen RGBA8 and depth target, scissored to one pixel, and read back; nothing is copied to the CPU. The order is the frame's: tiles, the sim solids and the moved looks, the models (city and row), the bridge decks' slabs (on the ground once before, too: Bridge decks, below), then the sim ghosts and the row models' ghosts with depth writes on and no blend, so the nearest fragment wins and a ghost behind a solid does not pick. The preview is not drawn. The fade and the fog discard apply, and a cell past the draw distance, a hidden part, a cleared or hidden lot (including a lot day) and a faded or fogged-out fragment never pick.

**The ground.** `ground` is the drawn ground at the pixel (`groundAtPixel`, `ground/pixel.ts`): MapLibre's `unproject`, a ray cast on the CPU, kept only when it projects back within 3 px and lies inside the last drawn frame's far plane (`clipOf`). Null in the sky and before the first frame; with no terrain, `unproject` at height 0. The ground is opaque to a pick: the pass clears its depth to that point, so nothing behind it picks, a wall's own foot included. The sheets (sand, slab, flat footprints) come first, un-nudged, against the ground pushed back by `ground.view.nearerShare`: they lie on it, and the picture draws them nearer by that share. Then the depth is cleared to the point itself, for the bridge decks as the picture draws them, and once more for what stands over both, so a press low on a wall finds the wall. The pick reads one sample a pixel where the picture blends four, so a pixel on a building's very edge can go either way. Deck's pick of the lot looks has the same ground in front ([map-interfaces.md](map-interfaces.md), Picking). On a flat map, or with `ground` null, the pass is the plain one above.

**Bridge decks.** A deck hides what is under it and is nothing to press itself. `DeckBatch.pick` draws each slab as wide as the picture does, twice on a map with ground. First after the sheets and as much nearer as the picture has it (`frame.nudge`, gone at `nudgeGoneM` over the ground), leaving no depth: a deck on the ground or a little under it is found where it shows, and hides the sand under it. Then with what stands, at its own depth (nudge 0), so a wall before a low deck is found. Just behind a thin crest a press finds a deck at most 2 px past where it shows, as the drawn ground is not quite the ground found. Every deck has the one id. A deck with no slab is only paint, and what is under it is found. A made bridge model has the same id, and is found where it stands; a deck it replaces is not drawn into the pick.

The id is 24 bits (RGB, alpha 255): a lot picks as its registry index; with `PICK_LOOK_BIT` (1 << 22) set as a moved look's global record; with `PICK_PROJECT_BIT` (1 << 23) as a project row (a sim part, or a project or construction model); a bridge deck or a made bridge model is both bits and nothing else (`PICK_DECK_ID`). `LotRegistry` refuses indices at or above `PICK_LOOK_BIT`, so the bits are free. The result is a `MeshHit`:

- `{ kind: 'lot', key, parcelId, heightM, hs }`: a surveyed lot.
- `{ kind: 'sim', row }`: `SimBuildings.rowHit(row)` gives `{ kind, projectId, meta }` (a generated row has no project).
- `{ kind: 'look', record }`: `SimBuildings.lookHit(record)` gives `{ projectId, parcelId }`.
- `{ kind: 'deck' }`: a bridge deck or a made bridge model. `SimMap.pickAt` gives null for it.
- `null`.

Every GL binding the pass touches is put back as MapLibre left it. `SimMap` calls it, at most once a press, for a lot, a timeline part, a `/p` building, a lot look and a bridge deck. Where a stop is found it asks first of all, as a bridge deck hides the stop; else deck's overlay pick runs first, for the pieces still on deck ([map-interfaces.md](map-interfaces.md), "Lot looks").

## Lighting and parity

`look.ts`. The shader reproduces fill-extrusion's lighting: `map.getLight()` (anchor, position, intensity; `lightUniform`), the vertical gradient, and the `existing` and `replaced` token colours (`meshLook`). A theme switch updates the colour and palette uniforms.

**Normals.** An ordinary tile vertex carries no normal (a tower's does: Stored normals, below). The tile fragment shader derives each face's normal from where the fragment is: the vertex shader passes `v_tilePos` (the position in tile-local metres: the vertex's x and y times the `u_unitMetres` uniform, which `#drawTiles` sets per tile from `tileUnitMetres`, with its z in metres), and `derivedNormal(p)` is `FACE_SIGN * normalize(cross(dFdx(p), dFdy(p)))`. It is the first statement of `main`, before any `discard`, so the derivatives are taken on every invocation. `FACE_SIGN` is −1: the tile frame (east, south, up) is a mirror of the window frame, and tests pin the sign. Back faces are culled, so every drawn face has one sign. A wall is a face with |n.z| below `WALL_NORMAL_Z` (0.1, `src/lib/data/mesh-tile.ts`; it was 0.01 when the normal came from the vertex, and the sim and model shaders share the block). The vertex shader clamps the wall gradient at each corner (`wallGradient`, as the per-vertex lighting did) and passes it as `v_gradient`; the colour comes from the lot's base colour (`flat v_base`). The model and sim programs keep their own exact normals.

Why this is safe, in short: a derivative is a difference across the 2×2 quad, and a helper pixel outside the triangle lies on the same plane, so the cross product is the face's normal however small the face is on screen. Positions in tile-local metres reach about 2.4 km (a z14 tile and its overhang) and a float32 there is good to about 0.12 mm; the camera stops at zoom 18, where a device pixel is about 0.12 m, so a normal is good to about 0.1%. That is why the wall threshold is 0.1: float noise on a face near edge-on cannot flip it, and the packer's weld keeps a wall's gradients within 0.01 of that line ([lot-solids.md](lot-solids.md) "Mesh tiles"). Design: [the spec addendum](../superpowers/specs/2026-12-19-realistic-lot-meshes-design.html#sec-compact-encoding). The GPU specs in `layer.gpu.svelte.spec.ts` ("MeshLotsLayer face lighting") hold a roof and two walls, a wall's two triangles, a nearly edge-on wall at zoom 18, a sloped face (the `u_unitMetres` scale) and a clipped and a cleared lot each within 2 of 255 of a CPU copy of the lighting; `shaders.spec.ts` pins that the ordinary tile program links no `a_normal`, that `derivedNormal` comes before the first `discard`, and that a face's gradient is read only on a wall.

**Stored normals.** A tile part with `MeshPart.normals` (a tower's, at every zoom) is drawn by a second tile program, the same shaders with the define `SMOOTH`. It reads the normal at location 3 (`ATTR.normal`, free in the ordinary tile program) and the fragment shader renormalises it in place of `derivedNormal`. A curved wall's normals are blended in the pipeline, so its colour runs on from facet to facet; a flat face has one normal, the unrounded face's, so a recess narrower than the grid can hold shows no lines. The whole part is lit so, roofs too.

- The normal is a direction in the tile frame (x east, y south, z up), as the derived one is, so nothing turns it. A clip, the lift and a sunk foot move z only and leave it alone. A cleared lot takes straight up.
- The stored normal also says whether a fragment is a wall (`WALL_NORMAL_Z`), and so whether it takes the gradient. The packer's weld finds a tower's walls by the same normals ([lot-solids.md](lot-solids.md) "Mesh tiles"), so no wall loses its gradient. Where a curved wall's blended normals cross the line inside a face, the pipeline has the wall reach full light at the lowest such face, so the crossing shows no step ([lot-solids.md](lot-solids.md) "A tower's gradient"). A flat facet that leans past the line takes no gradient, and is lighter than an upright wall it meets by what that wall has left to gain. This shows on the shapes' own slopes, the same at every zoom: 7.1% on 181 Fremont between 138 and 147 m, 4.3% on Sutro Tower at 169 m, and up to 16% at small slopes near the ground (140 New Montgomery at 9 m, the foot of 181 Fremont).
- The varying is `centroid`: with multisampling, a pixel's middle may lie well outside a thin facet, where the normal would be run on past its corners.
- `#drawTiles` draws all the ordinary parts, then the towers', then the house fronts (`TILE_PROGRAMS`); the last two are not set when the drawn tiles have no part for them. The order does not matter: all are opaque and depth-tested. Picking uses the one pick program, and the pads' pass each part's own; a front has no program there, since a cleared lot's sand is drawn from the feet of its ordinary parts alone.
- The buffer counts in the tile's `gpuBytes`, goes with the part, and comes back with the tile after a context loss.

**House fronts.** The live dataset has had none since 30 December 2026 ([house-fronts.md](house-fronts.md)); the code that draws them stays. A zoom 15 tile can hold a third kind of part, with `MeshPart.walls` beside its normals: carved house fronts. The program `tileFront` (the define `FRONT`, which implies `SMOOTH`) draws them, and `front-shader.ts` draws what is on their faces: windows, doors, rails, cornice lines, treads. There is no texture and no geometry for these; each vertex carries 16 bytes about its face (`FrontFace` and `writeWall`, `src/lib/data/front-faces.ts`), read at locations 10 to 13.

- **Standing.** Every vertex stands with its building, a foot too, unlike an ordinary part's: the shader reads a wall by its height above the base. z is signed. The worker turns the foot mark (`FRONT_FOOT_DM`) into a depth, the foot of an ordinary wall there ("On the ground"); with no grid it is 0. When the ground is off (`u_lift` 0) every tile program holds z at 0 or above, so nothing hangs below the map.
- **Place on the wall.** `along` runs from the wall's left end, seen from the street. It must be linear over a face, so a stair's is measured across it, not down its slope. A door or a recess's back must stand clear of the body's own wall: in one plane the two flicker. `height` is the drawn height, after a clip and before the lift, less the face's zero: a clip takes detail off the top and does not squeeze it. Kind, columns and the other numbers are flat, the same at every corner of a face.
- **Colour.** Detail is a share of the lot's own colour (`FRONT_COLORS`, one table a theme), laid on after the tint and before the lighting, so it takes the lot's tint, light and fog. Window frames and cornices (`trim`) stand out more from the wall in the dark theme (1.5 times it) than in the light one, where a small step already reads. Nothing is discarded. `tone` is per cent of the wall's lightness; glass, awnings and roofs take none.
- **Edges and distance.** Every band and rectangle is averaged over the pixel (`fwidth`), so a thin line grows faint and does not flicker. All of it, tone included, fades out between 0.34 and 0.56 m of wall to a page pixel (`u_pixelRatio` turns device pixels into those): full detail at about zoom 17.5, none at 16.5 and farther. At a shallow angle a wall fades sooner.
- **Windows.** `columns` across, one row a floor. One that has no room under the wall's top, a raked one too, is left out whole. A gable's ridge stands where its two slopes have one pitch.
- **A cleared lot's** front draws nothing, so a bay or a stair leaves no mark on the pavement. The pad is the body's alone and ends where the body does, under 1 m short of the front wall. The sheets pass skips the program. Picking uses `tilePick`, as for any part.

The specs are "MeshLotsLayer smooth shading" in `layer.gpu.svelte.spec.ts`.

**Sloped faces.** A pitched roof of a fitted piece ([lot-solids.md](lot-solids.md) "Fitted pieces") is lit by the same derived normal: a sloped roof face is a face with |n.z| of at least `WALL_NORMAL_Z`, so it takes the lot's base colour with no gradient (a roof's vertices carry 255, which the shader reads only on a wall), and the normal's tilt shades it against the light as the fill-extrusion's roofs are. A roof steeper than that threshold, 84° from level, would read as a wall; fitted roofs are far below it. A wall of a fitted piece carries `wallGradient` over its whole face. A triangle the grid snap folded over keeps its unrounded normal in the artifact, but the tile shader derives each face's normal from where the fragment is, so a folded needle is lit by its drawn corners; tiles are drawn with back-face culling, so a folded one shows at most a sliver. The GPU specs hold a sloped face against the CPU copy of the lighting.

**Parity bar:** at three cameras (the bench view, the default camera, Salesforce Tower at pitch 80), light and dark, with fog off, the mesh's mean channel difference over building pixels against the reference fill-extrusion is at most 6%. Measured 2026-12-17: 1.1 to 2.9%. The bar stands with mesh tiles ([lot-solids.md](lot-solids.md)): the same three cameras, themes and 6%, covering flat-roofed prisms only (every building was one then, since a piece was the union of its boxes; fitted pieces' sloped roofs have not been measured against it). Measured again with mesh tiles on 2026-12-20 (dataset `2026-12-20-a46b6e93`, M5 Pro): 1.26 to 3.27% (light 2.62, 1.87 and 3.27; dark 1.48, 1.26 and 1.82), per camera in [map-perf.md](map-perf.md). To re-run:

```sh
SFH_BENCH_DATASET=<live dataset> npm run bench:map -- 'mesh-parity\.bench'
```

Details, the reference layer and the record shots are in [map-perf.md](map-perf.md) ("Mesh lots cases").

**Sim parity.** The sim shader keeps the same fill-extrusion lighting, so a sim part is lit like the city building beside it. Against deck's phong lighting the sim pairs differed by 6.9 to 12.7%, and 0.8 to 5.1% under deck's lighting; the bar for them was 15%. The pairs, the proof and the open question of the lighting are in [map-perf.md](map-perf.md) ("Sim mesh cases").

## Fog and sky

Fog exists only to hide where drawing stops and tiles popping in. It is not an atmosphere effect.

- **One draw distance** `D = DRAW_DISTANCE_CENTRE_MULT (5) × the camera-to-centre distance` (clip w; `fogRange`). Nothing is drawn past D, and tiles wholly beyond D (`beyondFog`) are neither requested nor drawn.
- **The band.** Over the last `FOG_BAND` (30%) before D, buildings thin out with interleaved gradient noise (`ign` in `shaders.ts`; noise, not a grid, so the thinning reads as a fade). The colour is not mixed: a thinned building shows what is behind it.
- **Tiles to the horizon.** The tile plan passes `tileZoomToHorizon` as `calculateTileZoom`, so no tile below z12 is dropped toward the horizon. MapLibre's default skips any tile it would want below the minzoom, which at pitch 70 stopped the buildings well short of the horizon. `calculateTileZoom` is an internal MapLibre option, absent from the public types; a GPU test (`layer.gpu.svelte.spec.ts`) guards that the layer asks for the far z12 tiles. The city is bounded, so they are few.
- **Why 5.** At the app's maximum pitch (70) the band mostly lies past the horizon, so the draw edge is hidden by the buildings reaching MapLibre's horizon haze. 5 is the smallest value, judged on screenshots, with no bare ground between the last buildings and the haze at pitch 70. D ≥ 3.73 keeps pitch-60 views fog-free; the farthest ground at pitch 60 is 2.61 distances out.
- **Sky.** `skySpec(theme)` (`style.ts`) sets MapLibre's sky: fog, horizon and sky colours from the `fog` and `sky` tokens, matched per theme; `meshLook(theme).fog` is the same colour. A theme switch updates both. MapLibre's own fog does not reach custom layers, so the haze is the sky's.
- `setFog(false)` (`__sfhMap.setMeshFog(false)`) switches the band and the culling off, for the parity measurement only.

## Context loss

MapLibre 6.22 drops custom layers from the style on a context loss. The layer notices (a capture-phase `webglcontextlost` on the canvas container), keeps its worker and the tiles it asked for, and adds itself back before its old neighbour once the restored style has loaded. A removal with no loss seen first (MapLibre's own worker restart, or an explicit `dispose()` or `removeLayer`) tears the layer down: worker terminated, GL freed, and the layer does not add itself back. After a worker restart `SimMap.restoreMesh` adds the same layer again once the style has loaded, which starts a new worker; after `dispose()` nothing does. GL state (programs, textures, tile buffers, the state texture, models, sim cells, the looks, the project rows and the lot days) is rebuilt on the next frame: every state row, project row and lot-day line is marked dirty, and the live sim cells upload first from their CPU copy (`SimCell.mesh`). The rows, the lot days, the queued ops and the registry live in the `LotRuntime`, so nothing is lost. `SimMap` re-sends deck's layer groups after the restore (`restoreMesh`).

**The ground.** MapLibre keeps the lost terrain until the restored style sets its own, and then hands its tiles' textures to the new painter, which draws the ground into them: black. `SimMap` hands them back as the context is lost (`dropDrapes`), while the old painter is still the map's.

**Known gap:** deck.gl (the stage bars, halos, tape and dashes, the limits and the brush ring) draws nothing after a context restore: its device does not survive one. luma.gl's device is lost for good (its `webglcontextrestored` handler only logs), so putting the layer groups back in the style draws nothing; only a new overlay, with a new device, would. It predates the mesh layer, and no test covers it. The buildings, simulated and generated, draw again (`e2e/timelapse-render.spec.ts`, "context restored: sim buildings draw again").

## The debug hook

`window.__sfhMap` (dev and e2e builds; `src/lib/map/debug.ts`). What e2e and bench use of the mesh layer:

- `lots`: the page's `LotControl`; `lotState(id)`: the composed state with the lot's day at the playhead (see "Lot days").
- `renderedLots()`: every box of every parcel lot drawn last frame.
- `meshStats()`: `MeshStats` (with `meshTiles`, `meshFallbacks` and the decode stats `meshDecodes`, `meshDecodeMsTotal` and `meshDecodeMsMax`: the mesh archive's tiles the worker decoded since the layer started, the milliseconds they took in all and the longest one), with the sim counts `simCells`, `simCellsDrawn`, `simTriangles` and `rows`. e2e reads it through `meshStats(page)` and `meshSettled(page)` (`e2e/helpers/mesh.ts`).
- `simStats()`: `SimStats` (`cells`, `parts`, `rows`, `remeshes`, `rowOnly`, `pending`, `bytes`); `simPreview()`: the preview's opacity and whether its mesh is drawn; `simUploadBytesPerFrame`: `SIM_UPLOAD_BYTES_PER_FRAME`.
- `reloadBuildings()`: drops every mesh tile and refetches the view.
- `setMeshFog(on)`: parity measurement only.
- `setMeshFronts(on)`: parity measurement only. Off, no tile deeper than zoom 14 is asked for, so every building is its plain shape.
- `setMeshAhead(on)`, `watchMeshMissing()` and `meshMissing()`: bench only. The first turns the tiles ahead off or on; the others tally the wanted tiles each frame is without ([map-perf.md](map-perf.md), "Tiles ahead cases").
- `setBridgeModels(on)`: bench only ("Made bridge models").
- `models`: the dev model hook above, with `assignProject(projectId, url, placement?)` and `setConstruction(url | null)` for stage models; `loadSyntheticModel(triangles)`: bench only.
- The timeline and history hooks (`applyTimeline`, `setTime`, `setLotLooks`, `timelinePartAt`, `lotAt`, the synthetic loaders) are in [map-perf.md](map-perf.md) and [map-interfaces.md](map-interfaces.md). There is no renderer switch: deck no longer draws buildings.

## Performance

Pan bar: p95 ≤ 33.3 ms (30 fps; the owner relaxed it for the pan cases only). Measured about 9 ms on an M5 Pro, including pitch 70 (26 tiles, 5.2 M triangles). The simulation, history and `/p` cases with the sim cells in the mesh layer sit at p95 8.5 to 9.8 ms (bar 16.7 ms). The M2 and phones are not yet measured. Cases and results: [map-perf.md](map-perf.md).

## What is left

- **Texel 2 A** of a project row (`stageModel`) is reserved and always 0: the id of a stage model drawn by the shader, for animation beyond the one construction model.
- The tint palette has eight entries; only `highlight` is claimed, seven are free.
- Lots with no parcel (`~` keys) are state-addressable by key only; no caller writes them.
- **Seam between mesh tiles and MVT tiles.** A piece is stored whole in the tile holding its centre and never cut, so a z14 mesh tile can hold a piece that reaches past its box into a z13 buildings tile, which draws its own clipped boxes there. Where they meet, the overhang draws over the neighbour's box. The overhang is bounded by `MESH_TILE_OVERHANG`, not removed.
- `lookGeometry` (`timelapse/lot-looks.ts`) still builds the sand and floor geometry that deck no longer draws.
