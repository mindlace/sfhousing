/**
 * The volume and the footprint of a building's piece, from the mesh the build's solids hold
 * (docs/dev/lot-solids.md, "The blobs"), in metres.
 */
import { areaPaths, FillRule, union, type Path64 } from 'clipper2-ts';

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
  /** Square metres of ground it covers, with what it is held over. */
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

/** A triangle on the plan. */
interface Face {
  /** In a hundredth of a grid step, from the mesh's first vertex. */
  corners: Path64;
  /** Decimetres. */
  z: number[];
  /** Square grid steps: positive where it faces up. */
  area: number;
}
/** So that where two edges cross is not rounded to a whole step. */
const FINE = 100;

function facesOf({ vertices, indices }: Mesh): Face[] {
  if (vertices.length === 0) return [];
  const at = new DataView(vertices.buffer, vertices.byteOffset, vertices.byteLength);
  const index = new DataView(indices.buffer, indices.byteOffset, indices.byteLength);
  const [x0, y0] = [at.getInt32(0, true), at.getInt32(4, true)];
  const faces: Face[] = [];
  for (let t = 0; t < indices.length; t += TRIANGLE_BYTES) {
    const starts = [t, t + 4, t + 8].map((i) => index.getUint32(i, true) * VERTEX_BYTES);
    const corners = starts.map((v) => ({
      x: (at.getInt32(v, true) - x0) * FINE,
      y: (at.getInt32(v + 4, true) - y0) * FINE
    }));
    const [a, b, c] = corners;
    const twice = (b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y);
    const z = starts.map((v) => at.getUint16(v + 8, true));
    faces.push({ corners, z, area: twice / 2 / FINE ** 2 });
  }
  return faces;
}

/**
 * The volume is the prisms under the triangles, added where one faces up and taken off where it
 * faces down: right for a closed mesh, and for a piece the mesher could not close, whose mesh is
 * its boxes as so many prisms. The footprint is the outline of what faces up, so a roof under a
 * part held over it, or under the box that stands on it, counts once.
 */
export function meshVolume(p: Mesh): Volume {
  const faces = facesOf(p);
  const step = stepAt(p.centreY);
  let ground = Infinity;
  let top = 0;
  for (const { z } of faces) {
    ground = Math.min(ground, ...z);
    top = Math.max(top, ...z);
  }
  const roofs = faces.filter((f) => f.area > 0);
  const held = faces.some((f) => f.area < 0 && f.z.some((z) => z > ground));
  const covered = held
    ? areaPaths(
        union(
          roofs.map((f) => f.corners),
          FillRule.NonZero
        )
      ) /
      FINE ** 2
    : roofs.reduce((sum, f) => sum + f.area, 0);
  const volume = faces.reduce((sum, f) => sum + (f.area * (f.z[0] + f.z[1] + f.z[2])) / 30, 0);
  return { volume: volume * step ** 2, footprint: covered * step ** 2, top: top / 10 };
}
