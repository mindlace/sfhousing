import { strFromU8, unzipSync } from 'fflate';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { refuseDuringRun } from '../lib/during-run';
import { lockedEntry, lockedFile } from '../lib/sources';
import { readHomeSales, type HomeSales } from '../sales/by-year';
import { readHotelsAndShops, shortPoints } from './hotels-and-shops';
import { checkScorecard, officePoints, readOffice, type ScorecardRow } from './office';
import { OTHER_COUNTIES, type NationalCost, type SeriesId, type SeriesPoint } from './series';
import { csvFields, JOB_GROUPS, jobsBySpace } from './space';
import { metroVacancy, sequenceYear, tableYear, type VacantHomes } from './vacant-homes';
import { sheetRows } from './xlsx';

/**
 * Reads each locked source, the hand files and the committed sales into points. A period its agency
 * has not published is absent; only the asking rent is filled.
 */

export const HAND_PATH = 'replay/hand/asking-rent.json';
export const LAST_YEAR = 2025;
/** The BLS series start a year before the others, so that 1980 has a year before it. */
const FIRST_BLS_YEAR = 1979;
const FIRST_YEAR = 1980;
/** The metro division of San Francisco. */
const METRO = '41884';
/** The city's county. */
const CITY_COUNTY = '06075';

export interface Point {
  period: string;
  value: number;
  note?: string;
}

/** A row of the hand file: the advertised rent of two bedrooms, in the dollars of the day. */
export interface AskingRent {
  year: number;
  dollars: number;
  reading: 'january' | 'year';
  source: string;
  table: string;
  series: string;
  note?: string;
}

/** A field as a number: an empty, absent or unreadable one stops the build. */
function numberOf(field: string | null | undefined, where: string): number {
  const value = field === null || field === undefined || !field.trim() ? NaN : Number(field);
  if (!Number.isFinite(value)) throw new Error(`${where}: '${field ?? ''}' is not a number`);
  return value;
}

/** The BLS responses of one series: each year's value and each published month's. */
export function blsPoints(responses: string[]): Point[] {
  const years = new Map<string, { annual?: number; months: Map<string, number> }>();
  for (const response of responses) {
    const { Results } = JSON.parse(response) as {
      Results: { series: { data: { year: string; period: string; value: string }[] }[] };
    };
    for (const row of Results.series[0].data) {
      // '-' marks a period the agency has not published.
      if (row.value === '-') continue;
      const value = numberOf(row.value, `BLS ${row.year} ${row.period}`);
      const held = years.get(row.year) ?? { months: new Map<string, number>() };
      years.set(row.year, held);
      if (row.period === 'M13') held.annual = value;
      else held.months.set(row.period.slice(1), value);
    }
  }
  return [...years.keys()].sort().flatMap((year) => {
    const { annual, months } = years.get(year)!;
    const values = [...months.values()];
    const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
    const whole: Point =
      annual === undefined
        ? { period: year, value: mean, note: 'mean of the published months' }
        : { period: year, value: annual };
    const monthly = [...months.keys()]
      .sort()
      .map((month) => ({ period: `${year}-${month}`, value: months.get(month)! }));
    return [whole, ...monthly];
  });
}

/** Homes permitted in the city, in a place file of any year: the units of the four groups. */
export function cityHomes(text: string): number {
  const found = text
    .split('\n')
    .map((line) => line.split(',').map((field) => field.trim()))
    .flatMap((fields) => {
      const name = fields.findIndex((f) => /^san francisco\b/i.test(f));
      // Some years write the state '6', others '06'.
      return Number(fields[1]) === 6 && name >= 0 ? [{ fields, name }] : [];
    });
  if (found.length !== 1) throw new Error(`${found.length} rows of San Francisco in a place file`);
  const [{ fields, name }] = found;
  // After the name, buildings, homes and value of each group.
  return [2, 5, 8, 11].reduce(
    (sum, at) => sum + numberOf(fields[name + at], 'homes of San Francisco'),
    0
  );
}

/** Homes permitted in a county, in a county file; null when it has no row. */
export function countyHomes(text: string, fips: string): number | null {
  for (const line of text.split('\n')) {
    const fields = line.split(',').map((field) => field.trim());
    if (
      Number(fields[1]) === Number(fips.slice(0, 2)) &&
      Number(fields[2]) === Number(fips.slice(2))
    ) {
      return [7, 10, 13, 16].reduce(
        (sum, at) => sum + numberOf(fields[at], `homes of county ${fips}`),
        0
      );
    }
  }
  return null;
}

