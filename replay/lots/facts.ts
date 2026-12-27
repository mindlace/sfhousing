import { firstDayOf, lastDayOf, shiftYears, WINDOW, yearOf } from '../lib/days';
import {
  eventOf,
  finishedOf,
  type EarlierUse,
  type IsoDay,
  type Site,
  type Thing
} from '../lib/form';
import { joinTallies, useOf, type Tally } from './roll';

/** The rows of replay/data/lots/, and what is read from them. A lot is a land lot. */
export interface LotRow {
  lot: string;
  block: string;
  added: IsoDay | null;
  dropped: IsoDay | null;
  centre: [lng: number, lat: number] | null;
  zoningToday: string | null;
  heightLimitTodayFt: number | null;
}
/** Lots replaced by others on one day. */
export interface LotChange {
  day: IsoDay;
  dropped: string[];
  added: string[];
  combined: boolean;
}
export interface RollRow {
  lot: string;
  homes: number;
  use: EarlierUse;
  stories: number | null;
  floorAreaSqft: number | null;
  yearBuilt: number | null;
  lotAreaSqft: number | null;
}
/** The site of a building as the roll of `rollYear` had it. */
export interface SiteBefore {
  thing: string;
  rollYear: number | null;
  lots: string[];
  site: Site;
}
export type LotsFile = 'lots' | 'changes' | 'roll-2007' | 'roll-2015' | 'before';

export const FIRST_ROLL = 2007;
/** How long before a permit a combination still counts as this building's. */
const COMBINED_YEARS = 10;

/** Blocks with a standing lot. */
export function blockCount(lots: LotRow[]): number {
  return new Set(lots.filter((l) => l.dropped === null && l.block).map((l) => l.block)).size;
}

const origins = new WeakMap<LotChange[], Map<string, LotChange>>();

/** Each lot's change: the one that added it. */
function originOf(changes: LotChange[]): Map<string, LotChange> {
  let held = origins.get(changes);
  if (!held) {
    held = new Map(changes.flatMap((c) => c.added.map((lot) => [lot, c])));
    origins.set(changes, held);
  }
  return held;
}

/**
 * The lots standing on `day` that today's `lot` came from; [lot] when it stood then, or when the
 * parcel file does not know it. [] for a lot added later in place of no lot.
 */
export function lotsOn(
  lot: string,
  day: IsoDay,
  lots: Map<string, LotRow>,
  changes: LotChange[]
): string[] {
  const found = new Set<string>();
  const seen = new Set<string>();
  const walk = (id: string): void => {
    if (seen.has(id)) return;
    seen.add(id);
    const added = lots.get(id)?.added ?? null;
    if (added === null || added <= day) found.add(id);
    else originOf(changes).get(id)?.dropped.forEach(walk);
  };
  walk(lot);
  return [...found].sort();
}

/** Whether a combined change dated `from` to `until` leads to `lot`. */
export function combinedBy(
  lot: string,
  changes: LotChange[],
  from: IsoDay,
  until: IsoDay
): boolean {
  const seen = new Set<string>();
  const walk = (id: string): boolean => {
    const change = originOf(changes).get(id);
    if (seen.has(id) || !change) return false;
    seen.add(id);
    if (change.combined && change.day >= from && change.day <= until) return true;
    return change.day >= from && change.dropped.some(walk);
  };
  return walk(lot);
}

/** The day a building's permit was filed, or its first event's when that is not recorded. */
function filedOf(thing: Thing): string {
  return (eventOf(thing, 'permit-filed') ?? thing.events[0]).when;
}

/** The later of 2007 and the year before the permit; null for a building finished before it. */
export function rollYearOf(thing: Thing): number | null {
  const year = Math.max(FIRST_ROLL, yearOf(filedOf(thing)) - 1);
  const finished = finishedOf(thing);
  return finished && lastDayOf(finished.when) < `${year}-01-01` ? null : year;
}

/** The roll year of a building and the lots its site was then. */
export function siteLots(
  thing: Thing,
  lots: Map<string, LotRow>,
  changes: LotChange[]
): { rollYear: number | null; lots: string[] } {
  const rollYear = rollYearOf(thing);
  if (rollYear === null) return { rollYear, lots: [] };
  const then = thing.lots.flatMap((lot) => lotsOn(lot, `${rollYear}-01-01`, lots, changes));
  return { rollYear, lots: [...new Set(then)].sort() };
}

/** `roll` holds the tallies of the building's roll year. */
export function siteBefore(
  thing: Thing,
  o: { lots: Map<string, LotRow>; changes: LotChange[]; roll: Map<string, Tally> }
): SiteBefore {
  const { rollYear, lots } = siteLots(thing, o.lots, o.changes);
  const parts = lots.map((lot) => o.roll.get(lot));
  const onRoll = parts.filter((t) => t !== undefined);
  const areas = parts.map((t) => t?.lotArea ?? null);
  const from = shiftYears(firstDayOf(filedOf(thing)), -COMBINED_YEARS);
  const known = rollYear !== null && thing.lots.some((lot) => o.lots.has(lot));
  return {
    thing: thing.id,
    rollYear,
    lots,
    site: {
      combined: known
        ? thing.lots.some((lot) => combinedBy(lot, o.changes, from, WINDOW.until))
        : null,
      earlierUse: onRoll.length > 0 ? useOf(joinTallies(onRoll)) : null,
      lotAreaSqft:
        areas.length > 0 && areas.every((a) => a !== null)
          ? areas.reduce<number>((sum, a) => sum + a!, 0)
          : null
    }
  };
}
