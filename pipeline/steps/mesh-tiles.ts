// The building mesh tiles of `build`: the locked building-solids artifact, checked against the
// build's own render pieces, packed into z14 and z15 tiles (src/lib/data/mesh-tile.ts) and written
// as mesh-tiles.pmtiles. A piece is stored whole in the z15 tile holding its centre, and a z14 tile
// holds exactly its four z15 tiles' pieces. A hand-made tower is one shape in every
// zoom's tiles, in parts of their own that store its normals; z12 and z13 tiles hold only the lots
// with a tower, every building on them. Ground floors are dropped: nothing sees under a building
// standing on the ground, and today's extrusion draws none. Each piece's corners are
// welded (pipeline/lib/mesh-weld.ts). A house with a front (the artifact's fronts.parquet) is drawn
// at z15 as its body, among the ordinary pieces, and its front, in parts of their own that store
// their faces; z14 draws today's shape of it. Every tile written is decoded again and held to the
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
  type MeshTilePiece
} from '../../src/lib/data/mesh-tile';
import { FRONT_FOOT_DM, WALL_BYTES, writeWall } from '../../src/lib/data/front-faces';
import { tileUnitMetres } from '../../src/lib/data/mesh-grid';
import { isGroundFloor, type SolidMesh } from '../../src/lib/solids/piece';
import { BBOX, type MapProfile } from '../config/map';
import { BuildError } from '../lib/build-error';
import { BuildingRings } from '../lib/building-rings';
import type { Duck } from '../lib/duck';
import { frontFromBlobs } from '../lib/front-kit/blob';
import type { FRONT_BLOBS } from '../lib/front-kit/city';
import type { FRONT_FALLBACKS } from '../lib/front-kit/join';
import type { PavementPoint } from '../lib/front-kit/house';
import type { FrontMesh } from '../lib/front-kit/join';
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
import { JUDGED_FALLBACKS, shapeFileName, TOWER_TRIANGLES } from '../lib/towers/drawn';
import { FrontChecks } from './front-tile-checks';
import { readGroundBin } from './ground-files';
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
  towersNotWhole,
  type OldBox
} from './mesh-tile-checks';
import {
  BUILDINGS_PMTILES,
  gridRings,
  isTowerOnNoLot,
  noLotPolygons,
  noLotShapes,
  parcelIdsByTile
} from './tiles';

export const MESH_TILES_PMTILES = 'mesh-tiles.pmtiles';
export const MESH_TILES_DUMP = 'mesh-tiles.decoded.json';

/** Before the reason and the file of a tower that is not drawn, in the counts. */
export const NOT_DRAWN = 'solids.modelled.not_drawn.';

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
  /** The mesh's, ground floors included. */
  triangles: number;
  prismTriangles: number;
  /** The prisms' triangles less their ground floors: today's extrusion's count. */
  prismTrianglesNoGround: number;
  /** Empty for a `collapsed` or `replaced` piece. */
  mesh: SolidMesh;
  /** Of a house with a front: what zoom 15 draws of the piece in place of `mesh`. */
  house?: HousePiece;
}

/** One lot's piece of a house with a front, from the artifact's fronts.parquet. */
export interface HousePiece {
  /** Empty where the front takes the whole piece. */
  body: SolidMesh;
  /** Empty on a lot the front does not reach. */
  front: FrontMesh;
  /** What both stand on, absolute metres, the same on every piece of the house. */
  levelM: number;
  /** The pavement before the main side's door and its first garage; null without one. */
  door: PavementPoint | null;
  garage: PavementPoint | null;
}

// The kit's own names, held to them by type alone: importing the kit would load the library it cuts
// with, which no build needs.
const FALLBACK_COUNTS: Readonly<Record<(typeof FRONT_FALLBACKS)[number], 0>> = {
  ...{ narrow: 0, low: 0, bent: 0, neighbour: 0 },
  ...{ bare: 0, triangles: 0, open: 0, cut: 0, failed: 0 }
};
const MESH_COLUMNS: Readonly<Record<(typeof FRONT_BLOBS)[number], true>> = {
  body_vertices: true,
  body_indices: true,
  front_vertices: true,
  front_indices: true,
  front_faces: true
};

const q = (s: string): string => `'${s.replaceAll("'", "''")}'`;
const pieceName = (bid: string, parcelId: string | null): string => `${bid}|${parcelId ?? '~'}`;
const lotKeyOf = (p: ArtifactPieceRow): string => p.parcelId ?? `~${p.bid}/${p.ordinal}`;

