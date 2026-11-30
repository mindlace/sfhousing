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
  // Potrero HOPE SF's third phase (CASE:2010.0515PRX:phase:3, 66 homes, 195 existing): the added
  // money funds it a year or more sooner, so its construction, and the demolition of the public
  // housing on its block, falls before December 2030 and its homes complete after it.
  {
    mechanism:
      "The added money funds Potrero HOPE SF's third phase sooner, so the public housing on " +
      'its block is demolished before December 2030 and the replacement homes complete after ' +
      'it: the net count dips first and rises later.',
    evidence:
      'The Potrero HOPE SF project "includes demolishing the existing 620 public housing units" ' +
      'to be "replaced with up to 1,7000 mixed-income residential units" (CEQA record SCH ' +
      '2010112029, City and County of San Francisco, https://ceqanet.lci.ca.gov/Project/2010112029); ' +
      "SF Planning's Housing Inventory counts net new units as units newly constructed " +
      '"adjusted for alterations, which can add or subtract units, as well as demolitions", by ' +
      'the year each happens (2025 Housing Inventory, p. 16 and Table 2, ' +
      'https://sfplanning.org/sites/default/files/resources/2026-04/2025_Housing_Inventory.pdf).',
    tier: 2,
    ruled: '2026-11-30',
    dataset: '2026-11-30-178b51f5',
    keys: [
      'general-revenue:below-comparison:2030-12',
      'housing-bond:below-comparison:2030-12',
      'regional-bond:below-comparison:2030-12',
      'state-bond-next:below-comparison:2030-12'
    ]
  }
];

export const VERDICTS: readonly Verdict[] = verdictList(expandGroups(GROUPS));
