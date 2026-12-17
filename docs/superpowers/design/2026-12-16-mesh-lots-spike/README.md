# Mesh lots spike (2026-12-16)

**Question.** Can a MapLibre custom layer, drawing buildings as meshes, give us per-lot control (hide, tint, clip, swap in a different model at runtime) and still look right and keep its frame time? We want to know before designing one renderer for existing and simulated buildings around it.

**Short answer: yes.**

- A raw WebGL2 custom layer draws the whole city's `buildings.pmtiles` as per-tile meshes.
- Its lighting matches `fill-extrusion` to within about 5%.
- It shares the depth buffer correctly with `fill-extrusion` and with deck.gl's interleaved layers.
- At the bench's DPR 2 it holds 120 Hz on the M5 Pro, even with every building in the city drawn and none culled (11.5 M triangles). It first drops frames at four times the city (46 M triangles, p95 17.1 ms).
- Per-lot changes go through a data texture of 4 bytes per lot. They cost under 0.1 ms for up to 5,000 lots, with no re-tessellation.
- A model swap hides the lot's texel and adds an instance of the model at the lot's anchor. One swap costs under 0.1 ms.
- The surprise is the Salesforce Tower parts: they draw as true slopes, but Overture's parts make an obelisk. The rendering path is the easy part. Landmark models need a better source than parts.

Spike code (throwaway, unreviewed, behind `/spike/mesh`): `src/lib/map/spike-mesh/`, `src/routes/spike/mesh/`, `scripts/spike-mesh/`.

## Setup

