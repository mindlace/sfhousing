import {
  booleanOpDWithPolyTree,
  Clipper,
  ClipType,
  differenceD,
  EndType,
  FillRule,
  inflatePathsD,
  intersectD,
  JoinType,
  PolyTreeD,
  simplifyPathD,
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
/**
 * Rings under a square centimetre are clipper's leavings, and some (a hole of collinear points)
 * make its next union run without end: they are dropped, going in and coming out.
 */
const DUST_M2 = 1e-4;
const toPaths = (rings: Ring[]): PathsD =>
  rings.map(toPath).filter((p) => Math.abs(signedArea(p)) >= DUST_M2);
const fromPath = (path: PathD): Ring => path.map((p): Pt => [p.x, p.y]);
const fromPaths = (paths: PathsD): Ring[] =>
  paths.filter((p) => p.length >= 3 && Math.abs(signedArea(p)) >= DUST_M2).map(fromPath);

/** Shoelace area; CCW positive. */
export const ringArea = (ring: Ring): number => signedArea(toPath(ring));

/** The length of the outer rings (CCW, as `region` and the operations return them), holes left out. */
export function outerPerimeter(rings: Ring[]): number {
  let total = 0;
  for (const ring of rings) {
    if (ringArea(ring) <= 0) continue;
    for (let i = 0; i < ring.length; i++) {
      const q = ring[(i + 1) % ring.length];
      total += Math.hypot(q[0] - ring[i][0], q[1] - ring[i][1]);
    }
  }
  return total;
}

/** Signed sum: outers add, holes take away. */
export const area = (rings: Ring[]): number => rings.reduce((s, r) => s + ringArea(r), 0);

export const region = (rings: Ring[]): Ring[] =>
  fromPaths(unionD(toPaths(rings), [], FillRule.EvenOdd, PRECISION));

/**
 * A ring that may cross itself as a region: every point it winds round, by non-zero, so each lobe
 * of a bow tie and both turns of a loop are kept. Its own signed area is not tested going in (a
 * bow tie's is near zero); what comes out is.
 */
export const fillRing = (ring: Ring): Ring[] =>
  ring.length >= 3 ? fromPaths(unionD([toPath(ring)], [], FillRule.NonZero, PRECISION)) : [];

export const union = (...regions: Ring[][]): Ring[] =>
  fromPaths(unionD(toPaths(regions.flat()), [], FillRule.NonZero, PRECISION));

export const difference = (subject: Ring[], clip: Ring[]): Ring[] =>
  fromPaths(differenceD(toPaths(subject), toPaths(clip), FillRule.NonZero, PRECISION));

export const intersect = (subject: Ring[], clip: Ring[]): Ring[] =>
  fromPaths(intersectD(toPaths(subject), toPaths(clip), FillRule.NonZero, PRECISION));

/** Outward by `deltaM` (inward when negative), square corners kept (miter, limit 2). */
export const inflate = (rings: Ring[], deltaM: number): Ring[] =>
  fromPaths(inflatePathsD(toPaths(rings), deltaM, JoinType.Miter, EndType.Polygon, 2, PRECISION));

/**
 * An open path grown by `deltaM` either side, the ends cut square (EndType.Butt). Mitred joins
 * are limited to 2 times the delta (builder's call: a sharp bend keeps its corner, an acute one
 * is cut rather than spiking).
 */
export const inflateOpen = (path: readonly Pt[], deltaM: number): Ring[] =>
  fromPaths(
    inflatePathsD([toPath(path as Ring)], deltaM, JoinType.Miter, EndType.Butt, 2, PRECISION)
  );

/**
 * The ground `pattern` (a ring about its own origin) covers as it is moved along the boundary of
 * each of `rings`: a Minkowski sum with each ring as a closed path, the paths as clipper gives
 * them (their union is the swept band).
 */
export function sweepBoundary(rings: readonly Ring[], pattern: Ring): Ring[] {
  const out: Ring[] = [];
  for (const ring of rings) {
    for (const path of Clipper.minkowskiSumD(toPath(pattern), toPath(ring), true)) {
      out.push(fromPath(path));
    }
  }
  return out;
}

/** Vertices within `epsilonM` of the line through their neighbours removed, then made a region. */
export const simplify = (rings: Ring[], epsilonM: number): Ring[] =>
  union(fromPaths(simplifyPathsD(toPaths(rings), epsilonM, true)));

/**
 * One ring with vertices within `epsilonM` of the line through their neighbours removed, its
 * direction kept; not made a region, so it may cross itself (`isSimpleRing`).
 */
export const simplifyRing = (ring: Ring, epsilonM: number): Ring =>
  simplifyPathD(toPath(ring), epsilonM, true).map((p): Pt => [p.x, p.y]);

/** True when no two edges of the ring cross (neighbouring edges meet only at their vertex). */
export function isSimpleRing(ring: Ring): boolean {
  const n = ring.length;
  const cross = (a: Pt, b: Pt, c: Pt): number =>
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  for (let i = 0; i < n; i++) {
    const [a, b] = [ring[i], ring[(i + 1) % n]];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const [c, d] = [ring[j], ring[(j + 1) % n]];
      if (cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0) return false;
    }
  }
  return true;
}

