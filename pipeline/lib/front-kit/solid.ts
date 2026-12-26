// Closed solids from flat faces. Places are [u, v, z] of `frame.ts`: seen from the street u runs
// right, v towards the viewer and z up, so a triangle a, b, c wound outward has cross(b - a, c - a)
// out of the solid in these coordinates, as the tile frame's (x, y south, z) triangles have.
import { FRONT_KIND, type FrontFace } from '../../../src/lib/data/front-faces.js';

export type Place = readonly [u: number, v: number, z: number];

/** Closed, wound outward, every triangle naming its face. */
export interface KitSolid {
  positions: Float64Array;
  indices: Uint32Array;
  faces: FrontFace[];
  faceOf: Uint16Array;
}

/** One flat face: its corners counter-clockwise seen from outside, and what it holds. */
export interface FlatFace {
  ring: Place[];
  /** All but the length, which is the ring's own. */
  look: Omit<FrontFace, 'lengthCm'>;
}

const PLAIN_LOOK: FlatFace['look'] = {
  kind: FRONT_KIND.plain,
  topCm: 0,
  zeroCm: 0,
  columns: 0,
  floorCm: 0,
  windowCm: 0,
  tone: 0,
  flags: 0,
  rakeLeftCm: 0,
  rakeRightCm: 0
};
/** A look that is plain but for what is named. */
export const lookOf = (named: Partial<FlatFace['look']> = {}): FlatFace['look'] => ({
  ...PLAIN_LOOK,
  ...named
});

const minus = (a: Place, b: Place): Place => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Place, b: Place): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Place, b: Place): Place => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0]
];

/** Twice the ring's area along its outward direction. */
function areaVector(ring: readonly Place[]): Place {
  const sum: [number, number, number] = [0, 0, 0];
  for (let i = 1; i + 1 < ring.length; i++)
    cross(minus(ring[i], ring[0]), minus(ring[i + 1], ring[0])).forEach((c, k) => (sum[k] += c));
  return sum;
}

/** A face's line on the plan: where it starts, which way it runs and how long it is. */
export interface FaceLine {
  from: [u: number, v: number];
  right: [u: number, v: number];
  lengthM: number;
}

function lineOf(corners: readonly Place[], outward: Place): FaceLine | null {
  const [nu, nv, nz] = outward;
  const level = Math.hypot(nu, nv);
  if (level < 1e-6 * Math.hypot(level, nz)) return null;
  const right: [number, number] = [nv / level + 0, -nu / level + 0];
  const along = corners.map(([u, v]) => u * right[0] + v * right[1]);
  const [least, most] = [Math.min(...along), Math.max(...along)];
  const [u, v] = corners[along.indexOf(least)];
  return { from: [u, v], right, lengthM: most - least };
}

/**
 * The line a face's `along` is measured on: from its left end, seen from outside the solid, or from
 * inside it for one that is cut away. Along a slope it runs across. Null for a level face, which
 * holds nothing.
 */
export function faceLine(s: KitSolid, face: number, isCut = false): FaceLine | null {
  const corners: Place[] = [];
  const outward: [number, number, number] = [0, 0, 0];
  s.faceOf.forEach((f, t) => {
    if (f !== face) return;
    const triangle = [...s.indices.subarray(3 * t, 3 * t + 3)].map((i): Place => [
      s.positions[3 * i],
      s.positions[3 * i + 1],
      s.positions[3 * i + 2]
    ]);
    corners.push(...triangle);
    areaVector(triangle).forEach((c, k) => (outward[k] += isCut ? -c : c));
  });
  return lineOf(corners, outward);
}

/** Places nearer than this are one, and a place this near an edge is on it. */
const ONE_PLACE_M = 1e-6;

/**
 * Triangles over a flat ring, on its corners alone. A corner in the middle of a straight side keeps
 * its place, since the face beyond that side has a corner there too; earcut would drop it.
 */
