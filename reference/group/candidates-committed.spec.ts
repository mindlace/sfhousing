import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { claimsBeforeSpace } from '../lib/evidence';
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
const index = buildIndex(claimsBeforeSpace(dir), readLots(dir));
const s = stated(index);
const rules = readCandidateRules(repoRoot);

describe('candidates on the committed evidence', () => {
  it("proposes exactly the grouping's 53,081 pairs with the pair limit in force", () => {
    const r = candidates(index, s, rules, { pairLimit: 1000 });
    expect(r.pairs).toHaveLength(53081);
    expect(listHash(r.pairs)).toBe(
      'cb2b928ad45f0346f9086754833361c0d0c43c6a2ef921dc27d7c042f6a371e2'
    );
    expect(r.overLimit.map((o) => [o.where, o.id, o.pairs])).toEqual([
      ['site', '1700001', 5139],
      ['site', '7281006', 1526]
    ]);
  });

  it("adds the two sites' pairs and nothing else when the limit is lifted", () => {
    const limited = candidates(index, s, rules, { pairLimit: 1000 });
    const r = candidates(index, s, rules);
    expect(r.pairs).toHaveLength(59746);
    expect(r.overLimit).toEqual([]);
    expect(listHash(r.pairs)).toBe(
      '32381174a030f107ec8f4be4c398ffc327fe1bd9716a7cb602191c3d312d33df'
    );
    const was = new Set(limited.pairs.map((p) => `${p.a}\u0000${p.b}`));
    const added = r.pairs.filter((p) => !was.has(`${p.a}\u0000${p.b}`));
    expect(added).toHaveLength(6665);
    const sites = limited.overLimit.map((o) => new Set(o.things));
    expect(added.filter((p) => !sites.some((t) => t.has(p.a) && t.has(p.b)))).toEqual([]);
    const now = new Map(r.pairs.map((p) => [`${p.a}\u0000${p.b}`, p.rules.join(',')]));
    expect(
      limited.pairs.filter((p) => now.get(`${p.a}\u0000${p.b}`) !== p.rules.join(','))
    ).toEqual([]);
  });
});
