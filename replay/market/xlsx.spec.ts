import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { sheetRows } from './xlsx';

const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';

/** A workbook of sheets given as their rows' XML, with shared strings. */
function workbook(sheets: string[], strings: string[]): Buffer {
  const files: Record<string, Uint8Array> = {
    'xl/workbook.xml': strToU8(
      `<workbook><sheets>${sheets
        .map((_, i) => `<sheet name="s${i}" sheetId="${i + 2}" r:id="rId${i + 1}"/>`)
        .join('')}</sheets></workbook>`
    ),
    'xl/_rels/workbook.xml.rels': strToU8(
      `<Relationships>${sheets
        .map((_, i) => `<Relationship Id="rId${i + 1}" Target="worksheets/sheet${i + 1}.xml"/>`)
        .join('')}</Relationships>`
    ),
    'xl/sharedStrings.xml': strToU8(
      `<sst>${strings.map((s) => `<si><t>${s}</t></si>`).join('')}</sst>`
    )
  };
  sheets.forEach((rows, i) => {
    files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(
      `<worksheet xmlns="${NS}"><sheetData>${rows}</sheetData></worksheet>`
    );
  });
  return Buffer.from(zipSync(files));
}

describe('sheet rows', () => {
  const first =
    '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" s="2"/><c r="C1"><v>201.9</v></c></row>' +
    '<row r="3"><c r="B3" t="inlineStr"><is><t>06075 &amp; more</t></is></c>' +
    '<c r="D3" t="str"><v>x</v></c></row>';

  it('gives each cell at its column and row, and null where there is none', () => {
    expect(sheetRows(workbook([first], ['Month']))).toEqual([
      ['Month', null, '201.9'],
      [],
      [null, '06075 & more', null, 'x']
    ]);
  });

  it('reads the sheet asked for, the first by default', () => {
    const second = '<row r="1"><c r="A1"><v>2</v></c></row>';
    expect(sheetRows(workbook([first, second], ['Month']), 1)).toEqual([['2']]);
    expect(() => sheetRows(workbook([first], ['Month']), 1)).toThrow('no sheet 1');
  });
});
