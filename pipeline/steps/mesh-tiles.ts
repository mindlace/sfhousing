// The building mesh tiles of `build`: the locked building-solids artifact, checked against the
// build's own render pieces, packed into z14 and z15 tiles (src/lib/data/mesh-tile.ts) and written
// as mesh-tiles.pmtiles. A piece is stored whole in the z15 tile holding its centre, and a z14 tile
// holds exactly its four z15 tiles' pieces. Ground floors are dropped: nothing sees under a
// building standing on the ground, and today's extrusion draws none.
import { gzipSync } from 'node:zlib';
import { join } from 'node:path';
import { PMTiles, tileIdToZxy } from 'pmtiles';
import {
  DEFAULT_HEIGHT_M,
  GRID_EXTENT,
  MAX_LOTS_PER_PART,
  MESH_TILE_OVERHANG,
  MESH_VERTEX_BYTES,
  MeshTileError,
  decodeMeshTile,
  encodeMeshTile,
  int16Coordinate,
  meshTileExtent,
  type MeshTile,
  type MeshTileLot,
  type MeshTilePart,
  type MeshTilePiece
} from '../../src/lib/data/mesh-tile';
import { isGroundFloor, solidEdgeUse, type SolidMesh } from '../../src/lib/solids/piece';
import { BBOX, type InvariantProfile } from '../config';
import { SOLIDS } from '../solids-config';
import { BuildError } from '../lib/build-error';
import type { Duck } from '../lib/duck';
import { NodeFileSource } from '../lib/pmtiles-file';
import { writePmtiles, type PmtilesTile } from '../lib/pmtiles-write';
import { PIECE_FALLBACKS, type PieceBox, type PieceFallback } from '../lib/solids/assemble';
import { solidFromBlobs } from '../lib/solids/blob';
import { SOLIDS_ID } from '../lib/solids/artifact';

export const MESH_TILES_PMTILES = 'mesh-tiles.pmtiles';
export const MESH_TILES_DUMP = 'mesh-tiles.decoded.json';

const HINT = 'run npm run pipeline -- solids';
const GZIP_LEVEL = 9;

/** What writeMeshTiles did: whether the archive was written, its counts and the build's warnings. */
export interface MeshTilesResult {
  written: boolean;
  counts: Record<string, number>;
  warnings: string[];
}

/** One row of the artifact's pieces.parquet, its blobs read back into a mesh. */
export interface ArtifactPieceRow {
  parcelId: string | null;
  bid: string;
  ordinal: number;
  method: 'prisms' | 'parts';
  fallback: PieceFallback | null;
  hs: number | null;
  groundM: number | null;
  groundMinM: number | null;
  boxes: PieceBox[];
  centreX: number;
  centreY: number;
  /** The z15 tile holding the piece's centre. */
  tileX: number;
  tileY: number;
  openEdges: number;
  outsideVertices: number;
  triangles: number;
  prismTriangles: number;
  /** The prisms' triangles less their ground floors: today's extrusion's count. */
  prismTrianglesNoGround: number;
  /** Empty for a `collapsed` piece. */
  mesh: SolidMesh;
}

const q = (s: string): string => `'${s.replaceAll("'", "''")}'`;
const pieceName = (bid: string, parcelId: string | null): string => `${bid}|${parcelId ?? '~'}`;
const lotKeyOf = (p: ArtifactPieceRow): string => p.parcelId ?? `~${p.bid}/${p.ordinal}`;

/** A mesh without its ground floors: the vertices kept (in order) and the triangles on them. */
interface Trimmed {
  vertices: Uint32Array;
  indices: Uint32Array;
}

function trimGroundFloors(m: SolidMesh): Trimmed {
  const kept: number[] = [];
  for (let t = 0; t < m.indices.length; t += 3)
    if (!isGroundFloor(m, t)) kept.push(m.indices[t], m.indices[t + 1], m.indices[t + 2]);
  const used = new Uint8Array(m.x.length);
  for (const v of kept) used[v] = 1;
  const remap = new Int32Array(m.x.length).fill(-1);
  const vertices: number[] = [];
  for (let v = 0; v < m.x.length; v++)
    if (used[v]) {
      remap[v] = vertices.length;
      vertices.push(v);
    }
  return {
    vertices: Uint32Array.from(vertices),
    indices: Uint32Array.from(kept, (v) => remap[v])
  };
}

