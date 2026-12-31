/** For tests: solids in metres as the artifact's blobs, on the grid at San Francisco's latitude. */
import type { Mesh } from './mesh-volume';

/** Metres. */
type Point = [x: number, y: number, z: number];
export type Triangle = [Point, Point, Point];

const CENTRE = { x: 42_940_000, y: 103_726_491 };
/** Metres a grid step there: the equator's 40,075,017 m in 2^28 steps, by the cosine of 37.77°. */
const STEP = (40_075_016.686 / 2 ** 28) * Math.cos((37.77 * Math.PI) / 180);

const quad = (a: Point, b: Point, c: Point, d: Point): Triangle[] => [
  [a, b, c],
  [a, c, d]
];

/** A closed box; its roof has a positive area, as in the artifact. */
export function box(x: number, y: number, z: number, w: number, d: number, h: number): Triangle[] {
  const [X, Y, Z] = [x + w, y + d, z + h];
  return [
    ...quad([x, y, Z], [X, y, Z], [X, Y, Z], [x, Y, Z]),
    ...quad([x, y, z], [x, Y, z], [X, Y, z], [X, y, z]),
    ...quad([x, y, z], [X, y, z], [X, y, Z], [x, y, Z]),
    ...quad([X, y, z], [X, Y, z], [X, Y, Z], [X, y, Z]),
    ...quad([X, Y, z], [x, Y, z], [x, Y, Z], [X, Y, Z]),
    ...quad([x, Y, z], [x, y, z], [x, y, Z], [x, Y, Z])
  ];
}

/** A closed house on w by d: walls to the eaves, a ridge along y in the middle. */
export function gabled(w: number, d: number, eaves: number, ridge: number): Triangle[] {
  const m = w / 2;
  const [a, b, c, e]: Point[] = [
    [0, 0, eaves],
    [w, 0, eaves],
    [w, d, eaves],
    [0, d, eaves]
  ];
  const [p, q]: Point[] = [
    [m, 0, ridge],
    [m, d, ridge]
  ];
  return [
    ...box(0, 0, 0, w, d, eaves).slice(2),
    ...quad(a, p, q, e),
    ...quad(p, b, c, q),
    [a, b, p],
    [c, e, q]
  ];
}

export function meshOf(triangles: Triangle[]): Mesh {
  const points = triangles.flat();
  const vertices = new Uint8Array(points.length * 14);
  const at = new DataView(vertices.buffer);
  points.forEach(([x, y, z], i) => {
    at.setInt32(14 * i, CENTRE.x + Math.round(x / STEP), true);
    at.setInt32(14 * i + 4, CENTRE.y + Math.round(y / STEP), true);
    at.setUint16(14 * i + 8, Math.round(z * 10), true);
  });
  const indices = new Uint8Array(points.length * 4);
  const index = new DataView(indices.buffer);
  points.forEach((_, i) => index.setUint32(4 * i, i, true));
  return { vertices, indices, centreY: CENTRE.y };
}
