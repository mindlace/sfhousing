// R1's gap commitment (project-records spec §sec-tests): the final gap loan over the preliminary,
// the preliminary with no final, an additional loan added to either, 0 with no gap loan, and each
// City dollar once where a loan includes an earlier one.
import { describe, expect, it } from 'vitest';
import type { TranscribedLoan, UntypedAmount } from '../../enrichment/mohcd-reports-schema';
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
    const entry = (
      report: string,
      loans: TranscribedLoan[],
      cityTotal?: number,
      untyped?: UntypedAmount[]
    ) => ({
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
      constructionStart: null,
      ...(cityTotal === undefined ? {} : { cityTotal }),
      ...(untyped === undefined ? {} : { untyped })
    });
    /** The record P1 from two reports, A then B, with these loans; B may print the City's total. */
    const run = (
      a: TranscribedLoan[],
      b: TranscribedLoan[],
      total?: number,
      untypedB?: UntypedAmount[]
    ): AffordableRecord => {
      const { records } = buildAffordableRecords(
        rawWith({
          cityPipeline: [cityRow({})],
          mohcdReports: {
            schema: 1,
            reports: [report('A', '2023-03-31'), report('B', '2023-06-30')],
            entries: [entry('A', a), entry('B', b, total, untypedB)],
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
        [
          loan('finalGap', 9_000_000, {
            includes: [{ kind: 'predevelopment', known: 'statement' }]
          })
        ]
      );
      expect(gapCommitment(pre)).toBe(7_500_000);
      expect(pre.loans.reduce((n, l) => n + l.dollars, 0)).toBe(9_000_000);
      // An additional gap whose amount includes the final: 10 million in all, not 19.
      const both = run(
        [loan('finalGap', 9_000_000)],
        [
          loan('finalGap', 9_000_000),
          loan('additionalGap', 10_000_000, {
            includes: [{ kind: 'finalGap', known: 'statement' }]
          })
        ]
      );
      expect(gapCommitment(both)).toBe(10_000_000);
    });

    // project-records spec §sec-tests, loans that contain loans (ruling project-records-10).
    const dollarsOf = (r: AffordableRecord) =>
      Object.fromEntries(r.loans.map((l) => [l.kind, l.dollars]));

    it('nets 2, 10 containing it and 13 containing the final to 2, 8 and 3, in any order', () => {
      const pre = loan('predevelopment', 2);
      const final = loan('finalGap', 10, {
        includes: [{ kind: 'predevelopment', known: 'exactSum' }]
      });
      const additional = loan('additionalGap', 13, {
        includes: [{ kind: 'finalGap', known: 'tableTotalRule' }]
      });
      for (const b of [
        [pre, final, additional],
        [additional, final, pre],
        [final, additional, pre]
      ]) {
        const r = run([], b);
        expect(dollarsOf(r)).toEqual({ predevelopment: 2, finalGap: 8, additionalGap: 3 });
        expect(r.loans.reduce((n, l) => n + l.dollars, 0)).toBe(13);
      }
      // The same with the predevelopment loan kept from the earlier report.
      expect(dollarsOf(run([pre], [additional, final]))).toEqual({
        predevelopment: 2,
        finalGap: 8,
        additionalGap: 3
      });
    });

    it("nets 78 Haight's table to the City's latest total, in either order", () => {
      const pre = loan('predevelopment', 2_600_250);
      const preliminary = loan('preliminaryGap', 24_146_217);
      const final = loan('finalGap', 26_746_467, {
        includes: [{ kind: 'predevelopment', known: 'exactSum' }]
      });
      const additional = loan('additionalGap', 30_525_994, {
        includes: [{ kind: 'finalGap', known: 'tableTotalRule' }]
      });
      const forward = run([pre, preliminary], [final, additional], 30_525_994);
      const backward = run([preliminary, pre], [additional, final], 30_525_994);
      for (const r of [forward, backward]) {
        expect(dollarsOf(r)).toEqual({
          predevelopment: 2_600_250,
          finalGap: 24_146_217,
          additionalGap: 3_779_527
        });
        expect(r.loans.reduce((n, l) => n + l.dollars, 0)).toBe(30_525_994);
        expect(gapCommitment(r)).toBe(24_146_217 + 3_779_527);
        expect(r.quality.some((q) => q.includes("City's total"))).toBe(false);
      }
      expect(backward.loans).toEqual(forward.loans);
    });

    it('does not take off twice a loan that a contained loan already holds', () => {
      // The additional gap lists the predevelopment loan beside the final that contains it.
      const r = run(
        [],
        [
          loan('predevelopment', 2),
          loan('finalGap', 10, { includes: [{ kind: 'predevelopment', known: 'exactSum' }] }),
          loan('additionalGap', 13, {
            includes: [
              { kind: 'predevelopment', known: 'statement' },
              { kind: 'finalGap', known: 'tableTotalRule' }
            ]
          })
        ]
      );
      expect(dollarsOf(r)).toEqual({ predevelopment: 2, finalGap: 8, additionalGap: 3 });
    });

    it('does not lower an unmarked final gap with a predevelopment line beside it', () => {
      const r = run([], [loan('predevelopment', 2), loan('finalGap', 10)]);
      expect(dollarsOf(r)).toEqual({ predevelopment: 2, finalGap: 10 });
      expect(r.quality.some((q) => q.includes('inferred'))).toBe(false);
    });

    it('lowers a final gap by a predevelopment loan kept from earlier, saying inferred', () => {
      const r = run(
        [loan('predevelopment', 2)],
        [loan('finalGap', 10, { includes: [{ kind: 'predevelopment', known: 'rolledInRule' }] })]
      );
      expect(dollarsOf(r)).toEqual({ predevelopment: 2, finalGap: 8 });
      expect(
        r.quality.some(
          (q) => q.includes('finalGap') && q.includes('predevelopment') && q.includes('inferred')
        )
      ).toBe(true);
    });

    it("notes loans that sum to other than the report's printed total, with both figures", () => {
      const r = run(
        [loan('acquisition', 5)],
        [
          loan('predevelopment', 2),
          loan('finalGap', 10, { includes: [{ kind: 'predevelopment', known: 'exactSum' }] })
        ],
        10
      );
      expect(r.quality).toContain(
        "the loans sum to 15; report B, page 1 prints the City's total as 10"
      );
    });

    it('refuses a rolledInRule mark on a final gap with a predevelopment line beside it', () => {
      expect(() =>
        run(
          [],
          [
            loan('predevelopment', 2),
            loan('finalGap', 10, {
              includes: [{ kind: 'predevelopment', known: 'rolledInRule' }]
            })
          ]
        )
      ).toThrow(/report B, page 1.*rolledInRule/);
    });

    it('refuses a mark naming a loan the record never held', () => {
      expect(() =>
        run([], [loan('finalGap', 10, { includes: [{ kind: 'acquisition', known: 'statement' }] })])
      ).toThrow(/AFF:P1.*finalGap.*acquisition.*never held/);
      // A preliminary gap the final replaced was held: the mark is no error.
      const r = run(
        [loan('preliminaryGap', 5)],
        [loan('finalGap', 10, { includes: [{ kind: 'preliminaryGap', known: 'statement' }] })]
      );
      expect(dollarsOf(r)).toEqual({ finalGap: 10 });
    });

    it('refuses two loans that each contain the other', () => {
      expect(() =>
        run(
          [],
          [
            loan('finalGap', 10, { includes: [{ kind: 'additionalGap', known: 'statement' }] }),
            loan('additionalGap', 13, { includes: [{ kind: 'finalGap', known: 'statement' }] })
          ]
        )
      ).toThrow(/AFF:P1.*contain each other/);
    });

    // project-records spec §sec-tests: an untyped amount is typed by another report, else by the
    // table's order with the note, else left out.
    const untyped = (dollars: number, o: Partial<UntypedAmount> = {}): UntypedAmount => ({
      approved: '2021-05-01',
      dollars,
      perHome: 1,
      column: 1,
      latest: 'additionalGap',
      printed: `$${dollars}`,
      includes: [],
      ...o
    });

    it("types an untyped amount by another report's typing of the same approval", () => {
      // The table's order would leave the second column out; report A typed that approval.
      const r = run(
        [loan('acquisition', 5, { approved: '2019-06-01' })],
        [loan('finalGap', 10)],
        undefined,
        [untyped(5, { approved: '2019-06-01', column: 2, latest: 'finalGap' })]
      );
      expect(dollarsOf(r)).toEqual({ acquisition: 5, finalGap: 10 });
      expect(r.quality).toContain(
        'the untyped amount of 5 (report B, page 1) is typed acquisition by report A, page 1'
      );
      expect(r.quality.some((q) => q.includes('inferred'))).toBe(false);
    });

    it("types 78 Haight's untyped amounts by the table's order, inferred", () => {
      const r = run(
        [],
        [
          loan('additionalGap', 30_525_994, {
            includes: [{ kind: 'finalGap', known: 'tableTotalRule' }]
          })
        ],
        30_525_994,
        [
          untyped(26_746_467, {
            perHome: 230_573,
            includes: [{ kind: 'predevelopment', known: 'exactSum' }]
          }),
          untyped(2_600_250, { approved: '2019-03-01', perHome: null, column: 2 })
        ]
      );
      expect(dollarsOf(r)).toEqual({
        predevelopment: 2_600_250,
        finalGap: 24_146_217,
        additionalGap: 3_779_527
      });
      expect(r.quality).toContain(
        "the untyped amount of 26746467 (report B, page 1) is typed finalGap by the table's order, inferred (tier 2)"
      );
      expect(r.quality).toContain(
        "the untyped amount of 2600250 (report B, page 1) is typed predevelopment by the table's order, inferred (tier 2)"
      );
      expect(r.quality.some((q) => q.includes("City's total"))).toBe(false);
    });

    it('leaves out an untyped amount neither rule types, naming it', () => {
      for (const u of [
        untyped(3, { column: 2, latest: 'finalGap' }),
        untyped(3, { column: 1, latest: 'preliminaryGap' })
      ]) {
        const r = run([], [loan(u.latest, 10)], undefined, [u]);
        expect(dollarsOf(r)).toEqual({ [u.latest]: 10 });
        expect(r.quality).toContain(
          "the untyped amount of 3 (report B, page 1) is left out: no report and not the table's order types it"
        );
      }
    });
  });
});
