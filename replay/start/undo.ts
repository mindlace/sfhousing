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
  type Thing
} from '../lib/form';
import { cmp } from '../lib/order';
import { lotsOn, lotsOnRoll, type LotChange, type LotRow, type RollRow } from '../lots/facts';

/**
 * The lots standing on a day, read from the roll of 1 January of `rollYear` with the work the
 * history dates between the two undone. A lot stands when it was added by the day, or has no day
 * added, and was not dropped by it.
 *
 * What a value's `from` says:
 * - 'undone': read from a roll later than the day, with the later work taken off. A lot with no
 *   recorded work in between counts too, with nothing to undo.
 * - 'recorded': read from the day's own roll.
 * - 'carried-back': today's height limit and zoning. No value of the roll is.
 *
 * Work is undone when it finished after the day (a year counts as after until all of it is past)
 * and before the roll's day: buildings and alterations first, then demolitions, which are often
 * closed late; last work first within each. Each work is judged against the rows as the roll has
 * them, whatever other work is undone on them.
 * - A building: a row dated before the year its permit was filed (or first heard of) describes an
 *   older building and keeps what it says of it. Any other row where the roll has the building is
 *   of the new one: its stories, floor area, year built and use are unknown, and the new homes
 *   come off these rows, those with most first, never below 0. With only older rows, the homes
 *   come off them when together they hold more than the building, and not otherwise.
 * - An alteration: its net homes come off, or go back when negative; without the figure, nothing.
 *   When the rows hold its homes before and not its homes after, the roll does not show it yet:
 *   nothing.
 * - A demolition: the homes it removed go back, shared over the lots that stood on the day, the
 *   remainder to the first. Where the roll shows no building, or one put up after the day, what it
 *   says of a building is unknown, and a later building's homes with it. Where homes go back and
 *   no use is left, the use is housing. Nothing is done when the roll does not show it yet: every
 *   row of the lots shows a building, built before the day's year or in no year given, and
 *   together they hold at least the homes removed.
 *
 * Then, a row still dated in the day's year or later is of a building that was not there: its
 * homes, use, stories, floor area and year built are unknown, and its lot area stays. Housing of 0
 * homes is unknown.
 *
 * Nothing is read for a lot with no roll row, or for one combined into another before the roll's
 * day: only a demolition dates its homes. A 0 the roll writes where there is a building (no floor
 * area) or housing (no homes) is not a value.
 */

/** The kinds of work to undo, and their order among those finished on one day. */
const RANK: Record<string, number> = { building: 0, alteration: 1, demolition: 2 };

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
  return old && homesIn(rows) >= removed;
}

/** 0 homes for housing: a count nobody has. */
const uncounted = (use: EarlierUse | null, homes: number | null): boolean =>
  use === 'housing' && homes === 0;

const homesIn = (rows: RollRow[]): number => rows.reduce((sum, r) => sum + r.homes, 0);

/** The roll still holds the homes of before the alteration, and not those of after it. */
function behindAlteration(rows: RollRow[], thing: Thing): boolean {
  if (rows.length === 0) return false;
  const held = homesIn(rows);
  return held === figureOf(thing, 'homes-before') && held !== figureOf(thing, 'homes-after');
}

/** Takes a building off the lots where the roll has it, `rows` being theirs as the roll has them. */
function unbuild(lots: Draft[], rows: RollRow[], thing: Thing): void {
  const filed = yearOf((eventOf(thing, 'permit-filed') ?? thing.events[0]).when);
  const homes = homesOf(thing);
  const ofIt = lots.filter((_, i) => rows[i].yearBuilt === null || rows[i].yearBuilt! >= filed);
  if (ofIt.length > 0) {
    takeOff(ofIt, homes);
    ofIt.forEach(forgetBuilding);
  } else if (homes !== null && homesIn(rows) > homes) takeOff(lots, homes);
}

export interface Undoing {
  day: IsoDay;
  rollYear: number;
  record: ReplayedHistory;
  lots: LotRow[];
  changes: LotChange[];
  roll: RollRow[];
}

/** The work to undo: demolitions after the rest, the last first; on one day, by kind. */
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
        Number(a.thing.kind === 'demolition') - Number(b.thing.kind === 'demolition') ||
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
    if (uncounted(draft.use, draft.homes)) draft.homes = null;
  }

  const rollFrom: From = rollDay <= o.day ? 'recorded' : 'undone';
  return [...drafts.values()]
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
        yearBuilt: read(d.yearBuilt),
        lotAreaSqft: read(d.lotAreaSqft),
        heightLimitFt: today(d.row.heightLimitTodayFt),
        zoning: today(d.row.zoningToday)
      };
    });
}
