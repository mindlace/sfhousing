// Renewals and the regional bond. A renewal continues a baseline funding source that ends inside
// the forecast window. The regional bond is San Francisco's least part for new homes of a Bay Area
// bond the size of the 2024 measure, dated from its start. The City grant's rule is written once,
// in `funding-grant.ts`; from `funding-presets.ts`, which imports this module, it takes types only.
import { FIRST_DAY, LAST_DAY } from '$lib/sim/levers/finance';
import { WINDOW_MONTHS } from '$lib/sim/timeline-client';
import { inflowArrivals } from '$lib/sim/world/rules/funding';
import { isoOf } from '$lib/sim/world/dates';
import type { Day } from '$lib/timelapse/time';
import type { Calibration, Inflow, Pool, Programme, Provenance } from '$lib/timelapse/types';
import { cityGrant, nextFiscal, yearsAfter } from './funding-grant';
import type { FundingPreset } from './funding-presets';
import {
  calendarMonthsOn,
  CITY_GRANT_SHARE_PROVENANCE,
  earliestStartDay,
  EARLIEST,
  ELECTION_DAYS,
  NEXT_FISCAL_START_PROVENANCE,
  PLAYER_START_PROVENANCE,
  REGIONAL_BOND_ALLOTMENT,
  REGIONAL_BOND_PRODUCTION,
  REGIONAL_BOND_SERIES
} from './funding-sources';
import type { EarliestStart } from './funding-sources';

const dollarsOf = (f: Inflow): number => (f.kind === 'once' ? f.dollars : f.dollarsPerYear);
const paying = (pool: Pool): Inflow[] => pool.inflows.filter((f) => dollarsOf(f) > 0);

const LABEL_MAX = 80;
const clip = (s: string): string =>
  s.length > LABEL_MAX ? `${s.slice(0, LABEL_MAX - 1)}\u2026` : s;

const GROUPS: Partial<Record<Pool['kind'], FundingPreset['group']>> = {
  state: 'state',
  federal: 'federal',
  bank: 'bank'
};

/** One renewal per baseline source that ends inside the window and pays a programme. */
export function renewalPresets(cal: Calibration): FundingPreset[] {
  const bf = cal.baselineFunding;
  if (!bf) return [];
  const windowEnd = calendarMonthsOn(cal.asOf, WINDOW_MONTHS);
  const out: FundingPreset[] = [];
  bf.pools.forEach((pool, poolIndex) => {
    const payers = paying(pool);
    if (payers.some((f) => f.kind === 'yearly' && f.to === null)) return;
    const arrivals: { day: Day; dollars: number }[] = [];
    for (const f of payers)
      for (const day of inflowArrivals(f, FIRST_DAY, LAST_DAY))
        arrivals.push({ day, dollars: dollarsOf(f) });
    if (arrivals.length === 0) return;
    arrivals.sort((a, b) => a.day - b.day);
    const first = arrivals[0];
    const lastArrival = arrivals[arrivals.length - 1];
    const last = lastArrival.day;
    if (last <= cal.asOf || last > windowEnd) return;
    const ending = bf.programmes.filter((g) => g.pool === pool.id);
    if (ending.length === 0) return;

    const id = `renew-${pool.id}`;
    const placeholder = `u-${id}-1`;
    const entry: Provenance = bf.provenance[poolIndex];
    let inflows: Inflow[];
    let debt: Pool['debt'] = null;
    let earliest: EarliestStart;
    if (pool.kind === 'goBond' || pool.kind === 'cop') {
      const floor = earliestStartDay(EARLIEST['housing-bond'], cal.asOf, ELECTION_DAYS.value);
      if (floor === null) return;
      const start = Math.max(last + 1, floor);
      if (start > windowEnd) return;
      inflows = arrivals.map((a) => ({
        kind: 'once',
        day: start + (a.day - first.day),
        dollars: a.dollars
      }));
      debt = pool.debt === null ? null : { ...pool.debt };
      earliest = EARLIEST['housing-bond'];
    } else {
      const dollarsPerYear =
        pool.kind === 'state'
          ? Math.round(payers.reduce((s, f) => s + dollarsOf(f), 0) / payers.length)
          : lastArrival.dollars;
      const from = calendarMonthsOn(last, 12);
      if (from > windowEnd) return;
      inflows = [{ kind: 'yearly', from, to: windowEnd, dollarsPerYear }];
      earliest = { after: 'now', lagMonths: 0, provenance: entry };
    }
    const from = inflows[0].kind === 'once' ? inflows[0].day : inflows[0].from;
    const programmes: Programme[] = [
      {
        ...structuredClone(ending[0]),
        id: placeholder,
        label: clip(ending[0].label),
        pool: placeholder,
        from,
        to: null
      }
    ];
    out.push({
      id,
      label: clip(`Renew: ${pool.label}`),
      description: `${pool.label}, continued after its money ends in ${isoOf(last).slice(0, 4)}.`,
      group: GROUPS[pool.kind] ?? 'city',
      dates: 'fixed',
      baselineScale: [],
      pools: [
        {
          id: placeholder,
          kind: pool.kind,
          label: clip(pool.label),
          inflows,
          debt,
          leverage: pool.leverage
        }
      ],
      programmes,
      provenance: [entry],
      available: true,
      earliest
    });
  });
  return out;
}

/**
 * The regional bond's preset, every date counted from `start`; null where the calibration has no
 * affordable programme to copy.
 */
export function regionalBond(cal: Calibration, start?: Day): FundingPreset | null {
  const bf = cal.baselineFunding;
  if (cal.market === undefined || bf === undefined) return null;
  const base = bf.programmes.find((g) => g.reach === 'affordable');
  if (base === undefined) return null;
  const first = start ?? nextFiscal(cal.asOf);
  const id = 'u-regional-bond-1';
  const inflows: Inflow[] = REGIONAL_BOND_SERIES.value.map((share, k) => ({
    kind: 'once',
    day: yearsAfter(first, 2 * k),
    dollars: Math.round(share * REGIONAL_BOND_PRODUCTION.value)
  }));
  // The baseline programmes' `minHomes` and `tiers` provenance, after the pools' own, as the
  // City grant presets carry it.
  const baseProv = bf.provenance[bf.pools.length];
  return {
    id: 'regional-bond',
    label: 'Regional housing bond',
    description:
      "A Bay Area bond the size of the 2024 measure; San Francisco's least part for new homes.",
    group: 'city',
    dates: 'start',
    baselineScale: [],
    pools: [
      {
        id,
        kind: 'generalRevenue',
        label: 'Regional housing bond',
        inflows,
        debt: null,
        leverage: 1
      }
    ],
    programmes: [
      {
        id,
        label: 'Regional housing bond: grant toward an affordable home',
        pool: id,
        ...cityGrant(first, base)
      }
    ],
    provenance: [
      CITY_GRANT_SHARE_PROVENANCE,
      REGIONAL_BOND_ALLOTMENT.provenance,
      REGIONAL_BOND_PRODUCTION.provenance,
      REGIONAL_BOND_SERIES.provenance,
      start === undefined ? NEXT_FISCAL_START_PROVENANCE : PLAYER_START_PROVENANCE,
      ...(baseProv === undefined ? [] : [baseProv])
    ],
    available: true,
    earliest: EARLIEST['regional-bond']
  };
}
