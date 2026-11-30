// The state tax credit award column of the CTCAC transcription, and the rows built from it.
import { readFileSync } from 'node:fs';
import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { RECORD_YEARS, stateCreditFigures, stateCreditRowsOf } from '../../lib/fzp-cal/ctcac';
import {
  CTCAC_AWARDS_CSV,
  ctcacAwardsOf,
  ctcacCsv,
  parseCtcacCsv,
  parseCtcacSites,
  readCtcacHeader,
  transcriptionDiff,
  type CtcacAwardRow,
  type CtcacHeader
} from '../../sources/ctcac';
import type { XlsxCell } from '../../lib/xlsx';

const esc = (s: string) =>
  s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/** A minimal one-sheet workbook of inline strings, numbers and blanks. */
function makeXlsx(rows: XlsxCell[][]): Uint8Array {
  const body = rows
    .map((row, r) => {
      const cells = row.map((v, c) => {
        const ref = `${String.fromCharCode(65 + c)}${r + 1}`;
        if (v === null) return '';
        if (typeof v === 'number') return `<c r="${ref}"><v>${v}</v></c>`;
        return `<c r="${ref}" t="inlineStr"><is><t>${esc(v)}</t></is></c>`;
      });
      return `<row r="${r + 1}">${cells.join('')}</row>`;
    })
    .join('');
  return zipSync({
    'xl/worksheets/sheet1.xml': strToU8(`<worksheet><sheetData>${body}</sheetData></worksheet>`),
    'xl/workbook.xml': strToU8(
      '<workbook><sheets><sheet name="San Francisco" sheetId="1" r:id="rId1"/></sheets></workbook>'
    ),
    'xl/_rels/workbook.xml.rels': strToU8(
      '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'
    )
  });
}

const SHEET_HEADER = [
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

const header: CtcacHeader = {
  sha256: 'a'.repeat(64),
  url: 'https://example.test/x.xlsx',
  retrieved: '2026-11-28'
};
const award = (over: Partial<CtcacAwardRow>): CtcacAwardRow => ({
  application: 'CA-2020-001',
  year: 2020,
  credit: '4%',
  construction: 'New Construction',
  stage: 'Final',
  project: 'Test',
  totalUnits: 10,
  lowIncomeUnits: 9,
  stateAward: 0,
  placedInService: null,
  parcel: null,
  address: null,
  ...over
});

const csv = readFileSync(CTCAC_AWARDS_CSV, 'utf8');

describe('the state award column', () => {
  it('reads Total State Award into stateAward, blank as 0', () => {
    const xlsx = makeXlsx([
      SHEET_HEADER,
      ['CA-2020-001', '4%', 'New Construction', 'Final', 'A', 10, 9, '18653945'],
      ['CA-2020-002', '9%', 'New Construction', 'Final', 'B', 10, 9, null]
    ]);
    const got = ctcacAwardsOf(xlsx);
    expect(got.map((a) => a.stateAward)).toEqual([18_653_945, 0]);
  });

  it('the transcription carries the column and round-trips', () => {
    const awards = [award({ stateAward: 5 }), award({ application: 'CA-2020-002' })];
    const text = ctcacCsv(awards, header);
    expect(text.split('\n')[1]).toBe(
      'application,year,credit,construction,stage,project,totalUnits,lowIncomeUnits,stateAward,placedInService,parcel,address'
    );
    expect(parseCtcacSites(text)).toEqual(awards);
  });

  it('a workbook whose state award differs from the CSV fails the diff', () => {
    const awards = [award({ stateAward: 5 })];
    const text = ctcacCsv(awards, header);
    expect(transcriptionDiff(awards, text)).toBeNull();
    const diff = transcriptionDiff([award({ stateAward: 6 })], text);
    expect(diff).toContain('CA-2020-001');
    expect(diff).toContain('stateAward');
  });
});

describe('state credit figures and rows', () => {
  it('the committed transcription gives the state credit figures of 2018 to 2025', () => {
    expect(stateCreditFigures(parseCtcacCsv(csv), RECORD_YEARS)).toEqual({
      awards: 5,
      dollars: 67_139_366,
      byYear: {
        2018: 0,
        2019: 0,
        2020: 18_653_945,
        2021: 2_692_243,
        2022: 0,
        2023: 0,
        2024: 20_400_000,
        2025: 25_393_178
      },
      dollarsPerYear: 8_392_421
    });
  });

  it('stateCreditRowsOf gives one row a year, new construction only', () => {
    const awards = parseCtcacCsv(csv);
    const h = readCtcacHeader(csv)!;
    const rows = stateCreditRowsOf(awards, h);
    expect(rows).toHaveLength(8);
    expect(rows.map((r) => r.round)).toEqual(
      Array.from({ length: 8 }, (_, i) => `${2018 + i} state credit awards`)
    );
    expect(rows.reduce((s, r) => s + r.dollars, 0)).toBe(67_139_366);
    for (const r of rows) {
      expect(r.statewideDollars).toBeNull();
      expect(r.cite.label).toBe('CTCAC List of Projects, San Francisco sheet');
      expect(r.cite.retrieved).toBe(h.retrieved);
      expect(r.projects.length === 0).toBe(r.dollars === 0);
      if (r.dollars === 0) {
        expect(r.homes).toBeNull();
        expect(r.homesFrom).toBeNull();
        expect(r.cite.page).toBe(`no new-construction state award in ${r.year}`);
      } else {
        const got = awards.filter(
          (a) => a.construction === 'New Construction' && a.year === r.year && a.stateAward > 0
        );
        expect(r.homesFrom).toBe('ctcac');
        expect(r.homes).toBe(got.reduce((s, a) => s + a.lowIncomeUnits, 0));
        expect(r.ctcacApplications).toEqual(got.map((a) => a.application));
        expect(r.cite.page).toBe(r.ctcacApplications!.join(', '));
        expect(r.projects).toEqual(got.map((a) => a.project));
      }
    }
  });
});
