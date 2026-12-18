# Mesh lots

The map's existing buildings are one WebGL2 custom layer, `mesh-lots` (`src/lib/map/mesh/`). It draws the buildings tiles as meshes, with per-lot state in a texture: a lot's view, tint and clip change by writing one texel, with no re-mesh. Models (a landmark, a project) draw in place of a lot's box. Design: `docs/superpowers/specs/2026-12-16-mesh-lots-design.html`; plan: `docs/superpowers/plans/2026-12-17-mesh-lots-stage-1.html`. Stage 1 draws the existing buildings only. The simulated buildings and the brush ring are still deck.gl.

## The layer

`MeshLotsLayer` (`layer.ts`, id `MESH_LAYER_ID = 'mesh-lots'`) is a MapLibre `CustomLayerInterface`. `SimMap` creates one `LotRuntime` (`createLotRuntime`) and one layer per map in `addMesh`, once the style has loaded, and adds the layer before `CHUNK_LAYERS[0]`. Stack: base, `transit-access`, cars, transit stops, roads, `mesh-lots`, chunk layers, labels, `overlay-anchor`. Deck's layer groups sit after it, beneath the labels.

- **Zooms.** Tiles z12 to z15 (`MIN_TILE_Z`, `MAX_TILE_Z`); beyond z15 the z15 meshes overzoom. The archive is the `buildingsTiles` PMTiles in the manifest, the same one the old `existing-buildings` layer read.
- **One opaque pass at every zoom.** The z12 to z13 opacity ramp of the old fill-extrusion is a screen-door fade: a 4×4 ordered dither against `fadeForZoom` (0 at z12, 1 from z13) discards fragments. Pick uses the same discard, so a faded-out fragment never picks.
- **Draw order.** Tiles, then one instanced draw per model. Depth-tested against MapLibre's depth buffer.
- **`SimMap` keeps the layer informed.** `setTheme` on a theme switch (colours only, no rebuild); `pending` to the loading state; `retry()` on a failed archive.

## Tiles, worker and cache

`tiles.ts`, `worker.ts`, `worker-core.ts`, `build.ts`.

