// `npx tsx scripts/rounds-extract.ts <programme> --lists <root>`: reads each of the programme's
// held State lists (paths under <root>) into its rounds as pipeline/enrichment/rounds.json holds
// them, and prints them as JSON on stdout. stderr carries the report: each list read, each list it
// could not read, each round entered by hand and each correction. Exit 1 when a list could not be
// read and no by-hand round stands for it.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { RoundRecord } from '../pipeline/enrichment/rounds-schema';
import { sheetRows, type XlsxCell } from '../pipeline/lib/xlsx';

export interface ListSource {
  /** The R2 round id. */
  round: string;
  /** The applicant list: a sheet of a workbook, or a PDF (or text) printed as a table. */
  applicants: { file: string; sheet: string } | { text: string };
  award:
    | { kind: 'column'; file: string; sheet: string; column: string } // 2021: non-blank cell
    | { kind: 'sheet'; file: string; sheet: string } // 2022 to 2025: every row
    // A PDF's pdftotext -layout output: the numbers that lead a line, within the section.
    | { kind: 'text'; text: string; section?: { from?: RegExp; until?: RegExp } }
    | { kind: 'status'; column: string; awarded: string[] } // HCD lists: status words
    | null; // not held
  /** Column names, matched with white space collapsed and case ignored. */
  county: string;
  application: string | null;
  name: string;
  homes: string;
  /** ISO days, read at the State's page. */
  applicationsDue: string | null;
  awarded: string;
  source: { label: string; url: string; retrieved: string };
}

/** A named fix to the reading of a held list, with the page that shows it. */
export interface ListCorrection {
  round: string;
  application: string;
  awarded: boolean;
  page: string;
}

/** A list the script cannot read, entered by hand as printed, with its page. */
export interface ByHandRound {
  round: RoundRecord;
  page: string;
}

type Read = (path: string) => Uint8Array | string;
type Cell = XlsxCell;
type Row = RoundRecord['sanFrancisco'][number];

const MS_PER_DAY = 86_400_000;
const NUMBER_RE = /^(?:CA-?)?(\d{2})-(\d{3,4})$/;
const LEADING_NUMBER_RE = /^(?:CA-?)?\d{2}-\d{3,4}(?![\d-])/;

const dayOf = (iso: string): number => {
  const ms = Date.parse(`${iso}T00:00:00Z`);
  if (!Number.isFinite(ms)) throw new Error(`${iso} is no ISO day`);
  return ms / MS_PER_DAY;
};
const clean = (c: Cell): string => (c === null ? '' : String(c)).replace(/\s+/g, ' ').trim();
const key = (s: string): string => clean(s).toUpperCase();

/** The State's application number in its CA- form ('22-570' -> 'CA-22-570'); null for no number. */
export function stateNumberOf(cell: Cell): string | null {
  const m = NUMBER_RE.exec(clean(cell).toUpperCase());
  return m ? `CA-${m[1]}-${m[2]}` : null;
}

/** A row's number: the State's CA- form, or any other text with a digit as printed; else null. */
function numberOf(cell: Cell): string | null {
  const text = clean(cell);
  return stateNumberOf(text) ?? (/\d/.test(text) ? text : null);
}

function homesOf(cell: Cell): number | null {
  const n = typeof cell === 'number' ? cell : Number(clean(cell).replace(/,/g, ''));
  return clean(cell) !== '' && Number.isInteger(n) && n >= 1 ? n : null;
}

interface Table {
  /** Upper-cased column name -> index. */
  columns: Map<string, number>;
  rows: Cell[][];
  where: string;
}

function column(t: Table, name: string): number {
  const i = t.columns.get(key(name));
  if (i === undefined) throw new Error(`${t.where} has no column "${name}"`);
  return i;
}

