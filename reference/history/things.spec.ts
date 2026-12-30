import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Ground, Work } from '../imagery/files';
import type { Claim } from '../lib/claim';
import { claim, kase, lot, linkClaim, permit } from '../group/fixture';
import { repoRoot } from '../test/fixture';
import type { HeldClaim, ThingClaims } from './gather';
import { groupHere, historyRepo } from './history-repo';
import { checkClaim, readingClaim } from './imagery-fixture';
import { historyCommand } from './run';
import { readThingsManifest } from './store';
import { runThings, stateDayCounts } from './things';

const dirs: string[] = [];
const temp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'history-things-'));
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const NEW = 'datasf-permits-newcon';
const STATE = 'hcd-apr-table-a2';

const held = (
  id: string,
  source: string,
  field: string,
  event: string,
  day: string
): HeldClaim => ({
  id,
  source,
  measure: 'permit-desk',
  event: event as HeldClaim['event'],
  field,
  when: { day },
  implausible: null,
  figures: {},
  values: {},
  link: null
});
const stateIssued = (day: string): HeldClaim => held('s', STATE, 'BP_ISSUE_DT1', 'issued', day);
const firstDocument = (day: string): HeldClaim =>
  held('f', NEW, 'first_construction_document_date', 'first-construction-document', day);
const cityIssued = (day: string): HeldClaim => held('i', NEW, 'issued_date', 'issued', day);
const thingOf = (key: string, claims: HeldClaim[]): ThingClaims => ({
  key: `permit:${key}`,
  subject: { type: 'permit', id: key },
  claims
});

describe('the State permit day counts', () => {
  it('counts each permit both sources date against the day authorised is taken from', () => {
    const things = [
      // The State day is 2 days after the first construction document day.
      thingOf('A', [stateIssued('2019-03-14'), firstDocument('2019-03-12')]),
      // The first construction document is far off; the issued day is 4 days off.
      thingOf('B', [
        stateIssued('2019-03-14'),
        firstDocument('2018-01-01'),
        cityIssued('2019-03-10')
      ]),
      // No first construction document day; the issued day matches.
      thingOf('C', [stateIssued('2019-03-14'), cityIssued('2019-03-01')]),
      // Neither day is near.
      thingOf('D', [
        stateIssued('2019-03-14'),
        firstDocument('2015-01-01'),
        cityIssued('2015-01-01')
      ]),
      // The State day alone, and a City day alone: not permits both sources date.
      thingOf('E', [stateIssued('2019-03-14')]),
      thingOf('F', [firstDocument('2019-03-14'), cityIssued('2019-03-14')])
    ];
    const counts = stateDayCounts(things);
    expect(counts).toEqual({
      permits: 4,
      cityFirstDocument: 3,
      matchFirstDocument: 1,
      noCityFirstDocument: 1,
      matchIssuedNoFirstDocument: 1,
      neither: 1
    });
    expect(counts.cityFirstDocument + counts.noCityFirstDocument).toBe(counts.permits);
    // The spec's share, over the permits the desk gives a first construction document day for.
    expect(counts.matchFirstDocument / counts.cityFirstDocument).toBeCloseTo(1 / 3);
    // The evidence for the issued day standing in: over the permits with no such day (C only).
    expect(counts.matchIssuedNoFirstDocument / counts.noCityFirstDocument).toBe(1);
  });

  it('matches at 31 days and not at 32, and ignores a State year', () => {
    const edge = [
      thingOf('G', [stateIssued('2019-04-01'), firstDocument('2019-03-01')]),
      thingOf('H', [stateIssued('2019-04-02'), firstDocument('2019-03-01')]),
      thingOf('I', [
        { ...stateIssued('2019-04-02'), when: { year: 2019 } },
        firstDocument('2019-04-02')
      ])
    ];
    const counts = stateDayCounts(edge);
    expect(counts.permits).toBe(2);
    expect(counts.matchFirstDocument).toBe(1);
    expect(counts.neither).toBe(1);
  });
});

