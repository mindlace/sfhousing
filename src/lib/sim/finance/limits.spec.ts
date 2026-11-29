import { describe, expect, it } from 'vitest';
import { CITY_GAP_CEILING } from './instruments';

describe('money limits', () => {
  it('CITY_GAP_CEILING is 490,000, sourced', () => {
    expect(CITY_GAP_CEILING.value).toBe(490_000);
    expect(CITY_GAP_CEILING.provenance.sources.length).toBeGreaterThan(0);
  });
});
