import { MeshTileError, decodeMeshTile } from '../../data/mesh-tile';
import type { MeshPart, TileMeshData, TileRef } from './types';

/**
 * One prebuilt mesh tile as the layer's tile data: each part's vertices and indices in buffers
 * of their own (the transfer list's), each lot without its pieces (nothing reads them yet), and
 * the triangles of every part. Throws a MeshTileError for a malformed tile or one that is not
 * `ref`'s.
 */
export function tileMeshFromMeshTile(bytes: Uint8Array, ref: TileRef): TileMeshData {
  const tile = decodeMeshTile(bytes);
  if (tile.z !== ref.z || tile.x !== ref.x || tile.y !== ref.y) {
    throw new MeshTileError(
      `asked for ${ref.z}/${ref.x}/${ref.y}, the tile is ${tile.z}/${tile.x}/${tile.y}`
    );
  }
  let triangles = 0;
  const parts = tile.parts.map((p): MeshPart => {
    triangles += p.indices.length / 3;
    return {
      // The codec slices both out of the tile's bytes, so each owns a whole buffer already.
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

/** The view's bytes as an ArrayBuffer of their own, copied only when the view is not one. */
function wholeBuffer(view: Uint8Array): ArrayBuffer {
  const { buffer, byteOffset, byteLength } = view;
  if (buffer instanceof ArrayBuffer && byteOffset === 0 && buffer.byteLength === byteLength) {
    return buffer;
  }
  return view.slice().buffer as ArrayBuffer;
}
