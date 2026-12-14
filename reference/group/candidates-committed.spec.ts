import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { allClaims } from '../lib/evidence';
import { dataDir } from '../lib/store';
import { readLots } from '../lots/run';
import { repoRoot } from '../test/fixture';
import { candidates, readCandidateRules, type Pair } from './candidates';
import { stated } from './stated';
import { buildIndex } from './things';

/** The candidate rules on the committed evidence and lots: the pairs the grouping proposes. */

const listHash = (pairs: Pair[]): string =>
  createHash('sha256')
    .update(pairs.map((p) => `${p.a}\t${p.b}\t${p.rules.join(',')}`).join('\n') + '\n')
    .digest('hex');

const dir = dataDir(repoRoot);
const index = buildIndex(allClaims(dir), readLots(dir));
const s = stated(index);
const rules = readCandidateRules(repoRoot);

describe('candidates on the committed evidence', () => {
  it("proposes exactly the grouping's 36,470 pairs with the pair limit in force", () => {
    const r = candidates(index, s, rules, { pairLimit: 1000 });
    expect(r.pairs).toHaveLength(36470);
    expect(listHash(r.pairs)).toBe(
      'b761c51b3628b442777204753fc1fa1379d1960d3d9d0b145c2fe97f73332b87'
    );
    expect(r.overLimit.map((o) => [o.where, o.id, o.pairs])).toEqual([
      ['site', '1700001', 1744],
      ['site', '7281006', 1162]
    ]);
  });

  it("adds the two sites' pairs and nothing else when the limit is lifted", () => {
    const limited = candidates(index, s, rules, { pairLimit: 1000 });
    const r = candidates(index, s, rules);
    expect(r.pairs).toHaveLength(39376);
    expect(r.overLimit).toEqual([]);
    expect(listHash(r.pairs)).toBe(
      '13c24d83c55578690bd7bca4a282974f42f08cbeedcd0d151e6fe84102f6c35a'
    );
    const was = new Set(limited.pairs.map((p) => `${p.a}\u0000${p.b}`));
    const added = r.pairs.filter((p) => !was.has(`${p.a}\u0000${p.b}`));
    expect(added).toHaveLength(2906);
    const sites = limited.overLimit.map((o) => new Set(o.things));
    expect(added.filter((p) => !sites.some((t) => t.has(p.a) && t.has(p.b)))).toEqual([]);
    const now = new Map(r.pairs.map((p) => [`${p.a}\u0000${p.b}`, p.rules.join(',')]));
    expect(
      limited.pairs.filter((p) => now.get(`${p.a}\u0000${p.b}`) !== p.rules.join(','))
    ).toEqual([]);
  });
});
