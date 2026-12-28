import { firstDayOf, lastDayOf, shiftYears, WINDOW, yearOf } from '../lib/days';
import {
  eventOf,
  finishedOf,
  type EarlierUse,
  type IsoDay,
  type Site,
  type Thing
} from '../lib/form';
import { MOST_LOTS_COMBINED } from './parcels';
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
/** The site of a building as the roll of `rollYear` had it; `lots` are those read from it. */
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

const isRedrawn = (change: LotChange): boolean => change.dropped.length > MOST_LOTS_COMBINED;

/** `lotsOn`, and whether the way back went through a redrawn district. */
function wayBack(lot: string, day: IsoDay, lots: Map<string, LotRow>, changes: LotChange[]) {
  const found = new Set<string>();
  const seen = new Set<string>();
  let redrawn = false;
  const walk = (id: string): void => {
    if (seen.has(id)) return;
    seen.add(id);
    const added = lots.get(id)?.added ?? null;
    if (added === null || added <= day) {
      found.add(id);
      return;
    }
    const change = originOf(changes).get(id);
    if (!change) return;
    redrawn ||= isRedrawn(change);
    change.dropped.forEach(walk);
  };
  walk(lot);
  return { lots: [...found].sort(), redrawn };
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
  return wayBack(lot, day, lots, changes).lots;
}

/**
 * The lots to read for `lot` from a roll: its own row, else the rows of the lots it came from, not
 * looking behind a redrawn district. `whole` is false when a part of it has no row to read.
 */
function onRoll(lot: string, roll: Map<string, Tally>, changes: LotChange[]) {
  const read: string[] = [];
  const seen = new Set<string>();
  let whole = true;
  const walk = (id: string): void => {
    if (seen.has(id)) return;
    seen.add(id);
    if (roll.has(id)) {
      read.push(id);
      return;
    }
    const change = originOf(changes).get(id);
    if (change && !isRedrawn(change)) change.dropped.forEach(walk);
    else whole = false;
  };
  walk(lot);
  return { read, whole };
}

/** `lot` and every lot it came from, not looking behind a redrawn district. */
export function withFormerLots(lot: string, changes: LotChange[]): string[] {
  const found = new Set<string>();
  const walk = (id: string): void => {
    if (found.has(id)) return;
    found.add(id);
    const change = originOf(changes).get(id);
    if (change && !isRedrawn(change)) change.dropped.forEach(walk);
  };
  walk(lot);
  return [...found];
}

/**
 * Whether a combined change dated `from` to `until` leads to `lot`, not looking behind a redrawn
 * district.
 */
export function combinedBy(
  lot: string,
  changes: LotChange[],
  from: IsoDay,
  until: IsoDay
): boolean {
  const seen = new Set<string>();
  const walk = (id: string): boolean => {
    const change = originOf(changes).get(id);
    if (seen.has(id) || !change || isRedrawn(change)) return false;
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

/** The roll year of a building, the lots its site was then, and whether a redraw is between. */
export function siteLots(
  thing: Thing,
  lots: Map<string, LotRow>,
  changes: LotChange[]
): { rollYear: number | null; lots: string[]; redrawn: boolean } {
  const rollYear = rollYearOf(thing);
  if (rollYear === null) return { rollYear, lots: [], redrawn: false };
  const ways = thing.lots.map((lot) => wayBack(lot, `${rollYear}-01-01`, lots, changes));
  return {
    rollYear,
    lots: [...new Set(ways.flatMap((w) => w.lots))].sort(),
    redrawn: ways.some((w) => w.redrawn)
  };
}

/** `roll` holds the tallies of the building's roll year. */
export function siteBefore(
  thing: Thing,
  o: { lots: Map<string, LotRow>; changes: LotChange[]; roll: Map<string, Tally> }
): SiteBefore {
  const then = siteLots(thing, o.lots, o.changes);
  const found = then.lots.map((lot) => onRoll(lot, o.roll, o.changes));
  const read = [...new Set(found.flatMap((f) => f.read))].sort();
  const tallies = read.map((lot) => o.roll.get(lot)!);
  const whole = !then.redrawn && found.every((f) => f.whole);
  const areaKnown = whole && tallies.length > 0 && tallies.every((t) => t.lotArea !== null);
  const from = shiftYears(firstDayOf(filedOf(thing)), -COMBINED_YEARS);
  const known = then.rollYear !== null && thing.lots.some((lot) => o.lots.has(lot));
  return {
    thing: thing.id,
    rollYear: then.rollYear,
    lots: read,
    site: {
      combined: known
        ? thing.lots.some((lot) => combinedBy(lot, o.changes, from, WINDOW.until))
        : null,
      earlierUse: tallies.length > 0 ? useOf(joinTallies(tallies)) : null,
      lotAreaSqft: areaKnown ? tallies.reduce((sum, t) => sum + t.lotArea!, 0) : null
    }
  };
}
