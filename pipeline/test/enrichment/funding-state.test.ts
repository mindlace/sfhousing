// The state group of funding.json (money-limited §sec-design-state): dated streams whose money
// the schema recomputes from the State's award rows and the law amounts each stream states.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  fundingIdsOf,
  parseFundingFile,
  streamMoney,
  type Cite,
  type StateAwardRow,
  type StateGroup,
  type StateStream
} from '../../enrichment/funding-schema';
import { stateCreditRowsOf } from '../../lib/fzp-cal/ctcac';
import { CTCAC_AWARDS_CSV, parseCtcacCsv, readCtcacHeader } from '../../sources/ctcac';

const LIVE = resolve(__dirname, '../../enrichment/funding.json');
const FIXTURE = resolve(__dirname, '../fixtures/mini/enrichment/funding.json');
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const load = (p: string) => JSON.parse(readFileSync(p, 'utf8')) as Record<string, any>;

const CITE: Cite = {
  label: 'Fixture: synthetic award list',
  url: 'https://fixture.invalid/state',
  page: 'p. 1',
  retrieved: '2026-11-28'
};

function row(round: string, dollars: number, statewide: number | null, year = 2024): StateAwardRow {
  return {
    round,
    year,
    projects: dollars > 0 ? [`Project of ${round}`] : [],
    dollars,
    statewideDollars: statewide,
    homes: dollars > 0 ? 100 : null,
    homesFrom: dollars > 0 ? 'list' : null,
    cite: CITE
  };
}

const NONE = { kind: 'none' as const, reason: 'Fixture: no end.', tier: 2 as const, cite: CITE };
const ends = (on: string) => ({
  kind: 'ends' as const,
  on,
  method: 'Fixture: the last paying run.',
  tier: 2 as const,
  cite: CITE
});

const AHSC_ROWS: StateAwardRow[] = [
  row('AHSC Round 6', 50_460_404, 506_300_299, 2022),
  row('AHSC Round 7', 83_000_000, 495_434_676, 2023),
  row('AHSC Round 8', 47_500_000, 544_825_869, 2024),
  row('AHSC Round 9', 68_500_000, 571_223_786, 2025)
];
const AHSC_ROUNDS = AHSC_ROWS.map((r) => r.round);

const ahsc = (): StateStream => ({
  id: 'state-ahsc',
  label: 'AHSC',
  dollarsPerYear: 65_964_133,
  parts: [
    {
      label: 'housing allocation',
      lawDollars: 560_000_000,
      rounds: AHSC_ROUNDS,
      over: null,
      cite: CITE
    }
  ],
  awards: structuredClone(AHSC_ROWS),
  tier: 2,
  method: 'Fixture.',
  cite: CITE,
  bound: NONE
});

const MHP_ROW = row('MHP and Super NOFA', 197_971_808, 2_873_491_540);
const NPLH_ROW = row('No Place Like Home', 91_304_629, null);
const yearlyRuns = (years: number[], dollars: number) =>
  years.map((y) => ({ from: `${y}-07-01`, to: `${y}-07-01`, dollarsPerYear: dollars }));

const prop1 = (): StateStream => ({
  id: 'state-prop-1-2026',
  label: 'Proposition 1',
  schedule: [...yearlyRuns([2028, 2029, 2030, 2031, 2032], 80_773_858), ...yearlyRuns([2033], 0)],
  parts: [
    {
      label: 'MHP',
      lawDollars: 5_100_000_000,
      rounds: ['MHP and Super NOFA'],
      over: null,
      cite: CITE
    },
    {
      label: 'supportive housing',
      lawDollars: 1_150_000_000,
      rounds: ['No Place Like Home'],
      over: 2_000_000_000,
      cite: CITE
    }
  ],
  awards: [structuredClone(MHP_ROW), structuredClone(NPLH_ROW)],
  tier: 2,
  method: 'Fixture.',
  cite: CITE,
  bound: ends('2032-07-01')
});

