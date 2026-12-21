// Small solids for the repair and assembly tests: closed prisms, the same with triangles taken
// away, and one tilted face. Plain grid steps from the origin, y south, as `SolidMesh` holds them.
import { prismsSolid, type SolidMesh } from '../../src/lib/solids/piece';
import type { StructuralMesh } from '../lib/solids/repair.js';

type Pt = [number, number];

/** The z component of cross(b − a, c − a) of triangle `t` in grid steps: twice its plan area. */
function crossZ(m: SolidMesh, t: number): number {
  const [a, b, c] = [m.indices[t], m.indices[t + 1], m.indices[t + 2]];
  return (m.x[b] - m.x[a]) * (m.y[c] - m.y[a]) - (m.y[b] - m.y[a]) * (m.x[c] - m.x[a]);
}

/** A box `sideSteps` square from the origin, `heightM` tall: `prismsSolid` of the square. */
export function cube(sideSteps = 10, heightM = 1): SolidMesh {
  const square: Pt[] = [
    [0, 0],
    [sideSteps, 0],
    [sideSteps, sideSteps],
    [0, sideSteps]
  ];
  return prismsSolid([{ rings: [square], baseM: 0, heightM }]);
}

/** The offset into `indices` of the first triangle whose stored normal points up. */
export function roofTriangleIndex(m: SolidMesh): number {
  for (let t = 0; t < m.indices.length; t += 3) if (m.normals[3 * m.indices[t] + 2] > 0) return t;
  throw new Error('no up-facing triangle');
}

/** The mesh with the triangle at offset `t` taken away; the vertices stay. */
export function withoutTriangle(m: SolidMesh, t: number): SolidMesh {
  const indices = new Uint32Array(m.indices.length - 3);
  indices.set(m.indices.subarray(0, t));
  indices.set(m.indices.subarray(t + 3), t);
  return { ...m, indices };
}

/** The mesh with every up-facing triangle (stored normal z > 0) taken away. */
export function withoutRoof(m: SolidMesh): SolidMesh {
  const kept: number[] = [];
  for (let t = 0; t < m.indices.length; t += 3)
    if (m.normals[3 * m.indices[t] + 2] <= 0) kept.push(...m.indices.subarray(t, t + 3));
  return { ...m, indices: Uint32Array.from(kept) };
}

/**
 * The mesh with its first up-facing triangle split in two at the midpoint of its first edge (on
 * whole steps: `cube`'s sides are even), the face beyond that edge left whole: a seam, a hole of
 * three corners on one line.
 */
export function withRoofSeam(m: SolidMesh): SolidMesh {
  const t = roofTriangleIndex(m);
  const [a, b, c] = [m.indices[t], m.indices[t + 1], m.indices[t + 2]];
  const mid = m.x.length;
  const grow = <T extends Int32Array | Uint16Array | Int8Array | Uint8Array>(
    values: T,
    extra: number[]
  ): T => {
    const out = new (values.constructor as new (n: number) => T)(values.length + extra.length);
    out.set(values);
    out.set(extra, values.length);
    return out;
  };
  const indices = new Uint32Array(m.indices.length + 3);
  indices.set(m.indices);
  indices.set([a, mid, c], t);
  indices.set([mid, b, c], m.indices.length);
  return {
    x: grow(m.x, [(m.x[a] + m.x[b]) / 2]),
    y: grow(m.y, [(m.y[a] + m.y[b]) / 2]),
    zDm: grow(m.zDm, [m.zDm[a]]),
    normals: grow(m.normals, [...m.normals.subarray(3 * a, 3 * a + 3)]),
    gradient: grow(m.gradient, [m.gradient[a]]),
    indices
  };
}

/** The plan area of the up-facing triangles (by their winding), in square grid steps. */
export function upFacingArea(m: SolidMesh): number {
  let area = 0;
  for (let t = 0; t < m.indices.length; t += 3) {
    const z = crossZ(m, t);
    if (z > 0) area += z / 2;
  }
  return area;
}

/** A prism on a regular polygon of `corners` corners, `radiusSteps` round the origin, rounded. */
export function polygonPrism(corners: number, radiusSteps: number, heightM: number): SolidMesh {
  const ring = Array.from({ length: corners }, (_, i): Pt => {
    const angle = (2 * Math.PI * i) / corners;
    return [Math.round(radiusSteps * Math.cos(angle)), Math.round(radiusSteps * Math.sin(angle))];
  });
  return prismsSolid([{ rings: [ring], baseM: 0, heightM }]);
}

/** The metres a grid step spans in `tiltedFace`: the repair tests' unit. */
const TILTED_UNIT_METRES = 0.12;
/** The tilted face's run in grid steps: 60 m at 0.12 m a step. */
const TILTED_RUN_STEPS = 500;

/**
 * One up-facing triangle tilted from horizontal by `degrees` at 0.12 m a grid step: an edge of
 * 500 steps along x at z 0 and its third corner 500 steps south, raised to the tilt (rounded to
 * whole decimetres, so up to about 89.4°). Wound so cross(b − a, c − a) faces up and out; normal
 * stored ×127.
 */
export function tiltedFace(degrees: number): SolidMesh {
  const runM = TILTED_RUN_STEPS * TILTED_UNIT_METRES;
  const riseDm = Math.round(runM * Math.tan((degrees * Math.PI) / 180) * 10);
  // cross((run, 0, 0), (0, run, rise)) in metres is (0, −run · rise, run²)
  const [ny, nz] = [-runM * (riseDm / 10), runM * runM];
  const length = Math.hypot(ny, nz);
  const normal = [0, Math.round((ny / length) * 127) + 0, Math.round((nz / length) * 127)];
  return {
    x: Int32Array.from([0, TILTED_RUN_STEPS, 0]),
    y: Int32Array.from([0, 0, TILTED_RUN_STEPS]),
    zDm: Uint16Array.from([0, 0, riseDm]),
    normals: Int8Array.from([...normal, ...normal, ...normal]),
    gradient: Uint8Array.from([255, 255, 255]),
    indices: Uint32Array.from([0, 1, 2])
  };
}

/**
 * A pyramid over a flat loop of grid steps (at z 0) with its apex 1 m up over the loop's first
 * corner, at 0.12 m a step: a surface whose one hole is the loop, its open edges running in the
 * loop's order.
 */
export function surfaceAroundLoop(corners: readonly Pt[]): StructuralMesh {
  const apex = corners.length;
  const positions = [...corners.flatMap(([x, y]) => [x, y, 0]), corners[0][0], corners[0][1], 10];
  const indices = corners.flatMap((_, i) => [i, (i + 1) % corners.length, apex]);
  return { positions, indices, scale: [0.12, 0.12, 0.1] };
}
