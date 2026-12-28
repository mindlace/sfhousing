/** The recorded market as today's engine reads one: a price step a year, and nothing else. */

import { scaledPriceStep } from '../../src/lib/sim/world/input/outlook';
import type { ChoiceModel, DatedStep, PriceStep } from '../../src/lib/sim/choice/types';
import type { Day } from '../../src/lib/timelapse/time';
import type { Conditions, Known } from '../lib/form';
import { dayOf } from './days';

/**
 * What an index is in 2025, the last year the replay's market holds. The engine's own prices are
 * the City Controller's of April 2026: with no index of 2026, they are taken to be of 2025.
 */
const BASE = 100;

/** The latest figure known by a month; the engine's own prices before the first. */
function multipleOf(conditions: Conditions[], at: number, of: (c: Conditions) => Known | null) {
  for (let i = at; i >= 0; i--) {
    const known = of(conditions[i]);
    if (known) return known.value / BASE;
  }
  throw new Error(`no figure by ${conditions[at].at}`);
}

/**
 * The shipped prices at each January's cost index and home price: every part of the cost moves by
 * the one index. The first step is dated `asOf`, the day before the start.
 */
export function priceSteps(
  shipped: PriceStep,
  shares: ChoiceModel['parts']['shares'],
  conditions: Conditions[],
  asOf: Day
): DatedStep<PriceStep>[] {
  const parts = Math.max(...Object.values(shares).map((s) => s.length));
  return conditions.flatMap(({ at }, i) => {
    if (i > 0 && !at.endsWith('-01')) return [];
    const cost = multipleOf(conditions, i, (c) => c.constructionCost);
    const value = multipleOf(conditions, i, (c) => c.homePriceCounty);
    const step = scaledPriceStep(shipped, shares, new Array<number>(parts).fill(cost), value);
    return [{ from: i === 0 ? asOf : dayOf(`${at}-01`), value: step }];
  });
}
