import { describe, expect, it } from 'vitest';
import { amountSchema, type Amount } from './form';
import { amountFrom, asOne, rangeOfSum, reach, squareFeetOf, wholeFrom } from './range';
import { both, spread, spreads } from './sources-fixture';

const from = ['lot:0001001'];
type From = Parameters<typeof amountFrom>[0];
const amount = (value: number, source: From['source'], o: Partial<From> = {}): Amount =>
  amountFrom({ value, source, class: 'other', spreads, from, ...o });
const size = (squareFeet: number, low: number, high: number): Amount => ({
  squareFeet,
  low,
  high,
  mark: 'stated',
  source: 'planning',
  from
});

describe('amountFrom', () => {
  it('gives a roll of 100,000 the range 80,000 to 153,846 at a spread of 0.65 to 1.25', () => {
    expect(amount(100_000, 'roll')).toEqual({
      squareFeet: 100_000,
      low: 80_000,
      high: 153_846,
      mark: 'stated',
      source: 'roll',
      from
    });
  });

  it("reads a building's class", () => {
    expect(amount(100_000, 'roll', { class: 'homes-only' })).toMatchObject({
      squareFeet: 100_000,
      low: 66_667,
      high: 200_000
    });
  });

  it("gives Planning's figure its own error, 1.28 times it either way", () => {
    expect(amount(100_000, 'planning')).toMatchObject({
      squareFeet: 100_000,
      low: Math.round(100_000 * Math.exp(-0.256)),
      high: Math.round(100_000 * Math.exp(0.256)),
      mark: 'stated'
    });
  });

  it('turns cubic metres to square feet by the height per floor', () => {
    expect(amount(4_000, 'shape')).toMatchObject({
      squareFeet: 10_764,
      low: Math.round(10_763.9 / 1.6),
      high: Math.round(10_763.9 / 0.5),
      mark: 'estimated'
    });
  });

  it('divides a footprint, added stories and a roll change by their middle', () => {
    expect(amount(10_000, 'footprint')).toMatchObject({
      squareFeet: 8_000,
      low: 5_000,
      high: 12_500,
      mark: 'estimated'
    });
    expect(amount(9_000, 'stories')).toMatchObject({ squareFeet: 4_000, low: 750, high: 9_000 });
    expect(amount(1_700, 'roll-change')).toMatchObject({
      squareFeet: 1_000,
      low: 143,
      high: 1_735
    });
    // Read of something else, it goes by the spread that was measured of that.
    const of = { value: 1_050, source: 'roll-change', class: 'other', spreads } as const;
    const own = amountFrom({ ...of, from: ['lot:1'], by: spreads.moved.rollChange });
    expect(own).toMatchObject({ squareFeet: 1_000, low: 420, high: 2_625 });
  });

  it('gives shops the middle share of the footprint, with its low and high', () => {
    expect(amount(10_000, 'ground-floor')).toMatchObject({
      squareFeet: 3_500,
      low: 900,
      high: 10_400,
      mark: 'estimated'
    });
  });

  it('keeps a share as it was shared out, so that shares add up', () => {
    expect(amount(1_234.5, 'planning-share')).toMatchObject({
      squareFeet: 1_234.5,
      low: 988,
      high: 1_543,
      mark: 'estimated'
    });
  });

  it('keeps the low and high off the size at a few square feet', () => {
    for (const source of ['planning', 'roll', 'footprint', 'ground-floor', 'words'] as const)
      for (const value of [0.4, 1, 2, 3])
        expect(amountSchema.safeParse(amount(value, source)).error).toBeUndefined();
    expect(amount(1, 'planning')).toMatchObject({ squareFeet: 1, low: 0, high: 2 });
  });

  it('holds a stated size inside its range where the source leans one way on nearly every building', () => {
    const lean = { ...spreads, allocation: spread(1.1, 1.3, 1.6) };
    expect(amount(1_100, 'office-allocation', { spreads: lean })).toMatchObject({
      squareFeet: 1_100,
      low: 688,
      high: 1_101
    });
  });

  it('gives a use stated as none 0 and no more', () => {
    expect(amount(0, 'planning')).toMatchObject({ squareFeet: 0, low: 0, high: 0 });
  });

  it('refuses a value that is no size', () => {
    expect(() => amount(-1, 'roll')).toThrow('-1 is no size');
    expect(() => amount(NaN, 'roll')).toThrow('NaN is no size');
  });

  it('gives a value in square feet without its range, so that sources can be compared', () => {
    expect(squareFeetOf(4_000, 'shape', 'other', spreads)).toBeCloseTo(10_763.9);
    expect(squareFeetOf(10_000, 'footprint', 'other', spreads)).toBe(8_000);
    expect(squareFeetOf(10_000, 'roll', 'other', spreads)).toBe(10_000);
  });
});

