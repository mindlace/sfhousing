import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BuildError } from '../../lib/build-error';
import { R2_POOLS, RIDES_ON, isProgrammeId } from '../../lib/affordable-records/programmes';
import {
  parseMohcdReports,
  type MohcdReportEntry,
  type MohcdReportsFile,
  type TranscribedApplication
} from '../../enrichment/mohcd-reports-schema';
import {
  CITY_CAPITAL_NAMES,
  isCityCapital,
  parseStaffReports,
  type StaffReportEntry
} from '../../enrichment/staff-reports-schema';
import { parseAffordableLinks } from '../../enrichment/affordable-links-schema';

const P = 'mohcd-reports.json';
const report = {
  id: 'mohcd-109-3-2024-q1',
  title: 'Q1 2024',
  period: { from: '2024-01-01', to: '2024-03-31' },
  file: 'evidence/downloads/city/mohcd-109-3-2024-q1/report.pdf',
  url: 'https://example.org/r.pdf',
  retrieved: '2026-11-01'
};
const app = (o: Partial<TranscribedApplication> = {}): TranscribedApplication => ({
  programme: 'federal-tax-credits',
  year: 2022,
  stateRound: 1,
  roundPrinted: 'Round 1',
  outcome: 'awarded',
  dollars: 1000,
  day: '2022-05-18',
  printed: 'awarded',
  ...o
});
const mEntry = (o: Partial<MohcdReportEntry> = {}): MohcdReportEntry => ({
  report: report.id,
  page: 4,
  project: 'Kapuso at the Upper Yard',
  address: '1 Main St',
  homes: 100,
  status: 'Construction',
  stage: 'construction',
  procurement: null,
  loans: [],
  spent: null,
  applications: [],
  bondStatus: null,
  constructionStart: null,
  ...o
});
const mFile = (entries: unknown[] = [], reports: unknown[] = [report]) => ({
  schema: 1,
  reports,
  entries,
  notFound: []
});
const fails = (f: () => unknown, ...words: (string | RegExp)[]) => {
  expect(f).toThrow(BuildError);
  for (const w of words) expect(f).toThrow(w);
};

