import type { Pt, Ring } from '../geom/frame';
import { storiesOf } from '../geom/grid';
import type { Massing } from '../geom/massing';
import { inflate, ringArea, simplify, union } from '../geom/rings';

/** Hairline gaps between touching columns are closed by growing and shrinking by this. */
const JOIN_M = 0.05;
/** Rings under this area are not counted. */
const MIN_RING_M2 = 4;
/** Wiggles under this are smoothed away, the same for real and simulated. */
const SMOOTH_M = 1;
/** A vertex turning less than this is not a corner. */
const CORNER_TURN_RAD = (15 * Math.PI) / 180;

/**
 * A ring smoothed at `toleranceM` with the region helper (vertices within it of the line through
 * their neighbours go). It is started from the vertex farthest from the ring's box centre (a
 * corner, whatever the ring's own start or any points along walls; the lower x, then y, at a tie),
 * so where the ring was written to start changes nothing, and wound CCW so a hole survives.
 */
function smoothRing(ring: Ring, toleranceM: number): Ring[] {
  const xs = ring.map((p) => p[0]);
  const ys = ring.map((p) => p[1]);
  const centre: Pt = [
    (Math.min(...xs) + Math.max(...xs)) / 2,
    (Math.min(...ys) + Math.max(...ys)) / 2
  ];
  const key = (p: Pt): number => Math.round(Math.hypot(p[0] - centre[0], p[1] - centre[1]) * 1000);
  let first = 0;
  ring.forEach((p, k) => {
    const best = ring[first];
    if (
      key(p) > key(best) ||
      (key(p) === key(best) && (p[0] < best[0] || (p[0] === best[0] && p[1] < best[1])))
    )
      first = k;
  });
  const start = [...ring.slice(first), ...ring.slice(0, first)];
  return simplify([ringArea(start) < 0 ? start.reverse() : start], toleranceM);
}

/**
 * Corners of the built outline, on the vectors: the union of the columns of one story or more
 * (hairline gaps closed), every outer ring and hole of 4 m² or more smoothed at 1 m, and the sum
 * over vertices turning 15 degrees or more of |turn| in right angles. A rectangle is 4, a jog of
 * 1.5 m or more 6, a bay 8, a chamfer of any length one corner in all (two 45-degree turns).
 */
export function cornerCount(m: Massing): number {
  const built = m.columns.filter((c) => storiesOf(c.topM) >= 1).flatMap((c) => c.rings);
  if (!built.length) return 0;
  const outline = inflate(inflate(union(built), JOIN_M), -JOIN_M);
  let turning = 0;
  for (const ring of outline) {
    if (Math.abs(ringArea(ring)) < MIN_RING_M2) continue;
    for (const points of smoothRing(ring, SMOOTH_M)) {
      const n = points.length;
      for (let k = 0; k < n; k++) {
        const a = points[(k + n - 1) % n];
        const b = points[k];
        const c = points[(k + 1) % n];
        const turn = Math.abs(
          Math.atan2(
            (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]),
            (b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1])
          )
        );
        if (turn >= CORNER_TURN_RAD) turning += turn;
      }
    }
  }
  return turning / (Math.PI / 2);
}
