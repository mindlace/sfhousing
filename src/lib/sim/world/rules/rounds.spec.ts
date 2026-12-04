import { describe, expect, it } from 'vitest';
import { drawOn, P, roundEntity, streamOf } from './rng';
import { wins } from './rounds';

describe('wins', () => {
  it("is the ROUND draw on the round pool's stream of the row, below the odds", () => {
    const u = drawOn(streamOf(12345, roundEntity('state-ahsc'), 20800), P.ROUND, 0);
    expect(wins(12345, 'state-ahsc', 20800, u + 1e-9)).toBe(true);
    expect(wins(12345, 'state-ahsc', 20800, u)).toBe(false);
  });
  it('gives the same answer for the same inputs', () => {
    for (const s of [0, 1, 0xffffffff, 987654321]) {
      expect(wins(s, 'federal-tax-credits', 20800, 0.5)).toBe(
        wins(s, 'federal-tax-credits', 20800, 0.5)
      );
    }
  });
  it('wins over many streams in the share of the odds', () => {
    let won = 0;
    for (let s = 0; s < 20000; s++) if (wins(s, 'federal-tax-credits', 20800, 0.3)) won++;
    expect(Math.abs(won / 20000 - 0.3)).toBeLessThan(0.015);
  });
  it('always wins at odds 1 and never at odds 0', () => {
    let all = true;
    let none = true;
    for (let s = 0; s < 1000; s++) {
      if (!wins(s, 'state-ahsc', 20800, 1)) all = false;
      if (wins(s, 'state-ahsc', 20800, 0)) none = false;
    }
    expect(all).toBe(true);
    expect(none).toBe(true);
  });
  it('draws apart for another pool or another day', () => {
    let pool = false;
    let day = false;
    for (let s = 0; s < 1000; s++) {
      const base = wins(s, 'state-ahsc', 20800, 0.5);
      if (base !== wins(s, 'state-prop-1-2026', 20800, 0.5)) pool = true;
      if (base !== wins(s, 'state-ahsc', 20801, 0.5)) day = true;
    }
    expect(pool).toBe(true);
    expect(day).toBe(true);
  });
});