describe('mohcd-reports schema', () => {
  it('accepts the empty live file and a minimal entry', () => {
    const live = JSON.parse(readFileSync('pipeline/enrichment/mohcd-reports.json', 'utf8'));
    expect(parseMohcdReports(live, P)).toEqual(live);
    const f = mFile([mEntry({ applications: [app()] })]);
    expect((parseMohcdReports(f, P) as MohcdReportsFile).entries).toHaveLength(1);
  });
  it('refuses an entry with no page', () => {
    const { page: _p, ...e } = mEntry();
    fails(() => parseMohcdReports(mFile([e]), P), /mohcd-reports\.json/, /entries\[0\]\.page/);
  });
  it('reads a committed loan line with no approval date', () => {
    const loan = {
      kind: 'finalGap',
      approved: null,
      dollars: 26746467,
      printed: 'Final Gap 26,746,467',
      includes: []
    };
    const f = parseMohcdReports(mFile([mEntry({ loans: [loan as never] })]), P);
    expect(f.entries[0].loans[0].approved).toBeNull();
  });
  it('reads the kind a page prints where another page bears out the kind entered', () => {
    const loan = {
      kind: 'finalGap',
      printedKind: 'preliminaryGap',
      approved: '2022-04-01',
      dollars: 26746467,
      printed: 'Preliminary Gap 26,746,467 Apr. 2022',
      includes: []
    };
    const f = parseMohcdReports(mFile([mEntry({ loans: [loan as never] })]), P);
    expect(f.entries[0].loans[0].printedKind).toBe('preliminaryGap');
    fails(
      () =>
        parseMohcdReports(
          mFile([mEntry({ loans: [{ ...loan, printedKind: 'finalGap' } as never] })]),
          P
        ),
      /loans\[0\]\.printedKind/
    );
  });
  it("reads an application's round from the State's list, with the list's outcome", () => {
    const listed = app({
      programme: 'state-prop-1-2026',
      year: 2023,
      stateRound: 1,
      roundPrinted: 'MHP (2022 SuperNOFA)',
      outcome: 'unknown',
      day: null,
      roundSource: {
        file: 'state/mhp-2023-awards.pdf',
        page: 2,
        day: '2023-06-15',
        outcome: 'awarded'
      }
    } as never);
    const f = parseMohcdReports(mFile([mEntry({ applications: [listed] })]), P);
    expect(f.entries[0].applications[0].roundSource).toEqual({
      file: 'state/mhp-2023-awards.pdf',
      page: 2,
      day: '2023-06-15',
      outcome: 'awarded'
    });
    const wrongYear = { ...listed, year: 2022 };
    fails(
      () => parseMohcdReports(mFile([mEntry({ applications: [wrongYear] })]), P),
      /applications\[0\]\.year/
    );
  });
  it('keeps a planned application apart, by its printed text', () => {
    const f = parseMohcdReports(
      mFile([mEntry({ planned: ['MHP application planned (2022 SuperNOFA)'] } as never)]),
      P
    );
    expect(f.entries[0].planned).toEqual(['MHP application planned (2022 SuperNOFA)']);
  });
  it('reads a mark that names its line by amount and an exact sum that names its pages', () => {
    const mark = {
      kind: 'finalGap',
      known: 'exactSum',
      dollars: 4780239,
      pages: [
        { report: report.id, page: 4 },
        { report: report.id, page: 5 }
      ]
    };
    const loan = {
      kind: 'additionalGap',
      approved: null,
      dollars: 8559766,
      printed: 'x',
      includes: [mark]
    };
    const f = parseMohcdReports(mFile([mEntry({ loans: [loan as never] })]), P);
    expect(f.entries[0].loans[0].includes[0]).toEqual(mark);
    const bad = { ...loan, includes: [{ ...mark, pages: [{ report: 'nope', page: 1 }] }] };
    fails(
      () => parseMohcdReports(mFile([mEntry({ loans: [bad as never] })]), P),
      /includes\[0\]\.pages\[0\]\.report/,
      /nope/
    );
  });
  it('refuses an unknown loan kind', () => {
    const loan = { kind: 'bridge', approved: '2022-01-01', dollars: 5, printed: 'x' };
    fails(
      () => parseMohcdReports(mFile([mEntry({ loans: [loan as never] })]), P),
      /loans\[0\]\.kind/
    );
  });
  it('reads each includes mark with how it is known, and refuses a mark without it', () => {
    const final = {
      kind: 'finalGap' as const,
      approved: '2022-01-01',
      dollars: 26_746_467,
      printed: 'Final Gap $26,746,467',
      includes: [{ kind: 'predevelopment' as const, known: 'exactSum' as const }]
    };
    const f = parseMohcdReports(mFile([mEntry({ loans: [final] })]), P);
    expect(f.entries[0].loans[0].includes).toEqual([{ kind: 'predevelopment', known: 'exactSum' }]);
    for (const known of ['statement', 'evaluation', 'rolledInRule', 'tableTotalRule'] as const) {
      const l = { ...final, includes: [{ kind: 'predevelopment' as const, known }] };
      expect(parseMohcdReports(mFile([mEntry({ loans: [l] })]), P).entries).toHaveLength(1);
    }
    const bare = { ...final, includes: ['predevelopment'] };
    fails(
      () => parseMohcdReports(mFile([mEntry({ loans: [bare as never] })]), P),
      /loans\[0\]\.includes\[0\]/
    );
    const guessed = { ...final, includes: [{ kind: 'predevelopment', known: 'guess' }] };
    fails(
      () => parseMohcdReports(mFile([mEntry({ loans: [guessed as never] })]), P),
      /includes\[0\]\.known/
    );
  });
  it("reads the City's printed total, absent where the report prints none", () => {
    const e = parseMohcdReports(mFile([mEntry({ cityTotal: 30_525_994 })]), P).entries[0];
    expect(e.cityTotal).toBe(30_525_994);
    expect(parseMohcdReports(mFile([mEntry()]), P).entries[0].cityTotal ?? null).toBeNull();
    fails(() => parseMohcdReports(mFile([mEntry({ cityTotal: 5.5 })]), P), /cityTotal/);
  });
  it('reads an amount the table prints with no kind, and refuses one out of the table', () => {
    const u = {
      approved: '2021-05-01',
      dollars: 26_746_467,
      perHome: 230_573,
      column: 1,
      latest: 'additionalGap',
      printed: '$26,746,467 5/1/21',
      includes: [{ kind: 'predevelopment', known: 'exactSum' }]
    };
    const e = parseMohcdReports(mFile([mEntry({ untyped: [u as never] })]), P).entries[0];
    expect(e.untyped).toEqual([u]);
    expect(parseMohcdReports(mFile([mEntry()]), P).entries[0].untyped ?? []).toEqual([]);
    fails(
      () => parseMohcdReports(mFile([mEntry({ untyped: [{ ...u, column: 3 } as never] })]), P),
      /untyped\[0\]\.column/
    );
    fails(
      () => parseMohcdReports(mFile([mEntry({ untyped: [{ ...u, dollars: 5.5 } as never] })]), P),
      /untyped\[0\]\.dollars/
    );
    fails(
      () =>
        parseMohcdReports(mFile([mEntry({ untyped: [{ ...u, kind: 'finalGap' } as never] })]), P),
      /untyped\[0\]/
    );
  });
  it('refuses a loan whose dollars are not whole, naming the report and page', () => {
    const loan = {
      kind: 'finalGap' as const,
      approved: '2022-01-01',
      dollars: 5.5,
      printed: 'x',
      includes: []
    };
    fails(
      () => parseMohcdReports(mFile([mEntry({ loans: [loan] })]), P),
      /not whole/,
      report.id,
      /page 4/
    );
  });
  it('refuses an awarded federal-tax-credits application with no day on a preConstruction entry', () => {
    const e = mEntry({ stage: 'preConstruction', applications: [app({ day: null })] });
    fails(() => parseMohcdReports(mFile([e]), P), /applications\[0\]\.day/, /no day/);
  });
  it('accepts that application on a rehabilitation entry: under its heading, or listed in leftOut', () => {
    const heading = mEntry({
      status: 'REHABILITATION',
      stage: 'preConstruction',
      applications: [app({ day: null })]
    });
    expect(parseMohcdReports(mFile([heading]), P).entries).toHaveLength(1);
    const listed = mEntry({
      project: 'Golden Gate Apartments',
      status: 'Predevelopment',
      stage: 'preConstruction',
      applications: [app({ day: null })]
    });
    const leftOut = [
      { project: 'Golden Gate Apartments', kind: 'rehabilitation', cityProject: '1998-013' }
    ];
    expect(parseMohcdReports({ ...mFile([listed]), leftOut }, P).entries).toHaveLength(1);
  });
  it('accepts that application on an entry in construction and on one complete', () => {
    for (const stage of ['construction', 'complete'] as const) {
      const e = mEntry({ stage, applications: [app({ day: null })] });
      expect(parseMohcdReports(mFile([e]), P).entries).toHaveLength(1);
    }
  });
  it('refuses a programme that is neither an R2 pool id nor other:', () => {
    for (const programme of ['AHSC', 'other:']) {
      const e = mEntry({ applications: [app({ programme })] });
      fails(() => parseMohcdReports(mFile([e]), P), /programme/);
    }
    const ok = mEntry({ applications: [app({ programme: 'other:Sustainable Communities' })] });
    expect(parseMohcdReports(mFile([ok]), P).entries).toHaveLength(1);
  });
  it('refuses an impossible date', () => {
    for (const day of ['2024-13-45', '2023-02-30']) {
      fails(
        () => parseMohcdReports(mFile([], [{ ...report, retrieved: day }]), P),
        /reports\[0\]\.retrieved/
      );
    }
  });
  it('refuses negative dollars and a negative year', () => {
    const loan = {
      kind: 'finalGap' as const,
      approved: '2022-01-01',
      dollars: -5,
      printed: 'x',
      includes: []
    };
    fails(() => parseMohcdReports(mFile([mEntry({ loans: [loan] })]), P), /loans\[0\]\.dollars/);
    fails(
      () => parseMohcdReports(mFile([mEntry({ applications: [app({ dollars: -1 })] })]), P),
      /applications\[0\]\.dollars/
    );
    fails(
      () => parseMohcdReports(mFile([mEntry({ applications: [app({ year: -2022 })] })]), P),
      /applications\[0\]\.year/
    );
  });
  it('refuses an entry naming a report the file does not list', () => {
    fails(
      () => parseMohcdReports(mFile([mEntry({ report: 'nope' })]), P),
      /entries\[0\]\.report/,
      /nope/
    );
  });
  it('refuses a notFound entry with nowhere searched', () => {
    const f = { ...mFile(), notFound: [{ name: 'Q2 2024', searched: [] }] };
    fails(() => parseMohcdReports(f, P), /notFound\[0\]\.searched/);
  });
  it('reads the leftOut list: a rehabilitation naming its City row, the others their report and page', () => {
    const leftOut = [
      { project: 'The Dudley Apartments', kind: 'rehabilitation', cityProject: '2014-001' },
      {
        project: 'Sunnydale Phase 3 Infrastructure',
        kind: 'infrastructure',
        report: report.id,
        page: 7
      },
      {
        project: '725 Harrison',
        kind: 'neitherList',
        report: report.id,
        page: 9,
        addressSearched: '725 Harrison St'
      }
    ];
    expect(parseMohcdReports({ ...mFile(), leftOut }, P).leftOut).toEqual(leftOut);
    expect(parseMohcdReports(mFile(), P).leftOut).toBeUndefined();
  });
  it("reads a listed rehabilitation's row on the portfolio list, and refuses an unknown list", () => {
    const one = { project: 'Positive Match', kind: 'rehabilitation', cityProject: '1997-015' };
    const f = parseMohcdReports({ ...mFile(), leftOut: [{ ...one, cityList: 'portfolio' }] }, P);
    expect(f.leftOut).toEqual([{ ...one, cityList: 'portfolio' }]);
    fails(
      () => parseMohcdReports({ ...mFile(), leftOut: [{ ...one, cityList: 'inclusionary' }] }, P),
      /leftOut\[0\]/
    );
  });
  it('refuses a leftOut entry with no evidence', () => {
    const left = (o: object) => ({ ...mFile(), leftOut: [o] });
    fails(
      () => parseMohcdReports(left({ project: 'Knox SRO', kind: 'rehabilitation' }), P),
      /leftOut\[0\]\.cityProject/
    );
    fails(
      () =>
        parseMohcdReports(
          left({ project: 'Sunnydale Phase 3', kind: 'infrastructure', report: report.id }),
          P
        ),
      /leftOut\[0\]\.page/
    );
    fails(
      () =>
        parseMohcdReports(
          left({ project: '725 Harrison', kind: 'neitherList', report: report.id, page: 9 }),
          P
        ),
      /leftOut\[0\]\.addressSearched/
    );
    fails(
      () =>
        parseMohcdReports(
          left({ project: 'Sunnydale Phase 3', kind: 'infrastructure', report: 'nope', page: 2 }),
          P
        ),
      /leftOut\[0\]\.report/,
      /nope/
    );
  });
  it("reads a neitherList entry's near matches, each a source, id, homes and why", () => {
    const blockF = {
      project: 'Balboa Reservoir - Block F - Educator Housing',
      kind: 'neitherList',
      report: report.id,
      page: 10,
      addressSearched: '11 Frida Kahlo Way',
      nearMatch: [
        {
          source: 'workbook',
          id: 'CA-24-670',
          homes: 128,
          why: 'a different building at a shared address: 151 homes against 128'
        },
        {
          source: 'pipeline',
          id: '2020-018',
          homes: 128,
          why: 'a different building at a shared address: 151 homes against 128'
        }
      ]
    };
    expect(parseMohcdReports({ ...mFile(), leftOut: [blockF] }, P).leftOut).toEqual([blockF]);
    const left = (m: object) => ({ ...mFile(), leftOut: [{ ...blockF, nearMatch: [m] }] });
    const one = blockF.nearMatch[0];
    fails(
      () => parseMohcdReports(left({ ...one, source: 'inclusionary' }), P),
      /leftOut\[0\]\.nearMatch\[0\]\.source/
    );
    fails(
      () => parseMohcdReports(left({ ...one, homes: -1 }), P),
      /leftOut\[0\]\.nearMatch\[0\]\.homes/
    );
    fails(
      () => parseMohcdReports(left({ ...one, why: '' }), P),
      /leftOut\[0\]\.nearMatch\[0\]\.why/
    );
    fails(
      () => parseMohcdReports(left({ source: 'workbook', homes: 1, why: 'x' }), P),
      /leftOut\[0\]\.nearMatch\[0\]\.id/
    );
  });
  it('refuses a leftOut entry of an unknown kind', () => {
    const f = {
      ...mFile(),
      leftOut: [{ project: 'X', kind: 'demolition', report: report.id, page: 2 }]
    };
    fails(() => parseMohcdReports(f, P), /leftOut\[0\]/);
  });
  it('refuses a name listed twice in leftOut', () => {
    const one = { project: 'Knox SRO', kind: 'rehabilitation', cityProject: 'P9' };
    fails(() => parseMohcdReports({ ...mFile(), leftOut: [one, one] }, P), /Knox SRO/);
    const spaced = { ...one, project: ' Knox SRO ', cityProject: 'P8' };
    fails(() => parseMohcdReports({ ...mFile(), leftOut: [one, spaced] }, P), /Knox SRO/);
  });
});

