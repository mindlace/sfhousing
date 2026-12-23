// The building mesh tiles of `build`: the locked building-solids artifact, checked against the
// build's own render pieces, packed into z14 and z15 tiles (src/lib/data/mesh-tile.ts) and written
// as mesh-tiles.pmtiles. A piece is stored whole in the z15 tile holding its centre, and a z14 tile
// holds exactly its four z15 tiles' pieces. A hand-made tower is in parts of its own at z15, plain
// and detailed, and plain among the rest at z14; z12 and z13 tiles hold only the lots with a tower,
// every building on them. Ground floors are dropped: nothing sees under a
// building standing on the ground, and today's extrusion draws none. Each piece's corners are
// welded (pipeline/lib/mesh-weld.ts), and every tile written is decoded again and held to the
// artifact by mesh-tile-checks.ts, which shares nothing with the packing here.
import { gzipSync } from 'node:zlib';
import { join } from 'node:path';
import { PMTiles } from 'pmtiles';
import {
  DEFAULT_HEIGHT_M,
  GRID_EXTENT,
  MAX_LOTS_PER_PART,
  MAX_PART_VERTICES,
  MESH_TILE_MAX_Z,
  MESH_TILE_MIN_Z,
  MESH_TILE_OVERHANG,
  MESH_TILE_VERSION,
  MESH_VERTEX_BYTES,
  MeshTileError,
  decodeMeshTile,
  encodeMeshTile,
  gridStepsPerUnit,
  int16Coordinate,
  meshTileExtent,
  type MeshTile,
  type MeshTileLot,
  type MeshTilePart,
  type MeshTilePiece,
  type TowerKind
} from '../../src/lib/data/mesh-tile';
import { lngLatToGrid, tileUnitMetres } from '../../src/lib/data/mesh-grid';
import { isGroundFloor, type SolidMesh } from '../../src/lib/solids/piece';
import { BBOX, type InvariantProfile } from '../config';
import { BuildError } from '../lib/build-error';
import type { Duck } from '../lib/duck';
import { NodeFileSource, archiveTiles } from '../lib/pmtiles-file';
import { writePmtiles, type PmtilesTile } from '../lib/pmtiles-write';
import {
  FIT_PIECE_FALLBACKS,
  PIECE_FALLBACKS,
  type PieceBox,
  type PieceFallback,
  type PieceMethod
} from '../lib/solids/assemble';
import { solidFromBlobs } from '../lib/solids/blob';
import { SOLIDS_ID } from '../lib/solids/artifact';
import { weldPiece, type WeldedPiece } from '../lib/mesh-weld';
import { triangleLimit } from '../lib/towers/check';
import {
  checkFarTiles,
  checkTilePieces,
  countDropped,
  countModelledFlaws,
  countPieceFlaws,
  keptNoLotPieces,
  pieceOverhang,
  piecesWithoutTile,
  towerLots,
  unpairedTowers,
  type OldBox
} from './mesh-tile-checks';
import { BUILDINGS_PMTILES, noLotPolygons, parcelIdsByTile } from './tiles';

export const MESH_TILES_PMTILES = 'mesh-tiles.pmtiles';
export const MESH_TILES_DUMP = 'mesh-tiles.decoded.json';

const HINT = 'run npm run pipeline -- solids';
const GZIP_LEVEL = 9;
/** Mismatched pieces named in the build's warnings; the rest are counted in one line. */
const MISMATCH_WARNINGS = 10;

/** What writeMeshTiles did: whether it wrote the archive, its counts and the build's warnings. */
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
  method: PieceMethod;
  /** A hand-made tower's piece; its mesh is empty on a lot, or off the lots, its model misses. */
  modelled: boolean;
  /** A building a drawn tower stands in for: the mesh is empty. */
  replaced: boolean;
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
  /** The mesh's, ground floors included: the plain shape's of a modelled piece. */
  triangles: number;
  /** The detailed shape's; null for a piece that is not modelled. */
  detailTriangles: number | null;
  prismTriangles: number;
  /** The prisms' triangles less their ground floors: today's extrusion's count. */
  prismTrianglesNoGround: number;
  /** Empty for a `collapsed` or `replaced` piece; a modelled piece's plain shape. */
  mesh: SolidMesh;
  /** A modelled piece's detailed shape; null for every other piece. */
  detailed: SolidMesh | null;
}

const q = (s: string): string => `'${s.replaceAll("'", "''")}'`;
const pieceName = (bid: string, parcelId: string | null): string => `${bid}|${parcelId ?? '~'}`;
const lotKeyOf = (p: ArtifactPieceRow): string => p.parcelId ?? `~${p.bid}/${p.ordinal}`;

/** The zooms whose tiles hold only the lots with a tower, nearest first. */
const FAR_ZOOMS = [13, 12] as const;
type FarZoom = (typeof FAR_ZOOMS)[number];
type TileZoom = FarZoom | 14 | 15;
const isFar = (z: number): z is FarZoom => z < MESH_TILE_MIN_Z;

