import { cleanSolids, columnsToSolids } from '../geom/clean';
import type { Pt, Ring } from '../geom/frame';
import { storiesOf } from '../geom/grid';
import { STORY_M, type Column, type Solid } from '../geom/massing';
import { area, intersect, polygons, region, union } from '../geom/rings';
import { rngFor } from '../lib/rng';
import type { Lot, RealBuilding } from '../population/types';
import {
  cornerSideOf,
  floorWanted,
  nearestLibrary,
  settleFloors,
  warpColumns,
  WARP_KEEP_M
} from './shared';
import type { Strategy, StrategyInput } from './types';

/** The trial's pick: one of the 5 nearest of the 15 ranked. */
const RANKED = 15;
const PICK_FROM = 5;
/** A source is crushed when it builds less than this share of its own lot's built share here. */
const KEEP_SHARE_OF_OWN = 2 / 3;
/** The trial's fallback: a bar this deep on every street side, this many stories. */
const BAR_DEPTH_M = 15;
const BAR_STORIES = 3;
/** Stories this close under a whole number round up to it in the peak. */
const PEAK_NOISE = 1e-9;
/** A warped building with less ground than this on the lot has missed it. */
const MIN_GROUND_M2 = 4;

const keysOf = ({ lot, homes, seed }: StrategyInput): (string | number)[] => [lot.id, homes, seed];

/** A ranked source, warped as the refit would warp it. */
export interface Candidate {
  source: RealBuilding;
  /** Its place in `nearestLibrary`'s 15, from 0. */
  rank: number;
  mirror: boolean;
  /** Its built share of this lot, warped, over its built share of its own lot. */
  keptShare: number;
}

/**
 * The 15 nearest in rank order, each warped as the refit would (its own mirror), kept when it
 * builds at least 2/3 of its own lot's built share on this lot: the warp maps bounding boxes and
 * the rank compares lot areas, so an irregular lot of the right area can be crushed into the
 * middle of the box. Stops at the fifth kept, so no more are warped than the pick needs. `best`
 * is the one keeping the largest share of all warped (the first on a tie).
 */
export function candidatesOf(input: StrategyInput): {
  kept: Candidate[];
  best: Candidate | null;
} {
  const kept: Candidate[] = [];
  let best: Candidate | null = null;
  const ranked = nearestLibrary(input.library, input.lot, input.homes, RANKED);
  for (const [rank, source] of ranked.entries()) {
    const mirror = mirrorFor(source, input);
    const own = groundOf(source.massing.columns) / source.lot.areaM2;
    const warped = warpColumns(source.massing.columns, source.lot, input.lot, WARP_KEEP_M, mirror);
    const here = groundOf(warped) / input.lot.areaM2;
    const candidate = { source, rank, mirror, keptShare: own > 0 ? here / own : 0 };
    if (!best || candidate.keptShare > best.keptShare) best = candidate;
    if (candidate.keptShare >= KEEP_SHARE_OF_OWN) kept.push(candidate);
    if (kept.length === PICK_FROM) break;
  }
  return { kept, best };
}

/**
 * The source: one of the first 5 the warp does not crush (`candidatesOf`), picked by the seed;
 * among fewer when fewer are kept; with none kept, the least crushed. Null with an empty library.
 */
export function pickSource(input: StrategyInput): Candidate | null {
  const { kept, best } = candidatesOf(input);
  if (!kept.length) return best;
  return kept[Math.floor(rngFor('refit-pick', ...keysOf(input))() * kept.length)];
}

/**
 * Whether the source is mirrored across the lot. On a mid-block lot, by the seed (half the
 * time). A corner lot is never mirrored at random: a source cornered on the other side is
 * mirrored so its corner meets the lot's second street, any other source is not.
 */
export function mirrorFor(source: RealBuilding, input: StrategyInput): boolean {
  const lotSide = cornerSideOf(input.lot);
  if (lotSide === null) return rngFor('refit-mirror', ...keysOf(input))() < 0.5;
  const sourceSide = cornerSideOf(source.lot);
  return (
    (lotSide === 'left' && sourceSide === 'right') || (lotSide === 'right' && sourceSide === 'left')
  );
}

