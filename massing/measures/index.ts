import { createHash } from 'node:crypto';
import { rasterize } from '../geom/grid';
import { simplifyToDetail, type Massing } from '../geom/massing';
import { cutParts } from '../parts/cut';
import type { PartRecord } from '../parts/types';
import type { Lot, MeasuredLot } from '../population/types';
import { outlineHullFill } from './hull';
import { measureInPlace } from './in-place';
import { measureLot } from './lot';
import { measureOutline } from './outline';
import { measureParts } from './parts';
import type { Measures } from './registry';

export * from './registry';

/** A part's kind, size and change: what a library records of it. */
export type PartSize = Pick<PartRecord, 'kind' | 'widthM' | 'depthM' | 'stories' | 'change'>;

/** The last cut of each massing on its lot, kept as sizes so a library need not cut again. */
const cutSizes = new WeakMap<Massing, { lot: Lot; sizes: readonly PartSize[] }>();

/** What a measuring gave: the measures and the cut's sizes, kept by what was measured. */
interface Measured {
  measures: Measures;
  sizes: readonly PartSize[];
}

const MEMO_LIMIT = 4096;
const memo = new Map<string, Measured>();

/** The fields of a lot a measuring reads, and nothing else of it. */
const measuredOf = (lot: Lot): MeasuredLot => ({
  outer: lot.outer,
  streetSides: lot.streetSides,
  areaM2: lot.areaM2,
  neighbours: lot.neighbours
});

/** JSON that tells -0 from 0 and refuses a number that is not finite. */
function exactJson(value: unknown): string {
  return JSON.stringify(value, (_, v: unknown) => {
    if (typeof v !== 'number') return v;
    if (!Number.isFinite(v)) throw new Error(`a measuring cannot be keyed on ${v}`);
    return Object.is(v, -0) ? '-0' : v;
  });
}

/**
 * The key of a measuring: the massing and a `MeasuredLot`, which is all a measuring is given, so
 * a building and its copy on another lot of the same shape share one measuring.
 */
const keyOf = (m: Massing, lot: MeasuredLot): string =>
  createHash('sha1')
    .update(exactJson([m, lot]))
    .digest('hex');

/** `measureBuilding` without the memo: the one measuring, whatever was measured before. */
export function measureBuildingFresh(m: Massing, lot: Lot, homes: number): Measures {
  return measured(m, measuredOf(lot), homes).measures;
}

function measured(m: Massing, lot: MeasuredLot, homes: number): Measured {
  const detailed = simplifyToDetail(m);
  const grid = rasterize(detailed, lot.outer, lot.streetSides);
  const cut = cutParts(grid, lot);
  const sizes = cut.parts.map((p) => ({
    kind: p.kind,
    widthM: p.widthM,
    depthM: p.depthM,
    stories: p.floorAreaM2 > 0 ? p.toStory - p.fromStory + 1 : 0,
    change: p.change
  }));
  return {
    sizes,
    measures: {
      ...measureLot(grid, outlineHullFill(detailed), lot.areaM2, homes),
      ...measureParts(cut),
      ...measureInPlace(grid, lot, lot.neighbours),
      ...measureOutline(detailed, lot)
    }
  };
}

/**
 * Every measure of a building on its lot: the massing is taken to the detail level, rasterized
 * once, and read. The only place a massing is rasterized for measuring. `homes` is the homes the
 * building is asked for (the real one's roll, or what its simulated twin was given); no part
 * measure reads it. A massing on a lot of the same outline, street sides, area and neighbours is
 * measured once (the last 4,096 kept), whatever the ids and homes.
 */
export function measureBuilding(m: Massing, lot: Lot, homes: number): Measures {
  const read = measuredOf(lot);
  const key = keyOf(m, read);
  let found = memo.get(key);
  if (!found) {
    found = measured(m, read, homes);
    if (memo.size >= MEMO_LIMIT) memo.delete(memo.keys().next().value!);
    memo.set(key, found);
  }
  cutSizes.set(m, { lot, sizes: found.sizes });
  return { ...found.measures, logHomes: Math.log(Math.max(1, homes)) };
}

/** The parts of a massing on its lot, as `measureBuilding` cut them (measuring it if not yet). */
export function partSizesOf(m: Massing, lot: Lot): readonly PartSize[] {
  const cached = cutSizes.get(m);
  if (cached && cached.lot === lot) return cached.sizes;
  measureBuilding(m, lot, 1);
  return cutSizes.get(m)!.sizes;
}