/**
 * How far the piece's drawn vertices (its ground floors dropped) reach past the 0..extent box of
 * the z15 tile holding its centre, in grid steps, each coordinate rounded as it is packed; 0
 * inside. A z14 tile's box holds its z15 tiles', so this bounds the piece's reach there too.
 */
export function pieceOverhang(p: ArtifactPieceRow): number {
  const trimmed = trimGroundFloors(p.mesh);
  const [originX, originY] = [p.tileX * GRID_EXTENT, p.tileY * GRID_EXTENT];
  let reach = 0;
  for (const v of trimmed.vertices) {
    const x = Math.round(p.mesh.x[v] - originX);
    const y = Math.round(p.mesh.y[v] - originY);
    reach = Math.max(reach, -x, x - GRID_EXTENT, -y, y - GRID_EXTENT);
  }
  return reach;
}

interface TileLotPieces {
  key: string;
  parcelId: string | null;
  pieces: number[];
}

/** One tile of `pieces` (indices into the artifact order, ascending). */
function buildTile(
  z: number,
  x: number,
  y: number,
  members: number[],
  pieces: ArtifactPieceRow[],
  trimmed: (i: number) => Trimmed,
  maxLotsPerPart: number
): MeshTile {
  const extent = meshTileExtent(z);
  const [originX, originY] = [x * extent, y * extent];
  const lots = new Map<string, TileLotPieces>();
  for (const i of members) {
    const key = lotKeyOf(pieces[i]);
    const lot = lots.get(key);
    if (lot) lot.pieces.push(i);
    else lots.set(key, { key, parcelId: pieces[i].parcelId, pieces: [i] });
  }
  const ordered = [...lots.values()];
  const parts: MeshTilePart[] = [];
  for (let at = 0; at < ordered.length; at += maxLotsPerPart)
    parts.push(
      buildPart(ordered.slice(at, at + maxLotsPerPart), pieces, trimmed, originX, originY)
    );
  return { z, x, y, extent, parts };
}

function buildPart(
  lots: TileLotPieces[],
  pieces: ArtifactPieceRow[],
  trimmed: (i: number) => Trimmed,
  originX: number,
  originY: number
): MeshTilePart {
  let vertexCount = 0;
  let indexCount = 0;
  for (const lot of lots)
    for (const i of lot.pieces) {
      vertexCount += trimmed(i).vertices.length;
      indexCount += trimmed(i).indices.length;
    }
  const vertices = new Uint8Array(vertexCount * MESH_VERTEX_BYTES);
  const view = new DataView(vertices.buffer);
  // the codec's widths: 16-bit while the largest index (count - 1) fits
  const indices = vertexCount <= 65_536 ? new Uint16Array(indexCount) : new Uint32Array(indexCount);
  let nextVertex = 0;
  let nextIndex = 0;
  const tableLots: MeshTileLot[] = lots.map((lot, lotIndex) => {
    const tilePieces: MeshTilePiece[] = [];
    const boxes: [number, number][] = [];
    let heightM = 0;
    let hs: number | null = null;
    let [sumX, sumY] = [0, 0];
    for (const i of lot.pieces) {
      const p = pieces[i];
      const t = trimmed(i);
      const firstVertex = nextVertex;
      try {
        for (const v of t.vertices) {
          const at = nextVertex * MESH_VERTEX_BYTES;
          view.setInt16(at, int16Coordinate(lot.key, p.mesh.x[v] - originX), true);
          view.setInt16(at + 2, int16Coordinate(lot.key, p.mesh.y[v] - originY), true);
          view.setUint16(at + 4, p.mesh.zDm[v], true);
          view.setUint16(at + 6, lotIndex, true);
          view.setInt8(at + 8, p.mesh.normals[3 * v]);
          view.setInt8(at + 9, p.mesh.normals[3 * v + 1]);
          view.setInt8(at + 10, p.mesh.normals[3 * v + 2]);
          view.setUint8(at + 11, p.mesh.gradient[v]);
          nextVertex++;
        }
      } catch (error) {
        if (!(error instanceof MeshTileError)) throw error;
        throw new BuildError(
          `${SOLIDS_ID} piece ${pieceName(p.bid, p.parcelId)}: ${error.message}`
        );
      }
      for (const v of t.indices) indices[nextIndex++] = firstVertex + v;
      tilePieces.push({
        firstVertex,
        vertexCount: nextVertex - firstVertex,
        groundM: p.groundM,
        groundMinM: p.groundMinM
      });
      if (hs === null) hs = p.hs;
      for (const b of p.boxes) {
        heightM = Math.max(heightM, b.heightM);
        boxes.push([b.heightM, b.baseM]);
        sumX += b.cx - originX;
        sumY += b.cy - originY;
      }
    }
    return {
      key: lot.key,
      parcelId: lot.parcelId,
      cx: boxes.length ? sumX / boxes.length : 0,
      cy: boxes.length ? sumY / boxes.length : 0,
      heightM,
      hs,
      boxes,
      pieces: tilePieces
    };
  });
  return { vertices, indices, lots: tableLots };
}

