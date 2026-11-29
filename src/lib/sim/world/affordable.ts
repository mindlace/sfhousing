import type { StepCtx } from './types';

/** A building of an affordable project on a lot: an option, its homes and its stories. */
export interface AffordableBuilding {
  f: number;
  units: number;
  stories: number;
}

/** The building an affordable project puts on free `lot` under the month's view; null when no option gains a home. */
export function affordableBuilding(ctx: StepCtx, lot: number): AffordableBuilding | null {
  void ctx;
  void lot;
  throw new Error('not implemented: affordableBuilding');
}

/** The option of the most homes, at most `homes`, an affordable project may build on free `lot`; null when none. */
export function affordableUpTo(
  ctx: StepCtx,
  lot: number,
  homes: number
): AffordableBuilding | null {
  void ctx;
  void lot;
  void homes;
  throw new Error('not implemented: affordableUpTo');
}
