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
  /** The last parcel's drop day; null while a parcel is active with none, or when none is dated. */
  dropped: IsoDay | null;
  /** A parcel of it is active with no drop date: the lot stands today. */
  standing: boolean;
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
export interface LastSale {
  lot: string;
  day: IsoDay;
}
export interface RollRow {
  lot: string;
  homes: number;
  use: EarlierUse;
  /** The use code of its largest parcel; '' for none. */
  code: string;
  stories: number | null;
  floorAreaSqft: number | null;
  yearBuilt: number | null;
  /** As this year's roll has it. */
  lotAreaSqft: number | null;
}
/**
 * The site of a building as the roll of `rollYear` had it; `lots` are those read from it. The
 * site's use is that year's. Its lotAreaSqft is a fact about lots, not about a year (siteArea).
 */
export interface SiteBefore {
  thing: string;
  rollYear: number | null;
  lots: string[];
  site: Site;
}
export type LotsFile = 'lots' | 'changes' | 'roll-2007' | 'roll-2015' | 'before' | 'last-sales';

export const FIRST_ROLL = 2007;
/** How long before a permit a combination still counts as this building's. */
const COMBINED_YEARS = 10;

/** Blocks with a standing lot. */
export function blockCount(lots: LotRow[]): number {
  return new Set(lots.filter((l) => l.standing && l.block).map((l) => l.block)).size;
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
/** Behind such a change, a former lot is not the size of a site that came out of it. */
const isParted = (change: LotChange): boolean => change.added.length > 1 || isRedrawn(change);

/**
 * `lotsOn`, and whether the way back parts from the site: it passes a change that added several
 * lots, meets a redrawn district, or ends at no lot.
 */
function wayBack(lot: string, day: IsoDay, lots: Map<string, LotRow>, changes: LotChange[]) {
  const found = new Set<string>();
  const seen = new Set<string>();
  let parted = false;
  const walk = (id: string): void => {
    if (seen.has(id)) return;
    seen.add(id);
    const row = lots.get(id);
    const added = row?.added ?? null;
    if (added === null || added <= day) {
      const dropped = row?.dropped ?? null;
      if (dropped === null || dropped > day) found.add(id);
      else parted = true;
      return;
    }
    const change = originOf(changes).get(id);
    parted ||= !change || isParted(change);
    if (change && !isRedrawn(change)) change.dropped.forEach(walk);
  };
  walk(lot);
  return { lots: [...found].sort(), parted };
}

/**
 * The lots standing on `day` that today's `lot` came from: [lot] when it stood then, or when the
 * parcel file does not know it. [] when it was dropped by then, was added later in place of no
 * lot, or lies behind a redrawn district.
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
 * looking behind a redrawn district.
 */
export function lotsOnRoll(
  lot: string,
  roll: ReadonlyMap<string, unknown>,
  changes: LotChange[]
): string[] {
  const read: string[] = [];
  const seen = new Set<string>();
  const walk = (id: string): void => {
    if (seen.has(id)) return;
    seen.add(id);
    if (roll.has(id)) {
      read.push(id);
      return;
    }
    const change = originOf(changes).get(id);
    if (change && !isRedrawn(change)) change.dropped.forEach(walk);
  };
  walk(lot);
  return read;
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

/** The roll year of a building, the lots its site was then, and whether the way back parts. */
export function siteLots(
  thing: Thing,
  lots: Map<string, LotRow>,
  changes: LotChange[]
): { rollYear: number | null; lots: string[]; parted: boolean } {
  const rollYear = rollYearOf(thing);
  if (rollYear === null) return { rollYear, lots: [], parted: false };
  const ways = thing.lots.map((lot) => wayBack(lot, `${rollYear}-01-01`, lots, changes));
  return {
    rollYear,
    lots: [...new Set(ways.flatMap((w) => w.lots))].sort(),
    parted: ways.some((w) => w.parted)
  };
}

/**
 * What a site is read from: the lots, their changes, the roll's tallies by year, and the ground
 * area of today's outlines in square feet, with the lots whose outline another standing lot has.
 */
export interface Sources {
  lots: Map<string, LotRow>;
  changes: LotChange[];
  rolls: Map<number, Map<string, Tally>>;
  outlines: Map<string, number>;
  shared: Set<string>;
}

/** A lot's area on the roll year nearest to `year` that has one, the earlier of two as near. */
function areaNear(lot: string, year: number, rolls: Sources['rolls']): number | null {
  let best: { year: number; area: number } | null = null;
  for (const [at, roll] of rolls) {
    const area = roll.get(lot)?.lotArea ?? null;
    if (area === null) continue;
    const nearer = best ? Math.abs(at - year) - Math.abs(best.year - year) : -1;
    if (nearer < 0 || (nearer === 0 && at < best!.year)) best = { year: at, area };
  }
  return best?.area ?? null;
}

/**
 * A site's lot area in square feet, or null.
 * 1. The lots summed are the site lots of the roll day. They are the building's own lots instead
 *    where the way back passes a change that added more than one lot or a redrawn district, or
 *    leaves no site lot, or where any site lot has no area.
 * 2. One lot's area is that of its outline, while the lot stands today and no other standing lot
 *    has that outline; else its area on the nearest roll year that has one, the earlier of two as
 *    near; else that of the shared outline; else none.
 * 3. A lot of the chosen sum with no area makes the site's area null.
 */
export function siteArea(thing: Thing, o: Sources): number | null {
  const then = siteLots(thing, o.lots, o.changes);
  const year = then.rollYear;
  if (year === null) return null;
  const areaOf = (lot: string): number | null => {
    const outline = o.lots.get(lot)?.standing ? o.outlines.get(lot) : undefined;
    if (outline !== undefined && !o.shared.has(lot)) return outline;
    return areaNear(lot, year, o.rolls) ?? outline ?? null;
  };
  let areas = then.lots.map(areaOf);
  if (then.parted || areas.length === 0 || areas.includes(null)) {
    areas = [...new Set(thing.lots)].map(areaOf);
  }
  if (areas.length === 0 || areas.includes(null)) return null;
  return areas.reduce<number>((sum, a) => sum + a!, 0);
}

export function siteBefore(thing: Thing, o: Sources): SiteBefore {
  const then = siteLots(thing, o.lots, o.changes);
  const roll = o.rolls.get(then.rollYear ?? 0) ?? new Map<string, Tally>();
  const read = [...new Set(then.lots.flatMap((lot) => lotsOnRoll(lot, roll, o.changes)))].sort();
  const tallies = read.map((lot) => roll.get(lot)!);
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
      lotAreaSqft: siteArea(thing, o)
    }
  };
}