- A worker (`worker.ts`) opens the archive and meshes each requested tile (`meshTile`): decode, group the features by lot, extrude each polygon. Coordinates stay in the tile's own extent (4096 here, not MapLibre's 8192); the layer scales when it draws.
- **Parts.** A tile is split into parts of at most `MAX_LOTS_PER_PART` (65,535) lots, so a vertex's lot index fits a uint16. The index is part-local; each part carries a lookup texture mapping it to the registry's global index.
- **Vertex** (`STRIDE` 12 bytes): int16 x, y; uint16 z in decimetres; uint16 part-local lot; int8×3 normal; uint8 gradient. Indices are uint16 below 65,536 vertices, else uint32.
- **A lot** (`TileLot`) is the features sharing a key (the `parcelId`, or `~z/x/y/featureIndex` for a feature with none). Its `heightM` is its tallest box, its `hs` the first non-null `hs` among its features, its centre the mean of its features' bbox centres.
- **Wanted tiles** come from `map.coveringTiles` with `tileZoomToHorizon` as `calculateTileZoom` (see Fog). `planFrame` turns them into draw, request and cancel lists. A tile not yet loaded draws its nearest loaded ancestor, else its loaded children, so a pan shows no holes. At most `MAX_IN_FLIGHT` (6) requests; pending tiles no longer wanted are cancelled; a failed tile is not asked for again until `retry`.
- **GPU cache.** `TileCache` is LRU by bytes: 256 MB, or 96 MB when `deviceMemory` ≤ 4 or the pointer is coarse (`cacheCapBytes`). Tiles in the current draw plan are never evicted. A tile with no buildings counts 64 bytes.
- `MeshStats` (`stats()`): `tilesLoaded`, `tilesDrawn`, `pending`, `loads`, `gpuBytes`, `triangles` (the drawn tiles' triangles plus every model instance's: instances × the model's triangles).

## The lot registry

`registry.ts`. `LotRegistry` gives each lot key a session-scoped index from 1 (0 is "no lot"), the first time a tile or a write sees it. Indices are never reused and never saved. They address the state texture and the pick colour. A write to a lot no tile has carried yet still gets an index, so state set before the tile loads applies when it does.

## State

`lot-state.ts`. `LotStateStore` holds two sparse layers per lot, `city` and `sim`, and composes them into one RGBA8 texel per registry index. The texture is `STATE_W` (2048) texels wide; rows double as the registry grows. A write rewrites one texel and marks its row dirty; the layer uploads the dirty row range before the next draw.

| Texel | Holds                                                                       |
| ----- | --------------------------------------------------------------------------- |
| R     | view: 0 standing, 1 cleared, 2 hidden                                       |
| G     | clip in 2 m steps (0 to 254); 255 is no clip                                |
| B     | tint: palette entry (0 none, 1 `highlight`); the rest of the 8 are reserved |
| A     | model hidden: 1 hides the lot's model                                       |

Cleared draws the lot's boxes flat on the ground in the `replaced` colour, and never picks; hidden draws nothing. Clip caps the lot's boxes at that height.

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
- The demolition pump and the generated buildings' controller write the sim layer: `set(id, { view: 'cleared' })` when a building replaces a lot, `reset` and `resetAll` to take it back. No lot state is a feature-state any more.
- **The history page's hides** are the demolition pump's, so they write the sim layer too (a `HideEntry` with `until` is reset on its end day). SimMap's `historyLots` input, which under fill-extrusion moved those lots into their own filtered layer and a depth twin, adds nothing here: a hide is one texel and every lot draws in the one opaque pass, so no new owner, state bit or draw order is needed (map-interfaces.md "The history's hide lots").

## Models

`models.ts`, `glb.ts`.

- `readGlb(bytes)` reads a binary glTF 2.0 into a `ModelMesh` (positions, unit normals, indices; local metres, x east, y north, z up). It bakes node transforms and reads every mesh primitive. Errors start `readGlb:` and name the cause: not a glb, a version other than 2, no BIN chunk, a required `EXT_meshopt_compression` or `KHR_draco_mesh_compression`, sparse accessors, an accessor without a buffer view, a wrong component type, a primitive mode other than triangles, a primitive without `NORMAL`.
- `assignModel(id, model, { anchor?, bearingDeg?, scale? })`. The anchor is `[lng, lat]`; by default the lot's first-seen tile centre (the mean of its features' bbox centres). With no anchor and no tile yet, the placement waits for the layer to report the lot's centre (`noteCentre`). Bearing is clockwise from north, default 0; scale defaults to 1.
- `ModelRegistry` keeps one packed instance list per model, `INSTANCE_BYTES` (28) each: six float32 (u, v, cos, sin, xy scale, z scale) and a uint32 lot index. `put` and `drop` touch one slot (swap-remove), never a scan. `instances(id).data` is the live buffer, valid for `count × 28` bytes, and is replaced when the list grows: read it at once, do not keep it.
- Instances draw in one reference tile's frame (`MODEL_REF_TILE`, z15), in one instanced call per model; the lot index in the instance reads the lot's texel, so a model takes the lot's tint, clip and `modelHidden`.
- A model over `MODEL_TRIANGLE_WARN` (50,000 triangles) warns in dev.
- `renderedBoxes()` lists the boxes of the drawn tiles (`parcelId`, `heightM`, `baseM`, `view`), each lot once.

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

## Picking

`MeshLotsLayer.pick(x, y)` is a colour-ID pass: the scene is drawn into an offscreen RGBA8 and depth target with the lot's registry index as the colour (24 bits, alpha 255), scissored to one pixel, and read back. Nothing is copied to the CPU. The fade and the fog discard apply, so a faded or fogged-out fragment never picks; a cleared or hidden lot never picks. It returns `{ key, parcelId, heightM, hs }` or `null`. Every GL binding the pass touches is put back as MapLibre left it. `SimMap`'s lot pick calls it.

## Lighting and parity

`look.ts`. The shader reproduces fill-extrusion's lighting: `map.getLight()` (anchor, position, intensity; `lightUniform`), the vertical gradient, and the `existing` and `replaced` token colours (`meshLook`). A theme switch updates the colour and palette uniforms.

**Parity bar:** at three cameras (the bench view, the default camera, Salesforce Tower at pitch 80), light and dark, with fog off, the mesh's mean channel difference over building pixels against the reference fill-extrusion is at most 6%. Measured 2026-12-17: 1.1 to 2.9%. To re-run:

