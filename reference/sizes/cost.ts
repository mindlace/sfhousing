/** The cost that a permit declares, held to a size: what the clean buildings cost a square foot. */
import type { Claim } from '../lib/claim';
import type { ThingSummary } from '../history/summary';
import { filedOn } from './days';
import type { Spreads } from './form';

/**
 * How many times past an end of the band a cost has to be to speak against a size. Chosen, not
 * measured: the costs are in the dollars of their day, and a decade with too few clean buildings
 * goes by the band of all years, so the margin has to take in the rise of building costs. It also
 * lets small public buildings by, which cost more a square foot than any homes. With 3 or 5 it is
 * much the same sizes that are set aside.
 */
const PAST = 4;

/** Dollars. A permit has to state a cost, and this is what a blank is filled in with. */
const BLANK = 1;

/** Dollars, by thing: the revised cost where there is one, else the estimated; the largest told. */
export function costsOf(
  things: ReadonlyMap<string, { claims: Pick<Claim, 'figures'>[] }>
): Map<string, number> {
  const out = new Map<string, number>();
  for (const [key, { claims }] of things) {
    const most = (figure: 'revisedCost' | 'estimatedCost'): number =>
      claims
        .map(({ figures }) => figures[figure] ?? 0)
        .filter((cost) => cost > BLANK)
        .reduce((n, cost) => Math.max(n, cost), 0);
    const cost = most('revisedCost') || most('estimatedCost');
    if (cost > 0) out.set(key, cost);
  }
  return out;
}

/** The first year of the decade that a permit was filed in. */
export function decadeOf(s: ThingSummary): string | null {
  const filed = filedOn(s, 'permit-filed');
  return filed === null ? null : `${filed.slice(0, 3)}0`;
}

/** Whether a permit's cost is far from what so many square feet cost; not so with no cost. */
export function isCostFar(
  { cost, summary }: { cost?: number | null; summary: ThingSummary },
  squareFeet: number,
  { costPerFoot: { decades, all } }: Pick<Spreads, 'costPerFoot'>
): boolean {
  if (!cost) return false;
  const { low, high } = decades[decadeOf(summary) ?? ''] ?? all;
  return cost < (low / PAST) * squareFeet || cost > high * PAST * squareFeet;
}