function triangulate(ring: readonly Place[]): [number, number, number][] {
  const n = areaVector(ring);
  const side = (a: number, b: number, c: number): number =>
    dot(cross(minus(ring[b], ring[a]), minus(ring[c], ring[a])), n) / Math.hypot(...n);
  const open = ring.map((_, i) => i);
  const out: [number, number, number][] = [];
  while (open.length > 2) {
    const k = open.findIndex((b, i) => {
      const [a, c] = [open.at(i - 1)!, open[(i + 1) % open.length]];
      if (side(a, b, c) <= ONE_PLACE_M) return false;
      return !open.some(
        (p) =>
          p !== a &&
          p !== b &&
          p !== c &&
          side(a, b, p) >= -ONE_PLACE_M &&
          side(b, c, p) >= -ONE_PLACE_M &&
          side(c, a, p) >= -ONE_PLACE_M
      );
    });
    if (k < 0) throw new Error('front kit: a face crosses itself');
    out.push([open.at(k - 1)!, open[k], open[(k + 1) % open.length]]);
    open.splice(k, 1);
  }
  return out;
}

/**
 * The solid the faces enclose. They must meet edge to edge; a corner on another's edge is one of
 * its.
 */
export function solidOf(flat: readonly FlatFace[]): KitSolid {
  const places: Place[] = [];
  const placeAt = (p: Place): number => {
    const found = places.findIndex((q) => Math.hypot(...minus(p, q)) < ONE_PLACE_M);
    return found >= 0 ? found : places.push(p) - 1;
  };
  const rings = flat.map(({ ring }) => ring.map(placeAt));
  /** The places on the open edge from a to b, in order. */
  const between = (a: number, b: number): number[] => {
    const edge = minus(places[b], places[a]);
    const length = Math.hypot(...edge);
    return places
      .map((p, i) => {
        const from = minus(p, places[a]);
        const at = dot(from, edge) / length;
        const off = Math.hypot(...cross(from, edge)) / length;
        return { i, at, on: off < ONE_PLACE_M && at > ONE_PLACE_M && at < length - ONE_PLACE_M };
      })
      .filter((p) => p.on)
      .sort((p, q) => p.at - q.at)
      .map((p) => p.i);
  };
  const indices: number[] = [];
  const faceOf: number[] = [];
  const faces = flat.map(({ look }, f): FrontFace => {
    const ring = rings[f].flatMap((a, k) => [
      a,
      ...between(a, rings[f][(k + 1) % rings[f].length])
    ]);
    const corners = ring.map((i) => places[i]);
    for (const triangle of triangulate(corners)) {
      indices.push(...triangle.map((k) => ring[k]));
      faceOf.push(f);
    }
    const line = lineOf(corners, areaVector(corners));
    return { ...look, lengthCm: Math.round((line?.lengthM ?? 0) * 100) };
  });
  return {
    positions: Float64Array.from(places.flat()),
    indices: Uint32Array.from(indices),
    faces,
    faceOf: Uint16Array.from(faceOf)
  };
}

/** A corner of a prism's plan, and what the side from it to the next corner holds. */
export interface PlanCorner {
  at: readonly [u: number, v: number];
  look?: FlatFace['look'];
}

/**
 * An upright prism between two heights. Its plan runs from the left corner at the wall round the
 * street side to the right one, so that each side is walked left to right seen from the street.
 */
export function prism(
  plan: readonly PlanCorner[],
  low: number,
  high: number,
  o: { top?: FlatFace['look']; bottom?: FlatFace['look'] } = {}
): KitSolid {
  const level = (z: number): Place[] => plan.map(({ at: [u, v] }) => [u, v, z]);
  return solidOf([
    ...plan.map(({ at: [u0, v0], look }, k): FlatFace => {
      const [u1, v1] = plan[(k + 1) % plan.length].at;
      return {
        ring: [
          [u0, v0, high],
          [u1, v1, high],
          [u1, v1, low],
          [u0, v0, low]
        ],
        look: look ?? PLAIN_LOOK
      };
    }),
    { ring: level(high).reverse(), look: o.top ?? PLAIN_LOOK },
    { ring: level(low), look: o.bottom ?? PLAIN_LOOK }
  ]);
}
