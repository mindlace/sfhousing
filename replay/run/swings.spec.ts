import { describe, expect, it } from 'vitest';
import type { CityState, StartLot } from '../lib/form';
import { building } from '../test/make';
import { swingsText, type SwingsInput } from './report';
import { inStep, movedStart, swingsBeside, swingsOf } from './swings';

/** 15 years: low around 1992, high around 1999. */
const HOMES = [900, 600, 300, 600, 700, 800, 1200, 1800, 2400, 3000, 2400, 1500, 1200, 1400, 2100];

const values = (series: number[]) =>
  Object.fromEntries(swingsOf(series).map((r) => [r.cell, r.value]));

describe('swingsOf', () => {
  it('reads the same swings from a city twice the size', () => {
    expect(swingsOf(HOMES.map((v) => 2 * v))).toEqual(swingsOf(HOMES));
  });

  it('reads the size of the swings as shares of an average year', () => {
    const got = values([1, 2, 3]);
    expect(got['spread']).toBe(0.5);
    expect(got['highest-year']).toBe(1.5);
    expect(got['lowest-year']).toBe(0.5);
    expect(got['follows-last']).toBe(0);
  });

  it('finds the low and the high year of the three-year average', () => {
    const got = values(HOMES);
    expect([got['low-at'], got['high-at'], got['low-to-high']]).toEqual([1992, 1999, 7]);
  });

  it('counts the years below 0 when the high comes first', () => {
    const got = values([...HOMES].reverse());
    expect([got['low-at'], got['high-at'], got['low-to-high']]).toEqual([2002, 1995, -7]);
  });

  it('takes the first of equal lows and highs', () => {
    const got = values([1, 1, 1, 5, 5, 5, 1, 1, 1, 5, 5, 5]);
    expect([got['low-at'], got['high-at']]).toEqual([1991, 1994]);
  });

  it('gives a flat series no timing', () => {
    const got = values(Array(15).fill(700));
    expect(got).toEqual({
      spread: 0,
      'highest-year': 1,
      'lowest-year': 1,
      'follows-last': null,
      'low-to-high': null,
      'low-at': null,
      'high-at': null
    });
    expect(inStep(Array(15).fill(700), HOMES)).toBeNull();
  });

  it('gives no timing when every three years average the same', () => {
    const got = values([1, 2, 6, 1, 2, 6]);
    expect([got['low-at'], got['high-at'], got['low-to-high']]).toEqual([null, null, null]);
    expect(got['spread']).toBeGreaterThan(0);
  });

  it('reads nothing from a series with no homes', () => {
    expect(Object.values(values(Array(15).fill(0))).every((v) => v === null)).toBe(true);
    expect(inStep(HOMES, Array(15).fill(0))).toBeNull();
  });
});

describe('inStep', () => {
  it('is 1 for the same shape and -1 for the opposite one', () => {
    expect(inStep(HOMES, HOMES)).toBe(1);
    expect(
      inStep(
        HOMES,
        HOMES.map((v) => 3 * v)
      )
    ).toBeCloseTo(1, 12);
    expect(
      inStep(
        HOMES,
        HOMES.map((v) => 4000 - v)
      )
    ).toBeCloseTo(-1, 12);
  });
});

describe('swingsBeside', () => {
  const flat = Array<number>(15).fill(700);
  const rows = (runs: number[][]) =>
    Object.fromEntries(swingsBeside(HOMES, runs).map((r) => [r.cell, r]));

  it('gives the record, the middle run, the 80% range and whether the record is in it', () => {
    const got = rows([HOMES, HOMES, [...HOMES].reverse()]);
    expect(got['low-at']).toMatchObject({ record: 1992, middle: 1992, inside: true });
    expect(got['with-record']).toMatchObject({ record: 1, middle: 1, runsWithValue: 3 });
  });

  it('counts the runs that have a value, and judges none under half of them', () => {
    expect(rows([HOMES, HOMES, flat])['low-at'].runsWithValue).toBe(2);
    const few = rows([HOMES, flat, flat])['low-at'];
    expect([few.runsWithValue, few.inside]).toEqual([1, null]);
    const none = rows([flat])['low-at'];
    expect([none.middle, none.low80, none.high80, none.inside]).toEqual([null, null, null, null]);
  });
});

