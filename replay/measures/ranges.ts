import { yearOf } from '../lib/days';
import type { DatedEvent, MeasureContext, Reading } from '../lib/form';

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
 * A flow by year with the record's range, for things each worth `amount`. Low is the value less what
 * another claimed day would move out of the year; high adds what another claimed day would move in.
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
