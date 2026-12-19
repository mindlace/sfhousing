import type { LabelledLot } from './types';

export type LotPattern = 'mid-block' | 'corner' | 'through' | 'curved' | 'flag' | 'fallback';

/** A street side curves when its path has several edges and turns by more than this. */
const CURVED_TURN_DEG = 15;

function turnDeg(path: readonly [number, number][]): number {
  let total = 0;
  for (let k = 0; k + 2 < path.length; k++) {
    const a = Math.atan2(path[k + 1][1] - path[k][1], path[k + 1][0] - path[k][0]);
    const b = Math.atan2(path[k + 2][1] - path[k + 1][1], path[k + 2][0] - path[k + 1][0]);
    let diff = Math.abs(b - a);
    if (diff > Math.PI) diff = 2 * Math.PI - diff;
    total += diff;
  }
  return (total * 180) / Math.PI;
}

/** The kind of lot its labelled sides make. */
export function patternOf(l: LabelledLot): LotPattern {
  const streets = l.sides.filter((side) => side.label === 'street');
  if (l.lot.frameFallback || streets.length === 0) return 'fallback';
  if (streets.length >= 2)
    return streets.some((side) => side.role === 'back') ? 'through' : 'corner';
  if (streets.some((side) => side.path.length > 4 && turnDeg(side.path) > CURVED_TURN_DEG)) {
    return 'curved';
  }
  if (l.sides.some((side) => side.label === 'side' && side.role === 'front')) return 'flag';
  return 'mid-block';
}
