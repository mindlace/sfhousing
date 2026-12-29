import { lastDayOf, firstDayOf, shiftYears } from '../lib/days';
import {
  figureOf,
  finishedOf,
  homesOf,
  type CityState,
  type IsoDay,
  type ReplayedHistory,
  type Thing
} from '../lib/form';
import { cmp } from '../lib/order';
import type { LotChange, LotRow, RollRow } from '../lots/facts';
import { homesOnRow, moreThanTheFloorHolds } from './count';
import { rollLotsOf } from './undo';

/**
 * The homes a start state and the history give on a later roll's day, beside what that roll says.
 *
 * Work counts when it finished on or after the state's day and before the roll's: an event is read
 * only when it is wholly before the day asked about, so a bare year counts once it is past. A
 * building adds its homes, an alteration its net homes, a demolition takes off those it removed.
 * Work without its figure adds nothing and is counted.
 *
 * A work's homes go to the lots the later roll has it on, shared evenly, the remainder to the
 * first, so that no home counts twice. Lots on both rolls come before lots on one; with no lot on
 * the later roll, those of the earlier one.
 *
 * The lots judged are those on both rolls whose homes the state and the later roll both know.
 * Housing with 0 homes on the later roll is no value, and on either roll a count of homes the floor
 * cannot hold (count.ts) is none, as in the start state. A roll's homes are its counts everywhere
 * here; what each roll loses to the second rule is returned.
 */

/** The most the history's change may miss the roll's by, as a share of the roll's. */
export const START_BAR = 0.1;

export const CAUSES = [
  'finished within a year of a roll',
  'lot changed between the rolls',
  'roll changed with nothing in the history',
  'history with nothing in the roll',
  'sizes differ'
] as const;
export type Cause = (typeof CAUSES)[number];

const GROUPS = [
  'unknown in the start state',
  'unknown on the later roll',
  'on the earlier roll only',
  'on the later roll only'
] as const;

export interface Change {
  lots: number;
  rollChange: number;
  historyChange: number;
  /** The difference over the roll's change. */
  gap: number;
}
export interface Difference {
  lot: string;
  earlier: number;
  later: number;
  history: number;
  cause: Cause;
}
export interface Comparison extends Change {
  /** `homes` is history less roll; `over` and `under` are its positive and negative parts. */
  causes: { cause: Cause; lots: number; homes: number; over: number; under: number }[];
  /** The lots whose two changes differ, the largest difference first. */
  differences: Difference[];
  /** The lots left out of both sides: each roll's homes there, and the history's. */
  outside: {
    group: (typeof GROUPS)[number];
    lots: number;
    earlier: number;
    later: number;
    history: number;
  }[];
  /** Counted work that reaches no lot on both rolls. */
  leftOut: { works: number; added: number; removed: number };
  withoutFigure: number;
  /** Lots on both rolls, homes not known read as 0. Never judged. */
  zeroed: Change;
  /** All lots of each roll and all counted work. Never judged. */
  city: Omit<Change, 'lots'>;
  /** The rows of each roll that count more homes than their floor holds, and those homes. */
  tooSmall: { earlier: Lost; later: Lost };
}
export interface Lost {
  lots: number;
  homes: number;
}

/** What the lots are read with, besides the state and the later roll. */
export interface Ground {
  earlier: RollRow[];
  lots: LotRow[];
  changes: LotChange[];
}

const gapOf = (history: number, roll: number): number =>
  history === roll ? 0 : Math.abs(history - roll) / Math.abs(roll);
const sum = (numbers: number[]): number => numbers.reduce((a, b) => a + b, 0);
const homesOfRoll = (rows: RollRow[]): number => sum(rows.map((r) => homesOnRow(r) ?? 0));
const lostOf = (rows: RollRow[]): Lost => {
  const lost = rows.filter(moreThanTheFloorHolds);
  return { lots: lost.length, homes: sum(lost.map((r) => r.homes)) };
};

/** A work's homes, with their sign; null when no figure says. */
function changeOf(thing: Thing): number | null {
  if (thing.kind === 'building') return homesOf(thing);
  if (thing.kind === 'alteration') return figureOf(thing, 'net-homes');
  const removed = figureOf(thing, 'homes-removed');
  return removed === null ? null : -removed;
}

/** The day a work finished, by the events wholly before `day`. */
const finishedBefore = (thing: Thing, day: IsoDay): string | null =>
  finishedOf({ ...thing, events: thing.events.filter((e) => lastDayOf(e.when) < day) })?.when ??
  null;

/** `homes` over `lots`, the remainder to the first. */
function shares(homes: number, lots: string[]): [string, number][] {
  const size = Math.abs(homes);
  return lots.map((lot, i) => [
    lot,
    Math.sign(homes) * (Math.floor(size / lots.length) + (i === 0 ? size % lots.length : 0))
  ]);
}

