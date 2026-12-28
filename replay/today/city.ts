/**
 * The lots of a start state as today's engine reads lots: its own table, with the city of the start
 * day written over the city of today.
 */

import type { ScenarioParcels } from '../../src/lib/data/scenario-codec';
import { yearOf } from '../lib/days';
import type { EarlierUse, EngineLot, EngineState } from '../lib/form';
import { cmp } from '../lib/order';
import { FIRST_ROLL, lotsOnRoll, type LotChange } from '../lots/facts';

const M2_PER_SQFT = 0.09290304;
export const sqftOf = (m2: number): number => m2 / M2_PER_SQFT;

/** Lots built before this year with two homes or more are taken to be under rent control. */
const RENT_CONTROL_BEFORE = 1979;
/** A roll that gives a lot less ground than this, in square feet, has an error. */
const LEAST_AREA = 100;
/** How far the parts of a lot may be from its area, as a share of it, and still make it up. */
const AREA_SLACK = 0.1;

/** Codes of the engine's land-use classes. */
const VACANT = 4;
const CLASS_OF: Record<EarlierUse, number> = {
  housing: 0,
  commercial: 2,
  industrial: 3,
  'vacant-or-parking': VACANT,
  government: 5,
  other: 5
};

export interface City {
  /** New arrays for what changed; every other column is today's own. */
  parcels: ScenarioParcels;
  /** The rows whose homes, floor area or stories are not today's: what its options are made from. */
  changed: number[];
  /** What was left as it is today, one line each. */
  notes: string[];
  /** By row, the lots of the start day that became it; [] for a lot that came from none. */
  before: EngineLot[][];
  /** Today's lots, as rows, on each lot of the start day. */
  rowsOn: Map<string, number[]>;
}

/** Nothing stood on it, and nothing says otherwise. */
const isEmpty = (lot: EngineLot): boolean =>
  lot.use?.value === 'vacant-or-parking' && !lot.homes?.value && lot.yearBuilt === null;

/** The largest or least of those known; `empty` when nothing stood on any; else null. */
function pickOf(
  lots: EngineLot[],
  of: (lot: EngineLot) => number | null,
  pick: (...values: number[]) => number
): number | null {
  const known = lots.flatMap((lot) => of(lot) ?? []);
  if (known.length > 0) return pick(...known);
  return lots.every(isEmpty) ? 0 : null;
}

/** A floor area of 0 under a building is one the roll does not have. */
const floorOf = (lot: EngineLot): number | null =>
  isEmpty(lot) ? 0 : lot.floorAreaSqft?.value || null;

/**
 * Parts `whole` over `weights` in whole numbers that sum to it, the largest remainders first and
 * the earlier of equal ones.
 */
function shareOut(whole: number, weights: number[]): number[] {
  const total = weights.reduce((sum, w) => sum + w, 0);
  const exact = weights.map((w) => (total > 0 ? (whole * w) / total : whole / weights.length));
  const parts = exact.map(Math.floor);
  let left = Math.round(whole) - parts.reduce((sum, p) => sum + p, 0);
  const order = exact.map((v, i) => i).sort((a, b) => exact[b] - parts[b] - exact[a] + parts[a]);
  for (const i of order) if (left-- > 0) parts[i] += 1;
  return parts;
}

/** The lots of the start behind each of today's lots, and the rows of today's on each of them. */
function matched(start: EngineState, today: ScenarioParcels, changes: LotChange[]) {
  const lots = new Map(start.lots.map((lot) => [lot.lot, lot]));
  const before: EngineLot[][] = [];
  const rowsOn = new Map<string, number[]>();
  today.id.forEach((id, i) => {
    // The start holds the lots of its day and no others, so the way back ends at them.
    const from = lotsOnRoll(id, lots, changes).sort(cmp);
    before.push(from.map((lot) => lots.get(lot)!));
    for (const lot of from) rowsOn.set(lot, [...(rowsOn.get(lot) ?? []), i]);
  });
  return { before, rowsOn };
}

/**
 * The start's lots on today's. A lot takes the sum of the homes, floor area and lot area of the
 * lots it came from, their most stories and their earliest year built. Where one lot of the start
 * has become several, they share its sums by their area, so that no home counts twice; the area
 * itself only when theirs add up to it. Today's value stays where the start's is not known.
 */