/**
 * The tiles of `pieces` (in artifact order): each z15 tile its pieces, each z14 tile its four z15
 * tiles' pieces back in artifact order; lots keyed by parcel id, else `~<bid>/<ordinal>`, cut into
 * parts of at most `maxLotsPerPart` lots, never splitting a lot. Ordered z, x, y. Throws a
 * BuildError naming the piece when a vertex is beyond int16 of its tile.
 */
export function meshTilesFromPieces(
  pieces: ArtifactPieceRow[],
  maxLotsPerPart: number = MAX_LOTS_PER_PART
): MeshTile[] {
  const cache = new Map<number, Trimmed>();
  const trimmed = (i: number): Trimmed => {
    let t = cache.get(i);
    if (!t) {
      t = trimGroundFloors(pieces[i].mesh);
      cache.set(i, t);
    }
    return t;
  };
  const byTile = new Map<string, { z: number; x: number; y: number; members: number[] }>();
  const add = (z: number, x: number, y: number, i: number): void => {
    const key = `${z}/${x}/${y}`;
    const tile = byTile.get(key);
    if (tile) tile.members.push(i);
    else byTile.set(key, { z, x, y, members: [i] });
  };
  pieces.forEach((p, i) => {
    // a collapsed piece has nothing to draw: no tile, and no lot entry from it
    if (p.fallback === 'collapsed') return;
    add(15, p.tileX, p.tileY, i);
    add(14, Math.floor(p.tileX / 2), Math.floor(p.tileY / 2), i);
  });
  return [...byTile.values()]
    .sort((a, b) => a.z - b.z || a.x - b.x || a.y - b.y)
    .map((t) => buildTile(t.z, t.x, t.y, t.members, pieces, trimmed, maxLotsPerPart));
}

/**
 * null when every artifact piece's boxes (k, height, base) and hs are the build's render pieces
 * grouped by (bid, parcel id), a missing height read as DEFAULT_HEIGHT_M and a missing base as 0
 * as the artifact stores them, and the two key sets are the same; else the first difference,
 * naming the piece and ending `run npm run pipeline -- solids`.
 */