const lot: StartLot = {
  lot: '0001001',
  centre: null,
  outline: true,
  onRoll: true,
  use: null,
  homes: { value: 2, from: 'recorded' },
  stories: null,
  floorAreaSqft: null,
  yearBuilt: { value: 1928, from: 'recorded' },
  lotAreaSqft: null,
  heightLimitFt: null,
  zoning: null
};

describe('movedStart', () => {
  const thing = building({
    homes: 4,
    events: { 'permit-filed': '2000-02-29', authorised: ['2004-05-01', '2003'] },
    figures: [{ name: 'stories', value: 3, when: null }],
    seenUntil: '2004-06-30'
  });
  const start: CityState = {
    day: '2005-01-01',
    rollYear: 2007,
    lots: [lot, { ...lot, lot: '0001002', yearBuilt: null }],
    underWay: [{ project: { id: 'p', things: [thing] }, quiet: false, sizes: [] }],
    counts: {
      buildingsUnderWay: 1,
      notIssued: 0,
      carriedBack: 0,
      carriedBackHomes: 0,
      fromPlanning: 0,
      noSize: 0,
      quiet: 0,
      lotsNotOnRoll: 0
    }
  };
  const before = structuredClone(start);
  const moved = movedStart(start, '1990-01-01');

  it('moves every day of the start state by 15 years', () => {
    expect([moved.day, moved.rollYear]).toEqual(['1990-01-01', 1992]);
    expect(moved.lots.map((l) => l.yearBuilt?.value ?? null)).toEqual([1913, null]);
    const [{ things }] = [moved.underWay[0].project];
    expect(things[0].events).toEqual([
      { name: 'permit-filed', when: '1985-02-28', also: [] },
      { name: 'authorised', when: '1989-05-01', also: ['1988'] }
    ]);
    expect(things[0].figures.map((f) => f.when)).toEqual(['1985-02-28', null]);
    expect(things[0].seenUntil).toBe('1989-06-30');
  });

  it('keeps all else, and changes nothing it is given', () => {
    expect(start).toEqual(before);
    expect(moved.counts).toEqual(start.counts);
    expect(moved.lots[0].homes).toEqual(lot.homes);
    expect(moved.underWay[0].project.things[0].id).toBe(thing.id);
  });
});

describe('the 1990 section', () => {
  const input: SwingsInput = {
    engine: { id: 'tried', notes: undefined },
    seeds: 2,
    recordKey: 'a-record',
    startYear: 2005,
    sides: ['tried', 'pace-model'].map((id) => ({
      id,
      rows: swingsBeside(HOMES, [HOMES.map((v) => v + 137), HOMES])
    }))
  };
  const text = swingsText(input);

  it('prints no level', () => {
    for (const homes of HOMES) {
      expect(text).not.toMatch(new RegExp(`(^|[^0-9.])${homes}([^0-9]|$)`, 'm'));
    }
  });

  it('says how many runs have a figure that some lack, and which way the years count', () => {
    const flat = Array<number>(15).fill(700);
    const lacking = (runs: number[][]) =>
      swingsText({ ...input, sides: [{ id: 'tried', rows: swingsBeside(HOMES, runs) }] });
    expect(lacking([flat, HOMES])).toContain('only 1 of 2 runs have this figure');
    expect(lacking([flat, flat])).toContain('none of the 2 runs has this figure');
    expect(text).toMatch(/^Length: .*below 0 when the high comes first/m);
  });

  it('keeps the columns apart when a range is wide', () => {
    const runs = [[...HOMES].reverse(), [...HOMES].reverse()];
    const rows = swingsBeside(HOMES, runs).map((r) =>
      r.cell === 'with-record' ? { ...r, low80: -0.0391, high80: -0.0391 } : r
    );
    expect(swingsText({ ...input, sides: [{ id: 'tried', rows }] })).toContain(
      '-0.0391 to -0.0391  '
    );
  });

  it('gives no verdict and no total, and says what city and years it reads', () => {
    expect(text).toContain('Swings, 1990 to 2004, from the 2005 city');
    expect(text).toContain('one stretch of 15 years');
    expect(text).toContain('not the city of 1990');
    expect(text).not.toMatch(/better|worse|score/);
    expect(text.split('\n').filter((l) => l.length > 100)).toEqual([]);
  });
});
