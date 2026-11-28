import { describe, expect, it } from 'vitest';
import { CITY_GAP_CEILING, WAIT_EXPIRY_MONTHS } from './instruments';

describe('money limits', () => {
  it('CITY_GAP_CEILING is 490,000 and WAIT_EXPIRY_MONTHS 24, each sourced', () => {
    expect(CITY_GAP_CEILING.value).toBe(490_000);
    expect(WAIT_EXPIRY_MONTHS.value).toBe(24);
    for (const s of [CITY_GAP_CEILING, WAIT_EXPIRY_MONTHS]) {
      expect(s.provenance.sources.length).toBeGreaterThan(0);
    }
  });

  it('WAIT_EXPIRY_MONTHS is a tier 2 inference from HCD, read for the line order', () => {
    const p = WAIT_EXPIRY_MONTHS.provenance;
    expect(p.tier).toBe(2);
    expect(p.label).toMatch(/^Inference: /);
    expect(p.label).toContain("the State's 24 months for an awarded project to secure all its");
    expect(p.label).toContain("read as the time after which a project's place in the line lapses");
    expect(p.sources.map((x) => x.label)).toEqual([
      'HCD, Disencumbrance Policy, Administrative Notice 2022-02'
    ]);
    expect(p.method).toContain('The source covers awarded funds');
    expect(p.method).toContain("the model reads it for the line's order");
  });
});