// a mesh is welded once however many tiles hold it (its z15 and z14 parts); keyed by the row's
// mesh, so a block's welds go when its rows do
const flatWelds = new WeakMap<SolidMesh, WeldedPiece>();
const towerWelds = new WeakMap<SolidMesh, WeldedPiece>();
const farMeshes = new WeakMap<SolidMesh, Map<FarZoom, SolidMesh>>();

/** The metres a grid step a piece is welded at near: its z15 tile's, at z14 too. */
const weldUnitMetres = (p: ArtifactPieceRow): number => tileUnitMetres(15, p.tileY, GRID_EXTENT);

function weldedOf(mesh: SolidMesh, unitMetres: number, withNormals: boolean): WeldedPiece {
  const cache = withNormals ? towerWelds : flatWelds;
  let w = cache.get(mesh);
  if (!w) {
    // walls as the shader finds them: by the normals, else at the metres a unit of the mesh
    w = weldPiece(mesh, unitMetres, withNormals);
    cache.set(mesh, w);
  }
  return w;
}

/**
 * The mesh in a far tile's units: x and y divided by the zoom's grid steps a unit and rounded, the
 * ground floors gone first, since a sliver of one can turn over as it rounds.
 */
function farMesh(m: SolidMesh, z: FarZoom): SolidMesh {
  let byZoom = farMeshes.get(m);
  if (!byZoom) {
    byZoom = new Map();
    farMeshes.set(m, byZoom);
  }
  let far = byZoom.get(z);
  if (!far) {
    const steps = gridStepsPerUnit(z);
    const toUnits = (of: Int32Array): Int32Array => of.map((v) => Math.round(v / steps));
    const indices: number[] = [];
    for (let t = 0; t < m.indices.length; t += 3)
      if (!isGroundFloor(m, t)) indices.push(...m.indices.subarray(t, t + 3));
    far = { ...m, x: toUnits(m.x), y: toUnits(m.y), indices: Uint32Array.from(indices) };
    byZoom.set(z, far);
  }
  return far;
}

/** A piece as one kind of part of one zoom's tiles draws it. */
interface TileShape {
  /** What the part must hold, in the tile's units from the world's corner. */
  source: SolidMesh;
  /** The metres a unit it is welded at. */
  unitMetres: number;
  weld: WeldedPiece;
}

/**
 * The piece as the parts of `kind` at zoom `z` draw it, or null when they do not: a collapsed or a
 * replaced piece is in none, a tower's only in the towers' parts at z15, plain and detailed, and
 * in the ordinary ones, plain, below; nor is a mesh with no triangle left to draw.
 */
function shapeOf(
  p: ArtifactPieceRow,
  z: number,
  kind: TowerKind | undefined = undefined
): TileShape | null {
  if (p.replaced || p.fallback === 'collapsed') return null;
  if (kind ? !p.modelled || z !== MESH_TILE_MAX_Z : p.modelled && z === MESH_TILE_MAX_Z)
    return null;
  const near = kind === 'detailed' ? p.detailed : p.mesh;
  if (!near) return null;
  const source = isFar(z) ? farMesh(near, z) : near;
  const unitMetres = isFar(z)
    ? tileUnitMetres(z, p.tileY >> (MESH_TILE_MAX_Z - z), meshTileExtent(z))
    : weldUnitMetres(p);
  const weld = weldedOf(source, unitMetres, kind !== undefined);
  return weld.indices.length > 0 ? { source, unitMetres, weld } : null;
}

/** The kinds of part a zoom's tiles hold, a detailed part after the plain one it goes with. */
const kindsAt = (z: number): (TowerKind | undefined)[] =>
  z === MESH_TILE_MAX_Z ? [undefined, 'plain', 'detailed'] : [undefined];

/** Whether anything of the piece is drawn near: at z14 and z15. */
const drawn = (p: ArtifactPieceRow): boolean =>
  kindsAt(MESH_TILE_MAX_Z).some((kind) => shapeOf(p, MESH_TILE_MAX_Z, kind));

/** Every lot with a tower's piece or a building a tower stands in for, in order of its first. */
export function farLots(pieces: ArtifactPieceRow[]): Set<string> {
  const lots = new Set<string>();
  for (const p of pieces)
    if (p.parcelId !== null && (p.modelled || p.replaced)) lots.add(p.parcelId);
  return lots;
}

interface TileLotPieces {
  key: string;
  parcelId: string | null;
  /** Indices into the artifact order, ascending. */
  pieces: number[];
}

/**
 * The lots of one tile's members (indices into the artifact order, ascending): keyed by parcel id,
 * else `~<bid>/<ordinal>`, in order of their first piece, each lot's pieces in artifact order.
 */
