import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { monthAt } from '../lib/days';
import type { CityTotals, Conditions, Month } from '../lib/form';
import { firstSeen, recordedMarket } from './recorded';
import { OTHER_COUNTIES, readSeries, type SeriesId, type SeriesPoint } from './series';

const points = readSeries(resolve(import.meta.dirname, '../..'));
const none: CityTotals = { homesAuthorised: 0, homesCompleted: 0, homesRemoved: 0 };
const at = (month: Month, held = points): Conditions =>
  recordedMarket(held, month).month(month, none);
const published = (series: SeriesId, period: string): number =>
  points.find((p) => p.series === series && p.period === period)!.value;
/** The year's average consumer prices, or one month's. */
const prices = (period: number | string): number => published('prices', String(period));
const months = (from: Month, to: Month): Month[] => {
  const list: Month[] = [];
  for (let i = 0; monthAt(from, i) <= to; i++) list.push(monthAt(from, i));
  return list;
};
const CITYWIDE = [
  'askingRent',
  'tenantsRent',
  'homePriceCounty',
  'homePriceMetro',
  'tenYearRate',
  'inflation',
  'constructionCost',
  'jobs',
  'householdIncome',
  'officeRent',
  'officeVacancy',
  'rentalVacancyMetro'
] as const;
const OFFICES: readonly string[] = ['officeRent', 'officeVacancy'];
const JOB_GROUPS = [
  'office',
  'retail',
  'hotel',
  'industrial',
  'medical',
  'institutional',
  'government',
  'unplaced'
] as const;
const point = (
  series: SeriesId,
  period: string,
  value: number,
  mark: SeriesPoint['mark'] = 'recorded'
): SeriesPoint => ({ series, period, value, mark, source: 'test' });

describe('when a period is first seen', () => {
  it('is the month after it ends', () => {
    expect(firstSeen('2004')).toBe('2005-01');
    expect(firstSeen('2004-Q4')).toBe('2005-01');
    expect(firstSeen('2004-12')).toBe('2005-01');
    expect(firstSeen('2005-Q1')).toBe('2005-04');
    expect(firstSeen('1990-01')).toBe('1990-02');
  });

  it("shows last year's figure from January and not this year's in December", () => {
    expect(at('2005-01').askingRent!.period).toBe('2004');
    expect(at('2005-12').askingRent!.period).toBe('2004');
    expect(at('2006-01').askingRent!.period).toBe('2005');
  });

  it('shows a quarter the month after it ends', () => {
    expect(at('2005-03').homePriceMetro!.period).toBe('2004-Q4');
    expect(at('2005-04').homePriceMetro!.period).toBe('2005-Q1');
  });

  it('shows a January rent in February of its own year', () => {
    expect(at('1990-01').askingRent!.period).toBe('1989-01');
    expect(at('1990-02').askingRent!.period).toBe('1990-01');
  });

  it('takes the period that ends last, and the finer of two that end together', () => {
    const held = [
      point('prices', '2025', 100),
      point('prices', '2004', 100),
      point('prices', '2004-12', 100),
      point('jobs', '2004', 1),
      point('jobs', '2004-12', 2),
      point('jobs', '2004-11', 3)
    ];
    expect(at('2004-12', held).jobs).toMatchObject({ value: 3, period: '2004-11' });
    expect(at('2005-01', held).jobs).toMatchObject({ value: 2, period: '2004-12' });
  });
});

