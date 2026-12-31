import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { amountFrom } from '../../../reference/sizes/range';
import { readSizes } from '../../../reference/sizes/read';
import { exactly, floorOf } from '../../lib/floor';
import type { FloorIn, FloorSize, Reading, Thing } from '../../lib/form';
import { theRecord } from '../../record/sites';
import { building, cellOf, CONTEXT, historyOf, type Days } from '../../test/make';
import { mixed } from './mixed';

const authorised = (homes: number, floor?: FloorIn, day: Days = '2010-05-01'): Thing =>
  building({ homes, floor, events: { authorised: day } });
const readings = (things: Thing[], context = CONTEXT) => mixed.read(historyOf(things), context);
const cell = (things: Thing[], line: string, homes: string) =>
  cellOf(readings(things), `work/${line}`, homes)!;

/** Homes over a shop that nobody gives a size for. */
const shopUnsized: FloorIn = {
  uses: ['housing', 'retail'],
  total: null,
  byUse: { housing: exactly(9000) },
  known: null
};

describe('mixed buildings', () => {
  it('calls homes over a shop mixed, with a size for the shop or without', () => {
    const things = [
      authorised(8, floorOf({ housing: 9000, retail: 1000 })),
      authorised(8, shopUnsized),
      authorised(8, floorOf({ housing: 9000 })),
      authorised(8),
      authorised(3, floorOf({ housing: 3000 }))
    ];
    expect(cell(things, 'mixed-buildings', '5-9')).toMatchObject({ value: 0.5, n: 4 });
    expect(cell(things, 'mixed-buildings', '2-4')).toMatchObject({ value: 0, n: 1 });
    expect(cell(things, 'mixed-buildings', '200+')).toMatchObject({ value: null, n: 0 });
  });

  it('takes space of unknown use as another use, and a use given as 0 as none', () => {
    const none: FloorIn = { ...shopUnsized, byUse: { ...shopUnsized.byUse, retail: exactly(0) } };
    const things = [authorised(1, floorOf({ housing: 900, unknown: 100 })), authorised(1, none)];
    expect(cell(things, 'mixed-buildings', '1')).toMatchObject({ value: 0.5 });
    expect(cell(things, 'mixed-floor', '1')).toMatchObject({ value: 100 / 10_000, unsized: 0 });
  });

  it('leaves a building without a size for its shop out of the share of floor, and counts it', () => {
    const things = [
      authorised(8, floorOf({ housing: 5000, retail: 1000 })),
      authorised(8, floorOf({ housing: 4000 })),
      authorised(8, shopUnsized)
    ];
    expect(cell(things, 'mixed-floor', '5-9')).toMatchObject({ value: 0.1, n: 3, unsized: 1 });
  });

  it('counts two permits of one tower as two buildings and its floor once', () => {
    const tower = authorised(80, floorOf({ housing: 80_000, office: 20_000 }));
    const second = authorised(80, {
      ...{ uses: ['housing', 'office'], total: null, byUse: {}, known: null },
      sameAs: tower.id
    });
    expect(cell([tower, second], 'mixed-buildings', '50-199')).toMatchObject({ value: 1, n: 2 });
    const floor = cell([tower, second], 'mixed-floor', '50-199');
    expect(floor).toMatchObject({ value: 0.2, n: 2, unsized: 0 });
  });

  it('ranges the share of floor from a small shop in large homes to the reverse', () => {
    const span = (squareFeet: number, low: number, high: number): FloorSize => ({
      ...{ ...exactly(squareFeet), from: ['estimate:homes'] },
      ...{ low, high }
    });
    const byUse = { housing: span(8000, 6000, 9000), retail: span(2000, 1000, 4000) };
    const things = [
      authorised(8, { uses: ['housing', 'retail'], total: null, byUse, known: null })
    ];
    expect(cell(things, 'mixed-floor', '5-9')).toEqual({
      ...{ line: 'work/mixed-floor', cell: '5-9' },
      ...{ value: 0.2, low: 0.1, high: 0.4, n: 1, unsized: 0, estimated: 1 }
    });
    const alone = readings(things, { ...CONTEXT, ranges: false });
    expect(cellOf(alone, 'work/mixed-floor', '5-9')).toMatchObject({ low: 0.2, high: 0.2 });
  });

  it('ranges the share of floor by a shop with no size as large as the middle one', () => {
    const things = [
      authorised(8, floorOf({ housing: 8000, retail: 2000 })),
      authorised(8, floorOf({ housing: 10_000 })),
      authorised(8, shopUnsized)
    ];
    // 2,000 of 20,000, or 4,000 of 31,000 with the shop under the 9,000 of homes.
    const floor = { value: 0.1, low: 0.1, n: 3, unsized: 1 };
    expect(cell(things, 'mixed-floor', '5-9')).toMatchObject({ ...floor, high: 4000 / 31_000 });
    const alone = readings(things, { ...CONTEXT, ranges: false });
    expect(cellOf(alone, 'work/mixed-floor', '5-9')).toMatchObject({ ...floor, high: 0.1 });
  });

  it('gives floor of unknown use to the homes or to the shop under them, never to both', () => {
    const unsaid: FloorIn = {
      uses: ['housing', 'retail', 'unknown'],
      ...{ total: exactly(10_000), byUse: { unknown: exactly(10_000) }, known: null }
    };
    const things = [authorised(8, floorOf({ housing: 8000, retail: 2000 })), authorised(8, unsaid)];
    // 2,000 or 12,000 of the 20,000 of both.
    expect(cell(things, 'mixed-floor', '5-9')).toMatchObject({
      ...{ value: 0.2, low: 0.1, high: 0.6, unsized: 1 }
    });
  });

  it('takes homes whose housing is given as 0 as a building with no floor', () => {
    const none: FloorIn = {
      ...{ uses: ['housing'], total: null, byUse: { housing: exactly(0) }, known: null }
    };
    const things = [authorised(8, none)];
    expect(cell(things, 'mixed-buildings', '5-9')).toMatchObject({ value: 0, n: 1 });
    expect(cell(things, 'mixed-floor', '5-9')).toMatchObject({ value: null, n: 0 });
  });

  it('takes the middle shop of all buildings with homes where the group has none', () => {
    const things = [
      authorised(1, floorOf({ housing: 2000, retail: 1000 })),
      authorised(8, floorOf({ housing: 10_000 })),
      authorised(8, shopUnsized)
    ];
    expect(cell(things, 'mixed-floor', '5-9')).toMatchObject({ value: 0, high: 1000 / 20_000 });
  });

  it('takes the middle shop of a group only from five buildings or more', () => {
    const withShops = (count: number) =>
      cell(
        [
          ...Array.from({ length: 6 }, () => authorised(1, floorOf({ housing: 900, retail: 100 }))),
          ...Array.from({ length: count }, () =>
            authorised(8, floorOf({ housing: 10_000, retail: 2000 }))
          ),
          authorised(8, shopUnsized)
        ],
        'mixed-floor',
        '5-9'
      );
    // Over 9,000 of homes, a shop of 100, the middle of all ten; with a fifth its own 2,000.
    expect(withShops(4)).toMatchObject({ low: 8100 / 57_100, high: 8000 / 48_000 });
    expect(withShops(5)).toMatchObject({ low: 10_000 / 60_000, high: 12_000 / 71_000 });
  });

  it('holds what homes and the shop under them gain together to what the total leaves', () => {
    const things = [
      authorised(8, floorOf({ housing: 8000, retail: 6000 })),
      authorised(8, { uses: ['housing', 'retail'], total: exactly(10_000), byUse: {}, known: null })
    ];
    // The shop of 6,000 and homes of 4,000, or homes of 8,000 and a shop of 2,000.
    expect(cell(things, 'mixed-floor', '5-9')).toMatchObject({
      ...{ value: 6 / 14, low: 8 / 24, high: 12 / 24 }
    });
  });

  it('takes what the sizes of many buildings are off by as less than all of it at once', () => {
    const { spreads } = readSizes(resolve(import.meta.dirname, '../../../reference/data'));
    const sizeOf = (value: number) =>
      amountFrom({ value, source: 'roll', class: 'other', spreads, from: ['lot:1'] });
    const byUse = { housing: sizeOf(8000), retail: sizeOf(2000) };
    const floor: FloorIn = { uses: ['housing', 'retail'], total: null, byUse, known: null };
    const things = Array.from({ length: 50 }, () => authorised(8, floor));
    const range = (context = CONTEXT) =>
      cellOf(readings(things, context), 'work/mixed-floor', '5-9')!;
    const [apart, at] = [range({ ...CONTEXT, spreads }), range()];
    expect(apart.value).toBe(0.2);
    expect(apart.low).toBeGreaterThan(at.low!);
    expect(apart.low).toBeLessThan(0.2);
    expect(apart.high).toBeLessThan(at.high!);
    expect(apart.high).toBeGreaterThan(0.2);
  });

  it('reads those authorised in the window, ranged by the days that move one in or out', () => {
    const shop = floorOf({ housing: 900, retail: 100 });
    const homes = floorOf({ housing: 900 });
    const things = [
      authorised(1, shop),
      authorised(1, homes, ['2005-01-01', '2004-12-31']),
      authorised(1, homes, ['2004-12-31', '2005-01-01']),
      authorised(1, shop, '2004-06-01')
    ];
    expect(cell(things, 'mixed-buildings', '1')).toMatchObject({
      ...{ value: 0.5, low: 1 / 3, high: 1, n: 2 }
    });
  });

  it('needs nothing but floor', () => {
    expect(mixed.lines.map((l) => [l.id, l.needs, l.yearly, l.manyRecords])).toEqual([
      ['work/mixed-buildings', ['floor-area'], false, true],
      ['work/mixed-floor', ['floor-area'], false, true]
    ]);
  });
});

describe('the committed record', () => {
  let got: Reading[];
  beforeAll(() => {
    const { history, context } = theRecord(resolve(import.meta.dirname, '../../..'));
    got = mixed.read(history, context);
  }, 120_000);

  it('has 1 in 55 single homes mixed and 4 in 5 buildings of 50 homes or more', () => {
    for (const [homes, share] of [
      ['1', 0.018],
      ['50-199', 0.798],
      ['200+', 0.85]
    ] as const) {
      const { value } = cellOf(got, 'work/mixed-buildings', homes)!;
      expect(Math.abs(value! - share)).toBeLessThanOrEqual(0.01);
    }
  });
});