const B = '201901010001';
const K = '2018-000001PRJ';
const U = '201802020002';
const CLAIMS: Claim[] = [
  claim(NEW, permit(B), 'issued', {
    day: '2019-03-01',
    field: 'issued_date',
    values: { permitType: '1' }
  }),
  claim(NEW, permit(B), 'first-construction-document', {
    day: '2019-03-10',
    field: 'first_construction_document_date',
    values: { permitType: '1' }
  }),
  claim(NEW, permit(B), 'status', {
    day: '2019-03-01',
    field: 'status_date',
    figures: { proposedHomes: 5 },
    values: { permitType: '1', status: 'issued' }
  }),
  claim(STATE, permit(B), 'issued', {
    day: '2019-03-12',
    field: 'BP_ISSUE_DT1',
    measure: 'frozen-report'
  }),
  claim('datasf-unit-completions', permit(B), 'certificate', {
    day: '2020-06-01',
    field: 'date_issued',
    figures: { homes: 5 },
    values: { documentType: 'CFC' }
  }),
  linkClaim(NEW, permit(B), lot('L1'), 'blklot'),
  claim('datasf-planning-projects', kase(K), 'filed', {
    day: '2018-01-01',
    field: 'open_date',
    measure: 'planning-cases'
  }),
  // A State row about a lot: a State subject that is not a thing.
  claim(STATE, lot('L9'), 'status', { year: 2019, field: 'YEAR', measure: 'frozen-report' }),
  // An alteration with one count blank and no other homes figure.
  claim('datasf-permits-unit-change', permit(U), 'status', {
    day: '2018-05-05',
    field: 'status_date',
    figures: { existingHomes: 2 },
    values: { permitType: '3', status: 'issued' }
  })
];

describe('runThings', () => {
  const dataDir = historyRepo(temp(), CLAIMS, { L1: '0001001' });
  const out = runThings(repoRoot, dataDir);

  it('resolves each thing and counts them by kind', () => {
    expect(out.counts.things).toEqual({
      'planning-case': 1,
      building: 1,
      alteration: 0,
      demolition: 0,
      'space-alteration': 0,
      unresolved: 1
    });
    expect(out.things.map((i) => i.id).sort()).toEqual([
      `thing#case:${K}`,
      `thing#permit:${U}`,
      `thing#permit:${B}`
    ]);
    expect(out.events.every((i) => i.event === 'history-event')).toBe(true);
    expect(out.figures.every((i) => i.event === 'history-figure')).toBe(true);
  });

  it('counts events by support, the absent ones, and the unused claims', () => {
    expect(out.counts.events['building authorised']).toEqual({
      conflicting: 0,
      corroborated: 1,
      single: 0
    });
    expect(out.counts.events['building permit-issued'].single).toBe(1);
    expect(out.counts.absent['building work-began']).toBe(1);
    expect(out.counts.absent['building permit-issued']).toBeUndefined();
    expect(out.counts.unused['not-a-thing-resolved']).toBe(1);
  });

  it('counts the lots, the not-homes question and the alterations with a count blank', () => {
    expect(out.counts.unmatchedLotThings).toBe(0);
    expect(out.counts.blankCountAlterations).toBe(1);
    // Every thing with a homes figure is wanted, an unresolved one too; none has an answer.
    expect(out.counts.notHomes).toEqual({
      things: 2,
      asked: 0,
      notAsked: 2,
      leftOut: 0,
      bar: 0.8
    });
    expect(out.counts.beforeCoverage).toBe(0);
  });

  it('counts the State rows, those that are a thing, and the State day', () => {
    // Two State rows: B's issued row and the lot's year row; only B's is about a thing.
    expect(out.counts.state).toEqual({
      rows: 2,
      joined: 1,
      bySubject: { permit: 1 },
      subjects: 2,
      subjectsJoined: 1
    });
    expect(out.counts.stateDay).toEqual({
      permits: 1,
      cityFirstDocument: 1,
      matchFirstDocument: 1,
      noCityFirstDocument: 0,
      matchIssuedNoFirstDocument: 0,
      neither: 0
    });
  });

  it('sums the homes on every certificate by the year of its own day, with the coverage', () => {
    expect(out.counts.certificateHomesByYear).toEqual({ '2020': 5 });
    expect(out.counts.certificates).toEqual({
      buildings: 1,
      withHomes: 1,
      byYear: { '2020': { buildings: 1, withHomes: 1 } }
    });
    expect(out.counts.beforeCoverageThings).toBe(0);
    expect(out.counts.permittedHomesByYear).toEqual({ '2019': 5 });
  });

  it('makes a site of the lot a building stands on, and traces with nothing unexplained', () => {
    expect(out.sites.map((i) => i.id)).toEqual(['site#0001001']);
    expect(out.trace.unexplained).toEqual([]);
    expect(out.trace.things).toBe(3);
    expect(out.trace.itemsByRule['history/site']).toBe(1);
  });
});

