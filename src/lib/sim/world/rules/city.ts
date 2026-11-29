import type { Dollars } from '$lib/timelapse/types';
import type { Day } from '$lib/timelapse/time';
import type { FinanceFrame } from '../policy/frame';

/** The homes the City's money funds a year, seen from `day`. */
export function fundedPerYear(
  finance: FinanceFrame,
  day: Day,
  gapPerHome: Dollars,
  years: number
): number {
  void [finance, day, gapPerHome, years];
  throw new Error('not implemented: fundedPerYear');
}

/** The homes a site call buys: 0 when the pipeline is at or above its target. */
export function callHomes(pipelineHomes: number, perYear: number, years: number): number {
  void [pipelineHomes, perYear, years];
  throw new Error('not implemented: callHomes');
}
