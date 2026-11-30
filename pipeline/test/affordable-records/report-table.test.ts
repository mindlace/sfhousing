import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseMohcdReports } from '../../enrichment/mohcd-reports-schema';
import { PROCUREMENT } from '../../lib/affordable-records/procurement';
import {
  financingRows,
  latestMonthDay,
  tableLoans
} from '../../lib/affordable-records/report-table';

/** AH_Report-Q1_2024-FINAL.pdf p. 3 as pdftotext -layout prints it: the header and the Kapuso row. */
const PAGE_3 = [
  'HOUSING DELIVERY REPORT - 100% Affordable Housing',
  '1) Financing Updates',
  'Q1 CY 2024',
  'January 1 - March 31, 2024',
  '',
  '                                           Project Information                                                                                                   MOHCD Funding                                                                           HCD or State Funding Applied For in 2024               HCD or State Program Funding Awarded To Date         TCAC/CDLAC Funding        Target or',
  '                                                                                                      Most Recent                                                                                                                                                                                                                                                                             Actual TCO              Summary / Causes of Delay',
  '                                           Street                               Sup.    Procurement                                    Per-Unit   LC Approval                  Per-Unit   LC Approval                 Per-Unit   LC Approval              Amount                      Amount                                Amount                     Amount',
  'Status                    Name                          Street        # Units                       Loan Committee      Amount                                  Amount                                  Amount                                    Type                    Type                      Status      Type                        Type                    Amount          Status     Awarded',
  '                                          Number                                Dist.      Source                                    Subsidy Amt.     Date                   Subsidy Amt.     Date                  Subsidy Amt.     Date                Applied For                 Applied For                            Awarded                    Awarded',
  '                                                                                                       Approval',
  '',
  ' COMPLETE /                                                                                                                                         Jan. 2019                              Mar. 2017',
  '                   Kapuso at the Upper                                                                                                                                                                                                                                                                          AHSC                                                                          5/25/2023',
  '                                           2340     San Jose Avenue    130       11       2018 RFQ       Final Gap      23,151,666       178,090   (amended      4,300,000       N/A       (amended                                                                                                                         20,000,000                              44,532,832    Committed',
  '                          Yard                                                                                                                                                                                                                                                                               (2020/Rd. 5)                                                                      (actual)',
  '  LEASED UP                                                                                                                                        Mar. 2021)                              June 2019)',
  '',
  '',
  ''
].join('\n');
/** Two pages before it, so the excerpt is the report's third page. */
const TEXT = ['cover', 'letter', PAGE_3].join('\f');

describe('financingRows', () => {
  it('reads the Kapuso at the Upper Yard row of CY2024 Q1 p. 3', () => {
    const rows = financingRows(TEXT, 'mohcd-109-3-cy2024-q1');
    expect(rows).toHaveLength(1);
    const [r] = rows;
    expect(r.report).toBe('mohcd-109-3-cy2024-q1');
    expect(r.page).toBe(3);
    expect(r.project).toBe('Kapuso at the Upper Yard');
    expect(r.address).toBe('2340 San Jose Avenue');
    expect(r.homes).toBe(130);
    expect(r.procurement).toBe('2018 RFQ');
    expect(r.status).toBe('COMPLETE / LEASED UP');
    expect(r.stage).toBe('complete');
    expect(r.bondStatus).toBe('44,532,832 Committed');
    expect(r.printedLoans).toEqual([
      {
        column: 1,
        type: 'Final Gap',
        dollars: 23151666,
        perUnit: '178,090',
        printed: 'Jan. 2019 (amended Mar. 2021)',
        day: '2021-03-01'
      },
      {
        column: 2,
        type: null,
        dollars: 4300000,
        perUnit: 'N/A',
        printed: 'Mar. 2017 (amended June 2019)',
        day: '2019-06-01'
      }
    ]);
    expect(r.loans).toEqual([
      {
        kind: 'finalGap',
        approved: '2021-03-01',
        dollars: 23151666,
        printed: 'Final Gap 23,151,666 Jan. 2019 (amended Mar. 2021)',
        includes: []
      }
    ]);
    expect(r.untyped).toEqual([
      {
        approved: '2019-06-01',
        dollars: 4300000,
        perHome: null,
        column: 1,
        latest: 'finalGap',
        printed: '4,300,000 Mar. 2017 (amended June 2019)',
        includes: []
      }
    ]);
    expect(r.cityTotal).toBe(23151666);
    expect(r.printed.awardedType1).toBe('AHSC (2020/Rd. 5)');
    expect(r.printed.awardedAmount1).toBe('20,000,000');
    expect(r.printed.tco).toBe('5/25/2023 (actual)');
  });

  it('takes the first of the latest month printed', () => {
    expect(latestMonthDay('Nov. 2016 (amended Oct. 2017)')).toBe('2017-10-01');
    expect(latestMonthDay('Jan 2024')).toBe('2024-01-01');
    expect(latestMonthDay('April 2023')).toBe('2023-04-01');
    expect(latestMonthDay('Sept. 2021')).toBe('2021-09-01');
    expect(latestMonthDay('-')).toBeNull();
  });
});

describe('tableLoans', () => {
  const amount = (column: number, dollars: number, perUnit: string, printed: string) => ({
    column,
    type: null,
    dollars,
    perUnit,
    printed,
    day: latestMonthDay(printed)
  });
  it('types the pair a predevelopment-and-preliminary-gap approval prints', () => {
    const t = tableLoans([
      { ...amount(1, 3000000, '-', 'Jan. 2023'), type: 'Predevelopment and Preliminary Gap' },
      amount(2, 14000000, '112,903', 'Jan. 2023')
    ]);
    expect(t.loans.map((l) => [l.kind, l.dollars])).toEqual([
      ['predevelopment', 3000000],
      ['preliminaryGap', 14000000]
    ]);
    expect(t.untyped).toEqual([]);
  });
  it('gives no loan for a type that names no kind', () => {
    const t = tableLoans([
      { ...amount(1, 4000000, '52,632', 'Mar. 2024'), type: 'Rehabilitation' }
    ]);
    expect(t).toEqual({ loans: [], untyped: [], cityTotal: null });
  });
});

describe('the transcribed reports', () => {
  const file = parseMohcdReports(
    JSON.parse(readFileSync('pipeline/enrichment/mohcd-reports.json', 'utf8')),
    'mohcd-reports.json'
  );
  it('gives every report entries', () => {
    const empty = file.reports.filter((r) => !file.entries.some((e) => e.report === r.id));
    expect(empty.map((r) => r.id)).toEqual([]);
  });
  it('maps every printed procurement source in PROCUREMENT', () => {
    const missing = file.entries.filter(
      (e) => e.procurement !== null && !(e.procurement in PROCUREMENT)
    );
    expect(missing.map((e) => `${e.report} p. ${e.page}: ${e.procurement}`)).toEqual([]);
  });
});
