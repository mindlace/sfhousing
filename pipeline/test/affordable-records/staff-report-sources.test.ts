import { describe, expect, it } from 'vitest';
import { draftEntry, sourcesTable } from '../../lib/affordable-records/staff-report-sources';

/** CA-20-545's table as pdftotext -layout prints it: the footnoted label over two lines. */
const FOOTNOTED = [
  'CA-20-545                                             1                    April 14, 2020',
  '\fProject Information',
  'CA-20-545                                          2                       April 14, 2020',
  '\fProject Cost Summary at Application',
  'Total                                       $71,031,902',
  '',
  '                 Construction Financing                                Permanent Financing',
  'Source                                     Amount         Source                               Amount',
  'Citibank, N.A.                        $38,930,000         Citigroup Global Markets, Inc.   $34,256,000',
  '               1                      $21,435,638                       1                   $7,787,208',
  'SFHAF - HHF                                               SFHAF - HHF',
  'Deferred Costs                          $3,352,922        General Partner Capital           $5,139,970',
  'General Partner Capital                 $5,139,970        Tax Credit Equity                $23,848,724',
  'Tax Credit Equity                       $2,173,372        TOTAL                            $71,031,902',
  '',
  '*Less Fee Waivers, Seller Carryback Loans, and Deferred Developer Fee',
  '1',
  '  SFHAF - San Francisco Housing Accelerator Fund / HHF - Homes for the Homeless fund',
  '',
  'Determination of Credit Amount(s)',
  'Requested Eligible Basis:                                  $57,471,909'
].join('\n');

/** A table whose permanent column runs past the construction column into its TOTAL line. */
const WITH_TOTAL = [
  '\f               Construction Financing                                      Permanent Financing',
  'Source                                      Amount        Source                                     Amount',
  'JP Morgan Chase                         $57,908,250       JP Morgan Chase                        $17,291,000',
  'SF MOHCD Loan                           $24,631,536       SF MOHCD Loan                          $32,954,616',
  'Tax Credit Equity                        $3,760,790       Income from Operations                     $96,000',
  '                                                          Tax Credit Equity                      $38,975,901',
  '                                                          TOTAL                                  $89,317,517',
  '',
  '*Less Fee Waivers, Seller Carryback Loans, and Deferred Developer Fee',
  '**San Francisco Mayor’s Office of Housing and Community Development Loan',
  '',
  'Determination of Credit Amount(s)'
].join('\n');

/** CA-19-509's marks, printed above their labels in the text extract and before them on the page. */
const MARK_ABOVE = [
  '              Construction Financing                                   Permanent Financing',
  'Source                                 Amount              Source                              Amount',
  'Bank of America TE Loan            $76,680,000             Bank of America Tranche A        $7,902,000',
  '1                                                          1',
  '  MOHCD Gap Loan                   $18,892,995               MOHCD Gap Loan                $18,892,995',
  'Tax Credit Equity                  $6,298,517              TOTAL                           $26,794,995',
  '',
  '*Less Fee Waivers, Seller Carryback Loans, and Deferred Developer Fee',
  '1',
  '  MOHCD - Mayors Office Housing and Community Development'
].join('\n');

const HEADER = [
  '                     CALIFORNIA TAX CREDIT ALLOCATION COMMITTEE',
  '                                    Project Staff Report',
  '                                  Tax-Exempt Bond Project',
  '                                       April 14, 2020',
  '',
  'Project Number                      CA-20-545',
  '',
  'Project Name                        833 Bryant Apartments',
  '     Site Address:                  833 Bryant Street',
  '                                    San Francisco, CA 94103             County: San Francisco',
  '     Total # of Units:               146'
].join('\n');

const src = (name: string, dollars: number) => ({ name, dollars, note: null });

