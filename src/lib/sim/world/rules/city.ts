import { isCityTier } from '../../finance/instruments';
import type { Dollars } from '$lib/timelapse/types';
import type { Day } from '$lib/timelapse/time';
import { dayOf } from '../dates';
import type { FinanceFrame } from '../policy/frame';
import { inflowArrivals } from './funding';

const MS_PER_DAY = 86400000;

/** The same month and day `years` whole years after `day` (29 February becomes 28 February in a common year). */
function anniversary(day: Day, years: number): Day {
  const date = new Date(day * MS_PER_DAY);
  const y = date.getUTCFullYear() + years;
  const m = date.getUTCMonth() + 1;
  const d = date.getUTCDate();
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  return m === 2 && d === 29 && !leap ? dayOf(y, 2, 28) : dayOf(y, m, d);
}

/**
 * The homes the City's money funds a year, seen from `day`: the dollars of every offered City-tier
 * affordable programme's balance pool that arrive from `day` up to the day before the
 * `years`-th anniversary (the years rounded to whole years, at least 1), times the pool's leverage
 * over the years and the gap one home leaves. The inflows already carry the scale of the policies
 * in force (E6), so the frame's scale is not applied. A round pool counts nothing.
 * The rule is tier 1 (sites report p. 41, design M5); the window of whole years is tier 4, the
 * model's own (city-money spec, "The site call").
 */
export function fundedPerYear(
  finance: FinanceFrame,
  day: Day,
  gapPerHome: Dollars,
  years: number
): number {
  const n = Math.max(1, Math.round(years));
  const end = anniversary(day, n);
  let dollars = 0;
  for (let q = 0; q < finance.pools.length; q++) {
    const pool = finance.pools[q];
    if (finance.round?.[q] === 1 || !isCityTier(pool.kind)) continue;
    const counted = finance.programmes.some(
      (g, i) => finance.offered[i] === 1 && g.reach === 'affordable' && g.pool === pool.id
    );
    if (!counted) continue;
    let arrived = 0;
    for (const inflow of pool.inflows) {
      const each = inflow.kind === 'once' ? inflow.dollars : inflow.dollarsPerYear;
      arrived += each * inflowArrivals(inflow, day, end - 1).length;
    }
    dollars += arrived * pool.leverage;
  }
  return dollars / n / gapPerHome;
}

/**
 * The City's gap per home, one mean over its recent projects: the record's `gapPerHome` at the
 * weight of the records it is over (`recordN`, its provenance's `n`; 1 where absent or under 1)
 * and the run's own figure, `gapDollars / gapHomes`, at the weight of the run's `commitments`.
 * With no commitment of the run, the record's. A run whose commitments were all of 0 dollars
 * counts them at 0 dollars a home, so the mean is above 0 while the record's is.
 *
 * Tier 4, the model's own pooling (city-money spec, "The site call" and `fundedPerYear`'s divisor);
 * the two figures are the record's (C1) and the run's (E7).
 */
export function pooledGapPerHome(
  record: Dollars,
  recordN: number | undefined,
  commitments: number,
  gapDollars: Dollars,
  gapHomes: number
): Dollars {
  if (commitments === 0) return record;
  const n = recordN === undefined || recordN < 1 ? 1 : recordN;
  const run = gapHomes > 0 ? gapDollars / gapHomes : 0;
  return (n * record + commitments * run) / (n + commitments);
}

/**
 * The sites' share of the City's pot: what a home's site takes of the City's whole part of it,
 * `acquisitionPerHome` plus `predevelopmentPerHome` over the gap per home the target uses
 * (`pooledGapPerHome`, the divisor of `fundedPerYear`), and 1 where that is more than 1.
 *
 * Tier 4, the model's own (city-money spec, E4 "The site call" and the `holdSiteCall` rules).
 */
export function siteShare(
  acquisitionPerHome: Dollars,
  predevelopmentPerHome: Dollars,
  gapPerHome: Dollars
): number {
  return Math.min(1, (acquisitionPerHome + predevelopmentPerHome) / gapPerHome);
}

/**
 * The homes a site call buys: the target (`perYear` times `years`) less the pipeline, 0 when the
 * pipeline is at or above its target. Tier 4, the model's own (city-money spec, "The site call").
 */
export function callHomes(pipelineHomes: number, perYear: number, years: number): number {
  return Math.max(0, Math.round(perYear * years - pipelineHomes));
}
