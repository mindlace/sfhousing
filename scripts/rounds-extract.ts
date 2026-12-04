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
    | { kind: 'status'; column: string; awarded: string[] } // HCD and SGC lists: status words
    // HCD's point-score lists: a positive amount in the column is an award; 0, a blank cell or
    // one of the list's own words for no award (`none`, e.g. "N/A") is not; other text throws
    | { kind: 'amount'; column: string; none?: string[] }
    | null; // not held
  /**
   * A form of application number the list uses besides the State's, kept as printed. Without it a
   * non-blank number cell that is not the State's number throws.
   */
  numberForm?: RegExp;
  /**
   * The list's rows end before the first row whose number cell (its name cell, where it prints no
   * number) matches: a total row under the applications, whose text is no application number.
   */
  rowsUntil?: RegExp;
  /**
   * Column names, matched with white space collapsed and case ignored. county null: the list
   * prints no county, and `sanFranciscoByHand` names San Francisco's rows. homes null: the list
   * prints no homes.
   */
  county: string | null;
  application: string | null;
  name: string;
  homes: string | null;
  /**
   * Where the list prints no county: San Francisco's rows, each the one list row whose cell in
   * `column` is `value`, read in another of the State's documents (`page`), with its homes there.
   */
  sanFranciscoByHand?: SanFranciscoByHand[];
  /**
   * Rows of the list that are no application of the round: each row whose cell in `column` matches
   * is withdrawn or has nothing to review, and is in no count. The report names each.
   */
  leftOut?: { column: string; match: RegExp; reason: NoApplication }[];
  /**
   * Applications the list leaves out that the round's staff document prints (a score file holds
   * only the applications that were scored), entered by hand with the document's page. One turned
   * down at threshold or for eligibility counts, not awarded; a San Francisco one is a row. One
   * withdrawn or with nothing to review is in no count. The report names each.
   */
  turnedDown?: { page: string; rows: TurnedDown[] };
  /**
   * A status under which the list prints applications it cannot divide, counted: each row whose
   * cell in `column` matches asked for an amount and is counted, and the report says why.
   */
  undivided?: { column: string; match: RegExp; why: string }[];
  /** ISO days, read at the State's page. */
  applicationsDue: string | null;
  awarded: string;
  source: { label: string; url: string; retrieved: string };
}

/** Why a submission is no application of the round. */
export type NoApplication = 'withdrawn' | 'nothing to review';

/** An application the State turned down before scoring, or a submission that is none. */
export interface TurnedDown {
  name: string;
  status: 'failed threshold' | 'ineligible' | NoApplication;
  /** Present for a San Francisco application: its homes as the staff document prints them. */
  sanFrancisco?: { homes: number | null };
}

const counts = (t: TurnedDown): boolean =>
  t.status === 'failed threshold' || t.status === 'ineligible';

/** A San Francisco row of a list that prints no county, named by hand with its page. */
export interface SanFranciscoByHand {
  column: string;
  value: string;
  homes: number | null;
  page: string;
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
  /** The printed rows its counts leave out, each with its reason and page. */
  leftOut?: { name: string; reason: NoApplication; page: string }[];
  /** The rows the list prints; with `leftOut`, the count entered must be this less those. */
  printed?: number;
}

type Read = (path: string) => Uint8Array | string;
type Cell = XlsxCell;
type Row = RoundRecord['sanFrancisco'][number];

const MS_PER_DAY = 86_400_000;
/** The State's number as the lists print it: CA-YY-NNN or CA-YYYY-NNN, at times without CA-. */
const NUMBER_RE = /^(?:CA-?)?(\d{2}|\d{4})-(\d{3,4})$/;
const LEADING_NUMBER_RE = /^(?:CA-?)?(?:\d{2}|\d{4})-\d{3,4}(?![\d-])/;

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
  return m ? `CA-${m[1].slice(-2)}-${m[2]}` : null;
}

/**
 * A row's number: null for a blank cell; the State's number in its CA- form; text the source's own
 * form matches, as printed. Anything else throws, naming the list, the row and the text.
 */
function numberOf(cell: Cell, form: RegExp | undefined, t: Table, i: number): string | null {
  const text = clean(cell);
  if (text === '') return null;
  const n = stateNumberOf(text) ?? (form?.test(text) ? text : null);
  if (n === null)
    throw new Error(`${t.where}, row ${t.rowNumbers[i]}: "${text}" is no application number`);
  return n;
}

