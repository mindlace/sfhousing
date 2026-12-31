/**
 * What the lines of shares have in common: the buildings authorised in the years measured, what each
 * holds, and a share with the record's range.
 */

import type { FloorUse } from '../../../reference/lib/uses';
import { rangeOfSum } from '../../../reference/sizes/range';
import { WINDOW, yearOf } from '../../lib/days';
import { exactly } from '../../lib/floor';
import {
  eventOf,
  type FloorSize,
  type MeasureContext,
  type Reading,
  type ReplayedHistory,
  type Thing
} from '../../lib/form';
import { quantile } from '../../score/crps';
import { ranged, yearsOf } from '../ranges';
import { floorItems, type Counted } from './counted';

/** Which of its three numbers a size is read by. */
export type End = 'squareFeet' | 'low' | 'high';
type Reader = (things: Thing[], end: End) => Reading[];

const sum = (values: number[]): number => values.reduce((a, b) => a + b, 0);

export const shareOf = (part: number, whole: number): number | null =>
  whole > 0 ? part / whole : null;

/**
 * What `read` finds of the buildings authorised in the years measured, as recorded. It is ranged by
 * reading them again at the low and at the high of their sizes, and by reading those that any
 * claimed day puts in the years, and those that every claimed day keeps there. `unsized`: what else
 * the recorded ones may read as, for those of them that have no size.
 */
export function readAuthorised(
  history: ReplayedHistory,
  context: MeasureContext,
  read: Reader,
  unsized: ((things: Thing[]) => Reading[])[] = []
): Reading[] {
  const years = new Set(yearsOf(context));
  const inYears = (day: string): boolean => years.has(yearOf(day));
  const authorised = history.projects.flatMap(({ things }) =>
    things.flatMap((thing) => {
      const event = thing.kind === 'building' ? eventOf(thing, 'authorised') : null;
      return event ? [{ thing, when: event.when, days: [event.when, ...event.also] }] : [];
    })
  );
  const things = (test: (item: (typeof authorised)[number]) => boolean): Thing[] =>
    authorised.filter(test).map(({ thing }) => thing);
  const recorded = things(({ when }) => inYears(when));
  const own = read(recorded, 'squareFeet');
  if (context.ranges === false) return own;
  const maybe = things(({ days }) => days.some(inYears));
  const surely = things(({ days }) => days.every(inYears));
  return ranged(own, [
    read(recorded, 'low'),
    read(recorded, 'high'),
    ...unsized.map((readAgain) => readAgain(recorded)),
    read(maybe, 'squareFeet'),
    read(surely, 'squareFeet')
  ]);
}

/** Those of these buildings that hold one of the uses, as the flows of floor count them. */
export const holding = (things: Thing[], uses: readonly FloorUse[]): Counted[] =>
  floorItems({ ...WINDOW, projects: [{ id: '', things }], cannotSay: [] }, 'authorised', uses);

const isEstimate = ({ from }: FloorSize): boolean => from.some((id) => id.startsWith('estimate:'));

/** How many records are behind a reading of these, and what is known of their sizes. */
export const behind = (items: Counted[]): Pick<Reading, 'n' | 'unsized' | 'estimated'> => ({
  n: items.length,
  unsized: items.filter((i) => i.unsized).length,
  estimated: items.filter((i) => i.sizes.some(isEstimate)).length
});

export const sizeAt = ({ sizes }: Counted, end: End): number => sum(sizes.map((s) => s[end]));

/**
 * These with the middle size of the sized ones of `line` added to each that lacks a size, as the
 * high of a flow has it. With no sized one there is no middle, and they stay as they are.
 */
export function atMiddle(items: Counted[], line: Counted[]): Counted[] {
  const sized = line
    .filter((i) => i.sizes.length > 0 && !i.unsized)
    .map((i) => sizeAt(i, 'squareFeet'))
    .sort((a, b) => a - b);
  if (sized.length === 0) return items;
  const middle = exactly(quantile(sized, 0.5));
  return items.map((i) => (i.unsized ? { ...i, sizes: [...i.sizes, middle], unsized: false } : i));
}

function floorAt(items: Counted[], end: End, { spreads }: MeasureContext): number {
  if (end === 'squareFeet' || !spreads) return sum(items.map((i) => sizeAt(i, end)));
  return rangeOfSum(
    items.map((i) => i.sizes),
    spreads
  )[end];
}

/** The share of all this floor in `part`. At its low the rest is at its high, and the reverse. */
export function shareOfFloor(
  part: Counted[],
  rest: Counted[],
  end: End,
  context: MeasureContext
): number | null {
  const other = { squareFeet: 'squareFeet', low: 'high', high: 'low' } as const;
  const held = floorAt(part, end, context);
  return shareOf(held, held + floorAt(rest, other[end], context));
}
