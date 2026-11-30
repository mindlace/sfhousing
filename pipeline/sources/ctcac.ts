// CTCAC "List of Projects" workbook (federal and state tax-credit awards), pinned as a fetched
// source. Its San Francisco sheet is transcribed to `pipeline/enrichment/ctcac-sf-awards.csv`
// (scripts/ctcac-extract.ts); the CSV's comment header names the workbook by sha256, the way the
// SB 79 exemption transcriptions do.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { BuildError } from '../lib/build-error';
import type { Http } from '../lib/http';
import { rawPath, type Lock, type LockEntry } from '../lib/lock';
import { storeBytes } from '../lib/raw';
import { sheetHeader, sheetRecords, type XlsxCell } from '../lib/xlsx';

export const CTCAC_PROJECTS_ID = 'ctcac-list-of-projects';
export const CTCAC_PROJECTS_URL =
  'https://www.treasurer.ca.gov/sites/default/files/ctcac/List%20of%20Projects_1.xlsx';
export const CTCAC_PROJECTS_HOMEPAGE = 'https://www.treasurer.ca.gov/ctcac/projects.asp';
export const CTCAC_PROJECTS_LABEL = 'CTCAC List of Projects (tax-credit awards)';
export const CTCAC_PROJECTS_LICENSE = 'Public record (California Tax Credit Allocation Committee)';
export const CTCAC_SHEET = 'San Francisco';
/** pipeline/enrichment/ctcac-sf-awards.csv */
export const CTCAC_AWARDS_CSV = path.resolve(
  import.meta.dirname,
  '../enrichment/ctcac-sf-awards.csv'
);

export interface CtcacAward {
  application: string; // 'CA-2018-602'
  year: number; // from the application number's middle part
  credit: '4%' | '9%'; // 0.04 and '4% ARRA' read as '4%'; 0.09 and '9% ARRA' as '9%'
  construction: string; // 'Construction Type' as written; '' when blank
  stage: string; // 'Application Stage' as written
  project: string; // 'Project Name'
  totalUnits: number;
  lowIncomeUnits: number;
  stateAward: number; // 'Total State Award' dollars; blank reads as 0
}
/** The extract's row: the nine columns, then three the State-only records join and finish by. */
export interface CtcacAwardRow extends CtcacAward {
  placedInService: string | null; // 'YYYY-MM-DD'
  parcel: string | null; // as the workbook prints it
  address: string | null; // as the workbook prints it
}
export interface CtcacHeader {
  sha256: string;
  url: string;
  retrieved: string;
}

const COLUMNS = [
  'application',
  'year',
  'credit',
  'construction',
  'stage',
  'project',
  'totalUnits',
  'lowIncomeUnits',
  'stateAward'
] as const;
const SITE_COLUMNS = ['placedInService', 'parcel', 'address'] as const;
const COLUMN_LINE = COLUMNS.join(',');
const SITES_COLUMN_LINE = [...COLUMNS, ...SITE_COLUMNS].join(',');
const SHEET_COLUMNS = [
  'Application Number',
  'Type of Tax Credit Funding',
  'Construction Type',
  'Application Stage',
  'Project Name',
  'Total Units',
  'Low Income Units',
  'Total State Award',
  'Placed in Service (PIS) Date ',
  "Assessor's Parcel Number (APN)",
  'Project Address'
] as const;
// The three the extract adds, as the workbook names them (the date's name ends in a space); all
// three are required in SHEET_COLUMNS, so a renamed column fails the extract.
const PIS_COLUMN = 'Placed in Service (PIS) Date ';
const PARCEL_COLUMN = "Assessor's Parcel Number (APN)";
const ADDRESS_COLUMN = 'Project Address';

const text = (v: XlsxCell): string => (v === null ? '' : String(v).trim());

function creditOf(v: XlsxCell, application: string): '4%' | '9%' {
  if (typeof v === 'number') {
    if (Math.abs(v - 0.04) < 1e-9) return '4%';
    if (Math.abs(v - 0.09) < 1e-9) return '9%';
  } else {
    const s = text(v);
    if (/^4%(\s|$)/.test(s)) return '4%';
    if (/^9%(\s|$)/.test(s)) return '9%';
  }
  throw new BuildError(`${application}: unreadable credit type ${JSON.stringify(v)}`);
}

function unitsOf(v: XlsxCell, name: string, application: string): number {
  if (v === null) return 0;
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) throw new BuildError(`${application}: ${name} is not a number: ${v}`);
  return n;
}

const optionalText = (v: XlsxCell): string | null => {
  const s = text(v);
  return s === '' ? null : s;
};

