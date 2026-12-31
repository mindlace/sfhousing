/** A guess of the pace alone: each year from the year before and the change in home price. */

import { monthAt, yearOf } from '../lib/days';
import type { Conditions, Known, Market, Month, Reading } from '../lib/form';
import { seeded } from '../lib/random';
import { allLines } from '../measures';
import { IRREGULARITY_CELLS, irregularityOf } from '../measures/irregularity';
import type { Runs } from '../score/score';
import { cellSetter, yearDraws } from './years';

/** The square root of a year's pace from last year's and the change in home price. */
export interface PaceFit {
  line: string;
  constant: number;
  lastYear: number;
  priceChange: number;
  /** What the fit misses of each year fitted, in year order, in square roots. */
  errors: number[];
}

export interface Point {
  year: number;
  value: number;
}

interface Row {
  year: number;
  last: number;
  /** What the market gives for the year: a change in price, or for work space the vacancy. */
  condition: number;
  root: number;
}

/** The years that have a value, a value the year before and a condition. */
function rowsOf(series: Point[], conditions: Map<number, number>): Row[] {
  const values = new Map(series.map((p) => [p.year, p.value]));
  return [...series]
    .sort((a, b) => a.year - b.year)
    .flatMap(({ year, value }) => {
      const last = values.get(year - 1);
      const condition = conditions.get(year);
      return last === undefined || condition === undefined
        ? []
        : { year, last: Math.sqrt(last), condition, root: Math.sqrt(value) };
    });
}

/** Two terms and the constant need more years than themselves. */
const LEAST_YEARS = 4;
/** Below this share of their product, the two terms move as one. */
const ONE = 1e-12;

const mean = (values: number[]): number => values.reduce((a, b) => a + b, 0) / values.length;
const dot = (a: number[], b: number[]): number => a.reduce((sum, x, i) => sum + x * b[i], 0);

/** Least squares by the normal equations, each term taken from its mean. */
function fit(rows: Row[], line: string): PaceFit {
  if (rows.length < LEAST_YEARS) {
    throw new Error(`${line}: ${rows.length} years are too few to fit`);
  }
  if (rows.every((r) => r.condition === rows[0].condition)) {
    throw new Error(`${line}: what the market gives does not vary`);
  }
  const terms = (['last', 'condition', 'root'] as const).map((key) => {
    const values = rows.map((r) => r[key]);
    const middle = mean(values);
    return { middle, apart: values.map((v) => v - middle) };
  });
  const [x, z, y] = terms;
  const [xx, zz, xz] = [dot(x.apart, x.apart), dot(z.apart, z.apart), dot(x.apart, z.apart)];
  const [xy, zy] = [dot(x.apart, y.apart), dot(z.apart, y.apart)];
  const determinant = xx * zz - xz * xz;
  if (!(determinant > ONE * xx * zz)) {
    throw new Error(`${line}: last year's pace does not vary apart from the market`);
  }
  const lastYear = (xy * zz - zy * xz) / determinant;
  const ofCondition = (zy * xx - xy * xz) / determinant;
  const constant = y.middle - lastYear * x.middle - ofCondition * z.middle;
  const errors = rows.map((r) => r.root - constant - lastYear * r.last - ofCondition * r.condition);
  return { line, constant, lastYear, priceChange: ofCondition, errors };
}

export function fitPace(
  series: Point[],
  conditions: Map<number, number>,
  line = 'a series'
): PaceFit {
  return fit(rowsOf(series, conditions), line);
}

const STRETCH = 5;

/**
 * The fit again with each stretch of five years left out, the stretches counted from the series'
 * first year and the last taking the years over. A year left out is not fitted; it is still the
 * year before the next.
 */
export function steadiness(
  series: Point[],
  conditions: Map<number, number>,
  line = 'a series'
): PaceFit[] {
  const rows = rowsOf(series, conditions);
  const years = series.map((p) => p.year);
  const first = Math.min(...years);
  const count = Math.floor((Math.max(...years) - first + 1) / STRETCH);
  return Array.from({ length: count }, (_, i) => {
    const from = first + i * STRETCH;
    const to = i === count - 1 ? Infinity : from + STRETCH - 1;
    return fit(
      rows.filter((r) => r.year < from || r.year > to),
      line
    );
  });
}

const NOTHING_BUILT = { homesAuthorised: 0, homesCompleted: 0, homesRemoved: 0 };

/**
 * What each January from `from` to `until` sees of a condition, by year. The market is asked every
 * month from the first of these. One that sees none is an error from the year `needed` on, and is
 * left out before it.
 */
export function januaries(
  market: Market,
  from: number,
  until: number,
  name: string,
  read: (conditions: Conditions) => Known | null | undefined,
  needed = from
): Map<number, number> {
  const seen = new Map<number, number>();
  for (let at: Month = `${from}-01`; at <= `${until}-01`; at = monthAt(at, 1)) {
    const conditions = market.month(at, NOTHING_BUILT);
    if (!at.endsWith('-01')) continue;
    const known = read(conditions);
    if (known) seen.set(yearOf(at), known.value);
    else if (yearOf(at) >= needed) throw new Error(`no ${name} is known in ${at}`);
  }
  return seen;
}

