import { describe, expect, it } from 'vitest';
import type { InFlightProject } from '../../../src/lib/timelapse/projects';
import type {
  LeftOutProject,
  MohcdReport,
  MohcdReportEntry,
  NotFound,
  TranscribedApplication,
  TranscribedLoan
} from '../../enrichment/mohcd-reports-schema';
import type { StaffReportEntry } from '../../enrichment/staff-reports-schema';
import { buildAffordableRecords } from '../../lib/affordable-records/build';
import { bondAwards } from '../../lib/fzp-cal/affordable-fit';
import type { AffordableRaw, AffordableRecord } from '../../lib/affordable-records/types';
import { WORKBOOK_HEADER, cityRow, rawWith } from './raw-helper';

const ctx = { asOf: 20742, listDay: 20742, fixture: true };
const day = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / 86_400_000;

const report = (id: string, to: string): MohcdReport => ({
  id,
  title: `Report ${id}`,
  period: { from: `${to.slice(0, 4)}-01-01`, to },
  file: `city/${id}.pdf`,
  url: `https://example.invalid/${id}.pdf`,
  retrieved: '2026-11-01'
});
const REPORTS = [report('A', '2023-03-31'), report('B', '2023-06-30'), report('C', '2023-09-30')];

const entry = (o: Partial<MohcdReportEntry> = {}): MohcdReportEntry => ({
  report: 'A',
  page: 1,
  project: 'One',
  address: '1 Main St',
  homes: 40,
  status: 'Predevelopment',
  stage: 'preConstruction',
  procurement: null,
  loans: [],
  spent: null,
  applications: [],
  bondStatus: null,
  constructionStart: null,
  ...o
});
const loan = (
  kind: TranscribedLoan['kind'],
  dollars: number,
  o: Partial<TranscribedLoan> = {}
): TranscribedLoan => ({
  kind,
  approved: '2022-01-01',
  dollars,
  printed: `${kind} ${dollars}`,
  includes: [],
  ...o
});
const bond = (o: Partial<TranscribedApplication> = {}): TranscribedApplication => ({
  programme: 'federal-tax-credits',
  year: 2023,
  stateRound: null,
  roundPrinted: '',
  outcome: 'awarded',
  dollars: null,
  day: null,
  printed: 'CDLAC',
  ...o
});
const mohcdFile = (
  entries: MohcdReportEntry[],
  notFound: NotFound[] = [],
  leftOut?: LeftOutProject[]
) => ({
  schema: 1,
  reports: REPORTS,
  entries,
  notFound,
  ...(leftOut ? { leftOut } : {})
});

const staff = (o: Partial<StaffReportEntry> = {}): StaffReportEntry => ({
  application: 'CA-19-901',
  meeting: '2019-06-12',
  project: 'One',
  address: '1 Main St',
  homes: 40,
  credit: '4%',
  round: null,
  roundPrinted: '',
  file: 'state/CA-19-901.pdf',
  url: 'https://example.invalid/CA-19-901.pdf',
  retrieved: '2026-11-01',
  page: 3,
  construction: [{ name: 'Bank of America', dollars: 1000, note: null }],
  permanent: [{ name: 'Tax credit equity', dollars: 1000, note: null }],
  roundSource: null,
  cityLease: null,
  ...o
});
const staffFile = (entries: StaffReportEntry[], notFound: NotFound[] = []) => ({
  schema: 1,
  entries,
  notFound
});

const wb = (o: {
  application: string;
  credit?: '4%' | '9%';
  construction?: string;
  stage?: string;
  units?: number;
  pis?: string;
  parcel?: string;
  address?: string;
  stateAward?: number;
  project?: string;
}) =>
  [
    o.application,
    o.application.slice(3, 7),
    o.credit ?? '4%',
    o.construction ?? 'New Construction',
    o.stage ?? 'Preliminary Reservation',
    o.project ?? `Project ${o.application}`,
    o.units ?? 80,
    (o.units ?? 80) - 1,
    o.stateAward ?? 0,
    o.pis ?? '',
    o.parcel ?? '',
    `"${o.address ?? ''}"`
  ].join(',');
const workbook = (...lines: string[]) => [WORKBOOK_HEADER, ...lines].join('\n') + '\n';

const project = (o: Partial<InFlightProject> & { id: string }): InFlightProject => ({
  label: null,
  parcelIds: [],
  pathway: 'discretionary',
  stage: 'entitled',
  history: {},
  units: 40,
  existingUnits: 0,
  stories: null,
  storiesTier: null,
  multiPhase: false,
  phases: null,
  sources: [],
  quality: [],
  ...o
});

const build = (patch: Partial<AffordableRaw>) => buildAffordableRecords(rawWith(patch), ctx);
const byId = (records: AffordableRecord[], id: string) => {
  const r = records.find((x) => x.id === id);
  if (!r) throw new Error(`no record ${id}`);
  return r;
};

