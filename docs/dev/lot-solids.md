# Lot solids and mesh tiles

From z14 the mesh layer ([mesh-lots.md](mesh-lots.md)) can draw a building from a mesh made in the pipeline instead of extruding the polygons of `buildings.pmtiles` in the worker. The `solids` command turns every building's render boxes ([building-boxes.md](building-boxes.md)) into closed meshes, one a lot the building stands on, and locks them as the `building-solids` artifact. `build` packs them into `mesh-tiles.pmtiles`, the archive the layer reads at z14 and z15. Design: `docs/superpowers/specs/2026-12-19-realistic-lot-meshes-design.html` (stage "Format and parity"); plan: `docs/superpowers/plans/2026-12-19-lot-mesh-tiles-parity.html`.

This stage draws the same shapes as today. Each piece is the union of its boxes, so a tower over a podium is one closed surface where the extrusion drew overlapping prisms. Roofs, lofts and anything finer are later stages.

## The artifact

`building-solids` is a `sources.lock.json` entry with three files, `derived:` URLs and licence ODbL-1.0, written by `npm run pipeline -- solids` and never by `fetch`. Like `building-boxes` it is archived by `upload` and restored by `fetch --restore`.

- `pieces.parquet`: one row a piece, a building's render boxes on one lot (`parcel_id` NULL for the part on no lot), ordered by `parcel_id` (NULL last), `bid`, `ordinal`. Columns: `parcel_id`, `bid`, `ordinal` (0: one piece a building and lot), `method`, `fallback`, `hs`, `ground_m`, `ground_min_m`, `boxes` (a list of `k`, `height_m`, `base_m`, `cx`, `cy`: the box's bbox centre in grid steps, floored), `centre_x`, `centre_y` (the mesh's vertex bbox midpoint, floored), `tile_x`, `tile_y` (the z15 tile holding the centre), `open_edges`, `outside_vertices` (both measured on the mesh the piece keeps when it fell back, else 0), `triangles`, `prism_triangles`, `prism_triangles_no_ground`, and the mesh as `vertices` and `indices` blobs.
- `buildings.parquet`: one row a building, the audit: `bid`, `method`, `pieces`, `pieces_fallback`, `triangles`, `piece_triangles`, `prism_triangles` and the building's boxes on every lot meshed together (not clipped) as `vertices` and `indices`. Nothing reads it but the counts.
- `inputs.json`: the full sha256 of every recorded input.

**The blobs** are little-endian. A vertex is 14 bytes on the global grid: int32 x, int32 y, uint16 z in decimetres, int8×3 normal, uint8 gradient (`pipeline/lib/solids/blob.ts`). An index is uint32. The grid is the world in 2^28 steps a side, so a z15 tile is 8192 steps; y runs south.

**Method.** `parts` when the building has any box with `src` `part`, else `prisms`. It labels the piece and the count; the same mesher runs on both, and every piece is meshed from the boxes of its (building, lot).

**Pieces.** The render pieces (`render_pieces`, [pipeline.md](pipeline.md) "Building boxes in build") are grouped by (building, lot id); the group's boxes, in `k` order, are one piece. Box corners are rounded to whole grid steps (`snapRing`), and the rounded ring loses its repeated corners and its fold-backs (a corner where the ring runs straight back over itself, around the closing edge too, until none is left: no area goes, and clipper's union can run without end on one; `solids.rings.cleaned` counts the rings). A cleaned ring that crosses itself (two edges passing through each other, as rounding a sliver's corners can make a bow-tie) is found in whole-number arithmetic and only then given to clipper, which makes the polygon's even-odd region at hundredths of a step (`repairCrossedPolygon`; at whole steps clipper truncates a crossing up to a step and a half off its edges); its corners are rounded back to whole steps and cleaned as a snapped ring is, and the box holds the simple polygons that come out, rings of no area gone. `solids.rings.repaired` counts the rings, and `solids.rings.repaired_holed` the repaired polygons the repair gave a hole they did not have (a hole whose corners match none of the polygon's own holes: a ring that loops over itself round an even-odd hole, or a crossed hole cut in two); `solids` names the 20 with the largest added holes, building and lot, so they can be looked at on the map. A courtyard the polygon already had is not counted or measured. A repair that leaves nothing (lobes under a step across), whose rounded rings cross again, or with a hole no polygon holds keeps the polygon as it was (`solids.rings.crossed_kept` counts these polygons). A ring that collapses to under three corners or no area is dropped, and so is a box with none left. A piece with no box left, or whose mesh has no triangle, is kept as a row with an empty mesh and `fallback` `collapsed`; nothing draws it.

## Simplified outlines

The boxes keep the LiDAR's staircase at full grid resolution: a diagonal wall drawn as treads two steps (0.24 m) wide, each about a pixel at ordinary zooms, reads as a stipple. Before meshing, every piece's outlines are simplified (`simplifyPiece`, `pipeline/lib/solids/simplify.ts`) so a wall's faces are about as coarse as `buildings.pmtiles` draws them (tippecanoe stores z15 at one unit to two grid steps, then simplifies):

- **Once a piece.** All of the piece's boxes are simplified together, after snapping and the ring repair. Every ring is first noded against the others: a corner of one ring that lies on another's edge is put into that edge, so two boxes running along one boundary have the same corners on it.
- **Fixed corners and chains.** A corner stays fixed unless the same rings, each once and two at most, run through it along both its edges: so a corner where two boxes part, where a ring only touches another, where three rings meet or where a ring meets itself stays. Each ring is cut into chains at its fixed corners; a ring with none (most single boxes) is cut at its least corner and the corner farthest from it. A chain shared by two rings is one chain.
- **Each chain once.** A chain is simplified by Ramer–Douglas–Peucker at `SOLIDS.simplifySteps` (2, the z15 MVT unit) and written back into every ring along it, so a boundary two boxes share stays shared, with no gap, overlap, ledge or T-junction between them. Its corners are a subset of its own, so every corner is an original corner, on the grid, and no dropped corner is farther than `simplifySteps` from the new outline. A corner noding gave a ring and that is still a straight pass-through is taken out again.
- **Refused.** A chain is kept as it was (`solids.rings.simplify_kept` counts the chains) when a ring along it would fall under three corners, to no area or turn over; when a new edge would cross, overlap or touch an edge of its own box, or cross an edge of another box, that the old chain did not (other than at the chain's own ends); or when a new edge would pass more than `SOLIDS.insideSteps` outside the piece's lot. Running along or touching another box is allowed: the union already has it. The lot test samples the edge every 1/32 step against `insideSteps` less half that spacing, so no point between the samples can be farther out; `insideSteps` is not widened.
- **What it leaves alone.** Box keys, heights and bases. The coverage check compares the mesh with the boxes as they were, so a simplification that loses too much area goes down the ladder below; a fallback piece draws the prisms of its boxes as they were. The audit's whole-building meshes are not simplified. At `simplifySteps` 0 the boxes go to the mesher as given.

**The coverage ladder.** A thin box or a small building can lose more than 2% of its area at `simplifySteps`. A piece whose mesh fails the coverage check there is meshed again from its outlines simplified at 1 step, and if that fails coverage too, from its boxes as they are (`meshLadder`, `assemble.ts`). Once on the ladder, a rung whose mesh fails any check (open, outside, triangles) goes on to the next; the first mesh to pass is kept. Only when the unsimplified mesh fails as well does the piece fall back to its prisms, with the reason of the last rung tried: a piece that fails coverage on every rung is a `coverage` fallback, as before simplification. A first rung failing another way than coverage is not retried. At `simplifySteps` 1 the ladder is 1 then 0; at 0 there is none. The check itself is unchanged.

`solids` prints `solids.rings.simplified` (rings that lost a corner), `solids.corners.before` and `solids.corners.after` (over every piece with a box; after is the corners of the rings last meshed), `solids.rings.simplify_kept` (the last rung's), and `solids.pieces.simplify_rung.full`, `.one` and `.none`: the pieces that kept a mesh at `simplifySteps`, at 1 step after failing it, and unsimplified after failing both. The massing judge does not use it: its meshes are as they were.

## The mesher

`src/lib/solids/union-mesh.ts` cuts the union of the boxes into height slabs and closes the surface (the code the massing judge's meshes use, [massing-judge.md](massing-judge.md)); `piece.ts` (`pieceSolid`) runs it in a local frame and puts the result back on the grid with the tile's winding. Everything the mesher reads about units is a `SolidUnits`: `METRE_UNITS` for the judge, `GRID_UNITS` for the pipeline.

The mesher does not work on whole grid steps. It works at hundredths of a step (`GRID_UNITS.precision` 2), where the points clipper adds at crossing edges lie on both edges to the tolerance, retries with a larger tolerance when a pass leaves open edges (`retrySteps` 1, 2, 4, 8, stopping under half a step), and snaps the closed mesh to whole steps at the end (`snapDecimals` 0): the same corner to the same step, so shared edges stay shared, and a triangle that collapses goes. Made on whole steps from the start, a crossing is truncated up to a step off its edges and the slabs' walls and faces round their crossings apart.

Two `GRID_UNITS` settings keep the triangles down; `METRE_UNITS` has both off, so the judge's meshes are as they were:

- `mergeWallRuns`: a wall edge (its rounded corners, one way round) that recurs in slabs one on another is one quad from the first slab's bottom to the last one's top, so a wall is cut only where its own outline changes, not wherever any box of the piece starts or stops. Its gradient range is that run; a wall that is one box's is today's value exactly. The weld then splits a wall where another face has a corner on its edge, as before.
- `collinearTolerance` (a millionth of a step): a slab corner on the straight line between its neighbours (clipper's union keeps such pass-through corners) is dropped before the walls and faces are made. The outline does not change. A mesh this leaves open is made again keeping them, and that one kept when it has fewer gaps: two rings touching at a corner that rounds off the straight edge above can open a gap of one step.

It is not exact. The mesher does not close every arrangement of rotated, overlapping boxes. A piece that stays open after the retries (`solidEdgeUse(mesh).open > 0`) falls back to that lot's prisms.

**Prisms** (`prismsSolid`): each box alone, as the client's extrusion draws it (walls, an earcut roof) plus an earcut floor. A prisms piece is today's drawing, with floors. Its own prisms need not be closed (a dense staircase ring's earcut faces can miss its walls) nor under the triangle cap: those checks are what send a piece to its prisms.

## The clip and the checks

A piece is its mesher's solid only if it passes, in this order (`pieceCheck`, `pipeline/lib/solids/assemble.ts`):

1. `open`: no edge unmatched, welding corners by position.
2. `coverage`: the mesh's plan (the union of its up-facing triangles) covers at least `SOLIDS.coverageMin` (0.98) of the union of the boxes that have a height.
3. `outside`: no plan corner more than `SOLIDS.insideSteps` (1) outside its lot. A piece on no lot has no check.
4. `triangles`: at most `SOLIDS.pieceTriangleCap` (16,384).

The reasons a piece is not its mesher's solid are one exported list, `PIECE_FALLBACKS`: `mesher` (it threw `MeshWeldError`), `open`, `coverage`, `outside`, `triangles` and `collapsed`. The first four draw the prisms of the same boxes; `collapsed` draws nothing and is left out of the tiles. The prisms are not checked again for the reason that sent the piece to them; `open_edges` and `outside_vertices` record what the kept mesh has; V43 requires a piece that kept its mesh to be closed and under the cap, and quotes the fallback pieces whose prisms are not (see Counts).

A piece naming a lot the parcel read lacks (`solids.pieces.lot_missing`) stops the command: nothing is written and the exit code is 1.

`SOLIDS` (`pipeline/solids-config.ts`) holds the three thresholds and `simplifySteps`; its canonical JSON is hashed into the artifact's inputs.

## The gate, the content check and reuse

The entry's `upstreamVersion` is `solids/1 code=<12> config=<12> building-boxes=<12> overture-buildings=<12> … `, 12-hex prefixes of the same inputs `inputs.json` holds in full (`-` for a source absent from the lock), so `build` checks them from the lock alone:

- **Gated** (`SOLIDS_GATED`, `build` stops naming `npm run pipeline -- solids`): `building-boxes`, `overture-buildings`, `datasf-parcels`, `protomaps-basemap`. A solid made from other boxes, footprints, lots or land sits on the wrong building.
- **Recorded, warn only** (live builds, in `report.warnings`): `overture-building-parts`, `datasf-footprints`, `datasf-landuse-2023`, `datasf-neighborhoods`, the solids code hash and the `SOLIDS` hash.
- **The solids code hash** (`solidsCodeHash` over `SOLIDS_CODE_PATHS` in `pipeline/lib/version.ts`: `pipeline/steps/solids.ts`, `pipeline/lib/solids`, `pipeline/solids-config.ts`, `pipeline/steps/render-boxes.ts`, `pipeline/sql/76_render_boxes.sql`, `src/lib/solids` and `src/lib/data/mesh-tile.ts`) differs between uncommitted and committed code, so a file there that is edited and then committed changes the hash a second time. After changing one: commit, run `solids` (or `solids --fixture` for the mini), regenerate the goldens, commit again. Deriving before the commit records a hash the committed tree does not have.
- **Content check.** `build` compares every artifact piece's boxes (`k`, height, base, a missing height as `DEFAULT_HEIGHT_M` and a missing base as 0) and `hs` with its own `render_pieces` grouped by (building, lot id), and the two key sets (`solidsContentProblem`). A difference is a `BuildError` naming the piece and `run npm run pipeline -- solids`. It catches what the lock cannot: an input the recorded hashes do not cover.
- **Reuse.** `solids` skips its derivation when an earlier run with the same key left its files in the raw cache. The key is the sha256 of the `inputs.json` the run would write (the code hash, the config hash and every input's sha256); `<cache root>/solids-index/<key>.json` holds the lock entry, restored (`solids: reused <key>`) when its files verify. One lock a key lets two worktrees run one derivation; the second waits (`solids: waiting for pid …`). `--force` runs in full and rewrites the record; `--fixture` never skips and never indexes. The mechanics are `boxes`' ([building-boxes.md](building-boxes.md) "The artifact and its recorded inputs"; `pipeline/steps/solids-reuse.ts`).

`solids` refuses without a current `building-boxes` entry, and verifies the raw cache against the lock first. It runs the normalisation, the SQL through `50_clip.sql` and `76_render_boxes.sql` (the same render pieces `build` makes), and meshes 2,000 buildings at a time into NDJSON, then writes the two parquet files at one DuckDB thread with an `ORDER BY`, so the same inputs give the same bytes.

## Mesh tiles

`mesh-tiles.pmtiles` is a PMTiles v3 archive written by `pipeline/lib/pmtiles-write.ts`: tiles in tile-id order, each gzip level 9, metadata `{ "format": "sfh-mesh-tile", "version": 1 }`. It holds z14 and z15 only. The manifest names it as `meshTiles` exactly when the build wrote it; a dataset with the key is drawn from it ([mesh-lots.md](mesh-lots.md)). Tile bytes are deterministic on one machine; gzip output can differ between zlib builds, so the golden compares decoded tiles.

**Which tile.** A piece is stored whole, never cut at a tile edge, in the z15 tile holding its centre (`tile_x`, `tile_y`). A z14 tile holds exactly the pieces of its four z15 tiles. The tile's extent is 8192 steps at z15 and 16384 at z14, coordinates are int16 from the tile's origin (`int16Coordinate` fails the build, naming the piece, rather than wrap), and a piece reaches past its tile's box when its walls cross the edge, by at most `MESH_TILE_OVERHANG` (2048 grid steps, the same number at z14 and z15; 2048 and 1024 in MapLibre's 8192 units). The page widens its fog cull and its neighbour requests by that bound ([mesh-lots.md](mesh-lots.md)), so the build measures it: `pieceOverhang` is how far a piece's drawn vertices (ground floors dropped, coordinates rounded as packed) reach past the box of the z15 tile holding its centre.

**Lots.** A tile's pieces are grouped by lot key: the parcel id, else `~<bid>/<ordinal>` for a piece on no lot. A tile is cut into parts of at most 65,535 lots (`MAX_LOTS_PER_PART`), never splitting a lot, so a vertex's lot index fits a uint16.

**Format** (`src/lib/data/mesh-tile.ts`, little-endian, the codec the pipeline writes and the page's worker reads):

| Offset | Bytes | Field                            |
| ------ | ----- | -------------------------------- |
| 0      | 4     | magic `SFMT`                     |
| 4      | 2     | version (`MESH_TILE_VERSION`, 1) |
| 6      | 1     | z                                |
| 7      | 1     | part count (at most 255)         |
| 8      | 4     | x                                |
| 12     | 4     | y                                |
| 16     | 4     | extent                           |
| 20     |       | the parts, one after the other   |

A part: a 20-byte header (uint32 lot count, vertex count, index count, lot table bytes; uint8 index width, 2 or 4; padding), the vertices, the indices padded to 4 bytes, the lot table padded to 4 bytes.

- **Vertex** (`MESH_VERTEX_BYTES` 12): int16 x, int16 y, uint16 z in decimetres, uint16 part-local lot, int8×3 normal (scaled by 127), uint8 gradient. The layer's own vertex, so the worker uploads the bytes as they are.
- **Index**: uint16 while the part's vertex count is at most 65,536, else uint32 (the width byte says which). Triangles are wound so that cross(b − a, c − a) in the (x, y-south, z) frame points along the normal, as `extrudePolygon` winds them; the layer culls back faces.
- **Lot table**: a JSON array, one row a lot, in vertex order: `[key, parcelId, cx, cy, heightM, hs, boxes, pieces]`. `boxes` is `[heightM, baseM]` for every box of the lot's pieces; `heightM` the tallest top; `cx`, `cy` the mean of the boxes' centres in tile coordinates (two decimals); `pieces` is `[firstVertex, vertexCount, groundM, groundMinM]` for each piece, the range of the part's vertices that piece owns. The decoder checks every field and that a piece's range lies inside the part.

## What the tile drops and the gradient

**Ground floors.** A triangle whose three corners are at z 0 and whose normal points straight down (`isGroundFloor`) is not written, and the vertices only it used go with it. Nothing sees under a building standing on the ground, and the client's extrusion draws no floor. A floor above z 0 (a box over another, a lot on a slope with a base) is kept, since it can be seen from below. `prism_triangles_no_ground` is today's prisms less their ground floors: what the old drawing costs, to compare with `mesh_tiles.triangles_no_ground`.

**Gradient.** A wall vertex takes fill-extrusion's value (`wallGradient`): ((z − bottom) / (top − bottom) + bottom) × √(top / 150), clamped to 0 to 1 and scaled to 255, with the bottom and top of the slab the wall belongs to in place of a box's base and top. Where a wall is one box's, which is almost every wall, it is today's value exactly. Roofs and undersides are 255. A prisms piece uses its own box's range.

## Counts and V43

`solids` prints one line a count, in key order, then up to 20 lines `repaired with a hole: <bid> lot <parcel id or none> hole <square steps> step²`, largest added hole first, then `building-solids <bytes> B (<file> <bytes>, …), <seconds> s` and `wrote the building-solids entry of <lock>`:

- `solids.buildings`, `solids.buildings.prisms`, `solids.buildings.parts`
- `solids.pieces`, `solids.pieces.dropped` (the collapsed ones), `solids.pieces.lot_missing` (non-zero stops the command), `solids.rings.cleaned` (rings a fold-back was taken off), `solids.rings.repaired` (rings that crossed themselves, repaired), `solids.rings.crossed_kept` (crossed polygons the repair kept as they were), `solids.rings.repaired_holed` (repaired polygons the repair gave a hole they did not have)
- `solids.rings.simplified`, `solids.rings.simplify_kept`, `solids.corners.before`, `solids.corners.after`, `solids.pieces.simplify_rung.full`, `.one`, `.none` (see Simplified outlines)
- `solids.pieces.fallback.<reason>` for each of `PIECE_FALLBACKS`
- `solids.triangles.pieces` (what the pieces keep), `solids.triangles.prisms` (the prisms of the same boxes), `solids.triangles.max_piece`

`build` reads the artifact back and adds, to `report.json` and the quality report's counts:

- `solids.buildings*` and `solids.pieces` again; `solids.pieces.fallback` (every piece with a reason, collapsed ones included), `solids.pieces.fallback.<reason>`, `solids.pieces.outside` (pieces with an outside corner), `solids.pieces.open`, `solids.pieces.over_cap` (pieces that kept their mesh and are open or over `pieceTriangleCap`), `solids.pieces.fallback_open`, `solids.pieces.fallback_over_cap` (fallback pieces whose own prisms are)
- `solids.buildings.no_pieces` (buildings with a render piece and no piece with a mesh), `solids.audit.missing` (render buildings the artifact lacks), `mesh_tiles.pieces.collapsed`
- `mesh_tiles.z14`, `mesh_tiles.z15`, `mesh_tiles.triangles_no_ground` (the z15 tiles' triangles, so each piece once), `mesh_tiles.prism_triangles_no_ground`, `mesh_tiles.over_cap` (tiles over `meshTileMaxBytes`, 32 MiB), `mesh_tiles.max_overhang` (the largest `pieceOverhang`, grid steps) and `mesh_tiles.over_overhang` (pieces past `MESH_TILE_OVERHANG`); on live builds also `mesh_tiles.bytes`, `mesh_tiles.max_bytes_z14` and `mesh_tiles.max_bytes_z15`
- `mesh_tiles.skipped` 1 when `build --skip-tiles` ran with the artifact present

Without the artifact `build` writes no mesh tiles, warns (`no building-solids artifact: mesh-tiles.pmtiles not written (run npm run pipeline -- solids)`), and the manifest has no `meshTiles`; the page then draws from `buildings.pmtiles` as before.

**V43** "solids and mesh tiles" (`checkV43`): `mesh tiles skipped` OK under `mesh_tiles.skipped`; `no solids artifact` OK without `solids.buildings`. Otherwise it passes iff `solids.buildings.no_pieces`, `solids.audit.missing`, `solids.pieces.open`, `solids.pieces.outside` and `solids.pieces.over_cap` and `mesh_tiles.over_overhang` are 0 and, unless tiles were skipped, `mesh_tiles.over_cap` is 0. A fallback piece's prisms open or over the cap (`solids.pieces.fallback_open`, `solids.pieces.fallback_over_cap`) do not fail it: they are what the map draws today. The detail ends with the counts `buildings prisms/parts`, `pieces`, `fallback` (not counting collapsed) with `(open <n>, over the cap <n>)`, `collapsed` and `triangles <mesh> of <prisms>`: more mesh triangles than today's prisms is for a person to judge, never a failure.

The golden pins the decoded mesh tiles of the mini fixture (`pipeline/test/fixtures/mini/golden/mesh-tiles.decoded.json`, `formatMeshTilesDump`).

Live figures (counts, fallback shares, triangle counts against today's, tile sizes and step times) are filled in at the branch's end, from the first live `solids` and `build` runs.

## Tuning loop

1. `npm run pipeline -- boxes` if the boxes changed; commit the lock.
2. Edit `SOLIDS` (`simplifySteps` among them) or the solids code. Commit it: the code hash of an uncommitted tree is not the committed one.
3. `npm run pipeline -- solids`. The `building-solids` entry in `sources.lock.json` changes; read the fallback shares, `solids.triangles.pieces` against `solids.triangles.prisms`, and `solids.corners.after` against `solids.corners.before` with `solids.rings.simplify_kept`. A larger `simplifySteps` makes coarser walls and fewer triangles, and sends more pieces down the coverage ladder (`solids.pieces.simplify_rung.*`).
4. Commit the lock.
5. `npm run pipeline -- build`; every invariant must pass, V43 included. Review the tiles in the page against the before shots (`scripts/building-review.ts`).
6. `npm run pipeline -- upload <v>`, then `npm run signoff`.

The mini fixture is regenerated in the order `make-fixture.ts` (only when raw files change), `boxes --fixture`, `solids --fixture`, `fixture --update-golden` ([pipeline.md](pipeline.md) "Fixture"; `pipeline/test/fixtures/mini/README.md`).
