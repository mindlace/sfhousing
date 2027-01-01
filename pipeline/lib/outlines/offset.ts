// How far the City's outlines stand from the survey, place by place: Overture outlines are matched
// to City ones, and what a sure building's fit has over its match is the City's offset there.
import { area, intersect, translate, type MultiPoly } from '../../geom.js';
import { OUTLINES } from '../../outlines-config.js';
import type { Shift } from '../lidar/register.js';
import type { GroupKind } from './groups.js';

/** Metres in EPSG:7131. */
export type Vec = [east: number, north: number];

/** The match's steps: the first, and the last halving. */
const FIRST_STEP_M = 0.8;
const LAST_STEP_M = 0.05;
/**
 * The ways a step goes after those of `ownWays`. A building at an angle to the grid can gain only
 * in a narrow band of directions, so east, west, north and south are not enough.
 */
const WAYS: readonly Vec[] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
  [2, 1],
  [2, -1],
  [-2, 1],
  [-2, -1],
  [1, 2],
  [1, -2],
  [-1, 2],
  [-1, -2]
];

/**
 * Along the outline's longest edge, back, and the two at right angles. Beside a long thin building
 * no other step may gain. Of edges as long, the one with the lowest east part, then north, is
 * taken, each edge read eastward: so the order of the rings and their points does not matter.
 */
function ownWays(outline: MultiPoly): Vec[] {
  let longest = 0;
  let along: Vec = [1, 0];
  for (const ring of outline.flat())
    ring.forEach(([x, y], i) => {
      const [x2, y2] = ring[(i + 1) % ring.length];
      const length = Math.hypot(x2 - x, y2 - y);
      if (length === 0 || length < longest) return;
      const sign = x2 < x || (x2 === x && y2 < y) ? -1 : 1;
      const way: Vec = [(sign * (x2 - x)) / length, (sign * (y2 - y)) / length];
      const isLower = way[0] < along[0] || (way[0] === along[0] && way[1] < along[1]);
      if (length > longest || isLower) [longest, along] = [length, way];
    });
  const [east, north] = along;
  return [
    [east, north],
    [-east, -north],
    [-north, east],
    [north, -east]
  ];
}

/** Common ground that grew by less has not grown. */
const GROWN_M2 = 1e-6;

/**
 * The move of `overture` that gives the most common ground with `city`, and the shares (common over
 * united ground) before and after; null when the first share is under matchShareMin. It climbs: the
 * first of `ownWays` and WAYS in which the common ground grows is taken, and the step is halved
 * when it grows in none.
 */
export function matchOutlines(
  overture: MultiPoly,
  city: MultiPoly
): { move: Vec; shareBefore: number; share: number } | null {
  const both = area(overture) + area(city);
  const commonAt = (east: number, north: number): number =>
    area(intersect(translate(overture, east, north), city));
  const shareOf = (m2: number): number => m2 / (both - m2);

  let common = commonAt(0, 0);
  const shareBefore = shareOf(common);
  // so written that an outline with no ground gives null too
  if (!(shareBefore >= OUTLINES.matchShareMin)) return null;
  const ways = [...ownWays(overture), ...WAYS];
  let move: Vec = [0, 0];
  for (let step = FIRST_STEP_M; step >= LAST_STEP_M;) {
    let grown = false;
    for (const [east, north] of ways) {
      const next: Vec = [move[0] + east * step, move[1] + north * step];
      const m2 = commonAt(...next);
      if (m2 <= common + GROWN_M2) continue;
      [common, move, grown] = [m2, next, true];
      break;
    }
    if (!grown) step /= 2;
  }
  return { move, shareBefore, share: shareOf(common) };
}

/** A building whose place is sure, and the City's offset there: the fit less the match. */
export interface SurePlace {
  at: Vec;
  group: number;
  offset: Vec;
}

/** True for one building in both sources with a confident fit, whose match has this `share`. */
export function isSure(kind: GroupKind, shift: Shift | null, share: number): boolean {
  return (
    kind === 'one' &&
    shift?.source === 'fit' &&
    shift.ratio < OUTLINES.sureRatioMax &&
    share >= OUTLINES.sureShare
  );
}

