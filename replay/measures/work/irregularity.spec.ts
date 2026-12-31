import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { exactly, floorOf } from '../../lib/floor';
import type { FloorIn, Reading, Thing } from '../../lib/form';
import { theRecord } from '../../record/sites';
import { building, cellOf, CONTEXT, historyOf } from '../../test/make';
import { irregularFlow, irregularity } from './irregularity';

const office = (day: string, squareFeet: number, low = squareFeet, high = squareFeet): Thing => {
  const size = { ...exactly(squareFeet), low, high };
  const floor: FloorIn = { uses: ['office'], total: size, byUse: { office: size }, known: null };
  return building({ events: { authorised: day }, floor });
};
const twoYears = { ...CONTEXT, from: '2010-01-01', until: '2011-12-31' };

describe('the irregularity of work space', () => {
  it('reads irregularity from the yearly totals, 2005 to 2025', () => {
    const got = irregularity.read(
      historyOf([
        office('2004-05-01', 9000),
        ...Array.from({ length: 21 }, (_, i) => office(`${2005 + i}-05-01`, i % 2 ? 300 : 100))
      ]),
      CONTEXT
    );
    // Eleven years of 100 and ten of 300: about 0.2 a year apart, each year against the last.
    const at = (cell: string) => cellOf(got, 'work/irregular-office-authorised', cell)!;
    const mean = (11 * 100 + 10 * 300) / 21;
    const squared = 11 * (100 - mean) ** 2 + 10 * (300 - mean) ** 2;
    const squaresPerYear = (11 * 100 ** 2 + 10 * 300 ** 2) / 21;
    expect(at('variance-ratio').value).toBeCloseTo(squared / 20 / squaresPerYear, 10);
    expect(at('variance-ratio').n).toBe(21);
    expect(at('follows-last').value).toBeCloseTo((20 * (100 - mean) * (300 - mean)) / squared, 10);
    expect(cellOf(got, 'work/irregular-all-authorised', 'follows-last')).toMatchObject({
      value: at('follows-last').value
    });
  });

  it('divides the low and the high by the squares of the value', () => {
    const things = [office('2010-05-01', 10, 10, 20), office('2011-05-01', 30, 10, 60)];
    // Squares a year: (100 + 900) / 2. The value's years are 10 and 30, the high's 20 and 60.
    const got = irregularity.read(historyOf(things), twoYears);
    expect(cellOf(got, 'work/irregular-office-authorised', 'variance-ratio')).toMatchObject({
      ...{ value: 0.4, low: 0, high: 1.6, n: 2 }
    });
  });

  it('keeps shops out of offices, and unknown space out of both', () => {
    const things = [
      building({ events: { completed: '2010-05-01' }, floor: floorOf({ retail: 10 }) }),
      building({ events: { completed: '2011-05-01' }, floor: floorOf({ retail: 30 }) }),
      building({ events: { completed: '2011-05-01' }, floor: floorOf({ unknown: 900 }) })
    ];
    const got = irregularity.read(historyOf(things), twoYears);
    expect(cellOf(got, 'work/irregular-all-completed', 'variance-ratio')!.value).toBe(0.4);
    expect(cellOf(got, 'work/irregular-office-completed', 'variance-ratio')).toMatchObject({
      ...{ value: null, low: null, high: null, n: 0 }
    });
  });

  it('reads a flow that is given as readings, as a guess gives its own', () => {
    const flow = [10, 30].map((value, i): Reading => ({
      ...{ line: 'work/authorised-all', cell: String(2010 + i) },
      ...{ value, low: value, high: value, n: 2 }
    }));
    const got = irregularFlow('work/irregular-all-authorised', flow, 500);
    expect(got.map((r) => [r.line, r.cell, r.value, r.n])).toEqual([
      ['work/irregular-all-authorised', 'variance-ratio', 0.4, 4],
      ['work/irregular-all-authorised', 'year-on-year', 1, 4],
      ['work/irregular-all-authorised', 'follows-last', -0.5, 4]
    ]);
  });

  it('needs what the table says', () => {
    expect(irregularity.lines.map((l) => [l.id, l.needs, l.yearly, l.manyRecords])).toEqual(
      ['office-authorised', 'office-completed', 'all-authorised', 'all-completed'].map((id) => [
        ...[`work/irregular-${id}`, ['floor-area', 'buildings-without-homes'], false, false]
      ])
    );
  });
});

describe('the committed record', () => {
  let got: Reading[];
  beforeAll(() => {
    const { history, context } = theRecord(resolve(import.meta.dirname, '../../..'));
    got = irregularity.read(history, context);
  }, 120_000);

  it('follows last year by 0.43 on authorised work space', () => {
    const { value, low, high } = cellOf(got, 'work/irregular-all-authorised', 'follows-last')!;
    // Case 2015-012490PRJ (645 5th Street) has no size since the outlines of 31 December 2026, by a
    // fault in shareOut (reference/sizes/planning.ts), to be mended: about 1.04 million too little.
    expect(Math.abs(value! - 0.43)).toBeLessThanOrEqual(0.03);
    expect(low).toBeCloseTo(0.32, 1);
    expect(high).toBeCloseTo(0.44, 1);
  });
});