describe('money in 2025 dollars', () => {
  it('gives rent in 2025 dollars', () => {
    expect(at('2005-01').askingRent!.value).toBeCloseTo(
      (published('asking-rent', '2004') * prices(2025)) / prices(2004),
      6
    );
  });

  it('gives income in 2025 dollars', () => {
    expect(at('2005-01').householdIncome!.value).toBeCloseTo(
      (published('household-income', '2004') * prices(2025)) / prices(2004),
      6
    );
  });

  it('uses the last month published within or before a period', () => {
    expect(points.some((p) => p.series === 'prices' && p.period === '1980-01')).toBe(false);
    expect(at('1980-02').askingRent!.value).toBeCloseTo(
      (published('asking-rent', '1980-01') * prices(2025)) / prices('1979-12'),
      6
    );
    const real = (quarter: string, month: string): number =>
      published('home-price-metro', quarter) / prices(month);
    expect(at('2005-04').homePriceMetro!.value / at('2005-01').homePriceMetro!.value).toBeCloseTo(
      real('2005-Q1', '2005-02') / real('2004-Q4', '2004-12'),
      9
    );
  });

  it('makes the mean of 2025 100 for each index', () => {
    const later = at('2026-01');
    expect(later.homePriceCounty!.value).toBeCloseTo(100, 9);
    expect(later.constructionCost!.value).toBeCloseTo(100, 9);
    for (const fips of Object.keys(OTHER_COUNTIES)) {
      expect(later.counties[fips].homePrice!.value).toBeCloseTo(100, 9);
    }
    const market = recordedMarket(points, '2025-02');
    const seen = months('2025-02', '2026-01').map((month) => market.month(month, none));
    for (const key of ['homePriceMetro', 'tenantsRent'] as const) {
      const of2025 = new Map(seen.map((c) => [c[key]!.period, c[key]!.value]));
      for (const period of of2025.keys()) if (!period.startsWith('2025')) of2025.delete(period);
      const values = [...of2025.values()];
      expect(values.length).toBeGreaterThanOrEqual(4);
      expect(values.reduce((sum, v) => sum + v, 0) / values.length).toBeCloseTo(100, 9);
    }
  });

  it('only scales the construction cost, which is already less inflation', () => {
    expect(at('2005-01').constructionCost!.value).toBeCloseTo(
      (published('construction-cost', '2004') * 100) / published('construction-cost', '2025'),
      9
    );
  });

  it("keeps each point's mark", () => {
    expect(at('2005-01').constructionCost).toMatchObject({ period: '2004', mark: 'extended' });
    expect(at('2006-01').constructionCost).toMatchObject({ period: '2005', mark: 'recorded' });
    const held = [
      point('prices', '2025', 100),
      point('prices', '2004', 50),
      point('prices', '2004-12', 50),
      point('asking-rent', '2004', 1000, 'filled')
    ];
    expect(at('2005-01', held).askingRent).toEqual({ value: 2000, period: '2004', mark: 'filled' });
  });
});

describe('what is beside the money', () => {
  it('gives the rate as published, with inflation beside it', () => {
    const seen = at('2005-01');
    expect(seen.tenYearRate).toEqual({
      value: published('ten-year-rate', '2004-12'),
      period: '2004-12',
      mark: 'recorded'
    });
    expect(seen.inflation!.period).toBe('2004-12');
    expect(seen.inflation!.value).toBeCloseTo((prices('2004-12') / prices('2003-12') - 1) * 100, 9);
  });

  it("takes inflation from years when no month has its year's-before pair", () => {
    const held = [
      point('prices', '2025', 100),
      point('prices', '2003', 40),
      point('prices', '2004', 50),
      point('prices', '2004-12', 50)
    ];
    const { inflation } = at('2005-01', held);
    expect(inflation!.period).toBe('2004');
    expect(inflation!.value).toBeCloseTo(25, 9);
  });

  it('marks inflation by whichever of its two months was not recorded', () => {
    for (const [now, before] of [
      ['filled', 'recorded'],
      ['recorded', 'extended']
    ] as const) {
      const held = [
        point('prices', '2025', 100),
        point('prices', '2004', 50),
        point('prices', '2004-12', 50, now),
        point('prices', '2003-12', 40, before)
      ];
      const mark = now === 'recorded' ? before : now;
      expect(at('2005-01', held).inflation).toMatchObject({ period: '2004-12', mark });
    }
  });

  it('has no asking rent filled from the years around it', () => {
    // A filled year is shaped by the next recorded one, which is not yet published when it is seen.
    const rents = points.filter((p) => p.series === 'asking-rent');
    expect(rents.length).toBeGreaterThan(0);
    expect(rents.filter((p) => p.mark === 'filled')).toEqual([]);
  });

  it('gives the last income there is when a year has none', () => {
    expect(at('1992-01').householdIncome!.period).toBe('1989');
  });

  it('gives jobs in thousands, the counties like the city', () => {
    const seen = at('2005-01');
    expect(seen.jobs!.value).toBe(published('jobs', '2004-12'));
    expect(seen.counties['06001'].jobs!.value).toBeCloseTo(
      published('county-jobs:06001', '2004') / 1000,
      9
    );
    expect(seen.counties['06001'].homesPermitted).toEqual({
      value: published('homes-permitted:06001', '2004'),
      period: '2004',
      mark: 'recorded'
    });
  });

  it("holds the other eight counties and not the city's own permits", () => {
    expect(Object.keys(at('2005-01').counties).sort()).toEqual(Object.keys(OTHER_COUNTIES).sort());
    expect(at('2005-01')).not.toHaveProperty('homesPermitted');
  });

  it('is null for what is not known yet', () => {
    const seen = at('1989-12');
    expect(seen.jobs).toBeNull();
    expect(seen.householdIncome).toBeNull();
    expect(seen.counties['06001'].homesPermitted).toBeNull();
  });
});

