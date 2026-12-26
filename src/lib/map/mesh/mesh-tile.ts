import type { GroundGrid } from '../../data/ground-codec';
import {
  MESH_VERTEX_BYTES,
  MeshTileError,
  WALL_NORMAL_Z,
  decodeMeshTile,
  type MeshTilePart,
  type MeshTilePiece
} from '../../data/mesh-tile';
import { tileUnitMetres } from '../../data/mesh-grid';
import {
  buildingGround,
  levelFrontFeet,
  standFrontVertices,
  standVertices,
  type TileGround
} from './ground-bits';
import type { MeshPart, TileMeshData, TileRef } from './types';

/**
 * One prebuilt mesh tile as the layer's tile data: each part's vertices, indices and, in a tower's
 * or a front's part, normals and walls in buffers of their own (the transfer list's), each lot
 * without its pieces (the page reads none), and the triangles of every part. With `grid`, each
 * piece stands on its own ground; without one, a front's foot is at its base. Throws a
 * MeshTileError for a malformed tile or one that is not `ref`'s.
 */
export function tileMeshFromMeshTile(
  bytes: Uint8Array,
  ref: TileRef,
  grid: GroundGrid | null = null
): TileMeshData {
  const tile = decodeMeshTile(bytes);
  if (tile.z !== ref.z || tile.x !== ref.x || tile.y !== ref.y) {
    throw new MeshTileError(
      `asked for ${ref.z}/${ref.x}/${ref.y}, the tile is ${tile.z}/${tile.x}/${tile.y}`
    );
  }
  let triangles = 0;
  const parts = tile.parts.map((p): MeshPart => {
    triangles += p.indices.length / 3;
    if (grid) standPieces(p, { grid, tile: ref, extent: tile.extent });
    else if (p.walls) levelFrontFeet(viewOf(p.vertices));
    return {
      // The codec writes both into buffers of their own, so each is a whole buffer already.
      vertices: wholeBuffer(p.vertices),
      indices: p.indices,
      lots: p.lots.map(({ key, parcelId, cx, cy, heightM, hs, boxes }) => ({
        key,
        parcelId,
        cx,
        cy,
        heightM,
        hs,
        boxes
      })),
      ...(p.normals && { normals: wholeBuffer(p.normals) }),
      ...(p.walls && { walls: wholeBuffer(p.walls) })
    };
  });
  return { z: tile.z, x: tile.x, y: tile.y, extent: tile.extent, parts, triangles };
}

const viewOf = ({ buffer, byteOffset, byteLength }: Uint8Array): DataView =>
  new DataView(buffer, byteOffset, byteLength);

function standPieces(part: MeshTilePart, ground: TileGround): void {
  const dv = viewOf(part.vertices);
  const pieces = part.lots.flatMap((lot) => lot.pieces);
  const isFront = part.walls !== undefined;
  const { roofCorners, outlines } = readFaces(dv, part.indices, pieces, ground, isFront);
  for (const piece of pieces) {
    const under = buildingGround(ground, piece, () => footprintOf(outlines.get(piece)!));
    const end = piece.firstVertex + piece.vertexCount;
    if (isFront) standFrontVertices(dv, piece.firstVertex, end, under, ground);
    else standVertices(dv, piece.firstVertex, end, under, ground, roofCorners);
  }
}

type Point = { x: number; y: number };

/** What a piece with no stored ground shows of its footprint. */
interface Outline {
  /** Its lowest level, decimetres above its base. */
  lowest: number;
  west: number;
  north: number;
  east: number;
  south: number;
  /** The edges its faces have at that level. */
  edges: [Point, Point][];
}

/**
 * One pass over a part's triangles: the vertices at z 0 that a sloping, upward face uses (1 in
 * `roofCorners`), and the outline of each piece with no stored ground. A wall is the shader's, by
 * the same normal in metres; a level face has its three corners at one z, as the ground floors the
 * tiles drop do. A front's levels are signed, its foot mark under them all, and its roof corners
 * mean nothing: a 0 is no foot there.
 */
