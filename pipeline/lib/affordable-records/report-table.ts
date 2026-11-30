/**
 * The "1) Financing Updates" table of MOHCD's 109.3 reports of CY2023 Q4 to CY2024 Q4, read from
 * `pdftotext -layout` text by column position: one draft entry per project row, with its page.
 *
 * Columns are found from the header's labels (Status, Name, Number, Street, # Units, Dist.,
 * Source, the loan committee approval, three amount / per-unit / date groups, the State applied
 * and awarded columns, the TCAC/CDLAC amount and status, the TCO and the summary). A text run is
 * put in the column whose label centre is nearest its own centre. A row is the line holding its
 * homes and district, with the lines around it up to the longest blank run before the next row.
 *
 * The loan amounts are given raw (`printedLoans`): their column, the type printed over the first
 * (the others print none), dollars, per-unit text and date text. `tableLoans` shapes them as R1's
 * table of approvals: the latest amount a loan of the kind its type names, the earlier amounts
 * `untyped`, and the latest gap amount the City's total. What an amount contains (`includes`) is
 * marked in the transcription, which sees the record's other reports; here it is always [].
 *
 * CLI: npx tsx pipeline/lib/affordable-records/report-table.ts <report.txt> <report id>
 * Prints the drafts as JSON. Exit 2 on bad arguments.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type {
  MohcdReportEntry,
  TranscribedLoan,
  UntypedAmount
} from '../../enrichment/mohcd-reports-schema';
import { REPORT_STATUSES } from './report-statuses';
import type { LoanKind } from './types';

export interface PrintedLoan {
  /** 1 to 3, left to right. */
  column: number;
  /** The "Most Recent Loan Committee Approval" type over column 1; null on the others. */
  type: string | null;
  dollars: number;
  perUnit: string | null;
  printed: string;
  /** The first of the latest month printed, YYYY-MM-DD; null when none reads. */
  day: string | null;
}

/** The loan kind a printed approval type names; null for one that names none (rehabilitation). */
export function kindOfType(type: string): LoanKind | null {
  const t = type.toLowerCase();
  if (t.includes('rehabilitation')) return null;
  if (t.includes('additional gap')) return 'additionalGap';
  if (t.includes('final gap')) return 'finalGap';
  if (t.includes('preliminary gap')) return 'preliminaryGap';
  if (t.includes('acquisition')) return 'acquisition';
  if (t.includes('predevelopment')) return 'predevelopment';
  return null;
}

const GAPS: readonly LoanKind[] = ['preliminaryGap', 'finalGap', 'additionalGap'];
const usd = (n: number): string => n.toLocaleString('en-US');
const perHomeOf = (s: string | null): number | null =>
  s !== null && /^\d{1,3}(,\d{3})*$/.test(s) ? Number(s.replace(/,/g, '')) : null;

/**
 * R1's table of approvals from a row's printed amounts: the first (latest) amount is a loan of the
 * kind its type names, on the first of the latest month printed; the earlier ones are untyped,
 * counted back from it; a latest gap amount is the City's total. Two amounts of one approval under
 * a type naming predevelopment and a preliminary gap, the first with no dollars per home, are that
 * pair of loans. A latest amount with no kind or no date gives no loan and no untyped amounts, and
 * so does a type cell that starts with a digit: there the columns were misread (an amount sits in
 * the type cell, as on CY2024 Q1 p. 6, where 967 Mission prints no type), so the row is left to the
 * hand transcription.
 */
