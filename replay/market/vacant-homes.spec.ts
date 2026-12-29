import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { metroVacancy, sequenceYear, tableYear } from './vacant-homes';

const COUNTY = '06075';

/** A geography line: the record number in characters 14 to 20, then the county's id. */
const placeLine = (record: string, county: string) =>
  `ACSSF CA05000${record}     ${county}          05000US${county}          A county`;

const places = [placeLine('0000036', '06001'), placeLine('0000037', COUNTY)].join('\n');

/** An estimates row: B25002 in fields 8 to 10, B25004's first two in fields 41 and 42. */
function estimates(record: string, b25002: number[], vacant: number, forRent: number): string {
  const fields = Array<string>(48).fill('0');
  fields[5] = record;
  fields.splice(7, 3, ...b25002.map(String));
  fields.splice(40, 2, String(vacant), String(forRent));
  return fields.join(',');
}

/** A zip with its estimates under the given name, and a margins file that must not be read. */
const zipOf = (rows: string[], name = 'deep/folder/e20191ca0147000.txt') =>
  Buffer.from(
    zipSync({
      [name.replace(/e(?=\d|\.)/, 'm')]: strToU8(estimates('0000037', [1, 1, 1], 1, 1)),
      [name]: strToU8(rows.join('\n'))
    })
  );

const other = estimates('0000036', [900, 800, 100], 100, 40);
const county = estimates('0000037', [100, 95, 5], 5, 2);

const table = (id: string, columns: Record<string, number>, geo = `0500000US${COUNTY}`) =>
  [
    ['GEO_ID', ...Object.keys(columns).map((c) => `${id}_${c}`)].join('|'),
    ['0500000US06001', ...Object.values(columns).map(() => 999)].join('|'),
    [geo, ...Object.values(columns)].join('|')
  ].join('\r\n');

const b25002 = table('B25002', { E001: 100, M001: 1, E003: 5, M003: 1 });
const b25004 = (vacant: number) => table('B25004', { E001: vacant, M001: 1, E002: 2, M002: 1 });

describe('a year of the sequence files', () => {
  it('takes the county by its record number, not the first row', () => {
    expect(sequenceYear(zipOf([other, county]), places, COUNTY)).toEqual({
      homes: 100,
      vacant: 5,
      forRent: 2
    });
  });

  it("reads 2005's member, named by its year at the end", () => {
    const zip = zipOf([county], 'tab4/data/ca0000125e.2005-1yr');
    expect(sequenceYear(zip, places, COUNTY).homes).toBe(100);
  });

  it('stops when the parts do not add up', () => {
    const wrong = estimates('0000037', [100, 95, 5], 6, 2);
    expect(() => sequenceYear(zipOf([wrong]), places, COUNTY)).toThrow('vacant');
  });

  it("stops at the Census's code for a figure that is not available", () => {
    const coded = estimates('0000037', [100, 95, 5], 5, -666666666);
    expect(() => sequenceYear(zipOf([coded]), places, COUNTY)).toThrow('field 42');
  });

  it('stops when the zip holds two members of estimates', () => {
    const two = zipSync({
      'e20191ca0147000.txt': strToU8(county),
      'e20191ca0148000.txt': strToU8(county)
    });
    expect(() => sequenceYear(Buffer.from(two), places, COUNTY)).toThrow('2 members of estimates');
  });

  it('stops when the county is not there', () => {
    expect(() => sequenceYear(zipOf([county]), placeLine('0000036', '06001'), COUNTY)).toThrow(
      COUNTY
    );
    expect(() => sequenceYear(zipOf([other]), places, COUNTY)).toThrow(COUNTY);
  });
});