/** A sheet's rows under its header row: the first row naming the `anchor` column. */
function sheetTable(xlsx: Uint8Array, sheet: string, anchor: string, where: string): Table {
  const rows = sheetRows(xlsx, sheet);
  const at = rows.findIndex((r) => r.some((c) => key(clean(c)) === key(anchor)));
  if (at < 0) throw new Error(`${where} has no header row naming "${anchor}"`);
  const columns = new Map<string, number>();
  rows[at].forEach((c, i) => {
    if (clean(c) !== '' && !columns.has(key(clean(c)))) columns.set(key(clean(c)), i);
  });
  return { columns, rows: rows.slice(at + 1) as Cell[][], where };
}

/** A table printed as text: columns start where their names start on the header line. */
function textTable(text: string, names: string[], where: string): Table {
  const lines = text.split('\n');
  const at = lines.findIndex((l) => names.every((n) => l.toUpperCase().includes(key(n))));
  if (at < 0) throw new Error(`${where} has no header line naming ${names.join(', ')}`);
  const head = lines[at].toUpperCase();
  const starts = names.map((n) => head.indexOf(key(n))).sort((a, b) => a - b);
  const columns = new Map(names.map((n) => [key(n), starts.indexOf(head.indexOf(key(n)))]));
  const rows = lines.slice(at + 1).map((l) =>
    starts.map((s, i) => {
      const cell = l.slice(s, starts[i + 1] ?? l.length).trim();
      return cell === '' ? null : cell;
    })
  );
  return { columns, rows, where };
}

const bytes = (read: Read, file: string): Uint8Array => {
  const b = read(file);
  if (typeof b === 'string') throw new Error(`${file} is text, not a workbook`);
  return b;
};
const text = (read: Read, file: string): string => {
  const t = read(file);
  return typeof t === 'string' ? t : new TextDecoder().decode(t);
};

/** The application numbers that lead a line of the text within its section, in order. */
function textNumbers(t: string, section?: { from?: RegExp; until?: RegExp }): string[] {
  const out: string[] = [];
  let open = !section?.from;
  for (const raw of t.split('\n')) {
    const line = raw.trim();
    if (!open) {
      open = section!.from!.test(line);
      continue;
    }
    if (section?.until?.test(line)) break;
    const m = LEADING_NUMBER_RE.exec(line.replace(/^\*+\s*/, ''));
    if (m) out.push(stateNumberOf(m[0])!);
  }
  return out;
}

/** One round of R2 from its lists: SF rows by county with the State's number, statewide counts. */
export function roundOf(src: ListSource, read: Read): RoundRecord {
  const where = `${src.round}: applicant list`;
  const needed = [src.county, src.name, src.homes, ...(src.application ? [src.application] : [])];
  const status = src.award?.kind === 'status' ? src.award : null;
  const t =
    'text' in src.applicants
      ? textTable(text(read, src.applicants.text), needed, where)
      : sheetTable(bytes(read, src.applicants.file), src.applicants.sheet, src.county, where);
  const at = {
    county: column(t, src.county),
    name: column(t, src.name),
    homes: column(t, src.homes),
    application: src.application ? column(t, src.application) : null,
    status: status ? column(t, status.column) : null
  };
  const applicants = t.rows
    .map((r) => ({
      number: at.application === null ? null : numberOf(r[at.application] ?? null),
      name: clean(r[at.name] ?? null),
      county: key(clean(r[at.county] ?? null)),
      homes: homesOf(r[at.homes] ?? null),
      status: at.status === null ? '' : clean(r[at.status] ?? null)
    }))
    .filter((a) => (at.application === null ? a.name !== '' : a.number !== null));
  const numbers = new Set(applicants.map((a) => a.number));

  let awarded: ((a: (typeof applicants)[number]) => boolean) | null = null;
  let awards = 0;
  const award = src.award;
  if (award && award.kind === 'status') {
    const words = new Set(award.awarded.map(key));
    awarded = (a) => words.has(key(a.status));
    awards = applicants.filter(awarded).length;
  } else if (award) {
    if (src.application === null) {
      throw new Error(`${src.round}: a ${award.kind} award list needs the applicant numbers`);
    }
    let list: string[];
    if (award.kind === 'text') list = textNumbers(text(read, award.text), award.section);
    else {
      const w = `${src.round}: award list`;
      const a = sheetTable(bytes(read, award.file), award.sheet, src.application, w);
      const num = column(a, src.application);
      const mark = award.kind === 'column' ? column(a, award.column) : null;
      list = a.rows
        .filter((r) => mark === null || clean(r[mark] ?? null) !== '')
        .map((r) => numberOf(r[num] ?? null))
        .filter((n): n is string => n !== null);
    }
    const listed = new Set(list);
    for (const n of listed) {
      if (!numbers.has(n)) {
        throw new Error(`${src.round}: award list number ${n} is not on the applicant list`);
      }
    }
    awarded = (a) => listed.has(a.number!);
    awards = listed.size;
  }

  const sanFrancisco: Row[] = applicants
    .filter((a) => a.county === 'SAN FRANCISCO')
    .map((a, i) => ({
      application: a.number ?? `${src.round}#${i + 1}`,
      name: a.name,
      homes: a.homes,
      awarded: awarded === null ? null : awarded(a)
    }));
  return {
    id: src.round,
    applicationsDue: src.applicationsDue === null ? null : dayOf(src.applicationsDue),
    awarded: dayOf(src.awarded),
    statewide: awarded === null ? null : { applications: applicants.length, awards },
    sanFrancisco,
    source: { ...src.source }
  };
}

