// The effect audit's answers on the current dataset: each flagged effect the model gives either
// takes a verdict (evidence outside the model, tier 3 or better) or is a stated limit (the
// owner's ruling, tier 4). The list answers the new dataset and is empty until `closing`'s
// rulings fill it. Each group is written once and expanded into one entry per key, every key
// spelled whole as the audit prints it.
import type { Verdict } from './lib/effect-audit';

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

const GROUPS: readonly VerdictGroup[] = [
  // No discretionary review, below current law at 2030-12 by 8 homes: six rows start
  // construction before December 2030 instead of after it, demolishing 8 existing homes; no
  // completion moves across the month.
  {
    mechanism:
      "A shorter permitting path brings construction, and the demolition of the lot's homes, " +
      'forward; the replacements complete after December 2030.',
    evidence:
      "SF Planning's 2025 Housing Inventory counts units demolished in the year they are " +
      'demolished, apart from units completed: net new units are "the number of units newly ' +
      'constructed and adjusted for alterations, which can add or subtract units, as well as ' +
      'demolitions" (p. 16), and Table 2 "San ' +
      'Francisco Housing Trends, 2006-2025" (p. 17) gives Units Demolished and Net Change in ' +
      'Number of Units by year ' +
      '(https://sfplanning.org/sites/default/files/resources/2026-04/2025_Housing_Inventory.pdf).',
    tier: 2,
    ruled: '2026-12-03',
    dataset: '2026-12-04-fd00b53d',
    keys: ['no-discretionary:below-comparison:2030-12']
  }
];

export const VERDICTS: readonly Verdict[] = verdictList(expandGroups(GROUPS));
