// What the bridge specs ask of a mesh.
import type { ModelMesh } from '../../mesh/lot-control';
import type { BridgeMesh, BridgePart, Pair, Point } from '../parts';

const corner = (mesh: ModelMesh, i: number): Point => {
  const v = mesh.indices[i] * 3;
  return [mesh.positions[v], mesh.positions[v + 1], mesh.positions[v + 2]];
};
const sub = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Point, b: Point): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Point, b: Point): Point => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0]
];

/** Corners closer than this are one point: each face has vertices of its own. */
const SAME_POINT_M = 0.005;
/** How far into a box a triangle must reach to be in it. */
const TOUCHES_M = 0.001;

/**
 * The edges with more triangles running one way along them than the other, corners taken together
 * by place: 0 for a mesh with no gap, even where two solids touch along a line.
 */
export function unmatchedEdges(mesh: ModelMesh): number {
  const surplus = new Map<string, number>();
  const key = (i: number) =>
    corner(mesh, i)
      .map((v) => Math.round(v / SAME_POINT_M))
      .join(',');
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const keys = [key(t), key(t + 1), key(t + 2)];
    keys.forEach((a, c) => {
      const b = keys[(c + 1) % 3];
      const [edge, way] = a < b ? [`${a}|${b}`, 1] : [`${b}|${a}`, -1];
      surplus.set(edge, (surplus.get(edge) ?? 0) + way);
    });
  }
  return [...surplus.values()].filter((n) => n !== 0).length;
}

/** Cubic metres inside a closed mesh; positive when its faces look outward. */
export function volume(mesh: ModelMesh): number {
  let sum = 0;
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const [a, b, c] = [corner(mesh, t), corner(mesh, t + 1), corner(mesh, t + 2)];
    sum += dot(a, cross(b, c)) / 6;
  }
  return sum;
}

/** The mesh of the named parts alone, with their thin data. */
export function onlyParts(mesh: BridgeMesh, names: readonly string[]): BridgeMesh {
  const missing = names.filter((name) => !mesh.parts.some((p) => p.name === name));
  if (missing.length) throw new Error(`no bridge part ${missing.join(', ')}`);
  const vertexOf = new Map<number, number>();
  const indices: number[] = [];
  const parts: BridgePart[] = [];
  let faintFrom: number | undefined;
  let ropesFrom: number | undefined;
  for (const part of mesh.parts) {
    if (!names.includes(part.name)) continue;
    if (part.from >= mesh.thin.faintFrom) faintFrom ??= indices.length;
    if (part.from >= mesh.thin.ropesFrom) ropesFrom ??= indices.length;
    parts.push({ ...part, from: indices.length });
    for (const v of mesh.indices.subarray(part.from, part.from + part.count)) {
      if (!vertexOf.has(v)) vertexOf.set(v, vertexOf.size);
      indices.push(vertexOf.get(v)!);
    }
  }
  const kept = [...vertexOf.keys()];
  const take = (from: Float32Array, size: number): Float32Array =>
    Float32Array.from({ length: kept.length * size }, (_, i) => {
      return from[kept[Math.floor(i / size)] * size + (i % size)];
    });
  return {
    positions: take(mesh.positions, 3),
    normals: take(mesh.normals, 3),
    indices: Uint32Array.from(indices),
    thin: {
      axis: take(mesh.thin.axis, 4),
      leastPx: take(mesh.thin.leastPx, 1),
      faintFrom: faintFrom ?? indices.length,
      ropesFrom: ropesFrom ?? indices.length
    },
    parts
  };
}

/**
 * How many triangles reach into a box: those with something left once cut to its six sides. One
 * that only touches it does not count.
 */
export function crossesBox(mesh: ModelMesh, box: { x: Pair; y: Pair; z: Pair }): number {
  const sides = [box.x, box.y, box.z].flatMap(([low, high], axis) => [
    (p: Point) => p[axis] - low - TOUCHES_M,
    (p: Point) => high - p[axis] - TOUCHES_M
  ]);
  let count = 0;
  for (let t = 0; t < mesh.indices.length; t += 3) {
    let left = [corner(mesh, t), corner(mesh, t + 1), corner(mesh, t + 2)];
    for (const inward of sides)
      left = left.flatMap((p, i) => {
        const next = left[(i + 1) % left.length];
        const [here, there] = [inward(p), inward(next)];
        const kept = here > 0 ? [p] : [];
        if (here > 0 === there > 0) return kept;
        const share = here / (here - there);
        const cut = p.map((v, axis) => v + (next[axis] - v) * share);
        return [...kept, [cut[0], cut[1], cut[2]] as Point];
      });
    if (left.length) count++;
  }
  return count;
}

// a direction no face of a model is likely to lie along
const RAY: Point = [0.3713, 0.5291, 0.7632];

/**
 * Whether a point is inside a closed mesh, by a ray's crossings: more ways out than ways in, so
 * that where solids overlap is inside too.
 */
export function isInside(mesh: ModelMesh, at: Point): boolean {
  let out = 0;
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const a = corner(mesh, t);
    const e1 = sub(corner(mesh, t + 1), a);
    const e2 = sub(corner(mesh, t + 2), a);
    const h = cross(RAY, e2);
    const facing = dot(e1, h);
    if (Math.abs(facing) < 1e-12) continue;
    const from = sub(at, a);
    const first = dot(from, h) / facing;
    const q = cross(from, e1);
    const second = dot(RAY, q) / facing;
    if (first < 0 || second < 0 || first + second > 1) continue;
    // `facing` is under 0 where the ray leaves through the triangle's front
    if (dot(e2, q) / facing > 0) out += facing < 0 ? 1 : -1;
  }
  return out > 0;
}