export function tableLoans(printed: PrintedLoan[]): {
  loans: TranscribedLoan[];
  untyped: UntypedAmount[];
  cityTotal: number | null;
} {
  const none = { loans: [], untyped: [], cityTotal: null };
  const [latest, ...earlier] = printed;
  if (latest === undefined || latest.column !== 1 || latest.type === null) return none;
  const type = latest.type;
  const kind = kindOfType(type);
  if (kind === null || latest.day === null || /^\d/.test(type)) return none;
  const first = earlier[0];
  if (
    kind === 'preliminaryGap' &&
    /predevelopment/i.test(type) &&
    perHomeOf(latest.perUnit) === null &&
    first !== undefined &&
    first.day === latest.day &&
    perHomeOf(first.perUnit) !== null
  ) {
    return {
      loans: [
        {
          kind: 'predevelopment',
          approved: latest.day,
          dollars: latest.dollars,
          printed: `${type} ${usd(latest.dollars)} ${latest.printed}`,
          includes: []
        },
        {
          kind: 'preliminaryGap',
          approved: first.day,
          dollars: first.dollars,
          printed: `${type} ${usd(first.dollars)} ${first.perUnit} ${first.printed}`,
          includes: []
        }
      ],
      untyped: [],
      cityTotal: null
    };
  }
  const untyped: UntypedAmount[] = [];
  earlier.slice(0, 2).forEach((a, i) => {
    if (a.day === null) return;
    const perHome = perHomeOf(a.perUnit);
    untyped.push({
      approved: a.day,
      dollars: a.dollars,
      perHome,
      column: (i + 1) as 1 | 2,
      latest: kind,
      printed: `${usd(a.dollars)} ${perHome === null ? '' : `${usd(perHome)} `}${a.printed}`.trim(),
      includes: []
    });
  });
  return {
    loans: [
      {
        kind,
        approved: latest.day,
        dollars: latest.dollars,
        printed: `${type} ${usd(latest.dollars)} ${latest.printed}`.trim(),
        includes: []
      }
    ],
    untyped,
    cityTotal: GAPS.includes(kind) ? latest.dollars : null
  };
}

export type FinancingRow = Partial<MohcdReportEntry> & {
  printedLoans: PrintedLoan[];
  /** Every column's text as printed, by column name. */
  printed: Record<string, string>;
};

interface Run {
  start: number;
  end: number;
  text: string;
}

const MONTHS: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12
};

/** The first of the latest month printed ("Jan. 2019 (amended Mar. 2021)" gives 2021-03-01). */
export function latestMonthDay(text: string): string | null {
  let best: number | null = null;
  for (const m of text.matchAll(/\b([A-Za-z]{3,9})\.?\s+(\d{4})\b/g)) {
    const month = MONTHS[m[1].slice(0, 3).toLowerCase()];
    if (!month) continue;
    const key = Number(m[2]) * 100 + month;
    if (best === null || key > best) best = key;
  }
  for (const m of text.matchAll(/\b(\d{1,2})\/\d{1,2}\/(\d{4})\b/g)) {
    const key = Number(m[2]) * 100 + Number(m[1]);
    if (best === null || key > best) best = key;
  }
  if (best === null) return null;
  const y = Math.floor(best / 100);
  const mo = best % 100;
  return `${y}-${String(mo).padStart(2, '0')}-01`;
}

const AMOUNT = /^\$?\d{1,3}(?:,\d{3})+$/;

/** Runs of text apart by two spaces; a run joining an amount and a word at one space is split. */
function runs(line: string): Run[] {
  const out: Run[] = [];
  for (const m of line.matchAll(/\S+(?: \S+)*/g)) {
    const words = [...m[0].matchAll(/\S+/g)].map((w) => ({
      start: m.index + w.index,
      text: w[0]
    }));
    let cur: { start: number; text: string } | null = null;
    let prev = '';
    for (const w of words) {
      const cut =
        cur !== null &&
        ((AMOUNT.test(prev) && /^[A-Za-z]/.test(w.text)) ||
          (/[A-Za-z)]$/.test(prev) && AMOUNT.test(w.text)));
      if (cur === null || cut) {
        if (cur) out.push({ start: cur.start, end: cur.start + cur.text.length, text: cur.text });
        cur = { start: w.start, text: w.text };
      } else {
        cur.text = line.slice(cur.start, w.start + w.text.length);
      }
      prev = w.text;
    }
    if (cur) out.push({ start: cur.start, end: cur.start + cur.text.length, text: cur.text });
  }
  return out;
}

const centre = (r: Run): number => (r.start + r.end) / 2;
const overlaps = (a: Run, b: Run): boolean => a.start < b.end && b.start < a.end;

