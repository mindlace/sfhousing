// R1's gap commitment (project-records spec §sec-tests): the final gap loan over the preliminary,
// the preliminary with no final, an additional loan added to either, 0 with no gap loan, and each
// City dollar once where a loan includes an earlier one.
import { describe, expect, it } from 'vitest';
import type { TranscribedLoan } from '../../enrichment/mohcd-reports-schema';
import { buildAffordableRecords } from '../../lib/affordable-records/build';
import { gapCommitment } from '../../lib/affordable-records/gap-commitment';
import type { AffordableRecord } from '../../lib/affordable-records/types';
import { miniAffordableRecords } from '../fixtures/affordable-mini';
import { cityRow, rawWith } from './raw-helper';

/** A City-backed call record before construction with the given loans. */
function withLoans(loans: AffordableRecord['loans']): AffordableRecord {
  const r = miniAffordableRecords().find((x) => x.id === 'AFF:F-6');
  if (r === undefined) throw new Error('no record AFF:F-6');
  return { ...r, loans, applications: [] };
}

describe('gapCommitment', () => {
  it('takes the final gap loan over the preliminary, never both', () => {
    const r = withLoans([
      { kind: 'preliminaryGap', day: 19000, dollars: 5000000 },
      { kind: 'finalGap', day: 20000, dollars: 9000000 }
    ]);
    expect(gapCommitment(r)).toBe(9000000);
  });

  it('takes the preliminary gap loan where there is no final', () => {
    expect(
      gapCommitment(withLoans([{ kind: 'preliminaryGap', day: 19000, dollars: 5000000 }]))
    ).toBe(5000000);
  });

  it('adds an additional gap loan to the final or the preliminary', () => {
    const additional = { kind: 'additionalGap' as const, day: 20100, dollars: 1000000 };
    expect(
      gapCommitment(withLoans([{ kind: 'finalGap', day: 20000, dollars: 9000000 }, additional]))
    ).toBe(10000000);
    expect(
      gapCommitment(
        withLoans([{ kind: 'preliminaryGap', day: 19000, dollars: 5000000 }, additional])
      )
    ).toBe(6000000);
  });

  it('is 0 for a record with no gap loan', () => {
    expect(gapCommitment(withLoans([]))).toBe(0);
    expect(
      gapCommitment(
        withLoans([
          { kind: 'acquisition', day: 18000, dollars: 4000000 },
          { kind: 'predevelopment', day: 18500, dollars: 1500000 }
        ])
      )
    ).toBe(0);
  });

  describe('on records as the builder writes them', () => {
    const report = (id: string, to: string) => ({
      id,
      title: `Report ${id}`,
      period: { from: `${to.slice(0, 4)}-01-01`, to },
      file: `city/${id}.pdf`,
      url: `https://example.invalid/${id}.pdf`,
      retrieved: '2026-11-01'
    });
    const loan = (
      kind: TranscribedLoan['kind'],
      dollars: number,
      o: Partial<TranscribedLoan> = {}
    ): TranscribedLoan => ({
      kind,
      approved: '2022-01-01',
      dollars,
      printed: `${kind} ${dollars}`,
      includes: [],
      ...o
    });
    const entry = (report: string, loans: TranscribedLoan[]) => ({
      report,
      page: 1,
      project: 'One',
      address: '1 Main St',
      homes: 40,
      status: 'Predevelopment',
      stage: 'preConstruction' as const,
      procurement: null,
      loans,
      spent: null,
      applications: [],
      bondStatus: null,
      constructionStart: null
    });
    /** The record P1 from two reports, A then B, with these loans. */
    const run = (a: TranscribedLoan[], b: TranscribedLoan[]): AffordableRecord => {
      const { records } = buildAffordableRecords(
        rawWith({
          cityPipeline: [cityRow({})],
          mohcdReports: {
            schema: 1,
            reports: [report('A', '2023-03-31'), report('B', '2023-06-30')],
            entries: [entry('A', a), entry('B', b)],
            notFound: []
          }
        }),
        { asOf: 20742, listDay: 20742, fixture: true }
      );
      const r = records.find((x) => x.id === 'AFF:P1');
      if (!r) throw new Error('no record AFF:P1');
      return r;
    };

    it('takes a later report final over an earlier preliminary, adding an additional', () => {
      const final = run([loan('preliminaryGap', 5_000_000)], [loan('finalGap', 9_000_000)]);
      expect(final.loans.map((l) => l.kind)).toEqual(['finalGap']);
      expect(gapCommitment(final)).toBe(9_000_000);
      const added = run(
        [loan('preliminaryGap', 5_000_000)],
        [loan('finalGap', 9_000_000), loan('additionalGap', 1_000_000)]
      );
      expect(gapCommitment(added)).toBe(10_000_000);
    });

    it('counts a loan another includes once', () => {
      // The final gap's amount includes the predevelopment loan: its 1.5 million once.
      const pre = run(
        [loan('predevelopment', 1_500_000)],
        [loan('finalGap', 9_000_000, { includes: ['predevelopment'] })]
      );
      expect(gapCommitment(pre)).toBe(7_500_000);
      expect(pre.loans.reduce((n, l) => n + l.dollars, 0)).toBe(9_000_000);
      // An additional gap whose amount includes the final: 10 million in all, not 19.
      const both = run(
        [loan('finalGap', 9_000_000)],
        [loan('finalGap', 9_000_000), loan('additionalGap', 10_000_000, { includes: ['finalGap'] })]
      );
      expect(gapCommitment(both)).toBe(10_000_000);
    });
  });
});
