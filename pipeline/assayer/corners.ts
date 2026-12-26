// Triangle corners in a shape file's frame, nine numbers a triangle, as the measuring reads them.
import type { LocalMesh } from '../lib/towers/solids.js';

export const cornersOf = (mesh: LocalMesh): Float64Array =>
  Float64Array.from(
    [...mesh.indices].flatMap((v) => [...mesh.positions.subarray(3 * v, 3 * v + 3)])
  );

/** The numbers as little-endian float64. */
export function bytesOf(corners: Float64Array): Buffer {
  const bytes = Buffer.alloc(corners.length * 8);
  corners.forEach((v, i) => bytes.writeDoubleLE(v, i * 8));
  return bytes;
}
