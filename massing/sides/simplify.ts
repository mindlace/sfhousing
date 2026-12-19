import type { Pt } from '../geom/frame';

/** Orders points by position alone, so a tie never depends on where a ring starts. */
export const byPosition = (a: Pt, b: Pt): number => {
  const dy = Math.round(a[1] * 1e6) - Math.round(b[1] * 1e6);
  return dy !== 0 ? dy : Math.round(a[0] * 1e6) - Math.round(b[0] * 1e6);
};

/** The distance from p to the segment from a to b, so a needle reaching past a or b is long. */
function segmentDistance(p: Pt, a: Pt, b: Pt): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const squared = dx * dx + dy * dy;
  const t =
    squared < 1e-18
      ? 0
      : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / squared));
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

/**
 * The indices of `points` that stay when kinks under `kinkM` are taken out: a vertex within
 * `kinkM` of the segment between its neighbours, or at the end of an edge shorter than `kinkM`,
 * goes, the one nearest its segment first (a tie by position), and the neighbours are then judged
 * anew. A vertex `pinned` marks never goes. A closed ring keeps at least 3 points; an open path
 * keeps its ends. The result does not depend on the ring's start or direction.
 */
export function keptVertices(
  points: readonly Pt[],
  closed: boolean,
  kinkM: number,
  pinned: readonly boolean[] = []
): number[] {
  let kept = points.map((_, k) => k);
  const floor = closed ? 3 : 2;
  while (kept.length > floor) {
    let best = -1;
    let bestDeviation = Infinity;
    for (let i = 0; i < kept.length; i++) {
      if (!closed && (i === 0 || i === kept.length - 1)) continue;
      if (pinned[kept[i]]) continue;
      const here = points[kept[i]];
      const before = points[kept[(i - 1 + kept.length) % kept.length]];
      const after = points[kept[(i + 1) % kept.length]];
      const deviation = segmentDistance(here, before, after);
      const short = Math.min(
        Math.hypot(here[0] - before[0], here[1] - before[1]),
        Math.hypot(here[0] - after[0], here[1] - after[1])
      );
      if (deviation >= kinkM && short >= kinkM) continue;
      const better =
        best < 0 ||
        deviation < bestDeviation - 1e-9 ||
        (Math.abs(deviation - bestDeviation) <= 1e-9 && byPosition(here, points[kept[best]]) < 0);
      if (better) {
        best = i;
        bestDeviation = deviation;
      }
    }
    if (best < 0) break;
    kept = kept.filter((_, i) => i !== best);
  }
  return kept;
}