function tileLots(members: number[], pieces: ArtifactPieceRow[]): TileLotPieces[] {
  const lots = new Map<string, TileLotPieces>();
  for (const i of members) {
    const key = lotKeyOf(pieces[i]);
    const lot = lots.get(key);
    if (lot) lot.pieces.push(i);
    else lots.set(key, { key, parcelId: pieces[i].parcelId, pieces: [i] });
  }
  return [...lots.values()];
}

/** Its x or y in the tile that holds the piece's centre at zoom `z`. */
const tileAt = (z15: number, z: number): number => z15 >> (MESH_TILE_MAX_Z - z);

/**
 * Whether the piece's boxes count in its lot's row: it is drawn near, or a tower is drawn for it.
 * A replaced building's boxes still say what stands on the lot.
 */
const countsInRow = (p: ArtifactPieceRow): boolean => p.modelled || p.replaced || drawn(p);

/** A lot as one part holds it: its row's pieces and the shapes the part draws. */
interface PartLot extends TileLotPieces {
  shapes: { piece: number; shape: TileShape }[];
}

/**
 * A lot's pieces in the tile (indices into the artifact order), and what each kind of part draws
 * of them.
 */
function partLot(
  lot: TileLotPieces,
  pieces: ArtifactPieceRow[],
  z: number,
  kind: TowerKind | undefined
): PartLot {
  const shapes = lot.pieces.flatMap((piece) => {
    const shape = shapeOf(pieces[piece], z, kind);
    return shape ? [{ piece, shape }] : [];
  });
  return { ...lot, shapes };
}

/**
 * What each kind of part of the tile holds, lot by lot. A tower's lot is in both of the towers'
 * kinds when either draws it, so a reader finds one row whichever it reads; a far tile names every
 * lot of `far` in it, drawn or not, so a reader can leave those out of the ordinary tile. The lots
 * `beside` it, of `far` too, have a polygon in the ordinary tile and may have no piece here: each
 * such lot has the whole lot's row and draws nothing.
 */
function lotsByKind(
  tile: Pick<MeshTile, 'z' | 'x' | 'y'>,
  pieces: ArtifactPieceRow[],
  far: ReadonlySet<string>,
  beside: ReadonlySet<string>
): PartLot[][] {
  const { z, x, y } = tile;
  const members: number[] = [];
  pieces.forEach((p, i) => {
    if (tileAt(p.tileX, z) !== x || tileAt(p.tileY, z) !== y || !countsInRow(p)) return;
    if (!isFar(z) || (p.parcelId !== null && far.has(p.parcelId))) members.push(i);
  });
  const lots = tileLots(members, pieces);
  const byKind = kindsAt(z).map((kind) => lots.map((lot) => partLot(lot, pieces, z, kind)));
  if (isFar(z)) {
    const held = new Set(lots.map((lot) => lot.key));
    const whole = pieces.flatMap((p, i) => {
      const isBeside = p.parcelId !== null && beside.has(p.parcelId) && !held.has(p.parcelId);
      return isBeside && countsInRow(p) ? [i] : [];
    });
    const rows = tileLots(whole, pieces).map((lot) => ({ ...lot, shapes: [] }));
    return byKind.map((own) => [...own, ...rows]);
  }
  const [ordinary, ...towers] = byKind;
  const isDrawn = (lot: PartLot): boolean => lot.shapes.length > 0;
  return [
    ordinary.filter(isDrawn),
    ...towers.map((own) => own.filter((_, i) => towers.some((kind) => isDrawn(kind[i]))))
  ];
}

/**
 * Cuts the lots into runs, a part each, never splitting a lot: a run ends before a lot that would
 * take it past either cap in any of the `kinds`, whose lots are the same. A lot alone over the
 * vertex cap gets a run of its own.
 */
function cutAtCaps(kinds: PartLot[][], maxLots: number, maxVertices: number): PartLot[][][] {
  const runs: PartLot[][][] = [];
  let [from, vertices] = [0, kinds.map(() => 0)];
  const take = (to: number): void => {
    if (to > from) runs.push(kinds.map((lots) => lots.slice(from, to)));
  };
  kinds[0].forEach((_, i) => {
    const own = kinds.map((lots) =>
      lots[i].shapes.reduce((sum, { shape }) => sum + shape.weld.x.length, 0)
    );
    const isOver = own.some((count, k) => vertices[k] + count > maxVertices);
    if (i > from && (i - from === maxLots || isOver)) {
      take(i);
      [from, vertices] = [i, own];
    } else vertices = vertices.map((count, k) => count + own[k]);
  });
  take(kinds[0].length);
  return runs;
}