/** A day cell: the workbook's day serial (1900 system) or an ISO date, as 'YYYY-MM-DD'. */
function dayCell(v: XlsxCell, application: string): string | null {
  if (v === null) return null;
  const s = text(v);
  if (s === '') return null;
  const n = typeof v === 'number' ? v : /^\d+(\.\d+)?$/.test(s) ? Number(s) : NaN;
  if (Number.isFinite(n)) {
    return new Date(Date.UTC(1899, 11, 30) + Math.floor(n) * 86_400_000).toISOString().slice(0, 10);
  }
  const iso = /^(\d{4}-\d{2}-\d{2})(?:T|$)/.exec(s);
  if (iso) return iso[1];
  throw new BuildError(`${application}: unreadable placed-in-service date ${JSON.stringify(v)}`);
}

/** Every row of the San Francisco sheet with an application number, in workbook order. */
export function ctcacAwardsOf(xlsx: Uint8Array): CtcacAwardRow[] {
  const header = sheetHeader(xlsx, CTCAC_SHEET);
  for (const c of SHEET_COLUMNS) {
    if (!header.includes(c)) throw new BuildError(`sheet "${CTCAC_SHEET}" has no column "${c}"`);
  }
  const records = sheetRecords(xlsx, CTCAC_SHEET);
  const out: CtcacAwardRow[] = [];
  for (const r of records) {
    const application = text(r['Application Number']);
    if (application === '') continue;
    const year = Number(/^[A-Z]+-(\d{4})-/.exec(application)?.[1]);
    if (!Number.isInteger(year)) {
      throw new BuildError(`unreadable application number ${JSON.stringify(application)}`);
    }
    out.push({
      application,
      year,
      credit: creditOf(r['Type of Tax Credit Funding'], application),
      construction: text(r['Construction Type']),
      stage: text(r['Application Stage']),
      project: text(r['Project Name']),
      totalUnits: unitsOf(r['Total Units'], 'Total Units', application),
      lowIncomeUnits: unitsOf(r['Low Income Units'], 'Low Income Units', application),
      stateAward: unitsOf(r['Total State Award'], 'Total State Award', application),
      placedInService: dayCell(r[PIS_COLUMN], application),
      parcel: optionalText(r[PARCEL_COLUMN]),
      address: optionalText(r[ADDRESS_COLUMN])
    });
  }
  if (out.length === 0) throw new BuildError(`sheet "${CTCAC_SHEET}" has no award rows`);
  return out;
}