/** The zooms whose tiles hold only the lots with a tower, nearest first. */
const FAR_ZOOMS = [13, 12] as const;
type FarZoom = (typeof FAR_ZOOMS)[number];
type TileZoom = FarZoom | 14 | 15;
const isFar = (z: number): z is FarZoom => z < MESH_TILE_MIN_Z;

// a mesh is welded once however many tiles hold it (its z15 and z14 parts); keyed by the mesh, so a
// block's welds go when its rows do
const welds = new WeakMap<SolidMesh, WeldedPiece>();
const farMeshes = new WeakMap<SolidMesh, Map<FarZoom, SolidMesh>>();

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

/**
 * The piece as the tiles of zoom `z` draw it in their ordinary or towers' parts, or null when they
 * do not: a collapsed or a replaced piece is in none, nor is a mesh with no triangle left to draw.
 * A tower's keeps its normals. At z15 a house with a front is its body, `frontShapeOf` the rest.
 */
function shapeOf(p: ArtifactPieceRow, z: number): WeldedPiece | null {
  if (p.replaced || p.fallback === 'collapsed') return null;
  const near = z === MESH_TILE_MAX_Z && p.house ? p.house.body : p.mesh;
  const source = isFar(z) ? farMesh(p.mesh, z) : near;
  let weld = welds.get(source);
  if (!weld) {
    // the metres a unit of the source: a near piece's are its z15 tile's, at z14 too
    const unitMetres = isFar(z)
      ? tileUnitMetres(z, tileAt(p.tileY, z), meshTileExtent(z))
      : tileUnitMetres(MESH_TILE_MAX_Z, p.tileY, GRID_EXTENT);
    weld = weldPiece(source, p.modelled ? null : unitMetres);
    welds.set(source, weld);
  }
  return weld.indices.length > 0 ? weld : null;
}

/** A front as its part holds it: each face's corners one after another. */
interface FrontShape extends Pick<FrontMesh, 'x' | 'y' | 'zDm' | 'gradient' | 'alongCm' | 'faces'> {
  normals: Int8Array;
  faceOf: Uint32Array;
  indices: Uint32Array;
}

/**
 * The piece's front as a z15 tile draws it, or null without one. It is not welded: no two faces
 * share a corner. The triangles at the foot that face down and those with no area are left out, as
 * an ordinary piece's are, and the corners go face by face, which the codec asks for. A face of the
 * kit's `plain` kind may have walls turned several ways, so the normal parts it too.
 */
function frontShapeOf(p: ArtifactPieceRow, z: number): FrontShape | null {
  if (z !== MESH_TILE_MAX_Z || !p.house) return null;
  const m = p.house.front;
  const at = (v: number) => [m.x[v], m.y[v], m.zDm[v]];
  const runs = new Map<string, number[]>();
  const known = new Set<number>();
  const drawnCorners: number[] = [];
  for (let t = 0; t < m.indices.length; t += 3) {
    const corners = [...m.indices.subarray(t, t + 3)];
    const [a, b, c] = corners.map(at);
    const [u, w] = [b, c].map((q) => q.map((value, k) => value - a[k]));
    const cross = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    if (cross.every((value) => value === 0)) continue;
    if (cross[2] < 0 && [a, b, c].every((q) => q[2] === FRONT_FOOT_DM)) continue;
    drawnCorners.push(...corners);
    for (const v of corners) {
      if (known.has(v)) continue;
      known.add(v);
      const face = [m.faceOf[v], ...m.normals.subarray(3 * v, 3 * v + 3)].join();
      const run = runs.get(face);
      if (run) run.push(v);
      else runs.set(face, [v]);
    }
  }
  if (!drawnCorners.length) return null;
  const order = [...runs.values()].flat();
  const placeOf = new Map(order.map((v, place) => [v, place]));
  return {
    x: Int32Array.from(order, (v) => m.x[v]),
    y: Int32Array.from(order, (v) => m.y[v]),
    zDm: Int16Array.from(order, (v) => m.zDm[v]),
    gradient: Uint8Array.from(order, (v) => m.gradient[v]),
    alongCm: Uint16Array.from(order, (v) => m.alongCm[v]),
    normals: Int8Array.from(order.flatMap((v) => [...m.normals.subarray(3 * v, 3 * v + 3)])),
    faceOf: Uint32Array.from(order, (v) => m.faceOf[v]),
    faces: m.faces,
    indices: Uint32Array.from(drawnCorners, (v) => placeOf.get(v)!)
  };
}

