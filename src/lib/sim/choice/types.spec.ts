import { describe, expect, it } from 'vitest';
import { PROTOTYPES } from '../finance/prototypes';
import { NEUTRAL_COST_PARTS } from './types';

describe('NEUTRAL_COST_PARTS', () => {
  it('is one soft-costs part with share 1 for every prototype', () => {
    expect(NEUTRAL_COST_PARTS.parts.map((p) => p.id)).toEqual(['soft-costs']);
    for (const p of PROTOTYPES) expect(NEUTRAL_COST_PARTS.shares[p.id]).toEqual([1]);
    expect(Object.isFrozen(NEUTRAL_COST_PARTS.shares.A)).toBe(true);
    expect(NEUTRAL_COST_PARTS.parts[0].provenance.tier).toBe(4);
  });
});