/** San Francisco's median household income: the 19th number after its state and county. */
export function medianIncome(text: string): number {
  const row = text.split('\n').find((line) => /^\s*0?6\s+0?75\s/.test(line));
  const median = Number(row?.trim().split(/\s+/)[20]);
  if (!Number.isFinite(median)) throw new Error('no median income of state 06, county 75');
  return median;
}

/** The fixed (Laspeyres) index by month, from the rows of the Census sheet. */
export function costMonths(rows: (string | null)[][]): Point[] {
  const column = rows
    .flatMap((row) => row.map((cell, at) => (cell?.trim().startsWith('Laspeyres') ? at : -1)))
    .find((at) => at >= 0);
  if (column === undefined) throw new Error('the cost index sheet has no column Laspeyres');
  return rows.flatMap((row) => {
    // A row of the table starts with a day number.
    const day = row[0];
    if (!day || !/^\d{5}$/.test(day)) return [];
    const period = new Date(Date.UTC(1899, 11, 30) + Number(day) * 86_400_000)
      .toISOString()
      .slice(0, 7);
    return [{ period, value: numberOf(row[column], `cost index ${period}`) }];
  });
}

/** An area's quarters in the metro file; '-' is no value. */
export function metroPrices(csv: string, area: string): Point[] {
  return csv.split('\n').flatMap((line) => {
    const match = /^(?:"[^"]*"|[^,]*),(\d+),(\d{4}),([1-4]),([^,]*),/.exec(line);
    if (!match || match[1] !== area || match[4] === '-') return [];
    const period = `${match[2]}-Q${match[3]}`;
    return [{ period, value: numberOf(match[4], `metro price ${period}`) }];
  });
}

/** A county's years in the rows of the FHFA county sheet; '.' is no value. */
export function countyPrices(rows: (string | null)[][], fips: string): Point[] {
  const head = rows.findIndex((row) => row.includes('FIPS code'));
  const column = (name: string): number => {
    const at = rows[head]?.indexOf(name) ?? -1;
    if (at < 0) throw new Error(`the county price sheet has no column ${name}`);
    return at;
  };
  const [code, year, index] = [column('FIPS code'), column('Year'), column('HPI')];
  return rows
    .slice(head + 1)
    .filter((row) => row[code] === fips && row[index] !== '.')
    .map((row) => ({
      period: String(numberOf(row[year], `price year of county ${fips}`)),
      value: numberOf(row[index], `county price ${fips} ${row[year]}`)
    }));
}

/** The months of the Federal Reserve's file, under its heading rows. */
export function monthlyRates(csv: string): Point[] {
  return csv.split('\n').flatMap((line) => {
    // 'ND' marks a month with no data.
    const match = /^(\d{4}-\d{2}),(.*)$/.exec(line.trim());
    if (!match || match[2].trim() === 'ND') return [];
    return [{ period: match[1], value: numberOf(match[2], `ten-year rate ${match[1]}`) }];
  });
}

/** Each county's yearly jobs, all ownerships and all industries, from a zip of the year. */
export function qcewJobs(zip: Buffer, counties: string[]): Record<string, number> {
  const codeOf = (name: string): string | undefined =>
    counties.find((fips) => name.slice(name.lastIndexOf('/') + 1).includes(` ${fips} `));
  const held = unzipSync(zip, { filter: (file) => codeOf(file.name) !== undefined });
  const jobs: Record<string, number> = {};
  for (const [name, bytes] of Object.entries(held)) {
    const [head, ...lines] = strFromU8(bytes).split('\n');
    const columns = csvFields(head.trim());
    const at = (column: string) => columns.indexOf(column);
    const total = lines
      .map((line) => csvFields(line.trim()))
      .find((row) => row[at('own_code')] === '0' && row[at('industry_code')] === '10');
    const value = Number(total?.[at('annual_avg_emplvl')]);
    if (value > 0) jobs[codeOf(name)!] = value;
  }
  const missing = counties.filter((fips) => !(fips in jobs));
  if (missing.length > 0) throw new Error(`no jobs of county ${missing.join(', ')}`);
  return jobs;
}