describe('offices, jobs by space, vacant homes, sales, hotels and shops', () => {
  it('gives office vacancy as published and office rent in 2025 dollars', () => {
    expect(at('2005-01').officeVacancy!.period).toBe('2004');
    expect(at('2025-01').officeVacancy).toEqual({ value: 34.2, period: '2024', mark: 'recorded' });
    expect(at('2005-01').officeRent!.value).toBeCloseTo(
      (published('office-rent', '2004') * prices(2025)) / prices(2004),
      6
    );
  });

  it("gives the city's jobs in thousands, adding up to the county's total", () => {
    const jobs = at('2006-01').cityJobs;
    expect(jobs.office).toEqual({ value: 180.731, period: '2005', mark: 'recorded' });
    expect(JOB_GROUPS.reduce((sum, g) => sum + jobs[g]!.value, 0)).toBeCloseTo(524.94, 6);
  });

  it("sees last year's sales in January and none before 2008", () => {
    expect(at('2007-12').homeSales).toBeNull();
    expect(at('2013-01').homeSales).toMatchObject({ value: 5_499, period: '2012' });
    expect(at('2013-01').homeSaleValue!.value).toBeCloseTo(
      (770_100 * prices(2025)) / prices(2012),
      4
    );
  });

  it('shows a short series for a year after its last value and then nothing', () => {
    expect(at('2007-12').hotelRate).toBeNull();
    expect(at('2019-12').hotelOccupancy).toMatchObject({ value: 85.4, period: '2018' });
    for (const key of ['hotelOccupancy', 'hotelRate', 'shopVacancy'] as const) {
      expect(at('2020-01')[key]).toBeNull();
      expect(at('2023-06')[key]).toBeNull();
    }
    for (const key of ['homeSales', 'homeSaleValue'] as const) {
      expect(at('2025-12')[key]!.period).toBe('2024');
      expect(at('2026-01')[key]).toBeNull();
    }
  });

  it('shows nothing for a year inside a short series that has no value', () => {
    const held = [
      point('prices', '2025', 100),
      point('prices', '2010', 50),
      point('prices', '2012', 50),
      point('home-sale-value', '2010', 7),
      point('home-sale-value', '2012', 8)
    ];
    expect(at('2011-12', held).homeSaleValue).toMatchObject({ value: 14, period: '2010' });
    expect(at('2012-01', held).homeSaleValue).toBeNull();
    expect(at('2013-01', held).homeSaleValue).toMatchObject({ value: 16, period: '2012' });
  });

  it('keeps the last share of homes for rent through the year the Census did not publish', () => {
    expect(at('2021-12').homesForRent!.period).toBe('2019');
    expect(at('2025-01').homesForRent!.value).toBeCloseTo((16_929 / 420_054) * 100, 9);
    expect(at('2025-01').homesVacant!.value).toBeCloseTo((48_213 / 420_054) * 100, 9);
  });

  it("gives the metro's rental vacancy as published", () => {
    expect(at('2005-01').rentalVacancyMetro).toEqual({
      value: 6.9,
      period: '2004',
      mark: 'recorded'
    });
  });

  it('is null in each before its first year is over, and never 0', () => {
    const early = at('1985-12');
    for (const key of [
      'officeVacancy',
      'officeRent',
      'homesVacant',
      'homesForRent',
      'rentalVacancyMetro',
      'homeSales',
      'homeSaleValue',
      'hotelOccupancy',
      'hotelRate',
      'shopVacancy'
    ] as const) {
      expect(early[key]).toBeNull();
    }
    expect(Object.keys(early.cityJobs).sort()).toEqual([...JOB_GROUPS].sort());
    expect(Object.values(early.cityJobs).filter((known) => known !== null)).toEqual([]);
  });

  it('has no office value filled from the years around it', () => {
    const offices = points.filter((p) => p.series.startsWith('office-'));
    expect(offices.length).toBeGreaterThan(0);
    expect(offices.filter((p) => p.mark === 'filled')).toEqual([]);
  });
});

