// contracts Task 6: the bonus seams (B2). The bodies belong to the bonus unit; here they throw.
import { describe, expect, it } from 'vitest';
import { P } from '$lib/sim/world/rules/rng';
import { fundedMini } from '$lib/sim/world/funding/test/fixtures';
import type { Provenance } from '$lib/timelapse/types';
import { bonusEnvelope, takesBonus } from './bonus';
import type { BonusModel } from './types';

const PROV: Provenance = { tier: 4, label: 'invented', sources: [], method: 'test' };
const ROOM = { A: 0.5, B: 0.5, C: 0.5, D: 0.5, E: 0.5 };
const MODEL: BonusModel = {
  room: { market: ROOM, affordable: ROOM },
  takeUp: {
    market: { upTo: [999999], share: [0.5] },
    affordable: { upTo: [999999], share: [0.5] }
  },
  localProgramStacks: false,
  provenance: { room: PROV, takeUp: PROV, localProgramStacks: PROV }
};

describe('bonus seams', () => {
  it('bonusEnvelope and takesBonus throw not implemented', () => {
    const input = fundedMini();
    const t = input.options;
    const prices = input.calibration.choice!.prices[0].value;
    expect(() => bonusEnvelope(t, 0, 4, null, 0, ROOM, prices)).toThrow(
      'not implemented: bonusEnvelope'
    );
    expect(() => takesBonus(MODEL, 'market', 10, 0.5)).toThrow('not implemented: takesBonus');
  });

  it('P.BONUS is 13 and no other purpose', () => {
    expect(P.BONUS).toBe(13);
    expect(Object.values(P).filter((v) => v === 13)).toHaveLength(1);
  });
});
