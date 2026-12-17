import { rasterize } from '../geom/grid';
import { simplifyToDetail, type Massing } from '../geom/massing';
import type { Lot } from '../population/types';
import { outlineHullFill } from './hull';
import { measureInPlace } from './in-place';
import { measureLot } from './lot';
import type { Measures } from './registry';

export * from './registry';

/**
 * Every measure of a building on its lot: the massing is taken to the detail level, rasterized
 * once, and read. The only place a massing is rasterized for measuring. `homes` is the homes the
 * building is asked for (the real one's roll, or what its simulated twin was given).
 */
export function measureBuilding(m: Massing, lot: Lot, homes: number): Measures {
  const detailed = simplifyToDetail(m);
  const grid = rasterize(detailed, lot.outer, lot.streetSides);
  return {
    ...measureLot(grid, outlineHullFill(detailed), lot.areaM2, homes),
    ...measureInPlace(grid, lot, lot.neighbours)
  };
}
