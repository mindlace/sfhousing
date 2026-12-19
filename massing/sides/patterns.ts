import type { Pt } from '../geom/frame';
import type { LabelledLot, Side } from './types';

export type LotPattern = 'mid-block' | 'corner' | 'through' | 'curved' | 'flag' | 'fallback';

/** A street side is curved when its path of several edges turns by this much, net. */
const CURVED_NET_TURN_DEG = 15;
/** A flag lot's pole: a street side no longer than this, with shoulders behind it on both sides. */
const POLE_MAX_M = 8;
/** The shoulders lie at least this far behind the street side. */
const SHOULDER_BEHIND_M = 5;
/** How far a shoulder may reach over the pole's edge and still stand beside the pole. */
const BESIDE_M = 0.5;

/** The signed sum of the path's turns, in degrees, absolute: a zig-zag nets out. */
function netTurnDeg(path: readonly Pt[]): number {
  let total = 0;
  for (let k = 0; k + 2 < path.length; k++) {
    const a: Pt = [path[k + 1][0] - path[k][0], path[k + 1][1] - path[k][1]];
    const b: Pt = [path[k + 2][0] - path[k + 1][0], path[k + 2][1] - path[k + 1][1]];
    total += Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1]);
  }
  return Math.abs((total * 180) / Math.PI);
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

/** The kind of lot its labelled sides make. */
export function patternOf(l: LabelledLot): LotPattern {
  const streets = l.sides.filter((side) => side.label === 'street');
  if (l.lot.frameFallback || streets.length === 0) return 'fallback';
  if (streets.length >= 2)
    return streets.some((side) => side.role === 'back') ? 'through' : 'corner';
  if (streets[0].path.length > 4 && netTurnDeg(streets[0].path) > CURVED_NET_TURN_DEG) {
    return 'curved';
  }
  return isFlag(l, streets[0]) ? 'flag' : 'mid-block';
}
