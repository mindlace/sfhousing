import { describe, expect, it } from 'vitest';
import type { ParcelId } from '../../../src/lib/data/parcel';
import type { InFlightProject } from '../../../src/lib/timelapse/projects';
import type { AffordableModel, Day } from '../../../src/lib/timelapse/types';
import type * as Rounds from '../../enrichment/rounds-schema';
import { buildAffordableRecords } from '../../lib/affordable-records/build';
import type * as Rec from '../../lib/affordable-records/types';
import { fitAffordable } from '../../lib/fzp-cal/affordable-fit';
import type { Spell } from '../../lib/fzp-cal/types';
import type { RawRow } from '../../project-records/types';
import { miniAffordableRecords, miniRoundsFile } from '../fixtures/affordable-mini';

type Equals<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Assert<T extends true> = T;

// Rows restated literally from the contracts design (R1, R2, C1).
type RowLoanKind =
  'acquisition' | 'predevelopment' | 'preliminaryGap' | 'finalGap' | 'additionalGap';

interface RowRecordedApplication {
  programme: string;
  round: string;
  outcome: 'awarded' | 'notAwarded' | 'unknown';
  dollars: number | null;
  day: Day | null;
}

interface RowAffordableRecord {
  id: string;
  name: string;
  lots: ParcelId[];
  homes: number;
  newConstruction: boolean;
  site: string | null;
  procurement: string | null;
  origin: 'call' | 'site' | 'own' | null;
  cityCapital: boolean | null;
  sponsor: string | null;
  status: 'preConstruction' | 'construction' | 'complete';
  days: {
    acquired: Day | null;
    entitled: Day | null;
    permitIssued: Day | null;
    constructionStart: Day | null;
    placedInService: Day | null;
  };
  loans: { kind: RowLoanKind; day: Day; dollars: number }[];
  applications: RowRecordedApplication[];
  inFlightId: string | null;
  sources: { dataset: string; id: string }[];
  quality: string[];
}

interface RowBuildCtx {
  asOf: Day;
  listDay: Day;
  fixture: boolean;
}

interface RowAffordableRaw {
  cityPipeline: RawRow[];
  cityPortfolio: RawRow[];
  stateWorkbook: string;
  mohcdReports: unknown;
  staffReports: unknown;
  links: unknown;
  stateRounds?: unknown;
  projects: InFlightProject[];
}

interface RowAffordableRecordsReport {
  cityList: {
    rows: number;
    projects: number;
    homes: number;
    withLot: number;
    multiPhaseRows: number;
    multiPhaseSites: number;
  };
  byOrigin: { call: number; site: number; own: number; notStated: number };
  byProcurement: Record<string, number>;
  noCityCapital: { records: number; homes: number; own: number };
  loansKept: number;
  noLot: { records: number; homes: number };
  notFound: { mohcdReports: string[]; staffReports: string[] };
  lostBeforeAward: number[];
  phaseRecords: number;
  workbookBefore2018: number;
  workbookNoConstruction: string[];
  mohcdLeftOut: {
    rehabilitation: { entries: number; projects: string[] };
    infrastructure: { entries: number; projects: string[] };
    neitherList: { entries: number; projects: string[] };
  };
  joinedByName: { id: string; name: string; reportHomes: number[]; listHomes: number | null }[];
  staffReportsLeftOut: { application: string; project: string }[];
  listDay: Day;
  afterListDay: number;
  noStartDay: { records: number; homes: number };
  plannedApplications: { record: string; report: string; page: number; printed: string }[];
  joinedHomes: { record: string; homes: number; project: string; projectHomes: number }[];
  roundRowsUnjoined: {
    application: string;
    name: string;
    round: string;
    outcome: 'awarded' | 'notAwarded' | 'unknown';
  }[];
  rowsSetAside: {
    rows: { record: string; standing: string; homes: number }[];
    buildings: number;
    homes: number;
  };
}

type RowBuildAffordableRecords = (
  raw: RowAffordableRaw,
  ctx: RowBuildCtx
) => { records: RowAffordableRecord[]; report: RowAffordableRecordsReport };

interface RowRoundRecord {
  id: string;
  applicationsDue: Day | null;
  awarded: Day;
  statewide: { applications: number; awards: number } | null;
  sanFrancisco: {
    application: string;
    name: string;
    homes: number | null;
    awarded: boolean | null;
  }[];
  source: { label: string; url: string; retrieved: string };
}

interface RowProgrammeRecord {
  id: string;
  label: string;
  pool: string;
  rounds: RowRoundRecord[];
  caps: { from: Day; dollars: number | null; source: { label: string; url: string } }[];
  startWithin: { days: number; extension: number; source: { label: string; url: string } } | null;
  rulesFrom: string;
  rides: { on: string; how: 'with' | 'behind' } | null;
}

interface RowCityCallRecord {
  id: string;
  issued: Day;
  dollars: number | null;
  perHomeCap: number | null;
  minHomes: number | null;
  maxHomes: number | null;
  sites: { name: string; record: string | null; acquisitionDollars: number | null }[];
  source: { label: string; url: string; retrieved: string };
}

