import { describe, expect, it } from 'vitest';
import type { Conditions, Market, Reading } from '../lib/form';
import { recordedMarket } from '../market/recorded';
import type { SeriesPoint } from '../market/series';
import { allLines, measure } from '../measures';
import { scoreRuns } from '../score/score';
import { building, CONTEXT, historyOf } from '../test/make';
import { fitPace, paceModelGuess, steadiness } from './pace-model';

const YEARS = Array.from({ length: 21 }, (_, i) => 2005 + i);
const SEEDS = [1, 2, 3];
const LINE = 'pace/homes-authorised';

/** The county's home price by period: a year before the one whose January first sees it. */
const PRICES = new Map(
  Array.from({ length: 23 }, (_, i) => [2003 + i, 100 + 30 * Math.sin(i * 1.3) + i])
);
const changeOf = (year: number) => PRICES.get(year - 1)! / PRICES.get(year - 2)! - 1;
const CHANGES = new Map(YEARS.map((year) => [year, changeOf(year)]));

const TERMS = { constant: 10, lastYear: 0.5, priceChange: 40 };
const next = (last: number, change: number) =>
  (TERMS.constant + TERMS.lastYear * Math.sqrt(last) + TERMS.priceChange * change) ** 2;

/** A series made from the terms, from 900 in its first year. */
function madeSeries(years = YEARS) {
  const series = [{ year: years[0], value: 900 }];
  for (const year of years.slice(1))
    series.push({ year, value: next(series.at(-1)!.value, changeOf(year)) });
  return series;
}

const readings = (series: { year: number; value: number }[], line = LINE): Reading[] =>
  series.map(({ year, value }) => ({
    line,
    cell: String(year),
    value,
    low: value,
    high: value,
    n: 1
  }));

function market(): Market {
  const points: SeriesPoint[] = [...PRICES].flatMap(([year, value]) => [
    { series: 'home-price-county', period: String(year), value, mark: 'recorded', source: 'x' },
    { series: 'prices', period: String(year), value: 100, mark: 'recorded', source: 'x' }
  ]);
  return recordedMarket(points, '2004-01');
}

const guess = (record: Reading[], before: Reading[], years = 21) =>
  paceModelGuess(record, before, market(), '2005-01', years, SEEDS);
const before = (value: number, line = LINE) => readings([{ year: 2004, value }], line);

describe('the pace model’s fit', () => {
  it('finds the terms of a series made from them', () => {
    const got = fitPace(madeSeries(), CHANGES, LINE);
    expect(got.line).toBe(LINE);
    expect(got.constant).toBeCloseTo(10, 8);
    expect(got.lastYear).toBeCloseTo(0.5, 8);
    expect(got.priceChange).toBeCloseTo(40, 8);
    expect(got.errors).toHaveLength(20);
    for (const error of got.errors) expect(error).toBeCloseTo(0, 8);
  });

  it('names the line of a series too short, or with prices that do not vary', () => {
    expect(() => fitPace(madeSeries().slice(0, 4), CHANGES, LINE)).toThrow(LINE);
    const flat = new Map(YEARS.map((year) => [year, 0.1]));
    expect(() => fitPace(madeSeries(), flat, LINE)).toThrow(LINE);
  });

  it('fits again without 2005 to 2009, 2010 to 2014, 2015 to 2019 and 2020 to 2025', () => {
    // Two years of 2010 to 2014 that the terms did not make.
    const series = madeSeries().map((p) =>
      p.year === 2011 || p.year === 2012 ? { ...p, value: p.value + 500 } : p
    );
    const fits = steadiness(series, CHANGES, LINE);
    expect(fits).toHaveLength(4);
    expect(fits.map((f) => f.errors.length)).toEqual([16, 15, 15, 14]);
    expect(fits[1].priceChange).toBeCloseTo(40, 8);
    for (const other of [fits[0], fits[2], fits[3]])
      expect(Math.abs(other.priceChange - 40)).toBeGreaterThan(1e-3);
  });
});