export function compareWithRoll(
  state: CityState,
  record: ReplayedHistory,
  later: RollRow[],
  day: IsoDay,
  ground: Ground
): Comparison {
  const rows = new Map(ground.lots.map((l) => [l.lot, l]));
  const before = new Map(ground.earlier.map((r) => [r.lot, r]));
  const after = new Map(later.map((r) => [r.lot, r]));
  const onBoth = (lot: string) => before.has(lot) && after.has(lot);

  const lotsOfWork = (thing: Thing): string[] => {
    const read = (on: IsoDay, roll: Map<string, RollRow>) =>
      [...new Set(thing.lots.flatMap((l) => rollLotsOf(l, on, rows, ground.changes, roll)))].sort(
        cmp
      );
    const onLater = read(day, after);
    const both = onLater.filter(onBoth);
    if (both.length > 0) return both;
    return onLater.length > 0 ? onLater : read(state.day, before);
  };

  /** The history's homes on each lot, and the lots whose work finished near a roll. */
  const history = new Map<string, number>();
  const nearARoll = new Set<string>();
  const leftOut = { works: 0, added: 0, removed: 0 };
  let cityHistory = 0;
  let withoutFigure = 0;
  const near = (when: string) =>
    [state.day, day].some(
      (roll) => lastDayOf(when) >= shiftYears(roll, -1) && firstDayOf(when) < shiftYears(roll, 1)
    );
  for (const thing of record.projects.flatMap((p) => p.things)) {
    if (thing.kind === 'planning-case') continue;
    const ever = finishedOf(thing);
    if (!ever) continue;
    const lots = lotsOfWork(thing);
    if (near(ever.when)) for (const lot of lots) nearARoll.add(lot);
    if (finishedBefore(thing, state.day) || !finishedBefore(thing, day)) continue;
    const homes = changeOf(thing);
    if (homes === null) withoutFigure += 1;
    const counted = homes ?? 0;
    cityHistory += counted;
    if (!lots.some(onBoth)) {
      leftOut.works += 1;
      if (counted > 0) leftOut.added += counted;
      else leftOut.removed -= counted;
    }
    for (const [lot, share] of shares(counted, lots)) {
      history.set(lot, (history.get(lot) ?? 0) + share);
    }
  }

  const changed = new Set(
    ground.changes
      .filter((c) => c.day > state.day && c.day <= day)
      .flatMap((c) => [...c.dropped, ...c.added])
  );
  const causeOf = (lot: string, roll: number, made: number): Cause => {
    if (nearARoll.has(lot)) return CAUSES[0];
    if (changed.has(lot)) return CAUSES[1];
    if (made === 0) return CAUSES[2];
    return roll === 0 ? CAUSES[3] : CAUSES[4];
  };

  const known = new Map(state.lots.flatMap((l) => (l.homes ? [[l.lot, l.homes.value]] : [])));
  const outside = GROUPS.map((group) => ({ group, lots: 0, earlier: 0, later: 0, history: 0 }));
  const judged = { lots: 0, roll: 0, history: 0 };
  const zeroed = { lots: 0, roll: 0, history: 0 };
  const differences: Difference[] = [];
  for (const lot of [...new Set([...before.keys(), ...after.keys(), ...history.keys()])].sort(
    cmp
  )) {
    const was = before.get(lot);
    const is = after.get(lot);
    const made = history.get(lot) ?? 0;
    const start = was ? known.get(lot) : undefined;
    const end =
      is && !(is.use === 'housing' && is.homes === 0) ? (homesOnRow(is) ?? undefined) : undefined;
    if (was && is) {
      zeroed.lots += 1;
      zeroed.roll += (end ?? 0) - (start ?? 0);
      zeroed.history += made;
    }
    if (was && is && start !== undefined && end !== undefined) {
      judged.lots += 1;
      judged.roll += end - start;
      judged.history += made;
      if (made !== end - start) {
        const cause = causeOf(lot, end - start, made);
        differences.push({ lot, earlier: start, later: end, history: made, cause });
      }
      continue;
    }
    // A work that reaches no lot of either roll has no share; a lot of neither has no group.
    if (!was && !is) continue;
    const group = outside[was && is ? (start === undefined ? 0 : 1) : was ? 2 : 3];
    group.lots += 1;
    group.earlier += was ? (homesOnRow(was) ?? 0) : 0;
    group.later += is ? (homesOnRow(is) ?? 0) : 0;
    group.history += made;
  }

  const miss = (d: Difference) => d.history - (d.later - d.earlier);
  differences.sort((a, b) => Math.abs(miss(b)) - Math.abs(miss(a)) || cmp(a.lot, b.lot));
  const causes = CAUSES.map((cause) => {
    const misses = differences.filter((d) => d.cause === cause).map(miss);
    const over = sum(misses.filter((m) => m > 0));
    const under = sum(misses.filter((m) => m < 0));
    return { cause, lots: misses.length, homes: over + under, over, under };
  });
  const change = (c: typeof judged): Change => ({
    lots: c.lots,
    rollChange: c.roll,
    historyChange: c.history,
    gap: gapOf(c.history, c.roll)
  });
  const cityRoll = homesOfRoll(later) - homesOfRoll(ground.earlier);
  return {
    ...change(judged),
    causes,
    differences,
    outside,
    leftOut,
    withoutFigure,
    zeroed: change(zeroed),
    city: { rollChange: cityRoll, historyChange: cityHistory, gap: gapOf(cityHistory, cityRoll) },
    tooSmall: { earlier: lostOf(ground.earlier), later: lostOf(later) }
  };
}
