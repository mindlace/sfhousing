import { describe, expect, it } from 'vitest';
import { expandGroups, FINAL_DATASET, VERDICTS, verdictList } from './effect-audit-verdicts';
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

  it('refuses a tier 4 entry without limit, and a limit at any other tier', () => {
    const bare = { ...good, tier: 4 } as Verdict;
    expect(() => verdictList([bare])).toThrow(/^verdict s:no-effect:2061-12: /);
    for (const tier of [0, 1, 2, 3] as const) {
      expect(() => verdictList([{ ...good, tier, limit: true }])).toThrow(
        /^verdict s:no-effect:2061-12: /
      );
    }
    const five = { ...good, tier: 5 } as unknown as Verdict;
    expect(() => verdictList([five])).toThrow(/^verdict s:no-effect:2061-12: /);
  });

  it("takes a stated limit at tier 4 whose evidence names the owner's ruling", () => {
    const limit: Verdict = {
      ...good,
      tier: 4,
      limit: true,
      evidence: "the owner's ruling closing-40 (2026-11-28)"
    };
    expect(verdictList([limit])).toEqual([limit]);
    expect(() => verdictList([{ ...limit, evidence: 'a source' }])).toThrow(
      /^verdict s:no-effect:2061-12: /
    );
  });

  it('refuses a key listed twice for one dataset', () => {
    expect(() => verdictList([good, { ...good }])).toThrow(/^verdict s:no-effect:2061-12: /);
    expect(verdictList([good, { ...good, dataset: 'e' }])).toHaveLength(2);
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

  it('expands each group into one entry per key', () => {
    const list = expandGroups([
      {
        mechanism: 'm',
        evidence: 'e',
        tier: 2,
        ruled: '2026-11-28',
        dataset: 'd',
        keys: ['a', 'b']
      }
    ]);
    expect(list).toEqual([
      { key: 'a', mechanism: 'm', evidence: 'e', tier: 2, ruled: '2026-11-28', dataset: 'd' },
      { key: 'b', mechanism: 'm', evidence: 'e', tier: 2, ruled: '2026-11-28', dataset: 'd' }
    ]);
  });

  it("holds the shipped list to its entries' rules", () => {
    expect(VERDICTS.length).toBeGreaterThan(0);
    expect(verdictList(VERDICTS)).toBe(VERDICTS);
    expect(new Set(VERDICTS.map((v) => v.key)).size).toBe(VERDICTS.length);
    for (const v of VERDICTS) {
      expect(v.dataset).toBe(FINAL_DATASET);
      expect(v.ruled).toBe('2026-11-28');
    }
  });
});