export function cityOf(start: EngineState, today: ScenarioParcels, changes: LotChange[]): City {
  const { before, rowsOn } = matched(start, today, changes);
  /** By row, the sum of a value over its lots; null when one is not known. */
  const sums = (of: (lot: EngineLot) => number | null): (number | null)[] => {
    const parts = new Map<string, number[]>();
    for (const [id, rows] of rowsOn) {
      const whole = of(before[rows[0]].find((lot) => lot.lot === id)!);
      if (whole === null) continue;
      const areas = rows.map((i) => today.lotAreaM2[i]);
      parts.set(id, rows.length === 1 ? [whole] : shareOut(whole, areas));
    }
    return before.map((from, i) => {
      if (from.length === 0) return null;
      let sum = 0;
      for (const { lot } of from) {
        const part = parts.get(lot)?.[rowsOn.get(lot)!.indexOf(i)];
        if (part === undefined) return null;
        sum += part;
      }
      return sum;
    });
  };
  const homes = sums((lot) => lot.homes?.value ?? null);
  const floor = sums(floorOf);
  const area = sums((lot) => {
    const whole = lot.lotAreaSqft?.value ?? 0;
    if (whole < LEAST_AREA) return null;
    const rows = rowsOn.get(lot.lot)!;
    if (rows.length === 1) return whole;
    // Two lots of today can be the same ground, and a part can have become a street: then each has
    // the area it has today.
    const parts = rows.reduce((sum, i) => sum + sqftOf(today.lotAreaM2[i]), 0);
    return Math.abs(parts / whole - 1) <= AREA_SLACK ? whole : null;
  });

  const out = {
    existingUnits: today.existingUnits.slice(),
    existingFloorAreaM2: today.existingFloorAreaM2.slice(),
    existingStories: today.existingStories.slice(),
    lotAreaM2: today.lotAreaM2.slice(),
    yearBuilt: today.yearBuilt.slice(),
    rentControlLikely: today.rentControlLikely.slice(),
    landUseClass: today.landUseClass.slice(),
    improvementShare: today.improvementShare.slice()
  };
  const kept = { homes: 0, floor: 0, stories: 0, year: 0 };
  const none = { lots: 0, homes: 0 };
  const since = { lots: 0, homes: 0 };
  let worth = 0;
  // A start moved by whole years has its lots' years moved too: so is the year of what stands now.
  const moved = start.rollYear - FIRST_ROLL;

  before.forEach((from, i) => {
    const standing = today.yearBuilt[i] > 0 ? today.yearBuilt[i] + moved : 0;
    const builtSince = standing >= yearOf(start.day);
    if (from.length === 0) {
      none.lots += 1;
      none.homes += today.existingUnits[i];
      return;
    }
    const stories = pickOf(from, (lot) => lot.stories?.value ?? null, Math.max);
    const year = pickOf(from, (lot) => lot.yearBuilt?.value ?? null, Math.min);

    if (homes[i] !== null) out.existingUnits[i] = homes[i]!;
    else {
      kept.homes += 1;
      if (builtSince) {
        since.lots += 1;
        since.homes += today.existingUnits[i];
      }
    }
    if (floor[i] !== null) out.existingFloorAreaM2[i] = Math.round(floor[i]! * M2_PER_SQFT);
    else kept.floor += 1;
    if (stories !== null) out.existingStories[i] = stories;
    else kept.stories += 1;
    if (year !== null) out.yearBuilt[i] = year;
    else kept.year += 1;
    if (area[i] !== null) out.lotAreaM2[i] = Math.round(area[i]! * M2_PER_SQFT);

    // The start says what a site was used for, in fewer classes than the engine has: they are the
    // start's only where another building, or none, stood there.
    if (from.every(isEmpty)) {
      out.landUseClass[i] = VACANT;
      out.improvementShare[i] = 0;
    } else if (builtSince && year !== null && year < standing) {
      worth += 1;
      const use = from.find((lot) => lot.use && !isEmpty(lot))?.use;
      if (use) out.landUseClass[i] = CLASS_OF[use.value];
    }
    out.rentControlLikely[i] =
      out.existingUnits[i] >= 2 && out.yearBuilt[i] < RENT_CONTROL_BEFORE + moved ? 1 : 0;
  });

  const changed = before.flatMap((_, i) =>
    out.existingUnits[i] !== today.existingUnits[i] ||
    out.existingFloorAreaM2[i] !== today.existingFloorAreaM2[i] ||
    out.existingStories[i] !== today.existingStories[i]
      ? [i]
      : []
  );
  const n = (value: number) => value.toLocaleString('en-US');
  const notes = [
    `Lots that kept a value of today because the start does not know it: homes on ` +
      `${n(kept.homes)}, floor area on ${n(kept.floor)}, stories on ${n(kept.stories)}, year ` +
      `built on ${n(kept.year)}, of ${n(today.count)}. On ${n(since.lots)} of them the homes are ` +
      `of a building put up since: ${n(since.homes)} homes stand from the start.`,
    `${n(none.lots)} lots came from no lot the start knows and are as they are today, with ` +
      `${n(none.homes)} homes.`,
    `On ${n(worth)} lots built over since, the building's share of the lot's value is today's, ` +
      'which lowers the chance of a start there.'
  ];
  return { parcels: { ...today, ...out }, changed, notes, before, rowsOn };
}
