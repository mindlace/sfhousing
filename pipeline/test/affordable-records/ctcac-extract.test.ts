// The CTCAC extract's three added columns: placed-in-service date, parcel number, site address.
import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { parcelLots } from '../../lib/affordable-records/parcel-number';
import type { XlsxCell } from '../../lib/xlsx';
import {
  ctcacAwardsOf,
  ctcacCsv,
  parseCtcacCsv,
  parseCtcacSites,
  type CtcacHeader
} from '../../sources/ctcac';

const esc = (s: string) =>
  s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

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

// The workbook's own names, the PIS one with its trailing space.
const HEAD = [
  'Application Number',
  'Type of Tax Credit Funding',
  'Construction Type',
  'Project Address',
  "Assessor's Parcel Number (APN)",
  'Application Stage',
  'Placed in Service (PIS) Date ',
  'Project Name',
  'Total Units',
  'Low Income Units',
  'Total State Award'
];
// 44197 is 2021-01-01 in the workbook's day serials.
const ROWS: XlsxCell[][] = [
  HEAD,
  [
    'CA-2020-001',
    0.04,
    'New Construction',
    '1 Main St, San Francisco, CA 94107  ',
    '3721-120',
    'Final',
    44197,
    'A, "B"',
    10,
    9,
    5
  ],
  ['CA-2020-002', 0.09, '', null, null, 'Final', null, 'C', 8, 8, null]
];
const header: CtcacHeader = {
  sha256: 'a'.repeat(64),
  url: 'https://example.test/x.xlsx',
  retrieved: '2026-11-29'
};

describe('the extract with three more columns', () => {
  it('writes a workbook row with its three new columns and parses it back', () => {
    const rows = ctcacAwardsOf(makeXlsx(ROWS));
    expect(rows[0]).toMatchObject({
      placedInService: '2021-01-01',
      parcel: '3721-120',
      address: '1 Main St, San Francisco, CA 94107'
    });
    const text = ctcacCsv(rows, header);
    expect(text.split('\n')[1]).toBe(
      'application,year,credit,construction,stage,project,totalUnits,lowIncomeUnits,stateAward,placedInService,parcel,address'
    );
    expect(parseCtcacSites(text)).toEqual(rows);
  });

  it('parses a row with none of them, each null', () => {
    const rows = ctcacAwardsOf(makeXlsx(ROWS));
    expect(rows[1]).toMatchObject({ placedInService: null, parcel: null, address: null });
    const nine =
      'application,year,credit,construction,stage,project,totalUnits,lowIncomeUnits,stateAward\n' +
      'CA-2020-002,2020,9%,,Final,C,8,8,0\n';
    expect(parseCtcacSites(nine)).toEqual([
      { ...parseCtcacCsv(nine)[0], placedInService: null, parcel: null, address: null }
    ]);
  });

  it('gives every reader of the nine columns what it gave', () => {
    const twelve = ctcacCsv(ctcacAwardsOf(makeXlsx(ROWS)), header);
    expect(parseCtcacCsv(twelve)).toEqual([
      {
        application: 'CA-2020-001',
        year: 2020,
        credit: '4%',
        construction: 'New Construction',
        stage: 'Final',
        project: 'A, "B"',
        totalUnits: 10,
        lowIncomeUnits: 9,
        stateAward: 5
      },
      {
        application: 'CA-2020-002',
        year: 2020,
        credit: '9%',
        construction: '',
        stage: 'Final',
        project: 'C',
        totalUnits: 8,
        lowIncomeUnits: 8,
        stateAward: 0
      }
    ]);
    expect(Object.keys(parseCtcacCsv(twelve)[0])).toHaveLength(9);
  });

  it('reads a date cell as YYYY-MM-DD and a blank as null', () => {
    const rows = ctcacAwardsOf(makeXlsx(ROWS));
    expect(rows.map((r) => r.placedInService)).toEqual(['2021-01-01', null]);
  });
});

describe('the sheet must carry the three columns', () => {
  it.each(['Placed in Service (PIS) Date ', "Assessor's Parcel Number (APN)", 'Project Address'])(
    'a workbook without %s throws, naming it',
    (name) => {
      const rows = ROWS.map((r) => r.filter((_, i) => HEAD[i] !== name));
      expect(() => ctcacAwardsOf(makeXlsx(rows))).toThrow(name);
    }
  );
});

describe('parcelLots', () => {
  it('turns a parcel number into block-lots', () => {
    expect(parcelLots('3721-120')).toEqual(['3721120']);
    expect(parcelLots('161-15')).toEqual(['0161015']);
    expect(parcelLots(null)).toEqual([]);
  });
  it('reads the other forms the workbook prints', () => {
    expect(parcelLots('3721120')).toEqual(['3721120']);
    expect(parcelLots('3727/61')).toEqual(['3727061']);
    expect(parcelLots('0754 028')).toEqual(['0754028']);
    expect(parcelLots('6428-002, -003, -004, -006')).toEqual([
      '6428002',
      '6428003',
      '6428004',
      '6428006'
    ]);
    expect(parcelLots('Lot 7, Block 340')).toEqual(['0340007']);
    expect(parcelLots('5291')).toEqual([]);
  });
});
