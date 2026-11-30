// The cases where the State's two documents disagree (a round's own list and the CTCAC workbook),
// each entered only by a ruling. ctcacCheck passes a mismatch that one of these names.

/** A disagreement of the State's two documents, entered only by a ruling. */
export interface AcceptedCase {
  /** The State's form, 'CA-21-760'. */
  application: string;
  /** The R2 round id. */
  round: string;
  /** What the round's own list prints. */
  list: string;
  /** What the CTCAC workbook prints. */
  workbook: string;
  /** One line. */
  reason: string;
}

export const ACCEPTED_CASES: readonly AcceptedCase[] = [
  {
    application: 'CA-22-570',
    round: 'federal-tax-credits-2022-r2',
    list:
      'awarded: 22-570, 98 Franklin, $26,794,425 (2022 Round 2 Final List of Awards, p.2, ' +
      'Bay Area Region)',
    workbook: 'no row: no CA-2022-570 and no 98 Franklin on any sheet of the List of Projects',
    reason: 'The State awarded it in the round and its credit workbook does not list it (ruling).'
  }
];
