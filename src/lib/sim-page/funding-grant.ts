// The City's grant toward an affordable home and the date helpers the presets count from. It
// imports neither funding-presets.ts nor funding-renewals.ts, so the two share these with no
// import cycle between them at run time.
import { PROTOTYPES, uncoveredPerHome } from '$lib/sim/finance';
import { dayOf } from '$lib/sim/world/dates';
import type { Day, Programme } from '$lib/timelapse/types';
import { CITY_PER_HOME } from './funding-sources';

const round6 = (x: number): number => Math.round(x * 1e6) / 1e6;
export const utcYear = (d: Day): number => new Date(d * 86_400_000).getUTCFullYear();

/** 1 July of the year after `asOf`'s UTC year. Tier 4 default date. */
export const nextFiscal = (asOf: Day): Day => dayOf(utcYear(asOf) + 1, 7, 1);

const isLeap = (y: number): boolean => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

/** `d` moved `n` years, same month and day; 29 February becomes 28 February in a common year. */
export function yearsAfter(d: Day, n: number): Day {
  const at = new Date(d * 86_400_000);
  const y = at.getUTCFullYear() + n;
  const m = at.getUTCMonth() + 1;
  const day = at.getUTCDate();
  return m === 2 && day === 29 && !isLeap(y) ? dayOf(y, 2, 28) : dayOf(y, m, day);
}

/**
 * The City's grant toward an affordable home: CITY_PER_HOME over the uncovered cost, from the
 * pool's first arrival, with `minHomes` and `tiers` of the baseline's first affordable programme.
 */
export function cityGrant(from: Day, base: Programme): Omit<Programme, 'id' | 'label' | 'pool'> {
  const share = round6(CITY_PER_HOME.value / uncoveredPerHome('affordable', PROTOTYPES[0]));
  return {
    reach: 'affordable',
    instrument: { kind: 'grant', share },
    from,
    to: null,
    minHomes: base.minHomes,
    tiers: base.tiers === null ? null : { ...base.tiers }
  };
}
