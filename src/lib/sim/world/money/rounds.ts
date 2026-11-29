import type { StepCtx } from '../types';

/** Holds the frame's rounds of this month whose programme has `closes` equal to `closes`. */
export function holdRounds(ctx: StepCtx, closes: boolean): void {
  void [ctx, closes];
  throw new Error('not implemented: holdRounds');
}
