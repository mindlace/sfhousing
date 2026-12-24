// A front's mesh as the blobs fronts.parquet stores, little-endian: vertices (int32 x, int32 y on the
// global grid, int16 z in decimetres or the foot mark, int8 ×3 normal, uint8 gradient, uint16 along,
// uint32 face), uint32 indices, and the faces as `writeWall` writes them, with no along.
import { readWall, WALL_BYTES, writeWall } from '../../../src/lib/data/front-faces.js';
import type { FrontMesh } from './join.js';

export const FRONT_VERTEX_BYTES = 20;
const INDEX_BYTES = 4;

export function frontToBlobs(m: FrontMesh): { vertices: Buffer; indices: Buffer; faces: Buffer } {
  const vertices = Buffer.alloc(m.x.length * FRONT_VERTEX_BYTES);
  for (let v = 0; v < m.x.length; v++) {
    const at = v * FRONT_VERTEX_BYTES;
    vertices.writeInt32LE(m.x[v], at);
    vertices.writeInt32LE(m.y[v], at + 4);
    vertices.writeInt16LE(m.zDm[v], at + 8);
    for (let k = 0; k < 3; k++) vertices.writeInt8(m.normals[3 * v + k], at + 10 + k);
    vertices.writeUInt8(m.gradient[v], at + 13);
    vertices.writeUInt16LE(m.alongCm[v], at + 14);
    vertices.writeUInt32LE(m.faceOf[v], at + 16);
  }
  const indices = Buffer.alloc(m.indices.length * INDEX_BYTES);
  m.indices.forEach((index, i) => indices.writeUInt32LE(index, i * INDEX_BYTES));
  const faces = Buffer.alloc(m.faces.length * WALL_BYTES);
  const view = new DataView(faces.buffer, faces.byteOffset, faces.byteLength);
  m.faces.forEach((face, f) => writeWall(view, f * WALL_BYTES, 0, face));
  return { vertices, indices, faces };
}

const viewOf = (b: Uint8Array): DataView => new DataView(b.buffer, b.byteOffset, b.byteLength);

function countOf(what: string, bytes: Uint8Array, each: number): number {
  if (bytes.length % each !== 0)
    throw new Error(`front blob: ${bytes.length} ${what} bytes are not whole ${what}s`);
  return bytes.length / each;
}

/** Throws on blobs that are not whole, an index past the vertices and a face past the faces. */
export function frontFromBlobs(
  vertices: Uint8Array,
  indices: Uint8Array,
  faces: Uint8Array
): FrontMesh {
  const count = countOf('vertex', vertices, FRONT_VERTEX_BYTES);
  const [at, index, wall] = [viewOf(vertices), viewOf(indices), viewOf(faces)];
  const m: FrontMesh = {
    x: new Int32Array(count),
    y: new Int32Array(count),
    zDm: new Int16Array(count),
    normals: new Int8Array(3 * count),
    gradient: new Uint8Array(count),
    indices: new Uint32Array(countOf('index', indices, INDEX_BYTES)),
    alongCm: new Uint16Array(count),
    faceOf: new Uint32Array(count),
    faces: Array.from(
      { length: countOf('face', faces, WALL_BYTES) },
      (_, f) => readWall(wall, f * WALL_BYTES).face
    )
  };
  for (let v = 0; v < count; v++) {
    const from = v * FRONT_VERTEX_BYTES;
    m.x[v] = at.getInt32(from, true);
    m.y[v] = at.getInt32(from + 4, true);
    m.zDm[v] = at.getInt16(from + 8, true);
    for (let k = 0; k < 3; k++) m.normals[3 * v + k] = at.getInt8(from + 10 + k);
    m.gradient[v] = at.getUint8(from + 13);
    m.alongCm[v] = at.getUint16(from + 14, true);
    m.faceOf[v] = at.getUint32(from + 16, true);
    if (m.faceOf[v] >= m.faces.length)
      throw new Error(`front blob: face ${m.faceOf[v]} past ${m.faces.length} faces`);
  }
  for (let i = 0; i < m.indices.length; i++) {
    m.indices[i] = index.getUint32(i * INDEX_BYTES, true);
    if (m.indices[i] >= count)
      throw new Error(`front blob: index ${m.indices[i]} past ${count} vertices`);
  }
  return m;
}
