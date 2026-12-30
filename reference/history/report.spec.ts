import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { repoRoot } from '../test/fixture';
import { kase, permit } from '../group/fixture';
import { newPermit } from '../group/grouping-fixture';
import { measureOf, type MeasureSpec } from '../lib/catalogue';
import { readHistoryRules } from './rules';
import { IMAGERY_EVENTS } from './imagery';
import type { ImageryCounts } from './imagery-items';
import { groupHere, historyRepo } from './history-repo';
import { historyCommand } from './run';
import { readSpace, writeSpace } from './space';
import { spaceRepo, useRow, writeHistory } from './space-fixture';
import { claim } from '../group/fixture';
import type { DerivedItem } from '../lib/claim';
import type { ImageReading, ImagerySite } from '../imagery/files';
import {
  imageryReportData,
  readerAgreement,
  startsInRange,
  unpairedImages,
  type ImageryReportData
} from './imagery-report';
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

const noImagery: ImageryReportData = {
  counts: {
    sites: 0,
    readings: 0,
    bySource: {},
    events: Object.fromEntries(IMAGERY_EVENTS.map((e) => [e, 0])) as ImageryCounts['events'],
    againstPermit: { agrees: 0, conflicts: 0, noPermitDay: 0 },
    unassigned: 0,
    finishedNotDelivered: 0,
    partner: { agrees: 0, differs: 0, notCompared: 0 },
    stopsNoWorkSeenBefore: 0
  },
  sitesRead: { total: 0, byGroup: { 'stall-rule': 0, named: 0, partner: 0, 'finished-sample': 0 } },
  readings: {},
  finishedNotDelivered: [],
  partnerDifferences: [],
  partnerNoSite: [],
  agreement: [
    { field: 'ground', agree: 0, total: 0 },
    { field: 'work', agree: 0, total: 0 },
    { field: 'buildings', agree: 0, total: 0 }
  ],
  readingCount: { first: 0, second: 0 },
  agreeDays: 31,
  secondSites: 0,
  unpaired: [],
  sample: { buildings: 0, noWorkSeen: 0 },
  starts: {
    inspections: { inside: 0, outside: 0, none: 0, tooWide: 0, medianRangeDays: null },
    authorised: { inside: 0, outside: 0, none: 0, tooWide: 0, medianRangeDays: null }
  },
  earth: { wanted: 0, read: 0, left: [] },
  elsewhere: [],
  aboutElsewhere: [],
  stopsNoWorkSeen: [],
  newStructure: {
    wanted: 0,
    answered: 0,
    unanswered: 0,
    lots: 0,
    newAtBar: 0,
    bar: null,
    byHandRead: 0,
    byBar: 0,
    newByHandRead: 0,
    handReadNotAsked: []
  }
};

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
    entitledDiffers: 1,
    jobs: { all: 9, several: 4, bridged: 2 }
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
  imagery: noImagery,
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
  const text = reportOf(repoRoot, dataDir, { markdown: true });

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

