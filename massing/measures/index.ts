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

/**
 * Every measure of a building on its lot: the massing is taken to the detail level, rasterized
 * once, and read. The only place a massing is rasterized for measuring. `homes` is the homes the
 * building is asked for (the real one's roll, or what its simulated twin was given); no part
 * measure reads it.
 */
export function measureBuilding(m: Massing, lot: Lot, homes: number): Measures {
  const detailed = simplifyToDetail(m);
  const grid = rasterize(detailed, lot.outer, lot.streetSides);
  const cut = cutParts(grid, lot);
  cutSizes.set(m, {
    lot,
    sizes: cut.parts.map((p) => ({
      kind: p.kind,
      widthM: p.widthM,
      depthM: p.depthM,
      stories: p.floorAreaM2 > 0 ? p.toStory - p.fromStory + 1 : 0,
      change: p.change
    }))
  });
  return {
    ...measureLot(grid, outlineHullFill(detailed), lot.areaM2, homes),
    ...measureParts(cut),
    ...measureInPlace(grid, lot, lot.neighbours),
    ...measureOutline(detailed, lot)
  };
}

/** The parts of a massing on its lot, as `measureBuilding` cut them (measuring it if not yet). */
export function partSizesOf(m: Massing, lot: Lot): readonly PartSize[] {
  const cached = cutSizes.get(m);
  if (cached && cached.lot === lot) return cached.sizes;
  measureBuilding(m, lot, 1);
  return cutSizes.get(m)!.sizes;
}
