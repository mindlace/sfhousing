/** What one invariant found, whichever step checked it. */
export interface InvariantResult {
  id: `V${number}`;
  ok: boolean;
  detail: string;
}