const mhpGf = (): StateStream => ({
  id: 'state-mhp-general-fund-2026',
  label: 'MHP General Fund',
  schedule: [...yearlyRuns([2028], 12_401_263), ...yearlyRuns([2029], 0)],
  parts: [
    {
      label: 'MHP',
      lawDollars: 180_000_000,
      rounds: ['MHP and Super NOFA'],
      over: null,
      cite: CITE
    }
  ],
  awards: [structuredClone(MHP_ROW)],
  tier: 2,
  method: 'Fixture.',
  cite: CITE,
  bound: ends('2028-07-01')
});

const CREDIT_DOLLARS = [0, 0, 18_653_945, 2_692_243, 0, 0, 20_400_000, 25_393_178];
const credits = (): StateStream => ({
  id: 'state-tax-credits',
  label: 'State credits',
  dollarsPerYear: 8_392_421,
  awards: CREDIT_DOLLARS.map((d, i) => ({
    ...row(`${2018 + i} state credit awards`, d, null, 2018 + i),
    ...(d > 0 ? { homesFrom: 'ctcac' as const, ctcacApplications: [`CA-${2018 + i}-001`] } : {})
  })),
  tier: 2,
  method: 'Fixture.',
  cite: CITE,
  bound: NONE
});

const group = (): StateGroup => ({
  id: 'state',
  label: 'State',
  method: 'Fixture.',
  cites: [CITE],
  streams: [ahsc(), prop1(), mhpGf(), credits()],
  ended: [
    {
      id: 'state-2018-bonds',
      label: '2018 bonds',
      awards: [row('Old round', 1_000_000, 10_000_000, 2020)],
      lastAward: '2024-04-15',
      cite: CITE
    }
  ]
});

/** The mini funding file with `g` (or the synthetic group) as its state. */
function fileWith(g: unknown = group()): Record<string, unknown> {
  const f = load(FIXTURE);
  f.state = g;
  return f;
}
const parse = (f: unknown) => parseFundingFile(f, 'funding.json');

describe('state stream money', () => {
  it('state-ahsc: the law amount times the SF share gives 65,964,133 a year', () => {
    const m = streamMoney(ahsc());
    expect(m.total).toBeCloseTo(65_964_132.64, 2);
    expect(m.dollarsPerYear).toBe(65_964_133);
    expect(m.runDollars).toBeNull();
    expect(m.payingRuns).toBe(0);
    expect(parse(fileWith()).state.streams[0].dollarsPerYear).toBe(65_964_133);
  });

  it('a yearly stream with parts is priced from its parts, not its rows mean', () => {
    const s = ahsc();
    delete s.parts;
    expect(streamMoney(s).dollarsPerYear).toBe(62_365_101);
    expect(streamMoney(ahsc()).dollarsPerYear).toBe(65_964_133);
  });

  it('a yearly stream without parts takes its rows mean over distinct rounds', () => {
    const s = credits();
    expect(s.awards.reduce((a, r) => a + r.dollars, 0)).toBe(67_139_366);
    expect(s.awards.filter((r) => r.dollars === 0)).toHaveLength(4);
    expect(streamMoney(s).dollarsPerYear).toBe(8_392_421);
  });

  it('state-prop-1-2026: share rows and law amounts give 403,869,291 in five runs', () => {
    const m = streamMoney(prop1());
    expect(m.total).toBeCloseTo(403_869_291.09, 2);
    expect(m.runDollars).toBe(80_773_858);
    expect(m.payingRuns).toBe(5);
    expect(m.dollarsPerYear).toBeNull();
    const s = parse(fileWith()).state.streams[1];
    expect(s.schedule).toEqual([
      ...yearlyRuns([2028, 2029, 2030, 2031, 2032], 80_773_858),
      ...yearlyRuns([2033], 0)
    ]);
    expect(s.bound).toMatchObject({ kind: 'ends', on: '2032-07-01' });
    expect(s.schedule!.reduce((a, r) => a + r.dollarsPerYear, 0)).toBe(403_869_290);
  });

  it('state-mhp-general-fund-2026: one run of 12,401,263 on 2028-07-01', () => {
    const m = streamMoney(mhpGf());
    expect(m.runDollars).toBe(12_401_263);
    expect(m.payingRuns).toBe(1);
    const s = parse(fileWith()).state.streams[2];
    expect(s.schedule).toEqual([...yearlyRuns([2028], 12_401_263), ...yearlyRuns([2029], 0)]);
    expect(s.bound).toMatchObject({ kind: 'ends', on: '2028-07-01' });
  });
});

