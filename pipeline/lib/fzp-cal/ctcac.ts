// F1: the federal-backed homes record. The level and range come from the committed CTCAC
// transcription (pipeline/enrichment/ctcac-sf-awards.csv); the waiting stock is the MOHCD
// pipeline's 2023 snapshot and the Planning Department's December 2025 count.
import type { FundingFile, StateAwardRow } from '../../enrichment/funding-schema';
import type { FundingRecord, Provenance } from '../../../src/lib/timelapse/types';
import type { RawRow } from '../../project-records/types';
import {
  CTCAC_PROJECTS_URL,
  parseCtcacCsv,
  readCtcacHeader,
  type CtcacAward,
  type CtcacHeader
} from '../../sources/ctcac';
import type { CalInput } from './calibrate';
import { MOHCD_PROGRAM } from './funding';
import { datasf } from './provenance';
import { CalibrationError } from './types';

export { ctcacLockProblem } from '../../sources/ctcac';

/** The award years the record spans, inclusive. */
export const RECORD_YEARS: [number, number] = [2018, 2025];
export const FIXTURE_LABEL = 'Fixture (tier 4): ';

const NEW_CONSTRUCTION = 'New Construction';
const WORKBOOK_LABEL = 'CTCAC List of Projects, San Francisco sheet';

export interface FederalFigures {
  awards: number;
  homes: number;
  byYear: Record<number, number>;
  /** half up */
  homesPerYear: number;
  /** least and greatest mean of three consecutive years, unrounded */
  threeYearRange: [number, number];
}

const inRecord = (a: CtcacAward, years: [number, number]): boolean =>
  a.construction === NEW_CONSTRUCTION && a.year >= years[0] && a.year <= years[1];

/** New construction only ('Construction Type' 'New Construction'), low-income units. */
export function federalFigures(
  awards: readonly CtcacAward[],
  years: [number, number]
): FederalFigures {
  const span: number[] = [];
  for (let y = years[0]; y <= years[1]; y++) span.push(y);
  const byYear: Record<number, number> = {};
  for (const y of span) byYear[y] = 0;
  let count = 0;
  for (const a of awards) {
    if (!inRecord(a, years)) continue;
    byYear[a.year] += a.lowIncomeUnits;
    count++;
  }
  const homes = span.reduce((s, y) => s + byYear[y], 0);
  if (span.length < 3) throw new CalibrationError('ctcac: the record needs at least three years');
  const means: number[] = [];
  for (let i = 0; i + 2 < span.length; i++) {
    means.push((byYear[span[i]] + byYear[span[i + 1]] + byYear[span[i + 2]]) / 3);
  }
  return {
    awards: count,
    homes,
    byYear,
    homesPerYear: Math.floor(homes / span.length + 0.5),
    threeYearRange: [Math.min(...means), Math.max(...means)]
  };
}

export interface StateCreditFigures {
  awards: number;
  dollars: number;
  byYear: Record<number, number>;
  /** half up */
  dollarsPerYear: number;
}

/** New construction rows with a 'Total State Award' above 0. */
export function stateCreditFigures(
  awards: readonly CtcacAward[],
  years: [number, number]
): StateCreditFigures {
  const span: number[] = [];
  for (let y = years[0]; y <= years[1]; y++) span.push(y);
  const byYear: Record<number, number> = {};
  for (const y of span) byYear[y] = 0;
  let count = 0;
  for (const a of awards) {
    if (!inRecord(a, years) || !(a.stateAward > 0)) continue;
    byYear[a.year] += a.stateAward;
    count++;
  }
  const dollars = span.reduce((s, y) => s + byYear[y], 0);
  return {
    awards: count,
    dollars,
    byYear,
    dollarsPerYear: Math.floor(dollars / span.length + 0.5)
  };
}

