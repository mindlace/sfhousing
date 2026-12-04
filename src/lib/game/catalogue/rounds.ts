import {
  BOND_PRINCIPAL,
  FEDERAL_SUPPORT_AMOUNT_PROVENANCE,
  GENERAL_FUND_FY25,
  PUBLIC_BANK_HOUSING,
  REGIONAL_BOND_ALLOTMENT,
  REVOLVING_FUND_SIZE,
  STATE_DOUBLE_TERM_YEARS
} from '$lib/sim-page/funding-sources';
import { bandsInnermostFirst, type TransitBand } from '$lib/sim-page/policy';
import { PRESETS, type PresetId } from '$lib/sim-page/timing';
import type { StopType } from '$lib/sim/levers/brushes';
import type { Provenance } from '$lib/timelapse/types';
import type { Policy } from '$lib/timeline/policy4';

export type PolicyKey =
  | 'transit-rail'
  | 'transit-metro'
  | 'transit-bus'
  | 'sb423-clock'
  | 'benchmark-permits'
  | 'no-discretionary'
  | 'housing-bond'
  | 'general-revenue'
  | 'revolving-fund'
  | 'regional-bond'
  | 'federal-support'
  | 'public-bank'
  | 'state-bond-next'
  | 'state-double';

export const ROUNDS = 4;

export type RewardIcon =
  | 'rail'
  | 'metro'
  | 'bus'
  | 'deadline-clock'
  | 'fast-permits'
  | 'no-hearing'
  | 'bond'
  | 'city-money'
  | 'revolving'
  | 'regional-bond'
  | 'federal'
  | 'bank'
  | 'state-money'
  | 'every-policy';

/** Where a reward card's figure comes from (read by `figureOf` in reward-cards.ts). */
export type FigureRule =
  | { tag: 'first-band-stories' }
  | { tag: 'sb423-small-days' }
  | { tag: 'bond-term-years' }
  | { tag: 'benchmark-review-days' }
  | { tag: 'general-revenue-term-years' }
  | { tag: 'revolving-fund-size' }
  | { tag: 'regional-bond-production' }
  | { tag: 'federal-support-term-years' }
  | { tag: 'discretionary-share' }
  | { tag: 'public-bank-five-years' }
  | { tag: 'state-bond-total' };

/** What the reward card shows beside the entry's label. */
interface CardCopy {
  icon: RewardIcon;
  /** Null: no figure (a retired entry, never dealt). */
  figure: FigureRule | null;
  /** One short sentence that never repeats the figure. */
  cardLine: string;
}

export interface FixedBand {
  maxM: number;
  ft: number;
  stories: number;
}

interface EntryBase {
  key: PolicyKey;
  round: 1 | 2 | 3 | 4;
  label: string;
  /** One line: what the policy is (the explainer's first paragraph). */
  line: string;
  icon: RewardIcon;
  figure: FigureRule | null;
  cardLine: string;
  source: { text: string; href: string | null } | null;
}

export type RoundEntry =
  | (EntryBase & { kind: 'zoning'; stopTypes: StopType[]; bands: FixedBand[] })
  | (EntryBase & { kind: 'permitting'; preset: PresetId })
  | (EntryBase & { kind: 'money'; preset: string });

/** The measure's text: the source of the second state housing bond, a measure of its size. */
const PROP_1_2026_TEXT: EntryBase['source'] = {
  text: 'Proposition 1 (2026), Text of Proposed Laws, Official Voter Information Guide',
  href: 'https://vig.cdn.sos.ca.gov/2026/general/pdf/prop1-text-proposed-laws.pdf'
};

const SB79_URL =
  'https://leginfo.legislature.ca.gov/faces/billNavClient.xhtml?bill_id=202520260SB79';

const source = (p: Provenance): EntryBase['source'] => ({
  text: p.label,
  href: p.sources[0]?.url ?? null
});

