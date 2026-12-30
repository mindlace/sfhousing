/**
 * The volume and the footprint of a building's piece, from the mesh the build's solids hold
 * (docs/dev/lot-solids.md, "The blobs"), in metres.
 */

export interface Mesh {
  /** 14 bytes a vertex: int32 x and y in grid steps, uint16 z in decimetres, 4 bytes of light. */
  vertices: Uint8Array;
  /** uint32, three a triangle. */
  indices: Uint8Array;
  /** The y of the mesh's middle, in grid steps: what sets the length of a step. */
  centreY: number;
}
export interface Volume {
  /** Cubic metres. */
  volume: number;
  /** Square metres. */
  footprint: number;
  /** Metres from the ground of the building to its highest corner. */
  top: number;
}

const VERTEX_BYTES = 14;
const TRIANGLE_BYTES = 12;
/** The grid is the world in this many steps a side, y to the south. */
const GRID = 2 ** 28;
const EQUATOR_METRES = 40_075_016.686;

/** Metres a grid step at a y of the grid. */
function stepAt(y: number): number {
  const north = Math.PI * (1 - (2 * y) / GRID);
  return (EQUATOR_METRES / GRID) * Math.cos(Math.atan(Math.sinh(north)));
}

/** Calls `each` with every triangle's area on the plan and its corners' heights in decimetres. */
function plan(p: Mesh, each: (area: number, z: [number, number, number]) => void): void {
  if (p.vertices.length === 0) return;
  const at = new DataView(p.vertices.buffer, p.vertices.byteOffset, p.vertices.byteLength);
  const index = new DataView(p.indices.buffer, p.indices.byteOffset, p.indices.byteLength);
  const step = stepAt(p.centreY);
  const corner = (i: number): [x: number, y: number, z: number] => {
    const v = index.getUint32(i, true) * VERTEX_BYTES;
    return [at.getInt32(v, true), at.getInt32(v + 4, true), at.getUint16(v + 8, true)];
  };
  for (let t = 0; t < p.indices.length; t += TRIANGLE_BYTES) {
    const [a, b, c] = [corner(t), corner(t + 4), corner(t + 8)];
    const twice = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
    each((twice / 2) * step * step, [a[2], b[2], c[2]]);
  }
}

/**
 * Of a closed mesh: the prisms under its triangles, added where one faces up and taken off where
 * it faces down. The footprint is what faces up, so a part over another's air counts beside it.
 */
export function meshVolume(p: Mesh): Volume {
  let volume = 0;
  let footprint = 0;
  let top = 0;
  plan(p, (area, z) => {
    volume += (area * (z[0] + z[1] + z[2])) / 30;
    if (area > 0) footprint += area;
    top = Math.max(top, z[0] / 10, z[1] / 10, z[2] / 10);
  });
  return { volume, footprint, top };
}

/**
 * Of a piece whose mesh is its boxes and not their union, as one the mesher could not close: each
 * box is a prism of its own, so the volumes add, and only the boxes on the ground are footprint.
 */
export function boxesVolume(p: Mesh, boxes: readonly { base_m: number | null }[]): Volume {
  const ground = Math.round(10 * Math.min(...boxes.map((b) => b.base_m ?? 0)));
  let footprint = 0;
  plan(p, (area, z) => {
    if (area < 0 && z.every((h) => h === ground)) footprint -= area;
  });
  return { ...meshVolume(p), footprint };
}