/** One row per year of RECORD_YEARS, new construction only; a year with none is a row of 0. */
export function stateCreditRowsOf(
  awards: readonly CtcacAward[],
  header: CtcacHeader
): StateAwardRow[] {
  const rows: StateAwardRow[] = [];
  for (let year = RECORD_YEARS[0]; year <= RECORD_YEARS[1]; year++) {
    const got = awards.filter(
      (a) => inRecord(a, RECORD_YEARS) && a.year === year && a.stateAward > 0
    );
    const apps = got.map((a) => a.application);
    rows.push({
      round: `${year} state credit awards`,
      year,
      projects: got.map((a) => a.project),
      dollars: got.reduce((s, a) => s + a.stateAward, 0),
      statewideDollars: null,
      homes: got.length === 0 ? null : got.reduce((s, a) => s + a.lowIncomeUnits, 0),
      homesFrom: got.length === 0 ? null : 'ctcac',
      ...(got.length === 0 ? {} : { ctcacApplications: apps }),
      cite: {
        label: WORKBOOK_LABEL,
        url: CTCAC_PROJECTS_URL,
        page: apps.length > 0 ? apps.join(', ') : `no new-construction state award in ${year}`,
        retrieved: header.retrieved
      }
    });
  }
  return rows;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** The MOHCD pipeline's 100% affordable new developments in pre-construction, on the City list's day. */
export function waitingSnapshot(
  mohcd: RawRow[],
  day: string
): {
  homes: number;
  projects: number;
  asOf: string;
} {
  let homes = 0;
  let projects = 0;
  for (const r of mohcd) {
    if (
      str(r.project_status) !== 'Pre-Construction' ||
      str(r.project_type) !== NEW_CONSTRUCTION ||
      str(r.general_housing_program) !== MOHCD_PROGRAM
    ) {
      continue;
    }
    const n = Number(r.total_project_units);
    if (!Number.isFinite(n) || n <= 0) continue;
    homes += n;
    projects++;
  }
  if (projects === 0) {
    throw new CalibrationError(
      'ctcac: no MOHCD row is a pre-construction 100% affordable new development with units'
    );
  }
  return { homes, projects, asOf: day };
}

const REPORT_TITLE = 'Affordable Housing Sites Analysis and Strategies, Final Report';
const REPORT_URL =
  'https://sfplanning.org/sites/default/files/documents/citywide/AHSAS-final-report-2025.pdf';

/** The December 2025 count as read and cited, or null when it could not be read. */
export const WAITING_REPORT: {
  homes: number;
  projects: number;
  asOf: string;
  provenance: Provenance;
} | null = {
  homes: 12600,
  projects: 59,
  asOf: '2025-12-01',
  provenance: {
    tier: 1,
    label: 'Affordable homes awaiting funding in pre-construction, December 2025',
    sources: [{ label: `${REPORT_TITLE}, p. 4`, url: REPORT_URL }],
    method:
      '"Currently, over 12,600 affordable units across 59 projects are awaiting funding in ' +
      'pre-construction stages of the pipeline." The report\'s cover prints "December 2025" with ' +
      'no day; the first of that month is used as its date.'
  }
};

const FIXTURE_PROVENANCE = (what: string): Provenance => ({
  tier: 4,
  label: `${FIXTURE_LABEL}${what}`,
  sources: [
    {
      label: 'Mini fixture funding file (pipeline/test/fixtures/mini/enrichment/funding.json)',
      url: 'https://github.com/mindlace/sfhousing/blob/main/pipeline/test/fixtures/mini/enrichment/funding.json'
    }
  ],
  method: 'invented for the fixture dataset'
});

export const fixtureRecord = (day: string): FundingRecord => ({
  federalHomesPerYear: 25,
  federalHomesThreeYearRange: [20, 30],
  waitingHomes: [{ homes: 40, projects: 2, asOf: day }],
  provenance: [
    FIXTURE_PROVENANCE('federal homes per year, invented'),
    FIXTURE_PROVENANCE('homes waiting for funds, invented')
  ]
});

/** True for the record the fixture dataset gets. */
export const isFixtureRecord = (r: FundingRecord): boolean =>
  r.provenance[0]?.label.startsWith(FIXTURE_LABEL) === true;

/**
 * The award count and low-income homes a live record was built from, read back from its first
 * provenance entry (written by fundingRecord); null for a record without them, as the fixture's.
 */
export function recordTotalsOf(r: FundingRecord): { awards: number; homes: number } | null {
  const p = r.provenance[0];
  const homes = p?.method.match(/Low Income Units \((\d+)\) over/);
  if (p === undefined || p.n === undefined || !homes) return null;
  return { awards: p.n, homes: Number(homes[1]) };
}

/** funding.json's `awards` block: RECORD_YEARS, and the new-construction rows in them. */
export function awardRowsOf(
  awards: readonly CtcacAward[],
  header: CtcacHeader
): FundingFile['awards'] {
  const years: number[] = [];
  for (let y = RECORD_YEARS[0]; y <= RECORD_YEARS[1]; y++) years.push(y);
  return {
    years,
    rows: awards
      .filter((a) => inRecord(a, RECORD_YEARS))
      .map((a) => ({
        year: a.year,
        application: a.application,
        project: a.project,
        credit: a.credit,
        newConstruction: true,
        homes: a.lowIncomeUnits,
        cite: {
          label: WORKBOOK_LABEL,
          url: CTCAC_PROJECTS_URL,
          page: a.application,
          retrieved: header.retrieved
        }
      }))
  };
}

export function fundingRecord(input: CalInput): FundingRecord | undefined {
  if (/^fixture-\d+$/.test(input.datasetVersion)) return fixtureRecord(input.mohcdDay);
  if (input.ctcacAwards === undefined) return undefined;
  const header = readCtcacHeader(input.ctcacAwards);
  if (header === null) {
    throw new CalibrationError('ctcac-sf-awards.csv has no "# original sha256=..." header line');
  }
  const f = federalFigures(parseCtcacCsv(input.ctcacAwards), RECORD_YEARS);
  const snap = waitingSnapshot(input.mohcd, input.mohcdDay);
  const waitingHomes: FundingRecord['waitingHomes'] = [snap];
  const [from, to] = RECORD_YEARS;
  const yearCount = to - from + 1;
  const provenance: Provenance[] = [
    {
      tier: 0,
      label: `Federal tax-credit homes per year, San Francisco, ${from} to ${to}`,
      sources: [{ label: WORKBOOK_LABEL, url: header.url }],
      method:
        `Sheet "San Francisco": rows with Construction Type "New Construction" and an ` +
        `application year in ${from} to ${to} (${f.awards} awards); the sum of Low Income Units ` +
        `(${f.homes}) over ${yearCount} years, rounded half up, gives ${f.homesPerYear} a year. The range ` +
        'is the least and greatest mean of three consecutive years.',
      n: f.awards,
      window: [`${from}-01-01`, `${to}-12-31`]
    },
    {
      tier: 0,
      label: `Affordable homes waiting for funds, ${snap.asOf}`,
      sources: [datasf('mohcdPipeline')],
      method:
        `Rows with project_status "Pre-Construction", project_type "${NEW_CONSTRUCTION}" and ` +
        `general_housing_program "${MOHCD_PROGRAM}": ${snap.projects} developments, ` +
        'total_project_units summed.',
      n: snap.projects,
      window: [snap.asOf, snap.asOf]
    }
  ];
  if (WAITING_REPORT !== null) {
    const { provenance: p, ...count } = WAITING_REPORT;
    waitingHomes.push(count);
    provenance.push({ ...p, n: count.projects, window: [count.asOf, count.asOf] });
  }
  return {
    federalHomesPerYear: f.homesPerYear,
    federalHomesThreeYearRange: f.threeYearRange,
    waitingHomes,
    provenance
  };
}
