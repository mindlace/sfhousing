import { describe, expect, it } from 'vitest';
import type { Thing } from '../lib/form';
import { building, cellOf, CONTEXT, historyOf } from '../test/make';
import { irregularity, irregularityOf } from './irregularity';

const readings = (things: Thing[], from = CONTEXT.from, until = CONTEXT.until) =>
  irregularity.read(historyOf(things), { from, until, blocks: 0 });
const authorised = (homes: number, ...days: [string, ...string[]]) =>
  building({ homes, events: { authorised: days } });

describe('irregularity', () => {
  it('reads the three measures of a series', () => {
    expect(irregularityOf([10, 30], 500)).toEqual({
      varianceRatio: 0.4,
      yearOnYear: 1,
      followsLast: -0.5
    });
  });

  it('has nothing to divide by when no year differs', () => {
    expect(irregularityOf([7, 7, 7], 49)).toEqual({
      varianceRatio: 0,
      yearOnYear: null,
      followsLast: null
    });
    expect(irregularityOf([0, 0], 0)).toEqual({
      varianceRatio: null,
      yearOnYear: null,
      followsLast: null
    });
    expect(irregularityOf([5], 25).varianceRatio).toBeNull();
  });

  it('reads homes a year against the squares of the buildings in them', () => {
    const got = readings(
      [authorised(10, '2010-01-01'), authorised(30, '2011-01-01')],
      '2010-01-01',
      '2011-12-31'
    );
    // squares a year: (100 + 900) / 2 = 500
    expect(cellOf(got, 'irregularity/homes-authorised', 'variance-ratio')).toMatchObject({
      value: 0.4,
      low: 0.4,
      high: 0.4,
      n: 2
    });
    expect(cellOf(got, 'irregularity/homes-authorised', 'follows-last')!.value).toBe(-0.5);
    expect(cellOf(got, 'irregularity/homes-completed', 'variance-ratio')!.value).toBeNull();
  });

  it('ranges over the value and the readings on the low and the high series', () => {
    // value [10, 30]; low [10, 0]; high [40, 30]
    const got = readings(
      [authorised(10, '2010-01-01'), authorised(30, '2011-01-01', '2010-12-30')],
      '2010-01-01',
      '2011-12-31'
    );
    const ratio = cellOf(got, 'irregularity/homes-authorised', 'variance-ratio')!;
    expect(ratio).toMatchObject({ value: 0.4, low: 0.1, high: 0.4 });
    for (const r of got.filter((r) => r.value !== null)) {
      expect(r.low).toBeLessThanOrEqual(r.value!);
      expect(r.high).toBeGreaterThanOrEqual(r.value!);
    }
  });

  it('reads the largest tenth of ten buildings', () => {
    const things = [100, 1, 1, 1, 1, 1, 1, 1, 1, 1].map((homes) => authorised(homes, '2010-01-01'));
    const got = readings(things);
    expect(cellOf(got, 'irregularity/largest-share', '10%')).toMatchObject({
      value: 100 / 109,
      n: 10
    });
    expect(cellOf(got, 'irregularity/largest-share', '1%')!.value).toBe(100 / 109);
  });

  it('takes five buildings of a hundred as the largest twentieth', () => {
    const things = Array.from({ length: 100 }, (_, i) => authorised(i < 6 ? 2 : 1, '2010-01-01'));
    expect(cellOf(readings(things), 'irregularity/largest-share', '5%')!.value).toBe(10 / 106);
  });

  it('gives the range of the largest share by the buildings certainly and possibly in the window', () => {
    const got = readings([
      authorised(30, '2010-01-01'),
      authorised(10, '2010-01-01'),
      authorised(60, '2005-01-03', '2004-12-30'),
      authorised(20, '2004-12-30', '2005-01-03')
    ]);
    // value: 60, 30, 10; low: 30, 10; high: all four
    expect(cellOf(got, 'irregularity/largest-share', '1%')).toMatchObject({
      value: 0.6,
      low: 0.5,
      high: 0.75
    });
  });

  it('gives no value with no buildings', () => {
    expect(cellOf(readings([]), 'irregularity/largest-share', '1%')).toMatchObject({
      value: null,
      low: null,
      high: null,
      n: 0
    });
  });
});