/** Homes sold and the middle value of a year; a year in which none was valued has no middle one. */
export function salePoints(rows: HomeSales[]): { sales: Point[]; middle: Point[] } {
  const last = Math.max(...rows.map((row) => row.year));
  const pointOf = (year: number, value: number): Point => ({
    period: String(year),
    value,
    ...(year === last && { note: 'the last roll: a later one may add sales' })
  });
  return {
    sales: rows.map((row) => pointOf(row.year, row.sales)),
    middle: rows.flatMap((row) =>
      row.middleValue === null ? [] : [pointOf(row.year, row.middleValue)]
    )
  };
}

/** The city's homes by year of the Census survey: files of sequences to 2019, tables from 2021. */
function cityVacantHomes(repoRoot: string): ({ year: number } & VacantHomes)[] {
  const id = 'replay-acs-vacant-homes';
  const { files } = lockedEntry(repoRoot, id);
  const file = (name: string): Buffer => lockedFile(repoRoot, id, name);
  return [...new Set(files.map((f) => yearIn(f.name)))].map((year) => {
    const homes = files.some((f) => f.name === `acs-${year}.zip`)
      ? sequenceYear(
          file(`acs-${year}.zip`),
          file(`acs-${year}-places.txt`).toString('latin1'),
          CITY_COUNTY
        )
      : tableYear(
          file(`acs-${year}-b25002.dat`).toString('utf8'),
          file(`acs-${year}-b25004.dat`).toString('utf8'),
          CITY_COUNTY
        );
    return { year, ...homes };
  });
}

/** The metro survey's sheets, which share no year: to 2004, to 2014, and from 2015. */
const METRO_SHEETS = ['ann25t_6b.xlsx', 'ann25t_6a.xlsx', 'ann25t_6.xlsx'];

/** The City's own office vacancy, by month from 2017. */
export function readScorecard(repoRoot: string): ScorecardRow[] {
  const id = 'replay-office-scorecard';
  return lockedEntry(repoRoot, id).files.flatMap(
    (file) => JSON.parse(lockedFile(repoRoot, id, file.name).toString('utf8')) as ScorecardRow[]
  );
}

export function rentPoints(row: AskingRent): SeriesPoint[] {
  return [
    {
      series: 'asking-rent',
      period: row.reading === 'january' ? `${row.year}-01` : String(row.year),
      value: row.dollars,
      mark: 'recorded',
      source: row.source,
      ...(row.note === undefined ? {} : { note: row.note })
    }
  ];
}

/**
 * The hand file's rents as points, a change of source noted, and each year between two of them
 * filled: the tenants' rent index's shape from the earlier, with a share of the ratio by which the
 * later differs from it that grows evenly over the gap.
 */
export function fillAskingRent(rows: AskingRent[], index: Map<number, number>): SeriesPoint[] {
  const sorted = [...rows].sort((a, b) => a.year - b.year);
  return sorted.flatMap((row, i) => {
    const before = sorted[i - 1];
    const [point] = rentPoints(row);
    if (!before) return [point];
    if (before.series !== row.series) {
      const change = `source changes: ${before.series} to ${row.series}`;
      point.note = point.note ? `${change}; ${point.note}` : change;
    }
    const years = row.year - before.year;
    const shape = (year: number): number => {
      const [from, to] = [index.get(before.year), index.get(year)];
      if (from === undefined || to === undefined) {
        throw new Error(`no tenants' rent index to fill ${year}`);
      }
      return (before.dollars * to) / from;
    };
    const filled = Array.from({ length: years - 1 }, (_, n): SeriesPoint => {
      const year = before.year + n + 1;
      return {
        series: 'asking-rent',
        period: String(year),
        value: shape(year) * (row.dollars / shape(row.year)) ** ((n + 1) / years),
        mark: 'filled',
        source: 'replay-bls-tenants-rent',
        note: `filled between ${before.year} and ${row.year}`
      };
    });
    return [...filled, point];
  });
}

export function readAskingRent(repoRoot: string): AskingRent[] {
  refuseDuringRun(HAND_PATH);
  return JSON.parse(readFileSync(join(repoRoot, HAND_PATH), 'utf8')) as AskingRent[];
}

