import type { Pt } from '../geom/frame';
import type { Side } from './types';

export interface SidePoint {
  alongM: number;
  inM: number;
}

/** `inDomain` false: the point is outside the domain below and the pair is only a nearest guess. */
export interface SideCoords extends SidePoint {
  inDomain: boolean;
}

/**
 * The method: a side's coordinates are the map
 *   point(along, in) = path(along) + in * normal(along)
 * where the normal is the inward normal of the path, taken as the bisector (mitred, scaled so its
 * length across the segment is 1) at each vertex and blended linearly along each segment between
 * the two vertex normals. Beyond an end the end segment's own normal is kept. The map is exact on
 * a straight side and continuous on a bent one; `sideCoords` inverts it exactly (a quadratic in
 * the position along each segment), so `sidePoint(sideCoords(p))` returns p to rounding.
 *
 * The domain is every point with an exact preimage the map reaches without folding (the Jacobian
 * of the map positive), or beyond an end where the end is the path's nearest point. Where patches
 * overlap, past the centre of a curve, the pair whose along is nearest the point's nearest point
 * on the path is taken; with two nearest points as near (within 0.05 m) more than half the path apart, the
 * point is outside the domain. It holds every point of the lot whose nearest point on the side is the side's own, on
 * a side bending up to 90 degrees in all, and on a convex bend reaches inward as far as the
 * mitre lines of neighbouring vertices stay apart (the centre of a curve). Elsewhere `inDomain`
 * is false and the pair is the nearest-point guess, never a wrong pair given as right.
 */
export const ROUND_TRIP_TOLERANCE_M = 0.05;
/** Two candidate pairs this near in along are one; two nearest points this near in distance tie. */
const TIE_M = 0.05;

interface Segment {
  from: Pt;
  direction: Pt;
  lengthM: number;
  /** Arc length of the side's path at `from`. */
  startM: number;
  /** The inward normals at `from` and at the end, mitred. */
  normalFrom: Pt;
  normalTo: Pt;
  /** The segment's own inward normal. */
  normal: Pt;
  /** 1 when inward is the left of the path, -1 when the right. */
  sign: number;
}

const cross = (a: Pt, b: Pt): number => a[0] * b[1] - a[1] * b[0];
const dot = (a: Pt, b: Pt): number => a[0] * b[0] + a[1] * b[1];
/** A mitre this sharp (a turn over about 154 degrees) is held back. */
const MITRE_FLOOR = 0.1;

/** The segments of a side's path, each with the normals the map blends. */
function segmentsOf(side: Side): Segment[] {
  const raw: { from: Pt; direction: Pt; lengthM: number }[] = [];
  for (let k = 0; k + 1 < side.path.length; k++) {
    const from = side.path[k];
    const to = side.path[k + 1];
    const lengthM = Math.hypot(to[0] - from[0], to[1] - from[1]);
    if (lengthM > 0) {
      raw.push({
        from,
        direction: [(to[0] - from[0]) / lengthM, (to[1] - from[1]) / lengthM],
        lengthM
      });
    }
  }
  // inward is the left of the path on a counterclockwise ring, the right on a clockwise one
  let leftSum: Pt = [0, 0];
  for (const { direction, lengthM } of raw) {
    leftSum = [leftSum[0] - direction[1] * lengthM, leftSum[1] + direction[0] * lengthM];
  }
  const inwardSign = dot(leftSum, side.normal) <= 0 ? 1 : -1;
  const own = raw.map(({ direction }): Pt => [
    -inwardSign * direction[1],
    inwardSign * direction[0]
  ]);
  const mitre = (a: Pt, b: Pt): Pt => {
    const scale = Math.max(MITRE_FLOOR, 1 + dot(a, b));
    return [(a[0] + b[0]) / scale, (a[1] + b[1]) / scale];
  };
  let startM = 0;
  return raw.map((segment, k) => {
    const result: Segment = {
      ...segment,
      startM,
      normal: own[k],
      sign: inwardSign,
      normalFrom: k === 0 ? own[0] : mitre(own[k - 1], own[k]),
      normalTo: k === raw.length - 1 ? own[k] : mitre(own[k], own[k + 1])
    };
    startM += segment.lengthM;
    return result;
  });
}

