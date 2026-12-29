import { beforeAll, describe, expect, it } from 'vitest';
import type { ChoiceModel } from '../../src/lib/sim/choice/types';
import { dayOf } from './days';
import { conditionsOf, miniCity } from './mini';
import { priceSteps } from './prices';

describe('the prices the engine reads', () => {
  let choice: ChoiceModel;
  beforeAll(async () => {
    choice = (await miniCity()).today.calibration.choice!;
  });
  const asOf = dayOf('2004-12-31');
  const months = ['2005-01', '2005-02', '2005-12', '2006-01', '2006-02', '2007-01'];
  const stepsOf = (of: (at: string) => [cost: number, price: number]) =>
    priceSteps(
      choice.prices[0].value,
      choice.parts.shares,
      months.map((at) => conditionsOf(at, ...of(at))),
      asOf
    );

  it('dates the first price step on the start day and one each January after', () => {
    const days = stepsOf(() => [100, 100]).map((s) => s.from);
    expect(days).toEqual([asOf, dayOf('2006-01-01'), dayOf('2007-01-01')]);
  });

  it('scales value by home price and cost by the cost index and by nothing else', () => {
    const shipped = choice.prices[0].value;
    const [first, second] = stepsOf((at) => (at < '2006' ? [80, 50] : [100, 100]));
    expect(second.value).toEqual(shipped);
    for (const [id, anchor] of Object.entries(shipped.anchors)) {
      const got = first.value.anchors[id as keyof typeof shipped.anchors];
      expect(got.valuePerHome).toBe(Math.round(anchor.valuePerHome * 0.5));
      // Whole dollars, the shares summing to 1 as nearly as they are written.
      expect(Math.abs(got.costPerHome - anchor.costPerHome * 0.8)).toBeLessThanOrEqual(1);
      expect({ ...got, valuePerHome: 0, costPerHome: 0 }).toEqual({
        ...anchor,
        valuePerHome: 0,
        costPerHome: 0
      });
    }
    expect(first.value.carrying).toEqual(shipped.carrying);
    expect(first.value.aboveTopCostRatio).toBe(shipped.aboveTopCostRatio);
  });

  it('keeps the last figure known when a January has none, and needs a first', () => {
    const known = conditionsOf('2005-01', 80, 50);
    const blank = { ...conditionsOf('2006-01', 1, 1), homePriceCounty: null };
    const run = (conditions: (typeof known)[]) =>
      priceSteps(choice.prices[0].value, choice.parts.shares, conditions, asOf);
    const [first, second] = run([known, blank]);
    expect(second.value.anchors.A.valuePerHome).toBe(first.value.anchors.A.valuePerHome);
    expect(() => run([blank])).toThrow('no figure by 2006-01');
  });
});
