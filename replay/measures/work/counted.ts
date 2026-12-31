/**
 * What counts as floor, once and for every line of it: the buildings, demolitions and jobs that hold
 * or change a use, and the square feet a year they come to.
 */

import { FLOOR_USES, type FloorUse } from '../../../reference/lib/uses';
import { rangeOfSum } from '../../../reference/sizes/range';
import type { Spreads } from '../../../reference/sizes/form';
import { yearOf } from '../../lib/days';
import {
  eventOf,
  figureOf,
  finishedOf,
  homesOf,
  type DatedEvent,
  type FloorByUse,
  type FloorJob,
  type FloorMove,
  type FloorSize,
  type MeasureContext,
  type Reading,
  type ReplayedHistory,
  type Thing,
  type ThingKind,
  type UnsureWork,
  type When
} from '../../lib/form';
import { isEstimate } from '../../record/estimates';
import { yearsOf } from '../ranges';

export type FloorStep = 'authorised' | 'completed' | 'added' | 'demolished';
export type Place = FloorUse | 'parking';

/** One piece of work as a line counts it: the sizes that err together, and what is not known. */
export interface Counted {
  event: DatedEvent;
  /** Of the uses or moves the line counts. None where none is known, or another holds the floor. */
  sizes: FloorSize[];
  /** What each of the sizes is of, in their order. */
  places: Place[];
  /** What the line counts of it that has no size, each once, and whether there is any. */
  lacks: Place[];
  unsized: boolean;
  /** The most that all it lacks may come to: what the sizes leave of a known total, else null. */
  left: number | null;
  /** Its floor on `unknown`, which any use it lacks may be the whole of. */
  unsaid: number;
  /** How likely it is to be what it is counted for: 1 but for a job the record judged. */
  chance: number;
}

export const YEAR_GROUPS: { cell: string; from: number; to: number }[] = [
  { cell: '2005 to 2009', from: 2005, to: 2009 },
  { cell: '2010 to 2014', from: 2010, to: 2014 },
  { cell: '2015 to 2019', from: 2015, to: 2019 },
  { cell: '2020 to 2025', from: 2020, to: 2025 }
];

/** The uses with too few buildings to read by the year. */
export const FEW: readonly FloorUse[] = ['hotel', 'medical', 'institutional'];

const sum = (values: number[]): number => values.reduce((a, b) => a + b, 0);

/**
 * The uses a building holds, or a demolished one held. Homes are housing whatever else is known,
 * and a use given as 0 is not there. One whose use nobody could tell is of unknown use.
 */
function usesOf({ floor, ...thing }: Thing): FloorUse[] {
  const homes = thing.kind === 'demolition' ? figureOf(thing, 'homes-removed') : homesOf(thing);
  const uses = new Set(floor?.uses);
  if (homes !== null && homes > 0) uses.add('housing');
  if (uses.size === 0) return floor?.total?.squareFeet === 0 ? [] : ['unknown'];
  return [...uses].filter((use) => floor?.byUse[use]?.squareFeet !== 0);
}

/** No home counted and no housing among its uses; one whose use nobody could tell is in. */
export const isWithoutHomes = (thing: Thing): boolean => !usesOf(thing).includes('housing');

const isKnown = (size: FloorSize | null | undefined): size is FloorSize => !!size;

/** Floor as the lines read it: the uses it is of, and what is known of their sizes. */
interface Held {
  uses: readonly FloorUse[];
  byUse: FloorByUse;
  total: FloorSize | null;
}

/** The part of the floor that a line of these uses counts; null when it holds none of them. */
function partOf(
  { uses, byUse, total }: Held,
  counted: readonly FloorUse[]
): Omit<Counted, 'event' | 'chance'> | null {
  const held = uses.filter((use) => counted.includes(use));
  if (held.length === 0) return null;
  const places = held.filter((use) => byUse[use]);
  const lacks = held.filter((use) => !byUse[use]);
  const { unknown, ...named } = byUse;
  const said = sum(Object.values(named).map((size) => size.squareFeet));
  return {
    sizes: places.map((use) => byUse[use]!),
    places,
    lacks,
    unsized: lacks.length > 0,
    left: total && Math.max(0, total.squareFeet - said),
    unsaid: unknown?.squareFeet ?? 0
  };
}

const THING_STEPS: Record<
  Exclude<FloorStep, 'added'>,
  { kind: ThingKind; event(thing: Thing): DatedEvent | null }
> = {
  authorised: { kind: 'building', event: (thing) => eventOf(thing, 'authorised') },
  completed: { kind: 'building', event: finishedOf },
  demolished: { kind: 'demolition', event: finishedOf }
};

/**
 * The uses of the floor a job adds: those with a size, or with none the one use the job names. The
 * uses it names are its building's after the work, so with several nobody can tell which was added.
 * Where all it added is of unknown use, that floor may be of any it names.
 */