describe('buildAffordableRecords', () => {
  it('takes status, homes and newConstruction from the City row', () => {
    const { records } = build({
      cityPipeline: [
        cityRow({}),
        cityRow({
          project_id: 'P2',
          project_status: 'Building Rehabilitation (Construction)',
          project_type: 'Rehabilitation',
          total_project_units: '120',
          lot: '19',
          plannning_approval_address: '2 Main St'
        })
      ]
    });
    expect(byId(records, 'AFF:P1')).toMatchObject({
      status: 'preConstruction',
      homes: 40,
      newConstruction: true,
      lots: ['3580018'],
      sponsor: 'Sponsor A'
    });
    expect(byId(records, 'AFF:P2')).toMatchObject({
      status: 'construction',
      homes: 120,
      newConstruction: false
    });
  });

  it('leaves out a day after the dataset date', () => {
    const { records } = build({
      cityPipeline: [
        cityRow({
          project_status: 'Construction',
          estimated_actual_construction_start_date: '2030-11-30T00:00:00.000',
          entitlement_approval: '2020-01-02T00:00:00.000'
        })
      ]
    });
    const r = byId(records, 'AFF:P1');
    expect(r.days.constructionStart).toBeNull();
    expect(r.days.entitled).toBe(day('2020-01-02'));
    expect(r.quality.some((q) => q.includes('2030-11-30') && q.includes('dataset date'))).toBe(
      true
    );
  });

  it('leaves out a City list day after the list date, counted, though on or before the dataset date', () => {
    const listed = { ...ctx, listDay: day('2026-05-21') };
    const { records, report } = buildAffordableRecords(
      rawWith({
        cityPipeline: [
          cityRow({
            project_status: 'Construction',
            entitlement_approval: '2026-05-20T00:00:00.000',
            issuance_of_first_construction_document: '2026-06-01T00:00:00.000',
            estimated_actual_construction_start_date: '2026-11-30T00:00:00.000'
          })
        ]
      }),
      listed
    );
    const r = byId(records, 'AFF:P1');
    expect(r.days.entitled).toBe(day('2026-05-20'));
    expect(r.days.permitIssued).toBeNull();
    expect(r.days.constructionStart).toBeNull();
    expect(r.quality.some((q) => q.includes('2026-06-01') && q.includes("list's date"))).toBe(true);
    expect(r.quality.some((q) => q.includes('2026-11-30') && q.includes('dataset date'))).toBe(
      true
    );
    // The start after the dataset date is not counted as after the list's date.
    expect(report.listDay).toBe(day('2026-05-21'));
    expect(report.afterListDay).toBe(1);
  });

  it('reads the City start column only on a row in construction', () => {
    const start = { estimated_actual_construction_start_date: '2024-01-15T00:00:00.000' };
    const { records } = build({
      cityPipeline: [
        cityRow(start),
        cityRow({
          ...start,
          project_id: 'P2',
          project_status: 'Construction',
          lot: '19',
          plannning_approval_address: '2 Main St'
        })
      ]
    });
    const pre = byId(records, 'AFF:P1');
    expect(pre.days.constructionStart).toBeNull();
    expect(
      pre.quality.some((q) => q.includes('2024-01-15') && q.includes('not yet in construction'))
    ).toBe(true);
    expect(byId(records, 'AFF:P2').days.constructionStart).toBe(day('2024-01-15'));
  });

  it('names the City pipeline list in the notes on its days', () => {
    const listed = { ...ctx, listDay: day('2026-05-21') };
    const { records } = buildAffordableRecords(
      rawWith({
        cityPipeline: [
          cityRow({
            estimated_actual_construction_start_date: '2024-01-15T00:00:00.000',
            ssp_rad_acquisition_date: '2026-06-02T00:00:00.000',
            entitlement_approval: '2026-06-03T00:00:00.000',
            issuance_of_first_construction_document: '2026-06-04T00:00:00.000'
          }),
          cityRow({
            project_id: 'P2',
            project_status: 'Construction',
            lot: '19',
            plannning_approval_address: '2 Main St',
            estimated_actual_construction_start_date: '2026-06-05T00:00:00.000'
          })
        ]
      }),
      listed
    );
    expect(byId(records, 'AFF:P1').quality).toEqual([
      'City pipeline list construction start 2024-01-15 is printed for a project not yet in ' +
        'construction: an estimate, left out',
      "City pipeline list acquisition date 2026-06-02 is after the City list's date 2026-05-21: " +
        'an estimate, left out',
      "City pipeline list entitlement date 2026-06-03 is after the City list's date 2026-05-21: " +
        'an estimate, left out',
      "City pipeline list permit date 2026-06-04 is after the City list's date 2026-05-21: an " +
        'estimate, left out'
    ]);
    expect(byId(records, 'AFF:P2').quality).toContain(
      "City pipeline list construction start 2026-06-05 is after the City list's date " +
        '2026-05-21: an estimate, left out'
    );
  });

  it("reads a MOHCD report's start only where it gives the project in construction or complete", () => {
    const raw = (stage: MohcdReportEntry['stage']) => ({
      cityPipeline: [cityRow({})],
      mohcdReports: mohcdFile([entry({ stage, constructionStart: '2024-03-01' })])
    });
    const pre = byId(build(raw('preConstruction')).records, 'AFF:P1');
    expect(pre.days.constructionStart).toBeNull();
    expect(
      pre.quality.some(
        (q) => q.includes('2024-03-01') && q.includes('report A') && q.includes('not yet')
      )
    ).toBe(true);
    for (const stage of ['construction', 'complete'] as const) {
      const r = byId(build(raw(stage)).records, 'AFF:P1');
      expect(r.days.constructionStart).toBe(day('2024-03-01'));
      // The City's list is the later word: the status stays before construction, and noted.
      expect(r.status).toBe('preConstruction');
      expect(
        r.quality.some(
          (q) => q.includes('report A') && q.includes("City's list gives the project as before")
        )
      ).toBe(true);
    }
  });

  it('keeps a record in construction with no start, notes it and counts it', () => {
    const { records, report } = build({
      cityPipeline: [cityRow({ project_status: 'Construction' })]
    });
    const r = byId(records, 'AFF:P1');
    expect(r.status).toBe('construction');
    expect(r.days.constructionStart).toBeNull();
    expect(r.quality).toContain('in construction with no construction start on record');
    expect(report.noStartDay).toEqual({ records: 1, homes: 40 });
  });

  it('leaves out a placed-in-service date after the dataset date and is not complete on it', () => {
    // as CA-2022-056 prints 2500-02-15
    const { records } = build({
      stateWorkbook: workbook(
        wb({ application: 'CA-2022-056', credit: '9%', pis: '2500-02-15', parcel: '0334-014' })
      )
    });
    const r = byId(records, 'AFF:CA-2022-056');
    expect(r.days.placedInService).toBeNull();
    expect(r.status).toBe('preConstruction');
    expect(r.quality.some((q) => q.includes('2500-02-15'))).toBe(true);
  });

  it('keeps a loan absent from a later report and counts it', () => {
    const { records, report } = build({
      cityPipeline: [cityRow({})],
      mohcdReports: mohcdFile([
        entry({
          report: 'A',
          loans: [loan('predevelopment', 1_000_000), loan('preliminaryGap', 5_000_000)]
        }),
        entry({ report: 'B', loans: [loan('preliminaryGap', 5_000_000)] })
      ])
    });
    expect(byId(records, 'AFF:P1').loans).toEqual([
      { kind: 'predevelopment', day: day('2022-01-01'), dollars: 1_000_000 },
      { kind: 'preliminaryGap', day: day('2022-01-01'), dollars: 5_000_000 }
    ]);
    expect(report.loansKept).toBe(1);
  });

  it('replaces a loan of one kind by the later report', () => {
    const { records, report } = build({
      cityPipeline: [cityRow({})],
      mohcdReports: mohcdFile([
        entry({
          report: 'B',
          loans: [loan('predevelopment', 1_200_000, { approved: '2023-02-01' })]
        }),
        entry({ report: 'A', loans: [loan('predevelopment', 1_000_000)] })
      ])
    });
    expect(byId(records, 'AFF:P1').loans).toEqual([
      { kind: 'predevelopment', day: day('2023-02-01'), dollars: 1_200_000 }
    ]);
    expect(report.loansKept).toBe(0);
  });

  const four = () => [
    cityRow({}),
    cityRow({ project_id: 'P2', lot: '19', plannning_approval_address: '2 Main St' }),
    cityRow({ project_id: 'P3', lot: '20', plannning_approval_address: '3 Main St' }),
    cityRow({ project_id: 'P4', lot: '21', plannning_approval_address: '4 Main St' })
  ];
  const lease = { file: 'city/lease-memo.pdf', page: 9, printed: 'City master lease' };
  const capitalStaff = () =>
    staffFile([
      staff({
        application: 'CA-19-901',
        address: '1 Main Street',
        permanent: [{ name: 'SF MOHCD Housing Loan', dollars: 1000, note: null }]
      }),
      staff({ application: 'CA-19-902', address: '2 Main Street' }),
      staff({ application: 'CA-19-904', address: '4 Main Street', cityLease: lease })
    ]);

  it('reads cityCapital true, false and null', () => {
    const { records } = build({ cityPipeline: four(), staffReports: capitalStaff() });
    expect(byId(records, 'AFF:P1').cityCapital).toBe(true);
    expect(byId(records, 'AFF:P2').cityCapital).toBe(false);
    expect(byId(records, 'AFF:P3').cityCapital).toBeNull();
    const p4 = byId(records, 'AFF:P4');
    expect(p4.cityCapital).toBe(false);
    expect(p4.quality.some((q) => q.includes('city/lease-memo.pdf p. 9: City master lease'))).toBe(
      true
    );
  });

  it('decides origin: a call, a site, own, and null for a City lease', () => {
    const { records, report } = build({
      cityPipeline: four(),
      staffReports: capitalStaff(),
      mohcdReports: mohcdFile([
        entry({ project: 'One', address: '1 Main St', procurement: '2018 RFQ' }),
        entry({ project: 'Three', address: '3 Main St', procurement: 'Development Agreement' })
      ])
    });
    expect(byId(records, 'AFF:P1').origin).toBe('call');
    expect(byId(records, 'AFF:P1').procurement).toBe('2018 RFQ');
    expect(byId(records, 'AFF:P2').origin).toBe('own');
    expect(byId(records, 'AFF:P3').origin).toBe('site');
    expect(byId(records, 'AFF:P4').origin).toBeNull();
    expect(report.byOrigin).toEqual({ call: 1, site: 1, own: 1, notStated: 1 });
  });

  it('notes the City lease on a null-origin record with no City capital', () => {
    const { records } = build({ cityPipeline: four(), staffReports: capitalStaff() });
    const p4 = byId(records, 'AFF:P4');
    expect(p4).toMatchObject({ origin: null, cityCapital: false });
    expect(p4.quality).toContain(
      'staff report CA-19-904: City lease at city/lease-memo.pdf p. 9: City master lease'
    );
  });

  it('fails on a procurement value the table lacks, naming value, report and page', () => {
    expect(() =>
      build({
        cityPipeline: [cityRow({})],
        mohcdReports: mohcdFile([entry({ page: 2, procurement: 'Mystery Deal' })])
      })
    ).toThrow(/'Mystery Deal' \(report A, page 2/);
  });

  it('never makes own a record with a City loan in the reports, whatever its staff report lists', () => {
    const { records } = build({
      cityPipeline: [cityRow({})],
      staffReports: staffFile([staff({ application: 'CA-19-901' })]),
      mohcdReports: mohcdFile([entry({ loans: [loan('predevelopment', 1_000_000)] })])
    });
    const r = byId(records, 'AFF:P1');
    expect(r).toMatchObject({ cityCapital: false, origin: null });
    expect(r.quality.some((q) => q.includes('City loan') && q.includes('never own'))).toBe(true);
  });

  it('fails on a pre-construction 100% row with no record, naming it', () => {
    expect(() =>
      build({ cityPipeline: [cityRow({ project_id: '', project_name: 'Lost Row' })] })
    ).toThrow(/'Lost Row'.*no record/);
  });

  it('fails on two records with one lot, one status and one address, naming both; not with two statuses', () => {
    // One address: one building listed twice (ruling project-records-15).
    const second = { project_id: 'P2', plannning_approval_address: '1 Main Street' };
    expect(() => build({ cityPipeline: [cityRow({}), cityRow(second)] })).toThrow(
      /AFF:P1 and AFF:P2 share a lot, the status preConstruction and the address/
    );
    const { records } = build({
      cityPipeline: [cityRow({}), cityRow({ ...second, project_status: 'Construction' })]
    });
    expect(records.map((r) => r.id)).toEqual(['AFF:P1', 'AFF:P2']);
  });

  it('fails on an awarded bond application with no day on a record before construction', () => {
    // the MOHCD entry says construction (its schema check passes); the City list says not yet
    expect(() =>
      build({
        cityPipeline: [cityRow({})],
        mohcdReports: mohcdFile([entry({ stage: 'construction', applications: [bond()] })])
      })
    ).toThrow(
      /AFF:P1: awarded federal-tax-credits application in round federal-tax-credits-2023-r0/
    );
  });

  it('fails on a MOHCD entry that joins nothing, naming report, page and project', () => {
    expect(() =>
      build({
        cityPipeline: [cityRow({})],
        mohcdReports: mohcdFile([entry({ project: 'Nowhere', address: '8 Far St', page: 4 })])
      })
    ).toThrow(/'Nowhere' \(report A, page 4\) joins no record/);
  });

  it('joins a MOHCD entry to a portfolio row as a record of its own', () => {
    const { records } = build({
      cityPortfolio: [
        {
          mohcd_development_id: 'D9',
          development_name: 'Done Place',
          marketing_address: '8 Far Street',
          general_housing_program: 'MOHCD 100% Affordable (New Development)',
          development_type: 'New Construction',
          total_project_units: '70',
          estimated_actual_construction: '2019-05-01T00:00:00.000'
        }
      ],
      mohcdReports: mohcdFile([
        entry({ project: 'Done', address: '8 Far St', stage: 'complete', homes: 70 })
      ])
    });
    expect(byId(records, 'AFF:D9')).toMatchObject({
      name: 'Done Place',
      homes: 70,
      lots: [],
      status: 'complete',
      days: { placedInService: day('2019-05-01') }
    });
  });

  it('fails on a links-file entry that names an id no source has, naming the entry', () => {
    expect(() =>
      build({
        cityPipeline: [cityRow({})],
        links: { schema: 1, links: [{ a: 'AFF:P1', b: 'AFF:NOPE', reason: 'typo' }] }
      })
    ).toThrow(/link AFF:P1 and AFF:NOPE: AFF:NOPE is no row of the City pipeline list/);
  });

  it('joins a record the City list lacks by the workbook parcel number, then its address', () => {
    const { records } = build({
      cityPipeline: [cityRow({})],
      stateWorkbook: workbook(
        wb({ application: 'CA-2019-905', parcel: '3580-018' }),
        wb({ application: 'CA-2019-901', parcel: '3721-120', address: '5 Oak Street' }),
        wb({ application: 'CA-2020-902', credit: '9%', parcel: '3721120' }),
        wb({ application: 'CA-2021-903', credit: '9%', address: '5 OAK ST, San Francisco' })
      ),
      staffReports: staffFile([
        staff({ application: 'CA-19-901', address: null }),
        staff({ application: 'CA-19-905', address: null, meeting: '2019-07-01' })
      ])
    });
    expect(records.map((r) => r.id)).toEqual(['AFF:P1', 'AFF:CA-2019-901']);
    expect(byId(records, 'AFF:P1').sources).toContainEqual({
      dataset: 'ctcac-list-of-projects',
      id: 'CA-2019-905'
    });
    const s = byId(records, 'AFF:CA-2019-901');
    expect(s.lots).toEqual(['3721120']);
    // A 9% application is other:; the workbook prints no round, so its round is '' and noted.
    expect(s.applications.map((a) => a.round).sort()).toEqual([
      '',
      '',
      'federal-tax-credits-2019-r0'
    ]);
    expect(s.quality.filter((q) => q.includes('no round is printed'))).toHaveLength(2);
  });

  it('keeps the round MOHCD prints for a workbook 4% award of the same year', () => {
    const { records } = build({
      stateWorkbook: workbook(
        wb({ application: 'CA-2022-801', parcel: '1234-001', address: '9 Elm St' })
      ),
      mohcdReports: mohcdFile([
        entry({
          project: 'Elm',
          address: '9 Elm Street',
          procurement: '2018 RFQ',
          applications: [bond({ year: 2022, stateRound: 2, day: '2022-08-10' })]
        }),
        entry({
          report: 'B',
          project: 'Elm',
          address: '9 Elm Street',
          applications: [bond({ year: 2022, stateRound: 2, day: '2022-08-10' })]
        })
      ])
    });
    expect(byId(records, 'AFF:CA-2022-801').applications).toEqual([
      {
        programme: 'federal-tax-credits',
        round: 'federal-tax-credits-2022-r2',
        outcome: 'awarded',
        dollars: null,
        day: day('2022-08-10')
      }
    ]);
  });

  it('merges a workbook award with the awarded round, never the lost one of that year', () => {
    const { records } = build({
      stateWorkbook: workbook(
        wb({ application: 'CA-2022-810', parcel: '1234-001', address: '9 Elm St' })
      ),
      mohcdReports: mohcdFile([
        entry({
          project: 'Elm',
          address: '9 Elm Street',
          procurement: '2018 RFQ',
          applications: [
            bond({ year: 2022, stateRound: 1, outcome: 'notAwarded', day: '2022-03-01' }),
            bond({ year: 2022, stateRound: 2, day: '2022-08-10' })
          ]
        })
      ])
    });
    const apps = byId(records, 'AFF:CA-2022-810').applications;
    expect(apps).toHaveLength(2);
    expect(apps).toContainEqual({
      programme: 'federal-tax-credits',
      round: 'federal-tax-credits-2022-r1',
      outcome: 'notAwarded',
      dollars: null,
      day: day('2022-03-01')
    });
    expect(apps).toContainEqual({
      programme: 'federal-tax-credits',
      round: 'federal-tax-credits-2022-r2',
      outcome: 'awarded',
      dollars: null,
      day: day('2022-08-10')
    });
  });

  it('matches two workbook awards of one record and year each to its own entry', () => {
    const { records } = build({
      stateWorkbook: workbook(
        wb({ application: 'CA-2022-811', parcel: '1234-001', address: '9 Elm St' }),
        wb({ application: 'CA-2022-812', parcel: '1234-001' })
      ),
      mohcdReports: mohcdFile([
        entry({
          project: 'Elm',
          address: '9 Elm Street',
          procurement: '2018 RFQ',
          applications: [
            bond({ year: 2022, stateRound: 1, day: '2022-03-01' }),
            bond({ year: 2022, stateRound: 2, day: '2022-08-10' })
          ]
        })
      ])
    });
    const apps = byId(records, 'AFF:CA-2022-811').applications;
    expect(apps.map((a) => [a.round, a.outcome, a.day]).sort()).toEqual([
      ['federal-tax-credits-2022-r1', 'awarded', day('2022-03-01')],
      ['federal-tax-credits-2022-r2', 'awarded', day('2022-08-10')]
    ]);
  });

  it('keeps the staff round over a MOHCD r0 for one State number', () => {
    const { records } = build({
      stateWorkbook: workbook(
        wb({ application: 'CA-2022-802', parcel: '1234-001', address: '9 Elm St' })
      ),
      staffReports: staffFile([
        staff({
          application: 'CA-22-802',
          meeting: '2022-08-10',
          round: 2,
          roundSource: { file: 'list.pdf', page: 1, day: '2022-08-10' },
          address: null
        })
      ]),
      mohcdReports: mohcdFile([
        entry({
          project: 'Elm',
          address: '9 Elm Street',
          procurement: '2018 RFQ',
          applications: [bond({ year: 2022, dollars: 30_000_000, day: '2022-08-10' })]
        })
      ])
    });
    expect(byId(records, 'AFF:CA-2022-802').applications).toEqual([
      {
        programme: 'federal-tax-credits',
        round: 'federal-tax-credits-2022-r2',
        outcome: 'awarded',
        dollars: 30_000_000,
        day: day('2022-08-10')
      }
    ]);
  });

  it('keeps the round MOHCD prints for a workbook 9% award', () => {
    const { records } = build({
      stateWorkbook: workbook(
        wb({ application: 'CA-2019-803', credit: '9%', parcel: '1234-001', address: '9 Elm St' })
      ),
      mohcdReports: mohcdFile([
        entry({
          project: 'Elm',
          address: '9 Elm Street',
          procurement: '2018 RFQ',
          applications: [
            bond({
              programme: 'other:9% tax credits',
              year: 2019,
              roundPrinted: '2019 Second Round',
              day: '2019-09-18'
            })
          ]
        })
      ])
    });
    const r = byId(records, 'AFF:CA-2019-803');
    expect(r.applications).toEqual([
      {
        programme: 'other:9% tax credits',
        round: '2019 Second Round',
        outcome: 'awarded',
        dollars: null,
        day: day('2019-09-18')
      }
    ]);
    expect(r.quality.some((q) => q.includes('no round is printed'))).toBe(false);
  });

  it('records the workbook State credit award on its bond round, once', () => {
    const elm = (applications: TranscribedApplication[]) =>
      byId(
        build({
          stateWorkbook: workbook(
            wb({
              application: 'CA-2022-804',
              parcel: '1234-001',
              address: '9 Elm St',
              stateAward: 1_500_000
            })
          ),
          mohcdReports: mohcdFile([
            entry({
              project: 'Elm',
              address: '9 Elm Street',
              procurement: '2018 RFQ',
              applications
            })
          ])
        }).records,
        'AFF:CA-2022-804'
      ).applications;
    const bondApp = bond({ year: 2022, stateRound: 2, day: '2022-08-10' });
    const credit = {
      programme: 'state-tax-credits',
      round: 'federal-tax-credits-2022-r2',
      outcome: 'awarded',
      dollars: 1_500_000,
      day: day('2022-08-10')
    };
    const alone = elm([bondApp]);
    expect(alone).toHaveLength(2);
    expect(alone).toContainEqual(credit);
    expect(alone).toContainEqual(
      expect.objectContaining({ programme: 'federal-tax-credits', round: credit.round })
    );
    const both = elm([
      bondApp,
      bond({ programme: 'state-tax-credits', year: 2022, stateRound: 2, dollars: 1_500_000 })
    ]);
    expect(both.filter((a) => a.programme === 'state-tax-credits')).toEqual([credit]);
    expect(both).toHaveLength(2);
  });

  it('takes the latest actual placed-in-service date over an estimate on another application', () => {
    const { records } = build({
      cityPipeline: [cityRow({})],
      stateWorkbook: workbook(
        wb({ application: 'CA-2022-056', credit: '9%', pis: '2500-02-15', parcel: '3580-018' }),
        wb({ application: 'CA-2019-057', credit: '9%', pis: '2021-06-30', parcel: '3580-018' })
      )
    });
    const r = byId(records, 'AFF:P1');
    expect(r.days.placedInService).toBe(day('2021-06-30'));
    expect(r.quality.some((q) => q.includes('2500-02-15'))).toBe(true);
  });

  it('counts before 2018 only the applications that join no City list', () => {
    const { report } = build({
      cityPortfolio: [
        {
          mohcd_development_id: 'D9',
          development_name: 'Done Place',
          marketing_address: '8 Far Street',
          general_housing_program: 'MOHCD 100% Affordable (New Development)',
          development_type: 'New Construction',
          total_project_units: '70'
        }
      ],
      stateWorkbook: workbook(
        wb({ application: 'CA-2015-970', address: '8 Far St' }),
        wb({ application: 'CA-2015-971', parcel: '1234-001' })
      )
    });
    expect(report.workbookBefore2018).toBe(1);
  });

  it('refuses a link naming an AFF: id that is not a record, naming the entry', () => {
    expect(() =>
      build({
        stateWorkbook: workbook(wb({ application: 'CA-2015-911', parcel: '1234-002' })),
        projects: [project({ id: 'PRJ:1' })],
        links: {
          schema: 1,
          links: [{ a: 'AFF:CA-2015-911', b: 'project:PRJ:1', reason: 'same building' }]
        }
      })
    ).toThrow(
      /link AFF:CA-2015-911 and project:PRJ:1 names AFF:CA-2015-911, which is not a record/
    );
  });

  it('makes a new construction award of 2019 with no City row a record, its day its staff report', () => {
    const { records, report } = build({
      stateWorkbook: workbook(
        wb({ application: 'CA-2019-910', parcel: '1234-001', units: 99 }),
        wb({ application: 'CA-2015-911', parcel: '1234-002' }),
        wb({ application: 'CA-2019-901', construction: '', parcel: '1234-003' })
      ),
      staffReports: staffFile([staff({ application: 'CA-19-910', address: null })])
    });
    expect(records.map((r) => r.id)).toEqual(['AFF:CA-2019-910']);
    expect(byId(records, 'AFF:CA-2019-910')).toMatchObject({
      name: 'Project CA-2019-910',
      homes: 99,
      newConstruction: true,
      lots: ['1234001'],
      status: 'preConstruction',
      cityCapital: false,
      applications: [
        {
          programme: 'federal-tax-credits',
          round: 'federal-tax-credits-2019-r0',
          outcome: 'awarded',
          dollars: null,
          day: day('2019-06-12')
        }
      ]
    });
    expect(report.workbookBefore2018).toBe(1);
    expect(report.workbookNoConstruction).toEqual(['CA-2019-901']);
  });

  it('takes the award day from MOHCD where no staff report is held', () => {
    const { records } = build({
      stateWorkbook: workbook(
        wb({ application: 'CA-2019-920', parcel: '1234-001', address: '9 Elm St' })
      ),
      mohcdReports: mohcdFile([
        entry({
          project: 'Elm',
          address: '9 Elm Street',
          procurement: '2018 RFQ',
          applications: [bond({ year: 2019, day: '2019-08-01' })]
        })
      ])
    });
    expect(byId(records, 'AFF:CA-2019-920').applications).toEqual([
      {
        programme: 'federal-tax-credits',
        round: 'federal-tax-credits-2019-r0',
        outcome: 'awarded',
        dollars: null,
        day: day('2019-08-01')
      }
    ]);
  });

  it('fails naming the record when an awarded State-only record before construction has no day', () => {
    expect(() =>
      build({ stateWorkbook: workbook(wb({ application: 'CA-2019-930', parcel: '1234-001' })) })
    ).toThrow(
      /AFF:CA-2019-930: awarded federal-tax-credits application in round federal-tax-credits-2019-r0/
    );
  });

  it('makes a State-only record complete by its date, complete by stage with none', () => {
    const { records } = build({
      stateWorkbook: workbook(
        wb({
          application: 'CA-2019-940',
          credit: '9%',
          stage: 'Placed in Service',
          pis: '2021-06-30',
          parcel: '1234-001'
        }),
        wb({ application: 'CA-2019-941', credit: '9%', stage: 'EXTENDED', parcel: '1234-002' }),
        wb({ application: 'CA-2019-942', credit: '9%', parcel: '1234-003' })
      )
    });
    expect(byId(records, 'AFF:CA-2019-940')).toMatchObject({
      status: 'complete',
      days: { placedInService: day('2021-06-30') }
    });
    expect(byId(records, 'AFF:CA-2019-941').status).toBe('complete');
    expect(byId(records, 'AFF:CA-2019-942').status).toBe('preConstruction');
  });

  it('fails on a workbook stage the table lacks', () => {
    expect(() =>
      build({
        stateWorkbook: workbook(
          wb({ application: 'CA-2019-950', stage: 'Reserved Maybe', parcel: '1234-001' })
        )
      })
    ).toThrow(/'Reserved Maybe' \(application CA-2019-950\)/);
  });

  it('sets inFlightId by a project lot, by a phase lot, and by a project: link', () => {
    // A lot of a master's phase is a record on that phase: inFlightId never names a master
    // (Builder's calls); the report counts it.
    const { records, report } = build({
      cityPipeline: [
        cityRow({}),
        cityRow({
          project_id: 'P2',
          block: '3512',
          lot: '14',
          plannning_approval_address: '2 A St'
        }),
        cityRow({ project_id: 'P3', block: '9999', lot: '1', plannning_approval_address: '3 A St' })
      ],
      projects: [
        project({
          id: 'PRJ:1',
          parcelIds: ['3580018'],
          history: { construction: day('2024-02-01') }
        }),
        project({
          id: 'PRJ:M',
          multiPhase: true,
          parcelIds: ['3512001'],
          phases: [{ units: 100, parcelIds: ['3512014'], plannedPermitFiled: null, source: null }]
        }),
        project({ id: 'PRJ:3' })
      ],
      links: { schema: 1, links: [{ a: 'AFF:P3', b: 'project:PRJ:3', reason: 'same building' }] }
    });
    expect(byId(records, 'AFF:P1').inFlightId).toBe('PRJ:1');
    expect(byId(records, 'AFF:P1').days.constructionStart).toBe(day('2024-02-01'));
    expect(byId(records, 'AFF:P2').inFlightId).toBeNull();
    expect(report.phaseRecords).toBe(1);
    expect(byId(records, 'AFF:P3').inFlightId).toBe('PRJ:3');
  });

  it('reads a project: link for a record on a master phase; refuses one naming the master', () => {
    const raw = (b: string) => ({
      cityPipeline: [cityRow({ block: '3512', lot: '14' })],
      projects: [
        project({
          id: 'PRJ:M',
          multiPhase: true,
          phases: [{ units: 100, parcelIds: ['3512014'], plannedPermitFiled: null, source: null }]
        }),
        project({ id: 'PRJ:3' })
      ],
      links: { schema: 1, links: [{ a: 'AFF:P1', b, reason: 'same building' }] }
    });
    const { records, report } = build(raw('project:PRJ:3'));
    expect(byId(records, 'AFF:P1').inFlightId).toBe('PRJ:3');
    expect(report.phaseRecords).toBe(0);
    expect(() => build(raw('project:PRJ:M'))).toThrow(/AFF:P1 is linked to PRJ:M, a master/);
  });

  it('fills the report', () => {
    const notFound = (name: string): NotFound => ({
      name,
      searched: [{ where: 'sf.gov', url: 'https://example.invalid', retrieved: '2026-11-01' }]
    });
    const { report } = build({
      cityPipeline: [
        cityRow({ multiphase_or_multisite_project_name: 'Site X' }),
        cityRow({
          project_id: 'P2',
          project_status: 'Construction',
          block: '',
          lot: '',
          total_project_units: '60',
          plannning_approval_address: '2 Main St',
          multiphase_or_multisite_project_name: 'Site X'
        }),
        cityRow({ project_id: 'P3', general_housing_program: 'Inclusionary', lot: '30' })
      ],
      stateWorkbook: workbook(
        wb({ application: 'CA-2015-960', parcel: '1234-001' }),
        wb({ application: 'CA-2019-961', construction: '', parcel: '1234-002' })
      ),
      mohcdReports: mohcdFile(
        [
          entry({
            report: 'A',
            procurement: '2018 RFQ',
            loans: [loan('predevelopment', 1_000_000), loan('preliminaryGap', 5_000_000)]
          }),
          entry({
            report: 'B',
            loans: [loan('preliminaryGap', 5_000_000)],
            applications: [
              bond({ year: 2021, outcome: 'notAwarded', day: '2021-05-01' }),
              bond({ year: 2022, day: '2022-06-01' })
            ]
          })
        ],
        [notFound('Q2 2019 report')]
      ),
      staffReports: staffFile(
        [staff({ application: 'CA-19-970', address: '2 Main Street' })],
        [notFound('CA-20-555')]
      )
    });
    expect(report).toEqual({
      cityList: {
        rows: 3,
        projects: 2,
        homes: 100,
        withLot: 1,
        multiPhaseRows: 2,
        multiPhaseSites: 1
      },
      byOrigin: { call: 1, site: 0, own: 1, notStated: 0 },
      byProcurement: { '2018 RFQ': 1 },
      noCityCapital: { records: 1, homes: 60, own: 1 },
      loansKept: 1,
      noLot: { records: 1, homes: 60 },
      notFound: { mohcdReports: ['Q2 2019 report'], staffReports: ['CA-20-555'] },
      lostBeforeAward: [1, 1],
      phaseRecords: 0,
      workbookBefore2018: 1,
      workbookNoConstruction: ['CA-2019-961'],
      mohcdLeftOut: {
        rehabilitation: { entries: 0, projects: [] },
        infrastructure: { entries: 0, projects: [] },
        neitherList: { entries: 0, projects: [] }
      },
      joinedByName: [],
      staffReportsLeftOut: [],
      listDay: 20742,
      afterListDay: 0,
      noStartDay: { records: 1, homes: 60 },
      plannedApplications: [],
      joinedHomes: [],
      rowsSetAside: { rows: [], buildings: 2, homes: 100 },
      roundRowsUnjoined: []
    });
  });

  describe('several records on one lot (affordable-fit-10)', () => {
    // CA-25-634 is on the lot of 2970 16th Street and 1979 Mission; its site address is the first's.
    const shared = [
      cityRow({
        project_id: 'P2970',
        project_name: '2970 16th Street',
        project_status: 'Construction',
        block: '3553',
        lot: '52',
        plannning_approval_address: '2970 16th Street'
      }),
      cityRow({
        project_id: 'P1979',
        project_name: '1979 Mission',
        block: '3553',
        lot: '52',
        plannning_approval_address: '1979 Mission Street'
      })
    ];
    it('joins an award to the record on its lot at its site address, with no link', () => {
      const { records } = build({
        cityPipeline: shared,
        stateWorkbook: workbook(
          wb({ application: 'CA-2025-634', parcel: '3553/052', address: '2970 16th St' })
        )
      });
      expect(byId(records, 'AFF:P2970').sources).toContainEqual({
        dataset: 'ctcac-list-of-projects',
        id: 'CA-2025-634'
      });
      expect(byId(records, 'AFF:P1979').applications).toEqual([]);
    });
    it('joins CA-26-598 (506 China Basin, 8711/029B) to the record on its lot at its address', () => {
      const { records } = build({
        cityPipeline: [
          cityRow({
            project_id: 'P506',
            project_name: '506 China Basin',
            project_status: 'Construction',
            block: '8711',
            lot: '029B',
            plannning_approval_address: '506 China Basin Street'
          }),
          cityRow({
            project_id: 'POTHER',
            project_name: 'Other on the lot',
            block: '8711',
            lot: '029B',
            plannning_approval_address: '9 Other Street'
          })
        ],
        stateWorkbook: workbook(
          wb({
            application: 'CA-2026-598',
            parcel: '8711/029B',
            address: '506 China Basin Street, San Francisco, CA 94158'
          })
        )
      });
      expect(byId(records, 'AFF:P506').lots).toEqual(['8711029B']);
      expect(byId(records, 'AFF:P506').sources).toContainEqual({
        dataset: 'ctcac-list-of-projects',
        id: 'CA-2026-598'
      });
      expect(byId(records, 'AFF:POTHER').applications).toEqual([]);
    });
    it('stops naming both when the address picks neither and no link decides', () => {
      expect(() =>
        build({
          cityPipeline: shared,
          stateWorkbook: workbook(
            wb({ application: 'CA-2025-634', parcel: '3553/052', address: '5 Elsewhere St' })
          )
        })
      ).toThrow(/AFF:P2970 and AFF:P1979/);
    });
  });

  describe('awards before 2018 (affordable-fit-10)', () => {
    const portfolioRow = (id: string, name: string, address: string) => ({
      mohcd_development_id: id,
      development_name: name,
      marketing_address: address,
      general_housing_program: 'MOHCD 100% Affordable (New Development)',
      development_type: 'New Construction',
      total_project_units: '70'
    });
    it('leaves out uncounted, with no link, an award at the address two portfolio rows share', () => {
      const { records, report } = build({
        cityPortfolio: [
          portfolioRow('D1', 'Alice Griffith Phase 3', '2700 Arelious Walker Drive'),
          portfolioRow('D2', 'Alice Griffith Phase 4', '2700 Arelious Walker Dr'),
          portfolioRow('D3', '250 Fremont', '250 Fremont Street'),
          portfolioRow('D4', '450 Folsom', '250 Fremont St')
        ],
        stateWorkbook: workbook(
          wb({ application: 'CA-2015-898', address: '2700 Arelious Walker Dr' }),
          wb({ application: 'CA-2015-924', address: '250 Fremont Street' })
        )
      });
      expect(records).toEqual([]);
      expect(report.workbookBefore2018).toBe(0);
    });
    it('leaves out uncounted one at the address of a portfolio row already a record', () => {
      const { report } = build({
        cityPortfolio: [portfolioRow('D9', 'Done Place', '8 Far Street')],
        mohcdReports: mohcdFile([
          entry({ project: 'Done', address: '8 Far St', stage: 'complete', homes: 70 })
        ]),
        stateWorkbook: workbook(
          wb({ application: 'CA-2015-970', address: '8 Far St' }),
          wb({ application: 'CA-2015-971', address: '9 Near St' })
        )
      });
      expect(report.workbookBefore2018).toBe(1);
    });
  });

  describe('report entries left out (conductor-8)', () => {
    const left = {
      rehab: (project: string, cityProject: string): LeftOutProject => ({
        project,
        kind: 'rehabilitation',
        cityProject
      }),
      infrastructure: (project: string): LeftOutProject => ({
        project,
        kind: 'infrastructure',
        report: 'A',
        page: 7
      }),
      neither: (project: string): LeftOutProject => ({
        project,
        kind: 'neitherList',
        report: 'B',
        page: 9,
        addressSearched: '725 Harrison St'
      })
    };
    const far = { address: '8 Far St' };
    it('leaves out an entry under a Rehabilitation or Preservation heading, joining nothing', () => {
      const { records, report } = build({
        cityPipeline: [cityRow({})],
        mohcdReports: mohcdFile([
          entry({ ...far, project: 'Knox SRO', status: 'REHABILITATION' }),
          entry({ ...far, project: 'Dudley', status: 'PRESERVATION / CONSTRUCTION' }),
          entry({ project: 'One', status: 'REHABILITATION', report: 'B' })
        ])
      });
      expect(records.map((r) => r.id)).toEqual(['AFF:P1']);
      expect(byId(records, 'AFF:P1').sources.some((x) => x.dataset === 'mohcd-reports')).toBe(
        false
      );
      expect(report.mohcdLeftOut.rehabilitation).toEqual({
        entries: 3,
        projects: ['Knox SRO', 'Dudley', 'One']
      });
    });
    it('leaves out a listed rehabilitation whose City row is one; the row stays a record', () => {
      const { records, report } = build({
        cityPipeline: [
          cityRow({}),
          cityRow({
            project_id: 'P2',
            project_name: 'The Dudley Apartments',
            project_type: 'Rehabilitation',
            lot: '19',
            plannning_approval_address: '172 6th Street'
          })
        ],
        mohcdReports: mohcdFile(
          [entry({ project: 'The Dudley Apartments', address: '172 6th St' })],
          [],
          [left.rehab('The Dudley Apartments', 'P2')]
        )
      });
      expect(byId(records, 'AFF:P2')).toMatchObject({ newConstruction: false });
      expect(byId(records, 'AFF:P2').sources.some((x) => x.dataset === 'mohcd-reports')).toBe(
        false
      );
      expect(report.mohcdLeftOut.rehabilitation).toEqual({
        entries: 1,
        projects: ['The Dudley Apartments']
      });
    });
    it('fails on a listed rehabilitation whose City row is new construction, or not on the list', () => {
      const raw = (cityProject: string) => ({
        cityPipeline: [cityRow({})],
        mohcdReports: mohcdFile(
          [entry({ ...far, project: 'Knox SRO' })],
          [],
          [left.rehab('Knox SRO', cityProject)]
        )
      });
      expect(() => build(raw('P1'))).toThrow(
        /Knox SRO.*City row P1.*not marked rehabilitation or preservation/
      );
      expect(() => build(raw('P404'))).toThrow(/Knox SRO.*City row P404.*not on the City/);
    });
    it('leaves out a listed infrastructure entry and one on neither list, every report that prints it', () => {
      const { records, report } = build({
        mohcdReports: mohcdFile(
          [
            entry({ ...far, project: 'Sunnydale Phase 3 Infrastructure' }),
            entry({ ...far, project: '725 Harrison', report: 'A' }),
            entry({ ...far, project: '725 Harrison', report: 'B' })
          ],
          [],
          [left.infrastructure('Sunnydale Phase 3 Infrastructure'), left.neither('725 Harrison')]
        )
      });
      expect(records).toEqual([]);
      expect(report.mohcdLeftOut).toEqual({
        rehabilitation: { entries: 0, projects: [] },
        infrastructure: { entries: 1, projects: ['Sunnydale Phase 3 Infrastructure'] },
        neitherList: { entries: 2, projects: ['725 Harrison'] }
      });
    });
    it('reads no procurement of a left-out entry', () => {
      const { records } = build({
        mohcdReports: mohcdFile(
          [
            entry({
              ...far,
              project: 'Knox SRO',
              status: 'REHABILITATION',
              procurement: 'Unmapped A'
            }),
            entry({ ...far, project: '725 Harrison', procurement: 'Unmapped B' })
          ],
          [],
          [left.neither('725 Harrison')]
        )
      });
      expect(records).toEqual([]);
      expect(() =>
        build({
          cityPipeline: [cityRow({})],
          mohcdReports: mohcdFile([entry({ procurement: 'Unmapped C' })])
        })
      ).toThrow(/procurement 'Unmapped C'/);
    });
    it('fails on a printed status the status table lacks, naming it, its report and page', () => {
      expect(() =>
        build({
          cityPipeline: [cityRow({})],
          mohcdReports: mohcdFile([entry({ status: 'Rehabilitation', page: 5 })])
        })
      ).toThrow(/status 'Rehabilitation' \(report A, page 5\)/);
    });
    it('fails on a listed name that no entry prints', () => {
      expect(() =>
        build({ mohcdReports: mohcdFile([], [], [left.infrastructure('Sunnydale Phase 3')]) })
      ).toThrow(/leftOut names 'Sunnydale Phase 3', which no entry prints/);
    });
    it('still stops on an entry that neither rule leaves out and nothing joins', () => {
      expect(() =>
        build({
          mohcdReports: mohcdFile(
            [entry({ ...far, project: 'Nowhere' }), entry({ ...far, project: '725 Harrison' })],
            [],
            [left.neither('725 Harrison')]
          )
        })
      ).toThrow(/'Nowhere' \(report A, page 1\) joins no record/);
    });
  });

  describe('staff reports (project-records-11)', () => {
    it('joins a staff report the workbook lacks to the record at its address', () => {
      const { records, report } = build({
        cityPipeline: [cityRow({ project_status: 'Construction' })],
        staffReports: staffFile([staff({ application: 'CA-22-571', address: '1 Main Street' })])
      });
      expect(byId(records, 'AFF:P1').sources).toContainEqual({
        dataset: 'staff-reports',
        id: 'CA-22-571'
      });
      expect(report.staffReportsLeftOut).toEqual([]);
    });
    it('leaves out and names one the workbook lacks that nothing joins (CA-22-570, 98 Franklin)', () => {
      const { records, report } = build({
        cityPipeline: [cityRow({ project_status: 'Construction' })],
        staffReports: staffFile([
          staff({ application: 'CA-22-570', project: '98 Franklin', address: '98 Franklin St' })
        ])
      });
      expect(records.map((r) => r.id)).toEqual(['AFF:P1']);
      expect(report.staffReportsLeftOut).toEqual([
        { application: 'CA-22-570', project: '98 Franklin' }
      ]);
    });
    it('stops on one whose application the workbook holds and no record carries', () => {
      expect(() =>
        build({
          stateWorkbook: workbook(wb({ application: 'CA-2015-911', parcel: '1234-002' })),
          staffReports: staffFile([
            staff({ application: 'CA-15-911', address: '5 Nowhere St', meeting: '2015-06-01' })
          ])
        })
      ).toThrow(/staff report CA-15-911 .*joins no record/);
    });
  });

  describe('joining by name (conductor-9)', () => {
    const NAME = 'Transbay Block 4W (Family)';
    const nameRow = cityRow({
      project_id: 'P7',
      project_name: NAME,
      lot: '77',
      plannning_approval_address: '7 Main St'
    });
    it('joins an entry no address joins to the one City project whose name it prints', () => {
      const { records, report } = build({
        cityPipeline: [cityRow({}), nameRow],
        mohcdReports: mohcdFile([
          entry({ project: `${NAME} `, address: '200 Folsom St', homes: 38, report: 'A' }),
          entry({ project: NAME, address: null, homes: 39, report: 'B' })
        ])
      });
      expect(
        byId(records, 'AFF:P7').sources.filter((x) => x.dataset === 'mohcd-reports')
      ).toHaveLength(2);
      expect(report.joinedByName).toEqual([
        { id: 'AFF:P7', name: NAME, reportHomes: [38, 39], listHomes: 40 }
      ]);
    });
    it('joins a portfolio project by name, one project under one id on both lists', () => {
      const { records } = build({
        cityPipeline: [nameRow],
        cityPortfolio: [
          {
            mohcd_development_id: 'P7',
            development_name: NAME,
            marketing_address: '7 Main Street',
            general_housing_program: 'MOHCD 100% Affordable (New Development)',
            development_type: 'New Construction',
            total_project_units: '40'
          }
        ],
        mohcdReports: mohcdFile([entry({ project: NAME, address: '200 Folsom St' })])
      });
      expect(byId(records, 'AFF:P7').sources).toContainEqual({
        dataset: 'mohcd-reports',
        id: 'A p. 1: Transbay Block 4W (Family)'
      });
    });
    it('joins none on a name two projects share, and stops with no link', () => {
      expect(() =>
        build({
          cityPipeline: [nameRow],
          cityPortfolio: [
            {
              mohcd_development_id: 'D8',
              development_name: NAME,
              marketing_address: '8 Far Street',
              general_housing_program: 'MOHCD 100% Affordable (New Development)',
              development_type: 'New Construction',
              total_project_units: '70'
            }
          ],
          mohcdReports: mohcdFile([entry({ project: NAME, address: '200 Folsom St' })])
        })
      ).toThrow(/joins no record; add a link/);
    });
    it('joins none on a name one letter off, or differing in case or inner spacing', () => {
      for (const printed of [
        'Transbay Block 4W (Familly)',
        'transbay block 4w (family)',
        'Transbay  Block 4W (Family)'
      ]) {
        expect(() =>
          build({
            cityPipeline: [nameRow],
            mohcdReports: mohcdFile([entry({ project: printed, address: '200 Folsom St' })])
          })
        ).toThrow(/joins no record; add a link/);
      }
    });
    it("stops naming both when the address joins one project and the name another's; a link decides", () => {
      const raw = (links: unknown[]) => ({
        cityPipeline: [cityRow({}), nameRow],
        mohcdReports: mohcdFile([entry({ project: NAME, address: '1 Main Street' })]),
        links: { schema: 1, links }
      });
      expect(() => build(raw([]))).toThrow(/'Transbay Block 4W \(Family\)'.*AFF:P1.*AFF:P7/);
      const { records } = build(
        raw([{ a: `mohcd:${NAME}`, b: 'AFF:P7', reason: 'same building' }])
      );
      expect(byId(records, 'AFF:P7').sources).toContainEqual({
        dataset: 'mohcd-reports',
        id: 'A p. 1: Transbay Block 4W (Family)'
      });
      expect(byId(records, 'AFF:P1').sources.some((x) => x.dataset === 'mohcd-reports')).toBe(
        false
      );
    });
    it('does not join a left-out entry by name', () => {
      const { records, report } = build({
        cityPipeline: [nameRow],
        mohcdReports: mohcdFile([entry({ project: NAME, address: null, status: 'REHABILITATION' })])
      });
      expect(byId(records, 'AFF:P7').sources.some((x) => x.dataset === 'mohcd-reports')).toBe(
        false
      );
      expect(report.joinedByName).toEqual([]);
    });
    it('never joins a State source by name', () => {
      const { records, report } = build({
        cityPipeline: [nameRow],
        stateWorkbook: workbook(
          wb({
            application: 'CA-2019-940',
            project: NAME,
            parcel: '1234-001',
            address: '200 Folsom St'
          })
        ),
        staffReports: staffFile([
          staff({ application: 'CA-19-940', project: NAME, address: null }),
          staff({ application: 'CA-22-570', project: NAME, address: null })
        ])
      });
      expect(records.map((r) => r.id)).toEqual(['AFF:P7', 'AFF:CA-2019-940']);
      expect(byId(records, 'AFF:P7').sources).toEqual([
        { dataset: 'datasf-mohcd-pipeline', id: 'P7' }
      ]);
      expect(report.staffReportsLeftOut).toEqual([{ application: 'CA-22-570', project: NAME }]);
      expect(report.joinedByName).toEqual([]);
    });
  });

  describe("loans' days and kinds (project-records-12)", () => {
    const loansOf = (r: AffordableRecord) => r.loans.map((l) => [l.kind, l.day, l.dollars]);
    it('keeps an undated line, dated by the latest approval of its kind up to its period end', () => {
      // Report B (to 2023-06-30) prints the preliminary gap with no date; report A dates two.
      const { records } = build({
        cityPipeline: [cityRow({})],
        mohcdReports: mohcdFile([
          entry({
            report: 'A',
            loans: [
              loan('preliminaryGap', 5_000_000, { approved: '2022-06-01' }),
              loan('preliminaryGap', 1, { approved: '2023-09-01' })
            ]
          }),
          entry({ report: 'B', loans: [loan('preliminaryGap', 6_000_000, { approved: null })] })
        ])
      });
      const r = byId(records, 'AFF:P1');
      // Not dropped: the older 5,000,000 of its kind does not stand.
      expect(loansOf(r)).toEqual([['preliminaryGap', day('2022-06-01'), 6_000_000]]);
      expect(
        r.quality.some(
          (q) => q.includes('6000000') && q.includes('5000000') && q.includes('2022-06-01')
        )
      ).toBe(true);
    });
    it('dates a kind no report dates at the end of its first report period, tier 2, noted', () => {
      const { records } = build({
        cityPipeline: [cityRow({})],
        mohcdReports: mohcdFile([
          entry({ report: 'A', loans: [loan('predevelopment', 1_000_000, { approved: null })] }),
          entry({ report: 'B', loans: [loan('preliminaryGap', 5_000_000)] })
        ])
      });
      const r = byId(records, 'AFF:P1');
      expect(loansOf(r)).toContainEqual(['predevelopment', day('2023-03-31'), 1_000_000]);
      expect(
        r.quality.some(
          (q) => q.includes('predevelopment') && q.includes('2023-03-31') && q.includes('tier 2')
        )
      ).toBe(true);
    });
    it('takes the day of a dated approval of the same dollars, and the kind another page bears out (78 Haight)', () => {
      const { records } = build({
        cityPipeline: [cityRow({ project_status: 'Construction' })],
        mohcdReports: mohcdFile([
          entry({
            report: 'A',
            loans: [
              loan('finalGap', 26_746_467, {
                printedKind: 'preliminaryGap',
                approved: '2022-04-01',
                printed: 'Preliminary Gap 26,746,467 Apr. 2022'
              })
            ]
          }),
          entry({
            report: 'B',
            loans: [loan('finalGap', 26_746_467, { approved: null, printed: '26,746,467' })]
          })
        ])
      });
      const r = byId(records, 'AFF:P1');
      expect(loansOf(r)).toEqual([['finalGap', day('2022-04-01'), 26_746_467]]);
      expect(
        r.quality.some(
          (q) =>
            q.includes('preliminaryGap') && q.includes('finalGap') && q.includes('report A, page 1')
        )
      ).toBe(true);
    });
    const undatedPre = (a: TranscribedLoan[]) =>
      byId(
        build({
          cityPipeline: [cityRow({})],
          mohcdReports: mohcdFile([
            entry({ report: 'A', loans: a }),
            entry({
              report: 'B',
              loans: [loan('predevelopment', 4_000_000, { approved: null })]
            })
          ])
        }).records,
        'AFF:P1'
      );
    it('prefers, among its kind dated by its period end, the approval of the same dollars', () => {
      const r = undatedPre([
        loan('predevelopment', 4_000_000, { approved: '2021-01-01' }),
        loan('predevelopment', 1_000_000, { approved: '2022-01-01' })
      ]);
      expect(r.loans.find((l) => l.kind === 'predevelopment')!.day).toBe(day('2021-01-01'));
    });
    it('never takes the day of a same-dollars approval of another kind, or one after the period end', () => {
      const r = undatedPre([
        loan('additionalGap', 4_000_000, { approved: '2022-02-01' }),
        loan('predevelopment', 4_000_000, { approved: '2023-09-01' }),
        loan('predevelopment', 1_000_000, { approved: '2021-01-01' })
      ]);
      expect(r.loans.find((l) => l.kind === 'predevelopment')!.day).toBe(day('2021-01-01'));
    });
    it('says so where its kind is dated only after its period end', () => {
      const r = undatedPre([loan('predevelopment', 1_000_000, { approved: '2023-09-01' })]);
      expect(r.loans.find((l) => l.kind === 'predevelopment')!.day).toBe(day('2023-03-31'));
      expect(r.quality).toContain(
        'the undated predevelopment loan of 4000000 (report B, page 1): no report dates a predevelopment loan on or before 2023-06-30; dated 2023-03-31, the end of the period of report A, the first that prints it: an estimate, tier 2'
      );
    });
    const marked =
      (loans: TranscribedLoan[], earlier: TranscribedLoan[] = []) =>
      () =>
        build({
          cityPipeline: [cityRow({})],
          mohcdReports: mohcdFile([
            ...(earlier.length ? [entry({ report: 'A', loans: earlier })] : []),
            entry({ report: 'B', page: 3, loans })
          ])
        });
    const table = (kind: TranscribedLoan['kind']) => ({
      includes: [{ kind, known: 'tableTotalRule' as const }]
    });
    it('nets a final gap and an additional gap by the table rule beside them', () => {
      const r = byId(
        marked([
          loan('predevelopment', 2),
          loan('finalGap', 10, table('predevelopment')),
          loan('additionalGap', 13, table('finalGap'))
        ])().records,
        'AFF:P1'
      );
      expect(Object.fromEntries(r.loans.map((l) => [l.kind, l.dollars]))).toEqual({
        predevelopment: 2,
        finalGap: 8,
        additionalGap: 3
      });
    });
    it('fails a table-rule mark on a wrong target, naming the loan', () => {
      expect(
        marked([loan('preliminaryGap', 5), loan('finalGap', 10, table('preliminaryGap'))])
      ).toThrow(
        /AFF:P1: the finalGap loan \(report B, page 3\) is marked tableTotalRule as containing preliminaryGap/
      );
      expect(
        marked([loan('predevelopment', 2), loan('additionalGap', 13, table('predevelopment'))])
      ).toThrow(
        /AFF:P1: the additionalGap loan \(report B, page 3\) is marked tableTotalRule as containing predevelopment/
      );
    });
    it('fails a final gap marked by the table rule with no predevelopment line beside it', () => {
      expect(
        marked([loan('finalGap', 10, table('predevelopment'))], [loan('predevelopment', 2)])
      ).toThrow(
        /AFF:P1: the finalGap loan \(report B, page 3\) is marked tableTotalRule.*no predevelopment line beside it/
      );
    });
    it('fails a rolledInRule mark on anything but a final gap containing predevelopment', () => {
      expect(
        marked(
          [
            loan('preliminaryGap', 10, {
              includes: [{ kind: 'predevelopment', known: 'rolledInRule' }]
            })
          ],
          [loan('predevelopment', 2)]
        )
      ).toThrow(/AFF:P1: the preliminaryGap loan \(report B, page 3\) is marked rolledInRule/);
    });
    it('lowers a final gap in the table by the predevelopment amount beside it, inferred', () => {
      const { records } = build({
        cityPipeline: [cityRow({})],
        mohcdReports: mohcdFile([
          entry({
            loans: [
              loan('predevelopment', 2),
              loan('finalGap', 10, {
                includes: [{ kind: 'predevelopment', known: 'tableTotalRule' }]
              })
            ]
          })
        ])
      });
      const r = byId(records, 'AFF:P1');
      expect(r.loans.map((l) => [l.kind, l.dollars])).toEqual([
        ['finalGap', 8],
        ['predevelopment', 2]
      ]);
      expect(r.quality.some((q) => q.includes('finalGap') && q.includes('inferred (tier 2)'))).toBe(
        true
      );
    });
    it('fails on a table-rule mark on a preliminary gap, naming it', () => {
      expect(() =>
        build({
          cityPipeline: [cityRow({})],
          mohcdReports: mohcdFile([
            entry({
              page: 4,
              loans: [
                loan('predevelopment', 2),
                loan('preliminaryGap', 10, {
                  includes: [{ kind: 'predevelopment', known: 'tableTotalRule' }]
                })
              ]
            })
          ])
        })
      ).toThrow(
        /AFF:P1: the preliminaryGap loan \(report A, page 4\) is marked tableTotalRule as containing predevelopment/
      );
    });
    it('does not lower an unmarked preliminary gap beside a predevelopment loan, and says nothing shows which way', () => {
      const run = (includes: TranscribedLoan['includes']) =>
        byId(
          build({
            cityPipeline: [cityRow({})],
            mohcdReports: mohcdFile([
              entry({
                loans: [loan('predevelopment', 2), loan('preliminaryGap', 10, { includes })]
              })
            ])
          }).records,
          'AFF:P1'
        );
      const unmarked = run([]);
      expect(unmarked.loans.map((l) => [l.kind, l.dollars])).toEqual([
        ['predevelopment', 2],
        ['preliminaryGap', 10]
      ]);
      expect(
        unmarked.quality.some((q) => q.includes('preliminaryGap') && q.includes('nothing shows'))
      ).toBe(true);
      const shown = run([{ kind: 'predevelopment', known: 'exactSum' }]);
      expect(shown.loans.find((l) => l.kind === 'preliminaryGap')!.dollars).toBe(8);
      expect(shown.quality.some((q) => q.includes('nothing shows'))).toBe(false);
    });
    it('gives 1633 Valencia origin null: its procurement cell is no source and it has a City loan', () => {
      const { records, report } = build({
        cityPipeline: [cityRow({})],
        staffReports: staffFile([staff({ application: 'CA-19-901' })]),
        mohcdReports: mohcdFile([
          entry({
            procurement: 'HSH SF Health & Recovery GO Bond Loan',
            loans: [
              loan('preliminaryGap', 39_036_048, {
                approved: '2024-04-01',
                printed: 'Acquisition and Preliminary Gap 39,036,048 Apr. 2024'
              })
            ]
          })
        ])
      });
      expect(byId(records, 'AFF:P1')).toMatchObject({
        origin: null,
        procurement: null,
        cityCapital: false
      });
      expect(report.byProcurement).toEqual({});
    });
  });

  describe('applications by the State lists and sums across reports (project-records-13)', () => {
    const mhp = (o: Partial<TranscribedApplication> = {}): TranscribedApplication => ({
      programme: 'state-prop-1-2026',
      year: 2023,
      stateRound: 1,
      roundPrinted: 'MHP (2022 SuperNOFA)',
      outcome: 'awarded',
      dollars: 20_000_000,
      day: null,
      printed: 'MHP (2022 SuperNOFA) $20,000,000',
      roundSource: { file: 'state/mhp-2023.pdf', page: 2, day: '2023-06-15' },
      ...o
    });
    const appsOf = (r: AffordableRecord) =>
      r.applications.filter((a) => a.programme === 'state-prop-1-2026');
    it("takes a round from the State's list and merges it with the same round from another report", () => {
      const { records } = build({
        cityPipeline: [cityRow({ project_status: 'Construction' })],
        mohcdReports: mohcdFile([
          entry({ report: 'A', applications: [mhp({ dollars: null })] }),
          entry({ report: 'B', applications: [mhp()] })
        ])
      });
      expect(appsOf(byId(records, 'AFF:P1'))).toEqual([
        {
          programme: 'state-prop-1-2026',
          round: 'state-prop-1-2026-2023-r1',
          outcome: 'awarded',
          dollars: 20_000_000,
          day: null
        }
      ]);
    });
    it("takes the list's outcome where the reports leave it unknown", () => {
      const { records } = build({
        cityPipeline: [cityRow({ project_status: 'Construction' })],
        mohcdReports: mohcdFile([
          entry({
            applications: [
              mhp({
                outcome: 'unknown',
                roundSource: {
                  file: 'state/mhp-2023.pdf',
                  page: 2,
                  day: '2023-06-15',
                  outcome: 'notAwarded'
                }
              })
            ]
          })
        ])
      });
      expect(appsOf(byId(records, 'AFF:P1')).map((a) => a.outcome)).toEqual(['notAwarded']);
    });
    it('keeps a planned application out of the applications and names it in the report', () => {
      const printed = 'MHP application planned, 2022 SuperNOFA';
      const { records, report } = build({
        cityPipeline: [cityRow({})],
        mohcdReports: mohcdFile([entry({ page: 6, planned: [printed] })])
      });
      expect(byId(records, 'AFF:P1').applications).toEqual([]);
      expect(report.plannedApplications).toEqual([
        { record: 'AFF:P1', report: 'A', page: 6, printed }
      ]);
    });
    it("lowers 967 Mission's later preliminary gap by the additional gap kept from an earlier report", () => {
      const pages = [
        { report: 'A', page: 1 },
        { report: 'B', page: 1 },
        { report: 'C', page: 1 }
      ];
      const { records } = build({
        cityPipeline: [cityRow({})],
        mohcdReports: mohcdFile([
          entry({ report: 'A', loans: [loan('preliminaryGap', 24_750_000)] }),
          entry({ report: 'B', loans: [loan('additionalGap', 12_947_619)] }),
          entry({
            report: 'C',
            loans: [
              loan('predevelopment', 4_000_000),
              loan('preliminaryGap', 37_697_619, {
                includes: [{ kind: 'additionalGap', known: 'exactSum', pages }]
              })
            ]
          })
        ])
      });
      const r = byId(records, 'AFF:P1');
      expect(Object.fromEntries(r.loans.map((l) => [l.kind, l.dollars]))).toEqual({
        predevelopment: 4_000_000,
        preliminaryGap: 24_750_000,
        additionalGap: 12_947_619
      });
      expect(r.loans.reduce((n, l) => n + l.dollars, 0)).toBe(41_697_619);
      // Its lines and its loans sum alike: no lines'-own-sum note.
      expect(r.quality.some((q) => q.includes('prints no total'))).toBe(false);
    });
    it('lowers a loan by the one line of a kind its mark names by amount', () => {
      const { records } = build({
        cityPipeline: [cityRow({})],
        mohcdReports: mohcdFile([
          entry({
            loans: [
              loan('finalGap', 10),
              loan('finalGap', 4),
              loan('additionalGap', 9, {
                includes: [{ kind: 'finalGap', known: 'exactSum', dollars: 4 }]
              })
            ]
          })
        ])
      });
      expect(byId(records, 'AFF:P1').loans.map((l) => [l.kind, l.dollars])).toEqual([
        ['additionalGap', 5],
        ['finalGap', 10],
        ['finalGap', 4]
      ]);
      expect(() =>
        build({
          cityPipeline: [cityRow({})],
          mohcdReports: mohcdFile([
            entry({
              loans: [
                loan('finalGap', 10),
                loan('additionalGap', 9, {
                  includes: [{ kind: 'finalGap', known: 'exactSum', dollars: 4 }]
                })
              ]
            })
          ])
        })
      ).toThrow(
        /AFF:P1: the additionalGap loan names a finalGap line of 4, which the record does not keep/
      );
    });
    const lines = (ls: TranscribedLoan[]) => () =>
      build({ cityPipeline: [cityRow({})], mohcdReports: mohcdFile([entry({ loans: ls })]) });
    const named = (kind: TranscribedLoan['kind'], dollars?: number) => ({
      kind,
      known: 'exactSum' as const,
      ...(dollars === undefined ? {} : { dollars })
    });
    it('keeps a direct mark beside a mark naming one line, though another line of that kind holds it', () => {
      const r = byId(
        lines([
          loan('predevelopment', 2),
          loan('finalGap', 10, { includes: [named('predevelopment')] }),
          loan('finalGap', 4),
          loan('additionalGap', 9, {
            includes: [named('finalGap', 4), named('predevelopment')]
          })
        ])().records,
        'AFF:P1'
      );
      expect(r.loans.map((l) => [l.kind, l.dollars])).toEqual([
        ['additionalGap', 3],
        ['finalGap', 8],
        ['finalGap', 4],
        ['predevelopment', 2]
      ]);
    });
    it('fails on two lines of one kind that name each other', () => {
      expect(
        lines([
          loan('finalGap', 10, { includes: [named('finalGap', 4)] }),
          loan('finalGap', 4, { includes: [named('finalGap', 10)] })
        ])
      ).toThrow(/AFF:P1: the finalGap loan and the loans it includes contain each other/);
    });
    it('fails on a line that names its own amount', () => {
      expect(lines([loan('finalGap', 10, { includes: [named('finalGap', 10)] })])).toThrow(
        /AFF:P1: the finalGap line of 10 names its own amount/
      );
    });
    it('fails on a mark naming no line where the record keeps two lines of its kind', () => {
      expect(
        lines([
          loan('finalGap', 10),
          loan('finalGap', 4),
          loan('additionalGap', 13, { includes: [named('finalGap')] })
        ])
      ).toThrow(
        /AFF:P1: the additionalGap loan's finalGap mark names no line, and the record keeps 2 finalGap lines/
      );
    });
    it("nets 78 Haight's 2025 lines to the 2024 table's loans, giving the lines' own sum", () => {
      const { records } = build({
        cityPipeline: [cityRow({ project_status: 'Construction' })],
        mohcdReports: mohcdFile([
          entry({ report: 'A', loans: [loan('predevelopment', 2_600_250)] }),
          entry({
            report: 'B',
            loans: [
              loan('finalGap', 21_021_228, {
                approved: null,
                includes: [{ kind: 'predevelopment', known: 'rolledInRule' }]
              }),
              loan('finalGap', 4_780_239, { approved: null, printed: 'NPLH 4,780,239' }),
              loan('finalGap', 945_000, { approved: null, printed: 'Bridge loan 945,000' }),
              loan('additionalGap', 8_559_766, {
                approved: null,
                includes: [{ kind: 'finalGap', known: 'exactSum', dollars: 4_780_239 }]
              })
            ]
          })
        ])
      });
      const r = byId(records, 'AFF:P1');
      const sums: Record<string, number> = {};
      for (const l of r.loans) sums[l.kind] = (sums[l.kind] ?? 0) + l.dollars;
      expect(sums).toEqual({
        predevelopment: 2_600_250,
        finalGap: 24_146_217,
        additionalGap: 3_779_527
      });
      expect(r.loans.reduce((n, l) => n + l.dollars, 0)).toBe(30_525_994);
      expect(r.quality).toContain(
        "report B, page 1 prints no total; its lines sum to 35306233 as printed; the record's loans, 30525994, are an inference from the two sums, tier 2"
      );
    });
  });

  describe('ruling project-records-15', () => {
    const portfolioRow = (o: Record<string, string>) => ({
      mohcd_development_id: 'D1',
      development_name: 'Portfolio Row',
      marketing_address: '9 Far St',
      general_housing_program: 'MOHCD 100% Affordable (New Development)',
      development_type: 'Rehabilitation',
      total_project_units: '20',
      ...o
    });
    const rehabOn = (cityProject: string, project: string): LeftOutProject => ({
      project,
      kind: 'rehabilitation',
      cityProject,
      cityList: 'portfolio'
    });
    it('leaves out a listed rehabilitation by its portfolio row: Positive Match and 4042 Fulton', () => {
      const { records, report } = build({
        cityPortfolio: [
          portfolioRow({
            mohcd_development_id: '1997-015',
            development_name: 'Bernal Bundle Scattered Sites - Positive Match'
          }),
          portfolioRow({
            mohcd_development_id: '2015-006d',
            development_name: 'SFCLT Scattered Sites - 4042 Fulton',
            general_housing_program: 'MOHCD 100% Affordable (Preservation)'
          })
        ],
        mohcdReports: mohcdFile(
          [
            entry({ project: 'Positive Match', address: '8 Far St' }),
            entry({ project: '4042 Fulton', address: '4042 Fulton St' })
          ],
          [],
          [rehabOn('1997-015', 'Positive Match'), rehabOn('2015-006d', '4042 Fulton')]
        )
      });
      expect(records).toEqual([]);
      expect(report.mohcdLeftOut.rehabilitation).toEqual({
        entries: 2,
        projects: ['Positive Match', '4042 Fulton']
      });
    });
    it('fails on a listed portfolio row that is new construction, or not on the portfolio list', () => {
      const raw = (cityProject: string) => ({
        cityPortfolio: [
          portfolioRow({ mohcd_development_id: 'D7', development_type: 'New Construction' })
        ],
        mohcdReports: mohcdFile(
          [entry({ project: 'Knox SRO', address: '8 Far St' })],
          [],
          [rehabOn(cityProject, 'Knox SRO')]
        )
      });
      expect(() => build(raw('D7'))).toThrow(
        /Knox SRO.*portfolio row D7.*not marked rehabilitation or preservation/
      );
      expect(() => build(raw('D404'))).toThrow(
        /Knox SRO.*portfolio row D404.*not on the portfolio list/
      );
    });

    // Mission Bay South Block 4 East: Phase I at 506 China Basin St, Phase II at 505 Mission Rock St.
    const phaseRow = (id: string, address: string) =>
      cityRow({ project_id: id, block: '8711', lot: '029B', plannning_approval_address: address });
    it('keeps two records on one lot and status with different addresses', () => {
      const { records } = build({
        cityPipeline: [
          phaseRow('PI', '506 China Basin Street'),
          phaseRow('PII', '505 Mission Rock Street')
        ]
      });
      expect(records.map((r) => r.id)).toEqual(['AFF:PI', 'AFF:PII']);
    });
    it('fails on two records on one lot and status at one address, or where either has none', () => {
      expect(() =>
        build({
          cityPipeline: [
            phaseRow('PI', '506 China Basin Street'),
            phaseRow('PII', '506 China Basin St')
          ]
        })
      ).toThrow(/AFF:PI and AFF:PII share a lot, the status preConstruction and the address/);
      expect(() =>
        build({
          cityPipeline: [phaseRow('PI', '506 China Basin Street'), phaseRow('PII', '')]
        })
      ).toThrow(
        /AFF:PI and AFF:PII share a lot and the status preConstruction, and one has no address/
      );
    });

    it('needs no award day on a rehabilitation record not yet in construction (1998-013)', () => {
      // Golden Gate's shape: a pre-construction rehabilitation, its entry under the reports'
      // Rehabilitation heading, its 4% award the workbook's, with no day on record.
      const { records } = build({
        cityPipeline: [
          cityRow({
            project_id: '1998-013',
            project_name: 'Golden Gate Apartments',
            project_type: 'Rehabilitation'
          })
        ],
        stateWorkbook: workbook(
          wb({
            application: 'CA-2019-913',
            construction: 'Acquisition and Rehabilitation',
            parcel: '3580-018'
          })
        ),
        mohcdReports: mohcdFile([
          entry({
            project: 'Golden Gate Apartments',
            status: 'REHABILITATION',
            stage: 'preConstruction',
            applications: [bond()]
          })
        ])
      });
      const r = byId(records, 'AFF:1998-013');
      expect(r).toMatchObject({ newConstruction: false, status: 'preConstruction' });
      expect(r.applications).toContainEqual(
        expect.objectContaining({ programme: 'federal-tax-credits', outcome: 'awarded', day: null })
      );
    });

    const twoHolders = [
      project({ id: 'BP:202207289451', parcelIds: ['3580018'], units: 128 }),
      project({ id: 'BP:202207289452', parcelIds: ['3580018'], units: 60 })
    ];
    it('stops on a lot several projects hold with no link, naming them', () => {
      expect(() => build({ cityPipeline: [cityRow({})], projects: twoHolders })).toThrow(
        /AFF:P1: its lots are held by BP:202207289451 and BP:202207289452; add a link to decide/
      );
    });
    it("takes the link's project among several holders (Balboa Building E)", () => {
      const { records } = build({
        cityPipeline: [cityRow({})],
        projects: twoHolders,
        links: {
          schema: 1,
          links: [{ a: 'AFF:P1', b: 'project:BP:202207289451', reason: '128 homes' }]
        }
      });
      expect(byId(records, 'AFF:P1').inFlightId).toBe('BP:202207289451');
    });
    it('keeps the one holder of a lot over a link naming another project', () => {
      const { records } = build({
        cityPipeline: [cityRow({})],
        projects: [twoHolders[0], project({ id: 'PRJ:9', parcelIds: ['9999001'] })],
        links: { schema: 1, links: [{ a: 'AFF:P1', b: 'project:PRJ:9', reason: 'r' }] }
      });
      const r = byId(records, 'AFF:P1');
      expect(r.inFlightId).toBe('BP:202207289451');
      expect(r.quality).toContain(
        'lot held by BP:202207289451; the link to PRJ:9 does not override it'
      );
    });
    it('takes the linked holder where it is not the first', () => {
      for (const [holders, linked] of [
        [twoHolders, 'BP:202207289452'],
        [[twoHolders[1], twoHolders[0]], 'BP:202207289451']
      ] as const) {
        const { records } = build({
          cityPipeline: [cityRow({})],
          projects: [...holders],
          links: { schema: 1, links: [{ a: 'AFF:P1', b: `project:${linked}`, reason: 'r' }] }
        });
        expect(byId(records, 'AFF:P1').inFlightId).toBe(linked);
      }
    });
    it('stops where links name two holders of the lot, naming both', () => {
      expect(() =>
        build({
          cityPipeline: [cityRow({})],
          projects: twoHolders,
          links: {
            schema: 1,
            links: [
              { a: 'AFF:P1', b: 'project:BP:202207289451', reason: 'r' },
              { a: 'AFF:P1', b: 'project:BP:202207289452', reason: 'r' }
            ]
          }
        })
      ).toThrow(
        /AFF:P1: links name both BP:202207289451 and BP:202207289452, which hold its lots; keep one/
      );
    });
  });

  describe('a link to none, and the joined homes (ruling project-records-18)', () => {
    // Block 48: two permits at 969 Oakdale, 15 and 11 homes, on the record's one lot.
    const permits = [
      project({ id: 'BP:969-1', parcelIds: ['3580018'], units: 15 }),
      project({ id: 'BP:969-2', parcelIds: ['3580018'], units: 11 })
    ];
    const none = {
      schema: 1,
      links: [{ a: 'AFF:P1', b: 'project:none', reason: 'neither permit' }]
    };
    it('gives a record a link names to none no inFlightId, whatever holds its lot', () => {
      const r = byId(
        build({
          cityPipeline: [cityRow({ total_project_units: '74' })],
          projects: permits,
          links: none
        }).records,
        'AFF:P1'
      );
      expect(r.inFlightId).toBeNull();
      const one = byId(
        build({ cityPipeline: [cityRow({})], projects: [permits[0]], links: none }).records,
        'AFF:P1'
      );
      expect(one.inFlightId).toBeNull();
    });
    it('leaves the holds-its-lot check to the merge, which resolves the lots', () => {
      // The City list's lot may be retired: only the merge resolves it through lineage.
      const r = byId(build({ cityPipeline: [cityRow({})], links: none }).records, 'AFF:P1');
      expect(r.inFlightId).toBeNull();
    });
    it('fails on a record linked both to none and to a project, naming both links', () => {
      expect(() =>
        build({
          cityPipeline: [cityRow({})],
          projects: permits,
          links: {
            schema: 1,
            links: [
              { a: 'AFF:P1', b: 'project:none', reason: 'neither permit' },
              { a: 'AFF:P1', b: 'project:BP:969-1', reason: 'the first permit' }
            ]
          }
        })
      ).toThrow(/AFF:P1: links name it none of the projects on its lot and BP:969-1/);
    });

    it("lists each joined record's homes beside its project's", () => {
      const { report } = build({
        cityPipeline: [
          cityRow({ total_project_units: '40' }),
          cityRow({ project_id: 'P2', lot: '19', plannning_approval_address: '2 Main St' })
        ],
        projects: [project({ id: 'PRJ:1', parcelIds: ['3580018'], units: 38 })]
      });
      expect(report.joinedHomes).toEqual([
        { record: 'AFF:P1', homes: 40, project: 'PRJ:1', projectHomes: 38 }
      ]);
    });
  });

  describe('a part: link (ruling project-records-19)', () => {
    const filing = project({ id: 'PRJ:2019-021884PRJ', parcelIds: ['3580018'], units: 513 });
    it('gives a record that is one building of a larger filing no inFlightId', () => {
      const r = byId(
        build({
          cityPipeline: [cityRow({ total_project_units: '99' })],
          projects: [filing],
          links: {
            schema: 1,
            links: [{ a: 'AFF:P1', b: 'part:PRJ:2019-021884PRJ', reason: '99 of 513' }]
          }
        }).records,
        'AFF:P1'
      );
      expect(r.inFlightId).toBeNull();
    });
    it('fails on a record with two link forms, naming both', () => {
      for (const other of ['project:none', 'project:PRJ:2019-021884PRJ', 'part:PRJ:OTHER']) {
        expect(() =>
          build({
            cityPipeline: [cityRow({})],
            projects: [filing, project({ id: 'PRJ:OTHER', parcelIds: ['9999001'] })],
            links: {
              schema: 1,
              links: [
                { a: 'AFF:P1', b: 'part:PRJ:2019-021884PRJ', reason: 'r' },
                { a: 'AFF:P1', b: other, reason: 'r' }
              ]
            }
          })
        ).toThrow(/AFF:P1: links decide its project twice: .*part:PRJ:2019-021884PRJ/);
      }
    });
  });

  it('marks nothing for an operating subsidy: no City capital, no lease, own (53 Colton)', () => {
    const { records } = build({
      cityPipeline: [cityRow({})],
      staffReports: staffFile([
        staff({
          application: 'CA-19-901',
          permanent: [
            { name: 'Tax credit equity', dollars: 1000, note: null },
            {
              name: 'Operating Income',
              dollars: 500,
              note: 'Local Operating Subsidy Program, 96 homes'
            }
          ]
        })
      ])
    });
    const r = byId(records, 'AFF:P1');
    expect(r).toMatchObject({ cityCapital: false, origin: 'own' });
    expect(r.quality.some((q) => q.includes('lease'))).toBe(false);
  });

  describe('two City rows that are one building (ruling project-records-20)', () => {
    // Transbay Block 4W: 2016-133 and 2025-001, each pre-construction, 314 homes, no lot or address.
    const row = (id: string, name: string, o: Record<string, string> = {}) =>
      cityRow({
        project_id: id,
        project_name: name,
        total_project_units: '314',
        block: '',
        lot: '',
        plannning_approval_address: '',
        ...o
      });
    const rows = (o: Record<string, string> = {}) => [
      row('2016-133', 'Transbay Block 4W (Family)'),
      row('2025-001', 'Transbay Block 4W', o)
    ];
    const oneBuilding = (a = 'AFF:2016-133', b = 'AFF:2025-001') => ({
      schema: 1,
      links: [{ a, b, reason: 'one building, listed twice' }]
    });
    it('makes the two rows one record: the first stands and the second row joins it', () => {
      const { records, report } = build({
        cityPipeline: rows(),
        mohcdReports: mohcdFile([
          entry({ project: 'Transbay Block 4W', address: null, homes: 314 })
        ]),
        links: oneBuilding()
      });
      expect(records.map((r) => r.id)).toEqual(['AFF:2016-133']);
      expect(byId(records, 'AFF:2016-133').sources).toContainEqual({
        dataset: 'mohcd-reports',
        id: 'A p. 1: Transbay Block 4W'
      });
      expect(report.rowsSetAside).toEqual({
        rows: [{ record: 'AFF:2025-001', standing: 'AFF:2016-133', homes: 314 }],
        buildings: 1,
        homes: 314
      });
      // The list's own counts stay as printed.
      expect(report.cityList).toMatchObject({ rows: 2, projects: 2, homes: 628 });
    });
    it('refuses a link between rows of different homes or status, naming the link', () => {
      expect(() =>
        build({ cityPipeline: rows({ total_project_units: '300' }), links: oneBuilding() })
      ).toThrow(
        /link AFF:2016-133 and AFF:2025-001: the two City rows differ in homes \(314 and 300\)/
      );
      expect(() =>
        build({ cityPipeline: rows({ project_status: 'Construction' }), links: oneBuilding() })
      ).toThrow(/link AFF:2016-133 and AFF:2025-001: the two City rows differ in status/);
    });
    it('refuses a link between AFF: ids that names no row of the list', () => {
      expect(() =>
        build({ cityPipeline: rows(), links: oneBuilding('AFF:2016-133', 'AFF:2099-999') })
      ).toThrow(
        /link AFF:2016-133 and AFF:2099-999: AFF:2099-999 is no row of the City pipeline list/
      );
    });
  });

  describe("the State's bond and credit rounds as applications (ruling closing-13)", () => {
    const R1 = day('2021-04-28');
    const R2 = day('2021-08-11');
    const R3 = day('2022-01-26');
    type Row = { application: string; name: string; homes: number | null; awarded: boolean | null };
    const round = (id: string, awarded: number, sanFrancisco: Row[]) => ({
      id,
      awarded,
      sanFrancisco,
      source: { label: 'list', url: 'https://example.invalid', retrieved: '2026-11-29' }
    });
    const rounds = (...rs: ReturnType<typeof round>[]) => ({
      schema: 1,
      programmes: [
        { id: 'federal-tax-credits', pool: 'federal-tax-credits', rounds: rs },
        // Another programme's rows are never read; nor is anything else of the file checked.
        {
          id: 'state-ahsc',
          pool: 'state-ahsc',
          caps: 'not checked',
          rounds: [round('state-ahsc-2021-r1', R1, [row('CA-21-760', false)])]
        }
      ],
      cityCalls: 'not checked'
    });
    const row = (application: string, awarded: boolean | null, name = 'Printed name'): Row => ({
      application,
      name,
      homes: 40,
      awarded
    });
    const bondApps = (r: AffordableRecord) =>
      r.applications.filter((a) => a.programme === 'federal-tax-credits');
    const city = () => [cityRow({ project_status: 'Construction' })];
    const wb760 = () => workbook(wb({ application: 'CA-2021-760', parcel: '3580-018' }));

    it('merges an awarded row with the workbook application of its number, taking its round and day', () => {
      const { records } = build({
        cityPipeline: city(),
        stateWorkbook: wb760(),
        stateRounds: rounds(round('federal-tax-credits-2021-r2', R2, [row('CA-21-760', true)]))
      });
      expect(bondApps(byId(records, 'AFF:P1'))).toEqual([
        {
          programme: 'federal-tax-credits',
          round: 'federal-tax-credits-2021-r2',
          outcome: 'awarded',
          dollars: null,
          day: R2
        }
      ]);
    });

    it("adds a lost row by a state: link, dated its round's award day, and counts the loss", () => {
      const { records, report } = build({
        cityPipeline: city(),
        stateWorkbook: wb760(),
        stateRounds: rounds(
          round('federal-tax-credits-2021-r1', R1, [row('CA-21-514', false, '78 Haight Street')]),
          round('federal-tax-credits-2021-r2', R2, [row('CA-21-760', true)])
        ),
        links: {
          schema: 1,
          links: [{ a: 'AFF:P1', b: 'state:CA-21-514', reason: 'same building' }]
        }
      });
      expect(bondApps(byId(records, 'AFF:P1'))).toContainEqual({
        programme: 'federal-tax-credits',
        round: 'federal-tax-credits-2021-r1',
        outcome: 'notAwarded',
        dollars: null,
        day: R1
      });
      expect(report.lostBeforeAward).toEqual([0, 1]);
      expect(report.roundRowsUnjoined).toEqual([]);
    });

    it('counts and names a row that joins no record, and fails nothing', () => {
      const { records, report } = build({
        cityPipeline: city(),
        stateRounds: rounds(
          round('federal-tax-credits-2021-r1', R1, [row('CA-21-514', false, '78 Haight Street')])
        )
      });
      expect(bondApps(byId(records, 'AFF:P1'))).toEqual([]);
      expect(report.roundRowsUnjoined).toEqual([
        {
          application: 'CA-21-514',
          name: '78 Haight Street',
          round: 'federal-tax-credits-2021-r1',
          outcome: 'notAwarded'
        }
      ]);
    });

    it('gives a row of a round whose list is not held an unknown outcome, which is no loss', () => {
      const { records, report } = build({
        cityPipeline: city(),
        stateWorkbook: wb760(),
        stateRounds: rounds(
          round('federal-tax-credits-2021-r1', R1, [row('CA-21-514', null)]),
          round('federal-tax-credits-2021-r2', R2, [row('CA-21-760', true)])
        ),
        links: { schema: 1, links: [{ a: 'AFF:P1', b: 'state:CA-21-514', reason: 'r' }] }
      });
      expect(bondApps(byId(records, 'AFF:P1'))).toContainEqual(
        expect.objectContaining({
          round: 'federal-tax-credits-2021-r1',
          outcome: 'unknown',
          day: R1
        })
      );
      expect(report.lostBeforeAward).toEqual([1]);
    });

    it('counts a record that lost two rounds and won the third under two, not a first try', () => {
      const { records, report } = build({
        cityPipeline: city(),
        stateWorkbook: workbook(wb({ application: 'CA-2022-301', parcel: '3580-018' })),
        stateRounds: rounds(
          round('federal-tax-credits-2021-r1', R1, [row('CA-21-514', false)]),
          round('federal-tax-credits-2021-r2', R2, [row('CA-21-640', false)]),
          round('federal-tax-credits-2022-r1', R3, [row('CA-22-301', true)])
        ),
        links: {
          schema: 1,
          links: [
            { a: 'AFF:P1', b: 'state:CA-21-514', reason: 'r' },
            { a: 'AFF:P1', b: 'state:CA-21-640', reason: 'r' }
          ]
        }
      });
      expect(report.lostBeforeAward).toEqual([0, 0, 1]);
      const award = bondAwards(records, ctx.asOf).find((b) => b.record.id === 'AFF:P1');
      expect(award?.firstTry).toBe(false);
      // Control: the award alone is a first try.
      const alone = build({
        cityPipeline: city(),
        stateWorkbook: workbook(wb({ application: 'CA-2022-301', parcel: '3580-018' })),
        stateRounds: rounds(round('federal-tax-credits-2022-r1', R3, [row('CA-22-301', true)]))
      });
      expect(
        bondAwards(alone.records, ctx.asOf).find((b) => b.record.id === 'AFF:P1')?.firstTry
      ).toBe(true);
    });

    const staffR1 = (o: Partial<StaffReportEntry> = {}) =>
      staff({
        application: 'CA-21-760',
        meeting: '2021-05-12',
        round: 1,
        roundPrinted: '2021 Round 1',
        roundSource: { file: 'state/cdlac-2021-r1.pdf', page: 2, day: '2021-04-28' },
        ...o
      });
    it("keeps a staff report's round over the list's, one application with no throw", () => {
      const { records } = build({
        cityPipeline: city(),
        stateWorkbook: wb760(),
        staffReports: staffFile([staffR1()]),
        stateRounds: rounds(round('federal-tax-credits-2021-r2', R2, [row('CA-21-760', true)]))
      });
      expect(bondApps(byId(records, 'AFF:P1'))).toEqual([
        {
          programme: 'federal-tax-credits',
          round: 'federal-tax-credits-2021-r1',
          outcome: 'awarded',
          dollars: null,
          day: day('2021-05-12')
        }
      ]);
    });

    it("merges a row with a staff report's application of its number though no workbook row holds it", () => {
      const { records } = build({
        cityPipeline: city(),
        staffReports: staffFile([staffR1()]),
        stateRounds: rounds(round('federal-tax-credits-2021-r2', R2, [row('CA-21-760', true)]))
      });
      expect(bondApps(byId(records, 'AFF:P1'))).toEqual([
        expect.objectContaining({ round: 'federal-tax-credits-2021-r1', outcome: 'awarded' })
      ]);
      // A staff report of a year with no numbered round takes the row's round.
      const r0 = build({
        cityPipeline: city(),
        staffReports: staffFile([staff({ application: 'CA-19-901', meeting: '2019-06-12' })]),
        stateRounds: rounds(
          round('federal-tax-credits-2019-r1', day('2019-06-12'), [row('CA-19-901', true)])
        )
      });
      expect(bondApps(byId(r0.records, 'AFF:P1'))).toEqual([
        expect.objectContaining({ round: 'federal-tax-credits-2019-r1', outcome: 'awarded' })
      ]);
    });

    it('fails on a state: link naming two records, naming the link', () => {
      expect(() =>
        build({
          cityPipeline: [
            ...city(),
            cityRow({ project_id: 'P2', lot: '19', plannning_approval_address: '2 Main St' })
          ],
          stateRounds: rounds(round('federal-tax-credits-2021-r1', R1, [row('CA-21-514', false)])),
          links: {
            schema: 1,
            links: [
              { a: 'AFF:P1', b: 'state:CA-21-514', reason: 'r' },
              { a: 'AFF:P2', b: 'state:CA-21-514', reason: 'r' }
            ]
          }
        })
      ).toThrow(/state:CA-21-514 is linked to AFF:P1 and AFF:P2; keep one/);
    });

    it('reads only the federal credits programme: another programme of the same number joins nothing', () => {
      const { records } = build({
        cityPipeline: city(),
        stateWorkbook: wb760(),
        stateRounds: rounds()
      });
      expect(byId(records, 'AFF:P1').applications.map((a) => a.programme)).toEqual([
        'federal-tax-credits'
      ]);
      expect(bondApps(byId(records, 'AFF:P1'))[0].round).toBe('federal-tax-credits-2021-r0');
    });

    it('is as it was with no rounds file given', () => {
      const { records, report } = build({ cityPipeline: city(), stateWorkbook: wb760() });
      expect(bondApps(byId(records, 'AFF:P1'))[0].round).toBe('federal-tax-credits-2021-r0');
      expect(report.roundRowsUnjoined).toEqual([]);
    });
  });
});