export async function solidsContentProblem(db: Duck, piecesFile: string): Promise<string | null> {
  const [row] = await db.all<{
    bid: string;
    parcel_id: string | null;
    in_artifact: boolean;
    in_render: boolean;
  }>(`
    WITH render AS (
      SELECT bid, parcel_id,
             list({'k': k::INTEGER, 'h': coalesce(height_m, ${DEFAULT_HEIGHT_M})::DOUBLE,
                   'b': coalesce(base_m, 0)::DOUBLE} ORDER BY k) AS boxes,
             (list(hs::INTEGER ORDER BY k))[1] AS hs
      FROM render_pieces GROUP BY bid, parcel_id),
    artifact AS (
      SELECT bid, parcel_id,
             list_transform(boxes, b -> {'k': b.k::INTEGER, 'h': b.height_m::DOUBLE,
                                          'b': b.base_m::DOUBLE}) AS boxes,
             hs::INTEGER AS hs
      FROM read_parquet(${q(piecesFile)}))
    SELECT coalesce(a.bid, r.bid) AS bid, coalesce(a.parcel_id, r.parcel_id) AS parcel_id,
           a.bid IS NOT NULL AS in_artifact, r.bid IS NOT NULL AS in_render
    FROM artifact a FULL OUTER JOIN render r
      ON a.bid = r.bid AND a.parcel_id IS NOT DISTINCT FROM r.parcel_id
    WHERE a.bid IS NULL OR r.bid IS NULL
       OR a.boxes IS DISTINCT FROM r.boxes OR a.hs IS DISTINCT FROM r.hs
    ORDER BY parcel_id NULLS LAST, bid
    LIMIT 1`);
  if (!row) return null;
  const why = !row.in_render
    ? 'the build has no render piece for it'
    : !row.in_artifact
      ? 'the build has a render piece the artifact lacks'
      : 'its boxes or hs differ from the build render pieces';
  return `${SOLIDS_ID} piece ${pieceName(row.bid, row.parcel_id)}: ${why}: ${HINT}`;
}

async function countOf(db: Duck, sql: string): Promise<number> {
  const [r] = await db.all<{ n: number }>(sql);
  return Number(r.n);
}

/** The artifact's counts that need no blobs. */
async function solidsCounts(
  db: Duck,
  files: { buildings: string; pieces: string }
): Promise<Record<string, number>> {
  const buildings = `read_parquet(${q(files.buildings)})`;
  const pieces = `read_parquet(${q(files.pieces)})`;
  const counts: Record<string, number> = {
    'solids.buildings': await countOf(db, `SELECT count(*) AS n FROM ${buildings}`),
    'solids.buildings.prisms': await countOf(
      db,
      `SELECT count(*) AS n FROM ${buildings} WHERE method = 'prisms'`
    ),
    'solids.buildings.parts': await countOf(
      db,
      `SELECT count(*) AS n FROM ${buildings} WHERE method = 'parts'`
    ),
    'solids.pieces': await countOf(db, `SELECT count(*) AS n FROM ${pieces}`),
    'solids.pieces.fallback': await countOf(
      db,
      `SELECT count(*) AS n FROM ${pieces} WHERE fallback IS NOT NULL`
    ),
    'solids.pieces.outside': await countOf(
      db,
      `SELECT count(*) AS n FROM ${pieces} WHERE outside_vertices > 0`
    ),
    // buildings with a render piece and nothing to draw: every piece collapsed (or none at all)
    'solids.buildings.no_pieces': await countOf(
      db,
      `SELECT count(DISTINCT bid) AS n FROM render_pieces
       WHERE bid NOT IN (SELECT bid FROM ${pieces} WHERE fallback IS DISTINCT FROM 'collapsed')`
    ),
    'mesh_tiles.pieces.collapsed': await countOf(
      db,
      `SELECT count(*) AS n FROM ${pieces} WHERE fallback = 'collapsed'`
    ),
    'solids.audit.missing': await countOf(
      db,
      `SELECT count(DISTINCT bid) AS n FROM render_pieces
       WHERE bid NOT IN (SELECT bid FROM ${buildings})`
    )
  };
  for (const f of PIECE_FALLBACKS)
    counts[`solids.pieces.fallback.${f}`] = await countOf(
      db,
      `SELECT count(*) AS n FROM ${pieces} WHERE fallback = '${f}'`
    );
  return counts;
}

interface PieceRecord {
  parcel_id: string | null;
  bid: string;
  ordinal: number;
  method: 'prisms' | 'parts';
  fallback: PieceFallback | null;
  hs: number | null;
  ground_m: number | null;
  ground_min_m: number | null;
  boxes: { k: number; height_m: number; base_m: number; cx: number; cy: number }[];
  centre_x: number;
  centre_y: number;
  tile_x: number;
  tile_y: number;
  open_edges: number;
  outside_vertices: number;
  triangles: number;
  prism_triangles: number;
  prism_triangles_no_ground: number;
  vertices: Uint8Array;
  indices: Uint8Array;
}

