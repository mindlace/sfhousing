import { describe, expect, it } from 'vitest';
import { storiesFromFt } from '../../../../pipeline/lib/heights';
import { REGIONAL_BOND_ALLOTMENT } from '$lib/sim-page/funding-sources';
import type { Selector, Policy } from '$lib/timeline/policy4';
import {
  bandsText,
  CATALOGUE,
  entryOf,
  isPolicyKey,
  KNOWN,
  keyIds,
  keyOf,
  keyOfId,
  POLICY_KEYS,
  RETIRED,
  ROUNDS,
  roundEntries,
  rulesText,
  type RoundEntry
} from './rounds';

function pol(id: string, where: Selector, preset: string | null): Policy {
  return { id, label: id, preset, on: true, where, spans: [] };
}

describe('the round catalogue', () => {
  it("twelve policies, three per round, in the spec's rounds", () => {
    expect(CATALOGUE.map((e) => [e.key, e.round])).toEqual([
      ['transit-rail', 1],
      ['sb423-clock', 1],
      ['housing-bond', 1],
      ['transit-metro', 2],
      ['benchmark-permits', 2],
      ['general-revenue', 2],
      ['transit-bus', 3],
      ['regional-bond', 3],
      ['federal-support', 3],
      ['no-discretionary', 4],
      ['public-bank', 4],
      ['state-bond-next', 4]
    ]);
    expect(ROUNDS).toBe(4);
    expect([1, 2, 3, 4].map((r) => roundEntries(r).length)).toEqual([3, 3, 3, 3]);
    expect(POLICY_KEYS).toEqual(CATALOGUE.map((e) => e.key));
  });

  it('round 4 offers the second state housing bond, the measure its source', () => {
    expect(roundEntries(4).map((e) => e.key)).toEqual([
      'no-discretionary',
      'public-bank',
      'state-bond-next'
    ]);
    expect(entryOf('state-bond-next')).toEqual({
      key: 'state-bond-next',
      round: 4,
      kind: 'money',
      label: 'Second state housing bond',
      line: 'A second state bond the size of Proposition 1 (2026); wins more rounds.',
      icon: 'state-money',
      figure: { tag: 'state-bond-total' },
      cardLine: 'Another state bond for affordable homes.',
      preset: 'state-bond-next',
      source: {
        text: 'Proposition 1 (2026), Text of Proposed Laws, Official Voter Information Guide',
        href: 'https://vig.cdn.sos.ca.gov/2026/general/pdf/prop1-text-proposed-laws.pdf'
      }
    });
  });

  it('state-double is retired: a known key with its entry, in no offer', () => {
    expect(RETIRED.map((e) => e.key)).toEqual(['state-double', 'revolving-fund']);
    expect(KNOWN).toEqual([...CATALOGUE, ...RETIRED]);
    expect(entryOf('state-double')).toMatchObject({
      round: 4,
      kind: 'money',
      label: 'State money doubled',
      preset: 'state-double'
    });
    expect(isPolicyKey('state-double')).toBe(true);
    expect(isPolicyKey('state-off')).toBe(false);
    expect(POLICY_KEYS).not.toContain('state-double');
    for (const r of [1, 2, 3, 4])
      expect(roundEntries(r).map((e) => e.key)).not.toContain('state-double');
    expect(keyOf(pol('x', { tag: 'baseline' }, 'state-double'))).toBe('state-double');
  });

  it('revolving-fund is retired: a known key in no offer', () => {
    expect(RETIRED.map((e) => e.key)).toEqual(['state-double', 'revolving-fund']);
    expect(entryOf('revolving-fund')).toMatchObject({ round: 3, kind: 'money' });
    expect(isPolicyKey('revolving-fund')).toBe(true);
    expect(POLICY_KEYS).not.toContain('revolving-fund');
    for (const r of [1, 2, 3, 4])
      expect(roundEntries(r).map((e) => e.key)).not.toContain('revolving-fund');
  });

  it('round 3 offers the regional bond', () => {
    expect(roundEntries(3).map((e) => e.key)).toEqual([
      'transit-bus',
      'regional-bond',
      'federal-support'
    ]);
    expect(entryOf('regional-bond')).toMatchObject({
      round: 3,
      kind: 'money',
      label: 'Regional housing bond',
      preset: 'regional-bond'
    });
    expect(entryOf('regional-bond')!.source!.href).toBe(
      REGIONAL_BOND_ALLOTMENT.provenance.sources[0].url
    );
  });

  it('State and federal money reads as rounds won', () => {
    expect(entryOf('federal-support')!.line).toMatch(/wins more rounds/);
    expect(entryOf('state-bond-next')!.line).toMatch(/wins more rounds/);
    for (const e of CATALOGUE) expect(e.line).not.toMatch(/pool/);
  });

  it('fixed transit values: SB 79 Tier 1, Tier 2, and the bus rule', () => {
    const z = (k: string) => entryOf(k) as Extract<RoundEntry, { kind: 'zoning' }>;
    expect(z('transit-rail').stopTypes).toEqual(['regionalRail']);
    expect(z('transit-rail').bands).toEqual([
      { maxM: 402, ft: 75, stories: 7 },
      { maxM: 805, ft: 65, stories: 6 }
    ]);
    expect(z('transit-metro').bands).toEqual([
      { maxM: 402, ft: 65, stories: 6 },
      { maxM: 805, ft: 55, stories: 5 }
    ]);
    expect(z('transit-bus').stopTypes).toEqual(['rapidBus', 'frequentBus']);
    expect(z('transit-bus').bands).toEqual([
      { maxM: 300, ft: 55, stories: 5 },
      { maxM: 600, ft: 45, stories: 4 }
    ]);
    for (const e of CATALOGUE)
      if (e.kind === 'zoning') for (const b of e.bands) expect(b.stories).toBe(storiesFromFt(b.ft));
  });

  it('the transit lines say "what if SB 79\'s default tiers applied"', () => {
    for (const k of ['transit-rail', 'transit-metro', 'transit-bus'])
      expect(entryOf(k)!.line).toMatch(/^What if SB 79's default tiers applied/);
  });

  it('presets: the version 2 node ids map to their presets', () => {
    expect(
      CATALOGUE.filter((e) => e.kind !== 'zoning').map((e) => [
        e.key,
        (e as { preset: string }).preset
      ])
    ).toEqual([
      ['sb423-clock', 'sb423Clock'],
      ['housing-bond', 'housing-bond'],
      ['benchmark-permits', 'benchmarkPermits'],
      ['general-revenue', 'general-revenue'],
      ['regional-bond', 'regional-bond'],
      ['federal-support', 'federal-support'],
      ['no-discretionary', 'noDiscretionary'],
      ['public-bank', 'public-bank'],
      ['state-bond-next', 'state-bond-next']
    ]);
  });

  it('keyOf', () => {
    expect(keyOf(pol('transit-rail', { tag: 'transit', stopTypes: ['regionalRail'] }, null))).toBe(
      'transit-rail'
    );
    expect(keyOf(pol('transit-rail', { tag: 'painted' }, null))).toBeNull();
    expect(keyOf(pol('timing', { tag: 'routes' }, 'sb423Clock'))).toBe('sb423-clock');
    expect(keyOf(pol('timing', { tag: 'routes' }, null))).toBeNull();
    expect(keyOf(pol('fund', { tag: 'fund', pool: 'p' }, 'housing-bond'))).toBe('housing-bond');
    expect(keyOf(pol('fund', { tag: 'fund', pool: 'p' }, 'state-off'))).toBeNull();
    // The id first: an edited money policy (preset null) keeps the key its id names.
    expect(keyOf(pol('housing-bond', { tag: 'fund', pool: 'p' }, null))).toBe('housing-bond');
    expect(keyOf(pol('housing-bond-2', { tag: 'terms' }, null))).toBe('housing-bond');
    expect(keyOf(pol('no-discretionary', { tag: 'routes' }, 'observed'))).toBe('no-discretionary');
  });

  it('keyOfId: the key an id names, for a selector of its kind only', () => {
    expect(keyOfId(pol('housing-bond', { tag: 'fund', pool: 'p' }, null))).toBe('housing-bond');
    expect(keyOfId(pol('state-double-3', { tag: 'baseline' }, null))).toBe('state-double');
    expect(keyOfId(pol('sb423-clock', { tag: 'routes' }, null))).toBe('sb423-clock');
    expect(keyOfId(pol('fund', { tag: 'fund', pool: 'p' }, 'housing-bond'))).toBeNull();
    expect(keyOfId(pol('housing-bond', { tag: 'routes' }, null))).toBeNull();
    expect(keyOfId(pol('housing-bond', { tag: 'transit', stopTypes: [] }, null))).toBeNull();
    // Transit keeps the exact id.
    expect(keyOfId(pol('transit-rail-2', { tag: 'transit', stopTypes: [] }, null))).toBeNull();
  });

  it('keyIds', () => {
    expect(keyIds('housing-bond', 1, new Set())).toEqual(['housing-bond']);
    expect(keyIds('housing-bond', 3, new Set(['housing-bond-2']))).toEqual([
      'housing-bond',
      'housing-bond-3',
      'housing-bond-4'
    ]);
  });

  it('bandsText and rulesText', () => {
    const rail = entryOf('transit-rail')!;
    expect(
      bandsText(
        [
          { maxM: 402, stories: 7 },
          { maxM: 805, stories: 6 }
        ],
        rail
      )
    ).toBe('75 ft within 402 m, 65 ft from 402 to 805 m');
    expect(
      bandsText(
        [
          { maxM: 402, stories: 12 },
          { maxM: 1200, stories: 6 }
        ],
        rail
      )
    ).toBe('12 stories within 402 m, 6 stories from 402 to 1,200 m');
    expect(rulesText(entryOf('benchmark-permits')!)).toBe('permit review takes 134 days, not 280');
  });
});

describe('the card copy', () => {
  it("each entry's card line is the spec's and ends with a period; every icon is distinct", () => {
    expect(CATALOGUE.map((e) => [e.key, e.cardLine])).toEqual([
      ['transit-rail', 'Walking distance to a station.'],
      ['sb423-clock', "The state's deadline. 180 for the biggest."],
      ['housing-bond', 'Borrow now, build affordable homes.'],
      ['transit-metro', 'Walking distance to Muni Metro.'],
      ['benchmark-permits', 'Permits in half the time.'],
      ['general-revenue', 'City money for affordable homes, every year.'],
      ['transit-bus', 'Walking distance to a frequent bus.'],
      ['regional-bond', "The Bay Area's bond, built here."],
      ['federal-support', 'A federal grant, every year.'],
      ['no-discretionary', 'Meet the code, start building.'],
      ['public-bank', 'City money for housing loans, over five years.'],
      ['state-bond-next', 'Another state bond for affordable homes.']
    ]);
    for (const e of CATALOGUE) expect(e.cardLine.endsWith('.')).toBe(true);
    expect(new Set(CATALOGUE.map((e) => e.icon)).size).toBe(CATALOGUE.length);
  });
});
