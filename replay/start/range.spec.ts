import { describe, expect, it } from 'vitest';
import { centileOf, heldBy } from './range';

describe('how far off floor is', () => {
  const off = [
    { ratio: 3, weight: 1 },
    { ratio: 1, weight: 6 },
    { ratio: 0.5, weight: 3 }
  ];

  it('is held by weight', () => {
    expect(heldBy(off, { low: 1, high: 2 })).toBeCloseTo(0.6);
    expect(heldBy(off, { low: 0.5, high: 1 })).toBeCloseTo(0.9);
  });

  it('has its centiles by weight, in whatever order it is given', () => {
    expect([0.1, 0.5, 0.95].map((share) => centileOf(off, share))).toEqual([0.5, 1, 3]);
    expect(centileOf([], 0.5)).toBeNaN();
  });
});
