import type { GroundGrid } from '../../data/ground-codec';
import {
  MESH_VERTEX_BYTES,
  MeshTileError,
  decodeMeshTile,
  type MeshTilePart,
  type MeshTilePiece
} from '../../data/mesh-tile';
import { buildingGround, standVertices, type TileGround } from './ground-bits';
import type { MeshPart, TileMeshData, TileRef } from './types';

/**
 * One prebuilt mesh tile as the layer's tile data: each part's vertices and indices in buffers
 * of their own (the transfer list's), each lot without its pieces (the page reads none), and the
 * triangles of every part. With `grid`, each piece stands on its own ground. Throws a MeshTileError
 * for a malformed tile or one that is not `ref`'s.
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
      }))
    };
  });
  return { z: tile.z, x: tile.x, y: tile.y, extent: tile.extent, parts, triangles };
}

function standPieces(part: MeshTilePart, ground: TileGround): void {
  const { buffer, byteOffset, byteLength } = part.vertices;
  const dv = new DataView(buffer, byteOffset, byteLength);
  for (const lot of part.lots)
    for (const piece of lot.pieces) {
      const under = buildingGround(ground, piece, () => footprintOf(dv, part.indices, piece));
      standVertices(dv, piece.firstVertex, piece.firstVertex + piece.vertexCount, under, ground);
    }
}

/**
 * The outline a piece's walls have at its lowest level, as rings for an even-odd reading: each
 * edge of it with one shared point, so the edges need not be put in order. A piece with no such
 * wall gives its bounding box.
 */
function footprintOf(
  dv: DataView,
  indices: Uint16Array | Uint32Array,
  { firstVertex, vertexCount }: MeshTilePiece
): { x: number; y: number }[][] {
  const end = firstVertex + vertexCount;
  const point = (v: number) => ({
    x: dv.getInt16(v * MESH_VERTEX_BYTES, true),
    y: dv.getInt16(v * MESH_VERTEX_BYTES + 2, true)
  });
  const level = (v: number) => dv.getUint16(v * MESH_VERTEX_BYTES + 4, true);
  let lowest = Infinity;
  let [west, north, east, south] = [Infinity, Infinity, -Infinity, -Infinity];
  for (let v = firstVertex; v < end; v++) {
    const { x, y } = point(v);
    lowest = Math.min(lowest, level(v));
    [west, north] = [Math.min(west, x), Math.min(north, y)];
    [east, south] = [Math.max(east, x), Math.max(south, y)];
  }
  const middle = { x: (west + east) / 2, y: (north + south) / 2 };
  const rings: { x: number; y: number }[][] = [];
  for (let i = 0; i < indices.length; i += 3) {
    if (indices[i] < firstVertex || indices[i] >= end) continue;
    const low = [indices[i], indices[i + 1], indices[i + 2]].filter((v) => level(v) === lowest);
    // all three: a floor
    if (low.length === 2) rings.push([middle, point(low[0]), point(low[1])]);
  }
  if (rings.length) return rings;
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
function wholeBuffer(view: Uint8Array): ArrayBuffer {
  const { buffer, byteOffset, byteLength } = view;
  if (buffer instanceof ArrayBuffer && byteOffset === 0 && buffer.byteLength === byteLength) {
    return buffer;
  }
  return view.slice().buffer as ArrayBuffer;
}