const normalAt = (segment: Segment, t: number): Pt => {
  const s = Math.min(1, Math.max(0, t / segment.lengthM));
  return [
    segment.normalFrom[0] + s * (segment.normalTo[0] - segment.normalFrom[0]),
    segment.normalFrom[1] + s * (segment.normalTo[1] - segment.normalFrom[1])
  ];
};

/** The frame point at distance t along the segment (the line beyond its ends) and h inward. */
const pointOn = (segment: Segment, t: number, h: number): Pt => {
  const n = normalAt(segment, t);
  return [
    segment.from[0] + segment.direction[0] * t + n[0] * h,
    segment.from[1] + segment.direction[1] * t + n[1] * h
  ];
};

/** The foot of p on the segment, clamped to it (or not, on an end of the path). */
function projected(
  segments: Segment[],
  k: number,
  p: Pt,
  extend = true
): { t: number; distance: number } {
  const segment = segments[k];
  const raw = dot([p[0] - segment.from[0], p[1] - segment.from[1]], segment.direction);
  const low = extend && k === 0 ? -Infinity : 0;
  const high = extend && k === segments.length - 1 ? Infinity : segment.lengthM;
  const t = Math.min(high, Math.max(low, raw));
  const foot: Pt = [
    segment.from[0] + segment.direction[0] * t,
    segment.from[1] + segment.direction[1] * t
  ];
  return { t, distance: Math.hypot(p[0] - foot[0], p[1] - foot[1]) };
}

interface Candidate {
  t: number;
  h: number;
}

/** The (t, h) of p in one segment's patch, by solving cross(p - from - t d, N(t)) = 0 for t. */
function invertIn(segments: Segment[], k: number, p: Pt): Candidate[] {
  const segment = segments[k];
  const { lengthM, direction, normalFrom, normalTo } = segment;
  const w: Pt = [p[0] - segment.from[0], p[1] - segment.from[1]];
  const delta: Pt = [normalTo[0] - normalFrom[0], normalTo[1] - normalFrom[1]];
  const a = -cross(direction, delta) / lengthM;
  const b = cross(w, delta) / lengthM - cross(direction, normalFrom);
  const c = cross(w, normalFrom);
  const roots: number[] = [];
  if (Math.abs(a) < 1e-12) {
    if (Math.abs(b) > 1e-12) roots.push(-c / b);
  } else {
    const discriminant = b * b - 4 * a * c;
    if (discriminant >= 0) {
      const root = Math.sqrt(discriminant);
      roots.push((-b + root) / (2 * a), (-b - root) / (2 * a));
    }
  }
  const out: Candidate[] = [];
  const slack = 1e-9;
  for (const t of roots) {
    // beyond an end the end segment keeps its own normal: that is the extension, below
    if (t < -slack || t > lengthM + slack) continue;
    const n = normalAt(segment, t);
    const along = [w[0] - t * direction[0], w[1] - t * direction[1]] as Pt;
    const h = dot(along, n) / dot(n, n);
    // the Jacobian of (t, h) -> point: (d + h dN/dt, N)
    const slope: Pt = [delta[0] / lengthM, delta[1] / lengthM];
    const jacobian =
      segment.sign * cross([direction[0] + h * slope[0], direction[1] + h * slope[1]], n);
    if (jacobian > 1e-9) out.push({ t, h });
  }
  return out;
}

function guess(segments: Segment[], p: Pt): SideCoords {
  let best = 0;
  let bestDistance = Infinity;
  let bestT = 0;
  for (let k = 0; k < segments.length; k++) {
    const { t, distance } = projected(segments, k, p);
    if (distance < bestDistance - 1e-12) {
      bestDistance = distance;
      best = k;
      bestT = t;
    }
  }
  const segment = segments[best];
  const t = bestT;
  const foot: Pt = [
    segment.from[0] + segment.direction[0] * t,
    segment.from[1] + segment.direction[1] * t
  ];
  return {
    alongM: segment.startM + t,
    inM: dot([p[0] - foot[0], p[1] - foot[1]], segment.normal),
    inDomain: false
  };
}