function usesAdded({ adds, added, uses: named }: FloorJob): FloorUse[] {
  const sized = FLOOR_USES.filter((use) => (added[use]?.squareFeet ?? 0) > 0);
  if (sized.length === 1 && sized[0] === 'unknown') return [...new Set([...named, ...sized])];
  if (sized.length > 0) return sized;
  if (!adds || Object.keys(added).length > 0) return [];
  return named.length === 1 ? named : ['unknown'];
}

/** The floor of these uses that jobs added to standing buildings. */
function addedItems(jobs: FloorJob[], uses: readonly FloorUse[]): Counted[] {
  return jobs.flatMap((job): Counted[] => {
    const event = finishedOf(job);
    const part = event && partOf({ uses: usesAdded(job), byUse: job.added, total: null }, uses);
    return part ? [{ event, chance: job.chance?.adds ?? 1, ...part }] : [];
  });
}

/**
 * The buildings, demolitions or jobs that took the step and hold one of these uses. A building whose
 * floor another permit holds is one of them, with no size and no lack of one.
 */
export function floorItems(
  history: ReplayedHistory,
  step: FloorStep,
  uses: readonly FloorUse[]
): Counted[] {
  if (step === 'added') return addedItems(history.jobs ?? [], uses);
  const { kind, event: eventAt } = THING_STEPS[step];
  const items: Counted[] = [];
  for (const { things } of history.projects)
    for (const thing of things) {
      const event = thing.kind === kind ? eventAt(thing) : null;
      if (!event) continue;
      const { byUse = {}, total = null, sameAs } = thing.floor ?? {};
      const part = partOf({ uses: usesOf(thing), byUse, total }, uses);
      if (!part) continue;
      const isElsewhere = sameAs !== undefined;
      items.push({ event, chance: 1, ...part, ...(isElsewhere && { lacks: [], unsized: false }) });
    }
  return items;
}

const isGarageMadeHomes = ({ from, to }: Pick<FloorMove, 'from' | 'to'>): boolean =>
  from === 'parking' && to === 'housing';

/**
 * The jobs that moved floor from one of these places to the other; either end may be left open. A
 * garage made into homes is only in the move that names both its ends. With both left open it is
 * every job that changes a use, also one that names no move.
 */
export function moveItems(history: ReplayedHistory, move: { from?: Place; to?: Place }): Counted[] {
  const { from, to } = move;
  const isOfGarages = from === 'parking' && to === 'housing';
  const isAnyChange = from === undefined && to === undefined;
  return (history.jobs ?? []).flatMap((job): Counted[] => {
    const event = finishedOf(job);
    const moved = job.moved.filter(
      (m) =>
        (from === undefined || m.from === from) &&
        (to === undefined || m.to === to) &&
        isGarageMadeHomes(m) === isOfGarages
    );
    if (!event || !(isAnyChange ? job.changes : moved.length > 0)) return [];
    const sizes = moved.map((m) => m.size).filter(isKnown);
    // Its moves are of one floor, that of the use the line is of.
    const place = to ?? from ?? 'unknown';
    const lacks = sizes.length === 0 || sizes.length < moved.length ? [place] : [];
    // The moves decide, and an engine's or one with no chance counts whole: the record gives none
    // where the permits were not judged to change a use, and the sizes tell of a move all the same.
    const chance = (isOfGarages ? job.chance?.fromParking : job.chance?.changes) ?? 1;
    const places = sizes.map(() => place);
    const unsized = lacks.length > 0;
    return [{ event, sizes, places, lacks, unsized, left: null, unsaid: 0, chance }];
  });
}

const squareFeetOf = ({ sizes }: Counted): number => sum(sizes.map((s) => s.squareFeet));

/** Whether a size of it is an estimate. */
export const hasEstimate = ({ sizes }: Counted): boolean => sizes.some(isEstimate);

/** The middle of the sizes; 0 of none. */
function middleOf(sizes: number[]): number {
  const sorted = [...sizes].sort((a, b) => a - b);
  const half = sorted.length / 2;
  if (sorted.length === 0) return 0;
  return (sorted[Math.ceil(half) - 1] + sorted[Math.floor(half)]) / 2;
}

/**
 * How far an item's floor without a size may raise a high: by the middle of each use it lacks, and
 * in all by no more than its known total leaves. Where it has floor on `unknown`, that is the floor
 * these uses are of, so it is that floor whole, however many of them the line counts. `middles`
 * are `middlesOf` the items of the line, those of the years measured.
 */
export function gainOf(
  { lacks, left, unsaid }: Counted,
  middles: ReadonlyMap<Place, number>
): number {
  if (lacks.length === 0) return 0;
  if (unsaid > 0) return unsaid;
  return Math.min(sum(lacks.map((place) => middles.get(place) ?? 0)), left ?? Infinity);
}

