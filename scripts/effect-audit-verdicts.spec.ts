import { describe, expect, it } from 'vitest';
import { VERDICTS, verdictList } from './effect-audit-verdicts';
import type { Verdict } from './lib/effect-audit';

const good: Verdict = {
  key: 's:no-effect:2061-12',
  mechanism: 'a real mechanism',
  evidence: 'a source',
  tier: 3,
  ruled: 'owner',
  dataset: 'd'
};

describe('verdict list', () => {
  it('returns a good list unchanged', () => {
    const list = [good];
    expect(verdictList(list)).toBe(list);
  });

  it('refuses a tier above 3', () => {
    const bad = { ...good, tier: 4 } as unknown as Verdict;
    expect(() => verdictList([bad])).toThrow(/^verdict s:no-effect:2061-12: /);
  });

  it('refuses an empty mechanism or evidence', () => {
    for (const field of ['mechanism', 'evidence'] as const) {
      for (const value of ['', '   ']) {
        expect(() => verdictList([{ ...good, [field]: value }])).toThrow(
          /^verdict s:no-effect:2061-12: /
        );
      }
    }
  });

  it('refuses a verdict for off-differs', () => {
    const key = 'round-1:off-differs:2026-06';
    expect(() => verdictList([{ ...good, key }])).toThrow(new RegExp(`^verdict ${key}: `));
  });

  it('ships no verdicts yet', () => {
    expect(VERDICTS).toEqual([]);
  });
});
