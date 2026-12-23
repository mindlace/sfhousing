// Measures of a hand-made tower's local meshes, for the towers tests.
import type { LocalMesh } from '../lib/towers/solids.js';

type Corner = [number, number, number];

/** The three corners of each triangle. */
export function trianglesOf(m: LocalMesh): [Corner, Corner, Corner][] {
  const corner = (v: number): Corner => [
    m.positions[3 * v],
    m.positions[3 * v + 1],
    m.positions[3 * v + 2]
  ];
  const out: [Corner, Corner, Corner][] = [];
  for (let t = 0; t < m.indices.length; t += 3)
    out.push([corner(m.indices[t]), corner(m.indices[t + 1]), corner(m.indices[t + 2])]);
  return out;
}

/** How many directed edges have no partner running the other way, corners taken by position. */
export function openEdges(m: LocalMesh): number {
  const balance = new Map<string, number>();
  const keyOf = (c: Corner) => c.map((v) => v.toFixed(6).replace('-0.000000', '0.000000')).join();
  for (const triangle of trianglesOf(m))
    for (let k = 0; k < 3; k++) {
      const [from, to] = [keyOf(triangle[k]), keyOf(triangle[(k + 1) % 3])];
      const [edge, step] = from < to ? [`${from}|${to}`, 1] : [`${to}|${from}`, -1];
      balance.set(edge, (balance.get(edge) ?? 0) + step);
    }
  return [...balance.values()].reduce((sum, v) => sum + Math.abs(v), 0);
}

/** The signed volume: positive when the triangles are wound outward. */
export function volume(m: LocalMesh): number {
  let six = 0;
  for (const [a, b, c] of trianglesOf(m))
    six +=
      a[0] * (b[1] * c[2] - b[2] * c[1]) +
      a[1] * (b[2] * c[0] - b[0] * c[2]) +
      a[2] * (b[0] * c[1] - b[1] * c[0]);
  return six / 6;
}

/** Whether each triangle is level: a cap or a ledge, not a wall. */
export function levelTriangles(m: LocalMesh): boolean[] {
  return trianglesOf(m).map(([a, b, c]) => a[2] === b[2] && b[2] === c[2]);
}

/** The nearest distance from a point to any of the triangles, their insides included. */
export function distanceToSurface(point: Corner, triangles: [Corner, Corner, Corner][]): number {
  let nearest = Infinity;
  for (const [a, b, c] of triangles) {
    const [ab, ac, ap] = [minus(b, a), minus(c, a), minus(point, a)];
    const normal = cross(ab, ac);
    const twiceArea = Math.hypot(...normal);
    // over the triangle when the point is on the inner side of all three edges
    const over = [
      [a, b],
      [b, c],
      [c, a]
    ].every(([from, to]) => dot(cross(minus(to, from), minus(point, from)), normal) >= 0);
    if (twiceArea > 0 && over) nearest = Math.min(nearest, Math.abs(dot(ap, normal)) / twiceArea);
    else
      nearest = Math.min(
        nearest,
        distanceToEdge(point, a, b),
        distanceToEdge(point, b, c),
        distanceToEdge(point, c, a)
      );
  }
  return nearest;
}

function distanceToEdge(point: Corner, from: Corner, to: Corner): number {
  const [along, reach] = [minus(to, from), minus(point, from)];
  const share = Math.max(0, Math.min(1, dot(reach, along) / (dot(along, along) || 1)));
  return Math.hypot(...minus(reach, along.map((v) => v * share) as Corner));
}

const minus = (a: Corner, b: Corner): Corner => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Corner, b: Corner): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Corner, b: Corner): Corner => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0]
];
