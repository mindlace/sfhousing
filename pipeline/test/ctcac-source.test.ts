import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { readLock } from '../lib/lock';
import { sheetRecords, type XlsxCell } from '../lib/xlsx';
import {
  CTCAC_AWARDS_CSV,
  CTCAC_PROJECTS_HOMEPAGE,
  CTCAC_PROJECTS_ID,
  CTCAC_PROJECTS_URL,
  ctcacAwardsOf,
  ctcacCsv,
  ctcacLockProblem,
  fetchCtcacProjects,
  parseCtcacSites,
  readCtcacHeader,
  transcriptionDiff
} from '../sources/ctcac';
import { FETCH_IDS, LOCK_PATH } from '../steps/fetch';

const esc = (s: string) =>
  s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const colName = (i: number) => String.fromCharCode(65 + i);

/** A minimal workbook: the parts `sheetRecords` reads, one worksheet part per sheet. */
function makeXlsx(
  sheets: Record<string, XlsxCell[][]>,
  opts: { richText?: boolean } = {}
): Uint8Array {
  const shared: string[] = [];
  const names = Object.keys(sheets);
  const files: Record<string, Uint8Array> = {};
  names.forEach((name, n) => {
    const rows = sheets[name].map((row, r) => {
      const cells = row.map((v, c) => {
        const ref = `${colName(c)}${r + 1}`;
        if (v === null) return '';
        if (typeof v === 'number') return `<c r="${ref}"><v>${v}</v></c>`;
        // Every other string row is shared, the rest inline, so both paths are read.
        if (opts.richText || r % 2 === 0) {
          shared.push(v);
          return `<c r="${ref}" t="s"><v>${shared.length - 1}</v></c>`;
        }
        return `<c r="${ref}" t="inlineStr"><is><t>${esc(v)}</t></is></c>`;
      });
      return `<row r="${r + 1}">${cells.join('')}</row>`;
    });
    files[`xl/worksheets/sheet${n + 1}.xml`] = strToU8(
      `<worksheet><sheetData>${rows.join('')}</sheetData></worksheet>`
    );
  });
  files['xl/workbook.xml'] = strToU8(
    `<workbook><sheets>${names
      .map((s, n) => `<sheet name="${esc(s)}" sheetId="${n + 1}" r:id="rId${n + 1}"/>`)
      .join('')}</sheets></workbook>`
  );
  files['xl/_rels/workbook.xml.rels'] = strToU8(
    `<Relationships>${names
      .map(
        (_, n) => `<Relationship Id="rId${n + 1}" Type="x" Target="worksheets/sheet${n + 1}.xml"/>`
      )
      .join('')}</Relationships>`
  );
  files['xl/sharedStrings.xml'] = strToU8(
    `<sst>${shared
      .map((s) => {
        if (!opts.richText) return `<si><t>${esc(s)}</t></si>`;
        const h = Math.ceil(s.length / 2);
        return `<si><r><t>${esc(s.slice(0, h))}</t></r><r><rPr/><t>${esc(s.slice(h))}</t></r></si>`;
      })
      .join('')}</sst>`
  );
  return zipSync(files);
}

const HEAD = [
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
];
const SF: XlsxCell[][] = [
  HEAD,
  ['CA-2018-602', 0.04, 'New Construction', 'Placed in Service', 'Casa, "A"', 120, 118, 1000],
  ['CA-2019-057', '9% ARRA', null, 'Preliminary Reservation', 'Second', 60, 59, null]
];
const now = new Date('2026-11-27T12:00:00Z');
const dir = () => mkdtempSync(join(tmpdir(), 'ctcac-'));
const httpOf = (body: Uint8Array) => ({
  get: async () => ({ status: 200, headers: new Headers(), body })
});

