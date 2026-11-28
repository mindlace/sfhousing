// The money bounds the grouped serving scan keeps its thresholds and decisions by
// (`watchMoney`, `boundsHold`): while every pool a decision compared stays within its bounds, the
// award rules decide exactly as they did.
import { describe, expect, it } from 'vitest';
import { mulberry32 } from '$lib/generator/seed';
import { PROTOTYPES } from '$lib/sim/finance';
import {
  asksOf,
  awardPasses,
  boundsHold,
  financeIndexOf,
  holdOf,
  watchMoney
} from '$lib/sim/world/rules/funding';
import { dayOf } from '../dates';
import { benchBaseline, withBenchFunding } from '../fixtures/bench-finance';

const A = dayOf(2026, 1, 1);

describe('watchMoney and boundsHold', () => {
  it('records nothing for a computation that compares no money; such bounds always hold', () => {
    const avail = (): number => 5;
    const { value, bounds } = watchMoney(avail, () => 7);
    expect(value).toBe(7);
    expect(bounds.pools).toEqual([]);
    expect(boundsHold(bounds, () => -1)).toBe(true);
  });

  it('watches do not nest, and a failed watch is released', () => {
    const avail = (): number => 0;
    expect(() => watchMoney(avail, () => watchMoney(avail, () => 0))).toThrow(/do not nest/);
    expect(watchMoney(avail, () => 1).value).toBe(1);
  });

  it('while the bounds hold, holdOf and awardPasses decide as they did (random money)', () => {
    const fin = withBenchFunding(benchBaseline(A), A);
    const f = financeIndexOf(fin);
    const affordable = fin.programmes
      .map((g, i) => (g.reach === 'affordable' ? i : -1))
      .filter((i) => i >= 0);
    const rng = mulberry32(0xb0d5);
    let held = 0;
    let broken = 0;
    for (let n = 0; n < 1500; n++) {
      const proto = PROTOTYPES[Math.floor(rng() * PROTOTYPES.length)];
      let bundle = affordable.filter(() => rng() < 0.6);
      if (bundle.length === 0) bundle = [affordable[0]];
      const units = 1 + Math.floor(rng() * 400);
      const asks = asksOf(f, 'affordable', bundle, proto, units);
      const draw = (q: number): number => {
        const ask = asks.get(q) ?? Math.floor(rng() * 1e8);
        const r = rng();
        return r < 0.1 ? ask : r < 0.15 ? 0 : Math.floor(2 * ask * rng());
      };
      const money = fin.pools.map((_, q) => draw(q));
      const avail = (q: number): number => money[q];
      const hold = watchMoney(avail, () => holdOf(bundle, 'affordable', proto, units, avail, f));
      const pass = watchMoney(avail, () =>
        awardPasses(bundle, 'affordable', proto, units, avail, f)
      );
      // Move one pool's money, as a hold or an award would, and ask again.
      const q = Math.floor(rng() * money.length);
      money[q] = rng() < 0.5 ? money[q] - Math.floor(rng() * (asks.get(q) ?? 1e6)) : draw(q);
      if (boundsHold(hold.bounds, avail)) {
        held++;
        expect(holdOf(bundle, 'affordable', proto, units, avail, f), `case ${n}`).toEqual(
          hold.value
        );
      } else broken++;
      if (boundsHold(pass.bounds, avail))
        expect(awardPasses(bundle, 'affordable', proto, units, avail, f), `case ${n}`).toBe(
          pass.value
        );
    }
    // Not vacuous: the bounds both stand and break.
    expect(held).toBeGreaterThan(200);
    expect(broken).toBeGreaterThan(50);
  });
});
