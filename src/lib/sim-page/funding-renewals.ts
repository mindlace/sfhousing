// Renewals and the regional bond's place in the preset list. A renewal continues a baseline
// funding source that ends inside the forecast window. The regional bond is still a seam: there
// is none, so `fundingPresets` keeps its one unavailable entry.
import { FIRST_DAY, LAST_DAY } from '$lib/sim/levers/finance';
import { WINDOW_MONTHS } from '$lib/sim/timeline-client';
import { inflowArrivals } from '$lib/sim/world/rules/funding';
import { isoOf } from '$lib/sim/world/dates';
import type { Day } from '$lib/timelapse/time';
import type { Calibration, Inflow, Pool, Programme, Provenance } from '$lib/timelapse/types';
import type { FundingPreset } from './funding-presets';
import { calendarMonthsOn, earliestStartDay, EARLIEST, ELECTION_DAYS } from './funding-sources';
import type { EarliestStart } from './funding-sources';

const dollarsOf = (f: Inflow): number => (f.kind === 'once' ? f.dollars : f.dollarsPerYear);
const paying = (pool: Pool): Inflow[] => pool.inflows.filter((f) => dollarsOf(f) > 0);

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
      const start = floor === null ? last + 1 : Math.max(last + 1, floor);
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
      { ...structuredClone(ending[0]), id: placeholder, pool: placeholder, from, to: null }
    ];
    out.push({
      id,
      label: `Renew: ${pool.label}`,
      description: `${pool.label}, continued after its money ends in ${isoOf(last).slice(0, 4)}.`,
      group: GROUPS[pool.kind] ?? 'city',
      dates: 'fixed',
      baselineScale: [],
      pools: [
        {
          id: placeholder,
          kind: pool.kind,
          label: pool.label,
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
export function regionalBond(_cal: Calibration, _start?: Day): FundingPreset | null {
  return null;
}