/** A currency figure as a list prints it: "$20,000,000", "1,250.50", "0". */
const CURRENCY_RE = /^\$?\s*(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/;

/**
 * A cell's amount: a number, a currency figure, 0 for a blank cell or one of the list's declared
 * words for no award. Any other text throws, naming the list, the row and the text.
 */
function amountOf(cell: Cell, none: readonly string[], t: Table, i: number): number {
  if (typeof cell === 'number') return cell;
  const text = clean(cell);
  if (text === '' || none.some((w) => key(w) === key(text))) return 0;
  if (CURRENCY_RE.test(text)) return Number(text.replace(/[$,\s]/g, ''));
  throw new Error(`${t.where}, row ${t.rowNumbers[i]}: "${text}" is no amount`);
}

function homesOf(cell: Cell): number | null {
  const n = typeof cell === 'number' ? cell : Number(clean(cell).replace(/,/g, ''));
  return clean(cell) !== '' && Number.isInteger(n) && n >= 1 ? n : null;
}

interface Table {
  /** Upper-cased column name -> index. */
  columns: Map<string, number>;
  rows: Cell[][];
  /** Each row's 1-based place in the sheet or text as read. */
  rowNumbers: number[];
  /** The list and its sheet, for messages. */
  where: string;
}

function column(t: Table, name: string): number {
  const i = t.columns.get(key(name));
  if (i === undefined) throw new Error(`${t.where} has no column "${name}"`);
  return i;
}

/** A sheet's rows under its header row: the first row naming the `anchor` column. */
function sheetTable(xlsx: Uint8Array, sheet: string, anchor: string, list: string): Table {
  const where = `${list}, sheet "${sheet}"`;
  const rows = sheetRows(xlsx, sheet);
  const at = rows.findIndex((r) => r.some((c) => key(clean(c)) === key(anchor)));
  if (at < 0) throw new Error(`${where} has no header row naming "${anchor}"`);
  const columns = new Map<string, number>();
  rows[at].forEach((c, i) => {
    if (clean(c) !== '' && !columns.has(key(clean(c)))) columns.set(key(clean(c)), i);
  });
  const body = rows.slice(at + 1) as Cell[][];
  return { columns, rows: body, rowNumbers: body.map((_, i) => at + 2 + i), where };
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
  return { columns, rows, rowNumbers: rows.map((_, i) => at + 2 + i), where };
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

/**
 * A supplemental allocation: more bond authority for a project the State awarded in an earlier
 * round, printed "N/A - Supplemental" where the list prints a project's credits. It is no
 * application for an award.
 */
const SUPPLEMENTAL_RE = /N\/A\s*-\s*Supplemental/i;

/** The application numbers that lead a line of the text within its section, in order. */
function textNumbers(
  t: string,
  section?: { from?: RegExp; until?: RegExp }
): { number: string; supplemental: boolean }[] {
  const out: { number: string; supplemental: boolean }[] = [];
  let open = !section?.from;
  for (const raw of t.split('\n')) {
    const line = raw.trim();
    if (!open) {
      open = section!.from!.test(line);
      continue;
    }
    if (section?.until?.test(line)) break;
    const m = LEADING_NUMBER_RE.exec(line.replace(/^\*+\s*/, ''));
    if (m) out.push({ number: stateNumberOf(m[0])!, supplemental: SUPPLEMENTAL_RE.test(line) });
  }
  return out;
}

/** The numbers a round's final list marks as supplemental allocations (text lists only). */
export function supplementalsOf(src: ListSource, read: Read): string[] {
  const award = src.award;
  if (award?.kind !== 'text') return [];
  return textNumbers(text(read, award.text), award.section)
    .filter((n) => n.supplemental)
    .map((n) => n.number);
}

/**
 * One round of R2 from its lists: SF rows by county with the State's number, statewide counts. A
 * supplemental allocation on the final list is left out of the applications, the awards and the
 * San Francisco rows.
 */
export function roundOf(src: ListSource, read: Read): RoundRecord {
  return readRound(src, read).round;
}

/** The round and the report's lines for each application added and each row left out. */
function readRound(src: ListSource, read: Read): { round: RoundRecord; notes: string[] } {
  const notes: string[] = [];
  const where = `${src.round}: applicant list`;
  const byHand = src.sanFranciscoByHand ?? null;
  if ((src.county === null) === (byHand === null)) {
    throw new Error(
      src.county === null
        ? `${where} has no county column and no San Francisco rows by hand`
        : `${where} has a county column; San Francisco rows by hand are for a list with none`
    );
  }
  const optional = (c: string | null): string[] => (c === null ? [] : [c]);
  const needed = [...optional(src.county), src.name, ...optional(src.homes)];
  const marked = src.award?.kind === 'status' || src.award?.kind === 'amount' ? src.award : null;
  const t =
    'text' in src.applicants
      ? textTable(text(read, src.applicants.text), [...needed, ...optional(src.application)], where)
      : sheetTable(
          bytes(read, src.applicants.file),
          src.applicants.sheet,
          src.county ?? src.name,
          where
        );
  const at = {
    county: src.county === null ? null : column(t, src.county),
    name: column(t, src.name),
    homes: src.homes === null ? null : column(t, src.homes),
    application: src.application ? column(t, src.application) : null,
    mark: marked ? column(t, marked.column) : null
  };
  const byHandAt = (byHand ?? []).map((h) => ({ ...h, at: column(t, h.column) }));
  const leftAt = (src.leftOut ?? []).map((l) => ({ ...l, at: column(t, l.column) }));
  const form = src.numberForm;
  const supplemental = new Set(supplementalsOf(src, read));
  const endCol = at.application ?? at.name;
  const end = src.rowsUntil
    ? t.rows.findIndex((r) => src.rowsUntil!.test(clean(r[endCol] ?? null)))
    : -1;
  let applicants = (end < 0 ? t.rows : t.rows.slice(0, end))
    .map((r, i) => ({
      number: at.application === null ? null : numberOf(r[at.application] ?? null, form, t, i),
      name: clean(r[at.name] ?? null),
      county: at.county === null ? '' : key(clean(r[at.county] ?? null)),
      homes: at.homes === null ? null : homesOf(r[at.homes] ?? null),
      mark: at.mark === null ? null : (r[at.mark] ?? null),
      row: r,
      at: i
    }))
    .filter((a) => (at.application === null ? a.name !== '' : a.number !== null))
    .filter((a) => a.number === null || !supplemental.has(a.number));
  const listed = applicants;
  const leftRows: { a: (typeof listed)[number]; reason: NoApplication }[] = [];
  applicants = listed.filter((a) => {
    for (const l of leftAt) {
      const cell = clean(a.row[l.at] ?? null);
      if (!l.match.test(cell)) continue;
      notes.push(`left out: ${src.round} ${a.name}, ${l.reason} (${l.column} "${cell}")`);
      leftRows.push({ a, reason: l.reason });
      return false;
    }
    return true;
  });
  const numbers = new Set(listed.map((a) => a.number));

  let awarded: ((a: (typeof applicants)[number]) => boolean) | null = null;
  let awards = 0;
  const award = src.award;
  if (award && award.kind === 'status') {
    const words = new Set(award.awarded.map(key));
    awarded = (a) => words.has(key(clean(a.mark)));
    awards = applicants.filter(awarded).length;
  } else if (award && award.kind === 'amount') {
    const none = award.none ?? [];
    const amounts = new Map(
      [...applicants, ...leftRows.map((x) => x.a)].map((a) => [a, amountOf(a.mark, none, t, a.at)])
    );
    awarded = (a) => amounts.get(a)! > 0;
    awards = applicants.filter(awarded).length;
  } else if (award) {
    if (src.application === null) {
      throw new Error(`${src.round}: a ${award.kind} award list needs the applicant numbers`);
    }
    let list: string[];
    if (award.kind === 'text') {
      list = textNumbers(text(read, award.text), award.section)
        .filter((n) => !n.supplemental)
        .map((n) => n.number);
    } else {
      const w = `${src.round}: award list`;
      const a = sheetTable(bytes(read, award.file), award.sheet, src.application, w);
      const num = column(a, src.application);
      const mark = award.kind === 'column' ? column(a, award.column) : null;
      list = a.rows
        .map((r, i) =>
          mark === null || clean(r[mark] ?? null) !== ''
            ? numberOf(r[num] ?? null, form, a, i)
            : null
        )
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
  // A row left out is no application, so it cannot carry one of the round's awards.
  for (const { a, reason } of leftRows) {
    if (awarded !== null && awarded(a)) {
      throw new Error(`${src.round}: left-out row "${a.name}" (${reason}) is awarded on the list`);
    }
  }
  const undividedAt = (src.undivided ?? []).map((u) => ({ ...u, at: column(t, u.column) }));
  for (const u of undividedAt) {
    const hits = applicants.map((a) => clean(a.row[u.at] ?? null)).filter((c) => u.match.test(c));
    if (hits.length === 0) continue;
    notes.push(
      `counted: ${src.round} ${hits.length} rows ${u.column} "${hits[0]}" that asked for an ` +
        `amount: ${u.why}`
    );
  }

  // Where the list prints no county, each by-hand row names exactly one of its rows.
  const handOf = new Map<(typeof applicants)[number], SanFranciscoByHand>();
  for (const h of byHandAt) {
    const hits = applicants.filter((a) => clean(a.row[h.at] ?? null) === clean(h.value));
    if (hits.length !== 1) {
      throw new Error(
        `${src.round}: the by-hand San Francisco row "${h.value}" (${h.column}) names ` +
          (hits.length === 0 ? 'no row of the list' : `${hits.length} rows of the list`)
      );
    }
    if (handOf.has(hits[0])) throw new Error(`${src.round}: "${h.value}" is named twice by hand`);
    handOf.set(hits[0], h);
  }
  const sanFrancisco: Row[] = applicants
    .filter((a) => (byHand === null ? a.county === 'SAN FRANCISCO' : handOf.has(a)))
    .map((a, i) => ({
      application: a.number ?? `${src.round}#${i + 1}`,
      name: a.name,
      homes: byHand === null ? a.homes : handOf.get(a)!.homes,
      awarded: awarded === null ? null : awarded(a)
    }));
  const down = src.turnedDown;
  const names = new Set(listed.map((a) => key(a.name)));
  let added = 0;
  for (const d of down?.rows ?? []) {
    if (names.has(key(d.name))) {
      throw new Error(
        `${src.round}: the staff document's "${d.name}" (${down!.page}) is already a row of the ` +
          'list; it would count twice'
      );
    }
    if (!counts(d)) {
      notes.push(`left out: ${src.round} ${d.name}, ${d.status} (${down!.page})`);
      continue;
    }
    added += 1;
    if (d.sanFrancisco) {
      sanFrancisco.push({
        application: `${src.round}#${sanFrancisco.length + 1}`,
        name: d.name,
        homes: d.sanFrancisco.homes,
        awarded: awarded === null ? null : false
      });
    }
    notes.push(
      `added: ${src.round} ${d.name}, ${d.status}` +
        `${d.sanFrancisco ? ', San Francisco row' : ''} (${down!.page})`
    );
  }
  const round: RoundRecord = {
    id: src.round,
    applicationsDue: src.applicationsDue === null ? null : dayOf(src.applicationsDue),
    awarded: dayOf(src.awarded),
    statewide: awarded === null ? null : { applications: applicants.length + added, awards },
    sanFrancisco,
    source: { ...src.source }
  };
  return { round, notes };
}

const outcome = (a: boolean | null): string =>
  a === true ? 'awarded' : a === false ? 'not awarded' : 'undecided';

/**
 * The round with each correction's one row set; one report line per correction. A correction
 * exists to move a row from what its list as read says, so one the reading already agrees with
 * throws: it would otherwise stand silently over a later reading.
 */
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
    if (row.awarded === c.awarded) {
      throw new Error(
        `correction ${c.application}: ${round.id}'s list as read already says ` +
          `${outcome(c.awarded)}; drop the correction`
      );
    }
    const was = outcome(row.awarded);
    row.awarded = c.awarded;
    lines.push(
      `correction: ${round.id} ${c.application} ${row.name} ${outcome(c.awarded)} (${c.page}); ` +
        `the list as read says ${was}`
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
      const left = hand.leftOut ?? [];
      if (left.length > 0) {
        const apps = hand.round.statewide?.applications;
        if (hand.printed === undefined) {
          throw new Error(
            `${src.round}: the by-hand round leaves rows out but gives no count of the rows printed`
          );
        }
        if (hand.printed - left.length !== apps) {
          throw new Error(
            `${src.round}: ${hand.printed} rows printed less ${left.length} left out is ` +
              `${hand.printed - left.length}, not the ${apps} entered`
          );
        }
      }
      report.push(
        `by hand: ${src.round}, entered as printed (${hand.page})`,
        ...(hand.leftOut ?? []).map(
          (l) => `left out: ${src.round} ${l.name}, ${l.reason} (${l.page})`
        )
      );
      continue;
    }
    let parsed: RoundRecord;
    let notes: string[];
    try {
      ({ round: parsed, notes } = readRound(src, read));
    } catch (e) {
      unread.push(src.round);
      report.push(`could not read ${src.round}: ${(e as Error).message}`);
      continue;
    }
    const { round, lines } = correctRound(parsed, corrections);
    const s = round.statewide;
    const supplemental = supplementalsOf(src, read);
    const handLines = (src.sanFranciscoByHand ?? []).map(
      (h) =>
        `by hand: ${src.round} San Francisco row ${h.column} "${h.value}", homes ` +
        `${h.homes ?? 'not printed'} (${h.page})`
    );
    report.push(
      `read ${src.round}: ` +
        (s ? `${s.awards} awards of ${s.applications} applications` : 'award list not held') +
        `; San Francisco ${round.sanFrancisco.length} rows; supplemental allocations left out: ` +
        (supplemental.length === 0 ? '0' : `${supplemental.length} (${supplemental.join(', ')})`),
      ...handLines,
      ...notes,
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
    // Its WAITLIST section (p.4) awards CA-21-760, 600 7th Street, which the held sheet of the
    // 8 December meeting does not.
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

// --- Affordable Housing and Sustainable Communities (state-ahsc) ---

const AHSC = 'state-ahsc';
const SGC_UPLOADS = 'https://sgc.ca.gov/wp-content/uploads';
/** The survey's downloads (funding-rounds surveys/evidence-state.md §C) were fetched on this day. */
const SURVEYED = '2026-11-28';

/**
 * An AHSC round from its Final Score Data workbook: every scored application with the State's
 * "Awarded" outcome, the round's list. The workbook prints no county, so San Francisco's rows are
 * named by hand: the rows whose project the round's staff recommendations place in the City of San
 * Francisco (South San Francisco's 1051 Mission is not one), with the homes printed there. The
 * award day is the Strategic Growth Council meeting that approved the awards; the day applications
 * were due is the staff report's.
 */
function ahscSource(
  n: number,
  file: string,
  sheet: string,
  awardedWords: string[],
  due: string,
  awarded: string,
  sanFranciscoByHand: SanFranciscoByHand[],
  label: string
): ListSource {
  return {
    round: `${AHSC}-${awarded.slice(0, 4)}-r${n}`,
    applicants: { file: `${RF}/c-ahsc-r${n}-scoredata/${file}`, sheet },
    award: { kind: 'status', column: 'Awarded', awarded: awardedWords },
    county: null,
    application: null,
    name: 'Project Name',
    homes: null,
    sanFranciscoByHand,
    applicationsDue: due,
    awarded,
    source: { label, url: `${SGC_UPLOADS}/${file}`, retrieved: SURVEYED }
  };
}

const AHSC_SCORED: ListSource[] = [
  ahscSource(
    6,
    '20220208-AHSC_Round_6_Final_Score_Data.xlsx',
    'Final Scores',
    ['Y'],
    '2021-06-08',
    '2022-01-26',
    [
      { column: 'FAAST PIN', value: '47683', homes: 124, page: 'Attachment A p.1; log row 13' },
      { column: 'FAAST PIN', value: '47838', homes: 80, page: 'Attachment A p.1; log row 51' },
      { column: 'FAAST PIN', value: '47837', homes: 90, page: 'Attachment A p.2; log row 43' },
      { column: 'FAAST PIN', value: '47688', homes: 112, page: 'Attachment A p.1; log row 23' }
    ],
    'SGC, AHSC Round 6 Final Score Data (2022-02-08); San Francisco rows by PIN at the Round 6 ' +
      'Application Log (AHD-HRI AHD County San Francisco), homes at the staff recommendations ' +
      '(Item 6 Attachment A, Total Units); award day the Council meeting of 2022-01-26 (Item 6 ' +
      'staff report, p.1; applications due 2021-06-08, p.4)'
  ),
  ahscSource(
    7,
    '20230929-AHSC_Round_7_Final_Score_Data.xlsx',
    'Final Scores',
    ['Awarded'],
    '2023-04-04',
    '2023-08-30',
    [
      ['Balboa Building A (Balboa Gateway)', 159, 'Table 1'],
      ['Transbay 2', 184, 'Table 1'],
      ['850 Turk Street', 92, 'Table 1'],
      ['160 Freelon', 85, 'Table 2']
    ].map(([value, homes, table]) => ({
      column: 'Project Name',
      value: value as string,
      homes: homes as number,
      page: `Appendix A (updated 9/26/23) p.1, ${table}, Project Location San Francisco`
    })),
    'SGC, AHSC Round 7 Final Score Data (2023-09-27); San Francisco rows and homes at the staff ' +
      'recommendations (Appendix A, Project Location, Total Units); award day the Council meeting ' +
      'of 2023-08-30 (Item 6 staff report, p.1; applications due 2023-04-04, p.2)'
  ),
  ahscSource(
    8,
    '20240912-AHSC_Round_8_Final_Score_Data.xlsx',
    'Final Scores',
    ['Awarded'],
    '2024-03-19',
    '2024-08-22',
    [
      ['160 Freelon', 85, 'p.1, Table 1'],
      ['Sunnydale Block 7', 89, 'p.1, Table 1'],
      ['1939 Market Street', 187, 'p.2, Table 2']
    ].map(([value, homes, at]) => ({
      column: 'Project Name',
      value: value as string,
      homes: homes as number,
      page: `Round 8 Awards and Applications ${at}, Project Jurisdiction San Francisco`
    })),
    'SGC, AHSC Round 8 Final Score Data (updated 2024-09-12); San Francisco rows and homes at the ' +
      'Round 8 Awards and Applications (Project Jurisdiction, Total Units); award day the Council ' +
      'meeting of 2024-08-22 (Item 6 staff report, p.1; applications due 2024-03-19, p.2)'
  ),
  ahscSource(
    9,
    'AHSC_Round_9_Final_Score_Data_.xlsx',
    'Final Scores R9',
    ['Awarded'],
    '2025-05-28',
    '2025-12-10',
    [
      {
        column: 'Project Name',
        value: '1939 Market',
        homes: 187,
        page: 'Attachment A p.1, Table 1'
      },
      {
        column: 'Project Name',
        value: 'Treasure Island IC 4.3',
        homes: 150,
        page: 'Attachment A p.1, Table 1'
      }
    ],
    'SGC, AHSC Round 9 Final Score Data (updated 2026-01-07); San Francisco rows and homes at the ' +
      'staff recommendations (Item 9 Attachment A, Project Jurisdiction, Total Units); award day ' +
      'the Council meeting of 2025-12-10 (Item 9 staff report, p.1; applications due 2025-05-28, p.2)'
  )
];

const ft = (name: string): TurnedDown => ({ name, status: 'failed threshold' });
const nothing = (name: string): TurnedDown => ({ name, status: 'nothing to review' });

/**
 * What each round's score file leaves out or holds that is no application, read at the round's
 * staff document (its table of applications that withdrew, failed threshold review or were deemed
 * ineligible). A "Failed Threshold" with "No application workbook submitted" (or a blank one, or
 * none requested and no location) is a submission with nothing to review.
 */
const AHSC_STAFF: Record<string, Pick<ListSource, 'turnedDown' | 'leftOut'>> = {
  [`${AHSC}-2022-r6`]: {
    turnedDown: {
      page:
        'Item 6 Attachment A p.3, "Applications that withdrew, failed threshold review, or were ' +
        'deemed ineligible"',
      rows: [{ name: '2111 Firestone', status: 'withdrawn' }]
    }
  },
  [`${AHSC}-2023-r7`]: {
    turnedDown: {
      page: 'Appendix A (updated 9/26/23) Table 3, p.2',
      rows: [
        nothing('4-Plex Multifamily'),
        nothing('92130 Connects'),
        ft('Building the Foundation for More Housing'),
        { name: 'Gilded Park Apartments', status: 'withdrawn' },
        // Project Location San Francisco; no unit count in the table.
        { name: 'India Basin', status: 'failed threshold', sanFrancisco: { homes: null } },
        nothing('Livable Communities Initiative'),
        { name: 'Mirka Tower 1', status: 'ineligible' },
        ft('Mission Street, Daly City'),
        ft('Prowell Apartment'),
        nothing('River Road Park'),
        nothing('Roof-Less Huts & Happy Families P.A.T.H'),
        nothing('Roof-Less Huts & Happy Families P.A.T.H'),
        nothing('Shapes'),
        nothing('Shapes'),
        nothing('SLIM-HOMES'),
        nothing('SLIM-HOMES'),
        nothing('Slim-Homes')
      ]
    }
  },
  [`${AHSC}-2024-r8`]: {
    turnedDown: {
      page: 'Round 8 Awards and Applications Table 3, p.3',
      rows: [
        { name: '20th Street Apartments', status: 'withdrawn' },
        ft('CCF Arvin 4th and Walnut'),
        nothing('Linqk Wink, Port'),
        ft('Maple Meadows II'),
        ft('Merriment Village Apartments'),
        // "Failed Threshold, incomplete application", $0 requested, no location given.
        nothing('The Academy'),
        ft('The Residences at Crenshaw Crossing'),
        nothing('Wydam Resort')
      ]
    }
  },
  [`${AHSC}-2025-r9`]: {
    // The score file's one "Failed Threshold" row; Attachment A Table 3 (p.3): "Submitted AHSC
    // application workbook was blank, as a result there is not enough information."
    leftOut: [
      {
        column: 'Project Name',
        match: /^Moody Ridge Fire-Resilient Sustainable$/,
        reason: 'nothing to review'
      }
    ]
  }
};

/** Each source with its round's staff entry; throws on an entry that names no source's round. */
export function withStaff(
  sources: readonly ListSource[],
  staff: Readonly<Record<string, Partial<ListSource>>>
): ListSource[] {
  const ids = new Set(sources.map((s) => s.round));
  for (const k of Object.keys(staff)) {
    if (!ids.has(k)) throw new Error(`staff entry ${k} names no round of the lists`);
  }
  return sources.map((s) => ({ ...s, ...staff[s.round] }));
}

const AHSC_ROUNDS: ListSource[] = withStaff(AHSC_SCORED, AHSC_STAFF);

// --- The Multifamily Housing Program and the Super NOFA (state-prop-1-2026) ---

const PROP1 = 'state-prop-1-2026';
const SR_X = 'sim-realism/state-awards/composer-dl/x';
const HCD = 'https://www.hcd.ca.gov';
const HCD_AWARDED = ['AWARDED', 'AWARD DECLINED', 'DECLINED AWARD'];

/**
 * The programme's rounds, each numbered as the State prints it. The award day is the date of the
 * first State document that announces the round's awards, the list or HCD's release, whichever is
 * earlier; each source names it. The 2025 round open only to Los Angeles fire-disaster projects is
 * not one: the stream leaves it out. No Place Like Home is not one: it awarded counties.
 */
const PROP1_ROUNDS: ListSource[] = [
  {
    round: `${PROP1}-2019-r1`,
    applicants: { file: `${RF}/r2-mhp-r1-list/file.xlsx`, sheet: 'Awardee List' },
    award: { kind: 'amount', column: 'Amount Awarded' },
    county: 'County',
    application: null,
    name: 'Project Name',
    homes: null,
    applicationsDue: '2019-08-20',
    awarded: '2019-12-20',
    source: {
      label:
        'HCD, Multifamily Housing Program 2019 (Round 1) Final Point Score and Awardee List, ' +
        'sheet "Awardee List" (Internet Archive copy of 2020-03-02); award day HCD\'s release of ' +
        '2019-12-20, "Announces $262 Million in Awards"; applications due 2019-08-20 (amended ' +
        'NOFA of 2019-08-01, p.1)',
      url: `${HCD}/grants-funding/active-funding/docs/MHP-2019-Final-Point-Score-and-Awardee.xlsx`,
      retrieved: RETRIEVED
    }
  },
  {
    round: `${PROP1}-2020-r2`,
    applicants: { file: `${RF}/r2-mhp-r2-list/file.xlsx`, sheet: 'Awardee List' },
    award: { kind: 'amount', column: 'Amount Awarded' },
    // Youngs Homes: Ineligible, no county and $0 requested.
    leftOut: [{ column: 'Amount Requested', match: /^0?$/, reason: 'nothing to review' }],
    county: 'County',
    application: null,
    name: 'Project Name',
    homes: null,
    applicationsDue: '2020-03-02',
    awarded: '2020-06-26',
    source: {
      label:
        'HCD, Multifamily Housing Program January 2020 (Round 2) Final Point Score and Awardee ' +
        'List, sheet "Awardee List" (Internet Archive copy of 2020-08-29); award day the list ' +
        "file's own saved date, 2020-06-26 (its document properties): the list prints no date " +
        "and no HCD release announcing it was found; HCD's MHP page did not show the list on " +
        '2 July 2020 and showed it by 28 August 2020 (Internet Archive captures); applications ' +
        'due 2020-03-02 (NOFA of 2020-01-02, p.1)',
      url: `${HCD}/grants-funding/active-funding/mhp/docs/Final_Point_Score_and_Awardee_List.xlsx`,
      retrieved: RETRIEVED
    }
  },
  {
    round: `${PROP1}-2021-r3`,
    applicants: { text: `${SR_X}/mhp3.pdf` },
    award: null,
    county: 'County',
    application: null,
    name: 'Project Name',
    homes: null,
    applicationsDue: '2020-09-15',
    awarded: '2021-01-07',
    source: {
      label:
        'HCD, Multifamily Housing Program Round 3 Final Point Score and Awardee List (FINAL ' +
        "1.7.2021); award day the list's date in its file name, 2021-01-07: HCD's MHP page lists " +
        'it on 2021-01-28, not on 2020-12-23; applications due 2020-09-15 (amended NOFA of ' +
        '2020-08-21, p.1)',
      url:
        `${HCD}/grants-funding/active-funding/mhp/docs/` +
        'MHP_Rd_3_Final_Point_Score_and_Awardee_List_(FINAL%201.7.2021).pdf',
      retrieved: SURVEYED
    }
  },
  {
    round: `${PROP1}-2022-r4`,
    applicants: { text: `${SR_X}/mhp4.pdf` },
    award: null,
    county: 'County',
    application: null,
    name: 'Project Name',
    homes: 'Total Units',
    applicationsDue: '2021-09-29',
    awarded: '2022-02-18',
    source: {
      label:
        'HCD, Multifamily Housing Program Round 4 Final Point Score and Awardee List, as of ' +
        "February 18, 2022; award day the list's date, earlier than HCD's release of 2022-03-10; " +
        'applications due 2021-09-29 (NOFA of 2021-07-23, p.1)',
      url:
        `${HCD}/grants-funding/active-funding/mhp/docs/` +
        'july-2021-round-4-final-point-score-and-awardee-list.pdf',
      retrieved: SURVEYED
    }
  },
  {
    round: `${PROP1}-2023-r1`,
    applicants: { file: `${RF}/r2-mfsn-r1-list/file.xlsx`, sheet: 'Awardee List' },
    award: { kind: 'amount', column: 'Total Award', none: ['N/A'] },
    county: 'County',
    application: 'App #',
    // Its last nine rows, none scored, print the number with a star ("234*").
    numberForm: /^\d+\*?$/,
    rowsUntil: /^Total:/,
    // Eight withdrew; the nine starred rows have no threshold determination, units 0 and no
    // amount requested.
    leftOut: [
      { column: 'Threshold Determination', match: /^Withdraw$/, reason: 'withdrawn' },
      { column: 'Requested Amount', match: /^N\/A$/, reason: 'nothing to review' }
    ],
    name: 'Project Name',
    homes: 'Total Units',
    applicationsDue: '2022-07-12',
    awarded: '2023-02-01',
    source: {
      label:
        'HCD, Multifamily Finance Super NOFA Round 1 Final Point Score and Awardee List, sheet ' +
        '"Awardee List"; award day the list\'s date, "As of February 1, 2023" (the PDF of the same ' +
        'list); applications due 2022-07-12 (NOFA amended 2022-06-10, p.1)',
      url:
        `${HCD}/sites/default/files/docs/grants-and-funding/SuperNOFA/` +
        'msfn-rd-1-final-point-score-and-awardee-listing.xlsx',
      retrieved: RETRIEVED
    }
  },
  {
    round: `${PROP1}-2024-r2`,
    applicants: { file: `${SR}/hcd-mfsn-r2/file.xlsx`, sheet: '2023 MFSN Awards & Applications' },
    award: { kind: 'status', column: 'Award or Application Status', awarded: HCD_AWARDED },
    // 39 rows "INELIGIBLE OR WITHDREW", each with an amount requested: counted, as the list cannot
    // tell an ineligible application, which counts, from a withdrawn one, which does not.
    undivided: [
      {
        column: 'Award or Application Status',
        match: /^INELIGIBLE OR WITHDREW$/,
        why: 'the list cannot tell an ineligible application from a withdrawn one'
      }
    ],
    county: 'Project County',
    application: 'APP NUM',
    numberForm: /^\d+$/,
    name: 'Project Name',
    homes: 'Total Units',
    applicationsDue: '2023-07-12',
    awarded: '2024-04-15',
    source: {
      label:
        'HCD, Multifamily Finance Super NOFA (Round 2) Award and Applicant List, April 15, 2024; ' +
        'its rows "INELIGIBLE OR WITHDREW" that asked for an amount are counted, as the list ' +
        'cannot tell an ineligible application from a withdrawn one; ' +
        "award day the list's date, earlier than HCD's release of 2024-04-17; applications due " +
        '2023-07-12 (NOFA of 2023-05-18, p.7)',
      url: `${HCD}/sites/default/files/docs/grants-and-funding/supernofa/mfsn-r2-award-and-applicant-list.xlsx`,
      retrieved: SURVEYED
    }
  },
  {
    round: `${PROP1}-2025-r3`,
    applicants: { file: `${SR}/hcd-mfsn-r3/file.xlsx`, sheet: 'Sheet1' },
    award: { kind: 'status', column: 'Award and Application Status', awarded: HCD_AWARDED },
    leftOut: [{ column: 'Award and Application Status', match: /^WITHDREW$/, reason: 'withdrawn' }],
    county: 'Project County',
    application: null,
    name: 'Project Name',
    homes: 'Total Units',
    applicationsDue: '2025-04-15',
    awarded: '2025-09-18',
    source: {
      label:
        'HCD, Multifamily Finance Super NOFA (Round 3) Award and Applicant List, September 18, ' +
        "2025; award day the list's date, earlier than HCD's release of 2025-09-22; " +
        'applications due 2025-04-15 (NOFA of 2025-02-13, p.1)',
      url: `${HCD}/sites/default/files/docs/grants-and-funding/supernofa/mfsn-r-3-award-list.xlsx`,
      retrieved: SURVEYED
    }
  },
  {
    round: `${PROP1}-2026-r4`,
    applicants: {
      file: `${RF}/c-mhp-gap-2026-awards/mfsn-2026-mhp-gap-nofa-award-and-applicant-list.xlsx`,
      sheet: 'Sheet1'
    },
    award: { kind: 'status', column: 'Award and Application Status', awarded: HCD_AWARDED },
    leftOut: [{ column: 'Award and Application Status', match: /^WITHDREW$/, reason: 'withdrawn' }],
    county: 'Project County',
    application: null,
    name: 'Project Name',
    homes: 'Total Units',
    applicationsDue: '2026-06-05',
    awarded: '2026-08-11',
    source: {
      label:
        'HCD, Multifamily Finance Super NOFA, MHP Gap NOFA (Round 4) Award and Applicant List, ' +
        'August 21, 2026; award day HCD\'s release of 2026-08-11, "Governor Newsom fast-tracks ' +
        '1,700 new affordable housing units", earlier than the list; applications due 2026-06-05 ' +
        '(NOFA of 2026-04-20, p.2)',
      url:
        `${HCD}/sites/default/files/docs/grants-and-funding/supernofa/` +
        'mfsn-2026-mhp-gap-nofa-award-and-applicant-list.xlsx',
      retrieved: SURVEYED
    }
  }
];

export const LISTS: Readonly<Record<string, readonly ListSource[]>> = {
  [BOND]: BOND_ROUNDS.map(bondSource),
  [AHSC]: AHSC_ROUNDS,
  [PROP1]: PROP1_ROUNDS
};

/**
 * Rows to move from what their list as read says, each with its page. None: every bond round is
 * read from its final list. CA-21-760, 600 7th Street, needs none: the 2021 round 3 final list
 * awards it from the waiting list (p.4, section WAITLIST), which the reading counts.
 */
export const CORRECTIONS: readonly ListCorrection[] = [];

const byHandRound = (
  src: ListSource,
  round: Omit<RoundRecord, 'id' | 'source' | 'awarded' | 'applicationsDue'>
): RoundRecord => ({
  id: src.round,
  applicationsDue: src.applicationsDue === null ? null : dayOf(src.applicationsDue),
  awarded: dayOf(src.awarded),
  ...round,
  source: { ...src.source }
});
const prop1 = (id: string): ListSource => PROP1_ROUNDS.find((s) => s.round === id)!;

/**
 * Lists the script cannot read, entered by hand as printed: the Multifamily Housing Program's
 * Round 3 and Round 4 lists, PDFs whose rows wrap over several lines. A row is an application; it
 * is awarded when its Amount Awarded is more than $0.
 */
export const BY_HAND: readonly ByHandRound[] = [
  {
    round: byHandRound(prop1(`${PROP1}-2021-r3`), {
      statewide: { applications: 79, awards: 17 },
      sanFrancisco: [
        { application: `${PROP1}-2021-r3#1`, name: '180 Jones Street', homes: null, awarded: true },
        { application: `${PROP1}-2021-r3#2`, name: '78 Haight Street', homes: null, awarded: true },
        {
          application: `${PROP1}-2021-r3#3`,
          name: 'Hunters View Phase III',
          homes: null,
          awarded: false
        }
      ]
    }),
    page:
      'MHP Round 3 Final Point Score and Awardee List, pp.1-3: 92 rows, 17 with an amount ' +
      "awarded, their sum the Total row's $205,676,118, less the 13 rows of p.3 whose county, " +
      'area and amount requested read "Unable to Verify"; San Francisco p.1 (180 Jones Street ' +
      '$15,395,000, 78 Haight Street $5,618,262) and p.2 (Hunters View Phase III $0); no units',
    printed: 92,
    leftOut: [
      'Bakersfield At Home Project',
      'El Centro Senior Housing',
      'Homes for Healthy Living',
      'Housing',
      "Khali Donna Garden's",
      'N.E.E.D.S Housing Program',
      'Packing House Lofts and Performing Arts Theater',
      'Royalty Assisted Living, LLC',
      'Tatiana Miller',
      'Jah Solutions Group, Inc.',
      'Joe B',
      '224 MHP',
      'Forward Community Services'
    ].map((name) => ({
      name,
      reason: 'nothing to review' as const,
      page: 'p.3, amount requested "Unable to Verify"'
    }))
  },
  {
    round: byHandRound(prop1(`${PROP1}-2022-r4`), {
      statewide: { applications: 88, awards: 20 },
      sanFrancisco: [
        {
          application: `${PROP1}-2022-r4#1`,
          name: '4200 Geary Boulevard',
          homes: 98,
          awarded: true
        }
      ]
    }),
    page:
      'MHP Round 4 Final Point Score and Awardee List, pp.1-4: 91 rows, 20 with an amount ' +
      "awarded, their sum the Total row's $223,743,262, less one withdrawn and two with $0 " +
      'requested; San Francisco p.1 (4200 Geary Boulevard, 98 total units, $20,000,000)',
    printed: 91,
    leftOut: [
      { name: 'Ulric II Apartments', reason: 'withdrawn', page: 'p.2, "Withdrew"' },
      {
        name: 'Helping Hands for Unhoused',
        reason: 'nothing to review',
        page: 'p.3, $0 requested, county "Unable to Verify"'
      },
      {
        name: 'Vista View Park',
        reason: 'nothing to review',
        page: 'p.4, $0 requested, county "Unable to Verify"'
      }
    ]
  }
];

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