/** A tile of the pieces, cut into parts at either cap; the towers' kinds are cut at one place. */
function buildTile(
  tile: Pick<MeshTile, 'z' | 'x' | 'y'>,
  pieces: ArtifactPieceRow[],
  far: ReadonlySet<string>,
  beside: ReadonlySet<string>,
  maxLotsPerPart: number,
  maxPartVertices: number
): MeshTile {
  const extent = meshTileExtent(tile.z);
  const parts: MeshTilePart[] = [];
  const [ordinary, ...towers] = lotsByKind(tile, pieces, far, beside);
  for (const [lots] of cutAtCaps([ordinary], maxLotsPerPart, maxPartVertices))
    parts.push(buildPart({ ...tile, extent }, lots, pieces));
  if (towers.length)
    for (const run of cutAtCaps(towers, maxLotsPerPart, maxPartVertices))
      run.forEach((lots, k) =>
        parts.push(buildPart({ ...tile, extent }, lots, pieces, kindsAt(tile.z)[k + 1]))
      );
  return { ...tile, extent, parts };
}

/** The lot's row less its pieces: all its buildings in the tile, whatever the part draws of it. */
function lotRow(
  lot: PartLot,
  pieces: ArtifactPieceRow[],
  { z, x, y, extent }: Pick<MeshTile, 'z' | 'x' | 'y' | 'extent'>
): Omit<MeshTileLot, 'pieces'> {
  const steps = gridStepsPerUnit(z);
  const boxes: [number, number][] = [];
  let heightM = 0;
  let hs: number | null = null;
  let [sumX, sumY] = [0, 0];
  for (const i of lot.pieces) {
    const p = pieces[i];
    if (hs === null) hs = p.hs;
    for (const b of p.boxes) {
      heightM = Math.max(heightM, b.heightM);
      boxes.push([b.heightM, b.baseM]);
      sumX += b.cx / steps - x * extent;
      sumY += b.cy / steps - y * extent;
    }
  }
  return {
    key: lot.key,
    parcelId: lot.parcelId,
    cx: boxes.length ? sumX / boxes.length : 0,
    cy: boxes.length ? sumY / boxes.length : 0,
    heightM,
    hs,
    boxes
  };
}

function buildPart(
  tile: Pick<MeshTile, 'z' | 'x' | 'y' | 'extent'>,
  lots: PartLot[],
  pieces: ArtifactPieceRow[],
  kind?: TowerKind
): MeshTilePart {
  const [originX, originY] = [tile.x * tile.extent, tile.y * tile.extent];
  let vertexCount = 0;
  let indexCount = 0;
  for (const lot of lots)
    for (const { shape } of lot.shapes) {
      vertexCount += shape.weld.x.length;
      indexCount += shape.weld.indices.length;
    }
  const vertices = new Uint8Array(vertexCount * MESH_VERTEX_BYTES);
  const view = new DataView(vertices.buffer);
  const normals = new Int8Array(kind ? vertexCount * 4 : 0);
  // the codec's widths: 16-bit while the largest index (count - 1) fits
  const indices =
    vertexCount <= MAX_PART_VERTICES ? new Uint16Array(indexCount) : new Uint32Array(indexCount);
  let nextVertex = 0;
  let nextIndex = 0;
  const tableLots: MeshTileLot[] = lots.map((lot, lotIndex) => {
    const tilePieces: MeshTilePiece[] = [];
    for (const { piece, shape } of lot.shapes) {
      const p = pieces[piece];
      const w = shape.weld;
      const firstVertex = nextVertex;
      try {
        for (let v = 0; v < w.x.length; v++) {
          const at = nextVertex * MESH_VERTEX_BYTES;
          view.setInt16(at, int16Coordinate(lot.key, w.x[v] - originX), true);
          view.setInt16(at + 2, int16Coordinate(lot.key, w.y[v] - originY), true);
          view.setUint16(at + 4, w.zDm[v], true);
          view.setUint16(at + 6, lotIndex, true);
          // bytes 8 to 10 stay zero: the tile pass derives each face's normal from its corners
          view.setUint8(at + 11, w.gradient[v]);
          if (kind) normals.set(w.normals!.subarray(3 * v, 3 * v + 3), nextVertex * 4);
          nextVertex++;
        }
      } catch (error) {
        if (!(error instanceof MeshTileError)) throw error;
        throw new BuildError(
          `${SOLIDS_ID} piece ${pieceName(p.bid, p.parcelId)}: ${error.message}`
        );
      }
      for (const v of w.indices) indices[nextIndex++] = firstVertex + v;
      tilePieces.push({
        firstVertex,
        vertexCount: nextVertex - firstVertex,
        groundM: p.groundM,
        groundMinM: p.groundMinM
      });
    }
    return { ...lotRow(lot, pieces, tile), pieces: tilePieces };
  });
  return { vertices, indices, lots: tableLots, ...(kind ? { kind, normals } : {}) };
}

const NO_LOTS: ReadonlySet<string> = new Set();

