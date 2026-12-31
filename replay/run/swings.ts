/**
 * The ups and downs of homes by year over 1990 to 2004, read apart from how many homes: each
 * series is divided by its own mean first. And the start state moved to 1990.
 */

import { shiftYears, yearOf } from '../lib/days';
import type { CityState, DatedEvent, IsoDay, MeasureContext, Reading, When } from '../lib/form';
import { redated } from '../engines/moved-years';
import { irregularityOf } from '../measures/irregularity';
import { quantile } from '../score/crps';

/** The years read. */
export const SWING_YEARS: Pick<MeasureContext, 'from' | 'until'> = {
  from: '1990-01-01',
  until: '2004-12-31'
};

const mean = (values: number[]): number => values.reduce((a, b) => a + b, 0) / values.length;
const isFlat = (values: number[]): boolean => values.every((v) => v === values[0]);

/** The mean of the years that have a value. */
export const usualOf = (years: Reading[]): number => mean(years.flatMap((y) => y.value ?? []));

/**
 * The state with every day and year in it moved by the same whole years, so that it is the state
 * of `day` and an engine sees nothing odd. What it is given is left as it was, and so are the
 * balance of the office limit and the space lost, which are of the start's own day.
 */
export function movedStart(start: CityState, day: IsoDay): CityState {
  const years = yearOf(day) - yearOf(start.day);
  const when = (w: When) => shiftYears(w, years);
  const event = (e: DatedEvent) => ({ ...e, when: when(e.when), also: e.also.map(when) });
  return {
    ...start,
    day: when(start.day),
    rollYear: start.rollYear + years,
    lots: start.lots.map((lot) => ({
      ...lot,
      yearBuilt: lot.yearBuilt && { ...lot.yearBuilt, value: lot.yearBuilt.value + years },
      lastSale: lot.lastSale && when(lot.lastSale)
    })),
    underWay: start.underWay.map((held) => ({
      ...held,
      project: { ...held.project, things: held.project.things.map((t) => redated(t, when)) }
    })),
    jobsUnderWay: start.jobsUnderWay.map(({ job, floor }) => ({
      job: { ...job, events: job.events.map(event) },
      floor
    })),
    office: { ...start.office, day: when(start.office.day) }
  };
}

/** The first of the least and of the greatest; null when all are the same. */
function lowAndHigh(values: number[]): { low: number; high: number } | null {
  if (values.length === 0 || isFlat(values)) return null;
  return {
    low: values.indexOf(Math.min(...values)),
    high: values.indexOf(Math.max(...values))
  };
}

/**
 * The size, length and timing of the swings of homes by year, from 1990 on. A cell that cannot be
 * read is null.
 */
export function swingsOf(homesByYear: number[]): Reading[] {
  const average = mean(homesByYear);
  const shares = average > 0 ? homesByYear.map((v) => v / average) : null;
  const flat = isFlat(homesByYear);
  // Three-year sums of the homes as given, so that equal averages stay exactly equal.
  const threes = homesByYear.slice(2).map((v, i) => v + homesByYear[i] + homesByYear[i + 1]);
  const turns = shares ? lowAndHigh(threes) : null;
  /** The middle year of the three that begin `at` years after the first. */
  const yearAt = (at: number) => yearOf(SWING_YEARS.from) + at + 1;
  const spread = (values: number[]) =>
    flat ? 0 : Math.sqrt(values.reduce((sum, v) => sum + (v - 1) ** 2, 0) / (values.length - 1));
  const cells: [cell: string, value: number | null][] = [
    ['spread', shares && spread(shares)],
    ['highest-year', shares && Math.max(...shares)],
    ['lowest-year', shares && Math.min(...shares)],
    ['follows-last', shares && !flat ? irregularityOf(shares, 0).followsLast : null],
    ['low-to-high', turns && turns.high - turns.low],
    ['low-at', turns && yearAt(turns.low)],
    ['high-at', turns && yearAt(turns.high)]
  ];
  return cells.map(([cell, value]) => ({
    line: 'swings',
    cell,
    value,
    low: value,
    high: value,
    n: homesByYear.length
  }));
}

/**
 * How far two series rise and fall together, year by year (their correlation): 1 in step, 0 not at
 * all, -1 opposite. Null when either is flat.
 */
export function inStep(one: number[], other: number[]): number | null {
  if (isFlat(one) || isFlat(other)) return null;
  const [a, b] = [one, other].map((series) => {
    const average = mean(series);
    return series.map((v) => v - average);
  });
  const dot = (x: number[], y: number[]) => x.reduce((sum, v, i) => sum + v * y[i], 0);
  return dot(a, b) / Math.sqrt(dot(a, a) * dot(b, b));
}

export interface SwingRow {
  cell: string;
  /** The figure of the Census count. */
  census: number | null;
  /** The runs that have a value, of `runs`. */
  runsWithValue: number;
  runs: number;
  middle: number | null;
  low80: number | null;
  high80: number | null;
  /** Null when the Census has no value, or under half the runs do. */
  inside: boolean | null;
}

const valuesOf = (series: number[], census: number[]): [cell: string, value: number | null][] => [
  ...swingsOf(series).map((r): [string, number | null] => [r.cell, r.value]),
  ['with-census', inStep(series, census)]
];

/** The swings of the Census count beside those of runs, each a series of homes by year. */
export function swingsBeside(census: number[], runs: number[][]): SwingRow[] {
  const got = runs.map((series) => new Map(valuesOf(series, census)));
  return valuesOf(census, census).map(([cell, value]) => {
    const values = got.flatMap((run) => run.get(cell) ?? []).sort((a, b) => a - b);
    const [low80, middle, high80] =
      values.length > 0
        ? [0.1, 0.5, 0.9].map((share) => quantile(values, share))
        : [null, null, null];
    const judged = value !== null && values.length > 0 && values.length * 2 >= runs.length;
    return {
      cell,
      census: value,
      runsWithValue: values.length,
      runs: runs.length,
      middle,
      low80,
      high80,
      inside: judged ? value >= low80! && value <= high80! : null
    };
  });
}
