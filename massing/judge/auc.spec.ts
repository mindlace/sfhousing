import { describe, expect, it } from 'vitest';
import { auc } from './auc';

describe('auc', () => {
  it('computes AUC with ties as the Mann-Whitney statistic', () => {
    // Pairs (simulated, real): 0.4 > 0.1, 0.4 = 0.4 (half), 0.9 beats both: 3.5 of 4.
    expect(auc([0.1, 0.4, 0.4, 0.9], [0, 0, 1, 1])).toBeCloseTo(0.875, 6);
  });

  it('reads 1 when every simulated row scores above every real one, 0 when below', () => {
    expect(auc([0.1, 0.2, 0.8, 0.9], [0, 0, 1, 1])).toBe(1);
    expect(auc([0.8, 0.9, 0.1, 0.2], [0, 0, 1, 1])).toBe(0);
  });

  it('reads 0.5 when every score is the same', () => {
    expect(auc([0.3, 0.3, 0.3, 0.3, 0.3], [0, 1, 0, 1, 1])).toBe(0.5);
  });

  it('does not depend on the order of the rows', () => {
    const scores = [0.2, 0.7, 0.7, 0.1, 0.5, 0.9];
    const labels = [0, 1, 0, 0, 1, 1];
    // Pairs: 0.7 vs (0.2, 0.7, 0.1) = 2.5; 0.5 vs = 2; 0.9 vs = 3: 7.5 of 9.
    expect(auc(scores, labels)).toBeCloseTo(7.5 / 9, 12);
    expect(auc([...scores].reverse(), [...labels].reverse())).toBeCloseTo(7.5 / 9, 12);
  });

  it('refuses a score that is not finite and a label other than 0 or 1', () => {
    expect(() => auc([0.1, NaN], [0, 1])).toThrow(/finite/);
    expect(() => auc([0.1, Infinity], [0, 1])).toThrow(/finite/);
    expect(() => auc([0.1, 0.2], [0, 2])).toThrow(/label/);
    expect(() => auc([0.1, 0.2], [0, 0.5])).toThrow(/label/);
  });

  it('is undefined (NaN) when one class is missing', () => {
    expect(auc([0.1, 0.2], [1, 1])).toBeNaN();
    expect(auc([], [])).toBeNaN();
  });
});
