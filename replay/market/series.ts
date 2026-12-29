import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { refuseDuringRun } from '../lib/during-run';
import { readData } from '../lib/files';
import type { JobGroup } from './space';

/**
 * The recorded market: one value a series and period, as published (not deflated). The committed
 * rows are in replay/data/market/; the construction cost is made when it is read, from the index in
 * pipeline/enrichment/market.json, of which no value is copied here.
 */

export type SeriesId =
  | 'asking-rent'
  | 'tenants-rent'
  | 'prices'
  | 'home-price-county'
  | 'home-price-metro'
  | 'ten-year-rate'
  | 'construction-cost'
  | 'jobs'
  | 'household-income'
  | 'office-vacancy'
  | 'office-rent'
  | 'homes-vacant'
  | 'homes-for-rent'
  | 'rental-vacancy-metro'
  | 'home-sales'
  | 'home-sale-value'
  | 'hotel-occupancy'
  | 'hotel-rate'
  | 'shop-vacancy'
  // The city's own jobs, by the space they use.
  | `city-jobs:${JobGroup}`
  // With the county's five digits.
  | `${'homes-permitted' | 'county-jobs' | 'county-home-price'}:${string}`;

/** `period`: '2004', '2004-Q4' or '2004-12'. */
export interface SeriesPoint {
  series: SeriesId;
  period: string;
  value: number;
  mark: 'recorded' | 'filled' | 'extended';
  source: string;
  note?: string;
}

/** The other eight Bay Area counties. */
export const OTHER_COUNTIES: Record<string, string> = {
  '06001': 'Alameda',
  '06013': 'Contra Costa',
  '06041': 'Marin',
  '06055': 'Napa',
  '06081': 'San Mateo',
  '06085': 'Santa Clara',
  '06095': 'Solano',
  '06097': 'Sonoma'
};

export const FOLDER = 'replay/data/market';
export const COST_INDEX_PATH = 'pipeline/enrichment/market.json';

/** A year of the national price of a new house, divided by the area's consumer prices. */
export interface NationalCost {
  year: number;
  real: number;
}

export function costIndexValues(repoRoot: string): Record<string, number> {
  refuseDuringRun(COST_INDEX_PATH);
  const file = JSON.parse(readFileSync(join(repoRoot, COST_INDEX_PATH), 'utf8')) as {
    costIndex: { values: Record<string, number> };
  };
  return file.costIndex.values;
}

/**
 * The cost index in its recorded years; before the first and after the last, that year's value
 * moved as the real national index moved.
 */
export function costPoints(
  values: Record<string, number>,
  national: NationalCost[]
): SeriesPoint[] {
  const years = Object.keys(values).map(Number);
  const first = Math.min(...years);
  const last = Math.max(...years);
  const real = new Map(national.map((n) => [n.year, n.real]));
  const recorded: SeriesPoint[] = years.map((year) => ({
    series: 'construction-cost',
    period: String(year),
    value: values[year],
    mark: 'recorded',
    source: COST_INDEX_PATH
  }));
  const extended: SeriesPoint[] = national
    .filter(({ year }) => year < first || year > last)
    .map(({ year, real: then }) => {
      const joinYear = year < first ? first : last;
      const joined = real.get(joinYear);
      if (joined === undefined) throw new Error(`no national cost index for ${joinYear}`);
      return {
        series: 'construction-cost',
        period: String(year),
        value: (values[joinYear] * then) / joined,
        mark: 'extended',
        source: 'replay-census-house-cost',
        note: `${joinYear}'s value, moved as the Census price of a new house in constant dollars`
      };
    });
  return [...recorded, ...extended].sort((a, b) => (a.period < b.period ? -1 : 1));
}

const order = (a: SeriesPoint, b: SeriesPoint): number => {
  const [x, y] = [`${a.series} ${a.period}`, `${b.series} ${b.period}`];
  return x < y ? -1 : x > y ? 1 : 0;
};

/** Every series, sorted by series and period. */
export function readSeries(repoRoot: string): SeriesPoint[] {
  const dir = join(repoRoot, FOLDER);
  return [
    ...readData<SeriesPoint>(dir, 'series'),
    ...costPoints(costIndexValues(repoRoot), readData<NationalCost>(dir, 'national-cost'))
  ].sort(order);
}

/** Homes permitted in the city by year, 1980 on, in its own file: a result, never a condition. */
export function readCityPermits(repoRoot: string): { year: number; homes: number }[] {
  return readData<{ year: number; homes: number }>(join(repoRoot, FOLDER), 'city-permits').sort(
    (a, b) => a.year - b.year
  );
}
