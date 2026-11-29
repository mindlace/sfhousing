import type { FinanceFrame } from '../policy/frame';
import type { StepCtx } from '../types';
import type { Part } from './pools';

/** The frame's programmes on offer from pool `pool` (frame index) that reach affordable homes. */
export function offeredOf(frame: FinanceFrame, pool: number): number[] {
  void [frame, pool];
  throw new Error('not implemented: offeredOf');
}

/** The closing programmes: those on offer from the pool that pays each programme whose rounds close. */
export function closingOf(frame: FinanceFrame): number[] {
  void frame;
  throw new Error('not implemented: closingOf');
}

/** The frame programmes `row` holds a booking of. */
export function heldOf(ctx: StepCtx, row: number): number[] {
  void [ctx, row];
  throw new Error('not implemented: heldOf');
}

/** A row priced over a set of programmes. */
export interface RowPrice {
  /** One part for each programme of the set, in the set's order. */
  parts: Part[];
  /** Whether the parts cover the row's whole cost. */
  covered: boolean;
}

/** Prices `row` this month over the frame programmes `set`. */
export function priceRow(ctx: StepCtx, row: number, set: readonly number[]): RowPrice {
  void [ctx, row, set];
  throw new Error('not implemented: priceRow');
}