describe('ctcac source', () => {
  it('reads a named sheet by its header, shared and inline strings and numbers', () => {
    const r = sheetRecords(makeXlsx({ Alameda: [HEAD], 'San Francisco': SF }), 'San Francisco');
    expect(r).toHaveLength(2);
    expect(r[0]['Type of Tax Credit Funding']).toBe(0.04);
    expect(r[1]['Construction Type']).toBeNull();
  });
  it('joins the runs of a rich-text shared string', () => {
    const r = sheetRecords(makeXlsx({ 'San Francisco': SF }, { richText: true }), 'San Francisco');
    expect(r[0]['Project Name']).toBe('Casa, "A"');
  });
  it('refuses a workbook without the sheet', () => {
    expect(() => sheetRecords(makeXlsx({ Alameda: [HEAD] }), 'San Francisco')).toThrow(
      'no sheet "San Francisco"'
    );
  });
  it('ctcacAwardsOf names a missing column', () => {
    const bad = [HEAD.map((h) => (h === 'Low Income Units' ? 'LI Units' : h)), ...SF.slice(1)];
    expect(() => ctcacAwardsOf(makeXlsx({ 'San Francisco': bad }))).toThrow(/Low Income Units/);
  });
  it('refuses a header-only sheet, naming a renamed column first', () => {
    expect(() => ctcacAwardsOf(makeXlsx({ 'San Francisco': [HEAD] }))).toThrow(/no award rows/);
    const renamed = [HEAD.map((h) => (h === 'Low Income Units' ? 'LI Units' : h))];
    expect(() => ctcacAwardsOf(makeXlsx({ 'San Francisco': renamed }))).toThrow(/Low Income Units/);
  });
  it('maps credits and years, and round-trips the CSV with a quoted name', () => {
    const a = ctcacAwardsOf(makeXlsx({ 'San Francisco': SF }));
    expect(a.map((x) => [x.year, x.credit, x.construction])).toEqual([
      [2018, '4%', 'New Construction'],
      [2019, '9%', '']
    ]);
    const h = { sha256: 'a'.repeat(64), url: CTCAC_PROJECTS_URL, retrieved: '2026-11-27' };
    const text = ctcacCsv(a, h);
    expect(parseCtcacSites(text)).toEqual(a);
    expect(readCtcacHeader(text)).toEqual(h);
    expect(transcriptionDiff(a, text)).toBeNull();
    expect(transcriptionDiff([{ ...a[0], lowIncomeUnits: 117 }, a[1]], text)).toMatch(
      /CA-2018-602/
    );
  });
  it('fetch refuses a workbook whose San Francisco rows differ from the transcription', async () => {
    const raw = dir();
    const csv = join(dir(), 'awards.csv');
    const h = { sha256: 'a'.repeat(64), url: CTCAC_PROJECTS_URL, retrieved: '2026-11-27' };
    writeFileSync(csv, ctcacCsv(ctcacAwardsOf(makeXlsx({ 'San Francisco': SF })), h));
    const changed = SF.map((r, i) => (i === 1 ? [...r.slice(0, 6), 117, r[7]] : r));
    const http = httpOf(makeXlsx({ 'San Francisco': changed }));
    await expect(fetchCtcacProjects(raw, http, now, csv)).rejects.toThrow(
      /transcribed from another workbook.*ctcac-extract/
    );
  });
  it('a refused fetch stores the workbook and names a command that transcribes it', async () => {
    const raw = dir();
    const csv = join(dir(), 'awards.csv');
    const h = { sha256: 'a'.repeat(64), url: CTCAC_PROJECTS_URL, retrieved: '2026-11-27' };
    writeFileSync(csv, ctcacCsv(ctcacAwardsOf(makeXlsx({ 'San Francisco': SF })), h));
    const changed = SF.map((r, i) => (i === 1 ? [...r.slice(0, 6), 117, r[7]] : r));
    const body = makeXlsx({ 'San Francisco': changed });
    const sha = createHash('sha256').update(body).digest('hex');
    const stored = join(raw, sha);
    let message = '';
    try {
      await fetchCtcacProjects(raw, httpOf(body), now, csv);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(existsSync(stored)).toBe(true);
    expect(message).toContain(`scripts/ctcac-extract.ts --workbook ${stored}`);
  });
  it('fetch locks one file when the rows agree', async () => {
    const raw = dir();
    const csv = join(dir(), 'awards.csv');
    const book = makeXlsx({ 'San Francisco': SF });
    const h = { sha256: 'a'.repeat(64), url: CTCAC_PROJECTS_URL, retrieved: '2026-11-27' };
    writeFileSync(csv, ctcacCsv(ctcacAwardsOf(book), h));
    const e = await fetchCtcacProjects(raw, httpOf(book), now, csv);
    expect(e).toMatchObject({
      id: CTCAC_PROJECTS_ID,
      rowCount: 2,
      homepage: CTCAC_PROJECTS_HOMEPAGE
    });
    expect(e.files).toHaveLength(1);
  });
  it('the committed transcription names the locked workbook', () => {
    const lock = readLock(LOCK_PATH);
    expect(ctcacLockProblem(lock, readFileSync(CTCAC_AWARDS_CSV, 'utf8'))).toBeNull();
  });
  it('ctcacLockProblem names a lock without the entry', () => {
    const a = ctcacAwardsOf(makeXlsx({ 'San Francisco': SF }));
    const text = ctcacCsv(a, { sha256: 'a'.repeat(64), url: CTCAC_PROJECTS_URL, retrieved: 'x' });
    expect(ctcacLockProblem({ sources: [] }, text)).toMatch(/ctcac-list-of-projects/);
  });
  it('FETCH_IDS has the source', () => expect(FETCH_IDS).toContain(CTCAC_PROJECTS_ID));
});
