// A solid as the two blobs the artifact's parquet stores: vertices (int32 x, int32 y on the global
// grid, uint16 z in decimetres, int8 ×3 normal, uint8 gradient) and uint32 indices, little-endian.
import type { SolidMesh } from '../../../src/lib/solids/piece';

/** Bytes a vertex: int32 x, int32 y, uint16 zDm, int8 ×3 normal, uint8 gradient. */
export const SOLID_VERTEX_BYTES = 14;
const INDEX_BYTES = 4;

export function solidToBlobs(m: SolidMesh): { vertices: Buffer; indices: Buffer } {
  const count = m.x.length;
  const vertices = Buffer.alloc(count * SOLID_VERTEX_BYTES);
  for (let v = 0; v < count; v++) {
    const at = v * SOLID_VERTEX_BYTES;
    vertices.writeInt32LE(m.x[v], at);
    vertices.writeInt32LE(m.y[v], at + 4);
    vertices.writeUInt16LE(m.zDm[v], at + 8);
    vertices.writeInt8(m.normals[3 * v], at + 10);
    vertices.writeInt8(m.normals[3 * v + 1], at + 11);
    vertices.writeInt8(m.normals[3 * v + 2], at + 12);
    vertices.writeUInt8(m.gradient[v], at + 13);
  }
  const indices = Buffer.alloc(m.indices.length * INDEX_BYTES);
  for (let i = 0; i < m.indices.length; i++) indices.writeUInt32LE(m.indices[i], i * INDEX_BYTES);
  return { vertices, indices };
}

export function solidFromBlobs(vertices: Uint8Array, indices: Uint8Array): SolidMesh {
  if (vertices.length % SOLID_VERTEX_BYTES !== 0)
    throw new Error(`solid blob: ${vertices.length} vertex bytes are not whole vertices`);
  if (indices.length % INDEX_BYTES !== 0)
    throw new Error(`solid blob: ${indices.length} index bytes are not whole indices`);
  const count = vertices.length / SOLID_VERTEX_BYTES;
  const view = new DataView(vertices.buffer, vertices.byteOffset, vertices.byteLength);
  const m: SolidMesh = {
    x: new Int32Array(count),
    y: new Int32Array(count),
    zDm: new Uint16Array(count),
    normals: new Int8Array(count * 3),
    gradient: new Uint8Array(count),
    indices: new Uint32Array(indices.length / INDEX_BYTES)
  };
  for (let v = 0; v < count; v++) {
    const at = v * SOLID_VERTEX_BYTES;
    m.x[v] = view.getInt32(at, true);
    m.y[v] = view.getInt32(at + 4, true);
    m.zDm[v] = view.getUint16(at + 8, true);
    m.normals[3 * v] = view.getInt8(at + 10);
    m.normals[3 * v + 1] = view.getInt8(at + 11);
    m.normals[3 * v + 2] = view.getInt8(at + 12);
    m.gradient[v] = view.getUint8(at + 13);
  }
  const indexView = new DataView(indices.buffer, indices.byteOffset, indices.byteLength);
  for (let i = 0; i < m.indices.length; i++) {
    const index = indexView.getUint32(i * INDEX_BYTES, true);
    if (index >= count) throw new Error(`solid blob: index ${index} past ${count} vertices`);
    m.indices[i] = index;
  }
  return m;
}

/** The two blobs as base64, as a kept result holds a mesh. */
export interface PackedMesh {
  vertices: string;
  indices: string;
}

export function packMesh(m: SolidMesh): PackedMesh {
  const { vertices, indices } = solidToBlobs(m);
  return { vertices: vertices.toString('base64'), indices: indices.toString('base64') };
}

export const unpackMesh = ({ vertices, indices }: PackedMesh): SolidMesh =>
  solidFromBlobs(Buffer.from(vertices, 'base64'), Buffer.from(indices, 'base64'));