describe('the state group schema', () => {
  /** Parse fileWith(g) after `mutate` and expect a throw containing every message. */
  function rejects(mutate: (g: StateGroup) => void, ...messages: string[]): void {
    const g = group();
    mutate(g);
    let thrown = '';
    try {
      parse(fileWith(g));
    } catch (e) {
      thrown = String(e);
    }
    for (const m of messages) expect(thrown).toContain(m);
    expect(thrown).not.toBe('');
  }

  it('parses the synthetic group', () => {
    expect(parse(fileWith()).state.streams.map((s) => s.id)).toEqual([
      'state-ahsc',
      'state-prop-1-2026',
      'state-mhp-general-fund-2026',
      'state-tax-credits'
    ]);
  });

  it('a stream whose money differs from its rows by a dollar fails', () => {
    rejects((g) => (g.streams[0].dollarsPerYear = 65_964_134), '$.state.streams[0].dollarsPerYear');
    rejects(
      (g) => (g.streams[1].schedule![2].dollarsPerYear = 80_773_859),
      '$.state.streams[1].schedule[2]'
    );
    rejects(
      (g) => (g.streams[2].schedule![0].dollarsPerYear = 12_401_264),
      '$.state.streams[2].schedule[0]'
    );
    rejects((g) => (g.streams[3].dollarsPerYear = 8_392_420), '$.state.streams[3].dollarsPerYear');
  });

  it('a stream with no award rows fails', () => {
    rejects((g) => {
      g.streams[3].awards = [];
    }, '$.state.streams[3].awards');
  });

  it('a yearly stream with a schedule, or a scheduled stream without parts, fails', () => {
    rejects(
      (g) => (g.streams[0].schedule = yearlyRuns([2028], 1)),
      '$.state.streams[0]: a stream has exactly one of dollarsPerYear and schedule'
    );
    rejects((g) => {
      delete g.streams[1].schedule;
      delete g.streams[1].dollarsPerYear;
    }, '$.state.streams[1]: a stream has exactly one of dollarsPerYear and schedule');
    rejects(
      (g) => delete g.streams[1].parts,
      '$.state.streams[1].parts: a scheduled stream is priced from its parts'
    );
  });

  it('a part naming a round its stream has no row for fails', () => {
    rejects(
      (g) => (g.streams[2].parts![0].rounds = ['MHP and Super NOFA', 'No Place Like Home']),
      '$.state.streams[2].parts[0].rounds[1]: a part names only rounds of its own stream'
    );
  });

  it('a scheduled stream must close with one run of 0 a year after its last paying run', () => {
    const CLOSE = 'a scheduled stream closes with one run of 0 a year after its last paying run';
    rejects((g) => g.streams[1].schedule!.pop(), CLOSE);
    rejects(
      (g) => (g.streams[1].schedule![5] = yearlyRuns([2034], 0)[0]),
      '$.state.streams[1].schedule',
      CLOSE
    );
    rejects((g) => {
      const runs = g.streams[1].schedule!;
      runs[1] = { ...runs[1], dollarsPerYear: 0 };
    }, CLOSE);
    rejects(
      (g) => (g.streams[1].bound = ends('2033-07-01')),
      "a scheduled stream's bound is ends, on its last paying run's to"
    );
  });

  it('a row with homes needs homesFrom, and ctcac homes need application numbers', () => {
    rejects(
      (g) => (g.streams[0].awards[0].homesFrom = null),
      '$.state.streams[0].awards[0]: homesFrom is null exactly when homes is null'
    );
    rejects(
      (g) => delete g.streams[3].awards[2].ctcacApplications,
      '$.state.streams[3].awards[2]: ctcacApplications are given exactly when homesFrom is ctcac'
    );
    rejects(
      (g) => (g.streams[0].awards[0].ctcacApplications = ['CA-2022-001']),
      '$.state.streams[0].awards[0]: ctcacApplications are given exactly when homesFrom is ctcac'
    );
  });

  it('a row of 0 dollars names no project, and a row naming projects has dollars above 0', () => {
    const MSG = 'a row names projects exactly when its dollars are above 0';
    rejects((g) => (g.streams[3].awards[0].projects = ['A']), '$.state.streams[3].awards[0]', MSG);
    rejects((g) => (g.streams[3].awards[2].projects = []), '$.state.streams[3].awards[2]', MSG);
  });

  it('a row a part reads needs statewideDollars; a credit or acquisition row may be null', () => {
    rejects(
      (g) => (g.streams[0].awards[1].statewideDollars = null),
      '$.state.streams[0].awards[1].statewideDollars: a row a part reads with over null'
    );
    const g = group();
    g.acquisitions = [row('Homekey Round 3', 26_451_797, null, 2023)];
    expect(parse(fileWith(g)).state.streams[3].awards[0].statewideDollars).toBeNull();
  });

  it('an id shared by a stream, an ended programme, a City source, federal or state fails', () => {
    const ID = 'funding ids must be unique';
    rejects((g) => (g.streams[1].id = 'state-ahsc'), '$.state.streams[1].id', ID);
    rejects((g) => (g.ended[0].id = 'state-ahsc'), '$.state.ended[0].id', ID);
    rejects((g) => (g.streams[0].id = 'city-debt'), '$.state.streams[0].id', ID);
    rejects((g) => (g.streams[0].id = 'federal-tax-credits'), ID);
    rejects((g) => (g.streams[0].id = 'state'), ID);
    const f = parse(fileWith());
    expect(fundingIdsOf(f).map((x) => x.id)).toEqual([
      ...f.city.sources.map((s) => s.id),
      'state-ahsc',
      'state-prop-1-2026',
      'state-mhp-general-fund-2026',
      'state-tax-credits',
      'state-2018-bonds',
      'federal-tax-credits',
      'state'
    ]);
  });

  it('acquisitions are optional, priced by nothing, and add no id', () => {
    const without = parse(fileWith());
    expect(without.state.acquisitions).toBeUndefined();
    const g = group();
    g.acquisitions = [row('Homekey Round 3', 26_451_797, null, 2023), row('Homekey+', 1, null)];
    const withRows = parse(fileWith(g));
    expect(withRows.state.acquisitions).toHaveLength(2);
    expect(withRows.state.streams.map(streamMoney)).toEqual(without.state.streams.map(streamMoney));
    expect(fundingIdsOf(withRows)).toEqual(fundingIdsOf(without));
  });

  it('rows of one round in two places must carry the same dollars', () => {
    rejects(
      (g) => (g.streams[2].awards[0].dollars += 1),
      'rows of one round carry the same dollars and statewideDollars wherever they are listed'
    );
  });
});