/** The locked sources read here; the hand files name those they were read from. */
export const SOURCE_IDS = [
  'replay-bls-prices',
  'replay-bls-tenants-rent',
  'replay-bls-jobs',
  'replay-fhfa-county',
  'replay-fhfa-metro',
  'replay-h15-ten-year',
  'replay-census-house-cost',
  'replay-saipe',
  'replay-bps-county',
  'replay-bps-place',
  'census-bps-place-annual',
  'replay-qcew',
  'replay-office-scorecard',
  'replay-acs-vacant-homes',
  'replay-hvs-metro'
];

const yearOfPeriod = (period: string): number => Number(period.slice(0, 4));
const yearIn = (name: string): number => Number(/\d{4}/.exec(name)![0]);

export interface Gathered {
  series: SeriesPoint[];
  cityPermits: { year: number; homes: number }[];
  nationalCost: NationalCost[];
}

const EXPECTED: SeriesId[] = [
  'asking-rent',
  'tenants-rent',
  'prices',
  'home-price-county',
  'home-price-metro',
  'ten-year-rate',
  'jobs',
  'household-income',
  'office-vacancy',
  'office-rent',
  ...JOB_GROUPS.map((group): SeriesId => `city-jobs:${group}`),
  'homes-vacant',
  'homes-for-rent',
  'rental-vacancy-metro',
  'home-sales',
  'home-sale-value',
  'hotel-occupancy',
  'hotel-rate',
  'shop-vacancy',
  ...Object.keys(OTHER_COUNTIES).flatMap((fips): SeriesId[] => [
    `homes-permitted:${fips}`,
    `county-jobs:${fips}`,
    `county-home-price:${fips}`
  ])
];

/** The last year of a series whose source stops before the others. */
const OWN_LAST_YEAR: Partial<Record<SeriesId, number>> = {
  'home-sales': 2024,
  'home-sale-value': 2024,
  'hotel-occupancy': 2018,
  'hotel-rate': 2018,
  'shop-vacancy': 2018
};

/** Years of the city's industrial jobs that are a known fault of the source, kept as it has them. */
const JOBS_FAULTS: Partial<Record<number, string>> = {
  1991: 'the file counts airline jobs in the city for this year'
};

/** Throws, naming it, on a series that is empty or stops before its last year. */
export function requireWhole({ series, cityPermits, nationalCost }: Gathered): void {
  const require = (name: string, years: number[], last = LAST_YEAR): void => {
    if (years.length === 0) throw new Error(`${name}: no value`);
    if (!years.includes(last)) throw new Error(`${name}: stops before ${last}`);
  };
  for (const id of EXPECTED) {
    const years = series.filter((p) => p.series === id).map((p) => yearOfPeriod(p.period));
    require(id, years, OWN_LAST_YEAR[id]);
  }
  require('city permits', cityPermits.map((p) => p.year));
  require('national cost', nationalCost.map((p) => p.year));
}

