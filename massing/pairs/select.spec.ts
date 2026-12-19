import { describe, expect, it } from 'vitest';
import { simplifyToDetail } from '../geom/massing';
import type { StrategyRun } from '../judge/run';
import type { Population } from '../population/types';
import { massingDigest, pairForms, selectPairs, SHEET_BY_BAND, SHOWN_LOTS } from './select';
import { pairsFixture, STRATEGY_IDS, syntheticRuns } from './test-runs';

const { pop, runs } = pairsFixture();

const countBy = <T>(items: T[], key: (item: T) => string): Record<string, number> => {
  const counts: Record<string, number> = {};
  for (const item of items) counts[key(item)] = (counts[key(item)] ?? 0) + 1;
  return counts;
};

describe('choosing the blind pairs', () => {
  it('takes 10 pairs per strategy from the three larger bands on 40 different lots', () => {
    const pairs = selectPairs(runs, pop, 0);
    expect(pairs).toHaveLength(40);
    expect(new Set(pairs.map((p) => p.lotId)).size).toBe(40);
    expect(new Set(pairs.map((p) => p.id)).size).toBe(40);
    for (const strategy of STRATEGY_IDS) {
      const own = pairs.filter((p) => p.strategy === strategy);
      expect(countBy(own, (p) => String(p.band))).toEqual({ '1': 4, '2': 3, '3': 3 });
    }
    const bandOf = new Map(pop.buildings.map((b) => [b.id, b.band]));
    for (const p of pairs) expect(bandOf.get(p.lotId)).toBe(p.band);
  });

  it('puts the real building left and right in about equal numbers, by seed', () => {
    const pairs = selectPairs(runs, pop, 0);
    for (const strategy of STRATEGY_IDS)
      expect(
        countBy(
          pairs.filter((p) => p.strategy === strategy),
          (p) => p.realSide
        )
      ).toEqual({ left: 5, right: 5 });
    expect(selectPairs(runs, pop, 0)).toEqual(pairs);
    const other = selectPairs(runs, pop, 1);
    expect(other.map((p) => `${p.lotId} ${p.realSide}`)).not.toEqual(
      pairs.map((p) => `${p.lotId} ${p.realSide}`)
    );
  });

  it('mixes the strategies in one seeded order', () => {
    const order = selectPairs(runs, pop, 0).map((p) => p.strategy);
    const runsOfOne = order.filter((s, i) => i > 0 && s === order[i - 1]).length;
    // 40 pairs grouped by strategy would repeat 36 times; a shuffle repeats about 10
    expect(runsOfOne).toBeLessThan(20);
    expect(new Set(order.slice(0, 10)).size).toBeGreaterThan(1);
  });

  it('pins each side by the digest of the form the judge measures', () => {
    for (const p of selectPairs(runs, pop, 0)) {
      const forms = pairForms(p, pop, runs);
      expect(massingDigest(forms.real)).toBe(p.realDigest);
      expect(massingDigest(forms.simulated)).toBe(p.simulatedDigest);
      expect(p.realDigest).toMatch(/^[0-9a-f]{64}$/);
      const real = pop.buildings.find((b) => b.id === p.lotId)!;
      expect(forms.real).toEqual(simplifyToDetail(real.massing));
      expect(forms.lot).toBe(real.lot);
    }
  });

  it('leaves out the 16 lots already shown to the partner', () => {
    expect(SHOWN_LOTS.size).toBe(16);
    expect(SHOWN_LOTS.has('0346001')).toBe(true);
    expect(SHOWN_LOTS.has('1779027')).toBe(true);
    // the synthetic lots renamed to the shown ones, in the larger bands
    const shown = [...SHOWN_LOTS];
    const larger = pop.buildings.filter((b) => b.band > 0).slice(0, 16);
    const renamed: Population = {
      ...pop,
      buildings: pop.buildings.map((b) => {
        const k = larger.indexOf(b);
        return k < 0 ? b : { ...b, id: shown[k], lot: { ...b.lot, id: shown[k] } };
      })
    };
    const renamedRuns = syntheticRuns(renamed);
    for (const seed of [0, 1, 2])
      for (const p of selectPairs(renamedRuns, renamed, seed))
        expect(SHOWN_LOTS.has(p.lotId)).toBe(false);
  });

  it('takes only lots where the strategy gave a valid building of another shape', () => {
    const larger = pop.buildings.filter((b) => b.band > 0);
    const broken = new Set(larger.filter((_, k) => k % 2 === 0).map((b) => b.id));
    const realByLot = new Map(pop.buildings.map((b) => [b.id, b.massing]));
    const spoiled: StrategyRun[] = runs.map((run, index) => ({
      ...run,
      lots: run.lots.map((lot, k) => {
        if (!broken.has(lot.lotId)) return lot;
        const kind = (k + index) % 4;
        if (kind === 0) return { ...lot, output: null, massing: null };
        if (kind === 1) return { ...lot, invalidReason: 'not a height field', massing: null };
        if (kind === 2) return { ...lot, error: 'threw', output: null, massing: null };
        // the real building's own shape
        return { ...lot, massing: realByLot.get(lot.lotId)! };
      })
    }));
    const pairs = selectPairs(spoiled, pop, 0);
    expect(pairs).toHaveLength(40);
    for (const p of pairs) expect(broken.has(p.lotId)).toBe(false);
  });

  it('leaves out lots used by an earlier set', () => {
    const first = selectPairs(runs, pop, 0);
    const second = selectPairs(runs, pop, 1, { exclude: new Set(first.map((p) => p.lotId)) });
    const used = new Set(first.map((p) => p.lotId));
    expect(second).toHaveLength(40);
    for (const p of second) expect(used.has(p.lotId)).toBe(false);
  });

  it('says when a band has too few lots for the pairs', () => {
    const few = { ...pop, buildings: pop.buildings.slice(0, 40) };
    expect(() => selectPairs(syntheticRuns(few), few, 0)).toThrow(/too few lots/);
  });

  it('draws 20 pairs of one strategy by the sheet plan, ten real on each side', () => {
    const pairs = selectPairs([runs[1]], pop, 0, { byBand: SHEET_BY_BAND });
    expect(pairs).toHaveLength(20);
    expect([1, 2, 3].map((band) => pairs.filter((p) => p.band === band).length)).toEqual([8, 6, 6]);
    expect(pairs.filter((p) => p.realSide === 'left')).toHaveLength(10);
    expect(new Set(pairs.map((p) => p.lotId)).size).toBe(20);
  });

  it('keeps the default plan of ten a strategy', () => {
    expect(selectPairs(runs, pop, 0)).toHaveLength(10 * runs.length);
  });
});
