import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { refuseDuringRun } from '../lib/during-run';
import type { SeriesPoint } from './series';

/**
 * The city's office vacancy and asking rent at each year's end, read by hand from published
 * reports. No one series covers 1990 to 2025, so they are joined: a year comes from the newest
 * series that has it, and an older one is moved to the level of the next on the years they share.
 * Rent has one series that vacancy has not: the Downtown rents the City prints from the broker.
 */

export const OFFICE_PATH = 'replay/hand/office-market.json';

/** Oldest first. */
const SERIES = [
  'planning',
  'grubb-ellis',
  'downtown-plan',
  'cushman-wakefield-downtown',
  'cushman-wakefield'
] as const;
export type OfficeSeries = (typeof SERIES)[number];

/**
 * A year-end reading of the whole city: vacancy in percent, or asking rent in dollars of the day a
 * square foot a year.
 */
export interface OfficeReading {
  year: number;
  measure: 'vacancy' | 'rent';
  value: number;
  /** The second reading. */
  second: number;
  reading: 'printed' | 'chart';
  series: OfficeSeries;
  /** A source id. */
  source: string;
  file: string;
  page: string;
  /** The buildings and the rent it covers. */
  definition: string;
  note?: string;
}

export type OfficePoint = Omit<SeriesPoint, 'series'> & {
  series: 'office-vacancy' | 'office-rent';
};

/** What a row may say; a misspelled one would let an older series stand in for its year. */
const KNOWN = {
  series: SERIES,
  measure: ['vacancy', 'rent'],
  reading: ['printed', 'chart']
} as const;

export function readOffice(repoRoot: string): OfficeReading[] {
  refuseDuringRun(OFFICE_PATH);
  const rows = JSON.parse(readFileSync(join(repoRoot, OFFICE_PATH), 'utf8')) as OfficeReading[];
  rows.forEach((row, i) => {
    for (const key of ['series', 'measure', 'reading'] as const) {
      if (!(KNOWN[key] as readonly string[]).includes(row[key])) {
        throw new Error(`${OFFICE_PATH} row ${i + 1} (${row.year}): unknown ${key} '${row[key]}'`);
      }
    }
  });
  return rows;
}

/** The years every measure must have; a later reading may go past the last. */
const FIRST_YEAR = 1990;
const LAST_YEAR = 2025;

/** What takes an older series to a newer one's level: points added, or a factor. */
interface Join {
  by: number;
  years: number[];
}

/** Vacancy moves by the mean difference of the shared years, rent by the geometric mean ratio. */
function joinOf(
  measure: OfficeReading['measure'],
  older: Map<number, OfficeReading>,
  newer: Map<number, OfficeReading>
): Join {
  const years = [...older.keys()].filter((year) => newer.has(year));
  const mean = (of: (year: number) => number) =>
    years.reduce((sum, year) => sum + of(year), 0) / years.length;
  const by =
    measure === 'vacancy'
      ? mean((year) => newer.get(year)!.value - older.get(year)!.value)
      : Math.exp(mean((year) => Math.log(newer.get(year)!.value / older.get(year)!.value)));
  return { by, years };
}

const listed = (years: number[]): string =>
  years.length < 2 ? String(years[0]) : `${years.slice(0, -1).join(', ')} and ${years.at(-1)}`;

function measurePoints(
  readings: OfficeReading[],
  measure: OfficeReading['measure']
): OfficePoint[] {
  const series = `office-${measure}` as const;
  // A series with nothing of this measure is no link in its chain.
  const names = SERIES.filter((name) =>
    readings.some((r) => r.series === name && r.measure === measure)
  );
  const held = names.map((name) => {
    const years = new Map<number, OfficeReading>();
    for (const reading of readings) {
      if (reading.series !== name || reading.measure !== measure) continue;
      if (years.has(reading.year)) {
        throw new Error(`${series}: two values of ${reading.year} from ${name}`);
      }
      years.set(reading.year, reading);
    }
    return years;
  });
  const all = held.flatMap((years) => [...years.keys()]);
  const points: OfficePoint[] = [];
  for (let year = FIRST_YEAR; year <= Math.max(LAST_YEAR, ...all); year++) {
    const at = held.findLastIndex((years) => years.has(year));
    if (at < 0) throw new Error(`${series}: no ${year}`);
    const reading = held[at].get(year)!;
    // An older series takes the moves of every join after it.
    const joins = held.slice(at + 1).map((newer, i) => {
      const join = joinOf(measure, held[at + i], newer);
      if (!join.years.length) {
        throw new Error(`${series}: ${names[at + i]} and ${names[at + i + 1]} share no year`);
      }
      return join;
    });
    const by =
      measure === 'vacancy'
        ? joins.reduce((sum, join) => sum + join.by, 0)
        : joins.reduce((factor, join) => factor * join.by, 1);
    const from = `${reading.series}${reading.reading === 'chart' ? ', read off a chart' : ''}`;
    const moved =
      measure === 'vacancy'
        ? `${by < 0 ? 'minus' : 'plus'} ${Math.abs(by).toFixed(2)}`
        : `times ${by.toFixed(3)}`;
    const note = joins.length
      ? `${from}; ${moved}, joined on ${listed(joins.flatMap((join) => join.years))}`
      : reading.reading === 'chart'
        ? from
        : undefined;
    points.push({
      series,
      period: String(year),
      value: measure === 'vacancy' ? reading.value + by : reading.value * by,
      mark: joins.length ? 'extended' : 'recorded',
      source: reading.source,
      ...(note && { note })
    });
  }
  return points;
}

/** Every year from 1990 to at least 2025 once: the newest series that has it, older ones moved to its level. */
export function officePoints(readings: OfficeReading[]): OfficePoint[] {
  return [...measurePoints(readings, 'vacancy'), ...measurePoints(readings, 'rent')];
}

/** A month of the City's scorecard. Its `actual` is a share, not a percent. */
export interface ScorecardRow {
  calendar_month: string;
  actual: string;
}

/**
 * Office vacancy, in percent, at each year's end that the last series and the City's scorecard both
 * have, by year. Throws on a year end with no number.
 */
export function scorecardYears(
  points: Pick<SeriesPoint, 'series' | 'period' | 'value' | 'mark'>[],
  rows: ScorecardRow[]
): { year: number; ours: number; city: number }[] {
  return rows
    .flatMap(({ calendar_month, actual }) => {
      if (calendar_month.slice(5, 7) !== '12') return [];
      const year = calendar_month.slice(0, 4);
      const city = actual.trim() ? Number(actual) * 100 : NaN;
      if (!Number.isFinite(city)) {
        throw new Error(`office-vacancy ${year}: the City's '${actual}' is not a number`);
      }
      const point = points.find(
        (p) => p.series === 'office-vacancy' && p.period === year && p.mark === 'recorded'
      );
      return point ? [{ year: Number(year), ours: point.value, city }] : [];
    })
    .sort((a, b) => a.year - b.year);
}

/** How far, in points, the City's own figure may lie from the last series at a year's end. */
const SCORECARD_GAP = 5;

/**
 * Throws, naming the year, where the last series and the City's scorecard are over 5 points apart
 * at a year's end.
 */
export function checkScorecard(points: OfficePoint[], rows: ScorecardRow[]): void {
  for (const { year, ours, city } of scorecardYears(points, rows)) {
    if (Math.abs(ours - city) > SCORECARD_GAP) {
      throw new Error(
        `office-vacancy ${year}: ${ours} here, ${city.toFixed(1)} in the City's scorecard`
      );
    }
  }
}
