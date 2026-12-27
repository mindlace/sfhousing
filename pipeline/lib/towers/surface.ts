// Measures of a hand-made tower's meshes, before and after they are rounded to the tile grid: what
// `scripts/assay try` and the towers tests hold a shape to (faults.ts).
import type { SolidMesh } from '../../../src/lib/solids/piece.js';
import type { LocalFit } from '../solids/fitted.js';
import { loadLibrary } from './join.js';
import type { LocalMesh } from './solids.js';

export type Corner = [number, number, number];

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

/** The shortest side of any triangle: its length, and the corner it starts at. */
export function shortestEdge(m: LocalMesh): { lengthM: number; at: Corner } {
  let shortest = { lengthM: Infinity, at: [0, 0, 0] as Corner };
  for (const triangle of trianglesOf(m))
    triangle.forEach((at, k) => {
      const lengthM = Math.hypot(...minus(triangle[(k + 1) % 3], at));
      if (lengthM < shortest.lengthM) shortest = { lengthM, at };
    });
  return shortest;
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

/**
 * The corner of one mesh that stands furthest from the other's surface, and how far. The distance
 * is Infinity past 0.1 m or so, where no triangle is filed near the corner.
 */
export function furthestCorner(from: LocalMesh, to: LocalMesh): { awayM: number; at: Corner } {
  const surface = trianglesOf(to);
  const near = filedByCell(surface);
  let furthest = { awayM: 0, at: [0, 0, 0] as Corner };
  for (let v = 0; v < from.positions.length; v += 3) {
    const corner = [...from.positions.subarray(v, v + 3)] as Corner;
    const here = near(corner).map((t) => surface[t]);
    const awayM = distanceToSurface(corner, here);
    if (awayM > furthest.awayM) furthest = { awayM, at: corner };
  }
  return furthest;
}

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

/** A cleaned mesh against the faces of the one it was cleaned from. */
export interface AgainstFaces {
  /**
   * The triangles that lie on no face of the joined mesh that faces their way, those narrower than
   * the tolerance left out.
   */
  turned: { areaM2: number; at: Corner }[];
  /** The joined mesh's faces, each with what its cleaned triangles add up to over its own area. */
  faces: {
    addedM2: number;
    /** Metres round it, its holes among them. */
    outlineM: number;
    /** The middle of its largest triangle. */
    at: Corner;
    /** The way it faces. */
    normal: Corner;
  }[];
}

const middleOf = (triangle: [Corner, Corner, Corner]): Corner =>
  [0, 1, 2].map((k) => triangle.reduce((sum, c) => sum + c[k], 0) / 3) as Corner;

/**
 * The cleaned mesh's triangles against the faces of the mesh it was cleaned from. Each belongs to
 * the face nearest its middle that faces its way, within the tolerance. `rawFaces` is `facesOf`'s,
 * where a face's number is its largest triangle's.
 */
export function againstFaces(
  cleaned: LocalMesh,
  raw: LocalMesh,
  rawFaces: Uint32Array,
  toleranceM: number
): AgainstFaces {
  const surface = trianglesOf(raw);
  const measures = surface.map(measured);
  const near = filedByCell(surface);
  const added = new Map<number, number>();
  const add = (face: number, area: number) => added.set(face, (added.get(face) ?? 0) + area);
  measures.forEach(({ area }, t) => add(rawFaces[t], -area));
  const turned: AgainstFaces['turned'] = [];
  for (const triangle of trianglesOf(cleaned)) {
    const { normal, area, height } = measured(triangle);
    const middle = middleOf(triangle);
    let [nearest, face] = [toleranceM, -1];
    for (const t of near(middle)) {
      // the plane first: it is quick, and most of the cell's triangles are off it
      if (dot(measures[t].normal, normal) < 0.5) continue;
      if (Math.abs(dot(minus(middle, surface[t][0]), measures[t].normal)) > nearest) continue;
      const away = distanceToSurface(middle, [surface[t]]);
      if (away <= nearest) [nearest, face] = [away, rawFaces[t]];
    }
    if (face >= 0) add(face, area);
    else if (height >= toleranceM) turned.push({ areaM2: area, at: middle });
  }
  const outlines = outlineLengths(raw, rawFaces);
  return {
    turned,
    faces: [...added].map(([face, addedM2]) => ({
      addedM2,
      outlineM: outlines.get(face) ?? 0,
      at: middleOf(surface[face]),
      normal: measures[face].normal
    }))
  };
}

/** Metres round each face of a closed mesh, its holes' edges among them. */
function outlineLengths(
  { positions, indices }: LocalMesh,
  faces: Uint32Array
): Map<number, number> {
  const corners = positions.length / 3;
  const to = (edge: number) => indices[edge % 3 === 2 ? edge - 2 : edge + 1];
  const edgeAt = new Map<number, number>();
  indices.forEach((from, edge) => edgeAt.set(from * corners + to(edge), edge));
  const lengths = new Map<number, number>();
  indices.forEach((from, edge) => {
    const back = edgeAt.get(to(edge) * corners + from);
    const face = faces[Math.floor(edge / 3)];
    if (back !== undefined && faces[Math.floor(back / 3)] === face) return;
    const side = [0, 1, 2].map((k) => positions[3 * to(edge) + k] - positions[3 * from + k]);
    lengths.set(face, (lengths.get(face) ?? 0) + Math.hypot(...side));
  });
  return lengths;
}

/**
 * How many times a closed mesh goes round a point: 1 inside, 0 outside. Written out number by
 * number: it runs over every triangle for each point asked, tens of millions of times a shape.
 */
function turnsRound({ positions: p, indices }: LocalMesh, [px, py, pz]: Corner): number {
  let angle = 0;
  for (let t = 0; t < indices.length; t += 3) {
    const [a, b, c] = [3 * indices[t], 3 * indices[t + 1], 3 * indices[t + 2]];
    const [ax, ay, az] = [p[a] - px, p[a + 1] - py, p[a + 2] - pz];
    const [bx, by, bz] = [p[b] - px, p[b + 1] - py, p[b + 2] - pz];
    const [cx, cy, cz] = [p[c] - px, p[c + 1] - py, p[c + 2] - pz];
    const x = Math.sqrt(ax * ax + ay * ay + az * az);
    const y = Math.sqrt(bx * bx + by * by + bz * bz);
    const z = Math.sqrt(cx * cx + cy * cy + cz * cz);
    const over = ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
    const across =
      x * y * z +
      (ax * bx + ay * by + az * bz) * z +
      (bx * cx + by * cy + bz * cz) * x +
      (cx * ax + cy * ay + cz * az) * y;
    angle += 2 * Math.atan2(over, across);
  }
  return Math.round(angle / (4 * Math.PI));
}

/**
 * Where cleaning took away or added more than a skin `depthM` thick: the points that deep under the
 * middle of a face of what only one of the two meshes holds, which that part still holds. A corner's
 * distance to the other surface would not do: where two solids leave a wedge thinner than the
 * tolerance between them, closing it moves its tip along the wedge, by 0.36 m in one file.
 */
export async function movedDeeper(m: LocalMesh, raw: LocalMesh, depthM: number): Promise<Corner[]> {
  const wasm = await loadLibrary();
  const solid = ({ positions, indices }: LocalMesh) =>
    new wasm.Manifold(
      new wasm.Mesh64({ numProp: 3, vertProperties: positions, triVerts: indices })
    );
  const [cleaned, joined] = [solid(m), solid(raw)];
  const deep: Corner[] = [];
  for (const only of [joined.subtract(cleaned), cleaned.subtract(joined)])
    for (const part of only.isEmpty() ? [] : only.decompose()) {
      const { vertProperties, triVerts } = part.getMesh64();
      const part3: LocalMesh = {
        positions: Float64Array.from(vertProperties),
        indices: Uint32Array.from(triVerts),
        groups: new Uint32Array()
      };
      for (const triangle of trianglesOf(part3)) {
        const { normal, height } = measured(triangle);
        if (height < depthM) continue; // the skin's own edge
        const under = [0, 1, 2].map(
          (k) => triangle.reduce((sum, c) => sum + c[k], 0) / 3 - depthM * normal[k]
        ) as Corner;
        if (turnsRound(part3, under) !== 0) deep.push(under);
      }
      part.delete();
    }
  for (const mesh of [cleaned, joined]) mesh.delete();
  return deep;
}

/** Metres a corner may move when it is rounded to the grid: half a step each way, half a decimetre. */
const ROUNDED_M = 0.1;
/** Two directions with less than this in common are square to each other: 84 degrees apart. */
export const LEAST_ALONG = 0.1;

type Surface = ReturnType<typeof makeSurface>;
const surfaces = new WeakMap<LocalFit, Surface>();

/** The unrounded surface a piece was made from; made once for each. */
export function surfaceOf(whole: LocalFit, unit: number): Surface {
  const surface = surfaces.get(whole) ?? makeSurface(whole, unit);
  surfaces.set(whole, surface);
  return surface;
}

/** In metres about its corner, y north. */
function makeSurface(whole: LocalFit, unit: number) {
  const triangles = trianglesOf({
    positions: Float64Array.from(
      [...whole.zDm].flatMap((z, v) => [
        whole.x[v] * unit,
        -whole.y[v] * unit,
        Math.max(0, z / 10) // the tiles hold nothing below the ground
      ])
    ),
    indices: whole.indices,
    groups: new Uint32Array()
  });
  const facing = triangles.map((triangle) => measured(triangle).normal);
  const near = filedByCell(triangles);
  /** The numbers of the triangles within a corner's reach of a point. */
  const under = (point: Corner): number[] =>
    near(point).filter((s) => distanceToSurface(point, [triangles[s]]) <= ROUNDED_M);
  return { facing, under };
}

/** A piece's triangles about the corner of what it was made from, wound outward with y north. */
export function placedTriangles(m: SolidMesh, { x0, y0 }: LocalFit, unit: number) {
  return Array.from({ length: m.indices.length / 3 }, (_, t) => {
    // a piece is wound outward with y south
    const triangle = [3 * t, 3 * t + 2, 3 * t + 1].map((k): Corner => {
      const v = m.indices[k];
      return [(m.x[v] - x0) * unit, (y0 - m.y[v]) * unit, m.zDm[v] / 10];
    }) as [Corner, Corner, Corner];
    const middle = middleOf(triangle);
    return { t, middle, ...measured(triangle) };
  });
}

/**
 * The rounded piece's triangles wound against the normals they are lit by. The map does not draw
 * their outer side; the triangles they fold over cover the place.
 */
export function foldedTriangles(
  piece: SolidMesh,
  whole: LocalFit,
  unit: number
): { widthM: number; areaM2: number; at: Corner }[] {
  return placedTriangles(piece, whole, unit).flatMap(({ t, middle, normal, area, height }) => {
    const [x, y, z] = [0, 1, 2].map((axis) =>
      [0, 1, 2].reduce((sum, k) => sum + piece.normals[3 * piece.indices[3 * t + k] + axis], 0)
    );
    const isFolded = dot(normal, [x, -y, z]) < 0;
    return isFolded ? [{ widthM: height, areaM2: area, at: middle }] : [];
  });
}

/** Square metres of a piece's triangles. */
export const pieceArea = (piece: SolidMesh, whole: LocalFit, unit: number): number =>
  placedTriangles(piece, whole, unit).reduce((sum, { area }) => sum + area, 0);

/** The first surface number of a curved wall, whose stored normals are blended. */
const CURVED = 3;

/**
 * How far each of the rounded piece's stored normals is from the unrounded surface: the least angle,
 * in degrees, to a face within a corner's reach of the triangle's middle, 180 with none there. A
 * triangle of a curved wall is left out: its corners' normals differ, and such a wall is beneath it.
 */
export function storedNormalsOff(
  piece: SolidMesh,
  whole: LocalFit,
  unit: number
): { degrees: number; areaM2: number; at: [number, number, number] }[] {
  const { facing, under } = surfaceOf(whole, unit);
  return placedTriangles(piece, whole, unit).flatMap(({ t, middle, area }) => {
    const beneath = under(middle);
    const [first, ...others] = [0, 1, 2].map((k): Corner => {
      const at = 3 * piece.indices[3 * t + k];
      const [x, y, z] = piece.normals.subarray(at, at + 3);
      const length = Math.hypot(x, y, z) || 1;
      return [x / length, -y / length, z / length];
    });
    const isBlended = others.some((normal) => normal.some((v, axis) => v !== first[axis]));
    if (isBlended && beneath.some((s) => whole.surfaces[s] >= CURVED)) return [];
    const degrees = beneath
      .filter(() => !isBlended)
      .map((s) => (Math.acos(Math.max(-1, Math.min(1, dot(facing[s], first)))) * 180) / Math.PI)
      .reduce((least, angle) => Math.min(least, angle), 180);
    return [{ degrees, areaM2: area, at: middle }];
  });
}

function distanceToEdge(point: Corner, from: Corner, to: Corner): number {
  const [along, reach] = [minus(to, from), minus(point, from)];
  const share = Math.max(0, Math.min(1, dot(reach, along) / (dot(along, along) || 1)));
  return Math.hypot(...minus(reach, along.map((v) => v * share) as Corner));
}

export const minus = (a: Corner, b: Corner): Corner => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const dot = (a: Corner, b: Corner): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Corner, b: Corner): Corner => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0]
];