/** What a piece stands on in the tiles of a zoom: a house's body and front, both on one level. */
function groundOf(p: ArtifactPieceRow, z: number): Pick<MeshTilePiece, 'groundM' | 'groundMinM'> {
  if (z !== MESH_TILE_MAX_Z || !p.house) return { groundM: p.groundM, groundMinM: p.groundMinM };
  const { levelM } = p.house;
  return { groundM: levelM, groundMinM: p.groundMinM ?? levelM };
}

/** Whether anything of the piece's own shape, not a house's body and front, is drawn near. */
const drawn = (p: ArtifactPieceRow): boolean => shapeOf(p, MESH_TILE_MIN_Z) !== null;
/** Whether a z15 tile draws anything of the piece. */
const drawnNearest = (p: ArtifactPieceRow): boolean =>
  shapeOf(p, MESH_TILE_MAX_Z) !== null || frontShapeOf(p, MESH_TILE_MAX_Z) !== null;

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
  shapes: { piece: number; shape: WeldedPiece | FrontShape }[];
}

/** The tile's lots, in the parts that store no normals, the towers' and the fronts', which do. */
interface TileParts {
  ordinary: PartLot[];
  towers: PartLot[];
  fronts: PartLot[];
}

/**
 * What the tile's parts hold, lot by lot: a lot is in the towers' when a tower's piece is drawn on
 * it, in the ordinary ones when another building's is, in the fronts' when a house's front is, and
 * in each that holds something of it with the same row. A far tile names every lot of `far` in it,
 * drawn or not, so a reader can leave those out of the ordinary tile: one with nothing drawn is
 * among the ordinary. So are the lots `beside` it, of `far` too, which have a polygon in the
 * ordinary tile and may have no piece here: each such lot has the whole lot's row and draws
 * nothing.
 */
function lotsByPart(
  tile: Pick<MeshTile, 'z' | 'x' | 'y'>,
  pieces: ArtifactPieceRow[],
  far: ReadonlySet<string>,
  beside: ReadonlySet<string>
): TileParts {
  const { z, x, y } = tile;
  const members: number[] = [];
  pieces.forEach((p, i) => {
    if (tileAt(p.tileX, z) !== x || tileAt(p.tileY, z) !== y || !countsInRow(p)) return;
    if (!isFar(z) || (p.parcelId !== null && far.has(p.parcelId))) members.push(i);
  });
  const parts: TileParts = { ordinary: [], towers: [], fronts: [] };
  const lots = tileLots(members, pieces);
  for (const lot of lots) {
    const shapes = lot.pieces.flatMap((piece) => {
      const shape = shapeOf(pieces[piece], z);
      return shape ? [{ piece, shape }] : [];
    });
    const ofTowers = shapes.filter(({ piece }) => pieces[piece].modelled);
    const others = shapes.filter(({ piece }) => !pieces[piece].modelled);
    const fronts = lot.pieces.flatMap((piece) => {
      const shape = frontShapeOf(pieces[piece], z);
      return shape ? [{ piece, shape }] : [];
    });
    if (fronts.length) parts.fronts.push({ ...lot, shapes: fronts });
    if (ofTowers.length) parts.towers.push({ ...lot, shapes: ofTowers });
    if (others.length || (isFar(z) && !ofTowers.length))
      parts.ordinary.push({ ...lot, shapes: others });
  }
  if (isFar(z)) {
    const held = new Set(lots.map((lot) => lot.key));
    const whole = pieces.flatMap((p, i) => {
      const isBeside = p.parcelId !== null && beside.has(p.parcelId) && !held.has(p.parcelId);
      return isBeside && countsInRow(p) ? [i] : [];
    });
    parts.ordinary.push(...tileLots(whole, pieces).map((lot) => ({ ...lot, shapes: [] })));
  }
  return parts;
}

/**
 * Cuts the lots into runs, a part each, never splitting a lot: a run ends before a lot that would
 * take it past either cap. A lot alone over the vertex cap gets a run of its own.
 */
function cutAtCaps(lots: PartLot[], maxLots: number, maxVertices: number): PartLot[][] {
  const runs: PartLot[][] = [];
  let run: PartLot[] = [];
  let vertices = 0;
  for (const lot of lots) {
    const own = lot.shapes.reduce((sum, { shape }) => sum + shape.x.length, 0);
    if (run.length && (run.length === maxLots || vertices + own > maxVertices)) {
      runs.push(run);
      [run, vertices] = [[], 0];
    }
    run.push(lot);
    vertices += own;
  }
  return run.length ? [...runs, run] : runs;
}

