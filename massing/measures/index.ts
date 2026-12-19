import { createHash } from 'node:crypto';
import { rasterize } from '../geom/grid';
import { simplifyToDetail, type Massing } from '../geom/massing';
import { cutParts } from '../parts/cut';
import type { PartRecord } from '../parts/types';
import type { Lot } from '../population/types';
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

/**
 * The key of a measuring: the only things it reads (the massing, the lot's outline, street sides,
 * area and neighbours), never an id or the homes (which only `logHomes` reads), so a building
 * and its copy on another lot of the same shape share one measuring.
 */
const keyOf = (m: Massing, lot: Lot): string =>
  createHash('sha1')
    .update(JSON.stringify([m, lot.outer, lot.streetSides, lot.areaM2, lot.neighbours]))
    .digest('hex');

/** `measureBuilding` without the memo: the one measuring, whatever was measured before. */
export function measureBuildingFresh(m: Massing, lot: Lot, homes: number): Measures {
  return measured(m, lot, homes).measures;
}

function measured(m: Massing, lot: Lot, homes: number): Measured {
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
  cutSizes.set(m, { lot, sizes });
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
  const key = keyOf(m, lot);
  let found = memo.get(key);
  if (found) cutSizes.set(m, { lot, sizes: found.sizes });
  else {
    found = measured(m, lot, homes);
    if (memo.size >= MEMO_LIMIT) memo.delete(memo.keys().next().value!);
    memo.set(key, found);
  }
  return { ...found.measures, logHomes: Math.log(Math.max(1, homes)) };
}

/** The parts of a massing on its lot, as `measureBuilding` cut them (measuring it if not yet). */
export function partSizesOf(m: Massing, lot: Lot): readonly PartSize[] {
  const cached = cutSizes.get(m);
  if (cached && cached.lot === lot) return cached.sizes;
  measureBuilding(m, lot, 1);
  return cutSizes.get(m)!.sizes;
}
