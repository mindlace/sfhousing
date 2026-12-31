import { describe, expect, it } from 'vitest';
import { exactly, floorOf } from '../../lib/floor';
import type { FloorIn, Thing } from '../../lib/form';
import { building, cellOf, CONTEXT, historyOf, type Days } from '../../test/make';
import { size } from './size';

const authorised = (floor?: FloorIn, day: Days = '2010-05-01', homes = 0): Thing =>
  building({ homes, floor, events: { authorised: day } });
const readings = (things: Thing[], context = CONTEXT) => size.read(historyOf(things), context);
const values = (things: Thing[], line: string) =>
  readings(things)
    .filter((r) => r.line === `work/${line}`)
    .map((r) => r.value);
const ranged = (squareFeet: number, low: number, high: number): FloorIn => {
  const total = { ...exactly(squareFeet), low, high };
  return { uses: ['office'], total, byUse: { office: total }, known: null };
};

describe('the sizes of buildings with work space', () => {
  it('shares buildings without homes over the sizes, each bound in the group above', () => {
    const totals = [999, 1000, 4999.5, 5000, 25_000, 99_999, 100_000, 499_999, 500_000, 900_000];
    const things = [
      ...totals.map((office) => authorised(floorOf({ office }))),
      authorised(floorOf({ housing: 9000, retail: 900 }), '2010-05-01', 8)
    ];
    expect(values(things, 'buildings-by-size')).toEqual([0.1, 0.2, 0.1, 0.2, 0.2, 0.2]);
  });

  it('puts a building whose range spans 25,000 in both groups at the ends', () => {
    const got = readings([
      authorised(ranged(26_000, 24_000, 30_000)),
      authorised(ranged(50_000, 40_000, 60_000))
    ]);
    expect(cellOf(got, 'work/buildings-by-size', '5,000-24,999')).toMatchObject({
      ...{ value: 0, low: 0, high: 0.5, n: 2 }
    });
    expect(cellOf(got, 'work/buildings-by-size', '25,000-99,999')).toMatchObject({
      ...{ value: 1, low: 0.5, high: 1 }
    });
  });

  it('counts a building with no total, and leaves it out of the shares', () => {
    const none: FloorIn = { uses: ['office'], total: null, byUse: {}, known: null };
    const tower = authorised(floorOf({ office: 2000 }));
    const got = readings([tower, authorised(none), authorised({ ...none, sameAs: tower.id })]);
    expect(cellOf(got, 'work/buildings-by-size', '1,000-4,999')).toMatchObject({
      ...{ value: 1, n: 3, unsized: 1 }
    });
    expect(cellOf(got, 'work/largest-share', '1%')).toMatchObject({ value: 1, n: 3, unsized: 1 });
  });

  it('gives the largest 1% of 40 buildings as the largest one', () => {
    const things = Array.from({ length: 40 }, (_, i) =>
      authorised(floorOf({ office: i === 7 ? 6100 : 100 }))
    );
    // One, two and four of the 40, of 10,000 square feet.
    expect(values(things, 'largest-share')).toEqual([0.61, 0.62, 0.64]);
  });

  it('takes the work space of a mixed building, not its homes or its unknown use', () => {
    const things = [
      authorised(floorOf({ housing: 90_000, retail: 3000, unknown: 500 }), '2010-05-01', 90),
      authorised(floorOf({ office: 1000 })),
      authorised(floorOf({ housing: 9000 }), '2010-05-01', 8)
    ];
    const got = readings(things);
    expect(cellOf(got, 'work/largest-share', '1%')).toMatchObject({ value: 0.75, n: 2 });
  });

  it('ranges the largest share by the ends of the sizes and by the days in doubt', () => {
    const large = authorised(ranged(6000, 3000, 9000));
    const small = authorised(ranged(4000, 3000, 6000));
    const late = authorised(floorOf({ office: 10_000 }), ['2004-12-31', '2005-01-02']);
    expect(cellOf(readings([large, small]), 'work/largest-share', '1%')).toMatchObject({
      ...{ value: 0.6, low: 0.5, high: 0.6 }
    });
    // 10,000 of the 20,000 once the late one is in.
    expect(cellOf(readings([large, small, late]), 'work/largest-share', '10%')).toMatchObject({
      ...{ value: 0.6, low: 0.5, high: 0.6, n: 2 }
    });
    const alone = readings([large, small], { ...CONTEXT, ranges: false });
    expect(cellOf(alone, 'work/largest-share', '1%')).toMatchObject({ low: 0.6, high: 0.6 });
  });

  it('needs what the table says', () => {
    expect(size.lines.map((l) => [l.id, l.needs, l.yearly, l.manyRecords])).toEqual(
      ['work/buildings-by-size', 'work/largest-share'].map((id) => [
        ...[id, ['floor-area', 'buildings-without-homes'], false, true]
      ])
    );
  });
});
