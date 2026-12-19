import {
  Clipper,
  FillRule,
  inflatePathsD,
  intersectD,
  EndType,
  JoinType,
  simplifyPathD,
  simplifyPathsD,
  unionD
} from 'clipper2-ts';
import {
  fromPath,
  fromPaths,
  pointInRing,
  PRECISION,
  ringArea,
  toPath,
  toPaths,
  union
} from '../../src/lib/solids/rings';
import type { Pt, Ring } from './frame';

/**
 * Clipper wrappers on rings. A region is a list of rings as clipper returns them: outers CCW,
 * holes CW, nothing crossing. `region` makes one from any rings (even-odd, so winding and repeated
 * points do not matter); the operations between regions use non-zero. The operations the slab
 * mesher uses live in src/lib/solids/rings.ts and are re-exported here.
 */

export {
  area,
  difference,
  inflate,
  pointInRing,
  pointInside,
  polygons,
  polygonsOfTree,
  PRECISION,
  region,
  ringArea,
  union,
  type RingTree
} from '../../src/lib/solids/rings';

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

/**
 * A ring that may cross itself as a region: every point it winds round, by non-zero, so each lobe
 * of a bow tie and both turns of a loop are kept. Its own signed area is not tested going in (a
 * bow tie's is near zero); what comes out is.
 */
export const fillRing = (ring: Ring): Ring[] =>
  ring.length >= 3 ? fromPaths(unionD([toPath(ring)], [], FillRule.NonZero, PRECISION)) : [];

export const intersect = (subject: Ring[], clip: Ring[]): Ring[] =>
  fromPaths(intersectD(toPaths(subject), toPaths(clip), FillRule.NonZero, PRECISION));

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