/**
 * The trial's fallback: three stories over every point of the lot within 15 m of a street side,
 * measured square to that side.
 */
export function streetBar(lot: Lot): Column[] {
  const bands: Ring[] = [];
  const count = lot.outer.length;
  for (let i = 0; i < count; i++) {
    if (!lot.streetSides[i]) continue;
    const a = lot.outer[i];
    const b = lot.outer[(i + 1) % count];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (length === 0) continue;
    // outers are counter-clockwise: the lot lies to the left of each side
    const inward: Pt = [
      (-(b[1] - a[1]) / length) * BAR_DEPTH_M,
      ((b[0] - a[0]) / length) * BAR_DEPTH_M
    ];
    bands.push([a, b, [b[0] + inward[0], b[1] + inward[1]], [a[0] + inward[0], a[1] + inward[1]]]);
  }
  if (!bands.length) return [];
  const shape = intersect(union(...bands.map((band) => region([band]))), region(lot.rings));
  return polygons(shape).map((rings) => ({ rings, topM: BAR_STORIES * STORY_M }));
}

const groundOf = (columns: Column[]): number =>
  columns.filter((c) => storiesOf(c.topM) > 0).reduce((s, c) => s + area(c.rings), 0);

/** Columns settled to the floor wanted, one solid per column from the ground, tidied. */
const finish = (columns: Column[], floor: number, lot: Lot, peakStories?: number): Solid[] =>
  cleanSolids(columnsToSolids({ columns: settleFloors(columns, floor, peakStories) }), lot.rings);

/**
 * The source's own height settled to the floor wanted on its own ground: its tallest story count
 * times the floor wanted over its floor in whole stories, rounded up. A refit never rises past it.
 */
export function peakOf(source: RealBuilding, floorWanted: number): number {
  let tallest = 0;
  let floor = 0;
  for (const c of source.massing.columns) {
    const stories = storiesOf(c.topM);
    tallest = Math.max(tallest, stories);
    floor += area(c.rings) * stories;
  }
  // rounded up past floating-point noise: 2.0000000001 stories is 2
  return floor > 0 ? Math.ceil((tallest * floorWanted) / floor - PEAK_NOISE) : Infinity;
}

/**
 * The source's columns warped onto the lot (`warpColumns`, 20 m kept true at each edge),
 * mirrored when asked, settled to the floor wanted under the source's peak (`peakOf`) and
 * tidied. The warp is one-to-one, so the columns stay apart and every solid stands on the
 * ground: no column is over another's footprint, so none is stacked. When the warped building
 * misses the lot (under 4 m² of built ground, or nothing left by the tidy), the street bar in
 * its place, settled the same way with no peak: `bar` says which.
 */
export function refitOnto(
  source: RealBuilding,
  input: StrategyInput,
  mirror: boolean
): { solids: Solid[]; bar: boolean } {
  const floor = floorWanted(input);
  const warped = warpColumns(source.massing.columns, source.lot, input.lot, WARP_KEEP_M, mirror);
  if (groundOf(warped) >= MIN_GROUND_M2) {
    const solids = finish(warped, floor, input.lot, peakOf(source, floor));
    if (solids.length) return { solids, bar: false };
  }
  return { solids: finish(streetBar(input.lot), floor, input.lot), bar: true };
}

/**
 * A whole real building refitted: one of the 5 library buildings nearest the lot and homes that
 * the warp does not crush, warped onto the lot, mirrored on a mid-block lot when the seed says,
 * whole floors added or removed to the floor the homes take (`floorWanted`) under the source's
 * peak. Its source is named; the street bar draws on no building and names none.
 */
export const refit: Strategy = {
  id: 'refit',
  version: 1,
  name: 'A whole real building refitted',
  run(input) {
    const pick = pickSource(input);
    if (!pick) return null;
    const { solids, bar } = refitOnto(pick.source, input, pick.mirror);
    if (!solids.length) return null;
    return { solids, sources: bar ? [] : [pick.source.id] };
  }
};
