/** Floor as an engine writes it: plain square feet by use. */

import type { FloorUse } from '../../reference/lib/uses';
import type { FloorByUse, FloorIn, FloorSize } from './form';

/**
 * Square feet an engine means as it says them: no range, and no lean when many are added up. A size
 * read by hand is the one source that leans nowhere (reference/sizes/range.ts); it names no figure.
 * Throws unless the number is finite and at least 0.
 */
export function exactly(squareFeet: number): FloorSize {
  if (!(squareFeet >= 0) || squareFeet === Infinity) throw new Error(`${squareFeet} is no size`);
  return {
    squareFeet,
    low: squareFeet,
    high: squareFeet,
    mark: 'stated',
    source: 'by-hand',
    from: []
  };
}

/** A building's floor from plain numbers by use; a use given as 0 is not there. */
export function floorOf(byUse: Partial<Record<FloorUse, number>>): FloorIn {
  const held = (Object.entries(byUse) as [FloorUse, number][]).filter(([, sqft]) => sqft !== 0);
  return {
    uses: held.map(([use]) => use),
    total: exactly(held.reduce((sum, [, sqft]) => sum + sqft, 0)),
    byUse: Object.fromEntries(held.map(([use, sqft]) => [use, exactly(sqft)])) as FloorByUse,
    known: null
  };
}