/** The middle size of each use, or of what a line of moves counts, over these items. */
export function middlesOf(items: Counted[]): Map<Place, number> {
  const all = new Map<Place, number[]>();
  for (const { places, sizes, lacks } of items)
    for (const place of new Set(places)) {
      // A part of a move is no size of the whole.
      if (lacks.includes(place)) continue;
      const own = sum(sizes.filter((_, i) => places[i] === place).map((s) => s.squareFeet));
      const others = all.get(place);
      if (others) others.push(own);
      else all.set(place, [own]);
    }
  return new Map([...all].map(([place, sizes]) => [place, middleOf(sizes)]));
}

/**
 * The low and high of all these together. Where nothing says how far the sources are off as one, no
 * less than all the lows and no more than all the highs.
 */
export function endsOf(
  items: Counted[],
  spreads: Spreads | undefined
): { low: number; high: number } {
  const together = items.map((i) => i.sizes);
  if (spreads) return rangeOfSum(together, spreads);
  const sizes = together.flat();
  return {
    low: sum(sizes.map((s) => s.low)),
    high: sum(sizes.map((s) => s.high))
  };
}

/** An item with each size cut to the share its chance is sure of. */
const asSure = (item: Counted): Counted => ({
  ...item,
  sizes: item.sizes.map((s) => ({
    ...s,
    squareFeet: s.squareFeet * item.chance,
    low: s.low * item.chance,
    high: s.high * item.chance
  }))
});

type Period = { cell: string; from: number; to: number };

/** The periods with a year in the window, each cut to those years. */
function periodsOf(context: MeasureContext, by: 'year' | 'group'): Period[] {
  const years = yearsOf(context);
  if (by === 'year') return years.map((year) => ({ cell: String(year), from: year, to: year }));
  const [first, last] = [years[0], years[years.length - 1]];
  return YEAR_GROUPS.map(({ cell, from, to }) => ({
    cell,
    from: Math.max(from, first),
    to: Math.min(to, last)
  })).filter(({ from, to }) => from <= to);
}

const isIn = (when: When, { from, to }: Period): boolean =>
  yearOf(when) >= from && yearOf(when) <= to;

/**
 * One reading a period: square feet a year, or with `count` the number of items. The value is the
 * plain sum. The low is that of the items every claimed day keeps in the period, each at the share
 * its chance is sure of. The high takes in the items another claimed day would put there, and what
 * those without a size may come to (`gainOf`). `unsure`: the permits in no list that may belong to
 * the line, each at its chance, and where the line is of square feet at the middle of its items.
 */
export function flowReadings(o: {
  line: string;
  items: Counted[];
  context: MeasureContext;
  by: 'year' | 'group';
  count?: true;
  unsure?: UnsureWork[];
}): Reading[] {
  const { line, items, context, by, count, unsure = [] } = o;
  const years = yearsOf(context);
  const window = { cell: '', from: years[0], to: years[years.length - 1] };
  const inWindow = items.filter((i) => isIn(i.event.when, window));
  const middles = middlesOf(inWindow);
  const middle = middleOf(
    inWindow.filter((i) => i.sizes.length > 0 && !i.unsized).map(squareFeetOf)
  );

  return periodsOf(context, by).map((period): Reading => {
    const own = items.filter((i) => isIn(i.event.when, period));
    const value = count ? own.length : sum(own.map(squareFeetOf));
    let [low, high] = [value, value];
    if (context.ranges !== false) {
      const stays = own.filter((i) => i.event.also.every((day) => isIn(day, period)));
      const comes = items.filter(
        (i) => !isIn(i.event.when, period) && i.event.also.some((day) => isIn(day, period))
      );
      const maybe = sum(unsure.filter((u) => isIn(String(u.year), period)).map((u) => u.chance));
      if (count) {
        low = sum(stays.map((i) => i.chance));
        high = value + comes.length + maybe;
      } else {
        const { spreads } = context;
        const all = [...own, ...comes];
        const gains = sum(all.map((i) => gainOf(i, middles)));
        // A sum without a size that errs widely may have the higher low.
        const lows = [endsOf(own, spreads).low, endsOf(stays.map(asSure), spreads).low];
        low = Math.min(value, ...lows);
        high = Math.max(value, endsOf(all, spreads).high) + gains + maybe * middle;
      }
    }
    // A count is the same whatever its items hold, so it says nothing of their sizes.
    if (count) return { line, cell: period.cell, value, low, high, n: own.length };
    const length = period.to - period.from + 1;
    return {
      line,
      cell: period.cell,
      value: value / length,
      low: low / length,
      high: high / length,
      n: own.length,
      unsized: own.filter((i) => i.unsized).length,
      estimated: own.filter(hasEstimate).length
    };
  });
}