const outcome = (a: boolean | null): string =>
  a === true ? 'awarded' : a === false ? 'not awarded' : 'undecided';

/** The round with each correction's one row set; one report line per correction. */
export function correctRound(
  round: RoundRecord,
  corrections: readonly ListCorrection[]
): { round: RoundRecord; lines: string[] } {
  const out = structuredClone(round);
  const lines: string[] = [];
  for (const c of corrections) {
    if (c.round !== round.id) continue;
    const row = out.sanFrancisco.find((r) => r.application === c.application);
    if (!row) {
      throw new Error(`correction ${c.application}: ${round.id} has no San Francisco row for it`);
    }
    if (round.statewide === null) {
      throw new Error(`correction ${c.application}: ${round.id}'s award list is not held`);
    }
    const as = row.awarded === c.awarded ? 'agrees' : `says ${outcome(row.awarded)}`;
    row.awarded = c.awarded;
    lines.push(
      `correction: ${round.id} ${c.application} ${row.name} ${outcome(c.awarded)} (${c.page}); ` +
        `the list as read ${as}`
    );
  }
  return { round: out, lines };
}

/** Every source's round, a by-hand round standing for a list it cannot read; the report's lines. */
export function extractProgramme(
  sources: readonly ListSource[],
  read: Read,
  corrections: readonly ListCorrection[],
  byHand: readonly ByHandRound[]
): { rounds: RoundRecord[]; report: string[]; unread: string[] } {
  const ids = new Set(sources.map((s) => s.round));
  for (const c of corrections) {
    if (!ids.has(c.round)) throw new Error(`correction ${c.application}: no list for ${c.round}`);
  }
  const rounds: RoundRecord[] = [];
  const report: string[] = [];
  const unread: string[] = [];
  for (const src of sources) {
    const hand = byHand.find((h) => h.round.id === src.round);
    if (hand) {
      rounds.push(structuredClone(hand.round));
      report.push(`by hand: ${src.round}, entered as printed (${hand.page})`);
      continue;
    }
    let parsed: RoundRecord;
    try {
      parsed = roundOf(src, read);
    } catch (e) {
      unread.push(src.round);
      report.push(`could not read ${src.round}: ${(e as Error).message}`);
      continue;
    }
    const { round, lines } = correctRound(parsed, corrections);
    const s = round.statewide;
    report.push(
      `read ${src.round}: ` +
        (s ? `${s.awards} awards of ${s.applications} applications` : 'award list not held') +
        `; San Francisco ${round.sanFrancisco.length} rows`,
      ...lines
    );
    rounds.push(round);
  }
  return { rounds, report, unread };
}

