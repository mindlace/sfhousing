// The calibration's assembly writes the affordable model and the rounds (C1, C2) and merges K1's
// new fields into the funding record. The records' builder is mocked: its raw sources reach
// calibrate in a later task.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { ScenarioParcels } from '../../../src/lib/data/scenario-codec';
import { parseCalibration } from '../../../src/lib/timelapse/model';
import { parseRoundsFile, type RoundsFile } from '../../enrichment/rounds-schema';
import { buildAffordableRecords } from '../../lib/affordable-records/build';
import type {
  AffordableRaw,
  AffordableRecord,
  AffordableRecordsReport
} from '../../lib/affordable-records/types';
import { calibrate, type CalInput } from '../../lib/fzp-cal/calibrate';
import type { LockEntry } from '../../lib/lock';
import { FIXTURE_CAL } from '../../lib/fzp-cal/config';
import { cityListDay } from '../../lib/affordable-records/read';
import { fixtureRecord } from '../../lib/fzp-cal/ctcac';
import { ACCEPTED, ROUNDS_JSON } from '../../lib/fzp-cal/rounds';
import { readParcelsBin } from '../../steps/scenario';
import { sameRuns } from '../../steps/calibration';
import { miniAffordableRecords } from '../fixtures/affordable-mini';
import { AS_OF, FIXTURE_BIN, MOHCD_DAY, miniCalInput } from './mini-cal-input';

vi.mock('../../lib/affordable-records/build', () => ({ buildAffordableRecords: vi.fn() }));

const EMPTY_RAW: AffordableRaw = {
  cityPipeline: [],
  cityPortfolio: [],
  stateWorkbook: '',
  mohcdReports: null,
  staffReports: null,
  links: null,
  projects: []
};

const EMPTY_REPORT: AffordableRecordsReport = {
  listDay: 0,
  afterListDay: 0,
  noStartDay: { records: 0, homes: 0 },
  cityList: { rows: 0, projects: 0, homes: 0, withLot: 0, multiPhaseRows: 0, multiPhaseSites: 0 },
  byOrigin: { call: 0, site: 0, own: 0, notStated: 0 },
  byProcurement: {},
  noCityCapital: { records: 0, homes: 0, own: 0 },
  loansKept: 0,
  noLot: { records: 0, homes: 0 },
  notFound: { mohcdReports: [], staffReports: [] },
  lostBeforeAward: [],
  phaseRecords: 0,
  workbookBefore2018: 0,
  workbookNoConstruction: [],
  mohcdLeftOut: {
    rehabilitation: { entries: 0, projects: [] },
    infrastructure: { entries: 0, projects: [] },
    neitherList: { entries: 0, projects: [] }
  },
  joinedByName: [],
  staffReportsLeftOut: [],
  plannedApplications: [],
  joinedHomes: [],
  roundRowsUnjoined: [],
  rowsSetAside: { rows: [], buildings: 0, homes: 0 }
};

/** The mini records with record 4's gap loan a final gap loan in the five years to AS_OF. */
function wiringRecords(): AffordableRecord[] {
  return miniAffordableRecords().map((r) =>
    r.id === 'AFF:F-4'
      ? { ...r, loans: [{ kind: 'finalGap' as const, day: AS_OF - 400, dollars: 9_000_000 }] }
      : r
  );
}

/** The fixture rounds file with its first City call's first site naming record 1. */
function wiringRounds(): RoundsFile {
  const file = parseRoundsFile(JSON.parse(readFileSync(ROUNDS_JSON.fixture, 'utf8')), 'fixture');
  const [call, ...calls] = file.cityCalls;
  const [site, ...sites] = call.sites;
  return {
    ...file,
    cityCalls: [{ ...call, sites: [{ ...site, record: 'AFF:F-1' }, ...sites] }, ...calls]
  };
}

function listEntry(id: string, iso: string): LockEntry {
  return {
    id,
    upstreamVersion: iso,
    retrievedAt: '2026-11-30T00:00:00Z'
  } as unknown as LockEntry;
}

