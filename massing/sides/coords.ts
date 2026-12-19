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
 * on the side's path (the outline with kinks under SIDES.kinkM taken out, `labelSides`), where
 * the normal is the inward normal of the path, taken as the bisector (mitred, scaled so its
 * length across the segment is 1) at each vertex and blended linearly along each segment between
 * the two vertex normals. Beyond an end the end segment's own normal is kept. The map is exact on
 * a straight side and continuous on a bent one; `sideCoords` inverts it exactly (a quadratic in
 * the position along each segment), so `sidePoint(sideCoords(p))` returns p to rounding.
 *
 * The domain: a point with an exact preimage inside the path where the map stretches a metre of
 * along to no more than 1 / 0.15 m. With these normals the stretch at depth h is exactly
 * 1 - h / meet, the meet being the depth where the segment's two end normals meet, so this is
 * one condition: in no deeper than 0.85 of the meet. A segment past that depth is closed there.
 * Where the next open patch lies past closed ones of 2 m or more in all, along would jump by
 * their length, so a strip by that end of the segment is refused: 2 m wide on the ground, wider
 * by as much as the closed patches fold over, the whole segment where they fold far enough. Or
 * a point behind an end's line whose nearest point on the path is that end (along continues the
 * end segment). A point with no preimage
 * inside the path, about as near both ends (within 0.5 m) and near or behind both ends' lines, or
 * whose candidates lie more than half the path apart, is outside it: past the centre of a curve
 * the two ends both reach it and along would jump. Where candidates lie nearer, the one whose
 * along is nearest the point's nearest point on the path is taken. Outside the domain `inDomain`
 * is false and the pair is the nearest-point guess, never a wrong pair given as right.
 *
 * What holds (asserted on every fixture lot, `coords.spec.ts`): every point of the lot whose
 * nearest side is this one is in its domain and comes back within ROUND_TRIP_TOLERANCE_M, and on
 * the deep 90 degree arc in-domain neighbours 0.25 m apart differ in along by under 2 m. Along is
 * not continuous across a side's whole domain: on a side that turns at a corner (a rounded
 * corner's half) far points can switch between a patch and an end's line.
 */
export const ROUND_TRIP_TOLERANCE_M = 0.05;
/** The map may stretch a metre of along into at most 1 / this many metres on the ground. */
const MIN_STRETCH = 0.15;
/** The same limit as a depth: a patch is closed deeper than this share of its meet. */
const DEEPEST_CURVE = 1 - MIN_STRETCH;
/** Closed patches this long in all, between two open ones, get a refused strip beside them. */
const LARGEST_SKIP_M = 2;
/** Both ends of a side this near equally far from a point: no side coordinate for it. */
const END_TIE_M = 0.5;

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
  /** The depth at which the segment's two end normals meet (Infinity where they do not). */
  meetM: number;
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
  const normalsFrom = raw.map((_, k): Pt => (k === 0 ? own[0] : mitre(own[k - 1], own[k])));
  const normalsTo = raw.map((_, k): Pt =>
    k === raw.length - 1 ? own[k] : mitre(own[k], own[k + 1])
  );
  // the end normals, each 1 inward of the segment, meet where their pull along it closes the gap
  const meet = raw.map(({ direction, lengthM }, k) => {
    const closing = dot(normalsFrom[k], direction) - dot(normalsTo[k], direction);
    return closing > 1e-12 ? lengthM / closing : Infinity;
  });
  let startM = 0;
  return raw.map((segment, k) => {
    const result: Segment = {
      ...segment,
      startM,
      normal: own[k],
      sign: inwardSign,
      meetM: meet[k],
      normalFrom: normalsFrom[k],
      normalTo: normalsTo[k]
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

/** Whether a segment's patch is open this deep: in no deeper than DEEPEST_CURVE of its meet. */
const open = (segment: Segment, h: number): boolean => h <= DEEPEST_CURVE * segment.meetM;

/**
 * Whether the point t along segment k and h in is clear of a jump in along. On each side of the
 * segment, when the next open patch lies past closed ones of LARGEST_SKIP_M or more in all,
 * along would jump by their length between the two open patches; so a strip of the segment by
 * that end is refused, LARGEST_SKIP_M wide on the ground, and wider by as much as the closed
 * patches have folded over (their points h in overlap rather than leave a gap). Where they fold
 * far enough, the strip is the whole segment.
 */
function reaches(segments: Segment[], k: number, t: number, h: number, stretch: number): boolean {
  for (const step of [-1, 1]) {
    let skipped = 0;
    // the ground between the two open patches at this depth, negative where they overlap
    let gap = 0;
    let j = k + step;
    while (j >= 0 && j < segments.length && !open(segments[j], h)) {
      skipped += segments[j].lengthM;
      gap += segments[j].lengthM * (1 - h / segments[j].meetM);
      j += step;
    }
    if (j < 0 || j >= segments.length || skipped < LARGEST_SKIP_M) continue;
    // on the ground, at this depth: the line of points h in is the segment's length times stretch
    const toEnd = (step < 0 ? t : segments[k].lengthM - t) * stretch;
    if (toEnd < LARGEST_SKIP_M + Math.max(0, -gap)) return false;
  }
  return true;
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
    if (jacobian >= MIN_STRETCH && reaches(segments, k, t, h, jacobian)) out.push({ t, h });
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
  const interior = found.length;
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
  // with no interior preimage, about as near both ends and near or behind both ends' lines: along
  // would jump from one end to the other
  if (
    interior === 0 &&
    headT < END_TIE_M &&
    tailT > -END_TIE_M &&
    Math.abs(
      Math.hypot(p[0] - head.from[0], p[1] - head.from[1]) -
        Math.hypot(p[0] - tailFrom[0], p[1] - tailFrom[1])
    ) <= END_TIE_M
  ) {
    return guess(segments, p);
  }
  // where patches overlap (past the centre of a curve) the candidates lie far apart along the
  // path, and along is discontinuous there: the point is outside the domain
  const pathM = tail.startM + tail.lengthM;
  const spread = Math.max(...found.map((f) => f.along)) - Math.min(...found.map((f) => f.along));
  if (spread > pathM / 2) return guess(segments, p);
  // a small overlap: the pair whose along is nearest the point's nearest point on the path
  const footAlong = guess(segments, p).alongM;
  const ranked = found.sort(
    (a, b) => Math.abs(a.along - footAlong) - Math.abs(b.along - footAlong)
  );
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

/** `sidePoint` for each of `ats`, the side's segments built once. */
export function sidePoints(side: Side, ats: readonly SidePoint[]): Pt[] {
  const segments = segmentsOf(side);
  return ats.map((at) => {
    if (segments.length === 0) return [side.path[0][0], side.path[0][1]];
    let k = segments.length - 1;
    for (let i = 0; i < segments.length; i++) {
      if (at.alongM < segments[i].startM + segments[i].lengthM) {
        k = i;
        break;
      }
    }
    return pointOn(segments[k], at.alongM - segments[k].startM, at.inM);
  });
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