function pieceOf(r: PieceRecord): ArtifactPieceRow {
  return {
    parcelId: r.parcel_id,
    bid: r.bid,
    ordinal: r.ordinal,
    method: r.method,
    fallback: r.fallback,
    hs: r.hs,
    groundM: r.ground_m,
    groundMinM: r.ground_min_m,
    boxes: r.boxes.map((b) => ({
      k: b.k,
      heightM: b.height_m,
      baseM: b.base_m,
      cx: b.cx,
      cy: b.cy
    })),
    centreX: r.centre_x,
    centreY: r.centre_y,
    tileX: r.tile_x,
    tileY: r.tile_y,
    openEdges: r.open_edges,
    outsideVertices: r.outside_vertices,
    triangles: r.triangles,
    prismTriangles: r.prism_triangles,
    prismTrianglesNoGround: r.prism_triangles_no_ground,
    mesh: solidFromBlobs(r.vertices, r.indices)
  };
}

/**
 * Adds one piece to the counts of open pieces and pieces over the triangle cap: a piece that kept
 * its mesh to `solids.pieces.open` and `solids.pieces.over_cap` (V43 fails on either), a fallback
 * piece, whose prisms are today's drawing, to `solids.pieces.fallback_open` and
 * `solids.pieces.fallback_over_cap` (quoted, never a failure). The checks themselves are what send
 * a piece to its prisms, so its own prisms are not held to them.
 */
export function countPieceFlaws(
  counts: Record<string, number>,
  p: Pick<ArtifactPieceRow, 'fallback' | 'mesh'>
): void {
  const prefix = p.fallback === null ? 'solids.pieces.' : 'solids.pieces.fallback_';
  if (solidEdgeUse(p.mesh).open > 0) counts[`${prefix}open`]++;
  if (p.mesh.indices.length / 3 > SOLIDS.pieceTriangleCap) counts[`${prefix}over_cap`]++;
}

/**
 * With the artifact's files: check it against render_pieces (a difference is a BuildError), pack
 * its pieces into z14 and z15 tiles one z14 tile at a time, gzip each and write
 * MESH_TILES_PMTILES into outDir; returns the counts, and a warning when the artifact has no piece
 * to draw (so the manifest has no meshTiles). Without the artifact nothing is written.
 */
