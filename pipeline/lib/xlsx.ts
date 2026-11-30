// Reading one sheet of an .xlsx workbook (an OOXML zip). Pure TS over fflate; no styles, formulas
// or dates: a cell is its text or its number.
import { strFromU8, unzipSync } from 'fflate';

export type XlsxCell = string | number | null;

const ENTITIES: Record<string, string> = {
  '&lt;': '<',
  '&gt;': '>',
  '&amp;': '&',
  '&quot;': '"',
  '&apos;': "'"
};
const unescapeXml = (s: string) => s.replace(/&(?:lt|gt|amp|quot|apos);/g, (m) => ENTITIES[m]);

const attr = (tag: string, name: string): string | null => {
  const m = new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(tag);
  return m ? unescapeXml(m[1]) : null;
};

/** All `<t>` texts of a fragment joined; phonetic runs (`<rPh>`) are left out. */
function textOf(xml: string): string {
  const body = xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '');
  let out = '';
  for (const m of body.matchAll(/<t\b[^>]*?(?:\/>|>([\s\S]*?)<\/t>)/g)) out += m[1] ?? '';
  return unescapeXml(out);
}

/** `A` is 0, `Z` 25, `AA` 26. */
function columnIndex(ref: string): number {
  let n = 0;
  for (const ch of ref.replace(/[^A-Z]/g, '')) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function sharedStrings(xml: string): string[] {
  return [...xml.matchAll(/<si\b[^>]*?(?:\/>|>([\s\S]*?)<\/si>)/g)].map((m) => textOf(m[1] ?? ''));
}

function rowsOf(sheetXml: string, shared: string[]): XlsxCell[][] {
  const rows: XlsxCell[][] = [];
  for (const rm of sheetXml.matchAll(/<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const row: XlsxCell[] = [];
    for (const cm of (rm[1] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = attr(cm[1], 'r');
      if (ref === null) continue;
      const type = attr(cm[1], 't');
      const body = cm[2] ?? '';
      const v = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(body)?.[1];
      let cell: XlsxCell = null;
      if (type === 's') cell = v === undefined ? null : (shared[Number(v)] ?? null);
      else if (type === 'inlineStr')
        cell = textOf(/<is\b[^>]*>([\s\S]*?)<\/is>/.exec(body)?.[1] ?? '');
      else if (type === 'str') cell = v === undefined ? null : unescapeXml(v);
      else if (v !== undefined && v.trim() !== '' && Number.isFinite(Number(v))) cell = Number(v);
      const c = columnIndex(ref);
      while (row.length <= c) row.push(null);
      row[c] = cell;
    }
    rows.push(row);
  }
  return rows;
}

/** The sheet's rows after the first, keyed by the first row's text; throws `no sheet "<name>"`. */
export function sheetRecords(xlsx: Uint8Array, sheet: string): Record<string, XlsxCell>[] {
  return readSheet(xlsx, sheet).records;
}

/** The first row's texts (the column names); throws `no sheet "<name>"`. */
export function sheetHeader(xlsx: Uint8Array, sheet: string): string[] {
  return readSheet(xlsx, sheet).header;
}

/** Every row the sheet holds, the first included, each cell at its column index. */
export function sheetRows(xlsx: Uint8Array, sheet: string): XlsxCell[][] {
  return readSheet(xlsx, sheet).rows;
}

function readSheet(
  xlsx: Uint8Array,
  sheet: string
): { header: string[]; records: Record<string, XlsxCell>[]; rows: XlsxCell[][] } {
  const keep = new Set(['xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/sharedStrings.xml']);
  const base = unzipSync(xlsx, { filter: (f) => keep.has(f.name) });
  const workbook = base['xl/workbook.xml'];
  const rels = base['xl/_rels/workbook.xml.rels'];
  if (!workbook || !rels)
    throw new Error('not a workbook: no xl/workbook.xml or its relationships');
  let rid: string | null = null;
  for (const m of strFromU8(workbook).matchAll(/<sheet\b([^>]*?)\/?>/g)) {
    if (attr(m[1], 'name') === sheet) rid = attr(m[1], 'r:id');
  }
  if (rid === null) throw new Error(`no sheet "${sheet}"`);
  let target: string | null = null;
  for (const m of strFromU8(rels).matchAll(/<Relationship\b([^>]*?)\/?>/g)) {
    if (attr(m[1], 'Id') === rid) target = attr(m[1], 'Target');
  }
  if (target === null) throw new Error(`sheet "${sheet}" has no relationship ${rid}`);
  const part = target.startsWith('/') ? target.slice(1) : `xl/${target}`;
  const sheetBytes = unzipSync(xlsx, { filter: (f) => f.name === part })[part];
  if (!sheetBytes) throw new Error(`sheet "${sheet}": part ${part} is missing`);
  const shared = base['xl/sharedStrings.xml']
    ? sharedStrings(strFromU8(base['xl/sharedStrings.xml']))
    : [];
  const rows = rowsOf(strFromU8(sheetBytes), shared);
  const [head, ...rest] = rows;
  if (!head) return { header: [], records: [], rows };
  const keys = head.map((h) => (h === null ? null : String(h)));
  const records = rest.map((row) => {
    const rec: Record<string, XlsxCell> = {};
    keys.forEach((k, i) => {
      if (k !== null) rec[k] = row[i] ?? null;
    });
    return rec;
  });
  return { header: keys.filter((k): k is string => k !== null), records, rows };
}