/** The tiles at the zooms that the pieces' centres are in, ordered z, x, y. */
function tilesOf(
  pieces: ArtifactPieceRow[],
  zooms: readonly TileZoom[]
): Pick<MeshTile, 'z' | 'x' | 'y'>[] {
  const tiles = new Map<string, Pick<MeshTile, 'z' | 'x' | 'y'>>();
  for (const p of pieces)
    for (const z of zooms) {
      const [x, y] = [tileAt(p.tileX, z), tileAt(p.tileY, z)];
      tiles.set(`${z}/${x}/${y}`, { z, x, y });
    }
  return [...tiles.values()].sort((a, b) => a.z - b.z || a.x - b.x || a.y - b.y);
}

/**
 * The z14 and z15 tiles of `pieces` (in artifact order): each z15 tile its pieces, each z14 tile
 * its four z15 tiles' pieces back in artifact order; each piece welded alone (`weldPiece`); lots
 * keyed by parcel id, else `~<bid>/<ordinal>`, cut into parts of at most `maxLotsPerPart` lots and
 * `maxPartVertices` vertices, never splitting a lot (a lot alone over the vertex cap gets a part
 * of its own, with 32-bit indices past MAX_PART_VERTICES). A collapsed or replaced piece, or one
 * with no drawn triangle, goes into no tile. At z15 the towers' pieces are in parts of their own
 * after the ordinary ones, each plain part followed by the detailed one of the same lots; at z14
 * they are plain, among the rest. Ordered z, x, y. Throws a BuildError naming the piece when a
 * vertex is beyond int16 of its tile.
 */
export function meshTilesFromPieces(
  pieces: ArtifactPieceRow[],
  maxLotsPerPart: number = MAX_LOTS_PER_PART,
  maxPartVertices: number = MAX_PART_VERTICES
): MeshTile[] {
  return tilesOf(pieces.filter(drawn), [14, 15]).map((t) =>
    buildTile(t, pieces, NO_LOTS, NO_LOTS, maxLotsPerPart, maxPartVertices)
  );
}

/**
 * The tiles of `pieces` (in artifact order) at a far zoom, which hold the lots of `farLots` and
 * nothing else: every building on them, a tower plain, on the zoom's coarser grid. A lot is in the
 * tile of each of its pieces, with a row even where nothing on it is drawn, and named, with the
 * whole lot's row and no pieces, in every other tile whose address `drawnLots` gives it: the
 * parcel ids of the ordinary buildings tiles by `z/x/y`, whose polygons reach a little past their
 * tile's edge. Ordered x, y.
 */
