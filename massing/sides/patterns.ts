import type { Pt } from '../geom/frame';
import { SIDES } from './label';
import { keptVertices } from './simplify';
import type { LabelledLot, Side } from './types';

export type LotPattern = 'mid-block' | 'corner' | 'through' | 'curved' | 'flag' | 'fallback';

/** A street side is curved when its path of several edges swings its heading by this much. */
const CURVED_SWING_DEG = 15;
/** A flag lot's pole: a street side no longer than this, with shoulders behind it on both sides. */
const POLE_MAX_M = 8;
/** The shoulders lie at least this far behind the street side. */
const SHOULDER_BEHIND_M = 5;
/** How far a shoulder may reach over the pole's edge and still stand beside the pole. */
const BESIDE_M = 0.5;

/** How far the heading swings along the path, kinks taken out, in degrees: an S-curve counts, a zig-zag does not. */
function swingDeg(raw: readonly Pt[]): number {
  const path = keptVertices(raw, false, SIDES.kinkM).map((k) => raw[k]);
  let running = 0;
  let low = 0;
  let high = 0;
  for (let k = 0; k + 2 < path.length; k++) {
    const a: Pt = [path[k + 1][0] - path[k][0], path[k + 1][1] - path[k][1]];
    const b: Pt = [path[k + 2][0] - path[k + 1][0], path[k + 2][1] - path[k + 1][1]];
    running += Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1]);
    low = Math.min(low, running);
    high = Math.max(high, running);
  }
  return ((high - low) * 180) / Math.PI;
}

const xs = (side: Side): number[] => side.path.map((p) => p[0]);
const ys = (side: Side): number[] => side.path.map((p) => p[1]);

/** A pole: one narrow street side with sides facing the front behind it, left and right of it. */
function isFlag(l: LabelledLot, street: Side): boolean {
  if (street.lengthM > POLE_MAX_M) return false;
  const behind = l.sides.filter(
    (side) =>
      side.label === 'side' &&
      side.role === 'front' &&
      Math.min(...ys(side)) >= Math.max(...ys(street)) + SHOULDER_BEHIND_M
  );
  const poleLeft = Math.min(...xs(street));
  const poleRight = Math.max(...xs(street));
  return (
    behind.some((side) => Math.max(...xs(side)) <= poleLeft + BESIDE_M) &&
    behind.some((side) => Math.min(...xs(side)) >= poleRight - BESIDE_M)
  );
}

/** Street sides whose outward normals are this close (cosine) face one frontage. */
const SAME_FRONTAGE = 0.7;

/**
 * How many frontages the street sides make: sides facing the same way, linked in chains (a side
 * joins every group it faces like), so the count does not depend on the order of the sides.
 */
function frontages(streets: readonly Side[]): number {
  const parent = streets.map((_, k) => k);
  const root = (k: number): number => (parent[k] === k ? k : (parent[k] = root(parent[k])));
  streets.forEach((a, i) => {
    streets.forEach((b, j) => {
      if (a.normal[0] * b.normal[0] + a.normal[1] * b.normal[1] > SAME_FRONTAGE)
        parent[root(i)] = root(j);
    });
  });
  return new Set(streets.map((_, k) => root(k))).size;
}

/**
 * The kind of lot its labelled sides make. Street sides of `SIDES.streetRunM` or more (all of
 * them when none is) are grouped by the way they face: one facing the back makes a through lot,
 * two groups a corner, and a frontage with a hole in it stays one frontage.
 */
export function patternOf(l: LabelledLot): LotPattern {
  const streets = l.sides.filter((side) => side.label === 'street');
  if (l.lot.frameFallback || streets.length === 0) return 'fallback';
  const long = streets.filter((side) => side.lengthM >= SIDES.streetRunM);
  const counted = long.length > 0 ? long : streets;
  if (counted.some((side) => side.role === 'back')) return 'through';
  if (frontages(counted) >= 2) return 'corner';
  if (streets.length >= 2) return 'mid-block';
  if (streets[0].path.length > 4 && swingDeg(streets[0].path) > CURVED_SWING_DEG) {
    return 'curved';
  }
  return isFlag(l, streets[0]) ? 'flag' : 'mid-block';
}
