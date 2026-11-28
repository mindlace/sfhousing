import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseCostPartsFile } from '../../enrichment/cost-parts-schema';
import { CalibrationError } from '../../lib/fzp-cal/types';

const PATH = resolve(__dirname, '../../enrichment/cost-parts.json');
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const raw = () => JSON.parse(readFileSync(PATH, 'utf8')) as Record<string, any>;
const rejects = (j: unknown) => {
  expect(() => parseCostPartsFile(j, 'x.json')).toThrow(CalibrationError);
  expect(() => parseCostPartsFile(j, 'x.json')).toThrow(/^cost-parts: x\.json: /);
};

describe('cost-parts.json', () => {
  it('holds the rows of page 11 and the 0.6 / 0.4 split with its two cites', () => {
    const f = parseCostPartsFile(raw(), 'cost-parts.json');
    expect(f.source.page).toBe(11);
    expect(f.rows.A).toEqual({
      hardCosts: 600_200,
      impactFees: 18_900,
      otherSoftCosts: 110_800,
      printedTotal: 729_700
    });
    expect(f.rows.B).toEqual({
      hardCosts: 613_200,
      impactFees: 18_400,
      otherSoftCosts: 105_300,
      printedTotal: 736_700
    });
    expect(f.rows.C).toEqual({
      hardCosts: 716_800,
      impactFees: 18_700,
      otherSoftCosts: 122_300,
      printedTotal: 857_700
    });
    expect(f.rows.D).toEqual({
      hardCosts: 771_500,
      impactFees: 18_800,
      otherSoftCosts: 128_300,
      printedTotal: 918_700
    });
    expect(f.rows.E).toMatchObject({
      hardCosts: 754_600,
      impactFees: 28_600,
      otherSoftCosts: 176_500,
      printedTotal: 929_700,
      statedDifference: 30_000
    });
    expect(f.rows.E.note).toContain('30,000');
    expect([f.hardSplit.materials, f.hardSplit.labour]).toEqual([0.6, 0.4]);
    expect(f.hardSplit.basis.locator).toContain('slide 30');
    expect(f.hardSplit.crossCheck.label).toContain('1971');
  });

  it.each(['A', 'B', 'C', 'D'])(
    'rejects %s with a row moved 300 away from its printed total',
    (id) => {
      const j = raw();
      const r = j.rows[id];
      const gap = r.hardCosts + r.impactFees + r.otherSoftCosts - r.printedTotal;
      r.hardCosts += gap >= 0 ? 300 : -300;
      rejects(j);
    }
  );

  it("rejects E's difference other than 30,000, a matching total and a missing note", () => {
    const total = raw();
    total.rows.E.printedTotal = 929_800;
    const stated = raw();
    stated.rows.E.statedDifference = 29_900;
    const matched = raw();
    matched.rows.E.printedTotal = 959_700;
    const noNote = raw();
    delete noNote.rows.E.note;
    for (const j of [total, stated, matched, noNote]) rejects(j);
  });

  it('rejects a zero row, a missing prototype, an extra key and a split off 1', () => {
    const zero = raw();
    zero.rows.C.impactFees = 0;
    const missing = raw();
    delete missing.rows.E;
    const extra = raw();
    extra.rows.F = extra.rows.A;
    const split = raw();
    split.hardSplit.labour = 0.5;
    for (const j of [zero, missing, extra, split]) rejects(j);
  });
});
