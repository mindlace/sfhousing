// Fixtures for the lapse tests: the mini city's money with its federal pool finite and lapsing
// yearly. Test values, not data.
import { miniFinance } from '$lib/sim/world/fixtures/mini-finance';
import type { SimInput } from '$lib/sim/world/input/types';
import type { Day } from '$lib/timelapse/time';
import { DEFAULT_POLICY4, type SimPolicy4 } from '$lib/timeline/policy4';
import type { PolicyTimeline } from '../../policy/frame';
import { staticsOf, type Statics } from '../../statics';
import { fundedMini, moneyTimeline } from './fixtures';

type Finance = NonNullable<SimInput['finance']>;

/** Federal dollars a year of `lapsingFinance` (test value). */
export const LAPSING_FEDERAL_PER_YEAR = 30_000_000;

/** `miniFinance(asOf)` with its federal pool finite (30,000,000 a year from asOf) and lapse: 'yearly'. */
export function lapsingFinance(asOf: Day): Finance {
  const fin = miniFinance(asOf);
  return {
    ...fin,
    pools: fin.pools.map((p) =>
      p.id === 'federal'
        ? {
            ...p,
            inflows: [
              { kind: 'yearly', from: asOf, to: null, dollarsPerYear: LAPSING_FEDERAL_PER_YEAR }
            ],
            lapse: 'yearly'
          }
        : p
    )
  };
}

/** fundedMini(lapsingFinance(asOf)), its statics and moneyTimeline over `doc` (default the empty document). */
export function lapsingMini(doc: SimPolicy4 = DEFAULT_POLICY4): {
  input: SimInput;
  statics: Statics;
  timeline: PolicyTimeline;
} {
  const input = fundedMini(lapsingFinance(fundedMini().asOf));
  return { input, statics: staticsOf(input), timeline: moneyTimeline(input, doc) };
}