interface RowRoundsFile {
  schema: 1;
  programmes: RowProgrammeRecord[];
  cityCalls: RowCityCallRecord[];
  settings: { id: string; label: string; line: string; source: { label: string; url: string } }[];
}

type RowFitAffordable = (
  records: RowAffordableRecord[],
  spells: Spell[],
  rounds: RowRoundsFile,
  ctx: { asOf: Day; fixture: boolean }
) => AffordableModel;

type _Checks = [
  Assert<Equals<Rec.LoanKind, RowLoanKind>>,
  Assert<Equals<Rec.RecordedApplication, RowRecordedApplication>>,
  Assert<Equals<Rec.AffordableRecord, RowAffordableRecord>>,
  Assert<Equals<Rec.BuildCtx, RowBuildCtx>>,
  Assert<Equals<Rec.AffordableRaw, RowAffordableRaw>>,
  Assert<Equals<Rec.AffordableRecordsReport, RowAffordableRecordsReport>>,
  Assert<Equals<typeof buildAffordableRecords, RowBuildAffordableRecords>>,
  Assert<Equals<Rounds.RoundRecord, RowRoundRecord>>,
  Assert<Equals<Rounds.ProgrammeRecord, RowProgrammeRecord>>,
  Assert<Equals<Rounds.CityCallRecord, RowCityCallRecord>>,
  Assert<Equals<Rounds.RoundsFile, RowRoundsFile>>,
  Assert<Equals<typeof fitAffordable, RowFitAffordable>>
];

describe('affordable contracts', () => {
  it('the mini rounds file holds five programmes, two riders and one City call', () => {
    const file = miniRoundsFile();
    expect(file.programmes.map((p) => p.pool)).toEqual([
      'federal-tax-credits',
      'state-ahsc',
      'state-prop-1-2026',
      'state-tax-credits',
      'state-mhp-general-fund-2026'
    ]);
    for (const p of file.programmes) {
      expect(p.id).toBe(p.pool);
      for (const r of p.rounds) {
        expect(r.id).toMatch(/^[a-z0-9-]+-\d{4}-r\d+$/);
        expect(r.id.startsWith(p.id)).toBe(true);
      }
    }
    const by = (id: string) => file.programmes.find((p) => p.id === id)!;
    expect(by('state-tax-credits').rides).toEqual({ on: 'federal-tax-credits', how: 'with' });
    expect(by('state-tax-credits').rounds).toEqual([]);
    expect(by('state-mhp-general-fund-2026').rides).toEqual({
      on: 'state-prop-1-2026',
      how: 'behind'
    });
    expect(by('state-mhp-general-fund-2026').rounds).toEqual([]);
    expect(file.cityCalls).toHaveLength(1);
    expect(file.schema).toBe(1);
    expect(file.settings.map((s) => s.id)).toEqual(['today-holds', 'crunch-2021']);
  });

  it('the six mini records cover each case', () => {
    const records = miniAffordableRecords();
    const file = miniRoundsFile();
    expect(records).toHaveLength(6);
    const origins = records.map((r) => r.origin);
    expect(origins).toEqual(expect.arrayContaining(['call', 'site', 'own']));
    expect(records.filter((r) => r.status === 'construction')).toHaveLength(1);
    const complete = records.filter((r) => r.status === 'complete');
    expect(complete).toHaveLength(1);
    expect(Object.values(complete[0].days).every((d) => d !== null)).toBe(true);
    expect(records.filter((r) => r.lots.length === 0)).toHaveLength(1);
    for (const r of records) {
      expect(r.id.startsWith('AFF:')).toBe(true);
      for (const a of r.applications) {
        const prog = file.programmes.find((p) => p.pool === a.programme);
        expect(prog).toBeDefined();
        expect(prog!.rounds.some((x) => x.id === a.round)).toBe(true);
      }
    }
  });

  it('the mini records and rounds agree on days', () => {
    const records = miniAffordableRecords();
    const file = miniRoundsFile();
    const yearOf = (day: number) => new Date(day * 86400000).getUTCFullYear();
    const rounds = file.programmes.flatMap((p) => p.rounds.map((r) => ({ programme: p.id, ...r })));
    for (const r of rounds) {
      expect(r.id, r.id).toBe(`${r.programme}-${yearOf(r.awarded)}-r${r.id.split('-r').pop()}`);
    }
    for (const rec of records) {
      for (const a of rec.applications) {
        const round = rounds.find((x) => x.id === a.round)!;
        if (a.day !== null) expect(a.day, `${rec.id} ${a.round}`).toBe(round.awarded);
        const start = rec.days.constructionStart;
        if (a.outcome === 'awarded' && start !== null) {
          expect(start, `${rec.id} starts before its award`).toBeGreaterThanOrEqual(a.day!);
        }
      }
    }
    const call = file.cityCalls[0];
    for (const site of call.sites) {
      const rec = records.find((r) => r.id === site.record)!;
      expect(rec.origin).toBe('call');
      expect(rec.days.acquired!).toBeGreaterThanOrEqual(call.issued);
    }
    for (const p of file.programmes) {
      const host = p.rides ? file.programmes.find((h) => h.id === p.rides!.on)! : p;
      expect(
        host.rounds.map((r) => r.id),
        p.id
      ).toContain(p.rulesFrom);
    }
  });
});