const fixtureCsv = readFileSync(
  join(import.meta.dirname, '../fixtures/mini/enrichment/ctcac-sf-awards.csv'),
  'utf8'
);

/** The earlier of two City lists last changed on different days. */
const LIST_DAY = cityListDay({
  sources: [
    listEntry('datasf-mohcd-pipeline', '2026-06-10'),
    listEntry('datasf-mohcd-portfolio', '2026-05-20')
  ]
});

let parcels: ScenarioParcels;
let withAffordable: CalInput;

beforeAll(() => {
  vi.mocked(buildAffordableRecords).mockImplementation(() => ({
    records: wiringRecords(),
    report: EMPTY_REPORT
  }));
  parcels = readParcelsBin(FIXTURE_BIN);
  withAffordable = {
    ...miniCalInput(parcels),
    affordableRaw: EMPTY_RAW,
    listDay: LIST_DAY,
    rounds: { file: wiringRounds(), ctcac: fixtureCsv, accepted: ACCEPTED.fixture }
  };
});

describe('calibrate with the affordable records and the rounds file', () => {
  it('writes affordable and rounds together, last, and the calibration parses', async () => {
    const out = await calibrate(withAffordable, FIXTURE_CAL);
    expect(Object.keys(JSON.parse(out.json)).slice(-2)).toEqual(['affordable', 'rounds']);
    const c = parseCalibration(JSON.parse(out.json));
    expect(c.affordable!.call.minHomes).toBe(60);
    expect(c.rounds!.programmes.map((p) => p.pool)).toContain('federal-tax-credits');
  });

  it('the assembled calibration parses, has affordable and rounds, and has no affordableRoutes', async () => {
    const out = await calibrate(withAffordable, FIXTURE_CAL);
    const c = parseCalibration(JSON.parse(out.json));
    expect(c.affordable).toBeDefined();
    expect(c.rounds).toBeDefined();
    expect('affordableRoutes' in c).toBe(false);
    expect(out.reportMd).not.toContain('affordableRoutes');
    expect(out.warnings.some((w) => w.startsWith('affordableRoutes:'))).toBe(false);
  });

  it('gives the records builder the dataset date, the earlier City list day and the fixture flag', async () => {
    vi.mocked(buildAffordableRecords).mockClear();
    await calibrate(withAffordable, FIXTURE_CAL);
    expect(vi.mocked(buildAffordableRecords).mock.calls).toEqual([
      [EMPTY_RAW, { asOf: AS_OF, listDay: LIST_DAY, fixture: true }]
    ]);
  });

  it('writes neither without the records and the rounds file', async () => {
    const out = await calibrate(miniCalInput(parcels), FIXTURE_CAL);
    expect('affordable' in out.calibration || 'rounds' in out.calibration).toBe(false);
  });

  it('throws when one comes without the other', async () => {
    await expect(calibrate({ ...withAffordable, rounds: undefined }, FIXTURE_CAL)).rejects.toThrow(
      /together/
    );
    await expect(
      calibrate({ ...withAffordable, affordableRaw: undefined }, FIXTURE_CAL)
    ).rejects.toThrow(/together/);
  });

  it("merges K1's fields into a new record beside the fixture's", async () => {
    const record = fixtureRecord(MOHCD_DAY);
    const out = await calibrate({ ...withAffordable, datasetVersion: 'fixture-0' }, FIXTURE_CAL);
    const r = out.calibration.baselineFunding!.check.record!;
    expect(r.federalHomesPerYear).toBe(25);
    expect(r.awardedHomesPerYear).toBeDefined();
    expect(r.provenance.length).toBeGreaterThan(record.provenance.length);
  });

  it('two runs are byte-identical', async () => {
    const [a, b] = [
      await calibrate(withAffordable, FIXTURE_CAL),
      await calibrate(withAffordable, FIXTURE_CAL)
    ];
    expect(sameRuns(a, b)).toEqual([]);
  });
});

/**
 * Two rehabilitation records on one site, each with a construction start: the first with a City
 * final gap loan in the five years to AS_OF and an awarded bond application of a round the
 * fixture's rounds file lacks (2024, a year the file covers), the second an awarded bond
 * application of a round the file holds, dated before its start. Both preConstruction calls.
 */