describe('the live state group', () => {
  let parsed: StateGroup | undefined;
  /** The live group, parsed on first use so a parse failure fails the tests, not collection. */
  const live = (): StateGroup => (parsed ??= parseFundingFile(load(LIVE), 'funding.json').state);
  const byId = (id: string) => live().streams.find((s) => s.id === id)!;
  const allCites = (g: StateGroup): Cite[] => [
    ...g.streams.flatMap((s) => s.awards.map((r) => r.cite)),
    ...g.ended.flatMap((e) => e.awards.map((r) => r.cite)),
    ...(g.acquisitions ?? []).map((r) => r.cite)
  ];

  it('the live group: four streams in order, ended 2018 bonds 255,761,707', () => {
    const g = live();
    expect(g.id).toBe('state');
    expect(g.streams.map((s) => s.id)).toEqual([
      'state-ahsc',
      'state-prop-1-2026',
      'state-mhp-general-fund-2026',
      'state-tax-credits'
    ]);
    for (const s of g.streams) expect(s.tier).toBe(2);

    const a = byId('state-ahsc');
    expect(a.dollarsPerYear).toBe(65_964_133);
    expect(a.parts!.map((p) => [p.lawDollars, p.over])).toEqual([[560_000_000, null]]);
    expect(a.awards.map((r) => r.round)).toEqual([
      'AHSC Round 6',
      'AHSC Round 7',
      'AHSC Round 8',
      'AHSC Round 9'
    ]);
    expect(a.awards.map((r) => r.dollars)).toEqual([
      50_460_404, 83_000_000, 47_500_000, 68_500_000
    ]);
    expect(a.awards.reduce((s, r) => s + r.statewideDollars!, 0)).toBe(2_117_784_630);
    expect(a.bound.kind).toBe('none');

    const p = byId('state-prop-1-2026');
    expect(streamMoney(p).runDollars).toBe(80_773_858);
    expect(p.schedule).toEqual([
      ...yearlyRuns([2028, 2029, 2030, 2031, 2032], 80_773_858),
      ...yearlyRuns([2033], 0)
    ]);
    expect(p.bound).toMatchObject({ kind: 'ends', on: '2032-07-01' });
    expect(p.parts!.map((x) => [x.lawDollars, x.over])).toEqual([
      [5_100_000_000, null],
      [1_150_000_000, 2_000_000_000]
    ]);
    const sumOf = (rounds: string[]) =>
      p.awards.filter((r) => rounds.includes(r.round)).reduce((s, r) => s + r.dollars, 0);
    expect(sumOf(p.parts![0].rounds)).toBe(197_971_808);
    expect(
      p.awards
        .filter((r) => p.parts![0].rounds.includes(r.round))
        .reduce((s, r) => s + r.statewideDollars!, 0)
    ).toBe(2_873_491_540);
    expect(sumOf(p.parts![1].rounds)).toBe(91_304_629);

    const m = byId('state-mhp-general-fund-2026');
    expect(m.schedule).toEqual([...yearlyRuns([2028], 12_401_263), ...yearlyRuns([2029], 0)]);
    expect(m.bound).toMatchObject({ kind: 'ends', on: '2028-07-01' });
    expect(m.parts!.map((x) => [x.lawDollars, x.over])).toEqual([[180_000_000, null]]);
    expect(m.awards).toEqual(p.awards.filter((r) => p.parts![0].rounds.includes(r.round)));

    const c = byId('state-tax-credits');
    const csv = readFileSync(CTCAC_AWARDS_CSV, 'utf8');
    expect(c.dollarsPerYear).toBe(8_392_421);
    expect(c.parts).toBeUndefined();
    expect(c.bound.kind).toBe('none');
    expect(c.awards).toEqual(stateCreditRowsOf(parseCtcacCsv(csv), readCtcacHeader(csv)!));
    for (const r of c.awards) expect(r.statewideDollars).toBeNull();

    const bonds = g.ended.find((e) => e.id === 'state-2018-bonds')!;
    expect(bonds.awards.reduce((s, r) => s + r.dollars, 0)).toBe(255_761_707);
    expect(g.ended.length).toBe(3);
    for (const r of allCites(g)) expect(r.url.startsWith('https://')).toBe(true);
  });

  it('the live acquisitions: the five Homekey awards read', () => {
    const g = live();
    const acq = g.acquisitions!;
    expect(acq.flatMap((r) => r.projects)).toEqual([
      '685 Ellis',
      '42 Otis Street',
      '1035 Van Ness',
      '835 Turk Street',
      '629 Post'
    ]);
    expect(acq.reduce((s, r) => s + r.dollars, 0)).toBe(101_471_853);
    expect(acq.map((r) => r.cite.url)).toEqual([
      'https://www.hcd.ca.gov/sites/default/files/docs/grants-and-funding/homekey/homekey-round-3-awardee-list.pdf',
      'https://www.hcd.ca.gov/sites/default/files/docs/grants-and-funding/homekey/hk-plus-awardee-list.pdf'
    ]);
    for (const r of acq) expect(r.statewideDollars).toBeNull();
    expect(g.method).toContain('Homekey Rounds 1 and 2');
  });

  it('rows of one round in two places carry the same dollars', () => {
    const g = live();
    const seen = new Map<string, StateAwardRow>();
    let shared = 0;
    for (const r of [...g.streams.flatMap((s) => s.awards), ...g.ended.flatMap((e) => e.awards)]) {
      const o = seen.get(r.round);
      if (o) {
        shared++;
        expect([r.dollars, r.statewideDollars]).toEqual([o.dollars, o.statewideDollars]);
      } else seen.set(r.round, r);
    }
    expect(shared).toBeGreaterThan(10);
  });

  it('the live methods state their rules and figures', () => {
    const g = live();
    const order = g.method.indexOf('tier 4');
    expect(order).toBeGreaterThanOrEqual(0);
    const at = g.streams.map((s) => g.method.indexOf(s.id));
    expect(at.every((i, k) => i >= 0 && (k === 0 || i > at[k - 1]))).toBe(true);
    for (const t of [
      'tier 2',
      'more than $1.2 billion',
      '21-06',
      '23 ',
      'Supportive Housing Multifamily Housing Program',
      'AHSC Rounds 3 and 4',
      'Homekey Rounds 1 and 2'
    ]) {
      expect(g.method).toContain(t);
    }
    const has = (id: string, words: string[]) => {
      for (const w of words) expect(byId(id).method).toContain(w);
    };
    has('state-ahsc', [
      '§39719.4(c)(1)(A)(i)',
      'SB 193',
      '560,000,000',
      '249,460,404',
      '2,117,784,630',
      '§39719.4(c)(3)',
      'proportion',
      '§75212(b)(1)',
      'one-stop shop',
      '1 July 2027',
      '240,000,000'
    ]);
    has('state-prop-1-2026', [
      '7,912,420',
      '5,013,260',
      '2,899,160',
      '5,203',
      '42,318',
      'preliminary',
      '2026-12-11'
    ]);
    has('state-mhp-general-fund-2026', ['180,000,000', 'Department of Finance', 'not yet awarded']);
    has('state-tax-credits', ['§12206', '500 million', 'not what they sold for']);
    expect(g.method).not.toContain('reads as spent');
    const gap = g.ended.find((e) => e.id === 'state-mhp-gap-2026')!;
    expect(gap.cite.url).toBe(gap.awards[0].cite.url);
    expect(gap.label).not.toContain('120 million');
    for (const c of [...g.cites, ...g.ended.map((e) => e.cite)]) {
      if (c.url.includes('lao.ca.gov/Publications/Report/5154')) {
        expect(c.quote).toMatch(/^with the exception of \$120 million/);
      }
    }
    expect(g.cites.map((c) => c.url)).toContain(
      'https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=PRC&sectionNum=75212'
    );
  });
});

