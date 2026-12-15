import { describe, expect, it } from 'vitest';
import { claim } from '../group/fixture';
import type { DerivedItem } from '../lib/claim';
import {
  cityTotalsOf,
  clearedSites,
  figureSupport,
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
      cityIssued: 80,
      matchIssued: 60,
      matchIssuedNoFirstDocument: 30,
      neither: 5
    },
    firstCertificateHomesByYear: { '2019': 100, '2020': 50 },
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
  sites: {
    withDemolition: 8,
    laterBuildingBegan: 3,
    laterBuildingFirstCertificate: 2,
    noBuilding: 4
  },
  cityTotals: [
    { year: 2019, housingInventoryCompleted: 120, housingInventoryAuthorized: 80, censusHomes: 95 },
    { year: 2022, housingInventoryCompleted: 10 }
  ]
};

describe('the history report', () => {
  it('prints the yearly comparison as separate columns and never a sum of them', () => {
    const text = historyReport({ ...input, markdown: true });
    // 2019: history 100 beside 120, difference -20; 2020: history only; 2022: the City only.
    expect(text).toContain('| 2019 | 100 | 120 | -20 |');
    expect(text).toContain('| 2020 | 50 | - | - |');
    expect(text).toContain('| 2022 | - | 10 | - |');
    // Permitted: history 90 beside the Inventory's 80 and the Census's 95, each difference apart.
    expect(text).toContain('| 2019 | 90 | 80 | 95 | 10 | -5 |');
    expect(text).toContain('| 2021 | 10 | - | - | - | - |');
    expect(text).not.toContain('175');
    expect(text).toContain("history: homes at a building's first certificate");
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
      'Homes at first certificate, by year, beside the Housing Inventory',
      'Homes permitted, by year, beside the Housing Inventory and the Census',
      'The trace'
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
      'over permits with no first construction document day: 30 of 50 (60.0%)'
    );
    expect(text).toContain('over all permits: 5 of 100 (5.0%)');
    expect(text).toContain(
      'counted over permits with and without a first construction document day): 60 of 80 (75.0%)'
    );
    expect(text).toContain('rows 20, joined to a permit, case or building 15 of 20 (75.0%)');
    expect(text).toContain('a later building whose work began: 3 of 8 (37.5%)');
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
    expect(text).toContain('| first-certificate | 2 | 1 | 0 | 3 |');
    expect(text).toContain('| permit-completed | 1 | 0 | 1 | 2 |');
    expect(text).toContain('| homes | 4 | 1 | 0 | 5 |');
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

  const site = (order: { kind: string; events: string[] }[]): DerivedItem =>
    ({
      values: {
        order: JSON.stringify(
          order.map((t) => ({ ...t, events: t.events.map((event) => ({ event })) }))
        )
      }
    }) as unknown as DerivedItem;
  it('counts the cleared sites from the site items alone', () => {
    expect(
      clearedSites([
        site([
          { kind: 'demolition', events: ['permit-completed'] },
          { kind: 'building', events: ['work-began', 'first-certificate'] }
        ]),
        site([
          { kind: 'demolition', events: ['permit-completed'] },
          { kind: 'building', events: ['work-began'] }
        ]),
        site([{ kind: 'demolition', events: ['permit-completed'] }]),
        // Not cleared: the demolition has no completed day; or the building comes first.
        site([
          { kind: 'demolition', events: [] },
          { kind: 'building', events: ['work-began'] }
        ]),
        site([
          { kind: 'building', events: ['work-began'] },
          { kind: 'demolition', events: ['permit-completed'] }
        ])
      ])
    ).toEqual({
      withDemolition: 4,
      laterBuildingBegan: 2,
      laterBuildingFirstCertificate: 1,
      noBuilding: 1
    });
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