export function gather(repoRoot: string): Gathered {
  const series: SeriesPoint[] = [];
  const files = (id: string) =>
    lockedEntry(repoRoot, id).files.map((file) => ({
      name: file.name,
      bytes: () => lockedFile(repoRoot, id, file.name)
    }));
  const only = (id: string): Buffer => files(id)[0].bytes();
  const add = (id: SeriesId, source: string, points: Point[], first = FIRST_YEAR): void => {
    for (const { period, value, note } of points) {
      const year = yearOfPeriod(period);
      if (year < first || year > LAST_YEAR) continue;
      series.push({
        series: id,
        period,
        value,
        mark: 'recorded',
        source,
        ...(note === undefined ? {} : { note })
      });
    }
  };

  const bls = (id: string): Point[] => blsPoints(files(id).map((f) => f.bytes().toString('utf8')));
  const prices = bls('replay-bls-prices');
  const tenants = bls('replay-bls-tenants-rent');
  add('prices', 'replay-bls-prices', prices, FIRST_BLS_YEAR);
  add('tenants-rent', 'replay-bls-tenants-rent', tenants, FIRST_BLS_YEAR);
  add('jobs', 'replay-bls-jobs', bls('replay-bls-jobs'));

  const byYear = (points: Point[]): Map<number, number> =>
    new Map(points.filter((p) => p.period.length === 4).map((p) => [Number(p.period), p.value]));
  series.push(...fillAskingRent(readAskingRent(repoRoot), byYear(tenants)));

  const county = sheetRows(only('replay-fhfa-county'));
  const homePrices = (fips: string): Point[] => countyPrices(county, fips);
  add('home-price-county', 'replay-fhfa-county', homePrices(CITY_COUNTY));
  add(
    'home-price-metro',
    'replay-fhfa-metro',
    metroPrices(only('replay-fhfa-metro').toString('utf8'), METRO)
  );
  add(
    'ten-year-rate',
    'replay-h15-ten-year',
    monthlyRates(only('replay-h15-ten-year').toString('utf8'))
  );

  add(
    'household-income',
    'replay-saipe',
    files('replay-saipe').map((f) => ({
      period: String(yearIn(f.name)),
      value: medianIncome(f.bytes().toString('latin1'))
    }))
  );

  const counties = Object.keys(OTHER_COUNTIES);
  const permitFiles = files('replay-bps-county').map((f) => ({
    year: yearIn(f.name),
    text: f.bytes().toString('latin1')
  }));
  const jobFiles = files('replay-qcew').map((f) => {
    const zip = f.bytes();
    return {
      year: yearIn(f.name),
      jobs: qcewJobs(zip, counties),
      city: jobsBySpace(zip, CITY_COUNTY)
    };
  });
  for (const fips of counties) {
    add(
      `homes-permitted:${fips}`,
      'replay-bps-county',
      permitFiles.flatMap(({ year, text }) => {
        const value = countyHomes(text, fips);
        return value === null ? [] : [{ period: String(year), value }];
      })
    );
    add(
      `county-jobs:${fips}`,
      'replay-qcew',
      jobFiles.map(({ year, jobs }) => ({ period: String(year), value: jobs[fips] }))
    );
    add(`county-home-price:${fips}`, 'replay-fhfa-county', homePrices(fips));
  }

  for (const group of JOB_GROUPS) {
    add(
      `city-jobs:${group}`,
      'replay-qcew',
      jobFiles.flatMap(({ year, city }) => {
        const value = city[group];
        if (value === null) return [];
        const note = group === 'industrial' ? JOBS_FAULTS[year] : undefined;
        return [{ period: String(year), value, ...(note && { note }) }];
      })
    );
  }

  const offices = officePoints(readOffice(repoRoot));
  checkScorecard(offices, readScorecard(repoRoot));
  const byHand: SeriesPoint[] = [...offices, ...shortPoints(readHotelsAndShops(repoRoot))];
  series.push(...byHand.filter((p) => yearOfPeriod(p.period) <= LAST_YEAR));

  const vacant = cityVacantHomes(repoRoot);
  const shareOfHomes = (part: 'vacant' | 'forRent'): Point[] =>
    vacant.map((of) => ({ period: String(of.year), value: (of[part] / of.homes) * 100 }));
  add('homes-vacant', 'replay-acs-vacant-homes', shareOfHomes('vacant'));
  add('homes-for-rent', 'replay-acs-vacant-homes', shareOfHomes('forRent'));
  add(
    'rental-vacancy-metro',
    'replay-hvs-metro',
    METRO_SHEETS.flatMap((name) =>
      metroVacancy(sheetRows(lockedFile(repoRoot, 'replay-hvs-metro', name)))
    ).map(({ year, percent }) => ({ period: String(year), value: percent }))
  );

  const { sales, middle } = salePoints(readHomeSales(repoRoot));
  add('home-sales', 'replay-assessor-roll', sales);
  add('home-sale-value', 'replay-assessor-roll', middle);

  const cityPermits = [...files('replay-bps-place'), ...files('census-bps-place-annual')]
    .map((f) => ({ year: yearIn(f.name), homes: cityHomes(f.bytes().toString('latin1')) }))
    .filter(({ year }) => year >= FIRST_YEAR && year <= LAST_YEAR);

  // The national index by year, only for years with all twelve months, less consumer prices.
  const months = costMonths(sheetRows(only('replay-census-house-cost')));
  const consumer = byYear(prices);
  const nationalCost = [...consumer.keys()]
    .filter((year) => year >= FIRST_YEAR && year <= LAST_YEAR)
    .flatMap((year) => {
      const held = months.filter((m) => yearOfPeriod(m.period) === year);
      if (held.length < 12) return [];
      const mean = held.reduce((sum, m) => sum + m.value, 0) / held.length;
      return [{ year, real: mean / consumer.get(year)! }];
    });

  const gathered = { series, cityPermits, nationalCost };
  requireWhole(gathered);
  return gathered;
}