describe('month by month', () => {
  it('refuses a month out of order', () => {
    const market = recordedMarket(points, '2005-01');
    expect(() => market.month('2005-02', none)).toThrow(
      'asked for 2005-02, but the next month is 2005-01'
    );
    market.month('2005-01', none);
    expect(() => market.month('2005-03', none)).toThrow(
      'asked for 2005-03, but the next month is 2005-02'
    );
    expect(() => market.month('2005-01', none)).toThrow('but the next month is 2005-02');
  });

  it('gives each month in turn what a market begun there gives', () => {
    const market = recordedMarket(points, '1990-02');
    for (const month of months('1990-02', '2025-12')) {
      const seen = market.month(month, none);
      if (month.endsWith('-07')) expect(seen).toEqual(at(month));
      expect(seen.at).toBe(month);
    }
  });

  it('lets no engine change a figure for its own later months', () => {
    const market = recordedMarket(points, '2005-01');
    const first = market.month('2005-01', none);
    const figures = [first.askingRent!, first.inflation!, first.counties['06001'].jobs!];
    for (const figure of figures) {
      expect(() => {
        figure.value = 1;
      }).toThrow(TypeError);
    }
    expect(market.month('2005-02', none).askingRent).toEqual(at('2005-02').askingRent);
  });

  it('answers the same whatever the city has built', () => {
    const built = { homesAuthorised: 9e5, homesCompleted: 8e5, homesRemoved: 7e5 };
    expect(recordedMarket(points, '2005-01').month('2005-01', built)).toEqual(at('2005-01'));
  });

  it('gives nothing that depends on a later period, but the 2025 money base', () => {
    // Consumer prices are published for even months, so January 2025, a part of the base, is made
    // real with December 2024's.
    const inBase = (p: SeriesPoint) =>
      p.period.startsWith('2025') || (p.series === 'prices' && p.period === '2024-12');
    const differing: string[] = [];
    for (const month of months('1980-01', '2025-12')) {
      const known = (p: SeriesPoint) => firstSeen(p.period) <= month || inBase(p);
      const seen = JSON.stringify(at(month));
      const dropped = points.filter(known);
      const changed = points.map((p) => (known(p) ? p : { ...p, value: p.value * 3 + 7 }));
      if (JSON.stringify(at(month, dropped)) !== seen) differing.push(`${month} dropped`);
      if (JSON.stringify(at(month, changed)) !== seen) differing.push(`${month} changed`);
    }
    expect(differing).toEqual([]);
  });

  it('has each long citywide condition in every month to 2025-12: offices from 1991-01, the others from 1990-02', () => {
    const market = recordedMarket(points, '1990-02');
    const missing = months('1990-02', '2025-12').flatMap((month) => {
      const seen = market.month(month, none);
      const keys = CITYWIDE.filter((key) => month >= '1991-01' || !OFFICES.includes(key));
      return keys.filter((key) => seen[key] === null).map((key) => `${month} ${key}`);
    });
    expect(missing).toEqual([]);
  });
});