describe('the imagery section', () => {
  const reading = (o: Partial<ImageReading> & { image: string }): ImageReading => ({
    source: 'naip',
    day: '2020-06-01',
    link: 'https://example.org/image',
    ground: 'bare',
    work: 'not-seen',
    buildings: null,
    readBy: 'model',
    role: 'first',
    read: '2026-12-10',
    note: '',
    ...o
  });
  const site = (readings: ImageReading[], id = '0001001'): ImagerySite => ({
    site: id,
    name: id,
    lots: [id],
    buildings: ['1', '2'],
    groups: ['named'],
    readings
  });
  const item = (o: {
    about: string;
    event: string;
    rawWhen: string;
    after?: string;
    site?: string;
  }): DerivedItem => {
    const [type, id] = o.about.split(':');
    return {
      id: `${o.event}#${o.about}:${o.rawWhen}`,
      origin: 'derived',
      about: { type, id },
      event: 'history-event',
      when: o.rawWhen.length === 10 ? { day: o.rawWhen } : { year: Number(o.rawWhen) },
      rawWhen: o.rawWhen,
      implausible: null,
      figures: {},
      values: { event: o.event, site: o.site ?? '0001001', ...(o.after ? { after: o.after } : {}) },
      link: null,
      rule: { id: 'x', version: 1 },
      from: []
    } as unknown as DerivedItem;
  };
  const siteItem = (id: string, extra: Record<string, string> = {}): DerivedItem =>
    ({
      id: `imagery#${id}`,
      origin: 'derived',
      about: { type: 'lot', id },
      event: 'history-imagery',
      when: null,
      rawWhen: null,
      implausible: null,
      figures: {},
      values: { ...extra },
      link: null,
      rule: { id: 'x', version: 1 },
      from: []
    }) as unknown as DerivedItem;

  it('counts agreement per field over readings of the same image', () => {
    const first = site([
      reading({ image: 'a', ground: 'bare', work: 'seen' }),
      reading({ image: 'b', day: '2021-06-01', ground: 'cannot-tell', work: 'cannot-tell' }),
      reading({ image: 'c', day: '2022-06-01', buildings: ['1'] }),
      reading({ image: 'only-first', day: '2023-06-01' })
    ]);
    const second = site([
      reading({ image: 'a', role: 'second', ground: 'bare', work: 'not-seen' }),
      reading({
        image: 'b',
        day: '2021-06-01',
        role: 'second',
        ground: 'overgrown',
        work: 'cannot-tell'
      }),
      reading({ image: 'c', day: '2022-06-01', role: 'second', buildings: ['1', '2'] }),
      reading({ image: 'only-second', day: '2024-06-01', role: 'second' })
    ]);
    expect(readerAgreement([first], [second])).toEqual([
      { field: 'ground', agree: 2, total: 3 },
      { field: 'work', agree: 2, total: 3 },
      { field: 'buildings', agree: 2, total: 3 }
    ]);
    expect(unpairedImages([first], [second])).toEqual([
      '0001001 naip only-first 2023-06-01',
      '0001001 naip only-second 2024-06-01'
    ]);
  });

  it('counts start days inside the image range for inspections and authorised days apart', () => {
    const sites = [siteItem('0001001')];
    const seen = [
      // Range 2020-01-01 to 2020-06-01: began 2020-03-01 inside, authorised 2019-01-01 outside.
      item({ about: 'permit:1', event: 'work-seen', rawWhen: '2020-06-01', after: '2020-01-01' }),
      // Range 2018 to 2020-06-01 is over 12 months: told nothing, counted apart.
      item({ about: 'permit:2', event: 'work-seen', rawWhen: '2020-06-01', after: '2018-06-01' }),
      // No earlier end: told nothing.
      item({ about: 'permit:3', event: 'work-seen', rawWhen: '2020-06-01' }),
      // No permit day at all.
      item({ about: 'permit:4', event: 'work-seen', rawWhen: '2020-06-01', after: '2020-01-01' }),
      // A month end is measured at its widest: 2020-01-01 to 2020-07-31, 212 days.
      item({ about: 'permit:5', event: 'work-seen', rawWhen: '2020-07', after: '2020-01-01' }),
      // On another site that was not read: not counted.
      item({ about: 'permit:6', event: 'work-seen', rawWhen: '2020-06-01', site: '9999999' })
    ];
    const permit = [
      item({ about: 'permit:1', event: 'work-began', rawWhen: '2020-03-01' }),
      item({ about: 'permit:1', event: 'authorised', rawWhen: '2019-01-01' }),
      item({ about: 'permit:2', event: 'work-began', rawWhen: '2020-03-01' }),
      item({ about: 'permit:2', event: 'authorised', rawWhen: '2020-03-01' }),
      item({ about: 'permit:3', event: 'work-began', rawWhen: '2020-03-01' }),
      item({ about: 'permit:5', event: 'work-began', rawWhen: '2020-03-01' }),
      item({ about: 'permit:5', event: 'authorised', rawWhen: '2019-01-01' }),
      item({ about: 'permit:6', event: 'work-began', rawWhen: '2020-03-01' })
    ];
    const got = startsInRange(sites, seen, permit, 31);
    expect(got.inspections).toEqual({
      inside: 2,
      outside: 0,
      none: 1,
      tooWide: 2,
      medianRangeDays: (152 + 212) / 2
    });
    expect(got.authorised).toEqual({
      inside: 0,
      outside: 2,
      none: 2,
      tooWide: 1,
      medianRangeDays: (152 + 212) / 2
    });
  });

  const withImagery = (more: Partial<ImageryReportData>): string =>
    historyReport({ ...input, imagery: { ...noImagery, ...more } });

  it('lists every partner difference', () => {
    const text = withImagery({
      counts: { ...noImagery.counts, partner: { agrees: 1, differs: 2, notCompared: 0 } },
      partnerDifferences: [
        { thing: 'permit:11', verdict: 'complete', restsOn: 'images', why: 'no-finished-image' },
        { thing: 'case:2018-1', verdict: 'dead', restsOn: 'listing', why: 'some-finished' }
      ],
      partnerNoSite: [
        { thing: 'permit:8901055', verdict: 'dead', why: 'only unmatched lots' },
        { thing: 'permit:12', verdict: 'complete', why: 'its site was not read' }
      ]
    });
    expect(text).toContain("the partner's verdicts: agree 1, differ 2, not compared 0");
    expect(text).toContain('differs permit:11 complete (images): no-finished-image');
    expect(text).toContain('differs case:2018-1 dead (listing): some-finished');
    expect(text).toContain('verdicts with no site: 2');
    expect(text).toContain('permit:8901055 dead: only unmatched lots');
    expect(text).toContain('permit:12 complete: its site was not read');
  });

  it('counts what the cases read from documents and the bar decided, and names those not asked', () => {
    const text = withImagery({
      newStructure: {
        wanted: 251,
        answered: 251,
        unanswered: 0,
        lots: 127,
        newAtBar: 3,
        bar: 0.9,
        byHandRead: 36,
        byBar: 215,
        newByHandRead: 21,
        handReadNotAsked: ['permit:1', 'permit:2']
      }
    });
    expect(text).toContain('decided by the cases read from documents 36 (new 21), by the bar 215');
    expect(text).toContain('drawn as new at the bar 3 of 215 (1.4%)');
    expect(text).toContain('read from documents and not asked: 2');
    expect(text).toContain('  permit:1\n  permit:2');
  });

  it('names the sites wanted and not viewed', () => {
    const text = withImagery({
      earth: {
        wanted: 3,
        read: 1,
        left: [
          { site: '0001001', reasons: ['readers-differ', 'nothing-told'] },
          { site: '0002002', reasons: ['stop-unconfirmed'] }
        ]
      }
    });
    expect(text).toContain('Google Earth wanted for 3 sites, read 1, wanted and not viewed 2');
    expect(text).toContain('0001001: readers-differ, nothing-told');
    expect(text).toContain('0002002: stop-unconfirmed');
  });

  it('prints zero counts and one line saying no site has been read when none was', () => {
    const text = historyReport(input);
    expect(text).toContain('Imagery\n');
    expect(text.match(/no site has been read/g)).toHaveLength(1);
    expect(text).toContain('sites read 0');
    expect(historyReport({ ...input, markdown: true })).toContain('## Imagery');
  });

  it('picks the earliest work seen by its span of days, not by its text', () => {
    const got = startsInRange(
      [siteItem('0001001')],
      [
        item({ about: 'permit:1', event: 'work-seen', rawWhen: '2020', after: '2019-12-01' }),
        item({ about: 'permit:1', event: 'work-seen', rawWhen: '2020-01-01', after: '2019-12-01' })
      ],
      [item({ about: 'permit:1', event: 'work-began', rawWhen: '2020-01-10' })],
      31
    );
    expect(got.inspections).toMatchObject({ inside: 1, medianRangeDays: 31 });
  });

  it('counts the stops with no work seen before them apart, each site with its buildings', () => {
    const text = withImagery({
      counts: { ...noImagery.counts, stopsNoWorkSeenBefore: 2 },
      stopsNoWorkSeen: [
        { site: '0001001', buildings: ['permit:1', 'permit:2'] },
        { site: '0002002', buildings: [] }
      ]
    });
    expect(text).toContain('work stopped with no work or structure seen before it: 2');
    expect(text).toContain('  0001001: permit:1, permit:2\n  0002002: the site only');
  });

  it('lists each building that stands elsewhere, with why', () => {
    const text = withImagery({
      elsewhere: [{ site: '4232013', building: 'permit:202212229038', why: 'filed on 4232006' }]
    });
    expect(text).toContain("buildings their site's images are not held to (another parcel): 1");
    expect(text).toContain('  4232013 permit:202212229038: filed on 4232006');
    const about = withImagery({ aboutElsewhere: [{ site: '4232013', claim: 'hand-imagery#x' }] });
    expect(about).toContain('readings and documents naming only those, used for nothing: 1');
    expect(about).toContain('  4232013 hand-imagery#x');
  });

  describe('imageryReportData with a building that stands elsewhere', () => {
    const root = mkdtempSync(join(tmpdir(), 'imagery-elsewhere-'));
    afterAll(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(join(root, 'reference/hand/imagery'), { recursive: true });
    symlinkSync(join(repoRoot, 'reference/rules'), join(root, 'reference/rules'));
    const sample = (id: string, building: string, more: Partial<ImagerySite> = {}) => ({
      ...site(
        [
          reading({ image: `${id}-a`, day: '2019-06-01', ground: 'bare' }),
          reading({ image: `${id}-b`, day: '2021-06-01', ground: 'finished-building' })
        ],
        id
      ),
      groups: ['finished-sample'],
      buildings: [building],
      ...more
    });
    const why = 'filed on the parent lot 0006000';
    writeFileSync(
      join(root, 'reference/hand/imagery/0001001.json'),
      JSON.stringify(sample('0001001', '1'))
    );
    writeFileSync(
      join(root, 'reference/hand/imagery/0006006.json'),
      JSON.stringify(sample('0006006', '6', { elsewhere: [{ building: '6', why }] }))
    );
    const data = imageryReportData({
      repoRoot: root,
      counts: {},
      siteItems: [siteItem('0001001'), siteItem('0006006')],
      eventItems: [],
      thingItems: [],
      thingEvents: []
    });

    it('lists each site with a stop marked as no work seen before it, and its buildings', () => {
      const stop = (flagged: boolean) =>
        JSON.stringify([
          {
            event: 'work-stopped',
            by: 'a',
            after: null,
            buildings: null,
            ...(flagged ? { noWorkSeenBefore: true } : {})
          }
        ]);
      const flaggedItem = item({ about: 'permit:1', event: 'work-stopped', rawWhen: '2020-06-01' });
      flaggedItem.values.noWorkSeenBefore = 'true';
      const got = imageryReportData({
        repoRoot: root,
        counts: {},
        siteItems: [
          siteItem('0001001', { events: stop(true), aboutElsewhere: JSON.stringify(['r9']) }),
          siteItem('0006006', { events: stop(true) }),
          siteItem('0007007', { events: stop(false) })
        ],
        eventItems: [
          flaggedItem,
          item({ about: 'permit:7', event: 'work-stopped', rawWhen: '2020-06-01', site: '0007007' })
        ],
        thingItems: [],
        thingEvents: []
      });
      expect(got.stopsNoWorkSeen).toEqual([
        { site: '0001001', buildings: ['permit:1'] },
        { site: '0006006', buildings: [] }
      ]);
      expect(got.aboutElsewhere).toEqual([{ site: '0001001', claim: 'r9' }]);
    });

    it('leaves it out of the sample and of Google Earth, and lists it', () => {
      expect(data.sample).toEqual({ buildings: 1, noWorkSeen: 1 });
      expect(data.earth.left.map((s) => s.site)).toEqual(['0001001']);
      expect(data.elsewhere).toEqual([{ site: '0006006', building: 'permit:6', why }]);
    });
  });

  describe('imageryReportData on a hand-built repository', () => {
    const root = mkdtempSync(join(tmpdir(), 'imagery-report-'));
    afterAll(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(join(root, 'reference/hand/imagery'), { recursive: true });
    mkdirSync(join(root, 'reference/known/imagery-second'), { recursive: true });
    symlinkSync(join(repoRoot, 'reference/rules'), join(root, 'reference/rules'));
    const write = (path: string, value: unknown): void =>
      writeFileSync(join(root, path), JSON.stringify(value));
    const full = (
      id: string,
      groups: ImagerySite['groups'],
      building: string,
      extra: ImageReading[] = []
    ): ImagerySite => ({
      ...site(
        [
          reading({ image: `${id}-a`, day: '2019-06-01', ground: 'bare' }),
          reading({
            image: `${id}-b`,
            day: '2021-06-01',
            ground: 'finished-building',
            work: 'not-seen'
          }),
          ...extra
        ],
        id
      ),
      groups,
      buildings: [building]
    });
    write(
      'reference/hand/imagery/0001001.json',
      full('0001001', ['finished-sample', 'named'], '1')
    );
    write('reference/hand/imagery/0002002.json', full('0002002', ['finished-sample'], '2'));
    write(
      'reference/hand/imagery/0003003.json',
      full('0003003', ['partner'], '3', [
        reading({ image: 'earth-1', source: 'google-earth', role: 'earth', day: '2022-01-01' })
      ])
    );
    write('reference/hand/imagery/0004004.json', full('0004004', ['stall-rule'], '4'));
    write('reference/known/imagery-second/0001001.json', {
      ...full('0001001', ['finished-sample'], '1'),
      readings: [reading({ image: '0001001-a', day: '2019-06-01', ground: 'bare', role: 'second' })]
    });
    const check = (thing: string, lots: string[], unmatchedLots: string[]) => ({
      project: thing,
      verdict: 'complete',
      checked: '2026-11-01',
      note: '',
      restsOn: 'images',
      thing,
      lots,
      unmatchedLots
    });
    write('reference/hand/partner-checks.json', {
      exported: '2026-11-01',
      page: 'page',
      checks: [
        check('permit:3', ['0003003'], []),
        check('permit:9', [], ['8901055']),
        check('permit:7', ['0007007'], []),
        check('permit:5', ['0004004'], [])
      ]
    });
    const partnerRow = { thing: 'permit:3', verdict: 'complete', restsOn: 'images' };
    const siteItems = [
      siteItem('0001001'),
      siteItem('0002002'),
      siteItem('0003003', {
        partner: JSON.stringify([{ ...partnerRow, outcome: 'differs', why: 'no-finished-image' }]),
        finishedNotDelivered: JSON.stringify(['permit:3'])
      }),
      siteItem('0004004', { finishedNotDelivered: JSON.stringify(['permit:3', 'permit:4']) })
    ];
    const data = imageryReportData({
      repoRoot: root,
      counts: {},
      siteItems,
      eventItems: [
        item({ about: 'permit:1', event: 'work-seen', rawWhen: '2020-06-01', after: '2020-01-01' })
      ],
      thingItems: ['1', '2'].map(
        (id) =>
          ({
            about: { type: 'permit', id },
            values: { state: 'delivered' }
          }) as unknown as DerivedItem
      ),
      thingEvents: [item({ about: 'permit:1', event: 'work-began', rawWhen: '2020-03-01' })]
    });

    it('reads a new-structure block written before the cases read from documents, missing counts 0', () => {
      const old = { wanted: 251, answered: 251, unanswered: 0, lots: 127, newAtBar: 4, bar: 0.9 };
      const before = imageryReportData({
        repoRoot: root,
        counts: { newStructure: old as ImageryReportData['newStructure'] },
        siteItems,
        eventItems: [],
        thingItems: [],
        thingEvents: []
      });
      expect(before.newStructure).toMatchObject({ ...old, byHandRead: 0, handReadNotAsked: [] });
      const text = historyReport({ ...input, imagery: before });
      expect(text).toContain('decided by the cases read from documents 0 (new 0), by the bar 0');
    });

    it('counts the finished sample and those with no work seen', () => {
      expect(data.sample).toEqual({ buildings: 2, noWorkSeen: 1 });
      expect(data.starts.inspections).toMatchObject({ inside: 1, outside: 0 });
    });

    it('counts a site once in the total and in each of its groups', () => {
      expect(data.sitesRead.total).toBe(4);
      expect(data.sitesRead.byGroup).toEqual({
        'stall-rule': 1,
        named: 1,
        partner: 1,
        'finished-sample': 2
      });
      expect(data.readingCount).toEqual({ first: 9, second: 1 });
      expect(data.agreeDays).toBe(31);
    });

    it('lists the difference, and the verdicts with no site with their reasons', () => {
      expect(data.partnerDifferences).toHaveLength(1);
      expect(data.partnerNoSite).toEqual([
        { thing: 'permit:9', verdict: 'complete', why: 'only unmatched lots' },
        { thing: 'permit:7', verdict: 'complete', why: 'its site was not read' },
        { thing: 'permit:5', verdict: 'complete', why: 'its site item holds no such verdict' }
      ]);
    });

    it('names each building once as finished on images and not by the City', () => {
      expect(data.finishedNotDelivered).toEqual(['permit:3', 'permit:4']);
    });

    it('counts the sites wanted for Google Earth, read and not viewed', () => {
      // The sample site with no work seen is wanted too: its start range is told nothing.
      expect(data.earth.wanted).toBe(3);
      expect(data.earth.read).toBe(1);
      expect(data.earth.left.map((s) => s.site)).toEqual(['0002002', '0004004']);
    });
  });
});

describe('floor area and use in the report', () => {
  it('has its tables, and none for a history written before them', () => {
    const root = mkdtempSync(join(tmpdir(), 'history-report-space-'));
    try {
      const NEW = '201801010001';
      const UNSURE = '201801010002';
      const UNASKED = '201801010003';
      const MADE_HOMES = '201801010004';
      const C = '2016-000001PRJ';
      const data = spaceRepo(
        root,
        [
          ...useRow(NEW, { issued: '2018-06-01', description: 'ADD 850 SF OFFICE, 300 SF GARAGE' }),
          ...useRow(UNSURE, { issued: '2018-06-01' }),
          ...useRow(UNASKED, { issued: '2018-06-01', description: 'NEW 90 SF' }),
          ...useRow(MADE_HOMES, {
            issued: '2018-06-01',
            description: 'CONVERT 7,000 SF OFFICE TO HOMES'
          }),
          claim('hand-offices-lost', permit(MADE_HOMES), 'completed', {
            field: 'date',
            measure: 'planning-cases',
            figures: { 'floorAreaConvertedFrom:office': 7000 }
          }),
          claim('datasf-planning-projects', kase(C), 'filed', {
            day: '2016-01-01',
            field: 'open_date',
            measure: 'planning-cases'
          }),
          claim('datasf-planning-floor-area', kase(C), 'status', {
            field: 'floor_area',
            measure: 'planning-cases',
            figures: { 'floorAreaBefore:office': -5, 'floorAreaAfter:office': 49999 }
          })
        ],
        {
          space: {
            [`permit:${NEW}`]: { adds_floor_area: 0.95 },
            [`permit:${UNSURE}`]: { adds_floor_area: 0.3, changes_use: 0.4 },
            [`permit:${MADE_HOMES}`]: { changes_use: 0.95 }
          },
          words: {
            [`permit:${NEW}`]: {
              '850 SF': { side: 'added', use: 'office' },
              '300 SF': { side: 'added', use: 'parking' }
            },
            [`permit:${MADE_HOMES}`]: { '7,000 SF': { side: 'converted', use: 'housing' } }
          }
        }
      );
      // An answer to what is no longer asked: the permit's record has changed since.
      const [old] = readSpace(data).values();
      const stale = {
        ...old,
        id: `space#permit:${UNASKED}`,
        about: { type: 'permit' as const, id: UNASKED },
        values: { ...old.values, state: 'of-an-earlier-record' },
        figures: { ...old.figures, adds_floor_area: 0.3 }
      };
      writeSpace(data, [...readSpace(data).values(), stale]);
      groupHere(root, data);
      expect(writeHistory(root, data)).toBe(0);
      cpSync(join(repoRoot, 'reference/sources.json'), join(root, 'reference/sources.json'));
      const text = reportOf(root, data, { markdown: true });
      expect(text).toContain('## Floor area by kind and side');
      expect(text).toContain('| space-alteration | added | 2 | 2 | 0 | 0 | 1 | 0 |');
      expect(text).toContain('| planning-case | after | 1 | 1 | 0 | 0 | 0 | 0 |');
      expect(text).toContain('| space-alteration | converted to | 1 | 1 | 0 | 0 | 0 | 0 |');
      expect(text).toContain('| space-alteration | converted from | 1 | 1 | 0 | 0 | 0 | 0 |');
      expect(text).toContain('their numbers 4, with no committed answer 1');
      expect(text).toContain('areas below zero, left out: 1');
      expect(text).toContain('## What permits do to floor area and use');
      expect(text).toContain('| adds floor area | 1 | 1 | 1 |');
      expect(text).toContain('| changes use | 1 | 1 | 1 |');
      expect(text).toContain('permits asked: 4, answered 3, with no committed answer 1');
      expect(text).toContain('new permits left out as unsure: 1');
      // Three claims of each of the two permits: the row's day, its status and its form.
      expect(text).toContain('## Claims of floor area and use in no item');
      expect(text).toContain('| datasf-permits-use | not-judged | 3 |');
      expect(text).toContain('| datasf-permits-use | unsure | 3 |');
      expect(text).toContain('## Unsure');
      expect(text).toContain('| question | 0.3 to 0.4 | 0.4 to 0.5 |');
      expect(text).toContain('| adds floor area | 1 | 0 |');
      expect(text).toContain('| changes use | 0 | 1 |');
      // The nearest its bar first.
      expect(text).toContain(
        `| permit:${UNSURE} | changes use | 0.4 | 0.5 |\n| permit:${UNSURE} | adds floor area | 0.3 | 0.5 |`
      );
      expect(text).toContain('reference/data/history/things/unsure/');
      const whole = reportOf(root, data, { markdown: true, unsure: true });
      expect(whole).toContain(
        `| permit:${UNSURE} | adds floor area | 0.3 | 0.5 |\n| permit:${UNSURE} | changes use | 0.4 | 0.5 |`
      );
      expect(text).not.toContain(`permit:${UNASKED}`);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
    expect(historyReport(input)).not.toContain('Unsure');
  });
});