function readFaces(
  dv: DataView,
  indices: Uint16Array | Uint32Array,
  pieces: MeshTilePiece[],
  { tile, extent }: TileGround,
  isFront: boolean
): { roofCorners: Uint8Array; outlines: Map<MeshTilePiece, Outline> } {
  const xOf = (v: number) => dv.getInt16(v * MESH_VERTEX_BYTES, true);
  const yOf = (v: number) => dv.getInt16(v * MESH_VERTEX_BYTES + 2, true);
  const levelOf = isFront
    ? (v: number) => dv.getInt16(v * MESH_VERTEX_BYTES + 4, true)
    : (v: number) => dv.getUint16(v * MESH_VERTEX_BYTES + 4, true);

  const outlines = new Map<MeshTilePiece, Outline>();
  // by vertex; null when every piece has its ground
  let outlineAt: (Outline | undefined)[] | null = null;
  for (const piece of pieces) {
    if (piece.groundM !== null && piece.groundMinM !== null) continue;
    const [low, high] = [Infinity, -Infinity];
    const o: Outline = { lowest: low, west: low, north: low, east: high, south: high, edges: [] };
    outlineAt ??= new Array<Outline | undefined>(dv.byteLength / MESH_VERTEX_BYTES);
    for (let v = piece.firstVertex; v < piece.firstVertex + piece.vertexCount; v++) {
      o.lowest = Math.min(o.lowest, levelOf(v));
      [o.west, o.north] = [Math.min(o.west, xOf(v)), Math.min(o.north, yOf(v))];
      [o.east, o.south] = [Math.max(o.east, xOf(v)), Math.max(o.south, yOf(v))];
      outlineAt[v] = o;
    }
    outlines.set(piece, o);
  }

  const roofCorners = new Uint8Array(dv.byteLength / MESH_VERTEX_BYTES);
  const unitMetres = tileUnitMetres(tile.z, tile.y, extent);
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i];
    const b = indices[i + 1];
    const c = indices[i + 2];
    const aLevel = levelOf(a);
    const bLevel = levelOf(b);
    const cLevel = levelOf(c);
    const outline = outlineAt?.[a];
    if (outline) {
      const low = [a, b, c].filter((v) => levelOf(v) === outline.lowest);
      // all three: a floor
      if (low.length === 2) {
        const [p, q] = low.map((v) => ({ x: xOf(v), y: yOf(v) }));
        outline.edges.push([p, q]);
      }
    }
    if (aLevel !== 0 && bLevel !== 0 && cLevel !== 0) continue;
    if (aLevel === bLevel && bLevel === cLevel) continue;
    const ux = (xOf(b) - xOf(a)) * unitMetres;
    const uy = (yOf(b) - yOf(a)) * unitMetres;
    const wx = (xOf(c) - xOf(a)) * unitMetres;
    const wy = (yOf(c) - yOf(a)) * unitMetres;
    const up = ux * wy - uy * wx;
    if (up <= 0) continue; // undersides, and most walls
    const uz = (bLevel - aLevel) / 10;
    const wz = (cLevel - aLevel) / 10;
    if (up < WALL_NORMAL_Z * Math.hypot(uy * wz - uz * wy, uz * wx - ux * wz, up)) continue;
    if (aLevel === 0) roofCorners[a] = 1;
    if (bLevel === 0) roofCorners[b] = 1;
    if (cLevel === 0) roofCorners[c] = 1;
  }
  return { roofCorners, outlines };
}

/**
 * An outline as rings for an even-odd reading: each edge with one shared point, so the edges need
 * not be put in order. With no edge, its bounding box.
 */
function footprintOf({ west, north, east, south, edges }: Outline): Point[][] {
  const middle = { x: (west + east) / 2, y: (north + south) / 2 };
  if (edges.length) return edges.map(([p, q]) => [middle, p, q]);
  return [
    [
      { x: west, y: north },
      { x: east, y: north },
      { x: east, y: south },
      { x: west, y: south }
    ]
  ];
}

/** The view's bytes as an ArrayBuffer of their own, copied only when the view is not one. */
function wholeBuffer(view: Uint8Array | Int8Array): ArrayBuffer {
  const { buffer, byteOffset, byteLength } = view;
  if (buffer instanceof ArrayBuffer && byteOffset === 0 && buffer.byteLength === byteLength) {
    return buffer;
  }
  return view.slice().buffer as ArrayBuffer;
}
