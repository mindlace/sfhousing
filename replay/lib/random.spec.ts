import { describe, expect, it } from 'vitest';
import { pick, poisson, seeded } from './random';

describe('seeded draws', () => {
  it('gives the same draws for the same seed, others for another', () => {
    expect([1, 1].map((s) => seeded(s)())).toEqual([seeded(1)(), seeded(1)()]);
    expect(seeded(1)()).not.toBe(seeded(2)());
  });

  it('is mulberry32, in [0, 1)', () => {
    expect(seeded(1)()).toBeCloseTo(0.6270739405881613, 15);
    const draw = seeded(7);
    const draws = Array.from({ length: 1000 }, draw);
    expect(draws.every((d) => d >= 0 && d < 1)).toBe(true);
  });

  it('draws counts around their mean, for small and large means', () => {
    for (const mean of [3, 2000]) {
      const draw = seeded(11);
      const counts = Array.from({ length: 400 }, () => poisson(mean, draw));
      const average = counts.reduce((a, b) => a + b, 0) / counts.length;
      expect(Math.abs(average - mean)).toBeLessThan(4 * Math.sqrt(mean / counts.length));
    }
    expect(poisson(0, seeded(1))).toBe(0);
  });

  it('picks by the draw, and refuses an empty list', () => {
    expect([0, 0.5, 0.999].map((d) => pick(['a', 'b', 'c'], () => d))).toEqual(['a', 'b', 'c']);
    expect(() => pick([], seeded(1))).toThrow('nothing to pick from');
  });
});
