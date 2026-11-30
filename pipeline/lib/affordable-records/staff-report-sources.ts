/**
 * The sources table of a State staff report, read from its `pdftotext -layout` text: the
 * two-column "Construction Financing / Permanent Financing" table split at the column gap, each
 * source a name and whole dollars, with the footnotes printed under it.
 *
 * CLI: npx tsx pipeline/lib/affordable-records/staff-report-sources.ts <report .txt>...
 * Prints a JSON array of draft StaffReportEntry, one per file, read with the source.txt beside
 * it; a column whose sources do not sum to its own printed TOTAL, or a column printed without one
 * whose sources exceed the permanent TOTAL, is named on stderr. The drafts are
 * checked by hand against the PDF before they enter staff-reports.json. Exit 2 on no arguments.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { StaffReportEntry, StaffSource } from '../../enrichment/staff-reports-schema';

export interface SourcesTable {
  page: number;
  construction: StaffSource[];
  permanent: StaffSource[];
  footnotes: string[];
}

interface Cell {
  label: string;
  dollars: number | null;
}

const SUPERSCRIPT: Record<string, string> = {
  '1': '¹',
  '2': '²',
  '3': '³',
  '4': '⁴',
  '5': '⁵',
  '6': '⁶',
  '7': '⁷',
  '8': '⁸',
  '9': '⁹'
};
/** A footnote mark standing alone: a digit the text extract set apart, a superscript, or stars. */
const MARK = /^(?:\d|[¹²³⁴⁵⁶⁷⁸⁹]|\*{1,3})$/;
const PAGE_FOOTER = /^\s*CA-\d{2}-\d{3}\s{2,}\d+\s{2,}/;

const superscript = (mark: string): string => mark.replace(/\d/g, (d) => SUPERSCRIPT[d] ?? d);

function cell(text: string): Cell {
  const m = /^(.*?)\s*\$([\d,]+)$/.exec(text);
  if (!m) return { label: text, dollars: null };
  return { label: m[1], dollars: Number(m[2].replace(/,/g, '')) };
}

/** A table line split at the column gap: runs of text apart by two spaces, by where they start. */
function split(line: string, rightStart: number): [Cell | null, Cell | null] {
  const left: string[] = [];
  const right: string[] = [];
  for (const m of line.matchAll(/\S+(?: \S+)*/g)) {
    (m.index >= rightStart - 2 ? right : left).push(m[0]);
  }
  return [left.length ? cell(left.join(' ')) : null, right.length ? cell(right.join(' ')) : null];
}

/**
 * A column's cells as sources. A mark printed with the amount and the label on the next line
 * (CA-20-545) is joined to it after the label; a mark alone above a source is put before its
 * label (CA-19-509); a label with no amount above a source is the first part of its name.
 */
function column(cells: Cell[]): { sources: StaffSource[]; total: number | null } {
  const sources: StaffSource[] = [];
  let total: number | null = null;
  let amount: { mark: string; dollars: number } | null = null;
  let markAbove: string | null = null;
  let wrapped: string | null = null;
  const push = (label: string, dollars: number) => {
    let name = wrapped ? `${wrapped} ${label}` : label;
    if (markAbove) name = superscript(markAbove) + name;
    sources.push({ name, dollars, note: null });
    wrapped = null;
    markAbove = null;
  };
  for (const c of cells) {
    if (/^total$/i.test(c.label)) {
      total = c.dollars;
      continue;
    }
    if (c.dollars !== null) {
      if (c.label === '' || MARK.test(c.label)) amount = { mark: c.label, dollars: c.dollars };
      else push(c.label, c.dollars);
    } else if (MARK.test(c.label)) {
      markAbove = c.label;
    } else if (amount) {
      push(c.label + superscript(amount.mark), amount.dollars);
      amount = null;
    } else {
      wrapped = wrapped ? `${wrapped} ${c.label}` : c.label;
    }
  }
  return { sources, total };
}

/** The table and the printed TOTAL of each column, or null when the text has no table. */
export function readTable(
  layoutText: string
): (SourcesTable & { totals: { construction: number | null; permanent: number | null } }) | null {
  const lines = layoutText.split('\n');
  const head = lines.findIndex((l) => /Construction Financing\s+Permanent Financing/.test(l));
  if (head < 0) return null;
  const page =
    1 +
    (lines
      .slice(0, head + 1)
      .join('\n')
      .match(/\f/g)?.length ?? 0);
  let k = head + 1;
  let rightStart = lines[head].indexOf('Permanent Financing') - 10;
  const sub = /^\s*Source\s+Amount\s+(Source)\s+Amount/.exec(lines[k] ?? '');
  if (sub) {
    rightStart = lines[k].lastIndexOf('Source');
    k++;
  }
  const left: Cell[] = [];
  const right: Cell[] = [];
  for (; k < lines.length; k++) {
    const l = lines[k];
    if (l.trim() === '' || l.includes('\f') || PAGE_FOOTER.test(l) || /^\s*\*/.test(l)) break;
    const [a, b] = split(l, rightStart);
    if (a) left.push(a);
    if (b) right.push(b);
  }
  const footnotes: string[] = [];
  for (let n = 0; k < lines.length && n < 12; k++, n++) {
    const t = lines[k].replace(/\s+/g, ' ').trim();
    if (/^Determination of Credit/.test(t) || lines[k].includes('\f')) break;
    if (/^\d$/.test(t)) {
      const next = lines[k + 1]?.replace(/\s+/g, ' ').trim();
      if (next) footnotes.push(superscript(t) + next);
      k++;
      n++;
    } else if (/^(?:[¹²³⁴⁵⁶⁷⁸⁹]|\*\*)/.test(t)) {
      footnotes.push(t);
    }
  }
  const c = column(left);
  const p = column(right);
  return {
    page,
    construction: c.sources,
    permanent: p.sources,
    footnotes,
    totals: { construction: c.total, permanent: p.total }
  };
}