function rehabRecords(): AffordableRecord[] {
  const base = miniAffordableRecords()[0];
  const rehab = (n: number, patch: Partial<AffordableRecord>): AffordableRecord => ({
    ...base,
    id: `AFF:R-${n}`,
    name: `Rehab ${n}`,
    lots: [`R${n}/001`],
    homes: 70 + n,
    newConstruction: false,
    site: 'Rehab site',
    origin: 'call',
    status: 'preConstruction',
    ...patch
  });
  return [
    rehab(1, {
      days: {
        acquired: AS_OF - 2000,
        entitled: null,
        permitIssued: AS_OF - 600,
        constructionStart: AS_OF - 500,
        placedInService: null
      },
      loans: [
        { kind: 'finalGap', day: AS_OF - 300, dollars: 2_942_275 },
        { kind: 'predevelopment', day: AS_OF - 900, dollars: 500_000 },
        { kind: 'acquisition', day: AS_OF - 2000, dollars: 1_000_000 }
      ],
      applications: [
        {
          programme: 'federal-tax-credits',
          round: 'federal-tax-credits-2024-r1',
          outcome: 'awarded',
          dollars: 20_000_000,
          day: AS_OF - 700
        }
      ]
    }),
    rehab(2, {
      days: {
        acquired: AS_OF - 1500,
        entitled: null,
        permitIssued: AS_OF - 200,
        constructionStart: AS_OF - 100,
        placedInService: null
      },
      loans: [{ kind: 'finalGap', day: AS_OF - 250, dollars: 1_000_000 }],
      applications: [
        {
          programme: 'federal-tax-credits',
          round: 'federal-tax-credits-2023-r1',
          outcome: 'awarded',
          dollars: 20_000_000,
          day: 19450
        }
      ]
    })
  ];
}

describe('calibrate sets aside every record not new construction', () => {
  const rehabReport: AffordableRecordsReport = {
    ...EMPTY_REPORT,
    byOrigin: { call: 2, site: 0, own: 0, notStated: 0 }
  };
  let base: Awaited<ReturnType<typeof calibrate>>;
  let withRehab: Awaited<ReturnType<typeof calibrate>>;

  beforeAll(async () => {
    const input = { ...withAffordable, datasetVersion: 'fixture-0' };
    base = await calibrate(input, FIXTURE_CAL);
    vi.mocked(buildAffordableRecords).mockImplementationOnce(() => ({
      records: [...wiringRecords(), ...rehabRecords()],
      report: rehabReport
    }));
    withRehab = await calibrate(input, FIXTURE_CAL);
  });

  it('throws nothing and changes no value of the model, the site draw or the funding record', () => {
    expect(withRehab.calibration.affordable).toEqual(base.calibration.affordable);
    expect(withRehab.calibration.baselineFunding!.check.record).toEqual(
      base.calibration.baselineFunding!.check.record
    );
    expect(withRehab.affordableFit!.siteDrawLots).toEqual(base.affordableFit!.siteDrawLots);
    expect(withRehab.affordableFit!.record).toEqual(base.affordableFit!.record);
    expect(withRehab.json).toBe(base.json);
  });

  it('gives the fit and its report the new-construction records only', () => {
    expect(withRehab.affordableFit!.records.map((r) => r.id)).toEqual(
      base.affordableFit!.records.map((r) => r.id)
    );
    expect(withRehab.affordableFit!.records.every((r) => r.newConstruction)).toBe(true);
  });

  it('counts the records set aside, with their homes, in the fit’s section', () => {
    expect(withRehab.affordableFit!.setAside).toEqual({ records: 2, homes: 143 });
    expect(base.affordableFit!.setAside).toEqual({ records: 0, homes: 0 });
    expect(withRehab.reportMd).toContain('- records set aside, not new construction: 2, 143 homes');
  });

  it("keeps the records' own section on every record, from the builder's report", () => {
    expect(withRehab.affordableFit!.recordsReport).toBe(rehabReport);
    expect(withRehab.reportMd).toContain('Records by origin: call 2,');
  });
});