/**
 * The Januaries that a fit of these points and a run from `first` to `last` read: from the one
 * before the first year of either, the first of the points having no year before it to fit from.
 */
export function yearsRead(points: Point[], first: number, last: number) {
  const held = points.map((p) => p.year);
  return { from: Math.min(first, Math.min(...held) + 1) - 1, until: Math.max(last, ...held) };
}

/**
 * The price changes a fit of these series and a run from `first` to `last` need: the county home
 * price, in constant dollars, a year's January sees over the one the January before saw, less 1.
 */
function priceChanges(
  series: Map<string, Point[]>,
  market: Market,
  first: number,
  last: number
): Map<number, number> {
  const { from, until } = yearsRead([...series.values()].flat(), first, last);
  const prices = januaries(market, from, until, 'county home price', (c) => c.homePriceCounty);
  return new Map(
    [...prices]
      .filter(([year]) => year > from)
      .map(([year, price]) => [year, price / prices.get(year - 1)! - 1])
  );
}

/**
 * Each pace line's terms as the guess fits them, and fitted again with years left out. `first`,
 * `years` and `market` as for `paceModelGuess`.
 */
export function paceModelTerms(
  record: Reading[],
  market: Market,
  first: Month,
  years: number
): { fit: PaceFit; without: PaceFit[] }[] {
  const series = paceSeries(record);
  const start = yearOf(first);
  const change = priceChanges(series, market, start, start + years - 1);
  return [...series].map(([line, points]) => ({
    fit: fitPace(points, change, line),
    without: steadiness(points, change, line)
  }));
}

const STEPS = ['authorised', 'completed'] as const;
/** The variance ratio needs the sizes of buildings, which the model does not have. */
export const SERIES_CELLS = IRREGULARITY_CELLS.filter(([cell]) => cell !== 'variance-ratio');

/** Each pace line's values by year, of the readings that have one. */
function paceSeries(readings: Reading[]): Map<string, Point[]> {
  const pace = new Set(allLines().flatMap((l) => (l.family === 'pace' ? l.id : [])));
  const series = new Map<string, Point[]>();
  for (const { line, cell, value } of readings) {
    if (!pace.has(line) || value === null) continue;
    if (!series.has(line)) series.set(line, []);
    series.get(line)!.push({ year: Number(cell), value });
  }
  return series;
}

/**
 * Fits each pace line on `record` and runs it on from `before`, the readings of the year before
 * `first`; a line with none there starts at its own first year and gives the years after. A run
 * draws one past year's errors for all lines together each year. `market` is one not yet asked,
 * starting in the January before the year of `first`, or before the second year of the record if
 * that is earlier.
 */
export function paceModelGuess(
  record: Reading[],
  before: Reading[],
  market: Market,
  first: Month,
  years: number,
  seeds: number[]
): Runs {
  const start = yearOf(first);
  const targets = Array.from({ length: years }, (_, i) => start + i);
  const series = paceSeries(record);
  const change = priceChanges(series, market, start, targets.at(-1)!);
  const starts = paceSeries(before.filter((r) => Number(r.cell) === start - 1));
  if (starts.size === 0) throw new Error(`no pace of ${start - 1} to start from`);
  const lines = [...series].map(([line, points]) => {
    const rows = rowsOf(points, change);
    const from = starts.get(line)?.[0] ?? [...points].sort((a, b) => a.year - b.year)[0];
    return { line, from, fit: fit(rows, line), own: rows.map((r) => r.year) };
  });
  const pool = [...new Set(lines.flatMap((l) => l.own))].sort((a, b) => a - b);

  const cells: Runs['cells'] = new Map();
  const set = cellSetter(cells, seeds.length);
  seeds.forEach((seed, run) => {
    const drawnOf = yearDraws(targets, pool, seeded(seed));
    const got = new Map<string, number[]>();
    for (const { line, from, fit: terms, own } of lines) {
      let value = from.value;
      const values: number[] = [];
      for (const year of targets) {
        if (year <= from.year) continue;
        const root =
          terms.constant +
          terms.lastYear * Math.sqrt(value) +
          terms.priceChange * change.get(year)! +
          terms.errors[own.indexOf(drawnOf(year, own))];
        value = Math.max(0, root) ** 2;
        values.push(value);
        set(line, String(year), run, value);
      }
      got.set(line, values);
    }
    for (const step of STEPS) {
      const values = got.get(`pace/homes-${step}`);
      if (!values) continue;
      const read = irregularityOf(values, 0);
      for (const [cell, key] of SERIES_CELLS)
        set(`irregularity/homes-${step}`, cell, run, read[key]);
    }
  });
  return { id: 'pace-model', cells, cannotSay: [] };
}
