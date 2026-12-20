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

**Pieces.** The render pieces (`render_pieces`, [pipeline.md](pipeline.md) "Building boxes in build") are grouped by (building, lot id); the group's boxes, in `k` order, are one piece. Box corners are rounded to whole grid steps (`snapRing`), and the rounded ring loses its repeated corners and its fold-backs (a corner where the ring runs straight back over itself, around the closing edge too, until none is left: no area goes, and clipper's union can run without end on one; `solids.rings.cleaned` counts the rings). The cleaner's limits: it takes off a fold-back between consecutive edges only, so one between edges that are not neighbours stays (the open check sends what it breaks to its prisms), and a box's `cx`, `cy` are the bbox centre of its cleaned rings, so taking a spike off can move them. A cleaned ring that crosses itself (two edges passing through each other, as rounding a sliver's corners can make a bow-tie) is found in whole-number arithmetic and only then given to clipper, which makes the polygon's even-odd region at hundredths of a step (`repairCrossedPolygon`; at whole steps clipper truncates a crossing up to a step and a half off its edges); its corners are rounded back to whole steps and cleaned as a snapped ring is, and the box holds the simple polygons that come out, rings of no area gone. `solids.rings.repaired` counts the rings, and `solids.rings.repaired_holed` the repaired polygons whose repair added hole area (a ring that loops over itself round an even-odd hole, or a crossed hole that grew). The added area is the repaired polygons' hole area less the polygon's own holes' area (each hole by its even-odd region, so a crossed hole's lobes all count), floored at 0 and rounded to hundredths of a step²; a courtyard the repair re-cut with other corners counts only what its area grew by. `solids` names the 20 with the most added area, building and lot, so they can be looked at on the map. A repair that leaves nothing (lobes under a step across), whose rounded rings cross again, or with a hole no polygon holds keeps the polygon as it was (`solids.rings.crossed_kept` counts these polygons). A ring that collapses to under three corners or no area is dropped, and so is a box with none left. A piece with no box left, or whose mesh has no triangle, is kept as a row with an empty mesh and `fallback` `collapsed`; nothing draws it.

## Simplified outlines

The boxes keep the LiDAR's staircase at full grid resolution: a diagonal wall drawn as treads two steps (0.24 m) wide, each about a pixel at ordinary zooms, reads as a stipple. Before meshing, every piece's outlines are simplified (`simplifyPiece`, `pipeline/lib/solids/simplify.ts`) so a wall's faces are about as coarse as `buildings.pmtiles` draws them (tippecanoe stores z15 at one unit to two grid steps, then simplifies):

