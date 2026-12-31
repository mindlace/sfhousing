import { firstDayOf, lastDayOf, yearOf } from '../lib/days';
import {
  eventOf,
  figureOf,
  finishedOf,
  homesOf,
  type EarlierUse,
  type From,
  type IsoDay,
  type ReplayedHistory,
  type Sourced,
  type StartLot,
  type Thing,
  type When
} from '../lib/form';
import { cmp } from '../lib/order';
import { lotsOn, lotsOnRoll, type LotChange, type LotRow, type RollRow } from '../lots/facts';
import { homesOnRow, moreThanTheFloorHolds } from './count';

/**
 * The lots standing on a day, read from the roll of 1 January of `rollYear` with the work the
 * history dates between the two undone. A lot stands when it was added by the day, or has no day
 * added, and was not dropped by it.
 *
 * A value of the roll is 'undone' when the roll is later than the day, work to undo or not, and
 * 'recorded' from the day's own roll. Only today's height limit and zoning are 'carried-back'.
 *
 * Work is undone when it finished after the day (a year counts as after until all of it is past)
 * and before the roll's day: buildings and alterations first, then demolitions, which are often
 * closed late; last work first within each. Each work is judged against the rows as the roll has
 * them.
 * - A building, lot by lot where the roll has it. A row dated before the year its permit was filed
 *   (or first heard of) describes what stood there, and keeps it. So does a row of vacant land
 *   with no year built: the roll has not caught up. Any other row describes the new building, so
 *   its homes, use, stories, floor area and year built are unknown. The new homes come off once,
 *   from the older row with the most, and only if it holds more than them.
 * - An alteration: its net homes come off, or go back when negative; without the figure, nothing.
 *   Nothing either when the rows hold its homes before and not its homes after: the roll does not
 *   show it yet. This is judged only when every row has a count.
 * - A demolition: the homes it removed go back, shared over the lots that stood on the day, the
 *   remainder to the first; this can date homes that are unknown. With no figure for them, the
 *   homes of those lots are unknown. Where the roll shows no building, or one put up after the
 *   day, what it says of a building is unknown, and a later building's homes with it. Homes given
 *   back to a lot with no use make it housing. Nothing is done when the roll does not show it yet:
 *   every row of the lots shows a building (is not vacant), built before the day's year or in no
 *   year given, and together they hold at least the homes removed.
 *
 * Then, a row still dated in the day's year or later is of a building that was not there: all it
 * says but the lot area is unknown. So are 0 homes of housing, or of a lot whose use is unknown,
 * even where the roll or a permit records the 0.
 *
 * Nothing is read for a lot with no roll row, or for one combined into another before the roll's
 * day: only a demolition dates its homes. A 0 the roll writes for the floor area of a lot that is
 * not vacant, or the homes of housing, is not a value. Nor is a count of stories above 80, or a
 * count of homes the floor cannot hold (count.ts): such a row adds nothing to what its lots hold,
 * and a building is not taken off it.
 */

/** The kinds of work to undo, and their order among those finished on one day. */
const RANK: Record<string, number> = { building: 0, alteration: 1, demolition: 2 };

interface Draft {
  row: LotRow;
  onRoll: boolean;
  use: EarlierUse | null;
  /** The roll's code, which names the finer use. */
  code: string | null;
  homes: number | null;
  stories: number | null;
  floorAreaSqft: number | null;
  yearBuilt: number | null;
  lotAreaSqft: number | null;
}

/** The City has never had a taller building: a roll that says more has an error. */
const MOST_STORIES = 80;

/** The roll's 0 homes for housing: a count it does not have. */
const uncounted = (use: EarlierUse, homes: number): boolean => use === 'housing' && homes === 0;

function draftOf(row: LotRow, roll: RollRow | undefined): Draft {
  const floor = roll?.floorAreaSqft ?? null;
  const stories = roll?.stories ?? null;
  return {
    row,
    onRoll: !!roll,
    use: roll?.use ?? null,
    code: roll?.code ?? null,
    homes: !roll || uncounted(roll.use, roll.homes) ? null : homesOnRow(roll),
    stories: stories !== null && stories > MOST_STORIES ? null : stories,
    floorAreaSqft: floor === 0 && roll!.use !== 'vacant-or-parking' ? null : floor,
    yearBuilt: roll?.yearBuilt ?? null,
    lotAreaSqft: roll?.lotAreaSqft ?? null
  };
}

function forgetBuilding(draft: Draft): void {
  draft.use = null;
  draft.code = null;
  draft.stories = null;
  draft.floorAreaSqft = null;
  draft.yearBuilt = null;
}