/** The two-column sources table of a staff report's layout text; null when it has none. */
export function sourcesTable(layoutText: string): SourcesTable | null {
  const t = readTable(layoutText);
  if (!t) return null;
  return {
    page: t.page,
    construction: t.construction,
    permanent: t.permanent,
    footnotes: t.footnotes
  };
}

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December'
];
const ORDINALS: Record<string, number> = { First: 1, Second: 2, Third: 3, Fourth: 4 };

/** A source.txt's `key: value` lines. */
function sourceFields(text: string): Map<string, string> {
  const m = new Map<string, string>();
  for (const line of text.split('\n')) {
    const r = /^([a-z-]+):\s*(.*)$/.exec(line.trim());
    if (r && !m.has(r[1])) m.set(r[1], r[2].trim());
  }
  return m;
}

/**
 * A draft entry: the header's meeting day, project, address, homes and credit (a "<year> First
 * Round" header is 9%, a bond project 4%), the 9% round as printed, the table, and the
 * source.txt's address (the address fetched from when it has one) and day. A source whose name
 * carries a footnote mark has that footnote, as printed, for its note.
 */
export function draftEntry(
  layoutText: string,
  sourceTxt: string,
  file: string
): { entry: StaffReportEntry; problems: string[] } {
  const problems: string[] = [];
  const head = layoutText.split('\n').slice(0, 8).join('\n');
  const day = new RegExp(`^\\s*(${MONTHS.join('|')}) (\\d{1,2}), (\\d{4})\\s*$`, 'm').exec(head);
  const meeting = day
    ? `${day[3]}-${String(MONTHS.indexOf(day[1]) + 1).padStart(2, '0')}-${day[2].padStart(2, '0')}`
    : '';
  if (!day) problems.push('no meeting day in the header');
  const round = /^\s*(\d{4}) (First|Second|Third|Fourth) Round\s*$/m.exec(head);
  const field = (re: RegExp) => re.exec(layoutText)?.[1].trim() ?? null;
  const application = field(/Project Number\s+(CA-\d{2}-\d{3})/) ?? '';
  const homes = field(/Total # of Units:\s+(\d+)/);
  const src = sourceFields(sourceTxt);
  const t = readTable(layoutText);
  if (!t) problems.push('no sources table');
  for (const col of ['construction', 'permanent'] as const) {
    if (!t) break;
    const sum = t[col].reduce((s, x) => s + x.dollars, 0);
    const total = t.totals[col];
    const permanent = t.totals.permanent;
    if (total !== null && sum !== total) problems.push(`${col} sums to ${sum}, TOTAL ${total}`);
    else if (total === null && permanent !== null && sum > permanent) {
      problems.push(`${col} sums to ${sum}, above the permanent TOTAL ${permanent}`);
    }
  }
  /** A source whose name carries a mark takes the footnote printed with that mark as its note. */
  const noted = (s: StaffSource): StaffSource => {
    const mark = /[¹²³⁴⁵⁶⁷⁸⁹]|\*\*/.exec(s.name)?.[0];
    const foot = mark ? t?.footnotes.find((f) => f.startsWith(mark)) : undefined;
    return foot ? { ...s, note: `footnote: ${foot}` } : s;
  };
  const retrieved = src.get('retrieved') ?? src.get('url-checked')?.slice(0, 10) ?? '';
  const entry: StaffReportEntry = {
    application,
    meeting,
    project: field(/Project Name\s+(.+)/) ?? '',
    address: field(/Site Address:\s+(.+?)(?:\s{2,}|$)/m),
    homes: homes === null ? null : Number(homes),
    credit: round ? '9%' : '4%',
    round: round ? ORDINALS[round[2]] : null,
    roundPrinted: round ? `${round[1]} ${round[2]} Round` : '',
    file,
    url: src.get('fetched-from') ?? src.get('url') ?? '',
    retrieved,
    page: t?.page ?? 1,
    construction: (t?.construction ?? []).map(noted),
    permanent: (t?.permanent ?? []).map(noted),
    roundSource: null,
    cityLease: null
  };
  return { entry, problems };
}

function main(args: string[]): number {
  if (args.length === 0) {
    console.error('usage: staff-report-sources.ts <report .txt>...');
    return 2;
  }
  const out: StaffReportEntry[] = [];
  for (const path of args) {
    const sourcePath = join(dirname(path), 'source.txt');
    const rel = /evidence\/downloads\/.*$/.exec(resolve(path))?.[0] ?? path;
    const { entry, problems } = draftEntry(
      readFileSync(path, 'utf8'),
      existsSync(sourcePath) ? readFileSync(sourcePath, 'utf8') : '',
      rel.replace(/\.txt$/, '.pdf')
    );
    for (const p of problems) console.error(`${entry.application || path}: ${p}`);
    out.push(entry);
  }
  console.log(JSON.stringify(out, null, 2));
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