describe('the certificate homes by year', () => {
  const day = (d: string, homes?: number) =>
    claim('datasf-unit-completions', permit('201901010009'), 'certificate', {
      day: d,
      field: 'date_issued',
      ...(homes === undefined ? {} : { figures: { homes } }),
      values: { documentType: d.endsWith('5') ? 'TCO' : 'CFC' }
    });
  const base = [
    claim(NEW, permit('201901010009'), 'filed', {
      day: '2018-01-01',
      field: 'filed_date',
      values: { permitType: '1' }
    })
  ];
  it('adds each certificate to the year of its own day, and counts a building with none carrying homes as without', () => {
    const dataDir = historyRepo(
      temp(),
      [
        ...base,
        day('2019-12-05', 35),
        day('2020-01-06', 12),
        day('2020-02-07', 8),
        claim(NEW, permit('201901010010'), 'filed', {
          day: '2018-01-01',
          field: 'filed_date',
          values: { permitType: '1' }
        }),
        claim('datasf-unit-completions', permit('201901010010'), 'certificate', {
          day: '2020-03-03',
          field: 'date_issued',
          values: { documentType: 'CFC' }
        })
      ],
      { L1: '0001001' }
    );
    const out = runThings(repoRoot, dataDir);
    expect(out.counts.certificateHomesByYear).toEqual({ '2019': 35, '2020': 20 });
    expect(out.counts.certificates).toEqual({
      buildings: 2,
      withHomes: 1,
      byYear: { '2019': { buildings: 1, withHomes: 1 }, '2020': { buildings: 2, withHomes: 1 } }
    });
  });

  it("counts a building in every year it has a certificate, carrying homes where that year's certificate does", () => {
    const dataDir = historyRepo(
      temp(),
      [...base, day('2019-12-05', 35), day('2020-01-06'), day('2020-02-07', 8)],
      { L1: '0001001' }
    );
    const out = runThings(repoRoot, dataDir);
    expect(out.counts.certificates).toEqual({
      buildings: 1,
      withHomes: 1,
      byYear: { '2019': { buildings: 1, withHomes: 1 }, '2020': { buildings: 1, withHomes: 1 } }
    });
    const none = historyRepo(temp(), [...base, day('2019-12-05', 35), day('2020-01-06')], {
      L1: '0001001'
    });
    expect(runThings(repoRoot, none).counts.certificates.byYear['2020']).toEqual({
      buildings: 1,
      withHomes: 0
    });
  });
});

describe('the State row and the excess over permitted', () => {
  const filed = (id: string) =>
    claim(NEW, permit(id), 'filed', {
      day: '2018-01-01',
      field: 'filed_date',
      values: { permitType: '1' }
    });
  const unit = (id: string, day: string, homes: number) =>
    claim('datasf-unit-completions', permit(id), 'certificate', {
      day,
      field: 'date_issued',
      figures: { homes },
      values: { documentType: 'CFC' }
    });
  const permitted = (id: string, homes: number) => [
    claim(NEW, permit(id), 'issued', {
      day: '2018-03-01',
      field: 'issued_date',
      values: { permitType: '1' }
    }),
    claim(NEW, permit(id), 'status', {
      day: '2018-03-01',
      field: 'status_date',
      figures: { proposedHomes: homes },
      values: { permitType: '1', status: 'issued' }
    })
  ];
  const stateRow = (id: string, day: string, homes: number) =>
    claim(STATE, permit(id), 'certificate', {
      day,
      field: 'CO_ISSUE_DT1',
      figures: { homes },
      values: {}
    });

  it('counts the buildings whose only certificate homes are the State row, with their homes', () => {
    const dataDir = historyRepo(
      temp(),
      [
        filed('201801010001'),
        stateRow('201801010001', '2020-05-05', 7),
        filed('201801010002'),
        unit('201801010002', '2020-06-06', 4),
        stateRow('201801010002', '2020-06-06', 4)
      ],
      { L1: '0001001' }
    );
    const out = runThings(repoRoot, dataDir);
    expect(out.counts.stateOnlyCertificates).toEqual({ buildings: 1, homes: 7 });
    // The State-only building carries homes through the State's row, in that row's year.
    expect(out.counts.certificates.buildings).toBe(2);
    expect(out.counts.certificates.withHomes).toBe(2);
    expect(out.counts.certificateHomesByYear).toEqual({ '2020': 4 });
    expect(out.counts.stateRowHomesByYear).toEqual({ '2020': 7 });
    expect(out.counts.certificates.byYear).toEqual({ '2020': { buildings: 2, withHomes: 2 } });
  });

  it('counts an undated certificate in the building with homes and the excess, in no year', () => {
    const dataDir = historyRepo(
      temp(),
      [
        filed('201801010005'),
        ...permitted('201801010005', 10),
        unit('201801010005', '2020-01-06', 12),
        claim('datasf-unit-completions', permit('201801010005'), 'certificate', {
          field: 'date_issued',
          figures: { homes: 5 },
          values: { documentType: 'CFC' }
        }),
        stateRow('201801010005', '2020-01-06', 99)
      ],
      { L1: '0001001' }
    );
    const out = runThings(repoRoot, dataDir);
    expect(out.trace.unexplained).toEqual([]);
    expect(out.counts.certificateHomesByYear).toEqual({ '2020': 12 });
    expect(out.counts.stateRowHomesByYear).toEqual({});
    expect(out.counts.stateOnlyCertificates).toEqual({ buildings: 0, homes: 0 });
    expect(out.counts.certificates).toEqual({
      buildings: 1,
      withHomes: 1,
      byYear: { '2020': { buildings: 1, withHomes: 1 } }
    });
    expect(out.counts.certificatesOverPermitted).toEqual({ buildings: 1, excess: 7 });
  });

  it('counts the buildings whose certificates sum above their permitted homes, and the excess', () => {
    const dataDir = historyRepo(
      temp(),
      [
        filed('201801010003'),
        ...permitted('201801010003', 10),
        unit('201801010003', '2019-01-01', 8),
        unit('201801010003', '2019-06-01', 5),
        filed('201801010004'),
        ...permitted('201801010004', 10),
        unit('201801010004', '2019-01-01', 10)
      ],
      { L1: '0001001' }
    );
    expect(runThings(repoRoot, dataDir).counts.certificatesOverPermitted).toEqual({
      buildings: 1,
      excess: 3
    });
  });
});

