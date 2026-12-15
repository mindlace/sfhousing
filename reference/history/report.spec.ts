import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { repoRoot } from '../test/fixture';
import { kase, permit } from '../group/fixture';
import { newPermit } from '../group/grouping-fixture';
import { measureOf, type MeasureSpec } from '../lib/catalogue';
import { readHistoryRules } from './rules';
import { groupHere, historyRepo } from './history-repo';
import { historyCommand } from './run';
import { claim } from '../group/fixture';
import type { DerivedItem } from '../lib/claim';
import {
  agreementOf,
  cityTotalsOf,
  clearedSites,
  figureSupport,
  measureTable,
  reportOf,
  historyReport,
  type HistoryReportInput
} from './report';

const input: HistoryReportInput = {
  things: {
    things: { building: 3, demolition: 1, alteration: 0, 'planning-case': 2, unresolved: 4 },
    events: {
      'building first-certificate': { single: 2, corroborated: 1, conflicting: 0 },
      'demolition permit-completed': { single: 1, corroborated: 0, conflicting: 1 }
    },
    absent: { 'building work-began': 3 },
    unused: {
      placeholder: 1,
      'cannot-be-right': 0,
      'not-homes': 2,
      'speaks-to-no-event': 5,
      'not-a-thing-resolved': 7,
      'before-coverage': 9
    },
    contradicted: { 'permit-ending-delivered': 2 },
    notHomes: { things: 10, asked: 8, notAsked: 2, leftOut: 3, bar: 0.5 },
    blankCountAlterations: 4,
    unmatchedLotThings: 6,
    beforeCoverage: 9,
    state: {
      rows: 20,
      joined: 15,
      bySubject: { permit: 12, case: 3 },
      subjects: 18,
      subjectsJoined: 14
    },
    stateDay: {
      permits: 100,
      cityFirstDocument: 50,
      matchFirstDocument: 45,
      noCityFirstDocument: 50,
      matchIssuedNoFirstDocument: 30,
      neither: 5
    },
    beforeCoverageThings: 4,
    certificateHomesByYear: { '2019': 100, '2020': 50, '2021': 9 },
    stateRowHomesByYear: { '2019': 20, '2021': 1 },
    stateOnlyCertificates: { buildings: 3, homes: 40 },
    certificatesOverPermitted: { buildings: 2, excess: 11 },
    certificates: {
      buildings: 10,
      withHomes: 6,
      byYear: { '2019': { buildings: 4, withHomes: 4 }, '2020': { buildings: 6, withHomes: 2 } }
    },
    permittedHomesByYear: { '2019': 90, '2021': 10 }
  } as unknown as HistoryReportInput['things'],
  projects: {
    projects: { open: 5, ended: 1, delivered: 3, 'delivered-in-part': 1 },
    marks: { settled: 7, unsettled: 3, contradicted: 0 },
    samePermitPairs: 2,
    entitledDiffers: 1
  },
  trace: { things: 10, items: 50, claims: 200, used: 150, itemsByRule: { 'history/thing': 10 } },
  figureSupport: { homes: { single: 4, corroborated: 1, conflicting: 0 } },
  agreement: {
    events: { 'building first-certificate': 2, 'demolition permit-completed': 0 },
    figures: { homes: 3 }
  },
  measures: [
    { measure: 'permit-desk', sources: 'datasf-permits-newcon' },
    { measure: 'state-report', sources: 'hcd-apr-table-a2' },
    { measure: 'planning-cases', sources: 'datasf-planning-projects' }
  ],
  sites: {
    withDemolition: 8,
    buildingAfter: 3,
    buildingBeganAfter: 2,
    buildingCertificateAfter: 3,
    buildingsNotAfter: 1,
    noBuilding: 4
  },
  cityTotals: [
    { year: 2019, housingInventoryCompleted: 120, housingInventoryAuthorized: 80, censusHomes: 95 },
    { year: 2020, housingInventoryCompleted: 70 },
    { year: 2021, housingInventoryCompleted: 12 },
    { year: 2022, housingInventoryCompleted: 10 }
  ]
};

