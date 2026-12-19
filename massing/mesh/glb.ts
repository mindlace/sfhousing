import type { ModelMesh } from './types';

const MAGIC = 0x46546c67;
const JSON_CHUNK = 0x4e4f534a;
const BIN_CHUNK = 0x004e4942;
const FLOAT = 5126;
const UNSIGNED_SHORT = 5123;
const UNSIGNED_INT = 5125;
const ARRAY_BUFFER = 34962;
const ELEMENT_ARRAY_BUFFER = 34963;

const padded = (length: number): number => Math.ceil(length / 4) * 4;

/**
 * One mesh, one primitive, POSITION and NORMAL and indices, as a glb the map's `readGlb` reads.
 * The mesh is z up (x east, y north) and glTF is y up, so a point goes to `(x, z, -y)`, which
 * `readGlb` turns back to `(x, y, z)` (a rotation: winding and normals keep their meaning).
 */
export function writeGlb(mesh: ModelMesh): Uint8Array {
  const count = mesh.positions.length / 3;
  const positions = new Float32Array(mesh.positions.length);
  const normals = new Float32Array(mesh.normals.length);
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  for (let k = 0; k < count; k++) {
    const at = k * 3;
    const point = [mesh.positions[at], mesh.positions[at + 2], -mesh.positions[at + 1]];
    positions.set(point, at);
    normals.set([mesh.normals[at], mesh.normals[at + 2], -mesh.normals[at + 1]], at);
    for (let axis = 0; axis < 3; axis++) {
      low[axis] = Math.min(low[axis], point[axis]);
      high[axis] = Math.max(high[axis], point[axis]);
    }
  }
  const wide = mesh.indices instanceof Uint32Array;
  const indexBytes = mesh.indices.length * (wide ? 4 : 2);
  const positionEnd = positions.byteLength;
  const normalEnd = positionEnd + normals.byteLength;
  const binLength = padded(normalEnd + indexBytes);

  const gltf = {
    asset: { version: '2.0', generator: 'massing' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, mode: 4 }] }],
    accessors: [
      { bufferView: 0, componentType: FLOAT, count, type: 'VEC3', min: low, max: high },
      { bufferView: 1, componentType: FLOAT, count, type: 'VEC3' },
      {
        bufferView: 2,
        componentType: wide ? UNSIGNED_INT : UNSIGNED_SHORT,
        count: mesh.indices.length,
        type: 'SCALAR'
      }
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: positionEnd, target: ARRAY_BUFFER },
      { buffer: 0, byteOffset: positionEnd, byteLength: normals.byteLength, target: ARRAY_BUFFER },
      {
        buffer: 0,
        byteOffset: normalEnd,
        byteLength: indexBytes,
        target: ELEMENT_ARRAY_BUFFER
      }
    ],
    buffers: [{ byteLength: binLength }]
  };
  const json = new TextEncoder().encode(JSON.stringify(gltf));
  const jsonLength = padded(json.length);

  const out = new Uint8Array(12 + 8 + jsonLength + 8 + binLength);
  const view = new DataView(out.buffer);
  view.setUint32(0, MAGIC, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, out.length, true);
  view.setUint32(12, jsonLength, true);
  view.setUint32(16, JSON_CHUNK, true);
  out.fill(0x20, 20, 20 + jsonLength);
  out.set(json, 20);
  const binHeader = 20 + jsonLength;
  view.setUint32(binHeader, binLength, true);
  view.setUint32(binHeader + 4, BIN_CHUNK, true);
  const bin = binHeader + 8;
  out.set(new Uint8Array(positions.buffer), bin);
  out.set(new Uint8Array(normals.buffer), bin + positionEnd);
  out.set(
    new Uint8Array(mesh.indices.buffer, mesh.indices.byteOffset, indexBytes),
    bin + normalEnd
  );
  return out;
}