const presetSource = (id: PresetId, which: 'first' | 'last'): EntryBase['source'] => {
  const p = PRESETS.find((x) => x.id === id);
  if (p === undefined || !p.available) throw new Error(`preset ${id} is not available`);
  return source(which === 'first' ? p.provenance[0] : p.provenance[p.provenance.length - 1]);
};

function zoning(
  key: PolicyKey,
  round: 1 | 2 | 3 | 4,
  label: string,
  line: string,
  card: CardCopy,
  stopTypes: StopType[],
  bands: FixedBand[],
  src: EntryBase['source']
): RoundEntry {
  return { key, round, kind: 'zoning', label, line, ...card, source: src, stopTypes, bands };
}

function permitting(
  key: PolicyKey,
  round: 1 | 2 | 3 | 4,
  label: string,
  line: string,
  card: CardCopy,
  preset: PresetId,
  which: 'first' | 'last'
): RoundEntry {
  return {
    key,
    round,
    kind: 'permitting',
    label,
    line,
    ...card,
    preset,
    source: presetSource(preset, which)
  };
}

function money(
  key: PolicyKey,
  round: 1 | 2 | 3 | 4,
  label: string,
  line: string,
  card: CardCopy,
  preset: string,
  src: EntryBase['source']
): RoundEntry {
  return { key, round, kind: 'money', label, line, ...card, preset, source: src };
}

/** The twelve offered, by round, then zoning, permitting, money. */
export const CATALOGUE: readonly RoundEntry[] = [
  zoning(
    'transit-rail',
    1,
    'Taller near BART and Caltrain',
    "What if SB 79's default tiers applied near BART and Caltrain: Tier 1 heights.",
    {
      icon: 'rail',
      figure: { tag: 'first-band-stories' },
      cardLine: 'Walking distance to a station.'
    },
    ['regionalRail'],
    [
      { maxM: 402, ft: 75, stories: 7 },
      { maxM: 805, ft: 65, stories: 6 }
    ],
    { text: 'SB 79 (2025), Tier 1', href: SB79_URL }
  ),
  permitting(
    'sb423-clock',
    1,
    'SB 423 clock',
    'Streamlined approvals meet the state deadline.',
    {
      icon: 'deadline-clock',
      figure: { tag: 'sb423-small-days' },
      cardLine: "The state's deadline. 180 for the biggest."
    },
    'sb423Clock',
    'first'
  ),
  money(
    'housing-bond',
    1,
    'Housing bond',
    'A City bond for affordable homes, repaid over 20 years.',
    {
      icon: 'bond',
      figure: { tag: 'bond-term-years' },
      cardLine: 'Borrow now, build affordable homes.'
    },
    'housing-bond',
    source(BOND_PRINCIPAL.provenance)
  ),
  zoning(
    'transit-metro',
    2,
    'Taller near Muni Metro',
    "What if SB 79's default tiers applied near Muni Metro: Tier 2 heights.",
    {
      icon: 'metro',
      figure: { tag: 'first-band-stories' },
      cardLine: 'Walking distance to Muni Metro.'
    },
    ['metro'],
    [
      { maxM: 402, ft: 65, stories: 6 },
      { maxM: 805, ft: 55, stories: 5 }
    ],
    { text: 'SB 79 (2025), Tier 2', href: SB79_URL }
  ),
  permitting(
    'benchmark-permits',
    2,
    'Benchmark permits',
    'Permit review takes 134 days, not 280.',
    {
      icon: 'fast-permits',
      figure: { tag: 'benchmark-review-days' },
      cardLine: 'Permits in half the time.'
    },
    'benchmarkPermits',
    'last'
  ),
  money(
    'general-revenue',
    2,
    'General revenue',
    'More City money for affordable homes each year for 30 years.',
    {
      icon: 'city-money',
      figure: { tag: 'general-revenue-term-years' },
      cardLine: 'City money for affordable homes, every year.'
    },
    'general-revenue',
    source(GENERAL_FUND_FY25.provenance)
  ),
  zoning(
    'transit-bus',
    3,
    'Taller near bus',
    "What if SB 79's default tiers applied at rapid and frequent bus stops, one step below Tier 2.",
    {
      icon: 'bus',
      figure: { tag: 'first-band-stories' },
      cardLine: 'Walking distance to a frequent bus.'
    },
    ['rapidBus', 'frequentBus'],
    [
      { maxM: 300, ft: 55, stories: 5 },
      { maxM: 600, ft: 45, stories: 4 }
    ],
    null
  ),
  money(
    'regional-bond',
    3,
    'Regional housing bond',
    "A Bay Area bond; San Francisco's share builds affordable homes.",
    {
      icon: 'regional-bond',
      figure: { tag: 'regional-bond-production' },
      cardLine: "The Bay Area's bond, built here."
    },
    'regional-bond',
    source(REGIONAL_BOND_ALLOTMENT.provenance)
  ),
  money(
    'federal-support',
    3,
    'Federal support',
    'Yearly federal money for ten years; wins more rounds of bonds and tax credits.',
    {
      icon: 'federal',
      figure: { tag: 'federal-support-term-years' },
      cardLine: 'A federal grant, every year.'
    },
    'federal-support',
    source(FEDERAL_SUPPORT_AMOUNT_PROVENANCE)
  ),
  permitting(
    'no-discretionary',
    4,
    'No discretionary review',
    'Projects that meet the code skip hearings.',
    {
      icon: 'no-hearing',
      figure: { tag: 'discretionary-share' },
      cardLine: 'Meet the code, start building.'
    },
    'noDiscretionary',
    'first'
  ),
  money(
    'public-bank',
    4,
    'Public bank',
    'Public bank loans to affordable housing.',
    {
      icon: 'bank',
      figure: { tag: 'public-bank-five-years' },
      cardLine: 'City money for housing loans, over five years.'
    },
    'public-bank',
    source(PUBLIC_BANK_HOUSING.provenance)
  ),
  money(
    'state-bond-next',
    4,
    'Second state housing bond',
    'A second state bond the size of Proposition 1 (2026); wins more rounds.',
    {
      icon: 'state-money',
      figure: { tag: 'state-bond-total' },
      cardLine: 'Another state bond for affordable homes.'
    },
    'state-bond-next',
    PROP_1_2026_TEXT
  )
];

