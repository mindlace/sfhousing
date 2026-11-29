// The effect audit's answers on the final dataset: each flagged effect the model gives either
// takes a verdict (evidence outside the model, tier 3 or better) or is a stated limit (the
// owner's ruling, tier 4). Each group is written once and expanded into one entry per key, every
// key spelled whole as the audit prints it.
import type { Verdict } from './lib/effect-audit';

/** The dataset these entries answer. */
export const FINAL_DATASET = '2026-11-28-ecffeb9a';

/** One group: what its entries share, and the exact keys it answers. */
export interface VerdictGroup {
  mechanism: string;
  evidence: string;
  tier: Verdict['tier'];
  limit?: true;
  ruled: string;
  dataset: string;
  keys: readonly string[];
}

/** One entry per key of each group, in the groups' order. */
export function expandGroups(groups: readonly VerdictGroup[]): Verdict[] {
  return groups.flatMap(({ keys, ...rest }) => keys.map((key) => ({ key, ...rest })));
}

const blank = (s: string) => s.trim() === '';

/** The list itself when every entry is well formed, else a refusal naming the key. */
export function verdictList(list: readonly Verdict[]): readonly Verdict[] {
  const seen = new Set<string>();
  for (const v of list) {
    const refuse = (why: string): never => {
      throw new Error(`verdict ${v.key}: ${why}`);
    };
    if (v.key.includes(':off-differs:')) refuse('off-differs is a defect and takes no verdict');
    if (![0, 1, 2, 3, 4].includes(v.tier)) refuse(`tier ${v.tier} is no tier`);
    if (v.limit === true && v.tier !== 4) refuse(`a stated limit is tier 4, not ${v.tier}`);
    if (v.limit !== true && v.tier === 4) refuse('tier 4 is below the evidence bar (3)');
    if (blank(v.mechanism)) refuse('the mechanism is empty');
    if (blank(v.evidence)) refuse('the evidence is empty');
    if (v.limit === true && !/\bruling\b/.test(v.evidence)) {
      refuse("a stated limit's evidence names the owner's ruling");
    }
    const id = `${v.dataset}\n${v.key}`;
    if (seen.has(id)) refuse(`listed twice for ${v.dataset}`);
    seen.add(id);
  }
  return list;
}

const GROUPS: readonly VerdictGroup[] = [];

export const VERDICTS: readonly Verdict[] = verdictList(expandGroups(GROUPS));
