import type { Pt, Ring } from '../geom/frame';
import { storiesOf } from '../geom/grid';
import type { Massing } from '../geom/massing';
import { inflate, ringArea, union } from '../geom/rings';

/** Hairline gaps between touching columns are closed by growing and shrinking by this. */
const JOIN_M = 0.05;
/** Rings under this area are not counted. */
const MIN_RING_M2 = 4;
/** Wiggles under this are smoothed away, the same for real and simulated. */
const SMOOTH_M = 1;
/** A vertex turning less than this is not a corner. */
const CORNER_TURN_RAD = (15 * Math.PI) / 180;

/** A cluster of vertices joined by short edges is one vertex when it spans no more than this. */
const CLUSTER_SPAN_M = 3;

/**
 * A ring smoothed so wiggles under `toleranceM` go: vertices joined by edges shorter than it form
 * a cluster, and a cluster that spans no more than 3 m is one vertex at its mean (a 0.5 m jog
 * becomes one slight bend; a chamfer of 0.8 m, one corner). It reads edge lengths only, so the
 * result is the same for any start of the ring and any turn of the shape, and a long run of short
 * edges (a drawn curve) is left as drawn.
 */
function smoothRing(ring: Ring, toleranceM: number): Ring {
  const n = ring.length;
  const length = (k: number): number =>
    Math.hypot(ring[(k + 1) % n][0] - ring[k][0], ring[(k + 1) % n][1] - ring[k][1]);
  let start = -1;
  for (let k = 0; k < n && start < 0; k++) if (length((k + n - 1) % n) >= toleranceM) start = k;
  if (start < 0) return ring;
  const out: Ring = [];
  let k = 0;
  while (k < n) {
    const cluster: Pt[] = [ring[(start + k) % n]];
    while (k < n - 1 && length((start + k) % n) < toleranceM) {
      k++;
      cluster.push(ring[(start + k) % n]);
    }
    k++;
    const xs = cluster.map((p) => p[0]);
    const ys = cluster.map((p) => p[1]);
    const span = Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
    if (span <= CLUSTER_SPAN_M)
      out.push([
        xs.reduce((a, b) => a + b, 0) / xs.length,
        ys.reduce((a, b) => a + b, 0) / ys.length
      ]);
    else out.push(...cluster);
  }
  return out;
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
    const points = smoothRing(ring, SMOOTH_M);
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
  return turning / (Math.PI / 2);
}
