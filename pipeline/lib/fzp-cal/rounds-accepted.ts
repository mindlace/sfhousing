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

export const ACCEPTED_CASES: readonly AcceptedCase[] = [];