- `maplibre-gl` 6.13.0 → **6.22.0**. Nothing broke: `npm run check` is clean, and the map's client tests pass (`vitest --project client src/lib/map`, 19 files, 192 tests). e2e was not run.
- Data: dataset `2026-12-04-fd00b53d` (the tree's version) copied into local R2 with `npm run data:local`. This is the building-boxes `buildings.pmtiles`: z14–15 boxes, z12–13 one box per building.
- Salesforce Tower's Overture parts come from the raw cache's `overture-building-parts` parquet, read-only. `scripts/spike-mesh/parts.mjs` copies them into `src/lib/map/spike-mesh/salesforce-parts.json` (10 parts: 8 `skillion` with height 326 and roof_height 245, plus a flat core).
- Renderer: `MeshLotsLayer` (`layer.ts`), a `CustomLayerInterface` with `renderingMode: '3d'`, raw WebGL2 and no new dependencies.
  - A module worker (`worker.ts`) fetches tiles with `pmtiles`, decodes them with `@mapbox/vector-tile` and triangulates with `earcut` (`build.ts`). All three were already in the tree.
  - Tiles are chosen with `map.coveringTiles({tileSize: 512, minzoom: 14, maxzoom: 15})`, the same tile set the `fill-extrusion` source loads.
  - Each tile is drawn with MapLibre's own per-tile matrix, `getProjectionData({tileID}).mainMatrix`: xy is in tile units and z in metres, so there is no float32 jitter.
- Vertex: 16 bytes. `int16 x, y` (tile units), `uint16 z` (dm), `uint16` vertical-gradient factor, `int8×3` normal, `uint32` lot index.
- Lot state: an RGBA8 texture 2048 wide, one texel per lot. R hides the base mesh, G is the clip height (2 m steps, 255 for none), B is a tint palette index, and A hides the swapped-in model.
- Models: override meshes in local decimetres, drawn instanced. Each instance is `vec4(offset, rotation, scale)` plus `uint lot`, so a model is tinted and clipped by its lot's texel like the base mesh.
- Harness: headed Playwright Chromium, 1280×800 CSS px at DPR 2, against `vite dev` on :5180.
  - `scripts/spike-mesh/drive.ts` takes screenshots and runs page scripts.
  - `scripts/spike-mesh/bench.ts` copies `bench:map`'s pan: ±360 px/s, reversing every 2.5 s, 5 s warm-up, then 10 s measured.
  - Machine: Apple M5 Pro, 120 Hz, ANGLE Metal. **Load was 3–7 throughout** (another session's headless Chromium and XProtect were busy). The frame numbers are ballpark.
- Modes (query string): `mesh=0` is today's `fill-extrusion`. The default draws the mesh from z14 and leaves `fill-extrusion` z12–13 only. `area=tile` meshes two z15 tiles and filters their lots out of `fill-extrusion`. `deck=1` adds three deck `SolidPolygonLayer` towers. `fog=1` adds MapLibre sky and fog, plus fog in the mesh shader. `all=1` keeps every z15 tile resident and drawn with no culling. `copies=N` draws every tile N times, offset (stress).

## Results

| Measure                                                                                          | Value                                                                                                            |
| ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| Salesforce tile 15/5243/12663: features (render pieces) / lots                                   | 1,253 / 419                                                                                                      |
| … vertices / triangles                                                                           | 275,150 / 164,914                                                                                                |
| … GPU bytes (vertices + uint32 indices)                                                          | 4.40 MB + 1.98 MB = 6.4 MB (tile is 172 KB gzipped)                                                              |
| Densest tile (15/5242/12663)                                                                     | 221,498 triangles                                                                                                |
| Whole city, 169 z15 tiles: features / lots                                                       | 498,557 / 225,790                                                                                                |
| … vertices / triangles / GPU bytes                                                               | 20.9 M / 11.5 M / 472 MB (334 MB vertices + 138 MB indices); 29.7 MB of tiles                                    |
| Mesh build, offline (Node, all 169 tiles)                                                        | 936 ms total (5.5 ms per tile)                                                                                   |
| Mesh build, client (worker, under load)                                                          | p50 7 ms per z15 tile; 13–29 ms per z14 tile                                                                     |
| Lot-state update, set + upload, 1 / 500 / 5,000 lots                                             | < 0.1 ms each (timer resolution 0.1 ms); 0.1 ms with a forced GPU sync                                           |
| … all 19,825 loaded lots                                                                         | 0.2 ms; 0.3 ms with sync                                                                                         |
| Model swap, 1 lot (texel + instance buffer)                                                      | < 0.1 ms                                                                                                         |
| … 500 lots / un-swap 5,900                                                                       | 3.9 ms / 18 ms (the spike's swap scans instance lists linearly; an index makes both O(1) per lot)                |
| Salesforce parts mesh                                                                            | 475 triangles                                                                                                    |
| Pick (colour-ID pass, 1 px scissor, `readPixels`)                                                | 2.4 ms                                                                                                           |

Frame time (120 Hz display, so p50 is pinned at 8.3 ms; the bar is p95 ≤ 33.3 ms at DPR 2):

| View                                        | Mode                                         | Triangles drawn  | p50    | p95         |
| ------------------------------------------- | -------------------------------------------- | ---------------- | ------ | ----------- |
| bench view (−122.4010, 37.7890, z15, p55)   | `fill-extrusion` (today)                     | —                | 8.3 ms | 10.3 ms     |
| same                                        | mesh, streamed (17 tiles)                    | 1.6 M            | 8.3 ms | 10.2 ms     |
| same                                        | mesh, whole city, no culling (`all=1`)       | 11.5 M           | 8.3 ms | 10.3 ms     |
| same                                        | whole city × 2 (`copies=2`)                  | 23 M             | 8.3 ms | 10.3 ms     |
| same                                        | whole city × 4                               | 46 M             | 9.5 ms | **17.1 ms** |
| Salesforce, z15.2, pitch 80 (horizon)       | `fill-extrusion`                             | —                | 8.3 ms | 9.7 ms      |
| same                                        | mesh, streamed (15 tiles)                    | 2.7 M            | 8.3 ms | 10.0 ms     |
| same                                        | mesh × 4                                     | 10.9 M           | 8.3 ms | 10.0 ms     |
| same                                        | mesh + fog                                   | 2.7 M            | 8.3 ms | 10.3 ms     |
| z14.5, pitch 70                             | whole city, no culling (× 1 / × 2)           | 11.5 M / 23 M    | 8.3 ms | 10.3 / 9.9 ms |

The layer's own CPU time per frame (state flush, tile selection, draw calls) had a median of 0.1–0.4 ms, and 1.7 ms at × 4.

## Findings

### a. Meshing the tiles

- The mesh is exactly the geometry `fill-extrusion` draws: the same features, base and height. Heights match pixel for pixel (`fig/compare-fill-extrusion.jpg` against `fig/compare-mesh.jpg`).
- So the tiles already carry everything a box mesh needs. The worker decodes a z15 tile in about 7 ms, and MapLibre does the same decode in its own workers today.
- Client decode vs offline:
  - Client decode adds no pipeline step and no storage, and stays in step with the dataset.
  - Offline (prebuilt quantized `.bin`/glb per tile) saves 5–30 ms of worker time per tile. It costs about 470 MB uncompressed for the city as written here, or 60–100 MB with meshopt or quantization and shared wall vertices. It also adds a pipeline artifact.
  - For boxes, client decode is the better choice. Prebuilt meshes are only needed for content the tiles cannot express (landmarks, pipeline-project models, roofer roofs). Those are per-model assets, not per-tile.
- Lighting: copying fill-extrusion's shader with outward normals came out much too dark. MapLibre packs its normals at 2 × 16384, and its walls take the normal `perp(p1 − p2)`, which is inward for MVT's ring order.
  - Calibrated empirically against screenshots: the layer's `nflip = (-0.5, -0.5, 1)`.
  - The vertical gradient is precomputed per vertex.
  - Walls then match `fill-extrusion` to within about 5%, and roofs exactly. The rest is the 0.92 opacity blend.
- The mesh draws opaque, in one pass. `fill-extrusion` at opacity 0.92 draws a depth pass and then a colour pass.
- MSAA is off at DPR 2, as in `SimMap` (`antialias: dpr < 2`).
- The tiles' render pieces are clipped to parcels. Interior walls between pieces of the same building are drawn and never seen, as they are in `fill-extrusion` today. Dropping shared interior edges would cut a large share of the wall triangles.

### b. Salesforce Tower's skillion parts

- Built from the 10 Overture parts (`models.ts`, `salesforceModel`).
- Overture gives no `roof_direction`, so each skillion roof slopes up toward the core. Its walls rise from 81 m (326 − 245) on the outer edge toward 326 m on the inner edge, and its roof is a true sloped plane with its own normal.
- It replaces lot `3720009`'s LiDAR-sliced boxes as a model override. That is the swap mechanism in (c), at an anchor fixed to the model.
- Figures: `fig/salesforce-before-{a,b,c}.jpg` (today) and `fig/salesforce-after-{a,b,c}.jpg` (mesh), with `fig/salesforce-b-side-by-side.jpg`.
- **The slopes render correctly, but the result is an obelisk.** The parts' thin ring and narrow core taper to a point. The LiDAR slicing (`taperRoughM` 4) arguably reads more like the real tower, with its rounded shoulders.
- The mesh path removes the renderer's limit. Whether a landmark looks right now depends only on its model's source: a hand-authored or lofted LiDAR profile, a photogrammetry glTF, or a better OSM mapping. Sutro Tower is the same case: a lattice glTF would replace its 8-bit box.

### c. Per-lot state and swapping

- All of these happen at runtime with no re-tessellation (`scripts/spike-mesh/demo.js`; lots chosen by picking screen points). `fig/lot-state-demo.jpg` shows (1) to (3):
  1. **Hide**: R = 255. The vertex shader moves every vertex of the lot outside clip space.
  2. **Tint**: B is an index into an 8-colour uniform palette.
  3. **Swap**: the lot `3736191` in front is hidden, and lot `3736190` becomes a stepped tower (a procedural stand-in for a pipeline glTF). Lot `3721092` becomes a construction site (hoarding, slab stack, crane).
  4. **Phase**: G clips the lot's geometry at a height, and roof vertices above it fall to it, so the building grows floor by floor. `fig/phase-rise.jpg` shows lot `3737042` at 40 m, 120 m and complete. Animating it is one texel write per lot per frame, about 0.1 ms for thousands of lots.
- **How a swap works:**
  - Each model mesh is uploaded once.
  - Per lot: set the lot's base-hide texel, and push `{offset, rotation, scale, lot}` into that model's instance buffer.
  - One instanced draw per model draws every lot using it.
  - The instance carries the lot index, so models obey the same texel (tint, clip, and channel A to hide the model).
  - Un-swap clears the texel and drops the instance.
  - Cost: under 0.1 ms for one. 500 at once took 3.9 ms, but only because the spike scans its lists; an index makes it linear and small.
- The anchor here is the mean of the lot's feature-bbox centres. A real design takes it from the parcel (centroid and frontage bearing) and fits the model to the lot.
- State texture: 4 B/lot, so 0.9 MB for the city's 226 k lot ids.
  - The spike's lot index is per parcel id as the worker meets it.
  - A real design ships a fixed lot table with the dataset, so indices are stable across tiles and sessions, and the simulation can address lots without a tile loaded.

### d. Depth with MapLibre and deck.gl

- One depth buffer serves all three (`fig/occlusion-{a,b,c}.jpg`; `area=tile`, mesh tinted tan, deck towers blue).
- `fill-extrusion` occludes mesh and mesh occludes `fill-extrusion`.
- The deck interleaved `SolidPolygonLayer` towers are hidden behind mesh buildings: in `occlusion-c` one stands behind Salesforce and one behind the 1st Street towers.
- The only artifact is in the mixed mode itself. A building cut by a tile edge keeps its piece outside the meshed tiles in `fill-extrusion`, and the two overlap (the tan wedge in `occlusion-c`).
- The real design draws all buildings in one path, so the mixed mode is only a migration step.

### e. Fog (MapLibre 6.22, mercator, no terrain)

- `setSky({fog-color, fog-ground-blend, horizon-fog-blend, sky-color})` gives a sky and a ground haze at the horizon (`fig/fog-off.jpg` against `fig/fog-on.jpg`; without sky the area above the horizon is blank white at high pitch).
- **MapLibre's fog does not reach 3D layers.** It is drawn over the ground once, and the depth of buildings hides it. `fill-extrusion` and the custom layer are both unfogged.
- The spike adds its own fog in the vertex shader, mixing toward the fog colour from 0.12 to 0.4 of `farZ` in clip w. It matches the sky's fog colour, so distant buildings fade into the haze.
- Cost: nothing measurable (p95 10.3 ms against 10.0 ms).
- This is the far-distance fallback, and it also licenses culling: tiles past the fog's end need not be drawn.

### f. Picking

- Implemented as a colour-ID pass: the same draws with a `PICK` define that writes the lot index as RGB, into an offscreen RGBA8 + depth target, with a 1 px scissor and then `readPixels`. 2.4 ms per click.
- It returns the swapped model's lot too, because instances carry their lot.
- It ignores what other layers draw in front (deck buildings, labels), so the page needs one rule for which hit wins.
- The alternative is a CPU ray against per-tile bounding boxes, then the triangles. It costs no GPU sync, but needs the meshes kept on the CPU (about 2× memory) or a BVH.
- On click, the colour pass is simpler and cheap enough. On hover, throttle it or move to the CPU ray.

## Recommendation for the real design

1. **Adopt the custom-layer mesh path as the one building renderer**, for existing and simulated buildings alike:
   - The frame-time risk is retired: on this machine the whole city, unculled, holds 120 Hz, and four times the city still meets the 30 fps bar (p95 17.1 ms).
   - Re-measure on an M2-class machine. Its GPU is roughly a quarter of the M5 Pro's. Extrapolating, the unculled city is about 15–20 ms there and streamed views are far less: within the 30 fps bar, but not certain at 60.
2. **State model.**
   - Ship a stable lot table (parcel id → index) with the dataset.
   - One RGBA8 state texture: base hidden, clip height or phase, tint or stage index, model hidden. Add a second texture if lifecycle stages need more (stage id, start/end day for shader-side animation, like the timelapse's per-part days).
   - Updates are texel writes, so the simulation's per-month churn and the timeline scrub are effectively free.
3. **Simulated buildings move into the same path:**
   - The generated controller's per-cell packed parts (`pack.ts`) become per-cell meshes built in the existing worker.
   - The part's lot index replaces deck's per-part attributes.
   - Today's timelapse shader logic (per-part start/finish days against a uniform day, from `timelapse/`) moves into this vertex shader. The lot's G and B channels (or a per-part day attribute) do what deck's `getFilterValue` or shader injection do now.
   - deck.gl then stays only for non-building overlays, or goes entirely, which drops a second render loop.
4. **Model overrides become a registry**: lot → (model id, transform, stage).
   - Models: glTF/glb, parsed once to the same 16-byte layout. A minimal glb reader for positions and normals is about 100 lines.
   - One instanced draw per model.
   - Lifecycle stages (cleared site, construction, finished, pipeline project) are just different models or clip values on the same lot.
   - Landmarks are models with a fixed anchor. Salesforce and Sutro need sourced models, not parts.
5. **Tiling and streaming**:
   - Keep `buildings.pmtiles` and decode in a worker, as now: tiles from `coveringTiles` (z14–15), an LRU of GPU tiles (about 6 MB per dense z15 tile), parent and child fallback while loading.
   - Do not prebuild box meshes.
   - Reclaim memory by:
     - dropping interior walls between pieces of the same building and height;
     - 12-byte vertices (a per-tile `uint16` lot index into a per-tile lot table, and an octahedral normal);
     - `uint16` indices for tiles under 65 k vertices.
6. **Low zoom**: below z14 keep today's `fill-extrusion` single boxes (the spike does this with `setLayerZoomRange`), or a z13 mesh tile with the same state texture so hidden and replaced lots stay consistent at every zoom. The texture works for both: `fill-extrusion` cannot read it, so z12–13 would keep the `replaced` feature-state until it moves over too.
7. **Far distance**: shader fog matched to MapLibre's sky, and culling past the fog's end. LOD meshes are not needed for boxes.

## Risks

- **Ballpark timing**: the machine was loaded (3–7), and the 120 Hz cap hides headroom below 46 M triangles. An M2 Air measurement is the open number.
- **Hand-written MapLibre interop**:
  - The lighting is calibrated, not derived. MapLibre's light (`setLight`) and theme changes have to be mirrored by hand; the dark theme was not checked.
  - It relies on custom-layer APIs (`getProjectionData`, `coveringTiles`) that changed across major versions. Globe projection would need `projectTileFor3D`; mercator only here.
- **Picking and hover**: the GPU colour pass syncs the GPU. For hover, a CPU path may be needed.
- **Memory on small devices**: a dense downtown view keeps 60–110 MB of mesh resident (17 tiles at z15, p55). The cache cap and vertex compression matter on phones.
- **Model content**: glTF models of pipeline projects vary in triangle count and origin conventions. A budget per model and an import step (fit to the lot, drop textures or bake colour) are needed.
- **Not covered**: transparency for selection ghosts, outlines and halos, shadows, terrain (the dataset's `groundM` is ignored by both renderers today), touch devices, and WebGL context loss.

## Files

- `src/lib/map/spike-mesh/build.ts`: tile → mesh (extrusion, earcut roofs, sloped tops, vertex packing).
- `src/lib/map/spike-mesh/worker.ts`: pmtiles fetch and meshing off the main thread; lot ids and anchors.
- `src/lib/map/spike-mesh/layer.ts`: `MeshLotsLayer` (custom layer, state texture, model instancing, picking, fog).
- `src/lib/map/spike-mesh/models.ts`: Salesforce from Overture parts, a stepped tower, a construction site.
- `src/routes/spike/mesh/`: the dev page (`/spike/mesh`, query modes above).
- `scripts/spike-mesh/`: `stats.ts` (offline tile stats), `parts.mjs` (parts dump), `drive.ts` (screenshots), `demo.js` and `timing.js` (lot-state demo and timings), `bench.ts` (pan bench).
