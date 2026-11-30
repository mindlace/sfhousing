import type { Day } from '$lib/timelapse/time';
import type { Dollars, RoundProgramme } from '$lib/timelapse/types';
import { dayOf } from '$lib/sim/world/dates';
import { monthFirstDay, monthLastDay } from '$lib/sim/world/months';

/** The award days of `p`'s rounds that fall in model month `month`. */
export function roundDays(p: RoundProgramme, asOf: Day, month: number): Day[] {
  const first = monthFirstDay(asOf, month);
  const last = monthLastDay(asOf, month);
  const days = new Set<Day>();
  let lastRecorded = -Infinity;
  for (const d of p.recorded) {
    if (d > lastRecorded) lastRecorded = d;
    if (d >= first && d <= last) days.add(d);
  }
  const fromYear = new Date(first * 86400000).getUTCFullYear();
  const toYear = new Date(last * 86400000).getUTCFullYear();
  for (let y = fromYear; y <= toYear; y++) {
    for (const { month: m, day: dd } of p.yearly) {
      let d = dayOf(y, m, dd);
      // A 29 February in a year without it falls on 28 February (the date rolled into March).
      if (new Date(d * 86400000).getUTCMonth() + 1 !== m) d = dayOf(y, m, 28);
      if (d > lastRecorded && d >= first && d <= last) days.add(d);
    }
  }
  return [...days].sort((a, b) => a - b);
}

/** The odds of one application: awarded / decided times `multiple`, never above 1. */
export function oddsOf(p: RoundProgramme, multiple: number): number {
  const { awarded, decided } = p.odds;
  return decided === 0 ? 0 : Math.min(1, (awarded / decided) * multiple);
}

/** The cap on one application at a round held on `day`; null for none. */
export function capOn(p: RoundProgramme, day: Day): Dollars | null {
  let best: { from: Day; dollars: Dollars | null } | null = null;
  for (const c of p.caps) if (c.from <= day && (best === null || c.from >= best.from)) best = c;
  return best === null ? null : best.dollars;
}