describe('the history report', () => {
  it('prints the yearly comparison with the two parts of the history column apart, their sum, and the City columns apart', () => {
    const text = historyReport({ ...input, markdown: true });
    // 2019: history 100 beside 120, difference -20; 2020: history only; 2022: the City only.
    // City certificates 100 and the State's row 20 are separate columns and their sum.
    expect(text).toContain('| 2019 | 100 | 20 | 120 | 120 | 0 |');
    // 2020: only 2 of 6 buildings with a certificate carry a homes figure, so no difference.
    expect(text).toContain('| 2020 | 50 | - | 50 | 70 | - |');
    expect(text).toContain('| 2022 | - | - | - | 10 | - |');
    expect(text).toContain('no difference is printed for 2020, 2021');
    // 2021 has certificate homes and no coverage entry: suppressed, not passed.
    expect(text).toContain('| 2021 | 9 | 1 | 10 | 12 | - |');
    expect(text).toContain(
      "buildings whose only certificate homes figure is the State's row are included above in their own column: 3 buildings, 40 homes"
    );
    expect(text).toContain(
      'buildings with a certificate: 10, of them with a homes figure on a certificate: 6 of 10 (60.0%)'
    );
    expect(text).toContain('| 2019 | 4 | 4 | 100.0% |');
    expect(text).toContain('| 2020 | 6 | 2 | 33.3% |');
    expect(text).toContain('gross');
    // Permitted: history 90 beside the Inventory's 80 and the Census's 95, each difference apart.
    expect(text).toContain('| 2019 | 90 | 80 | 95 | 10 | -5 |');
    expect(text).toContain('| 2021 | 10 | - | - | - | - |');
    expect(text).not.toContain('175');
    expect(text).toContain("history, City: homes on buildings' certificates");
    expect(text).toContain('Census: new private homes authorised');
  });

  it('prints every section, in markdown with --markdown and as plain lines without', () => {
    const md = historyReport({ ...input, markdown: true });
    const plain = historyReport(input);
    for (const title of [
      'Things by kind',
      'Events resolved, by event and support',
      'Figures resolved, by figure and support',
      'Absent events, by kind and event',
      'Unused claims, by reason',
      'Contradicted things, by rule',
      'Not homes',
      'Alterations and lots',
      'The State rows joined',
      'The State permit day against the City desk',
      'Pairs of new-building permits the groups join as same',
      'Projects',
      'Cleared sites',
      'Homes on certificates, by year, beside the Housing Inventory',
      'Homes permitted, by year, beside the Housing Inventory and the Census',
      'The trace, from the run that wrote the files'
    ]) {
      expect(md).toContain(`## ${title}`);
      expect(plain).toContain(`${title}\n`);
      expect(plain).not.toContain(`## ${title}`);
    }
    expect(md).toContain('| kind | count |');
    expect(plain).not.toContain('| kind |');
  });

  it('states each share with its count and denominator, and the three State-day lines', () => {
    const text = historyReport(input);
    expect(text).toContain(
      'over permits that have one: 45 of 50 (90.0%); the bar is at least 80%: pass'
    );
    expect(text).toContain(
      'State day within 31 days of the issued day, over permits with no first construction document day: 30 of 50 (60.0%); the evidence for the issued day standing in as authorised where no first construction document is given'
    );
    expect(text).toContain('over all permits: 5 of 100 (5.0%)');
    expect(text).not.toContain('counted over permits with and without');
    expect(text).toContain('rows 20, joined to a permit, case or building 15 of 20 (75.0%)');
    expect(text).toContain('a building whose work began after that day: 2 of 8 (25.0%)');
    expect(text).toContain('entitled and permitted homes differ: 1 of 10 (10.0%)');
    expect(
      historyReport({
        ...input,
        things: { ...input.things, stateDay: { ...input.things.stateDay, matchFirstDocument: 39 } }
      })
    ).toContain('at least 80%: fail');
  });

  it('counts events by name across kinds', () => {
    const text = historyReport({ ...input, markdown: true });
    expect(text).toContain('| first-certificate | 2 | 1 | 0 | 3 | 2 |');
    expect(text).toContain('| permit-completed | 1 | 0 | 1 | 2 | 0 |');
    expect(text).toContain('| building first-certificate | 2 | 1 | 0 | 3 | 2 |');
    expect(text).toContain('| homes | 4 | 1 | 0 | 5 | 3 |');
  });

  it('states the 31-day tolerance of agreement, and the sum above permitted', () => {
    const text = historyReport(input);
    expect(text).toContain('days within 31 days');
    expect(text).toContain('equal values');
    expect(text).toContain(
      'buildings whose certificates sum above their permitted homes: 2, total excess 11 homes (some are stale permit counts, some are units certified twice)'
    );
  });

  it('says that sources sharing a way of measuring count once, and lists the ways and their sources', () => {
    const text = historyReport({ ...input, markdown: true });
    expect(text).toContain('Sources that share a way of measuring count once');
    expect(text).not.toContain('A demolition completed day is never corroborated');
    expect(text).not.toContain('it can only be single or conflicting');
    expect(text).toContain(
      "The permit desk can be corroborated by the State's report (authorised, the first certificate) and by Housing Production (the first certificate, a demolition's completed day); Planning by the State's report (application filed, entitlement approved)."
    );
    expect(text).toContain('| permit-desk | datasf-permits-newcon |');
    expect(text).toContain('| state-report | hcd-apr-table-a2 |');
    expect(text).toContain('two or more sources agree');
  });

  it('names exactly the events whose speakers have two or more ways of measuring, from the real tables', () => {
    const rules = readHistoryRules(repoRoot);
    const catalogue = (
      JSON.parse(readFileSync(join(repoRoot, 'reference/sources.json'), 'utf8')) as {
        sources: { id: string; measure: MeasureSpec }[];
      }
    ).sources;
    // For each row with two or more ways of measuring, the pair of measures it can corroborate across.
    const pairs = new Map<string, Set<string>>();
    for (const row of rules.events.rows) {
      const measures = [
        ...new Set(
          row.speaks.map((s) =>
            measureOf(catalogue.find((c) => c.id === s.source)!.measure, s.event)
          )
        )
      ].sort();
      if (measures.length < 2) continue;
      for (const m of measures.filter((x) => x !== 'permit-desk' && x !== 'planning-cases')) {
        const base = measures.includes('permit-desk') ? 'permit-desk' : 'planning-cases';
        const key = `${base} + ${m}`;
        pairs.set(key, (pairs.get(key) ?? new Set()).add(row.event));
      }
    }
    const words: Record<string, string> = {
      authorised: 'authorised',
      'first-certificate': 'the first certificate',
      'permit-completed': "a demolition's completed day",
      'application-filed': 'application filed',
      'entitlement-approved': 'entitlement approved'
    };
    const clause = (key: string) => [...pairs.get(key)!].map((e) => words[e]).join(', ');
    // The tables hold no other combination, and each is named as the note names it.
    expect([...pairs.keys()].sort()).toEqual([
      'permit-desk + housing-production',
      'permit-desk + state-report',
      'planning-cases + state-report'
    ]);
    const text = historyReport({ ...input, markdown: true });
    expect(text).toContain(
      `The permit desk can be corroborated by the State's report (${clause('permit-desk + state-report')}) and by Housing Production (${clause('permit-desk + housing-production')}); Planning by the State's report (${clause('planning-cases + state-report')}).`
    );
    expect(text).toContain(
      "The second and third lines' denominators partition the permits by whether the City gives a first construction document day."
    );
  });

  it('counts things, not claims, for work began left absent, and labels the trace as the writing run', () => {
    const text = historyReport(input);
    expect(text).toContain(
      "things with a claim left absent as before the inspections' record: 4 of 10 (40.0%)"
    );
    expect(text).toContain("claims left absent as before the inspections' record: 9");
    expect(text).toContain('from the run that wrote the files');
    expect(text).toContain(
      "lots with a demolition completed on a day: 8 (on a lot with several, the earliest demolition's completed day)"
    );
    expect(text).toContain('a building with any event dated after that day: 3 of 8 (37.5%)');
    expect(text).toContain('a building whose first certificate is after that day: 3 of 8 (37.5%)');
    expect(text).toContain(
      'buildings, every dated event of each on or before that day: 1 of 8 (12.5%)'
    );
    expect(text).toContain('no building: 4 of 8 (50.0%)');
    expect(text).not.toContain('later building');
    expect(text).toContain(
      "a building event known only to a year counts as after only when its year is later than the demolition's year"
    );
  });
});

