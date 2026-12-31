import { isWholeDay, yearOf } from '../lib/days';
import type {
  DatedEvent,
  IsoDay,
  MeasureContext,
  Reading,
  ReplayedHistory,
  Thing,
  When
} from '../lib/form';

/** One thing in a flow: the event that dates it and what it is worth. */
export interface Item {
  event: DatedEvent;
  amount: number;
}

/** The calendar years measured. */
export function yearsOf({ from, until }: MeasureContext): number[] {
  const first = yearOf(from);
  return Array.from({ length: yearOf(until) - first + 1 }, (_, i) => first + i);
}

/** A reading the record gives no range for. */
export function reading(line: string, cell: string, value: number | null, n: number): Reading {
  return { line, cell, value, low: value, high: value, n };
}

/**
 * A flow by year with the record's range, for things each worth `amount`. Low is the value less
 * what another claimed day would move out of the year; high adds what one would move in.
 */
export function yearlyFlow(line: string, years: number[], items: Item[]): Reading[] {
  const cells = new Map(years.map((year) => [year, { value: 0, out: 0, into: 0, n: 0 }]));
  for (const { event, amount } of items) {
    const year = yearOf(event.when);
    const others = new Set(event.also.map(yearOf));
    others.delete(year);
    const own = cells.get(year);
    if (own) {
      own.value += amount;
      own.n += 1;
      if (others.size > 0) own.out += amount;
    }
    for (const other of others) {
      const cell = cells.get(other);
      if (cell) cell.into += amount;
    }
  }
  return [...cells].map(([year, { value, out, into, n }]) => ({
    line,
    cell: String(year),
    value,
    low: value - out,
    high: value + into,
    n
  }));
}

/**
 * The last day a thing or an approval was watched: its `seenUntil`, and never past the history's
 * `until`.
 */
export function watchedUntil(
  { seenUntil }: Pick<Thing, 'seenUntil'>,
  { until }: Pick<ReplayedHistory, 'until'>
): IsoDay {
  return seenUntil !== undefined && seenUntil < until ? seenUntil : until;
}

/**
 * Which claimed days a wait is read with: the record's own, or those that make it longest or
 * shortest.
 */
export type Claim = 'recorded' | 'longest' | 'shortest';

function claimedDay({ when, also }: DatedEvent, pick: 'first' | 'last'): When {
  if (!isWholeDay(when)) return when;
  const days = [when, ...also.filter(isWholeDay)].sort();
  return pick === 'first' ? days[0] : days[days.length - 1];
}

/** The day a wait starts on. A day known only to its year stays as it is. */
export function claimedStart(event: DatedEvent, claim: Claim): When {
  if (claim === 'recorded') return event.when;
  return claimedDay(event, claim === 'longest' ? 'first' : 'last');
}

/** The day a wait ends on. A day known only to its year stays as it is. */
export function claimedEnd(event: DatedEvent, claim: Claim): When {
  if (claim === 'recorded') return event.when;
  return claimedDay(event, claim === 'longest' ? 'last' : 'first');
}

/**
 * The recorded readings, each with the least and greatest of its value and the values the other
 * readings give the same cell. Every list has the cells in one order.
 */
export function ranged(recorded: Reading[], others: Reading[][]): Reading[] {
  return recorded.map((own, i) => {
    if (own.value === null) return own;
    const values = [own.value, ...others.flatMap((other) => other[i].value ?? [])];
    return { ...own, low: Math.min(...values), high: Math.max(...values) };
  });
}