describe('the mini state group', () => {
  it('the mini group: two yearly and two scheduled streams, the second paying after the first, one ended programme', () => {
    const g = parseFundingFile(load(FIXTURE), 'funding.json').state;
    expect(g.streams.map((s) => [s.id, s.schedule === undefined])).toEqual([
      ['state-ahsc', true],
      ['state-prop-1-2026', false],
      ['state-mhp-general-fund-2026', false],
      ['state-tax-credits', true]
    ]);
    expect(g.streams[0].parts).toHaveLength(1);
    expect(g.streams[0].dollarsPerYear).toBe(3_000_000);
    expect(g.streams[1].schedule).toEqual([
      ...yearlyRuns([2028, 2029], 5_000_000),
      ...yearlyRuns([2030], 0)
    ]);
    expect(g.streams[1].bound).toMatchObject({ kind: 'ends', on: '2029-07-01' });
    expect(g.streams[2].schedule).toEqual([
      ...yearlyRuns([2030, 2031], 2_000_000),
      ...yearlyRuns([2032], 0)
    ]);
    expect(g.streams[2].bound).toMatchObject({ kind: 'ends', on: '2031-07-01' });
    expect(g.streams[3].awards).toHaveLength(1);
    expect(g.streams[3].dollarsPerYear).toBe(2_000_000);
    expect(g.streams[3].bound.kind).toBe('none');
    expect(g.ended.map((e) => e.id)).toEqual(['state-2018-bonds']);
    expect(g.acquisitions).toBeUndefined();
    for (const s of g.streams) expect(s.cite.label).toMatch(/^Fixture:/);
  });
});
