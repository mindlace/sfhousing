import type { Day } from '$lib/timelapse/time';
import type { Dollars, RoundProgramme } from '$lib/timelapse/types';

/** The award days of `p`'s rounds that fall in model month `month`. */
export function roundDays(p: RoundProgramme, asOf: Day, month: number): Day[] {
  void p;
  void asOf;
  void month;
  throw new Error('not implemented: roundDays');
}

/** The odds of one application: awarded / decided times `multiple`, never above 1. */
export function oddsOf(p: RoundProgramme, multiple: number): number {
  void p;
  void multiple;
  throw new Error('not implemented: oddsOf');
}

/** The cap on one application at a round held on `day`; null for none. */
export function capOn(p: RoundProgramme, day: Day): Dollars | null {
  void p;
  void day;
  throw new Error('not implemented: capOn');
}
