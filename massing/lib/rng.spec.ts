import { describe, expect, it } from 'vitest';
import { rngFor, seededRng } from './rng';

describe('rng', () => {
  it('gives the same stream for the same keys', () => {
    const first = rngFor('lot', 12, 'seed');
    const second = rngFor('lot', 12, 'seed');
    const other = rngFor('lot', 13, 'seed');
    const a = Array.from({ length: 5 }, () => first());
    expect(Array.from({ length: 5 }, () => second())).toEqual(a);
    expect(Array.from({ length: 5 }, () => other())).not.toEqual(a);
  });

  it('stays in [0, 1)', () => {
    const rng = seededRng(7);
    let low = 1;
    let high = 0;
    for (let i = 0; i < 10000; i++) {
      const v = rng();
      low = Math.min(low, v);
      high = Math.max(high, v);
    }
    expect(low).toBeGreaterThanOrEqual(0);
    expect(high).toBeLessThan(1);
  });
});
