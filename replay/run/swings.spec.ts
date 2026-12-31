import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { NO_START } from '../engines';
import { officeLimit } from '../law/office-limit';
import type { CityState, StartLot } from '../lib/form';
import { readStart } from '../start/state';
import { building } from '../test/make';
import { job } from '../test/work';
import { swingsText, type SwingsInput } from './report';
import { inStep, movedStart, swingsBeside, swingsOf, usualOf } from './swings';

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

  it('gives the Census figure, the middle run, the 80% range and whether it is in it', () => {
    const got = rows([HOMES, HOMES, [...HOMES].reverse()]);
    expect(got['low-at']).toMatchObject({ census: 1992, middle: 1992, inside: true });
    expect(got['with-census']).toMatchObject({ census: 1, middle: 1, runsWithValue: 3 });
  });

  it('counts the runs that have a value, and judges none under half of them', () => {
    expect(rows([HOMES, HOMES, flat])['low-at'].runsWithValue).toBe(2);
    const few = rows([HOMES, flat, flat])['low-at'];
    expect([few.runsWithValue, few.inside]).toEqual([1, null]);
    const none = rows([flat])['low-at'];
    expect([none.middle, none.low80, none.high80, none.inside]).toEqual([null, null, null, null]);
  });
});

describe('usualOf', () => {
  it('is the mean of the years that have a value', () => {
    const year = (value: number | null) => ({
      line: 'pace/homes-authorised',
      cell: '2005',
      value,
      low: value,
      high: value,
      n: 1
    });
    expect(usualOf([year(10), year(null), year(20)])).toBe(15);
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
  floorUse: null,
  floor: null,
  yearBuilt: { value: 1928, from: 'recorded' },
  lotAreaSqft: null,
  heightLimitFt: null,
  zoning: null,
  lastSale: null
};

describe('movedStart', () => {
  const thing = building({
    homes: 4,
    events: { 'permit-filed': '2000-02-29', authorised: ['2004-05-01', '2003'] },
    figures: [{ name: 'stories', value: 3, when: null }],
    seenUntil: '2004-06-30'
  });
  const held = job({ events: { 'permit-filed': ['2004-02-29', '2003-05-01'] } });
  const start: CityState = {
    day: '2005-01-01',
    rollYear: 2007,
    lots: [lot, { ...lot, lot: '0001002', yearBuilt: null, lastSale: '2004-02-29' }],
    underWay: [{ project: { id: 'p', things: [thing] }, quiet: false, sizes: [], plan: null }],
    jobsUnderWay: [{ job: { ...held, added: {}, moved: [] }, floor: null }],
    office: {
      ...{ day: '2005-01-01', smallSqft: 300_000, largeSqft: 400_000, lostSqft: 100_000 },
      approved: [{ id: 'office:2001-2002:2001.1', netSqft: 60_000, part: 'large', project: null }]
    },
    counts: {
      ...NO_START.counts,
      buildingsUnderWay: 1
    }
  };
  const before = structuredClone(start);
  const moved = movedStart(start, '1990-01-01');

  it('moves every day of the start state by 15 years', () => {
    expect([moved.day, moved.rollYear]).toEqual(['1990-01-01', 1992]);
    expect(moved.lots.map((l) => l.yearBuilt?.value ?? null)).toEqual([1913, null]);
    expect(moved.lots.map((l) => l.lastSale)).toEqual([null, '1989-02-28']);
    const [{ things }] = [moved.underWay[0].project];
    expect(things[0].events).toEqual([
      { name: 'permit-filed', when: '1985-02-28', also: [] },
      { name: 'authorised', when: '1989-05-01', also: ['1988'] }
    ]);
    expect(things[0].figures.map((f) => f.when)).toEqual(['1985-02-28', null]);
    expect(things[0].seenUntil).toBe('1989-06-30');
  });

  it('moves the days of the jobs under way', () => {
    expect(moved.jobsUnderWay[0].job).toMatchObject({
      id: held.id,
      events: [{ name: 'permit-filed', when: '1989-02-28', also: ['1988-05-01'] }]
    });
  });

  it('moves the office opening to 1990 with the rest', () => {
    // The balance, the space lost and the approvals are as they were.
    expect(moved.office).toEqual({ ...start.office, day: '1990-01-01' });
    expect(officeLimit(moved.office).left()).toEqual({ smallSqft: 300_000, largeSqft: 400_000 });
  });

  it('leaves no day of the committed start behind, whatever field holds it', () => {
    const committed = readStart(resolve(import.meta.dirname, '../..'), 2005);
    /** Where a state holds a day or year not before its own day. */
    const later = (state: CityState): string[] => {
      const found: string[] = [];
      const walk = (value: unknown, path: string): void => {
        if (typeof value === 'string') {
          if (/^\d{4}(-\d{2}-\d{2})?$/.test(value) && value >= state.day) found.push(path);
        } else if (value !== null && typeof value === 'object') {
          for (const [key, held] of Object.entries(value)) walk(held, `${path}/${key}`);
        }
      };
      walk(state, '');
      return found;
    };
    const first = new Set(later(committed));
    expect(first).toContain('/day');
    const behind = later(movedStart(committed, '1990-01-01')).filter((path) => !first.has(path));
    expect(behind.length, behind.slice(0, 3).join(', ')).toBe(0);
  });

  it('keeps all else, and changes nothing it is given', () => {
    expect(start).toEqual(before);
    expect(moved.counts).toEqual(start.counts);
    expect(moved.lots[0].homes).toEqual(lot.homes);
    expect(moved.underWay[0].project.things[0].id).toBe(thing.id);
  });
});

describe('the 1990 section', () => {
  const sides = ['tried', 'pace-model'].map((id) => ({
    id,
    rows: swingsBeside(HOMES, [HOMES.map((v) => v + 137), HOMES])
  }));
  const input: SwingsInput = {
    engine: { id: 'tried', notes: undefined, reads: { start: 'day', market: null } },
    seeds: 2,
    recordKey: 'a-record',
    startYear: 2005,
    historyInStep: 0.684,
    sides
  };
  const text = swingsText(input);
  const said = (t: string) => t.replace(/\s+/g, ' ');

  it('prints no level', () => {
    for (const homes of HOMES) {
      expect(text).not.toMatch(new RegExp(`(^|[^0-9.])${homes}([^0-9]|$)`, 'm'));
    }
  });

  it('says what the engine is given and what it reads of it', () => {
    expect(said(text)).toContain(
      'tried is given the city of 1 January 2005, its dates moved back 15 years (not the city ' +
        'of 1990), and the market of 1990 to 2004, one month at a time. ' +
        'It reads of the start only its day, and of the market nothing.'
    );
    expect(said(text)).toContain('by chance alone');
    expect(said(text)).toContain('a year of the low or high inside its range is no success');
    expect(text).not.toContain('sees the market');
  });

  it('says nothing of chance of an engine that reads the market', () => {
    const reads = { start: 'city' as const, market: 'every series' };
    const got = said(swingsText({ ...input, engine: { ...input.engine, reads } }));
    expect(got).toContain('It reads of the start its city, and of the market every series.');
    expect(got).not.toContain('chance');
  });

  it('keeps the name of an engine apart from its figures, however long', () => {
    const id = 'an-engine-of-a-long-name';
    const got = swingsText({ ...input, sides: [{ ...sides[0], id }, sides[1]] }).split('\n');
    const rows = got.filter((l) => l.includes(id) && l.includes(' to '));
    expect(rows.length).toBeGreaterThan(3);
    for (const row of rows) expect(row).toMatch(new RegExp(`${id} {2,}-?[0-9]`));
    const heading = got.find((l) => l.includes('run by  '))!;
    expect(heading.indexOf('middle') + 'middle'.length).toBe(rows[0].search(/ {2}\S+ to /));
  });

  it('says the pace model starts from no city and reads the home price only', () => {
    const alone = { ...input, engine: { id: 'pace-model' }, sides: [sides[1]] };
    for (const got of [said(text), said(swingsText(alone))]) {
      expect(got).toContain(
        'It starts from no city and reads of the market the county home price only.'
      );
    }
    expect(said(swingsText(alone))).not.toContain('is given the city');
  });

  it('keeps single years and years of three apart, and says wide ranges tell little', () => {
    for (const label of [
      'highest single year',
      'lowest single year',
      'year of the low (3 years)',
      'year of the high (3 years)'
    ]) {
      expect(text).toContain(`    ${label} `);
    }
    expect(said(text)).toContain('inside a wide range tells little');
  });

  it('calls the count Census, and gives the history’s own step with it', () => {
    expect(text).toMatch(/^ {2}figure +Census +run by .*Census is$/m);
    expect(text).toContain('    in step with the Census ');
    expect(text).not.toMatch(/the record's own|in step with the record/);
    const lines = text.split('\n');
    const at = lines.findIndex((l) => l.includes('the history itself is 0.68'));
    expect(lines[at - 1]).toContain('pace-model');
    expect(said(text)).toContain(
      'the history itself is 0.68 in step with the Census: an engine built on the history ' +
        'cannot be expected to come closer than that'
    );
    expect(swingsText({ ...input, historyInStep: null })).not.toContain('history itself');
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
      r.cell === 'with-census' ? { ...r, low80: -0.0391, high80: -0.0391 } : r
    );
    expect(swingsText({ ...input, sides: [{ id: 'tried', rows }] })).toContain(
      '-0.0391 to -0.0391  '
    );
  });

  it('gives no verdict and no total, and says what years it reads', () => {
    expect(text).toContain('Swings, 1990 to 2004, from the 2005 city');
    expect(text).toContain('one stretch of 15 years');
    expect(text).not.toMatch(/better|worse|score/);
    expect(text.split('\n').filter((l) => l.length > 100)).toEqual([]);
  });
});
