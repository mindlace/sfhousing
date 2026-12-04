/** R1's gap commitment, written once: D1's cityCommitted and C1's gapPerHome call it. */
import type { AffordableRecord } from './types';

/**
 * A record's gap commitment: its final gap loan where it has one, else its preliminary gap loan,
 * plus any additional gap loan. The final is the preliminary made firm, never a second sum. Where
 * a loan's amount includes an earlier loan of the record, the builder has already taken that
 * loan's printed amount out of it, so each City dollar is counted once.
 */
export function gapCommitment(record: AffordableRecord): number {
  const firm = record.loans.some((l) => l.kind === 'finalGap') ? 'finalGap' : 'preliminaryGap';
  return record.loans
    .filter((l) => l.kind === firm || l.kind === 'additionalGap')
    .reduce((n, l) => n + l.dollars, 0);
}
