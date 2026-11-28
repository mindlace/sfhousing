import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { NEUTRAL_COST_PARTS } from '../../../src/lib/sim/choice/types';
import { PROTOTYPES } from '../../../src/lib/sim/finance/prototypes';
import type { CalOutput } from '../../lib/fzp-cal/calibrate';
import {
  NOT_SPLIT,
  PART_IDS,
  costPartsProblems,
  costPartsReport,
  prototypeEProblems,
  fitCostParts
} from '../../lib/fzp-cal/cost-parts';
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

const anchorsOf = () =>
  Object.fromEntries(
    PROTOTYPES.map((p) => [
      p.id,
      {
        stories: p.stories,
        homes: p.homes,
        costPerHome: p.costPerHome,
        valuePerHome: p.costPerHome - p.shortfallPerHome
      }
    ])
  );
const outOf = (parts: unknown, anchors = anchorsOf(), profile: CalOutput['profile'] = 'fixture') =>
  ({
    profile,
    calibration: { asOf: 20736, choice: { prices: [{ from: 20736, value: { anchors } }], parts } }
  }) as unknown as CalOutput;
const good = () => structuredClone(fitCostParts(file()));
const rows = (p: ReturnType<typeof good>) => p.shares as Record<string, number[]>;

describe('costPartsProblems', () => {
  it('finds nothing in the fitted parts', () => {
    expect(costPartsProblems(outOf(good()))).toEqual([]);
  });
  it('names a share row that sums to 0.99', () => {
    const p = good();
    p.shares.A = [0.49, 0.33, 0.02, 0.15];
    const got = costPartsProblems(outOf(p));
    expect(got.some((g) => /shares\.A/.test(g) && g.includes('0.99'))).toBe(true);
  });
  it('names a hard-cost split that is not 1.5 to 1', () => {
    const p = good();
    p.shares.B = [0.5, 0.2, 0.1, 0.2];
    const got = costPartsProblems(outOf(p));
    expect(got).toHaveLength(1);
    expect(got[0]).toMatch(/shares\.B/);
    expect(got[0]).toContain('materials to labour is 2.5 to 1, not 1.5 to 1');
  });
  it('names each break: missing parts, order, bad id, missing, unknown and short rows', () => {
    const order = good();
    [order.parts[0], order.parts[1]] = [order.parts[1], order.parts[0]];
    const badId = good();
    badId.parts[0].id = 'Materials';
    const noE = good();
    delete rows(noE).E;
    const extra = good();
    rows(extra).F = [0.25, 0.25, 0.25, 0.25];
    const short = good();
    short.shares.B = [0.6, 0.4];
    const two = good();
    two.parts = two.parts.slice(0, 2);
    const cases: [unknown, RegExp][] = [
      [order, /materials.*labour|order/],
      [badId, /Materials/],
      [noE, /shares\.E/],
      [extra, /shares\.F/],
      [short, /shares\.B/],
      [two, /four parts/]
    ];
    for (const [p, re] of cases) {
      const got = costPartsProblems(outOf(p));
      expect(got.length).toBeGreaterThan(0);
      expect(got.join(' ')).toMatch(re);
    }
  });
  it('names a soft-costs provenance that drops what it holds', () => {
    const p = good();
    p.parts[3].provenance = { ...p.parts[3].provenance, method: 'Other soft costs.' };
    expect(costPartsProblems(outOf(p)).join(' ')).toContain('soft-costs');
  });
});

describe('costPartsProblems on the neutral reading', () => {
  it('accepts the neutral reading and an absent one', () => {
    expect(costPartsProblems(outOf(fitCostParts(undefined)))).toEqual([]);
    expect(costPartsProblems(outOf(NEUTRAL_COST_PARTS))).toEqual([]);
    expect(costPartsProblems(outOf(undefined))).toEqual([]);
  });
  it('names the neutral reading on a live build, absent or not', () => {
    for (const p of [NEUTRAL_COST_PARTS, undefined]) {
      const got = costPartsProblems(outOf(p, anchorsOf(), 'live'));
      expect(got).toHaveLength(1);
      expect(got[0]).toMatch(/neutral/);
      expect(got[0]).toContain('cost-parts.json was not read');
    }
  });
  it('accepts the neutral reading on a fixture build', () => {
    expect(costPartsProblems(outOf(NEUTRAL_COST_PARTS, anchorsOf(), 'fixture'))).toEqual([]);
  });
  it('finds nothing in the fitted parts on a live build', () => {
    expect(costPartsProblems(outOf(good(), anchorsOf(), 'live'))).toEqual([]);
  });
  it('still checks the share rows of the neutral reading', () => {
    const n = structuredClone(NEUTRAL_COST_PARTS);
    delete (n.shares as Record<string, number[]>).B;
    expect(costPartsProblems(outOf(n)).join(' ')).toMatch(/shares\.B/);
  });
});

describe('costPartsProblems on prototype E', () => {
  it("names an E anchor that is not prototype E's cost and value", () => {
    const anchors = anchorsOf();
    anchors.E = { ...anchors.E, costPerHome: 929_700, valuePerHome: 576_700 };
    expect(costPartsProblems(outOf(good(), anchors)).join(' ')).toMatch(/anchors\.E/);
  });
  it('names an E provenance that does not say the printed total differs', () => {
    const [A, B, C, D, E] = PROTOTYPES;
    const bare = { ...E, provenance: { ...E.provenance, method: 'Read from p. 11.' } };
    expect(prototypeEProblems([A, B, C, D, bare]).join(' ')).toContain('929,700');
    expect(prototypeEProblems(PROTOTYPES)).toEqual([]);
  });
});

describe('costPartsReport', () => {
  it("prints prototype E's correction from the anchor and the printed total", () => {
    const md = costPartsReport(outOf(good())).join('\n');
    expect(md).toContain('E: anchor cost per home 959,700; printed total 929,700, 30,000 lower');
  });
  it("prints the shares per prototype, A's to four places, and what has no source", () => {
    const md = costPartsReport(outOf(good())).join('\n');
    expect(md).toContain('| A | 0.4934 | 0.3289 | 0.0259 | 0.1518 |');
    for (const w of [
      'financing during construction',
      'contractor overhead and profit',
      'insurance',
      'split of hard cost by building type'
    ])
      expect(md).toContain(w);
  });
  it('prints the neutral one part without throwing', () => {
    expect(costPartsReport(outOf(fitCostParts(undefined))).join('\n')).toContain('| A | 1.0000 |');
    expect(costPartsReport(outOf(NEUTRAL_COST_PARTS)).join('\n')).toContain('- soft-costs:');
    expect(costPartsReport(outOf(undefined)).join('\n')).toContain('| A | 1.0000 |');
  });
});
