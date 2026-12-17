import type { Ring } from '../geom/frame';
import type { Box } from '../geom/massing';
import { intersect, pointInRing, region, union } from '../geom/rings';

/** A synthetic lot in its own frame (metres, front edge on y = 0); a subset of the population's `Lot`. */
export interface FixtureLot {
  id: string;
  outer: Ring;
  rings: Ring[];
  areaM2: number;
  /** One per edge of `outer`: edge i runs from outer[i] to outer[i + 1]. */
  streetSides: boolean[];
}

/** Axis-aligned rectangle, CCW. */
export const rect = (x0: number, y0: number, x1: number, y1: number): Ring => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1]
];

const lot = (id: string, outer: Ring, areaM2: number, streetSides: boolean[]): FixtureLot => ({
  id,
  outer,
  rings: [outer],
  areaM2,
  streetSides
});

/** A row lot, 25 ft by 100 ft: 7.6 × 30.5 m = 231.8 m², the street on the front. */
export const rowLot = (): FixtureLot =>
  lot('row', rect(0, 0, 7.6, 30.5), 7.6 * 30.5, [true, false, false, false]);

/** A corner lot, 50 × 60 m = 3,000 m², streets on the front (edge 0) and the left side (edge 3). */
export const cornerLot = (): FixtureLot =>
  lot('corner', rect(0, 0, 50, 60), 3000, [true, false, false, true]);

/** The side lean of `skewLot`: 35 m deep at 27° off square, so the rear is shifted 17.83 m. */
export const SKEW_SHIFT_M = 35 * Math.tan((27 * Math.PI) / 180);

/** A parallelogram 40 m along the front and 35 m deep, its sides at 27°: 40 × 35 = 1,400 m². */
export const skewLot = (): FixtureLot =>
  lot(
    'skew',
    [
      [0, 0],
      [40, 0],
      [40 + SKEW_SHIFT_M, 35],
      [SKEW_SHIFT_M, 35]
    ],
    1400,
    [true, false, false, false]
  );

/**
 * The trial's "Wedge on Market St" (massing-brush.html): street along the front, as the trial's
 * `side: [1, 0]`. Area by shoelace: (62·0 − 0·0) + (62·34 − 46·0) + (46·50 − 0·34) + 0 = 4,408,
 * halved: 2,204 m².
 */
export const wedgeLot = (): FixtureLot =>
  lot(
    'wedge',
    [
      [0, 0],
      [62, 0],
      [46, 34],
      [0, 50]
    ],
    2204,
    [true, false, false, false]
  );

/**
 * A perimeter block on `cornerLot()`: four 12 m bars five stories high (15.5 m) round an open
 * court of 26 × 36 m (x 12 to 38, y 12 to 48).
 */
export const courtBuilding = (): Box[] => [
  { ring: rect(0, 0, 50, 12), baseM: 0, topM: 15.5 },
  { ring: rect(0, 48, 50, 60), baseM: 0, topM: 15.5 },
  { ring: rect(0, 12, 12, 48), baseM: 0, topM: 15.5 },
  { ring: rect(38, 12, 50, 48), baseM: 0, topM: 15.5 }
];

/** A four-story podium (12.4 m) over the whole footprint and a 20 × 20 m tower to 60 m. */
export const podiumTower = (): Box[] => [
  { ring: null, baseM: 0, topM: 12.4 },
  { ring: rect(10, 10, 30, 30), baseM: 12.4, topM: 60 }
];

/** An eight-story slab (24.8 m), 40 × 15 m, set 5 m back from the front. */
export const slab = (): Box[] => [{ ring: rect(5, 5, 45, 20), baseM: 0, topM: 24.8 }];

/** The union of 1 m cells whose centres fall in the lot: what a working grid leaves. */
export function cellUnionAlong(fixture: FixtureLot): Ring {
  let maxX = 0;
  let maxY = 0;
  for (const [x, y] of fixture.outer) {
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  const cells: Ring[] = [];
  for (let j = 0; j < Math.ceil(maxY); j++) {
    for (let i = 0; i < Math.ceil(maxX); i++) {
      if (pointInRing([i + 0.5, j + 0.5], fixture.outer)) cells.push(rect(i, j, i + 1, j + 1));
    }
  }
  return largestOuter(union(cells));
}

/** A 30 × 25 m rectangle from (5, 5) clipped to the lot: straight lot sides, no stair. */
export function intersectRect(fixture: FixtureLot): Ring {
  return largestOuter(intersect(region([rect(5, 5, 35, 30)]), region(fixture.rings)));
}

function largestOuter(rings: Ring[]): Ring {
  let best: Ring = [];
  let bestArea = 0;
  for (const r of rings) {
    let twice = 0;
    for (let i = 0; i < r.length; i++) {
      const [ax, ay] = r[i];
      const [bx, by] = r[(i + 1) % r.length];
      twice += ax * by - bx * ay;
    }
    if (twice / 2 > bestArea) {
      bestArea = twice / 2;
      best = r;
    }
  }
  return best;
}