/** `homes` off the lots, those with most first; added to the first of them when negative. */
function takeOff(lots: Draft[], homes: number): void {
  const known = lots
    .filter((l) => l.homes !== null)
    .sort((a, b) => b.homes! - a.homes! || cmp(a.row.lot, b.row.lot));
  if (homes < 0) {
    if (known.length > 0) known[0].homes! -= homes;
    return;
  }
  let left = homes;
  for (const lot of known) {
    const taken = Math.min(left, lot.homes!);
    lot.homes! -= taken;
    left -= taken;
  }
}

/** Whether the roll dates the lot's building after the day; a year is after until it is past. */
const builtLater = (lot: Draft, day: IsoDay): boolean =>
  lot.yearBuilt !== null && lot.yearBuilt >= yearOf(day);

function putBack(lots: Draft[], removed: number | null, day: IsoDay): void {
  lots.forEach((lot, i) => {
    if (builtLater(lot, day)) lot.homes = null;
    if (builtLater(lot, day) || lot.use === 'vacant-or-parking') {
      forgetBuilding(lot);
    }
    if (removed === null) {
      lot.homes = null;
      return;
    }
    const share = Math.floor(removed / lots.length) + (i === 0 ? removed % lots.length : 0);
    if (share === 0) return;
    lot.homes = (lot.homes ?? 0) + share;
    lot.use ??= 'housing';
  });
}

/** The roll shows a building from before the day, and homes enough to still count those removed. */
function behindDemolition(rows: RollRow[], removed: number | null, day: IsoDay): boolean {
  if (removed === null || rows.length === 0) return false;
  const old = rows.every(
    (r) => r.use !== 'vacant-or-parking' && (r.yearBuilt === null || r.yearBuilt < yearOf(day))
  );
  return old && homesIn(rows) >= removed;
}

/** A row with no count adds nothing: the sum is the least the rows hold. */
const homesIn = (rows: RollRow[]): number => rows.reduce((sum, r) => sum + (homesOnRow(r) ?? 0), 0);

/**
 * The roll still holds the homes of before the alteration, and not those of after it. Said only
 * when every row has a count.
 */
function behindAlteration(rows: RollRow[], thing: Thing): boolean {
  if (rows.length === 0 || rows.some(moreThanTheFloorHolds)) return false;
  const held = homesIn(rows);
  return held === figureOf(thing, 'homes-before') && held !== figureOf(thing, 'homes-after');
}

/**
 * The rows of a roll that stand for a lot id of the record: its lots on `day`, or what made them.
 */
export function rollLotsOf(
  lot: string,
  day: IsoDay,
  rows: Map<string, LotRow>,
  changes: LotChange[],
  roll: ReadonlyMap<string, unknown>
): string[] {
  const then = lotsOn(lot, day, rows, changes);
  return (then.length > 0 ? then : [lot]).flatMap((l) => lotsOnRoll(l, roll, changes));
}

/**
 * Takes a building off the lots where the roll has it, `rows` being theirs as the roll has them.
 * A row not older than the permit is of the new building, and tells nothing of what stood there,
 * unless it is of vacant land with no year built.
 */
function unbuild(lots: Draft[], rows: RollRow[], thing: Thing): void {
  const filed = yearOf((eventOf(thing, 'permit-filed') ?? thing.events[0]).when);
  const older = (row: RollRow) => row.yearBuilt !== null && row.yearBuilt < filed;
  const notCaughtUp = (row: RollRow) => row.use === 'vacant-or-parking' && row.yearBuilt === null;
  lots.forEach((lot, i) => {
    if (older(rows[i]) || notCaughtUp(rows[i])) return;
    lot.homes = null;
    forgetBuilding(lot);
  });
  const homes = homesOf(thing);
  if (homes === null) return;
  const [most] = lots
    .map((lot, i) => ({ lot, row: rows[i] }))
    .filter(({ row }) => older(row) && (homesOnRow(row) ?? 0) > homes)
    .sort((a, b) => b.row.homes - a.row.homes || cmp(a.row.lot, b.row.lot));
  if (most) takeOff([most.lot], homes);
}

export interface Undoing {
  day: IsoDay;
  rollYear: number;
  record: ReplayedHistory;
  lots: LotRow[];
  changes: LotChange[];
  roll: RollRow[];
  lastSales: Map<string, IsoDay>;
}

/** The day a thing was finished, when that was after `day`; a year is after it until all is past. */
export function finishedSince(thing: Pick<Thing, 'events'>, day: IsoDay): When | null {
  const byDay = thing.events.filter((e) => lastDayOf(e.when) <= day);
  return finishedOf({ events: byDay }) ? null : (finishedOf(thing)?.when ?? null);
}

