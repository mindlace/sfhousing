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
});