const field = (s: string) => (/[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s);

/**
 * `# original sha256=<hex> <url> retrieved=<YYYY-MM-DD>`, then the column line (twelve columns),
 * then rows.
 */
export function ctcacCsv(awards: readonly CtcacAwardRow[], header: CtcacHeader): string {
  const lines = [
    `# original sha256=${header.sha256} ${header.url} retrieved=${header.retrieved}`,
    SITES_COLUMN_LINE,
    ...awards.map((a) =>
      [
        a.application,
        a.year,
        a.credit,
        a.construction,
        a.stage,
        a.project,
        a.totalUnits,
        a.lowIncomeUnits,
        a.stateAward,
        a.placedInService ?? '',
        a.parcel ?? '',
        a.address ?? ''
      ]
        .map((v) => field(String(v)))
        .join(',')
    )
  ];
  return lines.join('\n') + '\n';
}

const HEADER_RE = /^# original sha256=([0-9a-f]{64}) (\S+) retrieved=(\S+)$/;

export function readCtcacHeader(csv: string): CtcacHeader | null {
  for (const line of csv.split('\n')) {
    if (!line.startsWith('#')) break;
    const m = HEADER_RE.exec(line.trimEnd());
    if (m) return { sha256: m[1], url: m[2], retrieved: m[3] };
  }
  return null;
}

/** Quote-aware CSV rows (a quoted field may hold commas, doubled quotes and newlines). */
function csvRows(body: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (quoted) {
      if (ch === '"' && body[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(cur);
      cur = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && body[i + 1] === '\n') i++;
      row.push(cur);
      cur = '';
      rows.push(row);
      row = [];
    } else cur += ch;
  }
  if (cur !== '' || row.length > 0) {
    row.push(cur);
    rows.push(row);
  }
  return rows;
}

function sheetRows(csv: string): { rows: string[][]; sites: boolean } {
  const body = csv
    .split('\n')
    .filter((l, i, all) => !(l.startsWith('#') && all.slice(0, i).every((p) => p.startsWith('#'))))
    .join('\n');
  const [columns, ...rows] = csvRows(body);
  const line = columns?.join(',');
  if (line !== COLUMN_LINE && line !== SITES_COLUMN_LINE) {
    throw new BuildError(`ctcac-sf-awards.csv: columns are not ${SITES_COLUMN_LINE}`);
  }
  const width = line.split(',').length;
  for (const r of rows) {
    if (r.length !== width) {
      throw new BuildError(
        `ctcac-sf-awards.csv: row ${JSON.stringify(r[0])} has ${r.length} fields`
      );
    }
  }
  return { rows, sites: line === SITES_COLUMN_LINE };
}

const nineOf = (r: string[]): CtcacAward => ({
  application: r[0],
  year: Number(r[1]),
  credit: r[2] as '4%' | '9%',
  construction: r[3],
  stage: r[4],
  project: r[5],
  totalUnits: Number(r[6]),
  lowIncomeUnits: Number(r[7]),
  stateAward: Number(r[8])
});

/** The nine columns of the extract (a twelve-column line is read for its first nine). */
export function parseCtcacCsv(csv: string): CtcacAward[] {
  return sheetRows(csv).rows.map(nineOf);
}

/** The twelve columns; a nine-column extract reads the three as null. */
export function parseCtcacSites(csv: string): CtcacAwardRow[] {
  const { rows, sites } = sheetRows(csv);
  return rows.map((r) => ({
    ...nineOf(r),
    placedInService: sites && r[9] !== '' ? r[9] : null,
    parcel: sites && r[10] !== '' ? r[10] : null,
    address: sites && r[11] !== '' ? r[11] : null
  }));
}

/** The first differing row as a sentence, or null when the rows are equal (header ignored). */
export function transcriptionDiff(awards: readonly CtcacAward[], csvText: string): string | null {
  const csv = parseCtcacCsv(csvText);
  const n = Math.min(awards.length, csv.length);
  for (let i = 0; i < n; i++) {
    for (const k of COLUMNS) {
      if (awards[i][k] !== csv[i][k]) {
        return `row ${i + 1} (${awards[i].application}) has ${k} ${JSON.stringify(awards[i][k])} in the workbook and ${JSON.stringify(csv[i][k])} in the CSV`;
      }
    }
  }
  if (awards.length !== csv.length) {
    return `the workbook has ${awards.length} rows and the CSV ${csv.length}`;
  }
  return null;
}

/** A sentence when the CSV header's sha256 is not the lock entry's, or the lock has none. */
export function ctcacLockProblem(lock: Lock, csvText: string): string | null {
  const entry = lock.sources.find((s) => s.id === CTCAC_PROJECTS_ID);
  if (!entry)
    return `the lock has no ${CTCAC_PROJECTS_ID} entry (run fetch --only ${CTCAC_PROJECTS_ID})`;
  const header = readCtcacHeader(csvText);
  if (!header) return 'ctcac-sf-awards.csv has no "# original sha256=..." header line';
  const locked = entry.files[0]?.sha256;
  if (header.sha256 !== locked) {
    return `ctcac-sf-awards.csv was transcribed from workbook ${header.sha256}, the lock has ${locked} (run npx tsx scripts/ctcac-extract.ts)`;
  }
  return null;
}

/**
 * Downloads the workbook into the raw cache. When the committed transcription exists and its rows
 * differ from the workbook's San Francisco sheet the fetch fails and writes no entry.
 */
export async function fetchCtcacProjects(
  rawDir: string,
  http: Http,
  now: Date = new Date(),
  csvPath: string = CTCAC_AWARDS_CSV
): Promise<LockEntry> {
  const res = await http.get(CTCAC_PROJECTS_URL);
  if (res.status !== 200) throw new Error(`GET ${CTCAC_PROJECTS_URL}: HTTP ${res.status}`);
  const awards = ctcacAwardsOf(res.body);
  const f = storeBytes(rawDir, `${CTCAC_PROJECTS_ID}.xlsx`, CTCAC_PROJECTS_URL, res.body);
  if (existsSync(csvPath)) {
    const diff = transcriptionDiff(awards, readFileSync(csvPath, 'utf8'));
    if (diff) {
      throw new BuildError(
        `ctcac-sf-awards.csv was transcribed from another workbook: ${diff} (stored at ` +
          `${rawPath(rawDir, f)}; run npx tsx scripts/ctcac-extract.ts --workbook ` +
          `${rawPath(rawDir, f)}, review the record's figures, then fetch again)`
      );
    }
  }
  return {
    id: CTCAC_PROJECTS_ID,
    files: [f],
    retrievedAt: now.toISOString(),
    upstreamVersion: f.sha256.slice(0, 12),
    rowCount: awards.length,
    license: CTCAC_PROJECTS_LICENSE,
    label: CTCAC_PROJECTS_LABEL,
    homepage: CTCAC_PROJECTS_HOMEPAGE
  };
}
