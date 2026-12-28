import { firstDayOf, lastDayOf, yearOf } from '../lib/days';
import {
  figureOf,
  finishedOf,
  homesOf,
  type EarlierUse,
  type From,
  type IsoDay,
  type ReplayedHistory,
  type Sourced,
  type StartLot,
  type Thing
} from '../lib/form';
import { lotsOn, lotsOnRoll, type LotChange, type LotRow, type RollRow } from '../lots/facts';

/**
 * The lots standing on a day, read from the roll of 1 January of `rollYear` with the work the
 * history dates between the two undone. A lot stands when it was added by the day, or has no day
 * added, and was not dropped by it.
 *
 * What a value's `from` says, when the roll is later than the day:
 * - 'undone': read from the roll with the later work taken off. A lot with no recorded work in
 *   between counts too, with nothing to undo.
 * - 'carried-back': today's height limit and zoning; and everything the roll says of a lot whose
 *   building it still dates after the day once the work is undone.
 * A value of the day's own roll, with nothing undone, is 'recorded'.
 *
 * Work is undone when it finished after the day (a year counts as after until all of it is past)
 * and before the roll's day, last work first:
 * - A building: its homes come off its lots, those with most first, and never below 0; what the
 *   roll says of stories, floor area, year built and use is of the new building, so unknown.
 * - An alteration: its net homes come off, or go back when negative; without the figure, nothing.
 * - A demolition: the homes it removed go back, shared over the lots that stood on the day, the
 *   remainder to the first. Where the roll shows no building, or one put up after the day, what it
 *   says of a building is unknown, and a later building's homes with it. Where homes go back and
 *   no use is left, the use is housing.
 *
 * Work the roll plainly does not show yet is not undone: nothing comes off or goes back, and
 * nothing is forgotten. Each work is judged against the rows as the roll has them, whatever other
 * work is undone on them.
 * - A demolition: every row of the lots that stood shows a building, built before the day's year
 *   or in no year given, and together they hold at least the homes removed.
 * - A building: every row where the roll has it dates a building before the day's year and counts
 *   its homes (housing with 0 homes is no count), and together they hold fewer than it does.
 *
 * Nothing is read for a lot with no roll row, or for one combined into another before the roll's
 * day: only a demolition dates its homes. A 0 the roll writes where there is a building (no floor
 * area) or housing (no homes) is not a value.
 */

const RANK: Record<string, number> = { building: 0, alteration: 1, demolition: 2 };
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

interface Draft {
  row: LotRow;
  onRoll: boolean;
  use: EarlierUse | null;
  homes: number | null;
  stories: number | null;
  floorAreaSqft: number | null;
  yearBuilt: number | null;
  lotAreaSqft: number | null;
}

function draftOf(row: LotRow, roll: RollRow | undefined): Draft {
  const floor = roll?.floorAreaSqft ?? null;
  return {
    row,
    onRoll: !!roll,
    use: roll?.use ?? null,
    homes: !roll || uncounted(roll.use, roll.homes) ? null : roll.homes,
    stories: roll?.stories ?? null,
    floorAreaSqft: floor === 0 && roll!.use !== 'vacant-or-parking' ? null : floor,
    yearBuilt: roll?.yearBuilt ?? null,
    lotAreaSqft: roll?.lotAreaSqft ?? null
  };
}

function forgetBuilding(draft: Draft): void {
  draft.use = null;
  draft.stories = null;
  draft.floorAreaSqft = null;
  draft.yearBuilt = null;
}

/** `homes` off the lots, those with most first; added to the first of them when negative. */
function takeOff(lots: Draft[], homes: number | null): void {
  if (homes === null) {
    for (const lot of lots) lot.homes = null;
    return;
  }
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
    if (builtLater(lot, day) || lot.use === 'vacant-or-parking' || lot.floorAreaSqft === 0) {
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
    (r) =>
      r.use !== 'vacant-or-parking' &&
      r.floorAreaSqft !== 0 &&
      (r.yearBuilt === null || r.yearBuilt < yearOf(day))
  );
  return old && rows.reduce((sum, r) => sum + r.homes, 0) >= removed;
}

/** The roll's 0 homes for housing: a count it does not have. */
const uncounted = (use: EarlierUse, homes: number): boolean => use === 'housing' && homes === 0;

/** The roll dates a building from before the day, with fewer homes than the new one. */
function behindBuilding(rows: RollRow[], homes: number | null, day: IsoDay): boolean {
  if (homes === null || rows.length === 0) return false;
  const old = rows.every(
    (r) => r.yearBuilt !== null && r.yearBuilt < yearOf(day) && !uncounted(r.use, r.homes)
  );
  return old && rows.reduce((sum, r) => sum + r.homes, 0) < homes;
}

export interface Undoing {
  day: IsoDay;
  rollYear: number;
  record: ReplayedHistory;
  lots: LotRow[];
  changes: LotChange[];
  roll: RollRow[];
}

/** The work to undo, last first; on one day a building before what made way for it. */
function workToUndo(o: Undoing): { thing: Thing; finished: string }[] {
  const rollDay = `${o.rollYear}-01-01`;
  return o.record.projects
    .flatMap((p) => p.things)
    .flatMap((thing) => {
      if (!(thing.kind in RANK)) return [];
      const byDay = thing.events.filter((e) => lastDayOf(e.when) <= o.day);
      if (finishedOf({ ...thing, events: byDay })) return [];
      const finished = finishedOf(thing)?.when;
      return finished && firstDayOf(finished) < rollDay ? [{ thing, finished }] : [];
    })
    .sort(
      (a, b) =>
        cmp(b.finished, a.finished) ||
        RANK[a.thing.kind] - RANK[b.thing.kind] ||
        cmp(a.thing.id, b.thing.id)
    );
}

export function startLots(o: Undoing): StartLot[] {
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
    const onRoll = thing.lots.flatMap((lot) => {
      const then = lotsOn(lot, rollDay, rows, o.changes);
      return (then.length > 0 ? then : [lot]).flatMap((l) => lotsOnRoll(l, roll, o.changes));
    });
    const holding = draftsOf(onRoll).filter((d) => d.onRoll);
    if (thing.kind === 'alteration') {
      const net = figureOf(thing, 'net-homes');
      if (net === null) continue;
      takeOff(holding, net);
    } else if (!behindBuilding(rowsOf(holding), homesOf(thing), o.day)) {
      takeOff(holding, homesOf(thing));
      holding.forEach(forgetBuilding);
    }
  }

  const rollFrom: From = rollDay <= o.day ? 'recorded' : 'undone';
  return [...drafts.values()]
    .sort((a, b) => cmp(a.row.lot, b.row.lot))
    .map((d) => {
      // A year built after the day dates the whole row.
      const from: From = builtLater(d, o.day) && rollFrom === 'undone' ? 'carried-back' : rollFrom;
      const read = <T>(value: T | null): Sourced<T> | null =>
        value === null ? null : { value, from };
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
        yearBuilt: read(d.yearBuilt),
        lotAreaSqft: read(d.lotAreaSqft),
        heightLimitFt: today(d.row.heightLimitTodayFt),
        zoning: today(d.row.zoningToday)
      };
    });
}
