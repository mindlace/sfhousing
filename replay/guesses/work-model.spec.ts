import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Conditions, Market, Reading } from '../lib/form';
import { irregularityOf } from '../measures/irregularity';
import { measure } from '../measures';
import { recordedMarket } from '../market/recorded';
import { readSeries, type SeriesPoint } from '../market/series';
import { theRecord } from '../record/sites';
import { workModelCells, workModelTerms } from './work-model';

const YEARS = Array.from({ length: 21 }, (_, i) => 2005 + i);
const SEEDS = [1, 2, 3];
const LINE = 'work/authorised-all';

/** Office vacancy at the end of each year, in points: the January after is the first to see it. */
const VACANCY = new Map(
  Array.from({ length: 23 }, (_, i) => [2003 + i, 12 + 6 * Math.sin(i * 1.3)])
);
const seenIn = (year: number) => VACANCY.get(year - 1)!;

const TERMS = { constant: 1000, lastYear: 0.3, officeVacancy: -30 };
const next = (last: number, year: number) =>
  (TERMS.constant + TERMS.lastYear * Math.sqrt(last) + TERMS.officeVacancy * seenIn(year)) ** 2;

/** The square feet of each year made from the terms, from 1,000,000 in 2005. */
function madeSeries() {
  const series = [{ year: 2005, value: 1e6 }];
  for (const year of YEARS.slice(1)) series.push({ year, value: next(series.at(-1)!.value, year) });
  return series;
}
/** The same with every other year a tenth higher, so that the fit misses each year by something. */
const wobbled = () => madeSeries().map((p, i) => ({ ...p, value: p.value * (1 + (i % 2) / 10) }));

const readings = (series: { year: number; value: number }[], line = LINE): Reading[] =>
  series.map(({ year, value }) => ({
    line,
    cell: String(year),
    value,
    low: value,
    high: value,
    n: 1
  }));

function market(vacancy = VACANCY): Market {
  const points: SeriesPoint[] = [...vacancy].flatMap(([year, value]) => [
    { series: 'office-vacancy', period: String(year), value, mark: 'recorded', source: 'x' },
    { series: 'prices', period: String(year), value: 100, mark: 'recorded', source: 'x' }
  ]);
  return recordedMarket(
    [...points, { series: 'prices', period: '2025', value: 100, mark: 'recorded', source: 'x' }],
    '2004-01'
  );
}

const cellsOf = (o: Partial<Parameters<typeof workModelCells>[0]> = {}) =>
  workModelCells({
    record: readings(madeSeries()),
    before: readings([{ year: 2004, value: 250_000 }]),
    market: market(),
    first: '2005-01',
    years: 21,
    seeds: SEEDS,
    ...o
  });

describe('the terms of the model of work space', () => {
  it('are those a series was made from, with every five years left out', () => {
    const { fit, without } = workModelTerms(readings(madeSeries()), market(), '2005-01', 21);
    expect(without).toHaveLength(4);
    for (const got of [fit, ...without]) {
      expect(got.line).toBe(LINE);
      expect(got.constant).toBeCloseTo(1000, 6);
      expect(got.lastYear).toBeCloseTo(0.3, 8);
      expect(got.officeVacancy).toBeCloseTo(-30, 8);
    }
    expect(fit.errors).toHaveLength(20);
    expect(without.map((w) => w.errors.length)).toEqual([16, 15, 15, 14]);
  });
});

describe('the guess of work space', () => {
  it('gives the second guess the year before from 2004', () => {
    const got = cellsOf();
    let last = 250_000;
    for (const year of YEARS) {
      last = next(last, year);
      expect(got.get(`${LINE}|${year}`)![0]! / last).toBeCloseTo(1, 8);
    }
    expect(() => cellsOf({ before: readings([{ year: 2003, value: 250_000 }]) })).toThrow('2004');
  });

  it('never gives a year below 0', () => {
    // More offices empty at the end of 2004 than the fit, which starts at 2006, has seen.
    const empty = market(new Map([...VACANCY, [2004, 90]]));
    expect(cellsOf({ market: empty, years: 1 }).get(`${LINE}|2005`)).toEqual([0, 0, 0]);
  });

  it('says nothing where the vacancy is not known, and names the month', () => {
    const held = market();
    const none: Market = {
      month(at, city) {
        const conditions = held.month(at, city);
        return at.startsWith('2009')
          ? ({ ...conditions, officeVacancy: null } as Conditions)
          : conditions;
      }
    };
    expect(() => cellsOf({ market: none })).toThrow('no office vacancy is known in 2009-01');
  });

  it('needs no vacancy of the January before the first year, which it does not read', () => {
    const unknown = market(new Map([...VACANCY].filter(([year]) => year > 2003)));
    expect(cellsOf({ market: unknown })).toEqual(cellsOf());
  });

  it('draws one past year’s error a year, by a seed of its own', () => {
    const record = readings(wobbled());
    const { errors, ...fit } = workModelTerms(record, market(), '2005-01', 21).fit;
    const got = cellsOf({ record });
    const drawn = SEEDS.map((_, run) => {
      let last = 250_000;
      return YEARS.map((year) => {
        const root = Math.sqrt(got.get(`${LINE}|${year}`)![run]!);
        const error =
          root - fit.constant - fit.lastYear * Math.sqrt(last) - fit.officeVacancy * seenIn(year);
        last = root ** 2;
        return errors.findIndex((e) => Math.abs(e - error) < 1e-6);
      });
    });
    for (const years of drawn) expect(years).not.toContain(-1);
    expect(new Set(drawn.map((years) => years.join())).size).toBe(SEEDS.length);
    expect(cellsOf({ record })).toEqual(got);
  });

  it('reads the two irregularity measures that need no sizes from its own years', () => {
    const got = cellsOf({ record: readings(wobbled()) });
    const irregular = 'work/irregular-all-authorised';
    const others = [...got.keys()].filter((key) => !key.startsWith(`${LINE}|`));
    expect(others.sort()).toEqual([`${irregular}|follows-last`, `${irregular}|year-on-year`]);
    SEEDS.forEach((_, run) => {
      const want = irregularityOf(
        YEARS.map((year) => got.get(`${LINE}|${year}`)![run]!),
        0
      );
      expect(got.get(`${irregular}|follows-last`)![run]).toBe(want.followsLast);
      expect(got.get(`${irregular}|year-on-year`)![run]).toBe(want.yearOnYear);
    });
  });
});

describe('the committed record', () => {
  it('finds less work space authorised when more offices stand empty', () => {
    const root = resolve(import.meta.dirname, '../..');
    const { history, context } = theRecord(root);
    const { fit, without } = workModelTerms(
      measure(history, { ...context, ranges: false }),
      recordedMarket(readSeries(root), '2004-01'),
      '2005-01',
      21
    );
    // The root of a year's square feet falls by about 34 a point of vacancy.
    expect(fit.officeVacancy).toBeGreaterThan(-39);
    expect(fit.officeVacancy).toBeLessThan(-29);
    expect(without).toHaveLength(4);
    for (const { officeVacancy } of without) expect(officeVacancy).toBeLessThan(0);
  }, 60_000);
});