// --- The programmes' lists ---

/** Paths under --lists: the superconductor records of this project. */
const SR = 'sim-realism/evidence/downloads/unfunded';
const RF = 'funding-rounds/evidence/downloads/state';
const RETRIEVED = '2026-11-29';
const PY = (year: number) => `https://www.treasurer.ca.gov/cdlac/py/${year}`;

interface BondRound {
  year: number;
  n: number;
  sheet: string;
  final: string | null;
  section?: { from?: RegExp; until?: RegExp };
  due: string | null;
  awarded: string;
}

/**
 * The bond rounds with 4% credits. The applicant lists are the State's as first held; the award
 * list is each round's Final List of Awards from its CDLAC program-year page, its waiting-list
 * section included. 2026 R3 has none yet (award meeting 2026-12-09). Days are the State's
 * schedules (r2-sched-<year>, b-sched-2024, b-minutes-2026) and the final lists' meeting days.
 */
const BOND_ROUNDS: BondRound[] = [
  {
    year: 2021,
    n: 1,
    sheet: '2021 R1 CDLAC',
    final: `${RF}/r2-4p-2021-r1-final/file.pdf`,
    section: {
      from: /^QUALIFIED RESIDENTIAL RENTAL PROJECTS P ROGRAM/,
      until: /^Total - Qualifed Residential Rental Project Applications/
    },
    due: '2021-02-04',
    awarded: '2021-04-28'
  },
  {
    year: 2021,
    n: 2,
    sheet: '2021 R2 CDLAC',
    final: `${RF}/r2-4p-2021-r2-final/file.pdf`,
    section: { until: /^EXEMPT FACILITY PROGRAM$/ },
    due: null,
    awarded: '2021-08-11'
  },
  {
    year: 2021,
    n: 3,
    sheet: 'Sheet1',
    final: `${RF}/r2-mismatch-CA-21-760/cdlac-2021-12-08-final-list-of-awards.pdf`,
    due: null,
    awarded: '2021-12-08'
  },
  {
    year: 2022,
    n: 1,
    sheet: 'APPLICANT LIST',
    final: `${RF}/r2-4p-2022-r1-final/file.pdf`,
    due: '2022-03-16',
    awarded: '2022-06-15'
  },
  {
    year: 2022,
    n: 2,
    sheet: 'APPLICANT LIST',
    final: `${RF}/r2-mismatch-CA-22-570/cdlac-2022-r2-final-list-of-awards.pdf`,
    due: '2022-08-09',
    awarded: '2022-11-30'
  },
  {
    year: 2023,
    n: 1,
    sheet: 'APPLICANT LIST',
    final: `${RF}/r2-4p-2023-r1-final/file.pdf`,
    due: '2023-02-07',
    awarded: '2023-05-10'
  },
  {
    year: 2023,
    n: 2,
    sheet: 'R2 2023 APPLICANTS',
    final: `${RF}/r2-4p-2023-r2-award/file.pdf`,
    due: '2023-05-23',
    awarded: '2023-08-23'
  },
  {
    year: 2023,
    n: 3,
    sheet: 'R3 2023 APPLICANTS',
    final: `${RF}/r2-4p-2023-r3-final/file.pdf`,
    due: '2023-09-06',
    awarded: '2023-12-06'
  },
  {
    year: 2024,
    n: 1,
    sheet: 'April 23, 2024 Applicant List',
    final: `${RF}/r2-4p-2024-r1-award/file.pdf`,
    due: '2024-04-23',
    awarded: '2024-08-06'
  },
  {
    year: 2024,
    n: 2,
    sheet: 'AUGUST 27 APPLICANTS',
    final: `${RF}/r2-4p-2024-r2-final/file.pdf`,
    due: '2024-08-27',
    awarded: '2024-12-11'
  },
  {
    year: 2025,
    n: 1,
    sheet: '1.28.2025 APPLICANT LIST',
    final: `${RF}/r2-4p-2025-r1-final/file.pdf`,
    due: '2025-01-28',
    awarded: '2025-04-08'
  },
  {
    year: 2025,
    n: 2,
    sheet: '05.20.2025 APPLICANTS',
    final: `${RF}/r2-4p-2025-r2-final/file.pdf`,
    due: '2025-05-20',
    awarded: '2025-08-05'
  },
  {
    year: 2025,
    n: 3,
    sheet: 'Sheet1',
    final: `${RF}/r2-4p-2025-r3-final/file.pdf`,
    due: '2025-09-09',
    awarded: '2025-12-10'
  },
  {
    year: 2026,
    n: 1,
    sheet: 'February 3, 2026 Applicant List',
    final: `${SR}/4p-2026-r1-award/file.pdf`,
    due: '2026-02-03',
    awarded: '2026-05-12'
  },
  {
    year: 2026,
    n: 2,
    sheet: 'May 19, 2026 Applicant List',
    final: `${SR}/4p-2026-r2-award/file.pdf`,
    due: '2026-05-19',
    awarded: '2026-09-01'
  },
  {
    year: 2026,
    n: 3,
    sheet: 'September 8 2026 Applicant List',
    final: null,
    due: '2026-09-08',
    awarded: '2026-12-09'
  }
];

