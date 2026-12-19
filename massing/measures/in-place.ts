import type { Pt } from '../geom/frame';
import type { HeightGrid } from '../geom/grid';
import { storiesOf } from '../geom/grid';
import type { Massing } from '../geom/massing';
import { area } from '../geom/rings';
import type { MeasuredLot } from '../population/types';
import type { IN_PLACE_MEASURE_IDS } from './registry';

export type InPlaceMeasures = Record<(typeof IN_PLACE_MEASURE_IDS)[number], number>;

/** A neighbour whose front stands this much behind the street's own line is across the street. */
const ACROSS_STREET_M = 0.5;
/** Neighbours that read as beside the lot start within this of the street. */
const BESIDE_M = 20;

const NONE: InPlaceMeasures = {
  hasNeighbours: 0,
  heightOverNeighbours: 0,
  frontLineUp: 0,
  depthOverNeighbours: 0
};

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Signed distance from a street side's line, positive on the lot's side (outer is CCW). */
function sideDistance(p: Pt, a: Pt, b: Pt): number {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  return ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) / length;
}

function segmentDistance(p: Pt, a: Pt, b: Pt): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const t = Math.max(
    0,
    Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy))
  );
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

/**
 * The building against what stands beside it. A neighbour column counts when its front is within
 * 20 m of the street and no more than 0.5 m across it; its front and rear are the least and
 * greatest distance of its corners from the lot's nearest street side, measured from the side's
 * line. The building's own front line is the median, over the lot's columns of cells, of the first
 * built cell's near edge; its depth is the far edge of its farthest cell. With no such neighbour
 * every measure is 0.
 */
export function measureInPlace(
  g: HeightGrid,
  lot: MeasuredLot,
  neighbours: Massing
): InPlaceMeasures {
  const sides = lot.outer
    .map((a, i): [Pt, Pt] => [a, lot.outer[(i + 1) % lot.outer.length]])
    .filter((_, i) => lot.streetSides[i])
    .filter(([a, b]) => Math.hypot(b[0] - a[0], b[1] - a[1]) > 0);
  if (!sides.length) return NONE;

  const beside: { front: number; rear: number; stories: number; areaM2: number }[] = [];
  for (const column of neighbours.columns) {
    if (storiesOf(column.topM) === 0) continue;
    const signed = column.rings[0].map((p) => {
      const [a, b] = sides.reduce((best, s) =>
        segmentDistance(p, s[0], s[1]) < segmentDistance(p, best[0], best[1]) ? s : best
      );
      return sideDistance(p, a, b);
    });
    const front = Math.min(...signed);
    if (front < -ACROSS_STREET_M || front > BESIDE_M) continue;
    beside.push({
      front: Math.max(0, front),
      rear: Math.max(...signed),
      stories: storiesOf(column.topM),
      areaM2: area(column.rings)
    });
  }
  if (!beside.length) return NONE;

  // lines run across the longest street side: columns of cells for a side along x, else rows
  const longest = sides.reduce((best, s) =>
    Math.hypot(s[1][0] - s[0][0], s[1][1] - s[0][1]) >
    Math.hypot(best[1][0] - best[0][0], best[1][1] - best[0][1])
      ? s
      : best
  );
  const alongX = Math.abs(longest[1][0] - longest[0][0]) >= Math.abs(longest[1][1] - longest[0][1]);
  const nearest = new Map<number, number>();
  let top = 0;
  let depth = 0;
  for (let j = 0; j < g.ny; j++)
    for (let i = 0; i < g.nx; i++) {
      const k = j * g.nx + i;
      if (!g.inLot[k] || !g.stories[k]) continue;
      const line = alongX ? i : j;
      nearest.set(line, Math.min(nearest.get(line) ?? Infinity, g.toStreet[k]));
    }
  const firstBuilt = [...nearest.values()].map((d) => d - g.cellM / 2);
  for (let k = 0; k < g.stories.length; k++)
    if (g.inLot[k] && g.stories[k]) {
      top = Math.max(top, g.stories[k]);
      depth = Math.max(depth, g.toStreet[k] + g.cellM / 2);
    }
  if (!firstBuilt.length) return { ...NONE, hasNeighbours: 1 };

  const totalArea = beside.reduce((s, n) => s + n.areaM2, 0);
  const neighbourStories = beside.reduce((s, n) => s + n.stories * n.areaM2, 0) / totalArea;
  return {
    hasNeighbours: 1,
    heightOverNeighbours: top - neighbourStories,
    frontLineUp: median(firstBuilt) - median(beside.map((n) => n.front)),
    depthOverNeighbours: depth - median(beside.map((n) => n.rear))
  };
}