const src = { name: 'SF MOHCD Housing Loan', dollars: 10, note: null };
const sEntry = (o: Partial<StaffReportEntry> = {}): StaffReportEntry => ({
  application: 'CA-24-653',
  meeting: '2024-06-12',
  project: 'X',
  address: null,
  homes: 50,
  credit: '9%',
  round: null,
  roundPrinted: '',
  file: 'f.pdf',
  url: 'https://example.org/f.pdf',
  retrieved: '2026-11-01',
  page: 3,
  construction: [src],
  permanent: [src],
  roundSource: null,
  cityLease: null,
  ...o
});
const sFile = (entries: unknown[]) => ({ schema: 1, entries, notFound: [] });
const SP = 'staff-reports.json';

describe('staff-reports schema', () => {
  it('accepts a minimal entry and the empty live file', () => {
    const live = JSON.parse(readFileSync('pipeline/enrichment/staff-reports.json', 'utf8'));
    expect(parseStaffReports(live, SP)).toEqual(live);
    expect(parseStaffReports(sFile([sEntry()]), SP).entries).toHaveLength(1);
  });
  it('refuses a source whose dollars are not whole', () => {
    const e = sEntry({ permanent: [{ ...src, dollars: 1.5 }] });
    fails(() => parseStaffReports(sFile([e]), SP), /permanent\[0\]\.dollars/, /CA-24-653/);
  });
  it('refuses an entry with no page', () => {
    const { page: _p, ...e } = sEntry();
    fails(() => parseStaffReports(sFile([e]), SP), /entries\[0\]\.page/);
  });
  it('counts MOHCD, OCII, City of SF and City & County of San Francisco as City capital', () => {
    expect(isCityCapital({ name: 'SF MOHCD Housing Loan', dollars: 1, note: null })).toBe(true);
    expect(
      isCityCapital({
        name: 'OCII¹',
        dollars: 1,
        note: 'Office of Community Investment and Infrastructure'
      })
    ).toBe(true);
    expect(isCityCapital({ name: 'City of SF', dollars: 1, note: null })).toBe(true);
    expect(isCityCapital({ name: 'City & County of San Francisco', dollars: 1, note: null })).toBe(
      true
    );
    expect(
      isCityCapital({
        name: 'SFHAF - HHF',
        dollars: 1,
        note: 'San Francisco Housing Accelerator Fund'
      })
    ).toBe(false);
    expect(isCityCapital({ name: 'Citibank: Tax-Exempt', dollars: 1, note: null })).toBe(false);
  });
  it('names the report each City-capital name was first seen in', () => {
    expect(CITY_CAPITAL_NAMES.length).toBeGreaterThan(0);
    for (const n of CITY_CAPITAL_NAMES) {
      expect(n.name).not.toBe('');
      expect(n.firstSeen).not.toBe('');
    }
  });
  it('counts the other spellings of the City and County as City capital', () => {
    for (const name of [
      'City and County of San Francisco',
      'City & County of SF',
      'City and County of SF',
      'CITY OF S.F.'
    ]) {
      expect(isCityCapital({ name, dollars: 1, note: null })).toBe(true);
    }
    expect(
      isCityCapital({ name: 'X', dollars: 1, note: 'City  and  County of San Francisco' })
    ).toBe(true);
  });
  it('does not count a non-City name that holds the words San Francisco', () => {
    const name = 'San Francisco Housing Accelerator Fund';
    expect(isCityCapital({ name, dollars: 1, note: null })).toBe(false);
    expect(isCityCapital({ name: 'X', dollars: 1, note: 'Bank of San Francisco County' })).toBe(
      false
    );
  });
  it('refuses a negative source dollars', () => {
    const e = sEntry({ construction: [{ ...src, dollars: -1 }] });
    fails(() => parseStaffReports(sFile([e]), SP), /construction\[0\]\.dollars/);
  });
  it('refuses a 4% entry with a round and no round source', () => {
    const roundSource = { file: 'list.pdf', page: 4, day: '2021-12-08' };
    const e = sEntry({ credit: '4%', round: 3, meeting: '2022-01-19' });
    fails(() => parseStaffReports(sFile([e]), SP), /entries\[0\]\.roundSource/, /CA-24-653/);
    expect(parseStaffReports(sFile([{ ...e, roundSource }]), SP).entries[0].roundSource).toEqual(
      roundSource
    );
  });
  it('takes a City lease mark that cites its own document and page', () => {
    const cityLease = { file: 'city/memo.pdf', page: 1, printed: 'master leased by HSH' };
    expect(parseStaffReports(sFile([sEntry({ cityLease })]), SP).entries[0].cityLease).toEqual(
      cityLease
    );
    const { file: _f, ...noFile } = cityLease;
    fails(() => parseStaffReports(sFile([sEntry({ cityLease: noFile as never })]), SP), /file/);
  });
  it('counts No Place Like Home money printed under San Francisco as City capital', () => {
    expect(isCityCapital({ name: 'San Francisco-NPLH', dollars: 1, note: null })).toBe(true);
    expect(isCityCapital({ name: 'HCD - NPLH', dollars: 1, note: null })).toBe(false);
  });
  it('lists City of SF as first seen in CA-19-555 and San Francisco-NPLH in CA-22-574', () => {
    const first = Object.fromEntries(CITY_CAPITAL_NAMES.map((n) => [n.name, n.firstSeen]));
    expect(first['City of SF']).toBe('CA-19-555');
    expect(first['San Francisco-NPLH']).toBe('CA-22-574');
  });
  it('refuses a 4% entry from 2021 on whose round is null', () => {
    const e = sEntry({ credit: '4%', round: null, meeting: '2021-03-10' });
    fails(() => parseStaffReports(sFile([e]), SP), /entries\[0\]\.round/);
    const old = sEntry({ credit: '4%', round: null, meeting: '2020-03-10' });
    expect(parseStaffReports(sFile([old]), SP).entries).toHaveLength(1);
  });
});

