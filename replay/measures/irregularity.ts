import { yearOf } from '../lib/days';
import type { Family, FamilyModule, Line, Reading, Thing } from '../lib/form';
import { stepItems } from './pace';
import { yearlyFlow, yearsOf, type Item } from './ranges';

export interface Irregularity {
  varianceRatio: number | null;
  yearOnYear: number | null;
  followsLast: number | null;
}

const sum = (values: number[]): number => values.reduce((a, b) => a + b, 0);
const over = (a: number, b: number): number | null => (b > 0 ? a / b : null);

/**
 * How irregular a series of yearly totals is. `squaresPerYear` is the sum of the squared sizes of
 * what it counts, a year: the variance independent projects of those sizes would give.
 */
export function irregularityOf(series: number[], squaresPerYear: number): Irregularity {
  if (series.length < 2) return { varianceRatio: null, yearOnYear: null, followsLast: null };
  const mean = sum(series) / series.length;
  const apart = series.map((x) => x - mean);
  const squared = sum(apart.map((d) => d * d));
  const variance = squared / (series.length - 1);
  const changes = series.slice(1).map((x, i) => (x - series[i]) ** 2);
  return {
    varianceRatio: over(variance, squaresPerYear),
    yearOnYear: over(sum(changes) / changes.length / 2, variance),
    followsLast: over(sum(apart.slice(1).map((d, i) => d * apart[i])), squared)
  };
}

/** The cells of an irregularity line, and what of `Irregularity` each holds. */
export const IRREGULARITY_CELLS = [
  ['variance-ratio', 'varianceRatio'],
  ['year-on-year', 'yearOnYear'],
  ['follows-last', 'followsLast']
] as const;
export const SHARES = [1, 5, 10]; // percent of buildings

/** A value with its range: the least and the greatest of it and two other readings of it. */
export function between(
  line: string,
  cell: string,
  value: number | null,
  ends: (number | null)[],
  n: number
): Reading {
  const known = [value, ...ends].filter((end) => end !== null);
  return {
    line,
    cell,
    value,
    low: known.length > 0 ? Math.min(...known) : null,
    high: known.length > 0 ? Math.max(...known) : null,
    n
  };
}

/**
 * The three measures of the yearly totals of `items`, ranged by the low and the high series. Both
 * are divided by the value's own squares a year, not by those of what they hold. With nothing dated
 * in the window that is 0, so no series has a variance ratio.
 */
function seriesReadings(line: string, years: number[], items: Item[]): Reading[] {
  const flow = yearlyFlow(line, years, items);
  const within = new Set(years);
  const counted = items.filter((i) => within.has(yearOf(i.event.when)));
  const squares = sum(counted.map((i) => i.amount ** 2)) / years.length;
  const read = (end: 'value' | 'low' | 'high') =>
    irregularityOf(
      flow.map((r) => r[end] as number),
      squares
    );
  const [value, low, high] = [read('value'), read('low'), read('high')];
  return IRREGULARITY_CELLS.map(([cell, key]) =>
    between(line, cell, value[key], [low[key], high[key]], counted.length)
  );
}

/** What the largest `percent` of these sizes come to, over all of them. */
export function largest(sizes: number[], percent: number): number | null {
  const sorted = [...sizes].sort((a, b) => b - a);
  const top = sorted.slice(0, Math.ceil((sorted.length * percent) / 100));
  return over(sum(top), sum(sorted));
}

/**
 * The largest shares of the buildings dated in the years. The range reads them again on those every
 * claimed day keeps in the years, and on those any claimed day puts there.
 */
function shareReadings(line: string, years: number[], items: Item[]): Reading[] {
  const within = new Set(years.map(String));
  const inYears = (day: string) => within.has(day.slice(0, 4));
  const sizes = (keep: (days: string[]) => boolean) =>
    items.filter((i) => keep([i.event.when, ...i.event.also])).map((i) => i.amount);
  const counted = items.filter((i) => inYears(i.event.when)).map((i) => i.amount);
  const certain = sizes((days) => days.every(inYears));
  const possible = sizes((days) => days.some(inYears));
  return SHARES.map((percent) =>
    between(
      line,
      `${percent}%`,
      largest(counted, percent),
      [largest(certain, percent), largest(possible, percent)],
      counted.length
    )
  );
}

const SERIES = ['authorised', 'completed'] as const;

/** The irregularity lines, ids `<prefix>homes-<step>` and `<prefix>largest-share`. */
export function irregularityLines(family: Family, prefix: string, whose: string): Line[] {
  const line = (id: string, title: string): Line => ({
    id: prefix + id,
    family,
    title,
    yearly: false,
    manyRecords: false,
    needs: []
  });
  return [
    ...SERIES.map((step) => line(`homes-${step}`, `Irregularity of homes ${step}${whose}`)),
    line('largest-share', `Share of homes in the largest buildings authorised${whose}`)
  ];
}

export function irregularityReadings(prefix: string, things: Thing[], years: number[]): Reading[] {
  return [
    ...SERIES.flatMap((step) =>
      seriesReadings(`${prefix}homes-${step}`, years, stepItems(things, step).homes)
    ),
    ...shareReadings(`${prefix}largest-share`, years, stepItems(things, 'authorised').homes)
  ];
}

export const irregularity: FamilyModule = {
  lines: irregularityLines('irregularity', 'irregularity/', ''),
  read(history, context) {
    const things = history.projects.flatMap((p) => p.things);
    return irregularityReadings('irregularity/', things, yearsOf(context));
  }
};
