// The effect audit's answers on the final dataset: each flagged effect the model gives either
// takes a verdict (evidence outside the model, tier 3 or better) or is a stated limit (the
// owner's ruling, tier 4). Each group is written once and expanded into one entry per key, every
// key spelled whole as the audit prints it.
import type { Verdict } from './lib/effect-audit';

/** The dataset these entries answer. */
export const FINAL_DATASET = '2026-11-28-ecffeb9a';

const RULED = '2026-11-28';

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
  // GA: no discretionary review, below comparison at 2030-12; a verdict.
  {
    mechanism:
      "A shorter permitting path brings construction, and the demolition of the lot's " +
      'homes, forward; the replacements complete after December 2030.',
    evidence:
      "SF Planning's Housing Inventory counts units demolished in the year they are " +
      'demolished, apart from completions; net additions are completions less demolitions ' +
      '(2025 Housing Inventory, Table 2 "Net Change in Number of Units", p.17).',
    tier: 2,
    ruled: RULED,
    dataset: FINAL_DATASET,
    keys: ['no-discretionary:below-comparison:2030-12']
  },
  // H1 (84 keys) and the 12 keys of H3 that do not run through the closing-39 channel.
  {
    mechanism:
      'A single project as large as the federal pool can hold (lot 4175028, 1,014 homes, a ' +
      "federal ask of $449.3M, where the record's largest single award is 421 homes; the " +
      "model has no phasing) waits at the head of the line and holds the City's money from " +
      'the rows behind it.',
    evidence: "the owner's ruling closing-40 (2026-11-28)",
    tier: 4,
    limit: true,
    ruled: RULED,
    dataset: FINAL_DATASET,
    keys: [
      'money:general-revenue+public-bank+state-bond-next>federal-support:money-drop:affordable-2040',
      'money:general-revenue+public-bank+state-bond-next>federal-support:money-drop:funded-2040',
      'money:general-revenue+public-bank+state-bond-next>federal-support:money-drop:net-2040',
      'money:general-revenue+public-bank+state-bond-next>housing-bond:money-drop:affordable-2040',
      'money:general-revenue+public-bank+state-bond-next>housing-bond:money-drop:funded-2040',
      'money:general-revenue+public-bank+state-bond-next>housing-bond:money-drop:net-2040',
      'money:general-revenue+public-bank>federal-support:money-drop:affordable-2040',
      'money:general-revenue+public-bank>federal-support:money-drop:funded-2040',
      'money:general-revenue+public-bank>federal-support:money-drop:net-2040',
      'money:general-revenue+public-bank>housing-bond:money-drop:affordable-2040',
      'money:general-revenue+public-bank>housing-bond:money-drop:funded-2040',
      'money:general-revenue+public-bank>housing-bond:money-drop:net-2040',
      'money:general-revenue+revolving-fund+public-bank+state-bond-next>federal-support:money-drop:affordable-2040',
      'money:general-revenue+revolving-fund+public-bank+state-bond-next>federal-support:money-drop:funded-2040',
      'money:general-revenue+revolving-fund+public-bank+state-bond-next>federal-support:money-drop:net-2040',
      'money:general-revenue+revolving-fund+public-bank+state-bond-next>housing-bond:money-drop:affordable-2040',
      'money:general-revenue+revolving-fund+public-bank+state-bond-next>housing-bond:money-drop:funded-2040',
      'money:general-revenue+revolving-fund+public-bank+state-bond-next>housing-bond:money-drop:net-2040',
      'money:general-revenue+revolving-fund+public-bank>federal-support:money-drop:affordable-2040',
      'money:general-revenue+revolving-fund+public-bank>federal-support:money-drop:funded-2040',
      'money:general-revenue+revolving-fund+public-bank>federal-support:money-drop:net-2040',
      'money:general-revenue+revolving-fund+public-bank>housing-bond:money-drop:affordable-2040',
      'money:general-revenue+revolving-fund+public-bank>housing-bond:money-drop:funded-2040',
      'money:general-revenue+revolving-fund+public-bank>housing-bond:money-drop:net-2040',
      'money:general-revenue+revolving-fund+state-bond-next>federal-support:money-drop:affordable-2040',
      'money:general-revenue+revolving-fund+state-bond-next>federal-support:money-drop:funded-2040',
      'money:general-revenue+revolving-fund+state-bond-next>federal-support:money-drop:net-2040',
      'money:general-revenue+revolving-fund+state-bond-next>housing-bond:money-drop:affordable-2040',
      'money:general-revenue+revolving-fund+state-bond-next>housing-bond:money-drop:funded-2040',
      'money:general-revenue+revolving-fund+state-bond-next>housing-bond:money-drop:net-2040',
      'money:general-revenue+revolving-fund>federal-support:money-drop:affordable-2040',
      'money:general-revenue+revolving-fund>federal-support:money-drop:funded-2040',
      'money:general-revenue+revolving-fund>federal-support:money-drop:net-2040',
      'money:general-revenue+revolving-fund>housing-bond:money-drop:affordable-2040',
      'money:general-revenue+revolving-fund>housing-bond:money-drop:funded-2040',
      'money:general-revenue+revolving-fund>housing-bond:money-drop:net-2040',
      'money:general-revenue+state-bond-next>federal-support:money-drop:affordable-2040',
      'money:general-revenue+state-bond-next>federal-support:money-drop:funded-2040',
      'money:general-revenue+state-bond-next>federal-support:money-drop:net-2040',
      'money:general-revenue+state-bond-next>housing-bond:money-drop:affordable-2040',
      'money:general-revenue+state-bond-next>housing-bond:money-drop:funded-2040',
      'money:general-revenue+state-bond-next>housing-bond:money-drop:net-2040',
      'money:general-revenue>federal-support:money-drop:affordable-2040',
      'money:general-revenue>federal-support:money-drop:funded-2040',
      'money:general-revenue>federal-support:money-drop:net-2040',
      'money:general-revenue>housing-bond:money-drop:affordable-2040',
      'money:general-revenue>housing-bond:money-drop:funded-2040',
      'money:general-revenue>housing-bond:money-drop:net-2040',
      'money:housing-bond+public-bank>federal-support:money-drop:affordable-2040',
      'money:housing-bond+public-bank>federal-support:money-drop:funded-2040',
      'money:housing-bond+public-bank>federal-support:money-drop:net-2040',
      'money:housing-bond+public-bank>general-revenue:money-drop:affordable-2040',
      'money:housing-bond+public-bank>general-revenue:money-drop:funded-2040',
      'money:housing-bond+public-bank>general-revenue:money-drop:net-2040',
      'money:housing-bond+public-bank>state-bond-next:money-drop:affordable-2040',
      'money:housing-bond+public-bank>state-bond-next:money-drop:funded-2040',
      'money:housing-bond+public-bank>state-bond-next:money-drop:net-2040',
      'money:housing-bond+revolving-fund+public-bank>federal-support:money-drop:affordable-2040',
      'money:housing-bond+revolving-fund+public-bank>federal-support:money-drop:funded-2040',
      'money:housing-bond+revolving-fund+public-bank>federal-support:money-drop:net-2040',
      'money:housing-bond+revolving-fund+public-bank>general-revenue:money-drop:affordable-2040',
      'money:housing-bond+revolving-fund+public-bank>general-revenue:money-drop:funded-2040',
      'money:housing-bond+revolving-fund+public-bank>general-revenue:money-drop:net-2040',
      'money:housing-bond+revolving-fund+public-bank>state-bond-next:money-drop:affordable-2040',
      'money:housing-bond+revolving-fund+public-bank>state-bond-next:money-drop:funded-2040',
      'money:housing-bond+revolving-fund+public-bank>state-bond-next:money-drop:net-2040',
      'money:housing-bond+revolving-fund>federal-support:money-drop:affordable-2040',
      'money:housing-bond+revolving-fund>federal-support:money-drop:funded-2040',
      'money:housing-bond+revolving-fund>federal-support:money-drop:net-2040',
      'money:housing-bond+revolving-fund>general-revenue:money-drop:affordable-2040',
      'money:housing-bond+revolving-fund>general-revenue:money-drop:funded-2040',
      'money:housing-bond+revolving-fund>general-revenue:money-drop:net-2040',
      'money:housing-bond+revolving-fund>state-bond-next:money-drop:affordable-2040',
      'money:housing-bond+revolving-fund>state-bond-next:money-drop:funded-2040',
      'money:housing-bond+revolving-fund>state-bond-next:money-drop:net-2040',
      'money:housing-bond>federal-support:money-drop:affordable-2040',
      'money:housing-bond>federal-support:money-drop:funded-2040',
      'money:housing-bond>federal-support:money-drop:net-2040',
      'money:housing-bond>general-revenue:money-drop:affordable-2040',
      'money:housing-bond>general-revenue:money-drop:funded-2040',
      'money:housing-bond>general-revenue:money-drop:net-2040',
      'money:housing-bond>state-bond-next:money-drop:affordable-2040',
      'money:housing-bond>state-bond-next:money-drop:funded-2040',
      'money:housing-bond>state-bond-next:money-drop:net-2040',
      'money:general-revenue+public-bank+state-bond-next+federal-support>housing-bond:money-drop:affordable-2055',
      'money:general-revenue+public-bank+state-bond-next+federal-support>housing-bond:money-drop:funded-2055',
      'money:general-revenue+public-bank+state-bond-next+federal-support>housing-bond:money-drop:net-2055',
      'money:general-revenue+revolving-fund+public-bank+state-bond-next+federal-support>housing-bond:money-drop:affordable-2055',
      'money:general-revenue+revolving-fund+public-bank+state-bond-next+federal-support>housing-bond:money-drop:funded-2055',
      'money:general-revenue+revolving-fund+public-bank+state-bond-next+federal-support>housing-bond:money-drop:net-2055',
      'money:general-revenue+revolving-fund+state-bond-next+federal-support>housing-bond:money-drop:affordable-2055',
      'money:general-revenue+revolving-fund+state-bond-next+federal-support>housing-bond:money-drop:funded-2055',
      'money:general-revenue+revolving-fund+state-bond-next+federal-support>housing-bond:money-drop:net-2055',
      'money:general-revenue+state-bond-next+federal-support>housing-bond:money-drop:affordable-2055',
      'money:general-revenue+state-bond-next+federal-support>housing-bond:money-drop:funded-2055',
      'money:general-revenue+state-bond-next+federal-support>housing-bond:money-drop:net-2055'
    ]
  },
  // The closing-39 channel: the 12 keys of H3 that leave the list with the channel off.
  {
    mechanism:
      "With no state award the City pays the state's part at once, without waiting for a " +
      'state arrival (lot 1118005, 108 homes, December 2026).',
    evidence: "the owner's ruling closing-39 (2026-11-28)",
    tier: 4,
    limit: true,
    ruled: RULED,
    dataset: FINAL_DATASET,
    keys: [
      'money:housing-bond+general-revenue+federal-support>public-bank:money-drop:affordable-2055',
      'money:housing-bond+general-revenue+federal-support>public-bank:money-drop:funded-2055',
      'money:housing-bond+general-revenue+federal-support>public-bank:money-drop:net-2055',
      'money:housing-bond+general-revenue+federal-support>state-bond-next:money-drop:affordable-2055',
      'money:housing-bond+general-revenue+federal-support>state-bond-next:money-drop:funded-2055',
      'money:housing-bond+general-revenue+federal-support>state-bond-next:money-drop:net-2055',
      'money:housing-bond+general-revenue+revolving-fund+federal-support>public-bank:money-drop:affordable-2055',
      'money:housing-bond+general-revenue+revolving-fund+federal-support>public-bank:money-drop:funded-2055',
      'money:housing-bond+general-revenue+revolving-fund+federal-support>public-bank:money-drop:net-2055',
      'money:housing-bond+general-revenue+revolving-fund+federal-support>state-bond-next:money-drop:affordable-2055',
      'money:housing-bond+general-revenue+revolving-fund+federal-support>state-bond-next:money-drop:funded-2055',
      'money:housing-bond+general-revenue+revolving-fund+federal-support>state-bond-next:money-drop:net-2055'
    ]
  },
  // H2: lot 7326013 later, 2040.
  {
    mechanism:
      'The federal pool is short in a year after earlier awards that the added money ' +
      'enabled (lot 7326013, 78 homes, February 2033).',
    evidence:
      "the owner's ruling closing-40 (2026-11-28): lumpy-year and line-order effects accepted",
    tier: 4,
    limit: true,
    ruled: RULED,
    dataset: FINAL_DATASET,
    keys: [
      'money:general-revenue+federal-support>housing-bond:money-drop:affordable-2040',
      'money:general-revenue+federal-support>housing-bond:money-drop:funded-2040',
      'money:general-revenue+federal-support>housing-bond:money-drop:net-2040',
      'money:general-revenue+public-bank+federal-support>housing-bond:money-drop:affordable-2040',
      'money:general-revenue+public-bank+federal-support>housing-bond:money-drop:funded-2040',
      'money:general-revenue+public-bank+federal-support>housing-bond:money-drop:net-2040',
      'money:general-revenue+public-bank+state-bond-next+federal-support>housing-bond:money-drop:funded-2040',
      'money:general-revenue+revolving-fund+federal-support>housing-bond:money-drop:affordable-2040',
      'money:general-revenue+revolving-fund+federal-support>housing-bond:money-drop:funded-2040',
      'money:general-revenue+revolving-fund+federal-support>housing-bond:money-drop:net-2040',
      'money:general-revenue+revolving-fund+public-bank+federal-support>housing-bond:money-drop:affordable-2040',
      'money:general-revenue+revolving-fund+public-bank+federal-support>housing-bond:money-drop:funded-2040',
      'money:general-revenue+revolving-fund+public-bank+federal-support>housing-bond:money-drop:net-2040',
      'money:general-revenue+revolving-fund+public-bank+state-bond-next+federal-support>housing-bond:money-drop:funded-2040',
      'money:general-revenue+revolving-fund+state-bond-next+federal-support>housing-bond:money-drop:funded-2040',
      'money:general-revenue+state-bond-next+federal-support>housing-bond:money-drop:funded-2040',
      'money:housing-bond+federal-support>general-revenue:money-drop:affordable-2040',
      'money:housing-bond+federal-support>general-revenue:money-drop:funded-2040',
      'money:housing-bond+federal-support>general-revenue:money-drop:net-2040',
      'money:housing-bond+federal-support>state-bond-next:money-drop:affordable-2040',
      'money:housing-bond+federal-support>state-bond-next:money-drop:funded-2040',
      'money:housing-bond+federal-support>state-bond-next:money-drop:net-2040',
      'money:housing-bond+public-bank+federal-support>general-revenue:money-drop:affordable-2040',
      'money:housing-bond+public-bank+federal-support>general-revenue:money-drop:funded-2040',
      'money:housing-bond+public-bank+federal-support>general-revenue:money-drop:net-2040',
      'money:housing-bond+public-bank+federal-support>state-bond-next:money-drop:affordable-2040',
      'money:housing-bond+public-bank+federal-support>state-bond-next:money-drop:funded-2040',
      'money:housing-bond+public-bank+federal-support>state-bond-next:money-drop:net-2040',
      'money:housing-bond+revolving-fund+federal-support>general-revenue:money-drop:affordable-2040',
      'money:housing-bond+revolving-fund+federal-support>general-revenue:money-drop:funded-2040',
      'money:housing-bond+revolving-fund+federal-support>general-revenue:money-drop:net-2040',
      'money:housing-bond+revolving-fund+federal-support>state-bond-next:money-drop:affordable-2040',
      'money:housing-bond+revolving-fund+federal-support>state-bond-next:money-drop:funded-2040',
      'money:housing-bond+revolving-fund+federal-support>state-bond-next:money-drop:net-2040',
      'money:housing-bond+revolving-fund+public-bank+federal-support>general-revenue:money-drop:affordable-2040',
      'money:housing-bond+revolving-fund+public-bank+federal-support>general-revenue:money-drop:funded-2040',
      'money:housing-bond+revolving-fund+public-bank+federal-support>general-revenue:money-drop:net-2040',
      'money:housing-bond+revolving-fund+public-bank+federal-support>state-bond-next:money-drop:affordable-2040',
      'money:housing-bond+revolving-fund+public-bank+federal-support>state-bond-next:money-drop:funded-2040',
      'money:housing-bond+revolving-fund+public-bank+federal-support>state-bond-next:money-drop:net-2040'
    ]
  },
  // H4: the second state bond beside the housing bond and general revenue, 2055.
  {
    mechanism:
      "The line's order, with the carry-over in the chain: awards the state bond brings " +
      'forward spend the City pot and the federal carry sooner, so later rows wait a year.',
    evidence:
      "the owner's ruling closing-40 (2026-11-28): lumpy-year and line-order effects accepted",
    tier: 4,
    limit: true,
    ruled: RULED,
    dataset: FINAL_DATASET,
    keys: [
      'money:housing-bond+general-revenue+public-bank>state-bond-next:money-drop:net-2055',
      'money:housing-bond+general-revenue+revolving-fund+public-bank>state-bond-next:money-drop:net-2055',
      'money:housing-bond+general-revenue+revolving-fund>state-bond-next:money-drop:net-2055',
      'money:housing-bond+general-revenue>state-bond-next:money-drop:net-2055'
    ]
  },
  // GB: the revolving fund.
  {
    mechanism:
      "The revolving fund's loans go to market projects that start anyway, so it funds " +
      'homes and adds none.',
    evidence: "the owner's ruling closing-38 (2026-11-28)",
    tier: 4,
    limit: true,
    ruled: RULED,
    dataset: FINAL_DATASET,
    keys: [
      'money:>revolving-fund:money-drop:net-2060',
      'money:federal-support>revolving-fund:money-drop:net-2060',
      'money:general-revenue+federal-support>revolving-fund:money-drop:net-2060',
      'money:general-revenue+public-bank+federal-support>revolving-fund:money-drop:net-2060',
      'money:general-revenue+public-bank+state-bond-next+federal-support>revolving-fund:money-drop:net-2060',
      'money:general-revenue+public-bank+state-bond-next>revolving-fund:money-drop:net-2060',
      'money:general-revenue+public-bank>revolving-fund:money-drop:net-2060',
      'money:general-revenue+state-bond-next+federal-support>revolving-fund:money-drop:net-2060',
      'money:general-revenue+state-bond-next>revolving-fund:money-drop:net-2060',
      'money:general-revenue>revolving-fund:money-drop:net-2060',
      'money:housing-bond+federal-support>revolving-fund:money-drop:net-2060',
      'money:housing-bond+general-revenue+federal-support>revolving-fund:money-drop:net-2060',
      'money:housing-bond+general-revenue+public-bank+federal-support>revolving-fund:money-drop:net-2060',
      'money:housing-bond+general-revenue+public-bank+state-bond-next+federal-support>revolving-fund:money-drop:net-2060',
      'money:housing-bond+general-revenue+public-bank+state-bond-next>revolving-fund:money-drop:net-2060',
      'money:housing-bond+general-revenue+public-bank>revolving-fund:money-drop:net-2060',
      'money:housing-bond+general-revenue+state-bond-next+federal-support>revolving-fund:money-drop:net-2060',
      'money:housing-bond+general-revenue+state-bond-next>revolving-fund:money-drop:net-2060',
      'money:housing-bond+general-revenue>revolving-fund:money-drop:net-2060',
      'money:housing-bond+public-bank+federal-support>revolving-fund:money-drop:net-2060',
      'money:housing-bond+public-bank+state-bond-next+federal-support>revolving-fund:money-drop:net-2060',
      'money:housing-bond+public-bank+state-bond-next>revolving-fund:money-drop:net-2060',
      'money:housing-bond+public-bank>revolving-fund:money-drop:net-2060',
      'money:housing-bond+state-bond-next+federal-support>revolving-fund:money-drop:net-2060',
      'money:housing-bond+state-bond-next>revolving-fund:money-drop:net-2060',
      'money:housing-bond>revolving-fund:money-drop:net-2060',
      'money:public-bank+federal-support>revolving-fund:money-drop:net-2060',
      'money:public-bank+state-bond-next+federal-support>revolving-fund:money-drop:net-2060',
      'money:public-bank+state-bond-next>revolving-fund:money-drop:net-2060',
      'money:public-bank>revolving-fund:money-drop:net-2060',
      'money:state-bond-next+federal-support>revolving-fund:money-drop:net-2060',
      'money:state-bond-next>revolving-fund:money-drop:net-2060',
      'revolving-fund:below-comparison:2060-12',
      'revolving-fund:below-comparison:2066-10'
    ]
  },
  // GN: the public bank with no effect at the end of the window.
  {
    mechanism:
      'The public bank changes almost no award; its effect at the end of the window is its ' +
      'size of effect, which the owner deferred with the weak levers (closing-32).',
    evidence: "the owner's ruling closing-40 (2026-11-28): recorded with the public bank's row",
    tier: 4,
    limit: true,
    ruled: RULED,
    dataset: FINAL_DATASET,
    keys: ['public-bank:no-effect:2066-10']
  }
];

export const VERDICTS: readonly Verdict[] = verdictList(expandGroups(GROUPS));
