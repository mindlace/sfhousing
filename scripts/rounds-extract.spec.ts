import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import type { XlsxCell } from '../pipeline/lib/xlsx';
import {
  correctRound,
  extractProgramme,
  roundOf,
  stateNumberOf,
  supplementalsOf,
  withStaff,
  type ByHandRound,
  type ListCorrection,
  type ListSource
} from './rounds-extract';

const esc = (s: string) =>
  s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const colName = (i: number) => String.fromCharCode(65 + i);

/** A minimal workbook of inline-string and number cells, one worksheet part per sheet. */
function makeXlsx(sheets: Record<string, XlsxCell[][]>): Uint8Array {
  const names = Object.keys(sheets);
  const files: Record<string, Uint8Array> = {};
  names.forEach((name, n) => {
    const rows = sheets[name].map((row, r) => {
      const cells = row.map((v, c) => {
        const ref = `${colName(c)}${r + 1}`;
        if (v === null) return '';
        if (typeof v === 'number') return `<c r="${ref}"><v>${v}</v></c>`;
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
  return zipSync(files);
}

const HEAD = ['APPLICATION\nNUMBER', 'PROJECT NAME', 'COUNTY', 'TOTAL UNITS', 'AWARD'];

/** An applicant sheet under a title row: two San Francisco rows, one elsewhere, one with no county. */
const APPLICANTS: XlsxCell[][] = [
  ['*The project information provided on this list is as submitted', null, null, null, null],
  HEAD,
  ['CA-21-701', 'Mission  Place', 'San Francisco', 60, 'Yes'],
  ['21-702', 'Oak Court', 'Alameda', 40, 'Yes'],
  ['CA-21-703', 'No County', null, 30, null],
  ['CA-21-704', 'Bay View', 'SAN FRANCISCO', '120', null]
];

const round = 'federal-tax-credits-2021-r3';
const source = { label: 'Fixture list', url: 'https://example.org/list', retrieved: '2026-11-29' };

function base(award: ListSource['award']): ListSource {
  return {
    round,
    applicants: { file: 'app.xlsx', sheet: 'Applicants' },
    award,
    county: 'COUNTY',
    application: 'APPLICATION NUMBER',
    name: 'PROJECT NAME',
    homes: 'TOTAL UNITS',
    applicationsDue: '2021-09-01',
    awarded: '2021-12-08',
    source
  };
}

function reader(files: Record<string, Uint8Array | string>) {
  return (path: string): Uint8Array | string => {
    const f = files[path];
    if (f === undefined) throw new Error(`no file ${path}`);
    return f;
  };
}

const files = {
  'app.xlsx': makeXlsx({ Applicants: APPLICANTS }),
  'award.xlsx': makeXlsx({ Awards: [HEAD, ['CA-21-702', 'Oak Court', 'Alameda', 40, null]] })
};

describe('stateNumberOf', () => {
  it("writes the State's number in its CA- form", () => {
    expect(stateNumberOf('22-570')).toBe('CA-22-570');
    expect(stateNumberOf(' CA21-537 ')).toBe('CA-21-537');
    expect(stateNumberOf('CA-21-760')).toBe('CA-21-760');
    expect(stateNumberOf('CA-2021-760')).toBe('CA-21-760');
    expect(stateNumberOf('Total: 129')).toBeNull();
    expect(stateNumberOf('Total')).toBeNull();
  });
});

describe('roundOf', () => {
  it('a column list: a non-blank cell is an award; a row with no county is not San Francisco’s', () => {
    const r = roundOf(
      base({ kind: 'column', file: 'app.xlsx', sheet: 'Applicants', column: 'AWARD' }),
      reader(files)
    );
    expect(r.id).toBe(round);
    expect(r.statewide).toEqual({ applications: 4, awards: 2 });
    expect(r.sanFrancisco).toEqual([
      { application: 'CA-21-701', name: 'Mission Place', homes: 60, awarded: true },
      { application: 'CA-21-704', name: 'Bay View', homes: 120, awarded: false }
    ]);
    expect(r.applicationsDue).toBe(18871); // 2021-09-01
    expect(r.awarded).toBe(18969); // 2021-12-08
    expect(r.source).toEqual(source);
  });

  it('a sheet list: every row is an award', () => {
    const r = roundOf(base({ kind: 'sheet', file: 'award.xlsx', sheet: 'Awards' }), reader(files));
    expect(r.statewide).toEqual({ applications: 4, awards: 1 });
    expect(r.sanFrancisco.map((x) => x.awarded)).toEqual([false, false]);
  });

  it('a text list: numbers that lead a line, its waiting list and marked rows included', () => {
    const text = [
      'QUALIFIED RESIDENTIAL RENTAL PROJECTS',
      '  APP NUM     APPLICANT    PROJECT NAME   RESO',
      '  CA-21-702   City         Oak Court      21-704',
      'WAITLIST',
      '  total reverted before end of year',
      '* 21-701**    City         Mission Place  $1,000',
      'EXEMPT FACILITY PROGRAM',
      '  CA-21-010   Authority    Fuel Plant'
    ].join('\n');
    const r = roundOf(
      base({ kind: 'text', text: 'final.txt', section: { until: /^EXEMPT FACILITY PROGRAM$/ } }),
      reader({ ...files, 'final.txt': text })
    );
    expect(r.statewide).toEqual({ applications: 4, awards: 2 });
    expect(r.sanFrancisco.map((x) => [x.application, x.awarded])).toEqual([
      ['CA-21-701', true],
      ['CA-21-704', false]
    ]);
  });

  it('a supplemental allocation is in neither count and is no San Francisco row', () => {
    const text = [
      'APPLICATION NUMBER   PROJECT NAME    COUNTY          BOND     STATE CREDIT',
      'CA-21-702            Oak Court       Alameda         $9,000   $0',
      'CA-21-704            Bay View        San Francisco   $1,000   N/A - Supplemental',
      'WAITLIST',
      'CA-21-701            Mission Place   San Francisco   $5,000   $0'
    ].join('\n');
    const r = roundOf(
      base({ kind: 'text', text: 'final.txt' }),
      reader({ ...files, 'final.txt': text })
    );
    expect(r.statewide).toEqual({ applications: 3, awards: 2 });
    expect(r.sanFrancisco.map((x) => [x.application, x.awarded])).toEqual([['CA-21-701', true]]);
    expect(
      supplementalsOf(base({ kind: 'text', text: 'final.txt' }), reader({ 'final.txt': text }))
    ).toEqual(['CA-21-704']);
  });

  it('a text section can start at a line', () => {
    const text = ['  CA-21-010  Exempt', 'QRRP', '  CA-21-704  Bay View'].join('\n');
    const r = roundOf(
      base({ kind: 'text', text: 'final.txt', section: { from: /^QRRP$/ } }),
      reader({ ...files, 'final.txt': text })
    );
    expect(r.statewide).toEqual({ applications: 4, awards: 1 });
    expect(r.sanFrancisco.map((x) => x.awarded)).toEqual([false, true]);
  });

  it('a status list: the awarded words, a declined award among them; no numbers gives #n', () => {
    const sheet: XlsxCell[][] = [
      ['Project', 'County', 'Units', 'Status'],
      ['First Place', 'San Francisco', 50, 'Awarded'],
      ['Second Place', 'Fresno', 20, 'Awarded'],
      ['Third Place', 'San Francisco', 70, 'Declined'],
      ['Fourth Place', 'San Francisco', null, 'Not funded']
    ];
    const r = roundOf(
      {
        ...base({ kind: 'status', column: 'Status', awarded: ['Awarded', 'Declined'] }),
        round: 'state-prop-1-2026-2025-r3',
        applicants: { file: 'hcd.xlsx', sheet: 'List' },
        application: null,
        name: 'Project',
        county: 'County',
        homes: 'Units',
        applicationsDue: null,
        awarded: '2025-09-18'
      },
      reader({ 'hcd.xlsx': makeXlsx({ List: sheet }) })
    );
    expect(r.applicationsDue).toBeNull();
    expect(r.statewide).toEqual({ applications: 4, awards: 3 });
    expect(r.sanFrancisco).toEqual([
      { application: 'state-prop-1-2026-2025-r3#1', name: 'First Place', homes: 50, awarded: true },
      { application: 'state-prop-1-2026-2025-r3#2', name: 'Third Place', homes: 70, awarded: true },
      {
        application: 'state-prop-1-2026-2025-r3#3',
        name: 'Fourth Place',
        homes: null,
        awarded: false
      }
    ]);
  });

  it('an HCD list: its county column named "Project County" under a title, its own numbers', () => {
    const sheet: XlsxCell[][] = [
      ['DEPARTMENT OF HOUSING & COMMUNITY DEVELOPMENT\r\nAward and Applicant List', null, null],
      ['APP NUM', 'Project Name', 'Project County', 'Total Units', 'Award or Application Status'],
      [61, 'Casa Uno', 'San Francisco', 168, 'AWARDED'],
      [2, 'Main Street', 'San Joaquin', 100, 'AWARDED'],
      [9, 'Market Place', 'San Francisco', 187, 'PASSED THRESHOLD BUT NOT AWARDED'],
      [12, 'Hill Court', 'Fresno', 40, 'DECLINED AWARD'],
      [4, 'Freelon', 'San Francisco', 85, 'NOT REVIEWED'],
      [null, '*Black font indicates a final score, red font a self-score.', null, null, null]
    ];
    const r = roundOf(
      {
        ...base({
          kind: 'status',
          column: 'Award or Application Status',
          awarded: ['AWARDED', 'AWARD DECLINED', 'DECLINED AWARD']
        }),
        round: 'state-prop-1-2026-2024-r2',
        applicants: { file: 'mfsn.xlsx', sheet: 'List' },
        application: 'APP NUM',
        numberForm: /^\d+$/,
        name: 'Project Name',
        county: 'Project County',
        homes: 'Total Units',
        awarded: '2024-04-15'
      },
      reader({ 'mfsn.xlsx': makeXlsx({ List: sheet }) })
    );
    expect(r.statewide).toEqual({ applications: 5, awards: 3 });
    expect(r.sanFrancisco).toEqual([
      { application: '61', name: 'Casa Uno', homes: 168, awarded: true },
      { application: '9', name: 'Market Place', homes: 187, awarded: false },
      { application: '4', name: 'Freelon', homes: 85, awarded: false }
    ]);
  });

  it('an amount list: a positive amount awarded is an award; 0 and N/A are not', () => {
    const sheet: XlsxCell[][] = [
      [null, null, null, null, null],
      [null, 'Project Name ', 'County', 'Amount Requested', 'Amount Awarded'],
      [8, 'Block Nine', 'San Francisco', 17000000, 17000000],
      [21, 'Sun King', 'Los Angeles', 3642727, 3317727],
      [38, 'New Clark', 'Los Angeles', 2500000, 0],
      [50, 'Colton', 'San Francisco', 8469503, 'N/A'],
      [null, null, null, 'Total', 20317727]
    ];
    const r = roundOf(
      {
        ...base({ kind: 'amount', column: 'Amount Awarded', none: ['N/A'] }),
        round: 'state-prop-1-2026-2019-r1',
        applicants: { file: 'mhp.xlsx', sheet: 'Awardee List' },
        application: null,
        name: 'Project Name',
        county: 'County',
        homes: null,
        awarded: '2019-12-20'
      },
      reader({ 'mhp.xlsx': makeXlsx({ 'Awardee List': sheet }) })
    );
    expect(r.statewide).toEqual({ applications: 4, awards: 2 });
    expect(r.sanFrancisco).toEqual([
      {
        application: 'state-prop-1-2026-2019-r1#1',
        name: 'Block Nine',
        homes: null,
        awarded: true
      },
      { application: 'state-prop-1-2026-2019-r1#2', name: 'Colton', homes: null, awarded: false }
    ]);
  });

  it('an amount list: text that is no amount and no declared word for none throws', () => {
    const sheet: XlsxCell[][] = [
      ['Project Name', 'County', 'Amount Awarded'],
      ['Block Nine', 'San Francisco', '$17,000,000'],
      ['Colton', 'San Francisco', 'N/A'],
      ['Elsewhere', 'Fresno', 'Pending']
    ];
    const src: ListSource = {
      ...base({ kind: 'amount', column: 'Amount Awarded', none: ['N/A'] }),
      round: 'state-prop-1-2026-2019-r1',
      applicants: { file: 'mhp.xlsx', sheet: 'Awardee List' },
      application: null,
      name: 'Project Name',
      county: 'County',
      homes: null,
      awarded: '2019-12-20'
    };
    const read = reader({ 'mhp.xlsx': makeXlsx({ 'Awardee List': sheet }) });
    expect(() => roundOf(src, read)).toThrow(
      /state-prop-1-2026-2019-r1: applicant list, sheet "Awardee List", row 4: "Pending" is no amount/
    );
    // Undeclared, "N/A" is text like any other.
    const noneUndeclared = { ...src, award: { kind: 'amount' as const, column: 'Amount Awarded' } };
    expect(() => roundOf(noneUndeclared, read)).toThrow(/row 3: "N\/A" is no amount/);
    const fine = makeXlsx({ 'Awardee List': sheet.slice(0, 3) });
    expect(roundOf(src, reader({ 'mhp.xlsx': fine })).statewide).toEqual({
      applications: 2,
      awards: 1
    });
  });

  it("a sheet's rows end at the source's closing row; a starred number is kept as printed", () => {
    const sheet: XlsxCell[][] = [
      ['App #', 'Project Name', 'County', 'Total Units', 'Total Award'],
      ['009', 'Irving', 'San Francisco', 90, 36363022],
      [210, 'Elsewhere', 'Fresno', 50, 'N/A'],
      ['234*', 'Late Row', 'San Francisco', 0, 'N/A'],
      ['Total: ', null, null, null, 36363022]
    ];
    const src: ListSource = {
      ...base({ kind: 'amount', column: 'Total Award', none: ['N/A'] }),
      round: 'state-prop-1-2026-2023-r1',
      applicants: { file: 'r1.xlsx', sheet: 'Awardee List' },
      application: 'App #',
      numberForm: /^\d+\*?$/,
      name: 'Project Name',
      county: 'County',
      homes: 'Total Units',
      awarded: '2023-02-01'
    };
    const read = reader({ 'r1.xlsx': makeXlsx({ 'Awardee List': sheet }) });
    expect(() => roundOf(src, read)).toThrow(/row 5: "Total:" is no application number/);
    const r = roundOf({ ...src, rowsUntil: /^Total:/ }, read);
    expect(r.statewide).toEqual({ applications: 3, awards: 1 });
    expect(r.sanFrancisco).toEqual([
      { application: '009', name: 'Irving', homes: 90, awarded: true },
      { application: '234*', name: 'Late Row', homes: null, awarded: false }
    ]);
  });

  /** A score sheet with no county column: San Francisco's rows are named by hand. */
  const SCORES: XlsxCell[][] = [
    ['AHSC Round 7 Score Data'],
    ['SNAP PIN', 'Project Name', 'Awarded', 'Region'],
    ['AHSC0001030', 'Balboa Building A', 'Awarded', 'San Francisco Bay Area'],
    ['AHSC0001046', 'El Cerrito Plaza', 'Not Awarded', 'San Francisco Bay Area'],
    ['AHSC0001059', '160 Freelon', 'Not Awarded', 'San Francisco Bay Area'],
    ['AHSC0001111', '1051 Mission Affordable', 'Not Awarded', 'San Francisco Bay Area'],
    ['*Funding request reduced by applicant after application submission']
  ];
  const scoreSource = (byHand: ListSource['sanFranciscoByHand']): ListSource => ({
    ...base({ kind: 'status', column: 'Awarded', awarded: ['Awarded'] }),
    round: 'state-ahsc-2023-r7',
    applicants: { file: 'scores.xlsx', sheet: 'Final Scores' },
    application: null,
    name: 'Project Name',
    county: null,
    homes: null,
    sanFranciscoByHand: byHand,
    awarded: '2023-08-30'
  });
  const scores = reader({ 'scores.xlsx': makeXlsx({ 'Final Scores': SCORES }) });

  it("a list with no county: San Francisco's rows named by hand, in the list's order", () => {
    const r = roundOf(
      scoreSource([
        { column: 'Project Name', value: '160 Freelon', homes: 85, page: 'Appendix A p.1' },
        { column: 'SNAP PIN', value: 'AHSC0001030', homes: 159, page: 'Appendix A p.1' }
      ]),
      scores
    );
    expect(r.statewide).toEqual({ applications: 4, awards: 1 });
    expect(r.sanFrancisco).toEqual([
      { application: 'state-ahsc-2023-r7#1', name: 'Balboa Building A', homes: 159, awarded: true },
      { application: 'state-ahsc-2023-r7#2', name: '160 Freelon', homes: 85, awarded: false }
    ]);
  });

  it('throws on a by-hand row that names no row of the list, or a list with neither', () => {
    expect(() =>
      roundOf(
        scoreSource([{ column: 'Project Name', value: 'India Basin', homes: null, page: 'p.2' }]),
        scores
      )
    ).toThrow(/state-ahsc-2023-r7: the by-hand San Francisco row "India Basin" .*no row/);
    expect(() => roundOf(scoreSource(undefined), scores)).toThrow(
      /state-ahsc-2023-r7: .*no county column and no San Francisco rows by hand/
    );
  });

  it('applications turned down before scoring: failed threshold and ineligible count', () => {
    const src: ListSource = {
      ...scoreSource([
        { column: 'Project Name', value: 'Balboa Building A', homes: 159, page: 'Table 1' }
      ]),
      turnedDown: {
        page: 'Appendix A Table 3, p.2',
        rows: [
          { name: 'India Basin', status: 'failed threshold', sanFrancisco: { homes: null } },
          { name: 'Mirka Tower 1', status: 'ineligible' },
          { name: 'Gilded Park Apartments', status: 'withdrawn' },
          { name: '4-Plex Multifamily', status: 'nothing to review' }
        ]
      }
    };
    const r = roundOf(src, scores);
    // The list's 4, India Basin and Mirka Tower 1; the withdrawn and empty ones in no count.
    expect(r.statewide).toEqual({ applications: 6, awards: 1 });
    expect(r.sanFrancisco).toEqual([
      { application: 'state-ahsc-2023-r7#1', name: 'Balboa Building A', homes: 159, awarded: true },
      { application: 'state-ahsc-2023-r7#2', name: 'India Basin', homes: null, awarded: false }
    ]);
  });

  it('throws on a staff-document entry the list already holds: it would count twice', () => {
    const src: ListSource = {
      ...scoreSource([]),
      turnedDown: {
        page: 'Table 3, p.2',
        rows: [{ name: '160 FREELON', status: 'failed threshold' }]
      }
    };
    expect(() => roundOf(src, scores)).toThrow(
      /state-ahsc-2023-r7: the staff document's "160 FREELON" \(Table 3, p.2\) is already a row of the list/
    );
  });

  it('throws on a left-out row the list awards', () => {
    const src: ListSource = {
      ...scoreSource([]),
      leftOut: [{ column: 'Project Name', match: /^Balboa/, reason: 'withdrawn' }]
    };
    expect(() => roundOf(src, scores)).toThrow(
      /state-ahsc-2023-r7: left-out row "Balboa Building A" \(withdrawn\) is awarded on the list/
    );
  });

  it('names the rows a list counts under a status it cannot divide, with the reason', () => {
    const sheet: XlsxCell[][] = [
      ['Project Name', 'Project County', 'Total Units', 'Status'],
      ['Casa Uno', 'San Francisco', 168, 'AWARDED'],
      ['Mixed One', 'Fresno', 40, 'INELIGIBLE OR WITHDREW'],
      ['Mixed Two', 'Kern', 50, 'INELIGIBLE OR WITHDREW']
    ];
    const src: ListSource = {
      ...base({ kind: 'status', column: 'Status', awarded: ['AWARDED'] }),
      round: 'state-prop-1-2026-2024-r2',
      applicants: { file: 'r2.xlsx', sheet: 'Sheet1' },
      application: null,
      name: 'Project Name',
      county: 'Project County',
      homes: 'Total Units',
      awarded: '2024-04-15',
      undivided: [
        {
          column: 'Status',
          match: /^INELIGIBLE OR WITHDREW$/,
          why: 'the list cannot tell an ineligible application from a withdrawn one'
        }
      ]
    };
    const out = extractProgramme([src], reader({ 'r2.xlsx': makeXlsx({ Sheet1: sheet }) }), [], []);
    expect(out.rounds[0].statewide).toEqual({ applications: 3, awards: 1 });
    expect(out.report).toContain(
      'counted: state-prop-1-2026-2024-r2 2 rows Status "INELIGIBLE OR WITHDREW" that asked ' +
        'for an amount: the list cannot tell an ineligible application from a withdrawn one'
    );
  });

  it('rows of the list that are no application, withdrawn or with nothing to review, count nowhere', () => {
    const sheet: XlsxCell[][] = [
      ['Project Name', 'Project County', 'Total Units', 'Requested', 'Status'],
      ['Casa Uno', 'San Francisco', 168, 30000000, 'AWARDED'],
      ['Gone Away', 'San Francisco', 80, 9000000, 'WITHDREW'],
      ['Empty', 'San Francisco', 0, 0, 'INELIGIBLE'],
      ['Lost', 'Fresno', 40, 5000000, 'INELIGIBLE']
    ];
    const src: ListSource = {
      ...base({ kind: 'status', column: 'Status', awarded: ['AWARDED'] }),
      round: 'state-prop-1-2026-2025-r3',
      applicants: { file: 'r3.xlsx', sheet: 'Sheet1' },
      application: null,
      name: 'Project Name',
      county: 'Project County',
      homes: 'Total Units',
      awarded: '2025-09-18',
      leftOut: [
        { column: 'Status', match: /^WITHDREW$/, reason: 'withdrawn' },
        { column: 'Requested', match: /^0?$/, reason: 'nothing to review' }
      ]
    };
    const r = roundOf(src, reader({ 'r3.xlsx': makeXlsx({ Sheet1: sheet }) }));
    expect(r.statewide).toEqual({ applications: 2, awards: 1 });
    expect(r.sanFrancisco.map((x) => x.name)).toEqual(['Casa Uno']);
  });

  it('an applicant list printed as text is read by its header columns', () => {
    const text = [
      'Applicant list',
      'APP NUM     PROJECT NAME        COUNTY          UNITS',
      'CA-24-101   Hill Homes          San Francisco   80',
      'CA-24-102   Vale Homes          Kern            20',
      '            (continued note)'
    ].join('\n');
    const r = roundOf(
      {
        ...base({ kind: 'text', text: 'award.txt' }),
        round: 'federal-tax-credits-2024-r1',
        applicants: { text: 'app.txt' },
        application: 'APP NUM',
        name: 'PROJECT NAME',
        county: 'COUNTY',
        homes: 'UNITS',
        awarded: '2024-08-06'
      },
      reader({ 'app.txt': text, 'award.txt': 'CA-24-101 Hill Homes' })
    );
    expect(r.statewide).toEqual({ applications: 2, awards: 1 });
    expect(r.sanFrancisco).toEqual([
      { application: 'CA-24-101', name: 'Hill Homes', homes: 80, awarded: true }
    ]);
  });

  it('throws on an award-list number missing from the applicant list', () => {
    expect(() =>
      roundOf(
        base({ kind: 'text', text: 'final.txt' }),
        reader({ ...files, 'final.txt': '  CA-21-999  Elsewhere' })
      )
    ).toThrow(/CA-21-999.*not on the applicant list/);
  });

  it('throws on number-column text that is no application number, naming sheet, row and text', () => {
    const footer = makeXlsx({
      Applicants: [...APPLICANTS, ['Total: 129', null, null, null, null]]
    });
    expect(() => roundOf(base(null), reader({ ...files, 'app.xlsx': footer }))).toThrow(
      'federal-tax-credits-2021-r3: applicant list, sheet "Applicants", row 7: "Total: 129" is no application number'
    );
  });

  it("keeps a number of the source's declared form as printed", () => {
    const sheet = makeXlsx({
      Applicants: [HEAD, ['SGC-24-7', 'Hill Homes', 'San Francisco', 80, 'Yes']]
    });
    const src = {
      ...base({ kind: 'column', file: 'app.xlsx', sheet: 'Applicants', column: 'AWARD' } as const),
      numberForm: /^SGC-\d{2}-\d+$/
    };
    const r = roundOf(src, reader({ 'app.xlsx': sheet }));
    expect(r.sanFrancisco.map((x) => [x.application, x.awarded])).toEqual([['SGC-24-7', true]]);
    expect(() => roundOf({ ...src, numberForm: undefined }, reader({ 'app.xlsx': sheet }))).toThrow(
      /"SGC-24-7" is no application number/
    );
  });

  it('throws on a column the list does not have', () => {
    expect(() => roundOf({ ...base(null), homes: 'UNITS' }, reader(files))).toThrow(/UNITS/);
  });

  it('a list not held: statewide null and every row undecided', () => {
    const r = roundOf(base(null), reader(files));
    expect(r.statewide).toBeNull();
    expect(r.sanFrancisco.map((x) => x.awarded)).toEqual([null, null]);
  });
});

describe('correctRound', () => {
  const read = roundOf(base({ kind: 'sheet', file: 'award.xlsx', sheet: 'Awards' }), reader(files));
  const fix: ListCorrection = {
    round,
    application: 'CA-21-704',
    awarded: true,
    page: 'final list p.4, WAITLIST'
  };

  it('changes its one row and names it with its page', () => {
    const { round: out, lines } = correctRound(read, [fix]);
    expect(out.sanFrancisco.map((x) => x.awarded)).toEqual([false, true]);
    expect(out.statewide).toEqual(read.statewide);
    expect(lines).toEqual([
      `correction: ${round} CA-21-704 Bay View awarded (final list p.4, WAITLIST); the list as read says not awarded`
    ]);
  });

  it('throws on a correction the list as read already agrees with', () => {
    expect(() =>
      correctRound(read, [{ ...fix, application: 'CA-21-701', awarded: false }])
    ).toThrow(/CA-21-701.*already says not awarded; drop the correction/);
  });

  it('throws on a correction naming no row of the round', () => {
    expect(() => correctRound(read, [{ ...fix, application: 'CA-21-702' }])).toThrow(
      /CA-21-702.*no San Francisco row/
    );
  });
});

describe('extractProgramme', () => {
  const sources: ListSource[] = [
    base({ kind: 'sheet', file: 'award.xlsx', sheet: 'Awards' }),
    { ...base(null), round: 'federal-tax-credits-2022-r1', awarded: '2022-06-15' },
    {
      ...base({ kind: 'sheet', file: 'missing.xlsx', sheet: 'Awards' }),
      round: 'federal-tax-credits-2022-r2',
      awarded: '2022-11-30'
    }
  ];
  const byHand: ByHandRound[] = [
    {
      round: {
        id: 'federal-tax-credits-2022-r2',
        applicationsDue: null,
        awarded: 19326,
        statewide: { applications: 9, awards: 3 },
        sanFrancisco: [],
        source
      },
      page: 'list p.2'
    }
  ];

  it('reads each list, takes a by-hand round for one it cannot read, and names both', () => {
    const out = extractProgramme(sources, reader(files), [], byHand);
    expect(out.rounds.map((r) => r.id)).toEqual([
      round,
      'federal-tax-credits-2022-r1',
      'federal-tax-credits-2022-r2'
    ]);
    expect(out.unread).toEqual([]);
    expect(out.report).toContain(
      'by hand: federal-tax-credits-2022-r2, entered as printed (list p.2)'
    );
  });

  it('names a list it cannot read and has no by-hand round for', () => {
    const out = extractProgramme(sources, reader(files), [], []);
    expect(out.unread).toEqual(['federal-tax-credits-2022-r2']);
    expect(out.report.join('\n')).toMatch(
      /could not read federal-tax-credits-2022-r2: .*missing\.xlsx/
    );
  });

  it('names each application added from a staff document and each row left out', () => {
    const ahsc: ListSource = {
      ...base({ kind: 'status', column: 'Awarded', awarded: ['Awarded'] }),
      round: 'state-ahsc-2023-r7',
      applicants: { file: 'scores.xlsx', sheet: 'Final Scores' },
      application: null,
      name: 'Project Name',
      county: null,
      homes: null,
      sanFranciscoByHand: [],
      leftOut: [{ column: 'Awarded', match: /^Failed Threshold$/, reason: 'nothing to review' }],
      turnedDown: {
        page: 'Table 3, p.2',
        rows: [
          { name: 'India Basin', status: 'failed threshold', sanFrancisco: { homes: null } },
          { name: 'Gilded Park Apartments', status: 'withdrawn' }
        ]
      },
      awarded: '2023-08-30'
    };
    const read = reader({
      'scores.xlsx': makeXlsx({
        'Final Scores': [
          ['Project Name', 'Awarded'],
          ['Blank Workbook', 'Failed Threshold'],
          ['Elsewhere', 'Awarded']
        ]
      })
    });
    const out = extractProgramme([ahsc], read, [], []);
    expect(out.rounds[0].statewide).toEqual({ applications: 2, awards: 1 });
    expect(out.report).toEqual(
      expect.arrayContaining([
        'added: state-ahsc-2023-r7 India Basin, failed threshold, San Francisco row (Table 3, p.2)',
        'left out: state-ahsc-2023-r7 Gilded Park Apartments, withdrawn (Table 3, p.2)',
        'left out: state-ahsc-2023-r7 Blank Workbook, nothing to review (Awarded "Failed Threshold")'
      ])
    );
  });

  it('names the rows a by-hand round leaves out', () => {
    const hand: ByHandRound = {
      round: { ...byHand[0].round },
      page: 'list p.2',
      printed: 10,
      leftOut: [{ name: 'Joe B', reason: 'nothing to review', page: 'p.3' }]
    };
    const out = extractProgramme(sources, reader(files), [], [hand]);
    expect(out.report).toContain(
      'left out: federal-tax-credits-2022-r2 Joe B, nothing to review (p.3)'
    );
  });

  it("checks a by-hand round's count: rows printed less those left out", () => {
    const hand = (printed: number | undefined): ByHandRound => ({
      round: { ...byHand[0].round }, // 9 applications
      page: 'list p.2',
      printed,
      leftOut: [{ name: 'Joe B', reason: 'nothing to review', page: 'p.3' }]
    });
    expect(() => extractProgramme(sources, reader(files), [], [hand(11)])).toThrow(
      /federal-tax-credits-2022-r2: 11 rows printed less 1 left out is 10, not the 9 entered/
    );
    expect(() => extractProgramme(sources, reader(files), [], [hand(undefined)])).toThrow(
      /federal-tax-credits-2022-r2: .*leaves rows out but gives no count of the rows printed/
    );
  });

  it('names each San Francisco row entered by hand, with its page', () => {
    const ahsc: ListSource = {
      ...base({ kind: 'status', column: 'Awarded', awarded: ['Awarded'] }),
      round: 'state-ahsc-2023-r7',
      applicants: { file: 'scores.xlsx', sheet: 'Final Scores' },
      application: null,
      name: 'Project Name',
      county: null,
      homes: null,
      sanFranciscoByHand: [
        { column: 'Project Name', value: '160 Freelon', homes: 85, page: 'Appendix A p.1' }
      ],
      awarded: '2023-08-30'
    };
    const read = reader({
      'scores.xlsx': makeXlsx({
        'Final Scores': [
          ['Project Name', 'Awarded'],
          ['160 Freelon', 'Not Awarded'],
          ['Elsewhere', 'Awarded']
        ]
      })
    });
    const out = extractProgramme([ahsc], read, [], []);
    expect(out.report).toContain(
      'by hand: state-ahsc-2023-r7 San Francisco row Project Name "160 Freelon", homes 85 ' +
        '(Appendix A p.1)'
    );
  });

  it('applies the corrections and names them', () => {
    const fix: ListCorrection = { round, application: 'CA-21-704', awarded: true, page: 'p.4' };
    const out = extractProgramme(sources, reader(files), [fix], byHand);
    expect(out.rounds[0].sanFrancisco[1].awarded).toBe(true);
    expect(out.report.join('\n')).toMatch(/correction: federal-tax-credits-2021-r3 CA-21-704/);
  });

  it('throws on a correction for a round it does not read', () => {
    const fix: ListCorrection = {
      round: 'federal-tax-credits-2030-r1',
      application: 'CA-30-1',
      awarded: true,
      page: 'p.1'
    };
    expect(() => extractProgramme(sources, reader(files), [fix], byHand)).toThrow(
      /federal-tax-credits-2030-r1/
    );
  });
});

describe('withStaff', () => {
  it('throws on a staff entry whose key names no source round', () => {
    const src = { ...base(null), round: 'state-ahsc-2023-r7' };
    expect(withStaff([src], { 'state-ahsc-2023-r7': { leftOut: [] } })[0].leftOut).toEqual([]);
    expect(() => withStaff([src], { 'state-ahsc-2023-r8': { leftOut: [] } })).toThrow(
      /staff entry state-ahsc-2023-r8 names no round of the lists/
    );
  });
});
