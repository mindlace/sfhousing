import type { Pt } from '../geom/frame';
import type { Side } from './types';

export interface SidePoint {
  alongM: number;
  inM: number;
}

interface Segment {
  from: Pt;
  direction: Pt;
  lengthM: number;
  /** Arc length of the side's path at `from`. */
  startM: number;
}

function segmentsOf(side: Side): Segment[] {
  const segments: Segment[] = [];
  let startM = 0;
  for (let k = 0; k + 1 < side.path.length; k++) {
    const from = side.path[k];
    const to = side.path[k + 1];
    const lengthM = Math.hypot(to[0] - from[0], to[1] - from[1]);
    if (lengthM === 0) continue;
    segments.push({
      from,
      direction: [(to[0] - from[0]) / lengthM, (to[1] - from[1]) / lengthM],
      lengthM,
      startM
    });
    startM += lengthM;
  }
  return segments;
}

/** The ring's winding makes the inward side the left of the direction. */
const inwardOf = (direction: Pt): Pt => [-direction[1], direction[0]];

/** The distance along a segment of p's projection, clamped to the segment unless an end segment extends. */
function projected(segments: Segment[], k: number, p: Pt): { t: number; distance: number } {
  const segment = segments[k];
  const raw =
    (p[0] - segment.from[0]) * segment.direction[0] +
    (p[1] - segment.from[1]) * segment.direction[1];
  const low = k === 0 ? -Infinity : 0;
  const high = k === segments.length - 1 ? Infinity : segment.lengthM;
  const t = Math.min(high, Math.max(low, raw));
  const foot: Pt = [
    segment.from[0] + segment.direction[0] * t,
    segment.from[1] + segment.direction[1] * t
  ];
  return { t, distance: Math.hypot(p[0] - foot[0], p[1] - foot[1]) };
}

/**
 * Along: arc length along the side's path from its first point; in: distance from the path
 * inward (negative outside). The nearest segment is used; beyond an end, the end segment's line.
 */
export function sideCoords(side: Side, p: Pt): SidePoint {
  const segments = segmentsOf(side);
  if (segments.length === 0) return { alongM: 0, inM: 0 };
  let best = 0;
  let bestDistance = Infinity;
  for (let k = 0; k < segments.length; k++) {
    const { distance } = projected(segments, k, p);
    if (distance < bestDistance - 1e-12) {
      bestDistance = distance;
      best = k;
    }
  }
  const segment = segments[best];
  const { t } = projected(segments, best, p);
  const inward = inwardOf(segment.direction);
  const foot: Pt = [
    segment.from[0] + segment.direction[0] * t,
    segment.from[1] + segment.direction[1] * t
  ];
  return {
    alongM: segment.startM + t,
    inM: (p[0] - foot[0]) * inward[0] + (p[1] - foot[1]) * inward[1]
  };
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
  const segment = segments[k];
  const t = at.alongM - segment.startM;
  const inward = inwardOf(segment.direction);
  return [
    segment.from[0] + segment.direction[0] * t + inward[0] * at.inM,
    segment.from[1] + segment.direction[1] * t + inward[1] * at.inM
  ];
}

/** The side whose path is nearest p; the first at a tie. */
export function nearestSide(sides: readonly Side[], p: Pt): Side {
  let best = sides[0];
  let bestDistance = Infinity;
  for (const side of sides) {
    const segments = segmentsOf(side);
    let distance = Infinity;
    for (let k = 0; k < segments.length; k++) {
      const segment = segments[k];
      const raw =
        (p[0] - segment.from[0]) * segment.direction[0] +
        (p[1] - segment.from[1]) * segment.direction[1];
      const t = Math.min(segment.lengthM, Math.max(0, raw));
      distance = Math.min(
        distance,
        Math.hypot(
          p[0] - segment.from[0] - segment.direction[0] * t,
          p[1] - segment.from[1] - segment.direction[1] * t
        )
      );
    }
    if (distance < bestDistance - 1e-12) {
      bestDistance = distance;
      best = side;
    }
  }
  return best;
}