```sh
SFH_BENCH_DATASET=<live dataset> npm run bench:map -- 'mesh-parity\.bench'
```

Details, the reference layer and the record shots are in [map-perf.md](map-perf.md) ("Mesh lots cases").

## Fog and sky

Fog exists only to hide where drawing stops and tiles popping in. It is not an atmosphere effect.

- **One draw distance** `D = DRAW_DISTANCE_CENTRE_MULT (5) × the camera-to-centre distance` (clip w; `fogRange`). Nothing is drawn past D, and tiles wholly beyond D (`beyondFog`) are neither requested nor drawn.
- **The band.** Over the last `FOG_BAND` (30%) before D, buildings thin out with interleaved gradient noise (`ign` in `shaders.ts`; noise, not a grid, so the thinning reads as a fade). The colour is not mixed: a thinned building shows what is behind it.
- **Tiles to the horizon.** The tile plan passes `tileZoomToHorizon` as `calculateTileZoom`, so no tile below z12 is dropped toward the horizon. MapLibre's default skips any tile it would want below the minzoom, which at pitch 70 stopped the buildings well short of the horizon. `calculateTileZoom` is an internal MapLibre option, absent from the public types; a GPU test (`layer.gpu.svelte.spec.ts`) guards that the layer asks for the far z12 tiles. The city is bounded, so they are few.
- **Why 5.** At the app's maximum pitch (70) the band mostly lies past the horizon, so the draw edge is hidden by the buildings reaching MapLibre's horizon haze. 5 is the smallest value, judged on screenshots, with no bare ground between the last buildings and the haze at pitch 70. D ≥ 3.73 keeps pitch-60 views fog-free; the farthest ground at pitch 60 is 2.61 distances out.
- **Sky.** `skySpec(theme)` (`style.ts`) sets MapLibre's sky: fog, horizon and sky colours from the `fog` and `sky` tokens, matched per theme; `meshLook(theme).fog` is the same colour. A theme switch updates both. MapLibre's own fog does not reach custom layers, so the haze is the sky's.
- `setFog(false)` (`__sfhMap.setMeshFog(false)`) switches the band and the culling off, for the parity measurement only.

## Context loss

MapLibre 6.22 drops custom layers from the style on a context loss. The layer notices (a capture-phase `webglcontextlost` on the canvas container), keeps its worker and the tiles it asked for, and adds itself back before its old neighbour once the restored style has loaded. A removal with no loss seen first (MapLibre's own worker restart, or an explicit `dispose()` or `removeLayer`) tears the layer down: worker terminated, GL freed, and the layer does not add itself back. After a worker restart `SimMap.restoreMesh` adds the same layer again once the style has loaded, which starts a new worker; after `dispose()` nothing does. GL state (programs, textures, tile buffers, the state texture, models) is rebuilt on the next frame, with every state row marked dirty. `SimMap` re-sends deck's layer groups after the restore (`restoreMesh`).

**Known gap:** deck.gl (simulated buildings, the brush ring) draws nothing after a context restore. It predates the mesh layer, and is recorded as a `test.fail()` in `e2e/map.spec.ts` ("context restored: generated buildings draw again"). Stage 2 removes deck for buildings.

## The debug hook

`window.__sfhMap` (dev and e2e builds; `src/lib/map/debug.ts`). What e2e and bench use:

- `lots`: the page's `LotControl`; `lotState(id)`: the composed state.
- `renderedLots()`: every box of every parcel lot drawn last frame.
- `meshStats()`: `MeshStats`.
- `reloadBuildings()`: drops every mesh tile and refetches the view.
- `setMeshFog(on)`: parity measurement only.
- `models`: the dev model hook above; `loadSyntheticModel(triangles)`: bench only.

## Performance

Pan bar: p95 ≤ 33.3 ms (30 fps; the owner relaxed it for the pan cases only). Measured about 9 ms on an M5 Pro, including pitch 70 (26 tiles, 5.2 M triangles). The M2 and phones are not yet measured. Cases and results: [map-perf.md](map-perf.md).

## What stage 2 reserves

- **A second texture**, reserved and not created: the simulation's stage id and start and end days, for shader-side animation. Stage models are instances the sim layer owns. With it deck.gl can be removed for buildings.
- The tint palette has eight entries; only `highlight` is claimed.
- Lots with no parcel (`~` keys) are state-addressable by key only; no caller writes them.