describe('wholeFrom', () => {
  it('keeps the size, the range and the mark of a total, and says what sized it', () => {
    const total = amount(4_000, 'shape');
    const use = wholeFrom(total, 'one-use');
    expect(use).toEqual({ ...total, source: 'one-use', basis: 'shape' });
    expect(amountSchema.safeParse(use).error).toBeUndefined();
  });

  it('goes back to the first source from a copy of a copy', () => {
    const use = wholeFrom(amount(100_000, 'roll'), 'one-use');
    expect(wholeFrom(use, 'whole-building')).toMatchObject({
      source: 'whole-building',
      basis: 'roll'
    });
  });
});

describe('reach', () => {
  const planning = size(100_000, 80_000, 130_000);

  it('moves the low to a source whose range does not touch it, and says so', () => {
    expect(reach(planning, [size(40_000, 30_000, 60_000)])).toEqual({
      size: { ...planning, low: 40_000 },
      disagree: true
    });
  });

  it('moves the high to a source far above', () => {
    expect(reach(planning, [size(230_000, 180_000, 350_000)])).toEqual({
      size: { ...planning, high: 230_000 },
      disagree: true
    });
  });

  it("leaves the range alone when the other source's range touches it", () => {
    const others = [size(60_000, 40_000, 80_000), size(200_000, 130_000, 300_000)];
    expect(reach(planning, others)).toEqual({ size: planning, disagree: false });
    expect(reach(planning, [])).toEqual({ size: planning, disagree: false });
  });

  it('reaches the furthest of several, each held against the range as it was', () => {
    const others = [size(40_000, 30_000, 60_000), size(20_000, 15_000, 35_000)];
    for (const list of [others, [...others].reverse()])
      expect(reach(planning, list).size.low).toBe(20_000);
  });
});

describe('asOne', () => {
  it('adds up the sizes and their ends, and takes the source of the largest', () => {
    const [large, small] = [amount(9_000, 'roll'), amount(1_000, 'planning')];
    expect(asOne([small, large])).toEqual({
      ...large,
      squareFeet: 10_000,
      low: large.low + small.low,
      high: large.high + small.high
    });
  });

  it('refuses no sizes: they have no source', () => {
    expect(() => asOne([])).toThrow('no sizes');
  });
});

