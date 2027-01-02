// Packs the artifact's pieces into mesh tiles (src/lib/data/mesh-tile.ts), and reads nothing: what a
// kept result of the near tiles depends on (mesh-tile-work.ts) is this code and the pieces. How a
// tile is made up is said in steps/mesh-tiles.ts.
import {
  GRID_EXTENT,
  MAX_LOTS_PER_PART,
  MAX_PART_VERTICES,
  MESH_TILE_MAX_Z,
  MESH_TILE_MIN_Z,
  MESH_VERTEX_BYTES,
  MeshTileError,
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
import type { ArtifactPieceRow } from '../steps/mesh-tiles';
import { BuildError } from './build-error';
import type { FrontMesh } from './front-kit/join';
import { weldPiece, type WeldedPiece } from './mesh-weld';
import { SOLIDS_ID } from './solids/artifact';

/** A piece's name in what the build says of it. */
export const pieceName = (bid: string, parcelId: string | null): string =>
  `${bid}|${parcelId ?? '~'}`;
const lotKeyOf = (p: ArtifactPieceRow): string => p.parcelId ?? `~${p.bid}/${p.ordinal}`;

/** The zooms whose tiles hold only the lots with a tower, nearest first. */
export const FAR_ZOOMS = [13, 12] as const;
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