/**
 * Entries in no round's offer that the game still knows: a saved game that opened their round
 * with one loads, shows and runs it (limitsOf), and the version 2 upgrade reads their keys.
 * `state-double` stood where `state-bond-next` stands in round 4; `revolving-fund` stood where
 * `regional-bond` stands in round 3.
 */
export const RETIRED: readonly RoundEntry[] = [
  money(
    'state-double',
    4,
    'State money doubled',
    "Twice today's state money for ten years.",
    {
      icon: 'state-money',
      figure: null,
      cardLine: "Twice the state's money, for ten years."
    },
    'state-double',
    source(STATE_DOUBLE_TERM_YEARS.provenance)
  ),
  money(
    'revolving-fund',
    3,
    'Revolving fund',
    'A $100 million fund that lends to private builders.',
    {
      icon: 'revolving',
      figure: null,
      cardLine: 'Lend it, get it back, lend it again.'
    },
    'revolving-fund',
    source(REVOLVING_FUND_SIZE.provenance)
  )
];

/** Every entry the game knows: the offered catalogue, then the retired. */
export const KNOWN: readonly RoundEntry[] = [...CATALOGUE, ...RETIRED];

/** The twelve offered policies' keys, in catalogue order. */
export const POLICY_KEYS: readonly PolicyKey[] = CATALOGUE.map((e) => e.key);

const KNOWN_KEYS: readonly string[] = KNOWN.map((e) => e.key);

/** A key the game knows, offered or retired. */
export function isPolicyKey(x: string): x is PolicyKey {
  return KNOWN_KEYS.includes(x);
}

/** Round `round`'s offer (retired entries are in none). */
export function roundEntries(round: number): RoundEntry[] {
  return CATALOGUE.filter((e) => e.round === round);
}