/** A tile of the pieces, cut into parts at either cap: the ordinary, the towers', the fronts'. */
function buildTile(
  tile: Pick<MeshTile, 'z' | 'x' | 'y'>,
  pieces: ArtifactPieceRow[],
  far: ReadonlySet<string>,
  beside: ReadonlySet<string>,
  maxLotsPerPart: number,
  maxPartVertices: number
): MeshTile {
  const extent = meshTileExtent(tile.z);
  const { ordinary, towers, fronts } = lotsByPart(tile, pieces, far, beside);
  const partsOf = (lots: PartLot[], storesNormals: boolean): MeshTilePart[] =>
    cutAtCaps(lots, maxLotsPerPart, maxPartVertices).map((run) =>
      buildPart({ ...tile, extent }, run, pieces, storesNormals)
    );
  return {
    ...tile,
    extent,
    parts: [...partsOf(ordinary, false), ...partsOf(towers, true), ...partsOf(fronts, true)]
  };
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
  storesNormals: boolean
): MeshTilePart {
  const [originX, originY] = [tile.x * tile.extent, tile.y * tile.extent];
  let vertexCount = 0;
  let indexCount = 0;
  for (const lot of lots)
    for (const { shape } of lot.shapes) {
      vertexCount += shape.x.length;
      indexCount += shape.indices.length;
    }
  const vertices = new Uint8Array(vertexCount * MESH_VERTEX_BYTES);
  const view = new DataView(vertices.buffer);
  const normals = new Int8Array(storesNormals ? vertexCount * 4 : 0);
  const isFront = lots.some((lot) => lot.shapes.some(({ shape }) => 'faces' in shape));
  const walls = new DataView(new ArrayBuffer(isFront ? vertexCount * WALL_BYTES : 0));
  // the codec's widths: 16-bit while the largest index (count - 1) fits
  const indices =
    vertexCount <= MAX_PART_VERTICES ? new Uint16Array(indexCount) : new Uint32Array(indexCount);
  let nextVertex = 0;
  let nextIndex = 0;
  const tableLots: MeshTileLot[] = lots.map((lot, lotIndex) => {
    const tilePieces: MeshTilePiece[] = [];
    for (const { piece, shape: w } of lot.shapes) {
      const p = pieces[piece];
      const firstVertex = nextVertex;
      try {
        for (let v = 0; v < w.x.length; v++) {
          const at = nextVertex * MESH_VERTEX_BYTES;
          view.setInt16(at, int16Coordinate(lot.key, w.x[v] - originX), true);
          view.setInt16(at + 2, int16Coordinate(lot.key, w.y[v] - originY), true);
          // a front's heights are signed: the two bytes are the same either way
          view.setInt16(at + 4, w.zDm[v], true);
          view.setUint16(at + 6, lotIndex, true);
          // bytes 8 to 10 stay zero, for the ground
          view.setUint8(at + 11, w.gradient[v]);
          if (storesNormals) normals.set(w.normals!.subarray(3 * v, 3 * v + 3), nextVertex * 4);
          if ('faces' in w)
            writeWall(walls, nextVertex * WALL_BYTES, w.alongCm[v], w.faces[w.faceOf[v]]);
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
        ...groundOf(p, tile.z)
      });
    }
    return { ...lotRow(lot, pieces, tile), pieces: tilePieces };
  });
  return {
    vertices,
    indices,
    lots: tableLots,
    ...(storesNormals ? { normals } : {}),
    ...(isFront ? { walls: new Uint8Array(walls.buffer) } : {})
  };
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
 * with no drawn triangle, goes into no tile. The towers' pieces are in parts of their own after
 * the ordinary ones, with their normals. A house with a front is in its z15 tile as its body, among
 * the ordinary pieces, and its front, in parts after the towers'. Ordered z, x, y. Throws a
 * BuildError naming the piece when a vertex is beyond int16 of its tile.
 */
export function meshTilesFromPieces(
  pieces: ArtifactPieceRow[],
  maxLotsPerPart: number = MAX_LOTS_PER_PART,
  maxPartVertices: number = MAX_PART_VERTICES
): MeshTile[] {
  const tiles = [
    ...tilesOf(pieces.filter(drawn), [14]),
    ...tilesOf(pieces.filter(drawnNearest), [15])
  ];
  return tiles.map((t) => buildTile(t, pieces, NO_LOTS, NO_LOTS, maxLotsPerPart, maxPartVertices));
}

/**
 * The tiles of `pieces` (in artifact order) at a far zoom, which hold the lots of `farLots` and
 * nothing else: every building on them, on the zoom's coarser grid. A lot is in the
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

/**
 * null when each row of a house's front matches one piece and each piece of such a house one row,
 * and every row has its level and its meshes; else the first that does not, named as above. Without
 * this the join of `readPieces` would leave a house as it is today and say nothing.
 */
export async function frontsContentProblem(
  db: Duck,
  files: Pick<SolidsFiles, 'pieces' | 'fronts'>
): Promise<string | null> {
  const blobs = Object.keys(MESH_COLUMNS)
    .map((name) => `${name} IS NULL`)
    .join(' OR ');
  const [row] = await db.all<{
    bid: string;
    parcel_id: string | null;
    fronts: number | null;
    pieces: number | null;
    no_level: boolean;
  }>(`
    WITH fronts AS (
      SELECT bid, parcel_id, count(*)::INTEGER AS n, bool_or(level_m IS NULL) AS no_level,
             bool_or(${blobs}) AS no_mesh
      FROM read_parquet(${q(files.fronts)}) WHERE fallback IS NULL GROUP BY bid, parcel_id),
    pieces AS (
      SELECT bid, parcel_id, count(*)::INTEGER AS n FROM read_parquet(${q(files.pieces)})
      WHERE bid IN (SELECT bid FROM fronts) GROUP BY bid, parcel_id)
    SELECT coalesce(f.bid, p.bid) AS bid, coalesce(f.parcel_id, p.parcel_id) AS parcel_id,
           f.n AS fronts, p.n AS pieces, f.no_level
    FROM fronts f FULL OUTER JOIN pieces p
      ON f.bid = p.bid AND f.parcel_id IS NOT DISTINCT FROM p.parcel_id
    WHERE f.n IS DISTINCT FROM 1 OR p.n IS DISTINCT FROM 1 OR f.no_level OR f.no_mesh
    ORDER BY parcel_id NULLS LAST, bid
    LIMIT 1`);
  if (!row) return null;
  const why =
    row.fronts !== 1 || row.pieces !== 1
      ? `${row.fronts ?? 0} rows of its front match ${row.pieces ?? 0} pieces`
      : `its front has no ${row.no_level ? 'level' : 'mesh'}`;
  return `${SOLIDS_ID} piece ${pieceName(row.bid, row.parcel_id)}: ${why}: ${HINT}`;
}

async function countOf(db: Duck, sql: string): Promise<number> {
  const [r] = await db.all<{ n: number }>(sql);
  return Number(r.n);
}

/**
 * The towers over the triangle limit, a second look at what `solids` holds: the shape whole, before
 * its cuts by lot add faces, and each piece of it.
 */
async function towersOverLimit(db: Duck, buildings: string, pieces: string): Promise<number> {
  return countOf(
    db,
    `SELECT count(*) AS n FROM (
       SELECT bid FROM ${buildings} b JOIN ${pieces} p USING (bid)
       WHERE 'modelled' IN (b.method, p.method)
       GROUP BY bid
       HAVING greatest(any_value(b.triangles), max(p.triangles)) > ${TOWER_TRIANGLES})`
  );
}

/** The artifact's counts that need no blobs. */
async function solidsCounts(
  db: Duck,
  files: { buildings: string; pieces: string }
): Promise<Record<string, number>> {
  const buildings = `read_parquet(${q(files.buildings)})`;
  const pieces = `read_parquet(${q(files.pieces)})`;
  // a replaced building keeps the method it had, and is counted as replaced alone, as `solids` does,
  // also where its rows draw parts of the model
  const replaced = `(SELECT bid FROM ${pieces} p JOIN ${buildings} b USING (bid)
    WHERE p.replaced OR (p.method = 'modelled' AND b.method <> 'modelled'))`;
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
         (SELECT bid FROM ${pieces} WHERE method = 'fitted' AND fit_fallback IS NULL)
       AND bid NOT IN ${replaced}`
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
      `SELECT count(*) AS n FROM ${buildings} WHERE model_reason IS NOT NULL`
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

/**
 * The hand-made towers a fault keeps off the map: `solids.modelled.not_drawn.<reason>.<file>` for
 * each, which V43 fails on and names, and a warning with the whole reason.
 */
async function towersNotDrawn(
  db: Duck,
  files: { buildings: string; pieces: string }
): Promise<{ counts: Record<string, number>; warnings: string[] }> {
  const rows = await db.all<{ bid: string; reason: string; lots: string[] }>(`
    SELECT bid, any_value(b.model_reason) AS reason,
           list_sort(list_distinct(list(parcel_id) FILTER (parcel_id IS NOT NULL))) AS lots
    FROM read_parquet(${q(files.buildings)}) b JOIN read_parquet(${q(files.pieces)}) USING (bid)
    WHERE b.model_reason IS NOT NULL
      AND b.model_reason NOT IN (${JUDGED_FALLBACKS.map(q).join()})
    GROUP BY bid ORDER BY lots, bid`);
  const named = rows.map((r) => ({ name: shapeFileName(r), reason: r.reason }));
  return {
    counts: Object.fromEntries(
      // `failed` has its message after it
      named.map(({ name, reason }) => [`${NOT_DRAWN}${reason.split(':')[0]}.${name}`, 1])
    ),
    warnings: named.map(({ name, reason }) => `${name}: the tower is not drawn: ${reason}`)
  };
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
  prism_triangles: number;
  prism_triangles_no_ground: number;
  replaced: boolean;
  vertices: Uint8Array;
  indices: Uint8Array;
}

/** A row of the artifact's fronts.parquet that has a front, or nulls beside a piece with none. */
interface HouseRecord {
  house_level_m: number | null;
  body_vertices: Uint8Array;
  body_indices: Uint8Array;
  front_vertices: Uint8Array;
  front_indices: Uint8Array;
  front_faces: Uint8Array;
  door_lng: number | null;
  door_lat: number;
  door_zero_m: number;
  garage_lng: number | null;
  garage_lat: number;
  garage_zero_m: number;
}

function houseOf(r: HouseRecord): HousePiece | null {
  if (r.house_level_m === null) return null;
  const pavement = (lng: number | null, lat: number, zeroM: number): PavementPoint | null =>
    lng === null ? null : { lngLat: [lng, lat], zeroM };
  return {
    body: solidFromBlobs(r.body_vertices, r.body_indices),
    front: frontFromBlobs(r.front_vertices, r.front_indices, r.front_faces),
    levelM: r.house_level_m,
    door: pavement(r.door_lng, r.door_lat, r.door_zero_m),
    garage: pavement(r.garage_lng, r.garage_lat, r.garage_zero_m)
  };
}

function pieceOf(r: PieceRecord & HouseRecord): ArtifactPieceRow {
  const house = houseOf(r);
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
    prismTriangles: r.prism_triangles,
    prismTrianglesNoGround: r.prism_triangles_no_ground,
    mesh: solidFromBlobs(r.vertices, r.indices),
    ...(house && { house })
  };
}

/** The artifact's parquet files (`solidsFilesOf`). */
export interface SolidsFiles {
  buildings: string;
  pieces: string;
  fronts: string;
}

/**
 * The pieces a condition on `pieces.parquet` picks, in artifact order, each house with its front.
 */
export async function readPieces(
  db: Duck,
  files: Pick<SolidsFiles, 'pieces' | 'fronts'>,
  condition = 'true'
): Promise<ArtifactPieceRow[]> {
  const rows = await db.all<PieceRecord & HouseRecord>(`
    WITH picked AS (
      SELECT * FROM read_parquet(${q(files.pieces)}, file_row_number = true) WHERE ${condition}),
    houses AS (
      SELECT bid AS house_bid, parcel_id AS house_lot, level_m AS house_level_m,
             body_vertices, body_indices, front_vertices, front_indices, front_faces,
             door_lng, door_lat, door_zero_m, garage_lng, garage_lat, garage_zero_m
      FROM read_parquet(${q(files.fronts)})
      WHERE fallback IS NULL AND bid IN (SELECT bid FROM picked))
    SELECT picked.* EXCLUDE (file_row_number), houses.* EXCLUDE (house_bid, house_lot)
    FROM picked LEFT JOIN houses ON house_bid = bid AND house_lot IS NOT DISTINCT FROM parcel_id
    ORDER BY file_row_number`);
  return rows.map(pieceOf);
}

/**
 * What the artifact holds of the houses with a record, as `solids` counts them: those with a front
 * (`solids.fronts`) by source and type, and those that keep today's shape by why. {} without any.
 */
async function houseCounts(db: Duck, fronts: string): Promise<Record<string, number>> {
  const rows = await db.all<{ type: string; source: string; fallback: string | null; n: number }>(
    `SELECT type, source, fallback, count(DISTINCT bid)::INTEGER AS n
     FROM read_parquet(${q(fronts)}) GROUP BY ALL ORDER BY ALL`
  );
  if (!rows.length) return {};
  const counts: Record<string, number> = { 'solids.fronts': 0 };
  for (const f of Object.keys(FALLBACK_COUNTS)) counts[`solids.fronts.fallback.${f}`] = 0;
  for (const { type, source, fallback, n } of rows)
    for (const key of fallback ? [`.fallback.${fallback}`] : ['', `.${source}`, `.type.${type}`])
      counts[`solids.fronts${key}`] = (counts[`solids.fronts${key}`] ?? 0) + n;
  return counts;
}

/** The houses with a front that have pieces in more than one z14 tile. */
async function overTheEdge(db: Duck, files: SolidsFiles): Promise<Set<string>> {
  const rows = await db.all<{ bid: string }>(`
    SELECT bid FROM read_parquet(${q(files.pieces)})
    WHERE bid IN (SELECT bid FROM read_parquet(${q(files.fronts)}) WHERE fallback IS NULL)
    GROUP BY bid HAVING count(DISTINCT (tile_x // 2, tile_y // 2)) > 1`);
  return new Set(rows.map((r) => r.bid));
}

/**
 * What `low_export` has of the towers, and of the buildings they stand in for, on no lot: a box
 * each, or one a part. `writeBuildingsTiles` leaves these out of the z12 and z13 buildings tiles.
 */
async function oldOnNoLot(db: Duck, solidPieces: string): Promise<(OldBox & { bid: string })[]> {
  const rows = await db.all<{ bid: string; height_m: number; base_m: number; geometry: string }>(
    `SELECT bid, height_m::DOUBLE AS height_m, base_m::DOUBLE AS base_m, geojson4326 AS geometry
     FROM low_export WHERE ${isTowerOnNoLot(solidPieces)} ORDER BY bid, k`
  );
  return rows.map((r) => ({
    bid: r.bid,
    heightM: r.height_m,
    baseM: r.base_m,
    rings: gridRings(r.geometry)
  }));
}

/**
 * With the artifact's files: check it against render_pieces (a difference is a BuildError), pack
 * its pieces into z14 and z15 tiles one z14 tile at a time and its towers' lots into z12 and z13
 * tiles, decode each tile again and hold it to the artifact (mesh-tile-checks.ts, and
 * front-tile-checks.ts for the house fronts, which needs the ground's file), gzip each and write
 * MESH_TILES_PMTILES into outDir. Returns the counts, a warning for each hand-made tower a fault
 * keeps off the map (`towersNotDrawn`), one naming each of the first mismatched pieces, one for
 * each old box on no lot that the buildings tiles or their input keep of a tower (read from
 * `low_export`, that archive and `buildingsInput`, all made before) and one when the artifact has
 * no piece to draw (so the manifest has no meshTiles). Without the artifact nothing is written.
 */
export async function writeMeshTiles(a: {
  db: Duck;
  files: SolidsFiles | null;
  /** The locked ground.bin; needed where the artifact has a house with a front. */
  groundFile: string | null;
  outDir: string;
  /** BUILDINGS_INPUT, where `writeBuildingsTiles` wrote it. */
  buildingsInput: string;
  profile: MapProfile;
  fixture: boolean;
}): Promise<MeshTilesResult> {
  const { db, files } = a;
  if (!files) return { written: false, counts: {}, warnings: [] };
  const problem =
    (await solidsContentProblem(db, files.pieces)) ?? (await frontsContentProblem(db, files));
  if (problem) throw new BuildError(problem);
  const notDrawn = await towersNotDrawn(db, files);
  const ofHouses = await houseCounts(db, files.fronts);
  const counts = { ...(await solidsCounts(db, files)), ...ofHouses, ...notDrawn.counts };
  const hasFronts = 'solids.fronts' in ofHouses;
  if (hasFronts && !a.groundFile)
    throw new BuildError(`${SOLIDS_ID} has house fronts, and the lock no ground to hold them to`);
  const buildings = hasFronts ? await BuildingRings.read(db) : null;
  const fronts = buildings && {
    checks: new FrontChecks({
      ground: await readGroundBin(a.groundFile!),
      around: (house) => buildings.around(house)
    }),
    overTheEdge: await overTheEdge(db, files)
  };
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
  /** The z14 and z15 tiles with a tower, decoded; a front's part stores normals too. */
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
    if (!isFar(z) && decoded.parts.some((part) => part.normals && !part.walls))
      towerTiles.push(decoded);
    if (z === 15) {
      normalDiffers += check.normalDiffers;
      for (const part of tile.parts) {
        const partVertices = part.vertices.length / MESH_VERTEX_BYTES;
        if (partVertices > MAX_PART_VERTICES) parts32bit++;
        triangles += part.indices.length / 3;
        vertices += partVertices;
      }
    }
    tiles.push({ z: tile.z, x: tile.x, y: tile.y, data });
    return decoded;
  };
  const rowsWhere = (condition: string) => readPieces(db, files, condition);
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
    if (fronts) {
      const near = made.filter((t) => t.z === MESH_TILE_MAX_Z);
      fronts.checks.add(near, rows);
      fronts.checks.judge((bid) => !fronts.overTheEdge.has(bid));
    }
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
  const noLotKept = farRows.length
    ? keptNoLotPieces(polygons, await oldOnNoLot(db, files.pieces), noLotShapes(a.buildingsInput))
    : [];
  const farTiles = FAR_ZOOMS.flatMap((z) =>
    farTilesFromPieces(farRows, z, drawnLots).map((tile) => add(tile, farRows))
  );
  const farCheck = checkFarTiles(farTiles, farRows, drawnLots);
  const towers = await rowsWhere(`method = 'modelled'`);
  counts['mesh_tiles.towers'] = await countOf(
    db,
    `SELECT count(DISTINCT bid) AS n
     FROM ${pieces} p JOIN read_parquet(${q(files.buildings)}) b USING (bid)
     WHERE b.method = 'modelled' AND p.triangles > 0`
  );
  counts['mesh_tiles.towers.not_whole'] = towersNotWhole([...towerTiles, ...farTiles], towers);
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
  if (fronts) {
    fronts.checks.judge();
    // V47 fails on any of the faults, and when the houses are not `solids.fronts`
    const { faults, tally } = fronts.checks;
    counts['mesh_tiles.fronts.open'] = faults.open;
    counts['mesh_tiles.fronts.off_pavement'] = faults.offPavement;
    counts['mesh_tiles.fronts.in_neighbour'] = faults.inNeighbour;
    counts['mesh_tiles.fronts.bare'] = faults.bare;
    counts['mesh_tiles.fronts.over_limit'] = faults.overLimit;
    counts['mesh_tiles.fronts.mismatched'] = faults.mismatched;
    counts['mesh_tiles.fronts.lots_missing'] = faults.lotsMissing;
    counts['mesh_tiles.fronts.houses'] = tally.houses;
    counts['mesh_tiles.fronts.pieces'] = tally.pieces;
    counts['mesh_tiles.fronts.triangles'] = tally.triangles;
    counts['mesh_tiles.fronts.triangles_degenerate'] = tally.frontsFlat;
    counts['mesh_tiles.fronts.body_degenerate'] = tally.bodiesFlat;
    counts['mesh_tiles.fronts.bodies_emptied'] = tally.bodiesEmptied;
    counts['mesh_tiles.fronts.not_polygons'] = buildings.notPolygons;
  }
  // today's prisms less their ground floors, measured by the solids step where the rings are
  counts['mesh_tiles.prism_triangles_no_ground'] = await countOf(
    db,
    `SELECT coalesce(sum(prism_triangles_no_ground), 0)::BIGINT AS n FROM ${pieces}`
  );
  counts['mesh_tiles.over_cap'] = overCap;
  // the map widens its culls by MESH_TILE_OVERHANG: V43 fails on a piece past it
  counts['mesh_tiles.max_overhang'] = maxOverhang;
  counts['mesh_tiles.over_overhang'] = overOverhang;
  const warnings = [...notDrawn.warnings, ...noLotKept, ...problems.slice(0, MISMATCH_WARNINGS)];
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
          ...(p.normals ? { normals: hex(new Uint8Array(p.normals.buffer)) } : {}),
          ...(p.walls ? { walls: hex(p.walls) } : {})
        }))
      })
    );
  }
  return lines.join('\n') + '\n';
}
