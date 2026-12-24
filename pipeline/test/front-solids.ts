// Test only: what the front kit's tests ask of a closed solid.
import type { KitSolid } from '../lib/front-kit/parts.js';
import { openEdgeCount } from '../lib/towers/join.js';

type V3 = [number, number, number];
const minus = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0]
];

export interface Triangle {
  corners: [V3, V3, V3];
  /** Unit, out of the solid. */
  normal: V3;
  face: number;
}

export function trianglesOf(s: KitSolid): Triangle[] {
  return Array.from(s.faceOf, (face, t) => {
    const corners = [0, 1, 2].map((k) => {
      const i = s.indices[3 * t + k];
      return [s.positions[3 * i], s.positions[3 * i + 1], s.positions[3 * i + 2]];
    }) as [V3, V3, V3];
    const n = cross(minus(corners[1], corners[0]), minus(corners[2], corners[0]));
    const size = Math.hypot(...n);
    return { corners, normal: n.map((c) => c / size) as V3, face };
  });
}

export const openEdges = (s: KitSolid): number =>
  openEdgeCount({ ...s, groups: new Uint32Array(s.faceOf.length) });

export const volumeOf = (s: KitSolid): number =>
  trianglesOf(s).reduce((sum, { corners: [a, b, c] }) => sum + dot(a, cross(b, c)) / 6, 0);

/** The least and most of a solid, or of one of its faces, on an axis: 0 is u, 1 is v, 2 is z. */
export function extent(s: KitSolid, axis: 0 | 1 | 2, face?: number): [number, number] {
  const at = trianglesOf(s)
    .filter((t) => face === undefined || t.face === face)
    .flatMap((t) => t.corners.map((c) => c[axis]));
  return [Math.min(...at), Math.max(...at)];
}

/** How far along the front the part of a solid that is past depth v reaches; null for none. */
export function extentPast(s: KitSolid, v: number): [number, number] | null {
  const at = trianglesOf(s).flatMap(({ corners }) =>
    corners.flatMap((a, k) => {
      const b = corners[(k + 1) % 3];
      const isPast = a[1] > v + 1e-9;
      const crossing = isPast !== b[1] > v + 1e-9;
      return [
        ...(isPast ? [a[0]] : []),
        ...(crossing ? [a[0] + ((b[0] - a[0]) * (v - a[1])) / (b[1] - a[1])] : [])
      ];
    })
  );
  return at.length ? [Math.min(...at), Math.max(...at)] : null;
}

function isOver(p: V3, { corners, normal }: Triangle): boolean {
  return corners.every(
    (a, k) => dot(cross(minus(corners[(k + 1) % 3], a), minus(p, a)), normal) > 1e-6
  );
}

/** The least distance between two parallel faces that lie one over the other; Infinity for none. */
export function leastGap(s: KitSolid): number {
  const triangles = trianglesOf(s);
  let least = Infinity;
  for (const t of triangles)
    for (const o of triangles) {
      if (t === o || Math.abs(dot(t.normal, o.normal)) < 1 - 1e-6) continue;
      const gap = Math.abs(dot(minus(t.corners[0], o.corners[0]), o.normal));
      if (gap < 1e-6 || gap >= least) continue;
      const steps = 8;
      const inside: V3[] = [];
      for (let i = 1; i < steps; i++)
        for (let j = 1; i + j < steps; j++) {
          const share = [i / steps, j / steps, 1 - (i + j) / steps];
          inside.push(
            [0, 1, 2].map((k) => t.corners.reduce((sum, c, n) => sum + c[k] * share[n], 0)) as V3
          );
        }
      if (inside.some((p) => isOver(p, o))) least = gap;
    }
  return least;
}
