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
  /** As this year's roll has it. */
  lotAreaSqft: number | null;
}
/**
 * The site of a building as the roll of `rollYear` had it; `lots` are those read from it. The
 * site's use is that year's. Its lotAreaSqft is a fact about lots, not about a year, and may come
 * from another year or a lot's outline (siteArea).
 */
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
/** Behind such a change, a former lot is not the size of a site that came out of it. */
const isParted = (change: LotChange): boolean => change.added.length > 1 || isRedrawn(change);

/**
 * `lotsOn`, and whether the way back parts from the site: it passes a change that added several
 * lots or a redrawn district, or ends at no lot.
 */
function wayBack(lot: string, day: IsoDay, lots: Map<string, LotRow>, changes: LotChange[]) {
  const found = new Set<string>();
  const seen = new Set<string>();
  let parted = false;
  const walk = (id: string): void => {
    if (seen.has(id)) return;
    seen.add(id);
    const added = lots.get(id)?.added ?? null;
    if (added === null || added <= day) {
      found.add(id);
      return;
    }
    const change = originOf(changes).get(id);
    parted ||= !change || isParted(change);
    change?.dropped.forEach(walk);
  };
  walk(lot);
  return { lots: [...found].sort(), parted };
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
 * looking behind a redrawn district. `whole` is false when a part of it has no row to read, and
 * `parted` true when the way to them passes a change that added several lots or a redrawn district.
 */
function onRoll(lot: string, roll: Map<string, Tally>, changes: LotChange[]) {
  const read: string[] = [];
  const seen = new Set<string>();
  let whole = true;
  let parted = false;
  const walk = (id: string): void => {
    if (seen.has(id)) return;
    seen.add(id);
    if (roll.has(id)) {
      read.push(id);
      return;
    }
    const change = originOf(changes).get(id);
    parted ||= !!change && isParted(change);
    if (change && !isRedrawn(change)) change.dropped.forEach(walk);
    else whole = false;
  };
  walk(lot);
  return { read, whole, parted };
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
 * area of today's outlines in square feet.
 */
export interface Sources {
  lots: Map<string, LotRow>;
  changes: LotChange[];
  rolls: Map<number, Map<string, Tally>>;
  outlines: Map<string, number>;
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
 * A site's lot area, taken in this order:
 * 1. the site lots' own rows on the building's roll year, summed;
 * 2. for a site lot with no area there, that lot's area on the nearest roll year that has one;
 * 3. where the way back to the roll day passes a change that added several lots or a redrawn
 *    district, or leaves no site lot: the building's own lots, each on its nearest year, summed.
 * A lot the roll does not have yet is read from its former lots, and from itself when one of those
 * has no area. A lot summed that has no area on any roll year gives the area of its outline, which
 * only today's standing lots have. Else null: every lot in the sum has an area.
 * `step` is the step that gave the lots, and `outline` whether an outline gave any of the area.
 */
export function siteArea(
  thing: Thing,
  o: Sources
): { sqft: number | null; step: 1 | 2 | 3 | null; outline: boolean } {
  const unknown = { sqft: null, step: null, outline: false };
  const then = siteLots(thing, o.lots, o.changes);
  const year = then.rollYear;
  if (year === null) return unknown;
  const roll = o.rolls.get(year) ?? new Map<string, Tally>();
  const onAnyYear = (lot: string) => areaNear(lot, year, o.rolls);
  const found = then.lots.map((lot) => ({ lot, ...onRoll(lot, roll, o.changes) }));
  const parted = then.parted || found.length === 0 || found.some((f) => f.parted);
  const parts = [
    ...new Set(
      parted
        ? thing.lots
        : found.flatMap((f) =>
            f.whole && f.read.every((l) => onAnyYear(l) !== null) ? f.read : [f.lot]
          )
    )
  ];
  const areas = parts.map((lot) => onAnyYear(lot) ?? o.outlines.get(lot) ?? null);
  if (areas.length === 0 || areas.includes(null)) return unknown;
  const own = parts.every((lot) => (roll.get(lot)?.lotArea ?? null) !== null);
  return {
    sqft: areas.reduce<number>((sum, a) => sum + a!, 0),
    step: parted ? 3 : own ? 1 : 2,
    outline: parts.some((lot) => onAnyYear(lot) === null)
  };
}

export function siteBefore(thing: Thing, o: Sources): SiteBefore {
  const then = siteLots(thing, o.lots, o.changes);
  const roll = o.rolls.get(then.rollYear ?? 0) ?? new Map<string, Tally>();
  const read = [...new Set(then.lots.flatMap((lot) => onRoll(lot, roll, o.changes).read))].sort();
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
      lotAreaSqft: siteArea(thing, o).sqft
    }
  };
}