describe('the imagery folders', () => {
  const P = '201901010001';
  const SITE = '0001001';
  const reading = (n: number, when: string, ground: Ground, work: Work) =>
    readingClaim({ site: SITE, n, when, ground, work, siteBuildings: [P] });
  const claims: Claim[] = [
    claim(NEW, permit(P), 'issued', {
      day: '2019-03-01',
      field: 'issued_date',
      values: { permitType: '1' }
    }),
    claim(NEW, permit(P), 'status', {
      day: '2019-03-01',
      field: 'status_date',
      figures: { proposedHomes: 12 },
      values: { permitType: '1', status: 'issued' }
    }),
    linkClaim(NEW, permit(P), lot('L1'), 'blklot'),
    reading(0, '2016-06-01', 'overgrown', 'not-seen'),
    reading(1, '2018-06-01', 'bare', 'not-seen'),
    reading(2, '2020-06-01', 'structure-unfinished', 'seen'),
    reading(3, '2022-06-01', 'finished-building', 'not-seen'),
    // A verdict on a lot no site holds: compared with nothing.
    checkClaim({ thing: 'permit:209901010009', verdict: 'dead', lots: ['0009009'] })
  ];

  it('writes the imagery folders and their counts from a hand-built repo', () => {
    const root = temp();
    const dataDir = historyRepo(root, claims, { L1: SITE });
    const out = runThings(repoRoot, dataDir);
    expect(out.trace.unexplained).toEqual([]);
    expect(out.imagerySites.map((i) => i.id)).toEqual([`imagery#${SITE}`]);
    expect(out.imagerySites[0].values.buildings).toBe(`permit:${P}`);
    expect(out.imageryEvents.map((i) => i.id)).toEqual([
      `imagery-event#permit:${P}:site-cleared:2018-06-01`,
      `imagery-event#permit:${P}:work-seen:2020-06-01`,
      `imagery-event#permit:${P}:structure-seen:2020-06-01`,
      `imagery-event#permit:${P}:finished-seen:2022-06-01`
    ]);
    expect(out.trace.itemsByRule['history/imagery/site']).toBe(1);
    expect(out.counts.imagery).toMatchObject({
      sites: 1,
      readings: 4,
      bySource: { naip: 4 },
      partner: { agrees: 0, differs: 0, notCompared: 1 }
    });
    expect(out.counts.imagery.events['work-seen']).toBe(1);

    groupHere(root, dataDir);
    expect(historyCommand({ repoRoot, dataDir, out: () => {}, err: () => {} })).toBe(0);
    const manifest = readThingsManifest(dataDir);
    expect(manifest.files['imagery-sites'].map((f) => f.bucket)).toEqual(['0']);
    expect(manifest.files['imagery-events'].map((f) => f.bucket)).toEqual(['2019']);
    expect(manifest.counts.imagery.readings).toBe(4);
  });

  it('writes the two folders empty, and changes nothing else, with no imagery claims', () => {
    const plain = claims.filter((c) => c.measure !== 'imagery');
    const out = runThings(repoRoot, historyRepo(temp(), plain, { L1: SITE }));
    expect(out.imagerySites).toEqual([]);
    expect(out.imageryEvents).toEqual([]);
    expect(out.counts.imagery.sites).toBe(0);
    expect(out.trace.unexplained).toEqual([]);
    expect(out.trace.itemsByRule['history/imagery/site']).toBeUndefined();
  });
});