/** The header's columns, each a name and a centre, left to right. */
function columnsOf(header: string[]): { name: string; at: number }[] {
  const all = header.flatMap(runs);
  const has = (re: RegExp) => all.filter((r) => re.test(r.text));
  const numbers = has(/^Number$/);
  const applied = has(/^Applied For$/);
  const awardedLabels = has(/^Awarded$/);
  const tco = has(/^Actual TCO$/);
  const awarded = awardedLabels.filter((r) => !tco.some((t) => overlaps(r, t)));
  const found: { kind: string; at: number }[] = [];
  const add = (kind: string, rs: Run[]) => rs.forEach((r) => found.push({ kind, at: centre(r) }));
  add('status', has(/^Status$/));
  add('name', has(/^Name$/));
  add('streetNumber', numbers);
  add(
    'street',
    has(/^Street$/).filter((r) => !numbers.some((n) => overlaps(r, n)))
  );
  add('units', has(/^# Units$/));
  add('district', has(/^Dist\.$/));
  add('procurement', has(/^Source$/));
  add('loanType', has(/^(Approval|Committee Approval)$/));
  add('perUnit', has(/^Subsidy Amt\.$/));
  add('loanDate', has(/^(Date|LC Approval Date)$/));
  add(
    'amount',
    has(/^Amount$/).filter((r) => ![...applied, ...awarded].some((a) => overlaps(r, a)))
  );
  add('appliedAmount', applied);
  add('awardedAmount', awarded);
  add('type', has(/^Type$/));
  add('tco', tco);
  add('summary', has(/^Summary \/ Causes of Delay$/));
  found.sort((a, b) => a.at - b.at);
  const seen: Record<string, number> = {};
  const named = (kind: string, n: number): string => {
    switch (kind) {
      case 'status':
        return ['status', 'appliedStatus', 'tcacStatus'][n] ?? `status${n}`;
      case 'amount':
        return n < 3 ? `loanAmount${n + 1}` : 'tcacAmount';
      case 'type':
        return n < 2 ? `appliedType${n + 1}` : `awardedType${n - 1}`;
      case 'perUnit':
      case 'loanDate':
      case 'appliedAmount':
      case 'awardedAmount':
        return `${kind}${n + 1}`;
      default:
        return kind;
    }
  };
  return found.map((f) => {
    const n = seen[f.kind] ?? 0;
    seen[f.kind] = n + 1;
    return { name: named(f.kind, n), at: f.at };
  });
}

/**
 * The procurement and type cells sit side by side and both wrap, so a line can join the end of
 * one ("Acquisition NOFA") to the start of the other ("and Acquisition") at a single space. A run
 * put in either column is split word by word at the midpoint between the two columns' centres;
 * any other run keeps its one column.
 */
function splitAtTypeCell(cols: { name: string; at: number }[], r: Run): [string, string][] {
  const name = columnOf(cols, r);
  const proc = cols.find((c) => c.name === 'procurement');
  const type = cols.find((c) => c.name === 'loanType');
  if ((name !== 'procurement' && name !== 'loanType') || !proc || !type) return [[name, r.text]];
  const mid = (proc.at + type.at) / 2;
  const left: string[] = [];
  const right: string[] = [];
  let at = r.start;
  for (const w of r.text.split(' ')) {
    (at + w.length / 2 < mid ? left : right).push(w);
    at += w.length + 1;
  }
  const out: [string, string][] = [];
  if (left.length) out.push(['procurement', left.join(' ')]);
  if (right.length) out.push(['loanType', right.join(' ')]);
  return out;
}

function columnOf(cols: { name: string; at: number }[], r: Run): string {
  const c = centre(r);
  let best = cols[0];
  for (const col of cols) if (Math.abs(col.at - c) < Math.abs(best.at - c)) best = col;
  return best.name;
}

const clean = (s: string): string => s.replace(/\s+/g, ' ').trim();
const dollarsOf = (s: string | undefined): number | null =>
  s && AMOUNT.test(s.trim()) ? Number(s.replace(/[$,]/g, '')) : null;

/**
 * The draft's stage: what REPORT_STATUSES gives the status cell as read. A cell the table lacks
 * (the layout stacks the reports' rotated group labels into it, or leaves it blank) or one naming
 * no stage gives none: the transcriber enters the status and stage by hand, and the build fails on
 * a status the table lacks.
 */
export function draftStage(status: string): MohcdReportEntry['stage'] | undefined {
  return Object.hasOwn(REPORT_STATUSES, status)
    ? (REPORT_STATUSES[status].stage ?? undefined)
    : undefined;
}

function pageRows(page: string, pageNo: number, report: string): FinancingRow[] {
  const all = page.split('\n');
  // The unit totals printed under the last row end the table.
  const end = all.findIndex((l) => /\bTOTAL UNITS\b/.test(l));
  const lines = (end < 0 ? all : all.slice(0, end)).map((l) =>
    /^\s*Page \d+ of \d+\s*$/.test(l) ? '' : l
  );
  const statusLine = lines.findIndex((l) => /^\s*Status\s{2,}Name\b/.test(l));
  if (statusLine < 0) return [];
  // The header: from the group-heading line above "Status ... Name" to the last label line.
  let top = statusLine;
  while (
    top > 0 &&
    lines[top - 1].trim() !== '' &&
    !/Financing Updates|^Q\d|^\w+ \d/.test(lines[top - 1])
  )
    top--;
  let bottom = statusLine;
  while (
    bottom + 1 < lines.length &&
    lines[bottom + 1].trim() !== '' &&
    !/^\s*(COMPLETE|CONSTRUCTION|PRE)/i.test(lines[bottom + 1])
  )
    bottom++;
  const cols = columnsOf(lines.slice(top, bottom + 1));
  const body = lines.slice(bottom + 1).map((l) => {
    const cells: Record<string, string[]> = {};
    for (const r of runs(l)) {
      for (const [name, text] of splitAtTypeCell(cols, r)) (cells[name] ??= []).push(text);
    }
    return cells;
  });
  const anchors = body
    .map((c, i) => ({ c, i }))
    .filter(
      ({ c }) =>
        c.units?.length === 1 &&
        /^(\d+|N\/A)$/.test(c.units[0]) &&
        c.district?.length === 1 &&
        /^(\d+|Var\.)$/.test(c.district[0])
    )
    .map(({ i }) => i);
  const blank = (i: number) => Object.keys(body[i]).length === 0;
  const cutBetween = (a: number, b: number): number => {
    // The start of the longest blank run between two anchors; its middle when the run is long.
    let best = Math.floor((a + b) / 2) + 1;
    let bestLen = -1;
    for (let i = a + 1; i < b;) {
      if (!blank(i)) {
        i++;
        continue;
      }
      let j = i;
      while (j < b && blank(j)) j++;
      if (j - i > bestLen) {
        bestLen = j - i;
        best = i + Math.ceil((j - i) / 2);
      }
      i = j;
    }
    return best;
  };
  const rows: FinancingRow[] = [];
  anchors.forEach((a, k) => {
    const from = k === 0 ? 0 : cutBetween(anchors[k - 1], a);
    const to = k + 1 < anchors.length ? cutBetween(a, anchors[k + 1]) : body.length;
    const cells: Record<string, string[]> = {};
    for (let i = from; i < to; i++) {
      for (const [name, texts] of Object.entries(body[i])) (cells[name] ??= []).push(...texts);
    }
    const printed: Record<string, string> = {};
    for (const [name, texts] of Object.entries(cells)) printed[name] = clean(texts.join(' '));
    const loans: PrintedLoan[] = [];
    for (const n of [1, 2, 3]) {
      const dollars = dollarsOf(printed[`loanAmount${n}`]);
      if (dollars === null) continue;
      const date = printed[`loanDate${n}`] ?? '';
      loans.push({
        column: n,
        type: n === 1 ? (printed.loanType ?? null) : null,
        dollars,
        perUnit: printed[`perUnit${n}`] ?? null,
        printed: date,
        day: latestMonthDay(date)
      });
    }
    const status = printed.status ?? '';
    const table = tableLoans(loans);
    const tcac = [printed.tcacAmount, printed.tcacStatus].filter((x) => x).join(' ');
    rows.push({
      report,
      page: pageNo,
      project: printed.name ?? '',
      address: [printed.streetNumber, printed.street].filter((x) => x).join(' ') || null,
      homes: /^\d+$/.test(printed.units ?? '') ? Number(printed.units) : null,
      status,
      stage: draftStage(status),
      procurement: printed.procurement ?? null,
      bondStatus: tcac || null,
      loans: table.loans,
      untyped: table.untyped,
      cityTotal: table.cityTotal,
      printedLoans: loans,
      printed
    });
  });
  return rows;
}

/** The "1) Financing Updates" table of the CY2022 Q4 to CY2024 layout, read by column position
 *  from pdftotext -layout text, one draft entry per project row with its page. CLI prints JSON. */
export function financingRows(layoutText: string, report: string): FinancingRow[] {
  return layoutText
    .split('\f')
    .flatMap((page, i) => (/Financing Updates/.test(page) ? pageRows(page, i + 1, report) : []));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [file, report] = process.argv.slice(2);
  if (!file || !report) {
    console.error('usage: report-table.ts <report.txt> <report id>');
    process.exit(2);
  }
  console.log(JSON.stringify(financingRows(readFileSync(file, 'utf8'), report), null, 2));
}