/**
 * A region as polygons, each [outer, ...holes]; an island in a hole is a polygon of its own. A
 * hole that touches its outer at a point can come back from clipper at the top level; it goes to
 * the smallest polygon whose outer holds a point inside it, so no hole is lost.
 */
export function polygons(rings: Ring[]): Ring[][] {
  const tree = new PolyTreeD();
  booleanOpDWithPolyTree(ClipType.Union, toPaths(rings), null, tree, FillRule.NonZero, PRECISION);
  const nodeOf = (node: PolyPathD): RingTree => {
    const children: RingTree[] = [];
    for (let i = 0; i < node.count; i++) children.push(nodeOf(node.child(i)));
    return { ring: node.poly ? fromPath(node.poly) : [], children };
  };
  const top: RingTree[] = [];
  for (let i = 0; i < tree.count; i++) top.push(nodeOf(tree.child(i)));
  return polygonsOfTree(top);
}

/** Under this a top-level hole no polygon holds is rounding, not ground. */
const SLIVER_M2 = 0.01;

/**
 * Clipper's tree of rings: an outer's children are its holes, a hole's its islands. A ring of
 * under three points is dropped: an outer with all it holds, a hole alone.
 */
export interface RingTree {
  ring: Ring;
  children: RingTree[];
}

/**
 * Polygons from the tree, as `polygons` describes. A hole at the top level (negative area) is
 * placed by a point inside it and outside its islands; its islands are kept. Throws when no
 * polygon holds it, unless it is a sliver under 0.01 m² with no island (clipper's millimetres
 * leave three of these, each under 0.002 m², in the whole population build).
 */
export function polygonsOfTree(top: RingTree[]): Ring[][] {
  const out: Ring[][] = [];
  const stray: RingTree[] = [];
  const visitOuter = (node: RingTree): void => {
    if (node.ring.length < 3) return;
    if (ringArea(node.ring) < 0) {
      stray.push(node);
      return;
    }
    const polygon: Ring[] = [node.ring];
    for (const hole of node.children) {
      if (hole.ring.length >= 3) polygon.push(hole.ring);
      for (const island of hole.children) visitOuter(island);
    }
    out.push(polygon);
  };
  for (const node of top) visitOuter(node);
  for (let k = 0; k < stray.length; k++) {
    const hole = stray[k];
    const inside = pointInside(
      hole.ring,
      hole.children.map((island) => island.ring)
    );
    let home: Ring[] | null = null;
    for (const polygon of out)
      if (pointInRing(inside, polygon[0]) && (!home || ringArea(polygon[0]) < ringArea(home[0])))
        home = polygon;
    if (!home) {
      if (-ringArea(hole.ring) < SLIVER_M2 && !hole.children.length) continue;
      throw new Error(`no polygon holds the hole at ${inside[0]}, ${inside[1]}`);
    }
    home.push(hole.ring);
    for (const island of hole.children) visitOuter(island);
  }
  return out;
}

/**
 * A point inside `ring` and outside every one of `islands`: the middle of the widest span on the
 * level halfway between the two middle heights of the ring's corners, even-odd over all of them.
 */
export function pointInside(ring: Ring, islands: Ring[]): Pt {
  const heights = [...new Set(ring.map(([, y]) => y))].sort((a, b) => a - b);
  const middle = heights.length >> 1;
  const level = heights.length > 1 ? (heights[middle - 1] + heights[middle]) / 2 : heights[0];
  const crossings: number[] = [];
  for (const r of [ring, ...islands])
    for (let i = 0; i < r.length; i++) {
      const [ax, ay] = r[i];
      const [bx, by] = r[(i + 1) % r.length];
      if (ay <= level !== by <= level) crossings.push(ax + ((level - ay) * (bx - ax)) / (by - ay));
    }
  crossings.sort((a, b) => a - b);
  let best: Pt = ring[0];
  let widest = -1;
  for (let i = 0; i + 1 < crossings.length; i += 2)
    if (crossings[i + 1] - crossings[i] > widest) {
      widest = crossings[i + 1] - crossings[i];
      best = [(crossings[i] + crossings[i + 1]) / 2, level];
    }
  return best;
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