describe('the pace model', () => {
  it('sees no price a January would not have seen', () => {
    // 2005 uses periods 2004 and 2003.
    const got = guess(readings(madeSeries()), before(400), 1);
    const change = PRICES.get(2004)! / PRICES.get(2003)! - 1;
    for (const value of got.cells.get(`${LINE}|2005`)!)
      expect(value).toBeCloseTo(next(400, change), 6);
  });

  it('runs on from its own last year, not the record’s', () => {
    const got = guess(readings(madeSeries()), before(10));
    let last = 10;
    for (const year of YEARS) {
      last = next(last, changeOf(year));
      expect(got.cells.get(`${LINE}|${year}`)![0]).toBeCloseTo(last, 4);
    }
    expect(got.id).toBe('pace-model');
  });

  it('never gives a pace below 0', () => {
    // The price of 2004 falls to a tenth, and the fit does not reach back to 2005.
    const points: SeriesPoint[] = [...PRICES].flatMap(([year, value]) => [
      {
        series: 'home-price-county',
        period: String(year),
        value: year === 2004 ? value / 10 : value,
        mark: 'recorded',
        source: 'x'
      },
      { series: 'prices', period: String(year), value: 100, mark: 'recorded', source: 'x' }
    ]);
    const record = readings(madeSeries().slice(1));
    const crash = recordedMarket(points, '2004-01');
    const got = paceModelGuess(record, before(0), crash, '2005-01', 1, SEEDS);
    expect(got.cells.get(`${LINE}|2005`)).toEqual([0, 0, 0]);
  });

  it('refuses a year before that holds no pace of the year before the first', () => {
    const wrong = readings([{ year: 2010, value: 900 }]);
    expect(() => guess(readings(madeSeries()), wrong)).toThrow('2004');
    expect(() => guess(readings(madeSeries()), [])).toThrow('2004');
  });

  it('starts a line the record begins later from its own first year', () => {
    const begun = 'pace/homes-work-began';
    const record = [...readings(madeSeries()), ...readings(madeSeries().slice(10), begun)];
    const got = guess(record, before(900));
    const years = [...got.cells.keys()].filter((key) => key.startsWith(begun));
    expect(years).toEqual(YEARS.slice(11).map((year) => `${begun}|${year}`));
    const first = madeSeries()[10].value;
    expect(got.cells.get(`${begun}|2016`)![0]).toBeCloseTo(next(first, changeOf(2016)), 4);
  });

  it('draws one year’s errors for every line of a run', () => {
    const wobbled = madeSeries().map((p, i) => ({ ...p, value: p.value * (1 + (i % 2) / 10) }));
    const twin = 'pace/buildings-authorised';
    const record = [...readings(wobbled), ...readings(wobbled, twin)];
    const got = guess(record, [...before(900), ...before(900, twin)]);
    for (const year of YEARS)
      expect(got.cells.get(`${twin}|${year}`)).toEqual(got.cells.get(`${LINE}|${year}`));
    // The seeds differ, and so do the runs.
    expect(new Set(got.cells.get(`${LINE}|2025`)).size).toBeGreaterThan(1);
  });

  it('starts homes added at 2005, the first year the record has them, and at no 0', () => {
    // One to three alterations a year, so that both lines vary.
    const history = historyOf(
      YEARS.flatMap((year, i) =>
        Array.from({ length: 1 + ((i * 5) % 3) }, () =>
          building({
            kind: 'alteration',
            figures: [{ name: 'net-homes', value: 40 + ((i * 7) % 11), when: `${year}-03-01` }],
            events: { completed: `${year}-03-01` }
          })
        )
      )
    );
    // The history has no buildings, so only the added lines have a pace to fit.
    const record = measure(history, CONTEXT).filter((r) => r.line.endsWith('-added'));
    const eve = measure(history, { ...CONTEXT, from: '2004-01-01', until: '2004-12-31' });
    const got = guess(record, eve);
    for (const line of ['pace/homes-added', 'pace/buildings-added']) {
      expect(eve.filter((r) => r.line === line)).toEqual([]);
      expect(got.cells.has(`${line}|2005`)).toBe(false);
      expect(got.cells.has(`${line}|2006`)).toBe(true);
    }
  });

  it('gives a later line its own errors for a year drawn before its first', () => {
    const begun = 'pace/homes-work-began';
    // Work begun is what the terms make to within a small wobble, so it has errors of its own.
    const wobbled = madeSeries().map((p, i) => ({ ...p, value: p.value * (1 + (i % 2) / 10) }));
    const record = [...readings(madeSeries()), ...readings(wobbled.slice(10), begun)];
    const got = guess(record, before(900));
    for (const year of YEARS.slice(11))
      for (const value of got.cells.get(`${begun}|${year}`)!) expect(value).toBeGreaterThan(0);
  });

  it('compares nothing outside pace and irregularity for the pace model', () => {
    const record = [...readings(madeSeries()), ...readings(madeSeries(), 'pace/homes-completed')];
    const got = guess(record, [...before(900), ...before(900, 'pace/homes-completed')]);
    const others = [...got.cells.keys()].filter((key) => !key.startsWith('pace/'));
    expect(others.sort()).toEqual(
      ['authorised', 'completed'].flatMap((step) =>
        ['follows-last', 'year-on-year'].map((cell) => `irregularity/homes-${step}|${cell}`)
      )
    );
    const size = { line: 'size/buildings', cell: '1', value: 1, low: 1, high: 1, n: 1 };
    const scores = scoreRuns([...record, size], got, [got]);
    const compared = scores.filter((s) => s.against['pace-model'].verdict !== 'not compared');
    expect(compared.map((s) => s.line.family)).toEqual(['pace', 'pace']);
    expect(allLines().some((l) => l.family === 'size')).toBe(true);
  });

  it('stops at a January with no price, naming it', () => {
    const none: Market = { month: (at) => ({ at, homePriceCounty: null }) as Conditions };
    expect(() =>
      paceModelGuess(readings(madeSeries()), before(900), none, '2005-01', 21, SEEDS)
    ).toThrow('2004-01');
  });

  it('gives the same runs for the same seeds', () => {
    const record = readings(madeSeries());
    expect(guess(record, before(900))).toEqual(guess(record, before(900)));
  });
});
