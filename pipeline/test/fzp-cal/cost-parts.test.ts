import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { NEUTRAL_COST_PARTS } from '../../../src/lib/sim/choice/types';
import { NOT_SPLIT, PART_IDS, fitCostParts } from '../../lib/fzp-cal/cost-parts';
import { CalibrationError } from '../../lib/fzp-cal/types';

const file = () =>
  JSON.parse(
    readFileSync(resolve(__dirname, '../../enrichment/cost-parts.json'), 'utf8')
  ) as unknown;
const IDS = ['A', 'B', 'C', 'D', 'E'] as const;

describe('fitCostParts', () => {
  const fit = fitCostParts(file());

  it('returns the four parts in order and no further part', () => {
    expect(fit.parts.map((p) => p.id)).toEqual(['materials', 'labour', 'city-fees', 'soft-costs']);
    expect([...PART_IDS]).toEqual(fit.parts.map((p) => p.id));
  });

  it("gives A's shares to four places", () => {
    expect(fit.shares.A.map((s) => Number(s.toFixed(4)))).toEqual([0.4934, 0.3289, 0.0259, 0.1518]);
  });

  it('sums each prototype to 1 within 1e-9, every share at least 0, hard cost split 0.6 / 0.4', () => {
    for (const id of IDS) {
      const s = fit.shares[id];
      expect(s).toHaveLength(4);
      for (const x of s) expect(x).toBeGreaterThanOrEqual(0);
      expect(Math.abs(s.reduce((a, b) => a + b, 0) - 1)).toBeLessThanOrEqual(1e-9);
      expect(s[0] / s[1]).toBeCloseTo(1.5, 12);
    }
  });

  it("divides E's rows by their sum, 959,700", () => {
    expect(fit.shares.E[2]).toBeCloseTo(28_600 / 959_700, 12);
    expect(fit.shares.E[3]).toBeCloseTo(176_500 / 959_700, 12);
  });

  it('labels materials and labour inferred at tier 2, the Controller lines tier 1', () => {
    const [materials, labour, fees, soft] = fit.parts;
    for (const p of [materials, labour]) {
      const urls = p.provenance.sources.map((s) => s.url).join(' ');
      expect(p.provenance.tier).toBe(2);
      expect(p.label.toLowerCase()).toContain('inferred');
      expect(urls).toContain('250700_economic_impact_final.pdf');
      expect(urls).toContain('bls_1892_1976.pdf');
    }
    expect(fees.provenance.tier).toBe(1);
    expect(soft.provenance.tier).toBe(1);
  });

  it('says what soft-costs holds and why nothing is split out of it', () => {
    const m = fit.parts[3].provenance.method;
    for (const w of ['design', 'financing', 'insurance', "developer's fee"]) expect(m).toContain(w);
    expect(NOT_SPLIT.map((n) => n.name)).toEqual([
      'financing during construction',
      'contractor overhead and profit',
      'insurance'
    ]);
    for (const n of NOT_SPLIT) expect(m).toContain(n.name);
  });

  it('reads an absent file as the neutral single part', () => {
    expect(fitCostParts(undefined)).toBe(NEUTRAL_COST_PARTS);
    expect(NEUTRAL_COST_PARTS.parts.map((p) => p.id)).toEqual(['soft-costs']);
    for (const id of IDS) expect(NEUTRAL_COST_PARTS.shares[id]).toEqual([1]);
  });

  it('throws CalibrationError on a malformed file', () => {
    expect(() => fitCostParts({ schema: 1 })).toThrow(CalibrationError);
  });
});
