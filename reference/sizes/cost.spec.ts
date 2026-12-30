import { describe, expect, it } from 'vitest';
import { costsOf, decadeOf, isCostFar } from './cost';
import { building, made, spreads } from './sources-fixture';

const claims = (...figures: Record<string, number>[]) => ({
  claims: figures.map((f) => ({ figures: f }))
});

describe('costsOf', () => {
  it('takes the revised cost where there is one, else the estimated, at its largest', () => {
    const costs = costsOf(
      new Map([
        ['permit:1', claims({ estimatedCost: 900, revisedCost: 500 }, { estimatedCost: 700 })],
        ['permit:2', claims({ estimatedCost: 700 }, { estimatedCost: 900, stories: 2 })],
        ['permit:3', claims({ estimatedCost: 900, revisedCost: 0 })],
        ['permit:4', claims({ estimatedCost: 0 }, { stories: 2 })]
      ])
    );
    expect([...costs]).toEqual([
      ['permit:1', 500],
      ['permit:2', 900],
      ['permit:3', 900]
    ]);
  });
});

describe('a cost of 1 dollar', () => {
  it('is a blank filled in, and no cost', () => {
    const costs = costsOf(
      new Map([
        ['permit:1', claims({ estimatedCost: 1 })],
        ['permit:2', claims({ estimatedCost: 900, revisedCost: 1 })],
        ['permit:3', claims({ estimatedCost: 1, revisedCost: 900 })],
        ['permit:4', claims({ estimatedCost: 2 })]
      ])
    );
    expect([...costs]).toEqual([
      ['permit:2', 900],
      ['permit:3', 900],
      ['permit:4', 2]
    ]);
  });
});

describe('isCostFar', () => {
  const filed = (day: string) => made(building({ filed: day })[0]);
  const isFar = (cost: number | null | undefined, day = '2013-01-01') =>
    isCostFar({ cost, summary: filed(day) }, 1_000, spreads);

  it('goes by the decade that the permit was filed in', () => {
    expect(decadeOf(filed('2009-12-31'))).toBe('2000');
    expect(decadeOf(filed('2010-01-01'))).toBe('2010');
  });

  it('is so at more than 4 times past either end of the band of the decade', () => {
    // 100 to 400 dollars a square foot.
    expect([24_999, 25_000, 1_600_000, 1_600_001].map((cost) => isFar(cost))).toEqual([
      true,
      false,
      false,
      true
    ]);
  });

  it('goes by the band of all years where the decade has none', () => {
    // 50 to 500.
    const costs = [12_499, 12_500, 2_000_000, 2_000_001];
    expect(costs.map((cost) => isFar(cost, '1988-08-31'))).toEqual([true, false, false, true]);
  });

  it('says nothing with no cost', () => {
    expect([isFar(null), isFar(undefined)]).toEqual([false, false]);
  });
});