describe('the report inputs', () => {
  it('sums the Census size classes to one total and reads the Housing Inventory columns, by year', () => {
    const city = { type: 'city' as const, id: 'san-francisco' };
    const at = (definition: string, year: number, homes: number) =>
      claim('x', city, 'yearly-total', { year, figures: { homes }, values: { definition } });
    expect(
      cityTotalsOf([
        at('census-bps-new-private-authorised', 2019, 55),
        at('census-bps-new-private-authorised', 2019, 40),
        at('hi-completed-new', 2019, 120),
        at('hi-net-authorized', 2019, 80),
        at('hi-demolished', 2019, 9),
        at('hi-completed-new', 2018, 7)
      ])
    ).toEqual([
      { year: 2018, housingInventoryCompleted: 7 },
      {
        year: 2019,
        censusHomes: 95,
        housingInventoryCompleted: 120,
        housingInventoryAuthorized: 80
      }
    ]);
  });

  type SiteRead = { kind: string; events: [string, string][] };
  const site = (order: SiteRead[]): DerivedItem =>
    ({
      values: {
        order: JSON.stringify(
          order.map((t) => ({
            ...t,
            events: t.events.map(([event, day]) => ({ event, when: { day } }))
          }))
        )
      }
    }) as unknown as DerivedItem;
  const demolished = (day: string): SiteRead => ({
    kind: 'demolition',
    events: [['permit-completed', day]]
  });
  it('counts the cleared sites by days, from the site items alone', () => {
    expect(
      clearedSites([
        // Work began before the demolition completed, the first certificate after it.
        site([
          {
            kind: 'building',
            events: [
              ['work-began', '2014-06-01'],
              ['first-certificate', '2016-01-01']
            ]
          },
          demolished('2015-03-01')
        ]),
        site([
          demolished('2015-03-01'),
          {
            kind: 'building',
            events: [
              ['work-began', '2015-05-01'],
              ['first-certificate', '2017-01-01']
            ]
          }
        ]),
        site([demolished('2015-03-01')]),
        // Not counted: the demolition has no completed day.
        site([
          { kind: 'demolition', events: [] },
          { kind: 'building', events: [['work-began', '2016-01-01']] }
        ]),
        // Every event before the demolition's day.
        site([
          {
            kind: 'building',
            events: [
              ['work-began', '2010-01-01'],
              ['first-certificate', '2011-01-01']
            ]
          },
          demolished('2015-03-01')
        ]),
        // Two demolitions: the earliest completed day counts, so a certificate in 2014 is after it.
        site([
          demolished('2012-01-01'),
          { kind: 'building', events: [['first-certificate', '2014-01-01']] },
          demolished('2018-01-01')
        ]),
        // On the demolition's own day is not after it; a building with no event is not after it.
        site([
          demolished('2015-03-01'),
          { kind: 'building', events: [['permit-completed', '2015-03-01']] },
          { kind: 'building', events: [] }
        ])
      ])
    ).toEqual({
      withDemolition: 6,
      buildingAfter: 3,
      buildingBeganAfter: 1,
      buildingCertificateAfter: 3,
      buildingsNotAfter: 2,
      noBuilding: 1
    });
  });

  it("counts the cleared sites the same whatever the site's order", () => {
    const building: SiteRead = {
      kind: 'building',
      events: [
        ['work-began', '2015-05-01'],
        ['first-certificate', '2017-01-01']
      ]
    };
    const earlier: SiteRead = { kind: 'building', events: [['work-began', '2010-01-01']] };
    const orders = [
      [demolished('2015-03-01'), building, earlier],
      [building, earlier, demolished('2015-03-01')],
      [earlier, demolished('2015-03-01'), building]
    ];
    const counts = orders.map((order) => clearedSites([site(order)]));
    expect(counts[0]).toMatchObject({ withDemolition: 1, buildingAfter: 1, buildingBeganAfter: 1 });
    expect(counts[1]).toEqual(counts[0]);
    expect(counts[2]).toEqual(counts[0]);
  });

  it('counts the figures by name and support', () => {
    const f = (figure: string, support: string) =>
      ({ values: { figure, support } }) as unknown as DerivedItem;
    expect(
      figureSupport([f('homes', 'single'), f('homes', 'conflicting'), f('stories', 'single')])
    ).toEqual({
      homes: { single: 1, corroborated: 0, conflicting: 1 },
      stories: { single: 1, corroborated: 0, conflicting: 0 }
    });
  });
});

