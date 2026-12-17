import {
  booleanOpDWithPolyTree,
  ClipType,
  differenceD,
  EndType,
  FillRule,
  inflatePathsD,
  intersectD,
  JoinType,
  PolyTreeD,
  simplifyPathsD,
  unionD,
  type PathD,
  type PathsD,
  type PolyPathD
} from 'clipper2-ts';
import { signedArea } from '../../src/lib/generator/poly';
import type { Pt, Ring } from './frame';

/**
 * Clipper wrappers on rings. A region is a list of rings as clipper returns them: outers CCW,
 * holes CW, nothing crossing. `region` makes one from any rings (even-odd, so winding and repeated
 * points do not matter); the operations between regions use non-zero.
 */

/** Millimetres: fine enough that repeated operations do not drift past the 0.05 m tolerances. */
export const PRECISION = 3;

const toPath = (ring: Ring): PathD => ring.map(([x, y]) => ({ x, y }));
const toPaths = (rings: Ring[]): PathsD => rings.map(toPath);
const fromPath = (path: PathD): Ring => path.map((p): Pt => [p.x, p.y]);
const fromPaths = (paths: PathsD): Ring[] => paths.filter((p) => p.length >= 3).map(fromPath);

/** Shoelace area; CCW positive. */
export const ringArea = (ring: Ring): number => signedArea(toPath(ring));

/** Signed sum: outers add, holes take away. */
export const area = (rings: Ring[]): number => rings.reduce((s, r) => s + ringArea(r), 0);

export const region = (rings: Ring[]): Ring[] =>
  fromPaths(unionD(toPaths(rings), [], FillRule.EvenOdd, PRECISION));

export const union = (...regions: Ring[][]): Ring[] =>
  fromPaths(unionD(toPaths(regions.flat()), [], FillRule.NonZero, PRECISION));

export const difference = (subject: Ring[], clip: Ring[]): Ring[] =>
  fromPaths(differenceD(toPaths(subject), toPaths(clip), FillRule.NonZero, PRECISION));

export const intersect = (subject: Ring[], clip: Ring[]): Ring[] =>
  fromPaths(intersectD(toPaths(subject), toPaths(clip), FillRule.NonZero, PRECISION));

/** Outward by `deltaM` (inward when negative), square corners kept (miter, limit 2). */
export const inflate = (rings: Ring[], deltaM: number): Ring[] =>
  fromPaths(inflatePathsD(toPaths(rings), deltaM, JoinType.Miter, EndType.Polygon, 2, PRECISION));

/** Vertices within `epsilonM` of the line through their neighbours removed, then made a region. */
export const simplify = (rings: Ring[], epsilonM: number): Ring[] =>
  union(fromPaths(simplifyPathsD(toPaths(rings), epsilonM, true)));

/**
 * A region as polygons, each [outer, ...holes]; an island in a hole is a polygon of its own. A
 * hole that touches its outer at a point can come back from clipper at the top level; it goes to
 * the smallest polygon whose outer holds its centre, so no hole is lost.
 */
export function polygons(rings: Ring[]): Ring[][] {
  const tree = new PolyTreeD();
  booleanOpDWithPolyTree(ClipType.Union, toPaths(rings), null, tree, FillRule.NonZero, PRECISION);
  const out: Ring[][] = [];
  const stray: Ring[] = [];
  const visitOuter = (node: PolyPathD): void => {
    if (!node.poly || node.poly.length < 3) return;
    const ring = fromPath(node.poly);
    if (ringArea(ring) < 0) stray.push(ring);
    else {
      const polygon: Ring[] = [ring];
      for (let i = 0; i < node.count; i++) {
        const hole = node.child(i);
        if (hole.poly && hole.poly.length >= 3) polygon.push(fromPath(hole.poly));
        for (let k = 0; k < hole.count; k++) visitOuter(hole.child(k));
      }
      out.push(polygon);
    }
  };
  for (let i = 0; i < tree.count; i++) visitOuter(tree.child(i));
  for (const hole of stray) {
    const centre = centroidOf(hole);
    let home: Ring[] | null = null;
    for (const polygon of out)
      if (pointInRing(centre, polygon[0]) && (!home || ringArea(polygon[0]) < ringArea(home[0])))
        home = polygon;
    home?.push(hole);
  }
  return out;
}

/** The area-weighted centre of a ring; its first point when it has no area. */
function centroidOf(ring: Ring): Pt {
  let twice = 0;
  let x = 0;
  let y = 0;
  for (let i = 0; i < ring.length; i++) {
    const [ax, ay] = ring[i];
    const [bx, by] = ring[(i + 1) % ring.length];
    const cross = ax * by - bx * ay;
    twice += cross;
    x += (ax + bx) * cross;
    y += (ay + by) * cross;
  }
  return twice === 0 ? ring[0] : [x / (3 * twice), y / (3 * twice)];
}

/** Even-odd ray cast; a point on an edge may fall either way. */
export function pointInRing(p: Pt, ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi)
      inside = !inside;
  }
  return inside;
}

/** In the outer (first ring) and in none of the holes after it. */
export const pointInPolygon = (p: Pt, rings: Ring[]): boolean =>
  rings.length > 0 && pointInRing(p, rings[0]) && !rings.slice(1).some((h) => pointInRing(p, h));

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function boundsOf(rings: Ring[]): Bounds {
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const ring of rings)
    for (const [x, y] of ring) {
      b.minX = Math.min(b.minX, x);
      b.minY = Math.min(b.minY, y);
      b.maxX = Math.max(b.maxX, x);
      b.maxY = Math.max(b.maxY, y);
    }
  return b;
}

/** Bounds that overlap or come within `gapM` of each other. */
export const boundsNear = (a: Bounds, b: Bounds, gapM: number): boolean =>
  a.minX <= b.maxX + gapM &&
  b.minX <= a.maxX + gapM &&
  a.minY <= b.maxY + gapM &&
  b.minY <= a.maxY + gapM;
