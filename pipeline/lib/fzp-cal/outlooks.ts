import { todayHolds, type CostParts, type OutlookSet } from '../../../src/lib/sim/choice/types';
import type { Day } from '../../../src/lib/timelapse/types';
import type { CalOutput } from './calibrate';

/**
 * K2: the outlook set. Absent input gives only `today-holds`, which is the default. This stub
 * reads nothing beyond the dataset date.
 */
export function buildOutlooks(
  _raw: unknown,
  ctx: { asOf: Day; parts: CostParts; fixture: boolean }
): OutlookSet {
  return { default: 'today-holds', outlooks: [todayHolds(ctx.asOf)] };
}

export function outlooksReport(_out: CalOutput): string[] {
  return [];
}

export function outlooksProblems(_out: CalOutput): string[] {
  return [];
}