describe('the agreement of sources', () => {
  const item = (rule: string, support: string, from: string[]): DerivedItem =>
    ({ rule: { id: rule }, values: { support }, from }) as unknown as DerivedItem;
  it('counts items with claims from two or more sources and no conflict, by kind and event or by figure', () => {
    const events = [
      item('history/events/building/authorised', 'single', ['a#1:x', 'b#1:y']),
      item('history/events/building/authorised', 'single', ['a#1:x', 'a#2:x']),
      item('history/events/building/authorised', 'conflicting', ['a#1:x', 'b#1:y']),
      item('history/events/demolition/permit-completed', 'corroborated', ['a#1', 'b#1', 'c#1'])
    ];
    expect(agreementOf(events, (i) => i.rule.id.split('/').slice(2, 4).join(' '))).toEqual({
      'building authorised': 1,
      'demolition permit-completed': 1
    });
    const figures = [
      item('history/figures/building/certificate/homes', 'single', ['a#1', 'b#2']),
      item('history/figures/building/first-certificate/homes', 'single', ['a#1'])
    ];
    expect(agreementOf(figures, (i) => i.rule.id.split('/').pop()!)).toEqual({ homes: 1 });
  });
  it('lists each way of measuring with its sources, and marks a source that measures one event another way', () => {
    expect(
      measureTable([
        { id: 'a', measure: { default: 'permit-desk' } },
        { id: 'b', measure: { default: 'permit-desk', byEvent: { entitled: 'planning-cases' } } },
        { id: 'c', measure: { default: 'planning-cases' } }
      ])
    ).toEqual([
      { measure: 'permit-desk', sources: 'a, b (except entitled)' },
      { measure: 'planning-cases', sources: 'b (entitled only), c' }
    ]);
  });
});

