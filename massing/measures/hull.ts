import type { Pt } from '../geom/frame';
import { storiesOf } from '../geom/grid';
import type { Massing } from '../geom/massing';
import { area, union } from '../geom/rings';

/** Twice the signed area of the triangle o, a, b: positive when a to b turns left about o. */
const turn = (o: Pt, a: Pt, b: Pt): number =>
  (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

/** The convex hull's area of a set of points, by Andrew's monotone chain. */
function hullAreaM2(points: Pt[]): number {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const chain = (ordered: Pt[]): Pt[] => {
    const kept: Pt[] = [];
    for (const p of ordered) {
      while (kept.length >= 2 && turn(kept[kept.length - 2], kept[kept.length - 1], p) <= 0)
        kept.pop();
      kept.push(p);
    }
    kept.pop();
    return kept;
  };
  const hull = [...chain(sorted), ...chain(sorted.reverse())];
  let twice = 0;
  for (let k = 0; k < hull.length; k++) {
    const [x0, y0] = hull[k];
    const [x1, y1] = hull[(k + 1) % hull.length];
    twice += x0 * y1 - x1 * y0;
  }
  return Math.abs(twice) / 2;
}

/**
 * Built ground over its convex hull: the union of the columns of 1 story or more (a court is a
 * hole, so not built) over the hull of their outline; 0 with none. Read off the vector outline,
 * not the grid: a 1 m raster's hull overshoots a turned edge by up to 0.7 m, so it would read
 * a turn as an emptier shape. Takes the massing at the detail level.
 */
export function outlineHullFill(m: Massing): number {
  const built = m.columns.filter((c) => storiesOf(c.topM) >= 1);
  if (!built.length) return 0;
  const ground = union(...built.map((c) => c.rings));
  const hull = hullAreaM2(ground.flat());
  return hull > 0 ? area(ground) / hull : 0;
}
