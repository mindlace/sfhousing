/**
 * What counts as floor, once and for every line of it: the buildings, demolitions and jobs that hold
 * or change a use, and the square feet a year they come to.
 */

import type { FloorUse } from '../../../reference/lib/uses';
import { rangeOfSum } from '../../../reference/sizes/range';
import type { Spreads } from '../../../reference/sizes/form';
import { yearOf } from '../../lib/days';
import {
  eventOf,
  figureOf,
  finishedOf,
  homesOf,
  type DatedEvent,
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
import { yearsOf } from '../ranges';

export type FloorStep = 'authorised' | 'completed' | 'added' | 'demolished';

/** One piece of work as a line counts it: the sizes that err together, and what is not known. */
export interface Counted {
  event: DatedEvent;
  /** Of the uses or moves the line counts. None where none is known, or another holds the floor. */
  sizes: FloorSize[];
  /** Whether a use or a move the line counts has no size. */
  unsized: boolean;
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

/** As `finishedOf` has it for a thing. */
const finishOf = ({ events }: FloorJob): DatedEvent | undefined =>
  events.find((e) => e.name === 'certificate') ?? events.find((e) => e.name === 'completed');

const isKnown = (size: FloorSize | null | undefined): size is FloorSize => !!size;

const THING_STEPS: Record<
  Exclude<FloorStep, 'added'>,
  { kind: ThingKind; event(thing: Thing): DatedEvent | null }
> = {
  authorised: { kind: 'building', event: (thing) => eventOf(thing, 'authorised') },
  completed: { kind: 'building', event: finishedOf },
  demolished: { kind: 'demolition', event: finishedOf }
};

/** The floor of these uses that jobs added to standing buildings. */
function addedItems(jobs: FloorJob[], uses: readonly FloorUse[]): Counted[] {
  return jobs.flatMap((job): Counted[] => {
    const event = finishOf(job);
    if (!event) return [];
    const chance = job.chance?.adds ?? 1;
    const isTold = Object.keys(job.added).length > 0;
    if (!isTold)
      return job.adds && uses.includes('unknown')
        ? [{ event, sizes: [], unsized: true, chance }]
        : [];
    const sizes = uses.map((use) => job.added[use]).filter(isKnown);
    const isAny = sizes.some((s) => s.squareFeet > 0);
    return isAny ? [{ event, sizes, unsized: false, chance }] : [];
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
      const held = usesOf(thing).filter((use) => uses.includes(use));
      if (held.length === 0) continue;
      const { floor } = thing;
      const sizes = held.map((use) => floor?.byUse[use]).filter(isKnown);
      const unsized = floor?.sameAs === undefined && sizes.length < held.length;
      items.push({ event, sizes, unsized, chance: 1 });
    }
  return items;
}

export type Place = FloorUse | 'parking';

const isGarageMadeHomes = ({ from, to }: Pick<FloorMove, 'from' | 'to'>): boolean =>
  from === 'parking' && to === 'housing';

/**
 * The jobs that moved floor from one of these places to the other; either end may be left open. A
 * garage made into homes is only in the move that names both its ends.
 */
export function moveItems(history: ReplayedHistory, move: { from?: Place; to?: Place }): Counted[] {
  const { from, to } = move;
  const isOfGarages = from === 'parking' && to === 'housing';
  return (history.jobs ?? []).flatMap((job): Counted[] => {
    const event = finishOf(job);
    const moved = job.moved.filter(
      (m) =>
        (from === undefined || m.from === from) &&
        (to === undefined || m.to === to) &&
        isGarageMadeHomes(m) === isOfGarages
    );
    if (!event || moved.length === 0) return [];
    const sizes = moved.map((m) => m.size).filter(isKnown);
    const chance = (isOfGarages ? job.chance?.fromParking : job.chance?.changes) ?? 1;
    return [{ event, sizes, unsized: sizes.length < moved.length, chance }];
  });
}

const squareFeetOf = ({ sizes }: Counted): number => sum(sizes.map((s) => s.squareFeet));

/** The middle of the sizes; 0 of none. */
function middleOf(sizes: number[]): number {
  const sorted = [...sizes].sort((a, b) => a - b);
  const half = sorted.length / 2;
  if (sorted.length === 0) return 0;
  return (sorted[Math.ceil(half) - 1] + sorted[Math.floor(half)]) / 2;
}

/**
 * The low and high of all these together. Where nothing says how far the sources are off as one, no
 * less than all the lows and no more than all the highs.
 */
function endsOf(items: Counted[], spreads: Spreads | undefined): { low: number; high: number } {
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
 * its chance is sure of. The high takes in the items another claimed day would put there, and for
 * each item without a size the middle size of the line's. `unsure`: the permits in no list that may
 * belong to the line, each at its chance.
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
  const sized = items.filter((i) => i.sizes.length > 0 && !i.unsized && isIn(i.event.when, window));
  const middle = middleOf(sized.map(squareFeetOf));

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
        const unsized = all.filter((i) => i.unsized).length;
        // A sum without a size that errs widely may have the higher low.
        const lows = [endsOf(own, spreads).low, endsOf(stays.map(asSure), spreads).low];
        low = Math.min(value, ...lows);
        high = Math.max(value, endsOf(all, spreads).high) + (unsized + maybe) * middle;
      }
    }
    // A count is the same whatever its items hold, so it says nothing of their sizes.
    if (count) return { line, cell: period.cell, value, low, high, n: own.length };
    const length = period.to - period.from + 1;
    const isEstimate = ({ sizes }: Counted): boolean =>
      sizes.some((s) => s.from.some((id) => id.startsWith('estimate:')));
    return {
      line,
      cell: period.cell,
      value: value / length,
      low: low / length,
      high: high / length,
      n: own.length,
      unsized: own.filter((i) => i.unsized).length,
      estimated: own.filter(isEstimate).length
    };
  });
}