describe('the report of a written history', () => {
  const root = mkdtempSync(join(tmpdir(), 'history-report-'));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const NEW = 'datasf-permits-newcon';
  const certificate = (id: string, day: string, homes: number) =>
    claim('datasf-unit-completions', permit(id), 'certificate', {
      day,
      field: 'date_issued',
      figures: { homes },
      values: { documentType: 'CFC' }
    });
  const claims = [
    ...newPermit('201901010001', 'L1', 4),
    claim(NEW, permit('201901010001'), 'issued', {
      day: '2019-03-01',
      field: 'issued_date',
      values: { permitType: '1' }
    }),
    certificate('201901010001', '2020-01-01', 3),
    certificate('201901010001', '2021-02-01', 1),
    ...newPermit('201902020002', 'L1', 6),
    claim(NEW, permit('201902020002'), 'issued', {
      day: '2019-04-01',
      field: 'issued_date',
      values: { permitType: '1' }
    }),
    certificate('201902020002', '2021-05-01', 6),
    claim('datasf-planning-projects', kase('2018-000001PRJ'), 'filed', {
      day: '2018-01-01',
      field: 'open_date',
      measure: 'planning-cases'
    })
  ];
  const dataDir = historyRepo(root, claims, { L1: '0001001' });
  groupHere(root, dataDir);
  historyCommand({ repoRoot, dataDir, out: () => {}, err: () => {} });
  const text = reportOf(repoRoot, dataDir, true);

  it('counts the things, the certificates by year and the coverage from the written files', () => {
    expect(text).toContain('| building | 2 |');
    expect(text).toContain('| planning-case | 1 |');
    // The first building's certificates are 3 homes in 2020 and 1 in 2021; the second's 6 in 2021.
    expect(text).toContain('| 2020 | 3 | - | 3 | - | - |');
    expect(text).toContain('| 2021 | 7 | - | 7 | - | - |');
    expect(text).toContain(
      'buildings with a certificate: 2, of them with a homes figure on a certificate: 2 of 2 (100.0%)'
    );
    expect(text).toContain('| 2020 | 1 | 1 | 100.0% |');
    expect(text).toContain('| 2021 | 2 | 2 | 100.0% |');
    expect(text).toContain('are included above in their own column: 0 buildings, 0 homes');
    expect(text).toContain('sum above their permitted homes: 0, total excess 0 homes');
  });

  it('prints the figure support, the sources of each way of measuring and the trace', () => {
    expect(text).toContain('| homes | 5 | 0 | 0 | 5 | 0 |');
    expect(text).toContain('| permit-desk | ');
    expect(text).toContain('unexplained 0');
    // Each building's issued day stands in as authorised: one event item each.
    expect(text).toContain('things 3, items 21');
    expect(text).toContain('claims 10, used 8');
  });
});