/**
 * Along: arc length along the side's path from its first point; in: distance from the path
 * inward (negative outside), for either winding of the ring. See the method and domain above.
 */
export function sideCoords(side: Side, p: Pt): SideCoords {
  const segments = segmentsOf(side);
  if (segments.length === 0) return { alongM: 0, inM: 0, inDomain: false };
  const found: { along: number; h: number }[] = [];
  for (let k = 0; k < segments.length; k++) {
    for (const { t, h } of invertIn(segments, k, p)) {
      found.push({ along: segments[k].startM + t, h });
    }
  }
  // beyond an end the end segment's line, with its own normal
  const head = segments[0];
  const tail = segments[segments.length - 1];
  // an end's own line is used only where the end is the path's nearest point to p
  let nearestM = Infinity;
  for (let k = 0; k < segments.length; k++) {
    nearestM = Math.min(nearestM, projected(segments, k, p, false).distance);
  }
  const headT = dot([p[0] - head.from[0], p[1] - head.from[1]], head.direction);
  if (headT < 0 && Math.hypot(p[0] - head.from[0], p[1] - head.from[1]) <= nearestM + 1e-9) {
    found.push({ along: headT, h: dot([p[0] - head.from[0], p[1] - head.from[1]], head.normal) });
  }
  const tailFrom: Pt = [
    tail.from[0] + tail.direction[0] * tail.lengthM,
    tail.from[1] + tail.direction[1] * tail.lengthM
  ];
  const tailT = dot([p[0] - tailFrom[0], p[1] - tailFrom[1]], tail.direction);
  if (tailT > 0 && Math.hypot(p[0] - tailFrom[0], p[1] - tailFrom[1]) <= nearestM + 1e-9) {
    found.push({
      along: tail.startM + tail.lengthM + tailT,
      h: dot([p[0] - tailFrom[0], p[1] - tailFrom[1]], tail.normal)
    });
  }
  if (found.length === 0) return guess(segments, p);
  // where patches overlap (past the centre of a curve) the pair whose along is nearest the
  // point's nearest point on the path is taken; with two nearest points as near, none is
  const pathM = segments[segments.length - 1].startM + segments[segments.length - 1].lengthM;
  const feet = segments
    .map((segment, k) => {
      const { t, distance } = projected(segments, k, p, false);
      return { along: segment.startM + t, distance };
    })
    .sort((a, b) => a.distance - b.distance);
  const ranked = found
    .map((pair) => ({ ...pair, apart: Math.abs(pair.along - feet[0].along) }))
    .sort((a, b) => a.apart - b.apart);
  const tied = feet.find(
    (foot) =>
      Math.abs(foot.along - feet[0].along) > pathM / 2 && foot.distance - feet[0].distance <= TIE_M
  );
  if (tied) return guess(segments, p);
  return { alongM: ranked[0].along, inM: ranked[0].h, inDomain: true };
}

/** The frame point at side coordinates `at`; along beyond an end continues the end segment. */
export function sidePoint(side: Side, at: SidePoint): Pt {
  const segments = segmentsOf(side);
  if (segments.length === 0) return [side.path[0][0], side.path[0][1]];
  let k = segments.length - 1;
  for (let i = 0; i < segments.length; i++) {
    if (at.alongM < segments[i].startM + segments[i].lengthM) {
      k = i;
      break;
    }
  }
  return pointOn(segments[k], at.alongM - segments[k].startM, at.inM);
}

/** The side whose path is nearest p; the first at a tie. */
export function nearestSide(sides: readonly Side[], p: Pt): Side {
  let best = sides[0];
  let bestDistance = Infinity;
  for (const side of sides) {
    const segments = segmentsOf(side);
    for (let k = 0; k < segments.length; k++) {
      const { distance } = projected(segments, k, p, false);
      if (distance < bestDistance - 1e-12) {
        bestDistance = distance;
        best = side;
      }
    }
  }
  return best;
}