describe('rangeOfSum', () => {
  const width = (r: { low: number; high: number }): number => r.high - r.low;

  it('gives 100 equal sizes a narrower range than their lows and highs added up', () => {
    const one = amount(10_000, 'planning');
    const sum = rangeOfSum(Array(100).fill(one), spreads);
    expect(sum.value).toBe(1_000_000);
    expect(width(sum)).toBeCloseTo((100 * width(one)) / 10, -1);
    expect(sum.low).toBeLessThan(sum.value);
    expect(sum.high).toBeGreaterThan(sum.value);
  });

  it('gives one size its own range', () => {
    for (const source of ['planning', 'roll', 'stories'] as const) {
      const one = amount(10_000, source);
      expect(rangeOfSum([one], spreads)).toEqual({
        value: one.squareFeet,
        low: one.low,
        high: one.high
      });
    }
  });

  it('adds what a source leans by straight, however many sizes there are', () => {
    // The roll is under Planning by a fifth in homes: the true sum is up to a quarter higher.
    const rolls = Array(10_000).fill(amount(10_000, 'roll'));
    const sum = rangeOfSum(rolls, spreads);
    expect(sum.high / sum.value).toBeGreaterThan(1.25);
    expect(sum.high / sum.value).toBeLessThan(1.4);
    expect(sum.low / sum.value).toBeGreaterThan(0.9);
  });

  it("goes by the lean of the source's sums, and not by its middle", () => {
    // Off by nothing in the middle building, but a fifth too high on the large ones.
    const sizes = Array(10_000).fill(amount(12_500, 'footprint'));
    const leaning = {
      ...spreads,
      footprint: both(spread(0.8, 1.25, 2, { n: 10_000, truthOverSizes: 0.8 }))
    };
    const [even, off] = [rangeOfSum(sizes, spreads), rangeOfSum(sizes, leaning)];
    expect(even.low / even.value).toBeGreaterThan(0.94);
    expect(off.low / off.value).toBeGreaterThan(0.78);
    expect(off.low / off.value).toBeLessThan(0.8);
    expect(off.high / off.value).toBeLessThan(1.01);
  });

  it("gives a part of a lot's shape the lean of such parts, and not the shape's", () => {
    const leaning = {
      ...spreads,
      lotShare: spread(0.5, 1.25, 0.8, { n: 10_000, truthOverSizes: 1.5 })
    };
    const over = (source: 'shape' | 'shape-share' | 'footprint-share') => {
      const sizes = Array(10_000).fill({ ...amount(10_000, 'shape-share'), source });
      const { value, high } = rangeOfSum(sizes, leaning);
      return high / value;
    };
    expect(over('shape')).toBeLessThan(1.1);
    expect(over('shape-share')).toBeGreaterThan(1.2);
    expect(over('footprint-share')).toBe(over('shape-share'));
  });

  it('gives shares no lean, since they add up to the figure they are of', () => {
    const shares = Array(10_000).fill(amount(10_000, 'planning-share'));
    const sum = rangeOfSum(shares, spreads);
    expect(sum.low / sum.value).toBeGreaterThan(0.99);
    expect(sum.high / sum.value).toBeLessThan(1.01);
  });

  it('gives a use that is the whole building the lean of what sized the building', () => {
    const roll = amount(10_000, 'roll');
    const rolls = rangeOfSum(Array(10_000).fill(roll), spreads);
    for (const source of ['one-use', 'whole-building'] as const) {
      const whole = wholeFrom(roll, source);
      expect(rangeOfSum(Array(10_000).fill(whole), spreads)).toEqual(rolls);
      const mixed = [...Array(5_000).fill(whole), ...Array(5_000).fill(roll)];
      expect(rangeOfSum(mixed, spreads)).toEqual(rolls);
    }
  });

  it('never closes the range of a scaled source, since its middle is itself measured', () => {
    const many = Array(100_000).fill(amount(9_000, 'stories'));
    const sum = rangeOfSum(many, spreads);
    expect(sum.low / sum.value).toBeLessThan(0.95);
    expect(sum.high / sum.value).toBeGreaterThan(1.05);
    const surer = {
      ...spreads,
      added: { ...spreads.added, stories: spread(1, 2.25, 12, { n: 10_000 }) }
    };
    expect(width(rangeOfSum(many, surer))).toBeLessThan(width(sum));
  });

  it('takes a source with no spread of its own as leaning nowhere', () => {
    const hand: Amount = { ...size(10_000, 9_000, 11_000), source: 'by-hand' };
    expect(rangeOfSum(Array(100).fill(hand), spreads)).toEqual({
      value: 1_000_000,
      low: 990_000,
      high: 1_010_000
    });
  });

  describe('of floor that may not be there at all', () => {
    const doubted = (a: Amount): Amount => ({ ...a, low: 0 });
    const building = doubted(wholeFrom(amount(10_000, 'roll'), 'whole-building'));
    const plan = doubted(amount(10_000, 'planning'));

    it('takes all of it out of the low, however many there are', () => {
      for (const one of [
        building,
        plan,
        doubted(amount(10_000, 'words')),
        doubted(amount(10_000, 'stories')),
        doubted(amount(10_000, 'roll-change'))
      ]) {
        const { value, low, high } = rangeOfSum(Array(100).fill(one), spreads);
        expect([value, low], one.source).toEqual([100 * one.squareFeet, 0]);
        expect(high, one.source).toBe(
          rangeOfSum(Array(100).fill({ ...one, low: 1 }), spreads).high
        );
      }
    });

    it('keeps the root of squares for the parts of a whole that is right', () => {
      const parts: Amount[] = [
        doubted(amount(10_000, 'planning-share-stated')),
        { ...doubted(amount(10_000, 'roll')), mark: 'estimated' },
        wholeFrom({ ...doubted(amount(10_000, 'roll')), mark: 'estimated' }, 'one-use'),
        // Of several uses that fall and grow, how much of the one goes to the other.
        { ...plan, mark: 'estimated' }
      ];
      for (const part of parts)
        expect(rangeOfSum(Array(100).fill(part), spreads).low, part.source).toBeGreaterThan(
          800_000
        );
    });

    it('takes only that out of a mix, and leaves the rest its own range', () => {
      const sure = Array(100).fill(amount(10_000, 'planning'));
      const part = doubted(amount(10_000, 'planning-share-stated'));
      const alone = rangeOfSum([...sure, part], spreads);
      const mixed = rangeOfSum([...sure, part, building, plan], spreads);
      expect(mixed.value).toBe(alone.value + 20_000);
      expect(mixed.low).toBe(alone.low);
    });

    it('does so for sizes that err together: all in doubt as one, or a mix as a list', () => {
      const both = [plan, doubted(amount(5_000, 'words'))];
      const sure = Array(100).fill(amount(10_000, 'planning'));
      const { low } = rangeOfSum(sure, spreads);
      expect(rangeOfSum([...sure, asOne(both)], spreads).low).toBe(low);
      expect(rangeOfSum([...sure, both], spreads).low).toBe(low);
      const more = amount(10_000, 'planning');
      expect(rangeOfSum([...sure, [more, plan]], spreads).low).toBe(
        rangeOfSum([...sure, more], spreads).low
      );
    });
  });

  it('adds up what the sizes of a list are off by, since they err together', () => {
    const own = [amount(10_000, 'planning'), amount(4_000, 'planning')];
    expect(rangeOfSum([own], spreads)).toEqual(rangeOfSum([asOne(own)], spreads));
    expect(rangeOfSum([own], spreads).low).toBeLessThan(rangeOfSum(own, spreads).low);
    expect(rangeOfSum([[]], spreads)).toEqual({ value: 0, low: 0, high: 0 });
  });

  it('gives no sizes a sum of 0', () => {
    expect(rangeOfSum([], spreads)).toEqual({ value: 0, low: 0, high: 0 });
  });
});
