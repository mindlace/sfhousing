import { describe, expect, it } from 'vitest';
import { REACH } from '../../../reference/sizes/range';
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

  it('is of buildings with floor: one of none, as a garage, is in no group and no count', () => {
    const garage: FloorIn = { uses: [], total: exactly(0), byUse: {}, known: null };
    const got = readings([authorised(floorOf({ office: 2000 })), authorised(garage)]);
    const cell = { low: 0, high: 0, n: 1, unsized: 0 };
    expect(cellOf(got, 'work/buildings-by-size', 'under 1,000')).toMatchObject(cell);
    expect(cellOf(got, 'work/buildings-by-size', '1,000-4,999')).toMatchObject({ value: 1, n: 1 });
  });

  it('ranges the shares by where chance would put the buildings with no total', () => {
    const none: FloorIn = { uses: ['office'], total: null, byUse: {}, known: null };
    const things = [2000, 3000, 6000, 7000].map((office) => authorised(floorOf({ office })));
    things.push(...Array.from({ length: 4 }, () => authorised(none)));
    // Of the four, two would be in the group, and one more or less by one standard error.
    const got = cellOf(readings(things), 'work/buildings-by-size', '1,000-4,999')!;
    expect(got).toMatchObject({ value: 0.5, n: 8, unsized: 4 });
    expect(got.low).toBeCloseTo((2 + 2 - REACH) / 8, 10);
    expect(got.high).toBeCloseTo((2 + 2 + REACH) / 8, 10);
    const empty = cellOf(readings(things), 'work/buildings-by-size', '500,000+');
    expect(empty).toMatchObject({ value: 0, low: 0, high: 0 });
    const alone = readings(things, { ...CONTEXT, ranges: false });
    expect(cellOf(alone, 'work/buildings-by-size', '1,000-4,999')).toMatchObject({
      ...{ value: 0.5, low: 0.5, high: 0.5 }
    });
  });

  it('puts no more buildings in a group than have no total', () => {
    const none: FloorIn = { uses: ['office'], total: null, byUse: {}, known: null };
    const things = [2000, 6000].map((office) => authorised(floorOf({ office })));
    // One building, half in the group: chance reaches 0.64 either way, and it is there or not.
    const got = cellOf(
      readings([...things, authorised(none)]),
      'work/buildings-by-size',
      '1,000-4,999'
    );
    expect(got).toMatchObject({ value: 0.5, low: 1 / 3, high: 2 / 3 });
  });

  it('ranges the largest share by the buildings with no size, each at the middle of its use', () => {
    const none: FloorIn = { uses: ['office'], total: null, byUse: {}, known: null };
    const sized = [{ office: 6000 }, { office: 4000 }, { retail: 1000 }];
    const things = sized.map((byUse) => authorised(floorOf(byUse)));
    const largest = (more: FloorIn, context = CONTEXT) =>
      cellOf(readings([...things, authorised(more)], context), 'work/largest-share', '1%');
    // 6,000 of 11,000, and of 16,000 with offices of 5,000 more.
    expect(largest(none)).toMatchObject({ value: 6000 / 11_000, low: 6000 / 16_000 });
    // What is known of it is kept, and it gains a shop of 1,000.
    const partly: FloorIn = {
      ...none,
      uses: ['office', 'retail'],
      byUse: { office: exactly(500) }
    };
    expect(largest(partly)).toMatchObject({
      ...{ value: 6000 / 11_500, low: 6000 / 12_500, n: 4, unsized: 1 }
    });
    // No more than its total leaves.
    expect(largest({ ...partly, total: exactly(700) })).toMatchObject({ low: 6000 / 11_700 });
    // Floor of unknown use is the floor of the offices it holds.
    const unsaid: FloorIn = {
      ...{ uses: ['office', 'unknown'], total: exactly(3000), byUse: { unknown: exactly(3000) } },
      known: null
    };
    expect(largest(unsaid)).toMatchObject({ value: 6000 / 11_000, low: 6000 / 14_000 });
    expect(largest(none, { ...CONTEXT, ranges: false })).toMatchObject({ low: 6000 / 11_000 });
  });

  it('ranges the largest share up by the buildings with no size, each at next to no floor', () => {
    const none: FloorIn = { uses: ['office'], total: null, byUse: {}, known: null };
    const things = [1000, ...Array(9).fill(100)].map((office) => authorised(floorOf({ office })));
    const tenth = (...more: FloorIn[]) =>
      cellOf(
        readings([...things, ...more.map((floor) => authorised(floor))]),
        'work/largest-share',
        '10%'
      )!;
    // The largest of ten is 1,000 of 1,900; of eleven it is the largest two.
    const got = tenth(none);
    expect(got).toMatchObject({ value: 1000 / 1900, low: 1000 / 1900, n: 11, unsized: 1 });
    expect(got.high).toBeCloseTo(1100 / 1900, 3);
    // One that has nothing to gain is no building that holds work space for sure.
    expect(tenth({ ...none, uses: ['retail'] })).toMatchObject({ high: 1000 / 1900 });
    expect(tenth({ ...none, total: exactly(0) })).toMatchObject({ high: 1000 / 1900 });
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