- **Once a piece.** All of the piece's boxes are simplified together, after snapping and the ring repair. Every ring is first noded against the others: a corner of one ring that lies on another's edge is put into that edge, so two boxes running along one boundary have the same corners on it.
- **Fixed corners and chains.** A corner stays fixed unless the same rings, each once and two at most, run through it along both its edges: so a corner where two boxes part, where a ring only touches another, where three rings meet or where a ring meets itself stays. Each ring is cut into chains at its fixed corners; a ring with none (most single boxes) is cut at its least corner and the corner farthest from it. A chain shared by two rings is one chain.
- **Each chain once.** A chain is simplified by Ramer–Douglas–Peucker at `SOLIDS.simplifySteps` (2, the z15 MVT unit) and written back into every ring along it, so a boundary two boxes share stays shared, with no gap, overlap, ledge or T-junction between them. Its corners are a subset of its own, so every corner is an original corner, on the grid, and no dropped corner is farther than `simplifySteps` from the new outline. A corner noding gave a ring and that is still a straight pass-through is taken out again.
- **Refused.** A chain is kept as it was (`solids.rings.simplify_kept` counts the chains) when a ring along it would fall under three corners, to no area or turn over; when a new edge would cross, overlap or touch an edge of its own box, or cross an edge of another box, that the old chain did not (other than at the chain's own ends); or when a new edge would pass more than `SOLIDS.insideSteps` outside the piece's lot. Running along or touching another box is allowed: the union already has it. The lot test samples the edge every 1/32 step against `insideSteps` less half that spacing, so no point between the samples can be farther out; `insideSteps` is not widened.
- **What it leaves alone.** Box keys, heights and bases. The coverage check compares the mesh with the boxes as they were, so a simplification that loses too much area goes down the ladder below. A fallback piece draws prisms ("The clip and the checks"): of the full rung's simplified outlines for `open`, `triangles`, `outside` and `mesher`, of its boxes as they were for `coverage`. The audit's whole-building meshes are not simplified. At `simplifySteps` 0 the boxes go to the mesher as given.

**The coverage ladder.** A thin box or a small building can lose more than 2% of its area at `simplifySteps`. A piece whose mesh fails the coverage check there is meshed again from its outlines simplified at 1 step, and if that fails coverage too, from its boxes as they are (`meshLadder`, `assemble.ts`). A rung's mesh that fails `open` is first filled ("The hole fill" below) and kept with that rung when the filled mesh passes. Once on the ladder, a rung whose mesh fails any check (open, outside, triangles) goes on to the next; the first mesh to pass is kept. Only when the unsimplified mesh fails as well does the piece fall back to its prisms, with the reason of the last rung tried: a piece that fails coverage on every rung is a `coverage` fallback, as before simplification. A first rung failing another way than coverage is not retried. At `simplifySteps` 1 the ladder is 1 then 0; at 0 there is none. The check itself is unchanged.

`solids` prints `solids.rings.simplified` (rings that lost a corner), `solids.corners.before` and `solids.corners.after` (over every piece with a box; after is the corners of the rings last meshed), `solids.rings.simplify_kept` (the last rung's), and `solids.pieces.simplify_rung.full`, `.one` and `.none`: the pieces that kept a mesh at `simplifySteps`, at 1 step after failing it, and unsimplified after failing both. The massing judge does not use it: its meshes are as they were.

## The mesher

`src/lib/solids/union-mesh.ts` cuts the union of the boxes into height slabs and closes the surface (the code the massing judge's meshes use, [massing-judge.md](massing-judge.md)); `piece.ts` (`pieceSolid`) runs it in a local frame and puts the result back on the grid with the tile's winding. Everything the mesher reads about units is a `SolidUnits`: `METRE_UNITS` for the judge, `GRID_UNITS` for the pipeline.

The mesher does not work on whole grid steps. It works at hundredths of a step (`GRID_UNITS.precision` 2), where the points clipper adds at crossing edges lie on both edges to the tolerance, retries with a larger tolerance when a pass leaves open edges (`retrySteps` 1, 2, 4, 8, stopping under half a step), and snaps the closed mesh to whole steps at the end (`snapDecimals` 0): the same corner to the same step, so shared edges stay shared, and a triangle that collapses goes. Made on whole steps from the start, a crossing is truncated up to a step off its edges and the slabs' walls and faces round their crossings apart.

Two `GRID_UNITS` settings keep the triangles down; `METRE_UNITS` has both off, so the judge's meshes are as they were:

- `mergeWallRuns`: a wall edge (its rounded corners, one way round) that recurs in slabs one on another is one quad from the first slab's bottom to the last one's top, so a wall is cut only where its own outline changes, not wherever any box of the piece starts or stops. Its gradient range is that run; a wall that is one box's is today's value exactly. The weld then splits a wall where another face has a corner on its edge, as before.
- `collinearTolerance` (a millionth of a step): a slab corner on the straight line between its neighbours (clipper's union keeps such pass-through corners) is dropped before the walls and faces are made. The outline does not change. A mesh this leaves open is made again keeping them, and that one kept when it has fewer gaps: two rings touching at a corner that rounds off the straight edge above can open a gap of one step.

Two more passes run only on a mesh still open after those, so a mesh that closed before is as it was ("Open pieces" below has the pieces they close); `METRE_UNITS` has both off:

- **The lattice weld** (`latticeWelded`): the open mesh, on whole steps, is welded again there, every edge of every triangle split at a corner within the tolerance (0.05 step) of it, and kept when it has fewer gaps. The weld at hundredths of a step splits only a face's outline at a corner within the tolerance; a corner just past it, which rounding then puts on the edge or a hair from it, leaves a seam.
- **Small flat faces** (`openRetryFaceCrumb` 0): a mesh still open is made again keeping every flat face however small (lattice-welded again when open), and kept when it has fewer gaps. A face under `crumb` (one square step) is otherwise not made, while the walls around it are: the underside of a box hanging a fraction of a step over the one below is such a face.

It is not exact. The mesher does not close every arrangement of rotated, overlapping boxes. A piece that stays open after the retries (`solidEdgeUse(mesh).open > 0`) has its small holes filled (see The clip and the checks), and falls back to that lot's prisms when it is still open.

**Prisms** (`prismsSolid`): each box alone, as the client's extrusion draws it (walls, an earcut roof) plus an earcut floor. A prisms piece is today's drawing, with floors. Its own prisms need not be closed (a dense staircase ring's earcut faces can miss its walls) nor under the triangle cap: those checks are what send a piece to its prisms.

## The clip and the checks

A piece is its mesher's solid only if it passes, in this order (`pieceCheck`, `pipeline/lib/solids/assemble.ts`):

1. `open`: no edge unmatched, welding corners by position.
2. `coverage`: the mesh's plan (the union of its up-facing triangles) covers at least `SOLIDS.coverageMin` (0.98) of the union of the boxes that have a height.
3. `outside`: no plan corner more than `SOLIDS.insideSteps` (1) outside its lot. A piece on no lot has no check.
4. `triangles`: at most `SOLIDS.pieceTriangleCap` (65,536; welded at about 0.7 vertices a triangle, a piece at the cap has about 46,000 vertices, as a rule inside one 16-bit part; one that welds to more takes a 32-bit part).

**The hole fill.** A rung's mesh that fails `open` is filled and checked again before the ladder moves on (`meshLadder`): its open edges, corners welded by position, are chained into loops (`openLoops`, `pipeline/lib/solids/repair.ts`), and a loop of at most `SOLIDS.holeFillMaxEdges` (8) edges whose area in its Newell plane is at most `SOLIDS.holeFillMaxAreaM2` (1 m²) is earcut in that plane, the patch wound against the loop so it faces out (`fillSmallHoles`). Lengths are in metres: x and y at the metres a grid step spans in the z15 tile row of the centre of the piece's boxes' bounding box (`tileUnitMetres`), z in decimetres. A loop that crosses itself in its plane is refused. A loop of no area (corners on one line: a seam), which earcut gives no triangle, is fanned from its first corner instead, each triangle against the loop's order, every one of no area; the tile weld drops those (`mesh_tiles.triangles_degenerate`). A loop with area that earcut does not cover whole (a spike folding back along an edge) is refused: a fan there could overlap or face in. A patch corner is a new vertex with the triangle's normal in metres and gradient 255, or each corner's own gradient when the patch is a wall by the tile shader's test (`withAddedTriangles`). A filled mesh that passes every check is kept with its rung (`solids.pieces.hole_filled`); one that does not leaves the rung failing `open`, unfilled.

The reasons a piece is not its mesher's solid are one exported list, `PIECE_FALLBACKS`: `mesher` (it threw `MeshWeldError`), `open`, `coverage`, `outside`, `triangles` and `collapsed`. The first four draw prisms (`fallbackPrisms`): a piece that fell back at the full rung for `open`, `triangles`, `outside` or `mesher` draws the prisms of the outlines that rung made (`simplifySteps`), which passed the lot check chain by chain, so a LiDAR staircase is one straight wall there too (`solids.pieces.fallback_simplified` counts them); a box whose simplified ring is degenerate (under three corners or no area) or whose rings changed in number keeps its own rings. A `coverage` fallback, and a piece that went down the ladder for coverage and then failed another way, draws the prisms of its boxes as they were. The simplified prisms cannot reach farther out of the lot than the boxes' own: every corner of a simplified ring is a corner of one of the piece's boxes (the noding adds only other rings' corners), and the outside test is at corners. `prism_triangles` stays the boxes' own prisms, today's drawing. `collapsed` draws nothing and is left out of the tiles. The prisms are not checked again for the reason that sent the piece to them; `open_edges` and `outside_vertices` record what the kept mesh has; V43 requires a piece that kept its mesh to be closed and under the cap, and quotes the fallback pieces whose prisms are not (see Counts).

A piece naming a lot the parcel read lacks (`solids.pieces.lot_missing`) stops the command: nothing is written and the exit code is 1.

`SOLIDS` (`pipeline/solids-config.ts`) holds the three thresholds, `simplifySteps` and the hole fill's two limits; its canonical JSON is hashed into the artifact's inputs.

## Open pieces

`npx tsx scripts/solids-open-pieces.ts <lockPath> [--limit n] [--json]` reads the locked pieces whose fallback is `open`, rebuilds their render rows as `solids` does, reruns the ladder with this tree's code and prints a line a piece, `bid lot rings boxes openEdges loops=[edges/areaM2,…] cause=<label>`, for the last rung's mesh as the mesher now makes it; then the count of pieces against the pieces given, histograms of open edges a piece and of loop edges, the causes, and what becomes of the pieces now (closed by the mesher, filled, falling back). A loop's kind is read from its shape: `seam` (no area: its corners on one line), `sliver` (flat, at most 2 square steps), `face gap` (flat and larger), `wall gap` (it has a height); a piece's cause is its loops' one kind, `mixed` for several, `closed` when the mesher now leaves no open edge, `mesher` when its last rung threw `MeshWeldError` (no mesh to read) and `collapsed` when it was never meshed. A report, never a gate; exit 2 when it cannot run.

On the live lock (`building-solids` of `039d6049`, 2026-12-20), with stage 1's mesher, the 360 open pieces were:

- open edges a piece: 3: 328, 4: 13, 5: 3, 6: 10, 8: 1, 11: 1, 15: 1, 17: 1, 20: 1, 30: 1
- loop edges: 3: 350, 4: 17, 5: 5, 6: 1, 7: 3, 8: 1, 10: 2, 15: 1
- causes: `sliver` 272, `face gap` 49, `seam` 30, `mixed` 9; no wall gap

Traced through the mesher, the three causes over 20 pieces come down to two mechanisms, each with a case in `src/lib/solids/union-mesh.spec.ts` (`closes a sliver`, `closes a face gap`, `closes a seam`, the smallest piece of each):

- **An underside under a crumb.** An upper box hangs a fraction of a step over the edge of the box below. The overhang's underside is under one square step, so `flatFaces` does not make it, while the walls around it are made: a hole of three edges and about a square step. The small flat faces pass closes these: 232 pieces, nearly all `sliver`.
- **A corner rounded onto an edge.** A box's corner lies just past the weld's tolerance from another face's edge (at 0.053 step on building `158d0f00`, against 0.05), so that edge is not split at it; rounding to whole steps then puts it on the edge (`seam`) or within a hair of it (`sliver`, `face gap`). The lattice weld closes these: 83 pieces, all but two of the `seam`s.

With both passes the mesher closes 315 of the 360 (`seam` 28, `face gap` 23, `sliver` 261, `mixed` 3), the hole fill 39 more (the two seams left among them, by the fan), and 6 still fall back as `open`. Each is left to its prisms: none shows a cause a general fix reaches.

- `0319ddcb` (lot 3507040) and `c7c0b0f2` (3794028): a loop of 10 edges, over `holeFillMaxEdges`; `c7c0b0f2`'s is 5.4 m² as well.
- `94aa8eff` (3256001): a hole of 15 edges and 178.5 m², the lower box's roof missing round the outline of a box on it whose corners lie on or a fraction of a step past the lower one's edge. Too large for the fill.
- `3599e148` (6087023): four small loops; three are filled, and the fourth (7 edges) crosses itself.
- `f65ef832` (8711028, 8711033): a four-edge loop of 1.5 square steps, a triangle with a spike folding back along one edge, which earcut does not cover whole.

The report's last line on the live lock now reads `now: 315 closed by the mesher, 39 filled, falling back open:6`.

## The gate, the content check and reuse

The entry's `upstreamVersion` is `solids/1 code=<12> config=<12> building-boxes=<12> overture-buildings=<12> … `, 12-hex prefixes of the same inputs `inputs.json` holds in full (`-` for a source absent from the lock), so `build` checks them from the lock alone:

- **Gated** (`SOLIDS_GATED`, `build` stops naming `npm run pipeline -- solids`): `building-boxes`, `overture-buildings`, `datasf-parcels`, `protomaps-basemap`. A solid made from other boxes, footprints, lots or land sits on the wrong building.
- **Recorded, warn only** (live builds, in `report.warnings`): `overture-building-parts`, `datasf-footprints`, `datasf-landuse-2023`, `datasf-neighborhoods`, the solids code hash and the `SOLIDS` hash.
- **The solids code hash** (`solidsCodeHash` over `SOLIDS_CODE_PATHS` in `pipeline/lib/version.ts`: `pipeline/steps/solids.ts`, `pipeline/lib/solids`, `pipeline/solids-config.ts`, `pipeline/steps/render-boxes.ts`, `pipeline/sql/76_render_boxes.sql`, `src/lib/solids`, `src/lib/data/mesh-grid.ts` (the z15 grid the mesher and the codec share) and `src/lib/generator/poly.ts` with its `constants.ts` (the ring area `src/lib/solids/rings.ts` imports); the codec `mesh-tile.ts` is not in it. `pipeline/test/version.test.ts` walks the builders' runtime imports and fails on a module outside `pipeline/` the list leaves out) differs between uncommitted and committed code, so a file there that is edited and then committed changes the hash a second time. After changing one: commit, run `solids` (or `solids --fixture` for the mini), regenerate the goldens, commit again. Deriving before the commit records a hash the committed tree does not have.
- **Content check.** `build` compares every artifact piece's boxes (`k`, height, base, a missing height as `DEFAULT_HEIGHT_M` and a missing base as 0) and `hs` with its own `render_pieces` grouped by (building, lot id), and the two key sets (`solidsContentProblem`). A difference is a `BuildError` naming the piece and `run npm run pipeline -- solids`. It catches what the lock cannot: an input the recorded hashes do not cover.
- **Reuse.** `solids` skips its derivation when an earlier run with the same key left its files in the raw cache. The key is the sha256 of the `inputs.json` the run would write (the code hash, the config hash and every input's sha256); `<cache root>/solids-index/<key>.json` holds the lock entry, restored (`solids: reused <key>`) when its files verify. One lock a key lets two worktrees run one derivation; the second waits (`solids: waiting for pid …`). `--force` runs in full and rewrites the record; `--fixture` never skips and never indexes. The mechanics are `boxes`' ([building-boxes.md](building-boxes.md) "The artifact and its recorded inputs"; `pipeline/steps/solids-reuse.ts`).

`solids` refuses without a current `building-boxes` entry, and verifies the raw cache against the lock first. It runs the normalisation, the SQL through `50_clip.sql` and `76_render_boxes.sql` (the same render pieces `build` makes), and meshes 2,000 buildings at a time into NDJSON, then writes the two parquet files at one DuckDB thread with an `ORDER BY`, so the same inputs give the same bytes.

## Mesh tiles

`mesh-tiles.pmtiles` is a PMTiles v3 archive written by `pipeline/lib/pmtiles-write.ts`: tiles in tile-id order, each gzip level 9, metadata `{ "format": "sfh-mesh-tile", "version": 2 }`. It holds z14 and z15 only. The manifest names it as `meshTiles` exactly when the build wrote it; a dataset with the key is drawn from it ([mesh-lots.md](mesh-lots.md)). Tile bytes are deterministic on one machine; gzip output can differ between zlib builds, so the golden compares decoded tiles.

**Which tile.** A piece is stored whole, never cut at a tile edge, in the z15 tile holding its centre (`tile_x`, `tile_y`). A z14 tile holds exactly the pieces of its four z15 tiles. The tile's extent is 8192 steps at z15 and 16384 at z14, coordinates are int16 from the tile's origin (`int16Coordinate` fails the build, naming the piece, rather than wrap), and a piece reaches past its tile's box when its walls cross the edge, by at most `MESH_TILE_OVERHANG` (2048 grid steps, the same number at z14 and z15; 2048 and 1024 in MapLibre's 8192 units). The page widens its fog cull and its neighbour requests by that bound ([mesh-lots.md](mesh-lots.md)), so the build measures it: `pieceOverhang` is how far a piece's drawn vertices (ground floors dropped, coordinates rounded as packed) reach past the box of the z15 tile holding its centre.

**Lots.** A tile's pieces are grouped by lot key: the parcel id, else `~<bid>/<ordinal>` for a piece on no lot. A tile is cut into parts of at most 65,535 lots (`MAX_LOTS_PER_PART`) and at most 65,536 welded vertices (`MAX_PART_VERTICES`), never splitting a lot, so a vertex's lot index fits a uint16 and the part's indices fit 16 bits. A lot alone over the vertex cap gets a part of its own, with 32-bit indices.

**Format** (`src/lib/data/mesh-tile.ts`, version 2, little-endian, the codec the pipeline writes and the page's worker reads; design in [the spec addendum](../superpowers/specs/2026-12-19-realistic-lot-meshes-design.html#sec-compact-encoding)):

| Offset | Bytes | Field                                   |
| ------ | ----- | --------------------------------------- |
| 0      | 4     | magic `SFMT`                            |
| 4      | 2     | version (`MESH_TILE_VERSION`, 2)        |
| 6      | 1     | z                                       |
| 7      | 1     | part count (at most 255)                |
| 8      | 4     | x                                       |
| 12     | 4     | y                                       |
| 16     | 4     | extent                                  |
| 20     |       | the part headers, then the parts' bytes |

**A part header** is 32 bytes: uint32 lot count, vertex count, index count, then the byte lengths of the lot table, the x stream, the y stream, the z stream and the index stream. Every part header comes before the first part's sections, which follow in part order with no padding, each part in this order:

- **Lot table**: UTF-8 JSON, a row a lot, in vertex order: `[key, parcelId, cx, cy, heightM, hs, boxes, pieces]`. `boxes` is `[heightM, baseM]` for every box of the lot's pieces; `heightM` the tallest top; `cx`, `cy` the mean of the boxes' centres in tile coordinates (two decimals); `pieces` is `[firstVertex, vertexCount, groundM, groundMinM]` for each piece, the range of the part's vertices that piece owns. The pieces, in table order, cover the part's vertices from 0 with no gap or overlap; a vertex's lot is its piece's lot, so the tile stores none.
- **x, y and z**: one stream each, a LEB128 varint per vertex of the zig-zag of its difference from the vertex before (the first from 0). x and y are int16 grid steps from the tile's origin; z is uint16 decimetres.
- **Gradient**: one byte a vertex, so its length is the vertex count.
- **Indices**: a varint per index, again the zig-zag of the difference from the index before (the first from 0). Each triangle is wound so that cross(b − a, c − a) in the (x, y-south, z) frame points along the face's normal, as `extrudePolygon` winds them; the layer culls back faces.

A tile stores no normal and no per-vertex lot: the shader derives each face's normal ([mesh-lots.md](mesh-lots.md) "Lighting and parity") and the lot comes from the lot table.

**The decoded vertex** (`MESH_VERTEX_BYTES` 12) is the layer's own, so the worker uploads the bytes as they are: int16 x, int16 y, uint16 z, uint16 part-local lot, bytes 8 to 10 zero (the normal the layer no longer reads), uint8 gradient. The decoder builds it, and builds the index array: `Uint16Array` while the part's vertex count is at most 65,536, else `Uint32Array`.

**Version 1 and damaged tiles.** `decodeMeshTile` reads version 2 only. A tile of version 1, or one whose header, lengths, varints, ranges, lot table or piece ranges do not hold, throws a `MeshTileError` naming the part and section. The worker catches it and draws that tile from `buildings.pmtiles` (`source: 'mvt'`), as for any failed mesh tile. The decoder refuses a header that asks for more than the tile's own length can hold before it allocates.

**The weld** (`pipeline/lib/mesh-weld.ts`, `weldPiece`). Each piece is welded alone, so a shared corner never crosses pieces or lots. The piece's drawn triangles are the artifact's less its ground floors and less any triangle of zero 3D area; the zero-area ones are counted (`mesh_tiles.triangles_degenerate`). A corner is stored once for its position and gradient:

- A **wall** triangle keeps its own gradients, so a wall corner is keyed by (x, y, z, its gradient). A wall is what the tile shader calls one: the face's normal in metres, with x and y in grid steps times the metres a step spans in the piece's z15 tile (`tileUnitMetres`) and z in decimetres over 10, has |n.z| below `WALL_NORMAL_Z` (0.1) of its length. The weld also keeps the gradients of a face within 0.01 above that (`SHADER_WALL_MARGIN`), since the shader reads a float32 derivative and a face near the threshold may go either way there: kept gradients are right whichever way it goes.
- Any other face is **flat**, and the shader never reads a flat face's gradient. A flat corner takes the lowest gradient among the faces at its position that keep their own gradients (the walls and the near-wall faces the margin keeps), or 255 when none meets it, so a roof corner shares the vertex of the wall below it.
- Vertices are numbered by first use in the artifact's triangle order. Then each triangle is turned, winding kept, to the start whose three index differences cost the fewest varint bytes (ties to the smaller sum, then the earliest turn).

**The round trip** (`checkTilePieces`, `pieceRoundTrip`). `build` decodes every tile it encodes (the bytes before gzip, what the worker reads) and holds every piece in it to its artifact row. A decoded lot's pieces, in table order, are its key's rows in artifact order. For each piece the decoded triangles must equal the artifact's drawn triangles as a multiset of corner cycles (positions in global grid steps, winding kept, the start free), each corner with its gradient as the weld rule gives it, stated from the artifact's own corners and not from the weld's output. A piece whose triangles differ, a row the tile lacks and a decoded piece with no row are each `mesh_tiles.pieces.mismatched`; the first ten are named in the build's warnings. The check also counts decoded triangles whose normal from positions is more than 3° off the artifact's stored normal (`mesh_tiles.triangles.normal_differs`; a report, never a failure).

**Measuring.** `npx tsx scripts/mesh-tile-measure.ts <datasetDir> [--json]` reads `mesh-tiles.pmtiles` and prints a line a zoom (z14, then z15): tiles, triangles, vertices, stored bytes, the median, 90th percentile and largest stored tile, the stored bytes a triangle, and the time `decodeMeshTile` takes on an inflated tile (p50, p95, max). The section figures in brackets (`lots`, `x`, `y`, `z`, `gradient`, `indices`) are bytes a triangle of each section's bytes over all the tiles' parts, joined and gzipped alone at level 9 for each tile. They are not the tile's own bytes: gzip spends its fixed cost again on each section, so the sections do not sum to the tile's figure. Read the whole-tile figure for what the archive costs, and the sections for where it goes. A report, never a gate; exit 2 when the archive is missing or cannot be read, and a version 1 archive is named as one. The live figures are under "Live build" below.

## What the tile drops and the gradient

**Ground floors.** A triangle whose three corners are at z 0 and whose normal points straight down (`isGroundFloor`) is not written, and the vertices only it used go with it. Nothing sees under a building standing on the ground, and the client's extrusion draws no floor. A floor above z 0 (a box over another, a lot on a slope with a base) is kept, since it can be seen from below. `prism_triangles_no_ground` is today's prisms less their ground floors: what the old drawing costs, to compare with `mesh_tiles.triangles_no_ground`.

**Gradient.** A wall vertex takes fill-extrusion's value (`wallGradient`): ((z − bottom) / (top − bottom) + bottom) × √(top / 150), clamped to 0 to 1 and scaled to 255, with the bottom and top of the slab the wall belongs to in place of a box's base and top. Where a wall is one box's, which is almost every wall, it is today's value exactly. Roofs and undersides are 255. A prisms piece uses its own box's range. The tile shader reads a face's gradient only where it finds a wall (|n.z| below `WALL_NORMAL_Z`; a test pins that), so the weld may change a flat face's gradient and does: see the weld above.

## Counts and V43

`solids` prints one line a count, in key order, then up to 20 lines `repaired with a hole: <bid> lot <parcel id or none> hole <square steps> step²`, most added area first, then `building-solids <bytes> B (<file> <bytes>, …), <seconds> s` and `wrote the building-solids entry of <lock>`:

- `solids.buildings`, `solids.buildings.prisms`, `solids.buildings.parts`
- `solids.pieces`, `solids.pieces.dropped` (the collapsed ones), `solids.pieces.lot_missing` (non-zero stops the command), `solids.rings.cleaned` (rings a fold-back was taken off), `solids.rings.repaired` (rings that crossed themselves, repaired), `solids.rings.crossed_kept` (crossed polygons the repair kept as they were), `solids.rings.repaired_holed` (repaired polygons whose repair added hole area)
- `solids.rings.simplified`, `solids.rings.simplify_kept`, `solids.corners.before`, `solids.corners.after`, `solids.pieces.simplify_rung.full`, `.one`, `.none` (see Simplified outlines)
- `solids.pieces.fallback.<reason>` for each of `PIECE_FALLBACKS`, `solids.pieces.fallback_simplified` (fallback pieces drawn from the full rung's simplified outlines) and `solids.pieces.hole_filled` (pieces that kept a mesh whose small holes were filled)
- `solids.triangles.pieces` (what the pieces keep), `solids.triangles.prisms` (the prisms of the same boxes), `solids.triangles.max_piece`

`build` reads the artifact back and adds, to `report.json` and the quality report's counts:

- `solids.buildings*` and `solids.pieces` again; `solids.pieces.fallback` (every piece with a reason, collapsed ones included), `solids.pieces.fallback.<reason>`, `solids.pieces.outside` (pieces with an outside corner), `solids.pieces.open`, `solids.pieces.over_cap` (pieces that kept their mesh and are open or over `pieceTriangleCap`), `solids.pieces.fallback_open`, `solids.pieces.fallback_over_cap` (fallback pieces whose prisms are, drawn from the simplified outlines or the piece's own boxes)
- `solids.buildings.no_pieces` (buildings with a render piece and no piece with a mesh), `solids.audit.missing` (render buildings the artifact lacks), `mesh_tiles.pieces.collapsed`
- `mesh_tiles.z14`, `mesh_tiles.z15`, `mesh_tiles.triangles_no_ground` (the z15 tiles' triangles, so each piece once), `mesh_tiles.vertices` (the z15 tiles' welded vertices), `mesh_tiles.parts_32bit` (z15 parts with more than `MAX_PART_VERTICES` vertices), `mesh_tiles.pieces.mismatched` (see The round trip), `mesh_tiles.pieces.emptied` (pieces that kept a mesh and have no triangle left after the drops; such a piece goes in no tile), `mesh_tiles.triangles_degenerate` (zero-area triangles the weld drops, over every piece that kept a mesh), `mesh_tiles.triangles.normal_differs` (z15 triangles whose normal from positions is more than 3° off the artifact's), `mesh_tiles.prism_triangles_no_ground`, `mesh_tiles.over_cap` (tiles over `meshTileMaxBytes`, 8 MiB, 8,388,608 B; the largest tile on the live build is 1,571,887 B, about a fifth of it, see "Live build"), `mesh_tiles.max_overhang` (the largest `pieceOverhang`, grid steps) and `mesh_tiles.over_overhang` (pieces past `MESH_TILE_OVERHANG`); on live builds also `mesh_tiles.bytes`, `mesh_tiles.max_bytes_z14` and `mesh_tiles.max_bytes_z15`
- `mesh_tiles.skipped` 1 when `build --skip-tiles` ran with the artifact present

Without the artifact `build` writes no mesh tiles, warns (`no building-solids artifact: mesh-tiles.pmtiles not written (run npm run pipeline -- solids)`), and the manifest has no `meshTiles`; the page then draws from `buildings.pmtiles` as before.

**V43** "solids and mesh tiles" (`checkV43`): `mesh tiles skipped` OK under `mesh_tiles.skipped`; `no solids artifact` OK without `solids.buildings`. Otherwise it passes iff `solids.buildings.no_pieces`, `solids.audit.missing`, `solids.pieces.open`, `solids.pieces.outside` and `solids.pieces.over_cap` and `mesh_tiles.over_overhang` are 0, `mesh_tiles.pieces.mismatched` and `mesh_tiles.pieces.emptied` are 0 and, unless tiles were skipped, `mesh_tiles.over_cap` is 0. A fallback piece's prisms open or over the cap (`solids.pieces.fallback_open`, `solids.pieces.fallback_over_cap`) do not fail it: they are prisms, as the map drew before mesh tiles, from the piece's simplified outlines or its own boxes. The detail ends with the counts `buildings prisms/parts`, `pieces`, `fallback` (not counting collapsed) with `(open <n>, over the cap <n>)`, `collapsed`, `vertices <n>, 32-bit parts <n>, degenerate <n>, normals off <n>` (`mesh_tiles.vertices`, `.parts_32bit`, `.triangles_degenerate`, `.triangles.normal_differs`, none a failure) and `triangles <mesh> of <prisms>`: more mesh triangles than today's prisms is for a person to judge, never a failure.

The golden pins the decoded mesh tiles of the mini fixture (`pipeline/test/fixtures/mini/golden/mesh-tiles.decoded.json`, `formatMeshTilesDump`).

## Live build

The live build, 2026-12-20, on one machine (Apple M5 Pro): dataset `2026-12-20-ebbec61e`, from the `building-solids` artifact locked in `039d6049`. The counts are from `solids`' output and `report.json`, which agree. The figures in brackets are the build before it (`2026-12-20-a46b6e93`, the first with version 2 tiles), whose fallback pieces drew the prisms of their unsimplified boxes under a 16,384-triangle cap.

**`solids`.** 391.53 s wall (the step printed 390.5 s), peak memory 7,496,335,360 B. The artifact is 240,329,894 B: `buildings.parquet` 127,389,441, `pieces.parquet` 112,939,576 and `inputs.json` 877.

- 162,732 buildings: 162,533 of prisms and 199 of parts. 371,389 pieces, 830 of them dropped as collapsed.
- Fallbacks by reason: collapsed 830, open 360, coverage 83, triangles 0 (1), mesher 0, outside 0; no lot is missing. 317 of the 360 open pieces draw the prisms of their full rung's outlines (`solids.pieces.fallback_simplified`); the other 43 went down the ladder for coverage first, or their outlines did not change, and draw their own boxes. In `report.json` 1,273 pieces carry a reason, collapsed ones included; 443 (444) are not collapsed. `open 360` is the reason the mesher's solid was refused; V43's `open 67` (85) counts the fallback prisms that are themselves open, a different thing.
- Outlines: 229,276 rings simplified, 49,902 chains kept. Corners 5,564,624 before, 3,780,092 after. Rungs: 328,656 (328,655) pieces full, 15,895 at one step, 25,565 unsimplified.
- Rings: 3,080 cleaned, 4,831 repaired, 76 crossed polygons kept, 352 repaired polygons whose repair added hole area (a diagnostic that feeds no check; the 449 on `a46b6e93` counted a courtyard the repair re-cut as wholly added, so the two are not comparable). The most added area is 198.5 step².
- Triangles: 12,319,422 (12,610,254) in the pieces against 20,043,760 in their prisms; the largest piece has 50,624 (108,834, a fallback's raw prisms).
- Building `a7f4dc7e` on lot 3722367 is now its mesh, 20,848 triangles, where it drew 108,834 prism triangles over the cap; its wall triangles go from 56,394 to 11,620. Building `da94f5e9` on lot 3719018, an open fallback, draws 6,746 triangles from its simplified outlines where it drew 15,982, wall triangles 8,396 to 3,410; the median wall triangle's plan width goes from 0.24 m (a LiDAR step) to 0.47 m on both.

**`build`.** 433.03 s wall, peak memory 11,294,801,920 B. 41 invariants OK, 0 failed, V43 included: `mismatched` 0, `emptied` 0, no stale-solids warning. V43's detail: `pieces 371389, fallback 443 (open 67, over the cap 0), collapsed 830; vertices 7381133, 32-bit parts 0, degenerate 1284, normals off 3198; triangles 10551376 of 17913162`.

**Mesh tiles.** 52 z14 tiles and 167 z15 tiles. The archive is 54,638,495 B (55,376,714); version 1 on `bf9d266b` was 270,950,530 B, and 377,056,362 B on `2026-12-20-68068ae9`, before outline simplification.

|                 | z14                     | z15                     | version 1 z14 | version 1 z15 |
| --------------- | ----------------------- | ----------------------- | ------------- | ------------- |
| tiles           | 52                      | 167                     | 52            | 167           |
| stored bytes    | 27,248,138 (27,622,886) | 27,389,445 (27,752,913) |               |               |
| median tile     | 380,865 (381,369)       | 166,138 (166,198)       | 1,999,395     | 787,509       |
| 90th percentile | 1,302,648 (1,319,898)   | 338,522 (339,039)       |               |               |
| largest tile    | 1,571,887 (1,584,176)   | 556,665 (585,229)       | 7,595,424     | 2,986,142     |

- Triangles drawn: 10,551,376 (10,841,657) (`triangles_no_ground`), against 17,913,162 for the prisms without their ground floors. Today's `buildings.pmtiles` draws about 11.5 million at z15: measured on 2026-12-19 on dataset `2026-12-04-fd00b53d` by decoding its z15 tiles and extruding them as the worker does (a scratch investigation; that file has not changed since, its bytes being equal on every build of this branch).
- Welded vertices: 7,381,133 (7,516,586), 0.6995 a triangle. No part has more than 65,536. 1,284 zero-area triangles dropped; 3,198 triangles have a normal more than 3° off the artifact's.
- Largest overhang 879 steps (bound 2,048); no tile over the cap, no piece past the overhang bound.
- Bytes a triangle at z15 are 2.60 (2.56; z14 2.58): lot table 0.69, x 0.42, y 0.40, z 0.18, gradient 0.12, indices 0.73. Vertex sections together are 1.12 (1.09). The fallbacks' simplified outlines cut triangles more than bytes, so bytes a triangle rose a little while the archive shrank.

**Decode.** `npx tsx scripts/mesh-tile-measure.ts pipeline/out/2026-12-20-ebbec61e`, 2026-12-20 01:32 PST, Apple M5 Pro, load average 2.29 / 4.53 / 3.89 just after the build: rough, the machine was not quiet. Its output:

```
z14 tiles=52 triangles=10551376 vertices=7381133 stored=27248138 median=380865 p90=1302648 max=1571887 bytes/triangle=2.58 (lots=0.69 x=0.42 y=0.40 z=0.17 gradient=0.11 indices=0.73) decode p50=8.53ms p95=28.24ms max=33.39ms
z15 tiles=167 triangles=10551376 vertices=7381133 stored=27389445 median=166138 p90=338522 max=556665 bytes/triangle=2.60 (lots=0.69 x=0.42 y=0.40 z=0.18 gradient=0.12 indices=0.73) decode p50=3.99ms p95=8.78ms max=10.20ms
```

The page's decode, which adds the vertex build, is in [map-perf.md](map-perf.md) (measured on `ebbec61e`).

**Model.** The model did not move against main's published `2026-12-04-fd00b53d`: every decoded dump, `projects.json`, `calibration.json`, `car-zones.json` and the `buildings.pmtiles` bytes are equal; only the deflated sizes of `options`, `policy` and `scenario` differ.

## Tuning loop

1. `npm run pipeline -- boxes` if the boxes changed; commit the lock.
2. Edit `SOLIDS` (`simplifySteps` among them) or the solids code. Commit it: the code hash of an uncommitted tree is not the committed one.
3. `npm run pipeline -- solids`. The `building-solids` entry in `sources.lock.json` changes; read the fallback shares, `solids.triangles.pieces` against `solids.triangles.prisms`, and `solids.corners.after` against `solids.corners.before` with `solids.rings.simplify_kept`. A larger `simplifySteps` makes coarser walls and fewer triangles, and sends more pieces down the coverage ladder (`solids.pieces.simplify_rung.*`).
4. Commit the lock.
5. `npm run pipeline -- build`; every invariant must pass, V43 included. Review the tiles in the page against the before shots (`scripts/building-review.ts`).
6. `npm run pipeline -- upload <v>`, then `npm run signoff`.

The mini fixture is regenerated in the order `make-fixture.ts` (only when raw files change), `boxes --fixture`, `solids --fixture`, `fixture --update-golden` ([pipeline.md](pipeline.md) "Fixture"; `pipeline/test/fixtures/mini/README.md`).
