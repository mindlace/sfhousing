// Measures of a hand-made tower's local meshes, for the towers tests.
import type { SolidMesh } from '../../src/lib/solids/piece.js';
import type { LocalFit } from '../lib/solids/fitted.js';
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

/** The length of the shortest side of any triangle. */
export function shortestEdge(m: LocalMesh): number {
  let shortest = Infinity;
  for (const [a, b, c] of trianglesOf(m))
    for (const side of [minus(b, a), minus(c, b), minus(a, c)])
      shortest = Math.min(shortest, Math.hypot(...side));
  return shortest;
}

/** The area of each group's triangles, by the group's number. */
export function areaByGroup(m: LocalMesh): number[] {
  const areas = Array.from({ length: Math.max(...m.groups) + 1 }, () => 0);
  trianglesOf(m).forEach(([a, b, c], t) => {
    areas[m.groups[t]] += Math.hypot(...cross(minus(b, a), minus(c, a))) / 2;
  });
  return areas;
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

/** Metres: the side of the cells triangles are filed by. */
const CELL_M = 2;

/** Gives the numbers of the triangles whose bounds come within 0.1 m of a point's cell. */
function filedByCell(triangles: [Corner, Corner, Corner][]): (point: Corner) => number[] {
  const cellOf = (v: number) => Math.floor(v / CELL_M);
  const cells = new Map<string, number[]>();
  triangles.forEach((triangle, t) => {
    const [xs, ys, zs] = ([0, 1, 2] as const).map((k) => {
      const along = triangle.map((corner) => corner[k]);
      const first = cellOf(Math.min(...along) - 0.1);
      const last = cellOf(Math.max(...along) + 0.1);
      return Array.from({ length: last - first + 1 }, (_, i) => first + i);
    });
    for (const x of xs)
      for (const y of ys)
        for (const z of zs) {
          const key = `${x},${y},${z}`;
          const filed = cells.get(key);
          if (filed) filed.push(t);
          else cells.set(key, [t]);
        }
  });
  return (point) => cells.get(point.map(cellOf).join()) ?? [];
}

/** The furthest any corner of one mesh stands from the other's surface; Infinity past 0.1 m. */
export function furthestCorner(from: LocalMesh, to: LocalMesh): number {
  const surface = trianglesOf(to);
  const near = filedByCell(surface);
  let furthest = 0;
  for (let v = 0; v < from.positions.length; v += 3) {
    const corner = [...from.positions.subarray(v, v + 3)] as Corner;
    const here = near(corner).map((t) => surface[t]);
    furthest = Math.max(furthest, distanceToSurface(corner, here));
  }
  return furthest;
}

/** Metres: a triangle flatter than this is a sliver, whose direction says nothing. */
const SLIVER_M = 0.001;

/** A triangle's direction, its area and its height over its longest side. */
function measured([a, b, c]: [Corner, Corner, Corner]) {
  const across = cross(minus(b, a), minus(c, a));
  const twiceArea = Math.hypot(...across);
  const longest = Math.max(...[minus(b, a), minus(c, b), minus(a, c)].map((s) => Math.hypot(...s)));
  return {
    normal: across.map((v) => v / (twiceArea || 1)) as Corner,
    area: twiceArea / 2,
    height: twiceArea / longest
  };
}

/**
 * The cleaned mesh's triangles against the faces of the mesh it was cleaned from. Each belongs to
 * the face nearest its middle that faces its way, within the tolerance.
 */
export function againstFaces(
  cleaned: LocalMesh,
  raw: LocalMesh,
  rawFaces: Uint32Array,
  toleranceM: number
): {
  /** The areas of the triangles with no such face, slivers left out. */
  turned: number[];
  /** Square metres by which each face's triangles add up to more than the face. */
  added: number[];
} {
  const surface = trianglesOf(raw);
  const measures = surface.map(measured);
  const near = filedByCell(surface);
  const added = new Map<number, number>();
  const add = (face: number, area: number) => added.set(face, (added.get(face) ?? 0) + area);
  measures.forEach(({ area }, t) => add(rawFaces[t], -area));
  const turned: number[] = [];
  for (const triangle of trianglesOf(cleaned)) {
    const { normal, area, height } = measured(triangle);
    const middle = [0, 1, 2].map((k) => triangle.reduce((sum, c) => sum + c[k], 0) / 3) as Corner;
    let [nearest, face] = [toleranceM, -1];
    for (const t of near(middle)) {
      // the plane first: it is quick, and most of the cell's triangles are off it
      if (dot(measures[t].normal, normal) < 0.5) continue;
      if (Math.abs(dot(minus(middle, surface[t][0]), measures[t].normal)) > nearest) continue;
      const away = distanceToSurface(middle, [surface[t]]);
      if (away <= nearest) [nearest, face] = [away, rawFaces[t]];
    }
    if (face >= 0) add(face, area);
    else if (height >= SLIVER_M) turned.push(area);
  }
  return { turned, added: [...added.values()] };
}

/** Metres a corner may move when it is rounded to the grid: half a step each way, half a decimetre. */
const ROUNDED_M = 0.1;
/** Two directions with less than this in common are square to each other: 84 degrees apart. */
const LEAST_ALONG = 0.1;

/**
 * The rounded pieces' triangles that face away from the surface they were rounded from: none of its
 * triangles within a corner's reach of their middle faces their way. `widthM` is a triangle's height
 * over its longest side.
 */
export function turnedTriangles(
  pieces: readonly SolidMesh[],
  whole: LocalFit,
  unit: number
): { widthM: number; areaM2: number; at: [number, number, number] }[] {
  const surface = trianglesOf({
    positions: Float64Array.from(
      [...whole.zDm].flatMap((z, v) => [whole.x[v] * unit, -whole.y[v] * unit, z / 10])
    ),
    indices: whole.indices,
    groups: new Uint32Array()
  });
  const facing = surface.map((triangle) => measured(triangle).normal);
  const near = filedByCell(surface);
  return pieces.flatMap((m) => {
    const turned = [];
    for (let t = 0; t < m.indices.length; t += 3) {
      // a piece is wound outward with y south
      const triangle = [t, t + 2, t + 1].map((k): Corner => {
        const v = m.indices[k];
        return [(m.x[v] - whole.x0) * unit, (whole.y0 - m.y[v]) * unit, m.zDm[v] / 10];
      }) as [Corner, Corner, Corner];
      const { normal, area, height } = measured(triangle);
      const middle = [0, 1, 2].map((k) => triangle.reduce((sum, c) => sum + c[k], 0) / 3) as Corner;
      const isUnder = (s: number) =>
        dot(facing[s], normal) > LEAST_ALONG &&
        distanceToSurface(middle, [surface[s]]) <= ROUNDED_M;
      if (!near(middle).some(isUnder)) turned.push({ widthM: height, areaM2: area, at: middle });
    }
    return turned;
  });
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