describe('sourcesTable', () => {
  it('joins a footnoted label printed over two lines and reads the footnote and the page', () => {
    expect(sourcesTable(FOOTNOTED)).toEqual({
      page: 3,
      construction: [
        src('Citibank, N.A.', 38930000),
        src('SFHAF - HHF¹', 21435638),
        src('Deferred Costs', 3352922),
        src('General Partner Capital', 5139970),
        src('Tax Credit Equity', 2173372)
      ],
      permanent: [
        src('Citigroup Global Markets, Inc.', 34256000),
        src('SFHAF - HHF¹', 7787208),
        src('General Partner Capital', 5139970),
        src('Tax Credit Equity', 23848724)
      ],
      footnotes: [
        '¹SFHAF - San Francisco Housing Accelerator Fund / HHF - Homes for the Homeless fund'
      ]
    });
  });

  it('leaves the TOTAL line out of the sources and keeps a ** footnote as printed', () => {
    const t = sourcesTable(WITH_TOTAL);
    expect(t?.page).toBe(2);
    expect(t?.construction.map((s) => s.name)).toEqual([
      'JP Morgan Chase',
      'SF MOHCD Loan',
      'Tax Credit Equity'
    ]);
    expect(t?.permanent).toEqual([
      src('JP Morgan Chase', 17291000),
      src('SF MOHCD Loan', 32954616),
      src('Income from Operations', 96000),
      src('Tax Credit Equity', 38975901)
    ]);
    expect(t?.footnotes).toEqual([
      '**San Francisco Mayor’s Office of Housing and Community Development Loan'
    ]);
  });

  it('puts a mark printed above a label before it', () => {
    const t = sourcesTable(MARK_ABOVE);
    expect(t?.construction.map((s) => s.name)).toEqual([
      'Bank of America TE Loan',
      '¹MOHCD Gap Loan',
      'Tax Credit Equity'
    ]);
    expect(t?.permanent.map((s) => s.name)).toEqual([
      'Bank of America Tranche A',
      '¹MOHCD Gap Loan'
    ]);
    expect(t?.footnotes).toEqual(['¹MOHCD - Mayors Office Housing and Community Development']);
  });

  it('is null for a text with no sources table', () => {
    expect(sourcesTable('Project Staff Report\nNo table here')).toBeNull();
  });
});

describe('draftEntry', () => {
  const source = [
    'url: https://www.treasurer.ca.gov/ctcac/meeting/2019/x.pdf',
    'fetched-from: http://web.archive.org/web/2024id_/https://www.treasurer.ca.gov/x.pdf',
    'retrieved: 2026-11-29'
  ].join('\n');

  it("reads the header, the source file and the table, a footnote as its source's note", () => {
    const { entry, problems } = draftEntry(`${HEADER}\n${FOOTNOTED}`, source, 'evidence/x.pdf');
    expect(problems).toEqual([]);
    expect(entry).toMatchObject({
      application: 'CA-20-545',
      meeting: '2020-04-14',
      project: '833 Bryant Apartments',
      address: '833 Bryant Street',
      homes: 146,
      credit: '4%',
      round: null,
      roundPrinted: '',
      file: 'evidence/x.pdf',
      url: 'http://web.archive.org/web/2024id_/https://www.treasurer.ca.gov/x.pdf',
      retrieved: '2026-11-29',
      page: 3,
      cityLease: null
    });
    expect(entry.permanent[1]).toEqual({
      name: 'SFHAF - HHF¹',
      dollars: 7787208,
      note: 'footnote: ¹SFHAF - San Francisco Housing Accelerator Fund / HHF - Homes for the Homeless fund'
    });
    expect(entry.permanent[0].note).toBeNull();
  });

  it('reads a 9% round from the header and names a column that misses its TOTAL', () => {
    const text = HEADER.replace('Tax-Exempt Bond Project', '2019 First Round') + '\n' + MARK_ABOVE;
    const { entry, problems } = draftEntry(
      text,
      'url: u\nurl-checked: 2026-11-29 (same sha256)',
      'f'
    );
    expect([entry.credit, entry.round, entry.roundPrinted, entry.url]).toEqual([
      '9%',
      1,
      '2019 First Round',
      'u'
    ]);
    expect(entry.retrieved).toBe('2026-11-29');
    expect(problems).toEqual([
      'construction sums to 101871512, above the permanent TOTAL 26794995'
    ]);
  });

  it('holds each column to its own TOTAL, and a construction column without one to no more', () => {
    const header = HEADER + '\n';
    expect(draftEntry(header + WITH_TOTAL, '', 'f').problems).toEqual([]);
    const own = WITH_TOTAL.replace(
      '\n                                                          TOTAL',
      '\n' + ' '.repeat(23) + 'TOTAL' + ' '.repeat(17) + '$86,300,000       TOTAL'
    );
    expect(draftEntry(header + own, '', 'f').problems).toEqual([
      'construction sums to 86300576, TOTAL 86300000'
    ]);
    const off = WITH_TOTAL.replace('$89,317,517', '$89,317,516');
    expect(draftEntry(header + off, '', 'f').problems).toEqual([
      'permanent sums to 89317517, TOTAL 89317516'
    ]);
  });
});
