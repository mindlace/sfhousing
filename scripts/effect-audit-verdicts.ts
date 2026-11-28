// The verdicts of the effect audit: a flagged effect the model gives that evidence outside it
// says is real. None yet.
import type { Verdict } from './lib/effect-audit';

const blank = (s: string) => s.trim() === '';

/** The list itself when every verdict is well formed, else a refusal naming the key. */
export function verdictList(list: readonly Verdict[]): readonly Verdict[] {
  for (const v of list) {
    const refuse = (why: string): never => {
      throw new Error(`verdict ${v.key}: ${why}`);
    };
    if (v.key.includes(':off-differs:')) refuse('off-differs is a defect and takes no verdict');
    if (![0, 1, 2, 3].includes(v.tier)) refuse(`tier ${v.tier} is below the evidence bar (3)`);
    if (blank(v.mechanism)) refuse('the mechanism is empty');
    if (blank(v.evidence)) refuse('the evidence is empty');
  }
  return list;
}

export const VERDICTS: readonly Verdict[] = verdictList([]);