/** The entry of a known key, offered or retired. */
export function entryOf(key: string): RoundEntry | undefined {
  return KNOWN.find((e) => e.key === key);
}

/** The catalogue kind a policy's selector belongs to; null: none (painted, category). */
function entryKind(tag: Policy['where']['tag']): RoundEntry['kind'] | null {
  if (tag === 'transit') return 'zoning';
  if (tag === 'routes') return 'permitting';
  if (tag === 'fund' || tag === 'baseline' || tag === 'terms') return 'money';
  return null;
}

/**
 * The key `p`'s id names: a transit policy whose id is a transit key; a routes, fund, baseline or
 * terms policy whose id is a permitting or money key, or that key with `-2`, `-3`, ... (a money
 * entry may add several policies); else null. Ids survive every edit, so this key does too.
 */
export function keyOfId(p: Policy): PolicyKey | null {
  const kind = entryKind(p.where.tag);
  if (kind === null) return null;
  const e = entryOf(p.id) ?? (kind === 'zoning' ? undefined : entryOf(p.id.replace(/-\d+$/, '')));
  return e !== undefined && e.kind === kind ? e.key : null;
}

/**
 * keyOfId; else a routes policy whose preset is a permitting entry's, or a fund, baseline or
 * terms policy whose string preset is a money entry's (a document from before the ids, such as a
 * version 2 game's: offerThrough gives those their key's id); else null.
 */
export function keyOf(p: Policy): PolicyKey | null {
  const byId = keyOfId(p);
  if (byId !== null) return byId;
  const kind = entryKind(p.where.tag);
  if (kind === null || kind === 'zoning' || p.preset === null) return null;
  const e = KNOWN.find((x) => x.kind === kind && 'preset' in x && x.preset === p.preset);
  return e === undefined ? null : e.key;
}

/** The ids for `n` policies of `key`: `key`, then `key-2`, `key-3`, ..., none in `used`. */
export function keyIds(key: PolicyKey, n: number, used: ReadonlySet<string>): string[] {
  const out: string[] = [];
  for (let i = 1; out.length < n; i++) {
    const id = i === 1 ? key : `${key}-${i}`;
    if (!used.has(id)) out.push(id);
  }
  return out;
}

const metres = (m: number): string => m.toLocaleString('en-US');

/**
 * "75 ft within 402 m, 65 ft from 402 to 805 m" when `bands` equal `entry`'s fixed bands (maxM and
 * stories), else "7 stories within 402 m, 6 stories from 402 to 805 m".
 */
export function bandsText(bands: readonly TransitBand[], entry?: RoundEntry): string {
  const sorted = bandsInnermostFirst(bands);
  const fixed = entry?.kind === 'zoning' ? entry.bands : null;
  const same =
    fixed !== null &&
    fixed.length === sorted.length &&
    fixed.every((f, i) => f.maxM === sorted[i].maxM && f.stories === sorted[i].stories);
  return sorted
    .map((b, i) => {
      const what = same
        ? `${fixed[i].ft} ft`
        : `${b.stories} ${b.stories === 1 ? 'story' : 'stories'}`;
      return i === 0
        ? `${what} within ${metres(b.maxM)} m`
        : `${what} from ${metres(sorted[i - 1].maxM)} to ${metres(b.maxM)} m`;
    })
    .join(', ');
}

/**
 * Zoning: bandsText of `p`'s first bands span (entry's bands without `p`). Others: `line` with its
 * first letter lowered and its final period dropped.
 */
export function rulesText(entry: RoundEntry, p?: Policy): string {
  if (entry.kind === 'zoning') {
    const span = p?.spans.find((s) => s.what.tag === 'bands');
    const bands = span !== undefined && span.what.tag === 'bands' ? span.what.bands : entry.bands;
    return bandsText(bands, entry);
  }
  const line = entry.line.replace(/\.$/, '');
  return line.charAt(0).toLowerCase() + line.slice(1);
}