export async function writeMeshTiles(a: {
  db: Duck;
  files: { buildings: string; pieces: string } | null;
  outDir: string;
  profile: InvariantProfile;
  fixture: boolean;
}): Promise<MeshTilesResult> {
  const { db, files } = a;
  if (!files) return { written: false, counts: {}, warnings: [] };
  const problem = await solidsContentProblem(db, files.pieces);
  if (problem) throw new BuildError(problem);
  const counts = await solidsCounts(db, files);
  counts['solids.pieces.open'] = 0;
  counts['solids.pieces.over_cap'] = 0;
  counts['solids.pieces.fallback_open'] = 0;
  counts['solids.pieces.fallback_over_cap'] = 0;
  const pieces = `read_parquet(${q(files.pieces)}, file_row_number = true)`;
  const parents = await db.all<{ x: number; y: number }>(
    `SELECT DISTINCT tile_x // 2 AS x, tile_y // 2 AS y FROM ${pieces} ORDER BY x, y`
  );
  const tiles: PmtilesTile[] = [];
  const tileCount = { 14: 0, 15: 0 };
  const maxBytes = { 14: 0, 15: 0 };
  let triangles = 0;
  let overCap = 0;
  let maxOverhang = 0;
  let overOverhang = 0;
  for (const parent of parents) {
    const records = await db.all<PieceRecord>(
      `SELECT * EXCLUDE (file_row_number) FROM ${pieces}
       WHERE tile_x // 2 = ${parent.x} AND tile_y // 2 = ${parent.y}
       ORDER BY file_row_number`
    );
    const rows = records.map(pieceOf);
    for (const p of rows) {
      countPieceFlaws(counts, p);
      if (p.fallback === 'collapsed') continue;
      const reach = pieceOverhang(p);
      maxOverhang = Math.max(maxOverhang, reach);
      if (reach > MESH_TILE_OVERHANG) overOverhang++;
    }
    for (const tile of meshTilesFromPieces(rows)) {
      const data = new Uint8Array(gzipSync(encodeMeshTile(tile), { level: GZIP_LEVEL }));
      const z = tile.z as 14 | 15;
      tileCount[z]++;
      maxBytes[z] = Math.max(maxBytes[z], data.length);
      if (data.length > a.profile.meshTileMaxBytes) overCap++;
      if (z === 15) for (const part of tile.parts) triangles += part.indices.length / 3;
      tiles.push({ z: tile.z, x: tile.x, y: tile.y, data });
    }
  }
  counts['mesh_tiles.z14'] = tileCount[14];
  counts['mesh_tiles.z15'] = tileCount[15];
  counts['mesh_tiles.triangles_no_ground'] = triangles;
  // today's prisms less their ground floors, measured by the solids step where the rings are
  counts['mesh_tiles.prism_triangles_no_ground'] = await countOf(
    db,
    `SELECT coalesce(sum(prism_triangles_no_ground), 0)::BIGINT AS n FROM ${pieces}`
  );
  counts['mesh_tiles.over_cap'] = overCap;
  // the map widens its culls by MESH_TILE_OVERHANG: V43 fails on a piece past it
  counts['mesh_tiles.max_overhang'] = maxOverhang;
  counts['mesh_tiles.over_overhang'] = overOverhang;
  if (tiles.length === 0) {
    const warning = `${SOLIDS_ID} artifact has no piece to draw: ${MESH_TILES_PMTILES} not written`;
    return { written: false, counts, warnings: [warning] };
  }
  const { bytes } = writePmtiles(join(a.outDir, MESH_TILES_PMTILES), tiles, {
    metadata: { format: 'sfh-mesh-tile', version: 1 },
    bounds: [BBOX.w, BBOX.s, BBOX.e, BBOX.n],
    center: [(BBOX.w + BBOX.e) / 2, (BBOX.s + BBOX.n) / 2, 14]
  });
  // gzip bytes vary by zlib build: live builds only, so the fixture report stays stable
  if (!a.fixture) {
    counts['mesh_tiles.bytes'] = bytes;
    counts['mesh_tiles.max_bytes_z14'] = maxBytes[14];
    counts['mesh_tiles.max_bytes_z15'] = maxBytes[15];
  }
  return { written: true, counts, warnings: [] };
}

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');

/** Every tile of a mesh tiles archive decoded, one JSON line a tile in tile id order. */
export async function formatMeshTilesDump(file: string): Promise<string> {
  const source = new NodeFileSource(file);
  const archive = new PMTiles(source);
  const header = await archive.getHeader();
  const entries = await archive.cache.getDirectory(
    source,
    header.rootDirectoryOffset,
    header.rootDirectoryLength,
    header
  );
  const lines: string[] = [];
  for (const entry of entries) {
    if (entry.runLength === 0) throw new Error(`${file}: a leaf directory, not written by build`);
    for (let id = entry.tileId; id < entry.tileId + entry.runLength; id++) {
      const [z, x, y] = tileIdToZxy(id);
      const got = await archive.getZxy(z, x, y);
      if (!got) throw new Error(`${file}: tile ${z}/${x}/${y} is listed but not read`);
      const tile = decodeMeshTile(new Uint8Array(got.data));
      lines.push(
        JSON.stringify({
          z: tile.z,
          x: tile.x,
          y: tile.y,
          extent: tile.extent,
          parts: tile.parts.map((p) => ({
            vertices: hex(p.vertices),
            indices: Array.from(p.indices),
            lots: p.lots
          }))
        })
      );
    }
  }
  return lines.join('\n') + '\n';
}
