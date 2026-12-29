import { describe, expect, it } from 'vitest';
import { crps, quantile } from './crps';

/** The score the long way, over every pair of runs. */
function slow(runs: number[], truth: number): number {
  const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
  const pairs = runs.flatMap((a) => runs.map((b) => Math.abs(a - b)));
  return mean(runs.map((x) => Math.abs(x - truth))) - mean(pairs) / 2;
}

describe('the score of a spread of runs', () => {
  it('is the miss less half the spread', () => {
    expect(crps([0, 10], 5)).toBe(2.5);
    expect(crps([5, 5], 5)).toBe(0);
    expect(crps([3], 5)).toBe(2);
  });

  it('agrees with the sum over all pairs, in any order', () => {
    const runs = [9, 1, 4, 4, 25, 0, 7];
    expect(crps(runs, 6)).toBeCloseTo(slow(runs, 6), 10);
    expect(runs).toEqual([9, 1, 4, 4, 25, 0, 7]);
  });

  it('is exactly 0 for runs that all give the truth, whatever the number', () => {
    for (const x of [0.1, 1 / 3, 0.7, 2.6789e-3])
      expect(crps(Array<number>(100).fill(x), x)).toBe(0);
  });

  it('rewards a spread that holds the truth over a wrong single number', () => {
    expect(crps([0, 10], 5)).toBeLessThan(crps([0], 5));
  });
});

describe('a quantile', () => {
  it('lies linearly between ranks', () => {
    expect(quantile([0, 10], 0.1)).toBe(1);
    expect(quantile([0, 10], 0.9)).toBe(9);
    expect(quantile([1, 2, 6], 0.5)).toBe(2);
    expect(quantile([1, 2, 6], 1)).toBe(6);
    expect(quantile([4], 0.1)).toBe(4);
  });
});