/** The work to undo: demolitions after the rest, the last first; on one day, by kind. */
function workToUndo(o: Undoing): { thing: Thing; finished: string }[] {
  const rollDay = `${o.rollYear}-01-01`;
  return o.record.projects
    .flatMap((p) => p.things)
    .flatMap((thing) => {
      if (!(thing.kind in RANK)) return [];
      const finished = finishedSince(thing, o.day);
      return finished && firstDayOf(finished) < rollDay ? [{ thing, finished }] : [];
    })
    .sort(
      (a, b) =>
        Number(a.thing.kind === 'demolition') - Number(b.thing.kind === 'demolition') ||
        cmp(b.finished, a.finished) ||
        RANK[a.thing.kind] - RANK[b.thing.kind] ||
        cmp(a.thing.id, b.thing.id)
    );
}

/**
 * The lots, their floor by use still to come (floor.ts), and the roll's code of each whose building
 * was there on the day.
 */
export function startLots(o: Undoing): { lots: StartLot[]; codes: Map<string, string> } {
  const rollDay = `${o.rollYear}-01-01`;
  const rows = new Map(o.lots.map((l) => [l.lot, l]));
  const roll = new Map(o.roll.map((r) => [r.lot, r]));
  const combined = new Set(
    o.changes
      .filter((c) => c.combined && c.day > o.day && c.day <= rollDay)
      .flatMap((c) => c.dropped.filter((lot) => !c.added.includes(lot)))
  );
  const drafts = new Map(
    o.lots
      .filter((l) => (l.added === null || l.added <= o.day) && !(l.dropped && l.dropped <= o.day))
      .map((l) => [l.lot, draftOf(l, combined.has(l.lot) ? undefined : roll.get(l.lot))])
  );
  const draftsOf = (lots: string[]): Draft[] =>
    [...new Set(lots)].sort(cmp).flatMap((lot) => drafts.get(lot) ?? []);
  const rowsOf = (lots: Draft[]): RollRow[] =>
    lots.flatMap((d) => (d.onRoll ? roll.get(d.row.lot)! : []));

  for (const { thing } of workToUndo(o)) {
    if (thing.kind === 'demolition') {
      const stood = draftsOf(thing.lots.flatMap((lot) => lotsOn(lot, o.day, rows, o.changes)));
      const removed = figureOf(thing, 'homes-removed');
      if (!behindDemolition(rowsOf(stood), removed, o.day)) putBack(stood, removed, o.day);
      continue;
    }
    // Where the roll has the building: its lots on the roll's day, or those they came from.
    const onRoll = thing.lots.flatMap((lot) => rollLotsOf(lot, rollDay, rows, o.changes, roll));
    const holding = draftsOf(onRoll).filter((d) => d.onRoll);
    if (thing.kind === 'building') unbuild(holding, rowsOf(holding), thing);
    else {
      const net = figureOf(thing, 'net-homes');
      if (net !== null && !behindAlteration(rowsOf(holding), thing)) takeOff(holding, net);
    }
  }
  for (const draft of drafts.values()) {
    if (builtLater(draft, o.day)) {
      draft.homes = null;
      forgetBuilding(draft);
    }
    if (draft.homes === 0 && (draft.use === null || draft.use === 'housing')) draft.homes = null;
  }

  const rollFrom: From = rollDay <= o.day ? 'recorded' : 'undone';
  const codes = new Map(
    [...drafts].flatMap(([lot, { code }]) => (code === null ? [] : [[lot, code] as const]))
  );
  const lots = [...drafts.values()]
    .sort((a, b) => cmp(a.row.lot, b.row.lot))
    .map((d) => {
      const read = <T>(value: T | null): Sourced<T> | null =>
        value === null ? null : { value, from: rollFrom };
      const today = <T>(value: T | null): Sourced<T> | null =>
        value === null ? null : { value, from: 'carried-back' };
      return {
        lot: d.row.lot,
        centre: d.row.centre,
        outline: d.row.standing,
        onRoll: d.onRoll,
        use: read(d.use),
        homes: read(d.homes),
        stories: read(d.stories),
        floorAreaSqft: read(d.floorAreaSqft),
        floorUse: null,
        floor: null,
        yearBuilt: read(d.yearBuilt),
        lotAreaSqft: read(d.lotAreaSqft),
        heightLimitFt: today(d.row.heightLimitTodayFt),
        zoning: today(d.row.zoningToday),
        lastSale: o.lastSales.get(d.row.lot) ?? null
      };
    });
  return { lots, codes };
}