const SQUARE_M = 100;

/** The middle of numbers in order, or the mean of the middle two. */
function middleOf(sorted: Float64Array): number {
  const m = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[m] : (sorted[m - 1] + sorted[m]) / 2;
}

interface Near {
  place: SurePlace;
  /** Its distance, squared. */
  d2: number;
}

/** Nearest first, then by group; the rest only tells apart two places of one group. */
const byDistance = (a: Near, b: Near): number =>
  a.d2 - b.d2 ||
  a.place.group - b.place.group ||
  a.place.offset[0] - b.place.offset[0] ||
  a.place.offset[1] - b.place.offset[1];

/** Sure places in squares, for the nearest to a point. */
class PlaceGrid {
  private readonly squares = new Map<string, SurePlace[]>();
  private left = Infinity;
  private right = -Infinity;
  private low = Infinity;
  private high = -Infinity;

  constructor(places: readonly SurePlace[]) {
    for (const place of places) {
      const [i, k] = place.at.map((m) => Math.floor(m / SQUARE_M));
      const held = this.squares.get(`${i},${k}`);
      if (held) held.push(place);
      else this.squares.set(`${i},${k}`, [place]);
      this.left = Math.min(this.left, i);
      this.right = Math.max(this.right, i);
      this.low = Math.min(this.low, k);
      this.high = Math.max(this.high, k);
    }
  }

  /** The `count` places nearest to a point, less those of its own group; fewer when there are. */
  nearest([x, y]: Vec, group: number, count: number): SurePlace[] {
    const [i, k] = [Math.floor(x / SQUARE_M), Math.floor(y / SQUARE_M)];
    // from the point to the nearest side of its square
    const inside = Math.min(
      x - i * SQUARE_M,
      (i + 1) * SQUARE_M - x,
      y - k * SQUARE_M,
      (k + 1) * SQUARE_M - y
    );
    const last = Math.max(i - this.left, this.right - i, k - this.low, this.high - k);
    const found: Near[] = [];
    for (let ring = 0; ring <= last; ring++) {
      for (const place of this.ringOf(i, k, ring))
        if (place.group !== group)
          found.push({ place, d2: (place.at[0] - x) ** 2 + (place.at[1] - y) ** 2 });
      // a place in a later ring is at least this far off
      const seen = (ring * SQUARE_M + inside) ** 2;
      if (found.length < count) continue;
      const sure = found.filter((n) => n.d2 < seen);
      if (sure.length >= count) return this.first(sure, count);
    }
    return this.first(found, count);
  }

  private first(near: Near[], count: number): SurePlace[] {
    return near
      .sort(byDistance)
      .slice(0, count)
      .map((n) => n.place);
  }

  /** The places in the squares `ring` squares away from square (i, k). */
  private *ringOf(i: number, k: number, ring: number): Generator<SurePlace> {
    const [from, to] = [Math.max(i - ring, this.left), Math.min(i + ring, this.right)];
    for (let b = Math.max(k - ring, this.low); b <= Math.min(k + ring, this.high); b++) {
      const side = Math.abs(b - k) < ring ? 2 * ring : 1;
      for (let a = side === 1 ? from : i - ring; a <= to; a += side)
        yield* this.squares.get(`${a},${b}`) ?? [];
    }
  }
}

/**
 * By City outline: the median, east and north apart, of the nearest sure places of other groups. An
 * outline with no such place is not in the map: the caller moves it by startOffsetM.
 */
export function localOffsets(
  city: readonly { id: string; at: Vec; group: number }[],
  sure: readonly SurePlace[],
  nearest: number
): Map<string, Vec> {
  const grid = new PlaceGrid(sure);
  const offsets = new Map<string, Vec>();
  for (const { id, at, group } of city) {
    const places = grid.nearest(at, group, nearest);
    if (places.length === 0) continue;
    const median = (axis: 0 | 1): number =>
      middleOf(Float64Array.from(places, (p) => p.offset[axis]).sort());
    offsets.set(id, [median(0), median(1)]);
  }
  return offsets;
}