describe('a year of the tables', () => {
  it("finds the county's row and the columns by their heads", () => {
    expect(tableYear(b25002, b25004(5), COUNTY)).toEqual({ homes: 100, vacant: 5, forRent: 2 });
  });

  it('stops when the parts do not add up', () => {
    expect(() => tableYear(b25002, b25004(6), COUNTY)).toThrow('vacant');
  });

  it('stops when the county is not there', () => {
    const elsewhere = table('B25002', { E001: 100, E003: 5 }, '0500000US06085');
    expect(() => tableYear(elsewhere, b25004(5), COUNTY)).toThrow(COUNTY);
  });

  it("stops at the Census's code for a figure that is not available", () => {
    const coded = table('B25004', { E001: 5, E002: -555555555 });
    expect(() => tableYear(b25002, coded, COUNTY)).toThrow('B25004_E002');
  });

  it('stops when a column is not there', () => {
    const short = table('B25004', { E001: 5 });
    expect(() => tableYear(b25002, short, COUNTY)).toThrow('B25004_E002');
  });
});

describe("the metro's rental vacancy", () => {
  const rows = [
    ['Table 6b. Rental Vacancy Rates: 1986 to 2004'],
    [],
    [null, null, '1991', '1992', '1993', '1993\\r2', '1994', '1995\\2'],
    [null, 'Inside Metropolitan Areas', '7.2', '7.7', '7.8', '7.2', '7.4', '7.1'],
    ['*', 'San Francisco, CA.......', '3.2999999999999998', '4.0999999999999996', '5.8', '5.9'],
    ['\\33 Formerly titled San Francisco, CA.']
  ];
  rows[4].push('3.9', '5.4');

  it('reads the later of two columns of one year', () => {
    expect(metroVacancy(rows)).toEqual([
      { year: 1991, percent: 3.3 },
      { year: 1992, percent: 4.1 },
      { year: 1993, percent: 5.9 },
      { year: 1994, percent: 3.9 },
      { year: 1995, percent: 5.4 }
    ]);
  });

  it('reads each block under its own head, with any mark after the year', () => {
    const blocks = [
      [null, null, ' 1989\\r1', '1990'],
      [null, 'San Francisco, CA', '2.8', '4.2'],
      [null, null, '2025***'],
      ['*', 'San Francisco-Oakland-Hayward, CA28', '6']
    ];
    expect(metroVacancy(blocks)).toEqual([
      { year: 1989, percent: 2.8 },
      { year: 1990, percent: 4.2 },
      { year: 2025, percent: 6 }
    ]);
  });

  it('does not take San Jose or South San Francisco for San Francisco', () => {
    const near = [
      [null, null, '1996'],
      [null, 'San Jose, CA', '1.8'],
      [null, 'San Francisco, CA', '3.1'],
      [null, 'South San Francisco, CA', '9.9']
    ];
    expect(metroVacancy(near)).toEqual([{ year: 1996, percent: 3.1 }]);
  });

  it('stops at a year in a head with a mark it does not know', () => {
    const marked = [
      [null, null, '1996', '1996 (r)'],
      [null, 'San Francisco, CA', '3.1', '3.2']
    ];
    expect(() => metroVacancy(marked)).toThrow('1996 (r)');
    const alone = [
      [null, null, '1996'],
      [null, 'San Francisco, CA', '3.1'],
      [null, null, '1997p'],
      [null, 'San Francisco, CA', '1.7']
    ];
    expect(() => metroVacancy(alone)).toThrow('1997p');
  });

  it('stops at a second San Francisco row under one head', () => {
    const twice = [
      [null, null, '1996'],
      [null, 'San Francisco, CA', '3.1'],
      [null, 'San Francisco-Oakland, CA', '3.2']
    ];
    expect(() => metroVacancy(twice)).toThrow('second San Francisco row');
  });

  it('stops when there is no San Francisco row, or a year of it has no figure', () => {
    const head = [null, null, '1996'];
    expect(() => metroVacancy([head, [null, 'San Jose, CA', '1.8']])).toThrow('San Francisco');
    expect(() => metroVacancy([head, [null, 'San Francisco, CA', 'NA']])).toThrow('1996');
  });
});