describe('programmes', () => {
  it('pins R2_POOLS and RIDES_ON to rounds.json', () => {
    const rounds = JSON.parse(readFileSync('pipeline/enrichment/rounds.json', 'utf8')) as {
      programmes: { id: string; rides?: { on: string } }[];
    };
    expect(rounds.programmes.map((p) => p.id)).toEqual([...R2_POOLS]);
    const rides = Object.fromEntries(
      rounds.programmes.filter((p) => p.rides).map((p) => [p.id, p.rides!.on])
    );
    expect({ ...RIDES_ON }).toEqual(rides);
    expect(isProgrammeId('state-ahsc')).toBe(true);
  });
});

describe('affordable-links schema', () => {
  const L = 'affordable-links.json';
  const link = { a: 'AFF:1', b: 'state:CA-24-653', reason: 'same building' };
  it('accepts the empty live file and a link', () => {
    expect(parseAffordableLinks({ schema: 1, links: [link] }, L).links).toHaveLength(1);
    const live = JSON.parse(readFileSync('pipeline/enrichment/affordable-links.json', 'utf8'));
    expect(parseAffordableLinks(live, L)).toEqual(live);
  });
  it('accepts project:none as the second id of a record, and refuses it elsewhere', () => {
    const none = {
      a: 'AFF:2008-001',
      b: 'project:none',
      reason: 'Block 48: neither 969 Oakdale permit'
    };
    expect(parseAffordableLinks({ schema: 1, links: [none] }, L).links).toEqual([none]);
    fails(
      () =>
        parseAffordableLinks(
          { schema: 1, links: [{ ...none, a: 'project:none', b: 'AFF:2008-001' }] },
          L
        ),
      /links\[0\]/,
      /project:none/
    );
    fails(
      () => parseAffordableLinks({ schema: 1, links: [{ ...none, a: 'state:CA-24-653' }] }, L),
      /links\[0\]/,
      /project:none/
    );
    fails(
      () => parseAffordableLinks({ schema: 1, links: [{ ...none, b: 'project:' }] }, L),
      /links\[0\]\.b/
    );
  });
  it('accepts part:<project id> as the second id of a record, and refuses it elsewhere or bare', () => {
    const part = { a: 'AFF:2016-133', b: 'part:PRJ:2019-021884PRJ', reason: '99 of 513 homes' };
    expect(parseAffordableLinks({ schema: 1, links: [part] }, L).links).toEqual([part]);
    fails(
      () => parseAffordableLinks({ schema: 1, links: [{ ...part, a: part.b, b: part.a }] }, L),
      /links\[0\]/,
      /part:/
    );
    fails(
      () => parseAffordableLinks({ schema: 1, links: [{ ...part, b: 'part:' }] }, L),
      /links\[0\]\.b/
    );
  });
  it('refuses a link with no reason', () => {
    fails(
      () => parseAffordableLinks({ schema: 1, links: [{ ...link, reason: '' }] }, L),
      /links\[0\]\.reason/
    );
  });
  it('refuses an id of another form', () => {
    fails(
      () =>
        parseAffordableLinks({ schema: 1, links: [{ ...link, a: 'Kapuso at the Upper Yard' }] }, L),
      /links\[0\]\.a/
    );
  });
  it('refuses a link whose two ids are the same', () => {
    fails(
      () => parseAffordableLinks({ schema: 1, links: [{ ...link, b: link.a }] }, L),
      /links\[0\]/,
      /itself/
    );
  });
  it('refuses the same pair twice, either way round', () => {
    const swapped = { ...link, a: link.b, b: link.a };
    fails(
      () => parseAffordableLinks({ schema: 1, links: [link, swapped] }, L),
      /links\[1\]/,
      /duplicate/
    );
  });
});
