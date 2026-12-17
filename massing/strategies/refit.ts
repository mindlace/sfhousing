import { cleanSolids, columnsToSolids } from '../geom/clean';
import type { Pt, Ring } from '../geom/frame';
import { storiesOf } from '../geom/grid';
import { STORY_M, type Column, type Solid } from '../geom/massing';
import { area, intersect, polygons, region, union } from '../geom/rings';
import { rngFor } from '../lib/rng';
import type { Lot, RealBuilding } from '../population/types';
import { cornerSideOf, nearestLibrary, settleFloors, warpColumns, WARP_KEEP_M } from './shared';
import type { Strategy, StrategyInput } from './types';

/** The trial's pick: one of the 5 nearest of the 15 ranked. */
const RANKED = 15;
const PICK_FROM = 5;
/** The trial's fallback: a bar this deep on every street side, this many stories. */
const BAR_DEPTH_M = 15;
const BAR_STORIES = 3;
/** A warped building with less ground than this on the lot has missed it. */
const MIN_GROUND_M2 = 4;

const keysOf = ({ lot, homes, seed }: StrategyInput): (string | number)[] => [lot.id, homes, seed];

/** Homes times a floor per home the library's curve draws for that many homes. */
export function floorWanted(input: StrategyInput): number {
  const rng = rngFor('refit-floor', ...keysOf(input));
  return input.homes * input.library.floorPerHome.forHomes(input.homes, rng);
}

/** One of the 5 library buildings nearest the lot and homes, picked by the seed; null with none. */
export function pickSource(input: StrategyInput): RealBuilding | null {
  const near = nearestLibrary(input.library, input.lot, input.homes, RANKED).slice(0, PICK_FROM);
  if (!near.length) return null;
  return near[Math.floor(rngFor('refit-pick', ...keysOf(input))() * near.length)];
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
  return floor > 0 ? Math.ceil((tallest * floorWanted) / floor) : Infinity;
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
 * A whole real building refitted: one of the 5 library buildings nearest the lot and homes,
 * warped onto the lot, mirrored on a mid-block lot when the seed says, whole floors added or
 * removed to the homes times the library's floor per home. Its source is named; the street bar
 * draws on no building and names none.
 */
export const refit: Strategy = {
  id: 'refit',
  name: 'A whole real building refitted',
  run(input) {
    const source = pickSource(input);
    if (!source) return null;
    const { solids, bar } = refitOnto(source, input, mirrorFor(source, input));
    if (!solids.length) return null;
    return { solids, sources: bar ? [] : [source.id] };
  }
};