const BOND = 'federal-tax-credits';

const bondSource = (r: BondRound): ListSource => ({
  round: `${BOND}-${r.year}-r${r.n}`,
  applicants: { file: `${SR}/4p-${r.year}-r${r.n}-app/file.xlsx`, sheet: r.sheet },
  award: r.final ? { kind: 'text', text: r.final, section: r.section } : null,
  county: 'COUNTY',
  application: 'APPLICATION NUMBER',
  name: 'PROJECT NAME',
  homes: 'TOTAL UNITS',
  applicationsDue: r.due,
  awarded: r.awarded,
  source: {
    label:
      `CDLAC ${r.year} program year: Qualified Residential Rental Projects Round ${r.n}, ` +
      (r.final ? 'applicant list and Final List of Awards' : 'applicant list (no award list yet)'),
    url: PY(r.year),
    retrieved: RETRIEVED
  }
});

export const LISTS: Readonly<Record<string, readonly ListSource[]>> = {
  [BOND]: BOND_ROUNDS.map(bondSource)
};

/** Rows a round's final list moves from the held sheet's reading, each with its page. */
export const CORRECTIONS: readonly ListCorrection[] = [
  {
    round: `${BOND}-2021-r3`,
    application: 'CA-21-760',
    awarded: true,
    page:
      'Round 3 Final List of Awards, p.4, section WAITLIST: 600 7th Street awarded from the ' +
      'waiting list; the held sheet of the 8 December meeting has no award for it'
  }
];

/** Lists the script cannot read, entered by hand as printed. */
export const BY_HAND: readonly ByHandRound[] = [];

/** pdftotext -layout for a PDF, the text of a .txt, else the file's bytes. */
function readUnder(root: string): Read {
  return (file: string) => {
    const abs = path.resolve(root, file);
    if (abs.endsWith('.pdf')) {
      return execFileSync('pdftotext', ['-layout', abs, '-'], { encoding: 'utf8' });
    }
    if (abs.endsWith('.txt')) return readFileSync(abs, 'utf8');
    return new Uint8Array(readFileSync(abs));
  };
}

function main(args: string[]): number {
  const programme = args[0];
  const i = args.indexOf('--lists');
  const root = i >= 0 ? args[i + 1] : undefined;
  const sources = programme ? LISTS[programme] : undefined;
  if (!sources || !root) {
    console.error(
      `usage: npx tsx scripts/rounds-extract.ts <${Object.keys(LISTS).join('|')}> --lists <root>`
    );
    return 2;
  }
  const out = extractProgramme(sources, readUnder(root), CORRECTIONS, BY_HAND);
  for (const line of out.report) console.error(line);
  console.log(JSON.stringify(out.rounds, null, 2));
  return out.unread.length > 0 ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main(process.argv.slice(2)));
}