export function farTilesFromPieces(
  pieces: ArtifactPieceRow[],
  z: FarZoom,
  drawnLots: ReadonlyMap<string, ReadonlySet<string>>
): MeshTile[] {
  const far = farLots(pieces);
  const own = pieces.filter((p) => p.parcelId !== null && far.has(p.parcelId) && countsInRow(p));
  const tiles = new Map(tilesOf(own, [z]).map((t) => [`${t.z}/${t.x}/${t.y}`, t]));
  for (const [address, lots] of drawnLots) {
    const [tileZ, x, y] = address.split('/').map(Number);
    if (tileZ === z && [...lots].some((lot) => far.has(lot))) tiles.set(address, { z, x, y });
  }
  return [...tiles.entries()]
    .sort(([, a], [, b]) => a.x - b.x || a.y - b.y)
    .map(([address, t]) =>
      buildTile(
        t,
        own,
        far,
        drawnLots.get(address) ?? NO_LOTS,
        MAX_LOTS_PER_PART,
        MAX_PART_VERTICES
      )
    );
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

/**
 * The towers over their file's triangle limits, a second look at what `solids` holds: the plain
 * shape whole, before its cuts by lot add faces, and the detailed one a piece at a time, since the
 * artifact has it only cut. A detailed shape over the limit whose pieces are each under it passes
 * here; `solids` judges it whole before the cut and falls back.
 */
async function towersOverLimit(db: Duck, buildings: string, pieces: string): Promise<number> {
  const towers = await db.all<{ first_lot: string; plain: number; detailed: number | null }>(
    `SELECT min(p.parcel_id) AS first_lot, any_value(b.triangles)::INTEGER AS plain,
            max(p.detail_triangles)::INTEGER AS detailed
     FROM ${buildings} b JOIN ${pieces} p USING (bid) WHERE b.method = 'modelled' GROUP BY bid`
  );
  return towers.filter(
    (t) =>
      t.plain > triangleLimit([t.first_lot], 'plain') ||
      (t.detailed ?? 0) > triangleLimit([t.first_lot], 'detailed')
  ).length;
}

/** The artifact's counts that need no blobs. */
async function solidsCounts(
  db: Duck,
  files: { buildings: string; pieces: string }
): Promise<Record<string, number>> {
  const buildings = `read_parquet(${q(files.buildings)})`;
  const pieces = `read_parquet(${q(files.pieces)})`;
  // a replaced building keeps the method it had, and is counted as replaced alone, as `solids` does
  const replaced = `(SELECT bid FROM ${pieces} WHERE replaced)`;
  const counts: Record<string, number> = {
    'solids.buildings': await countOf(db, `SELECT count(*) AS n FROM ${buildings}`),
    'solids.buildings.prisms': await countOf(
      db,
      `SELECT count(*) AS n FROM ${buildings} WHERE method = 'prisms' AND bid NOT IN ${replaced}`
    ),
    'solids.buildings.parts': await countOf(
      db,
      `SELECT count(*) AS n FROM ${buildings} WHERE method = 'parts' AND bid NOT IN ${replaced}`
    ),
    // a fitted building (one offered its roof fit) is fitted when a piece drew from the fit, else
    // it fell back: every piece drew stage 1's mesh
    'solids.buildings.fitted': await countOf(
      db,
      `SELECT count(DISTINCT bid) AS n FROM ${pieces}
       WHERE method = 'fitted' AND fit_fallback IS NULL AND NOT replaced`
    ),
    'solids.buildings.fit_fell_back': await countOf(
      db,
      `SELECT count(*) AS n FROM ${buildings} WHERE method = 'fitted' AND bid NOT IN
         (SELECT bid FROM ${pieces} WHERE method = 'fitted' AND fit_fallback IS NULL)`
    ),
    'solids.buildings.modelled': await countOf(
      db,
      `SELECT count(*) AS n FROM ${buildings} WHERE method = 'modelled'`
    ),
    'solids.buildings.replaced': await countOf(
      db,
      `SELECT count(*) AS n FROM ${buildings} WHERE bid IN ${replaced}`
    ),
    // buildings whose shape file is not drawn, counted under their own method too
    'solids.buildings.model_fallback': await countOf(
      db,
      `SELECT count(*) AS n FROM ${buildings} WHERE model_near = 'today'`
    ),
    'solids.modelled.over_limit': await towersOverLimit(db, buildings, pieces),
    'solids.pieces': await countOf(db, `SELECT count(*) AS n FROM ${pieces}`),
    'solids.pieces.fitted': await countOf(
      db,
      `SELECT count(*) AS n FROM ${pieces}
       WHERE method = 'fitted' AND fit_fallback IS NULL AND NOT replaced`
    ),
    'solids.pieces.fallback': await countOf(
      db,
      `SELECT count(*) AS n FROM ${pieces} WHERE fallback IS NOT NULL`
    ),
    'solids.pieces.outside': await countOf(
      db,
      `SELECT count(*) AS n FROM ${pieces} WHERE outside_vertices > 0`
    ),
    // buildings with a render piece and nothing to draw: every piece collapsed (or none at all),
    // or a tower whose model has no part on any lot; a replaced one is drawn by its tower
    'solids.buildings.no_pieces': await countOf(
      db,
      `SELECT count(DISTINCT bid) AS n FROM render_pieces
       WHERE bid NOT IN (SELECT bid FROM ${pieces} WHERE fallback IS DISTINCT FROM 'collapsed'
                         AND (method <> 'modelled' OR triangles > 0))`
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
  for (const f of FIT_PIECE_FALLBACKS)
    counts[`solids.pieces.fit_fallback.${f}`] = await countOf(
      db,
      `SELECT count(*) AS n FROM ${pieces} WHERE fit_fallback = '${f}'`
    );
  return counts;
}

interface PieceRecord {
  parcel_id: string | null;
  bid: string;
  ordinal: number;
  method: PieceMethod;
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
  detail_triangles: number | null;
  prism_triangles: number;
  prism_triangles_no_ground: number;
  replaced: boolean;
  vertices: Uint8Array;
  indices: Uint8Array;
  detail_vertices: Uint8Array | null;
  detail_indices: Uint8Array | null;
}

function pieceOf(r: PieceRecord): ArtifactPieceRow {
  return {
    parcelId: r.parcel_id,
    bid: r.bid,
    ordinal: r.ordinal,
    method: r.method,
    modelled: r.method === 'modelled',
    replaced: r.replaced,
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
    detailTriangles: r.detail_triangles,
    prismTriangles: r.prism_triangles,
    prismTrianglesNoGround: r.prism_triangles_no_ground,
    mesh: solidFromBlobs(r.vertices, r.indices),
    detailed:
      r.detail_vertices && r.detail_indices
        ? solidFromBlobs(r.detail_vertices, r.detail_indices)
        : null
  };
}

/**
 * What the z12 and z13 buildings tiles were given of the towers, and of the buildings they stand in
 * for, on no lot: a box each, or one a part.
 */
async function oldOnNoLot(db: Duck, pieces: string): Promise<(OldBox & { bid: string })[]> {
  const rows = await db.all<{ bid: string; height_m: number; base_m: number; geometry: string }>(
    `SELECT bid, height_m::DOUBLE AS height_m, base_m::DOUBLE AS base_m, geojson4326 AS geometry
     FROM low_export WHERE parcel_id IS NULL
       AND bid IN (SELECT bid FROM ${pieces} WHERE method = 'modelled' OR replaced)
     ORDER BY bid, k`
  );
  return rows.map((r) => {
    const { type, coordinates } = JSON.parse(r.geometry) as
      | { type: 'Polygon'; coordinates: [number, number][][] }
      | { type: 'MultiPolygon'; coordinates: [number, number][][][] };
    const rings = type === 'Polygon' ? coordinates : coordinates.flat();
    return {
      bid: r.bid,
      heightM: r.height_m,
      baseM: r.base_m,
      rings: rings.map((ring) => ring.map(([lng, lat]) => lngLatToGrid(lng, lat)))
    };
  });
}

/**
 * With the artifact's files: check it against render_pieces (a difference is a BuildError), pack
 * its pieces into z14 and z15 tiles one z14 tile at a time and its towers' lots into z12 and z13
 * tiles, decode each tile again and hold it to the artifact (mesh-tile-checks.ts), gzip each and
 * write MESH_TILES_PMTILES into outDir. Returns the counts, a warning naming each of the first
 * mismatched pieces, one for each old box on no lot that the buildings tiles keep of a tower (read
 * from `low_export` and that archive, both made before) and one when the artifact has no piece to
 * draw (so the manifest has no meshTiles). Without the artifact nothing is written.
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
  counts['solids.modelled.open'] = 0;
  counts['mesh_tiles.triangles_degenerate'] = 0;
  counts['mesh_tiles.pieces.emptied'] = 0;
  const pieces = `read_parquet(${q(files.pieces)}, file_row_number = true)`;
  const parents = await db.all<{ x: number; y: number }>(
    `SELECT DISTINCT tile_x // 2 AS x, tile_y // 2 AS y FROM ${pieces} ORDER BY x, y`
  );
  const tiles: PmtilesTile[] = [];
  const tileCount = { 14: 0, 15: 0 };
  const maxBytes = { 14: 0, 15: 0 };
  /** The z15 tiles with a tower, decoded. */
  const towerTiles: MeshTile[] = [];
  let triangles = 0;
  let vertices = 0;
  let parts32bit = 0;
  let mismatched = 0;
  let rowsDiffer = 0;
  let normalDiffers = 0;
  const problems: string[] = [];
  let overCap = 0;
  let maxOverhang = 0;
  let overOverhang = 0;
  /** Adds a tile to the archive and returns it as a reader decodes it, held to the artifact. */
  const add = (tile: MeshTile, rows: ArtifactPieceRow[]): MeshTile => {
    const encoded = encodeMeshTile(tile);
    const decoded = decodeMeshTile(encoded);
    const check = checkTilePieces(decoded, rows);
    mismatched += check.mismatched;
    rowsDiffer += check.rowsDiffer;
    problems.push(...check.problems);
    const data = new Uint8Array(gzipSync(encoded, { level: GZIP_LEVEL }));
    const { z } = tile;
    if (z === 14 || z === 15) {
      tileCount[z]++;
      maxBytes[z] = Math.max(maxBytes[z], data.length);
    }
    if (data.length > a.profile.meshTileMaxBytes) overCap++;
    if (z === 15) {
      normalDiffers += check.normalDiffers;
      if (decoded.parts.some((part) => part.kind)) towerTiles.push(decoded);
      for (const part of tile.parts) {
        const partVertices = part.vertices.length / MESH_VERTEX_BYTES;
        if (partVertices > MAX_PART_VERTICES) parts32bit++;
        // each piece once: a tower's plain shape stands for it
        if (part.kind === 'detailed') continue;
        triangles += part.indices.length / 3;
        vertices += partVertices;
      }
    }
    tiles.push({ z: tile.z, x: tile.x, y: tile.y, data });
    return decoded;
  };
  /** The pieces a condition picks, in artifact order. */
  const rowsWhere = async (condition: string): Promise<ArtifactPieceRow[]> =>
    (
      await db.all<PieceRecord>(
        `SELECT * EXCLUDE (file_row_number) FROM ${pieces} WHERE ${condition}
         ORDER BY file_row_number`
      )
    ).map(pieceOf);
  for (const parent of parents) {
    const rows = await rowsWhere(`tile_x // 2 = ${parent.x} AND tile_y // 2 = ${parent.y}`);
    for (const p of rows) {
      countPieceFlaws(counts, p);
      countModelledFlaws(counts, p);
      countDropped(counts, p);
      const reach = pieceOverhang(p);
      maxOverhang = Math.max(maxOverhang, reach);
      if (reach > MESH_TILE_OVERHANG) overOverhang++;
    }
    const made = meshTilesFromPieces(rows).map((tile) => add(tile, rows));
    const lost = piecesWithoutTile(made, rows);
    mismatched += lost.length;
    problems.push(...lost);
  }
  const farRows = await rowsWhere(
    `parcel_id IN (SELECT parcel_id FROM ${pieces} WHERE method = 'modelled' OR replaced)`
  );
  const drawnLots = new Map<string, Set<string>>();
  if (farRows.length)
    for (const z of FAR_ZOOMS)
      for (const [address, lots] of await parcelIdsByTile(
        join(a.outDir, BUILDINGS_PMTILES),
        z,
        BBOX
      ))
        drawnLots.set(address, lots);
  if (farRows.length && !drawnLots.size)
    throw new BuildError(`${BUILDINGS_PMTILES}: no lot in its z12 and z13 tiles`);
  const polygons = farRows.length
    ? (
        await Promise.all(
          FAR_ZOOMS.map((z) => noLotPolygons(join(a.outDir, BUILDINGS_PMTILES), z, BBOX))
        )
      ).flat()
    : [];
  const noLotKept = polygons.length ? keptNoLotPieces(polygons, await oldOnNoLot(db, pieces)) : [];
  const farTiles = FAR_ZOOMS.flatMap((z) =>
    farTilesFromPieces(farRows, z, drawnLots).map((tile) => add(tile, farRows))
  );
  const farCheck = checkFarTiles(farTiles, farRows, drawnLots);
  const towers = await rowsWhere(`method = 'modelled'`);
  counts['mesh_tiles.towers'] = new Set(
    towers.filter((p) => p.triangles > 0).map((p) => p.bid)
  ).size;
  counts['mesh_tiles.towers.unpaired'] = unpairedTowers(towerTiles, towers);
  counts['mesh_tiles.far.lots'] = towerLots(farRows).size;
  counts['mesh_tiles.far.tiles'] = farTiles.length;
  counts['mesh_tiles.far.missing'] = farCheck.missing;
  counts['mesh_tiles.far.extra'] = farCheck.extra;
  counts['mesh_tiles.far.collapsed'] = farCheck.collapsed;
  counts['mesh_tiles.far.unnamed'] = farCheck.unnamed;
  counts['mesh_tiles.far.no_lot_kept'] = noLotKept.length;
  counts['mesh_tiles.z14'] = tileCount[14];
  counts['mesh_tiles.z15'] = tileCount[15];
  counts['mesh_tiles.triangles_no_ground'] = triangles;
  counts['mesh_tiles.vertices'] = vertices;
  counts['mesh_tiles.parts_32bit'] = parts32bit;
  // V43 fails on any; normals off by more than 3° are quoted, never a failure
  counts['mesh_tiles.pieces.mismatched'] = mismatched;
  counts['mesh_tiles.lots.row_differs'] = rowsDiffer;
  counts['mesh_tiles.triangles.normal_differs'] = normalDiffers;
  // today's prisms less their ground floors, measured by the solids step where the rings are
  counts['mesh_tiles.prism_triangles_no_ground'] = await countOf(
    db,
    `SELECT coalesce(sum(prism_triangles_no_ground), 0)::BIGINT AS n FROM ${pieces}`
  );
  counts['mesh_tiles.over_cap'] = overCap;
  // the map widens its culls by MESH_TILE_OVERHANG: V43 fails on a piece past it
  counts['mesh_tiles.max_overhang'] = maxOverhang;
  counts['mesh_tiles.over_overhang'] = overOverhang;
  const warnings = [...noLotKept, ...problems.slice(0, MISMATCH_WARNINGS)];
  if (problems.length > MISMATCH_WARNINGS)
    warnings.push(`${problems.length - MISMATCH_WARNINGS} more mesh tile pieces differ`);
  if (tiles.length === 0) {
    const warning = `${SOLIDS_ID} artifact has no piece to draw: ${MESH_TILES_PMTILES} not written`;
    return { written: false, counts, warnings: [...warnings, warning] };
  }
  const { bytes } = writePmtiles(join(a.outDir, MESH_TILES_PMTILES), tiles, {
    metadata: { format: 'sfh-mesh-tile', version: MESH_TILE_VERSION },
    bounds: [BBOX.w, BBOX.s, BBOX.e, BBOX.n],
    center: [(BBOX.w + BBOX.e) / 2, (BBOX.s + BBOX.n) / 2, 14]
  });
  // gzip bytes vary by zlib build: live builds only, so the fixture report stays stable
  if (!a.fixture) {
    counts['mesh_tiles.bytes'] = bytes;
    counts['mesh_tiles.max_bytes_z14'] = maxBytes[14];
    counts['mesh_tiles.max_bytes_z15'] = maxBytes[15];
  }
  return { written: true, counts, warnings };
}

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');

/** Every tile of a mesh tiles archive decoded, one JSON line a tile in tile id order. */
export async function formatMeshTilesDump(file: string): Promise<string> {
  const archive = new PMTiles(new NodeFileSource(file));
  const lines: string[] = [];
  for (const [z, x, y] of await archiveTiles(file)) {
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
          lots: p.lots,
          ...(p.kind ? { kind: p.kind } : {}),
          ...(p.normals ? { normals: hex(new Uint8Array(p.normals.buffer)) } : {})
        }))
      })
    );
  }
  return lines.join('\n') + '\n';
}
