import type { Day } from '$lib/timelapse/time';
import { STAGE_ORDER } from '$lib/timelapse/types';
import { FIN_AWARDED, type StepCtx, type World } from '../../types';
import { affordableRow } from './hand';

// The money system's own test helpers: hand rows waiting for release, and a context that records
// releases instead of making them.

const STAGES = STAGE_ORDER.length;
const PERMIT_ISSUED = STAGE_ORDER.indexOf('permitIssued');

/**
 * A City-backed row by hand (affordableRow: ORIGIN_SIM, kind 1, BACKING_CITY), alive at
 * permitIssued with entered[permitIssued] = `issued`, `closing` as given, `fin` (default
 * FIN_AWARDED) and `homes` (default 40).
 */
export function waitingRow(
  world: World,
  o: { issued: Day; closing: Day; fin?: number; homes?: number }
): number {
  const row = affordableRow(world, o.homes ?? 40, 8);
  const p = world.projects;
  p.fin[row] = o.fin ?? FIN_AWARDED;
  p.stage[row] = PERMIT_ISSUED;
  p.entered[row * STAGES + PERMIT_ISSUED] = o.issued;
  p.closing[row] = o.closing;
  return row;
}

/** `ctx` with `release` recording each call in `released` instead of moving the row. */
export function recordingCtx(ctx: StepCtx): {
  ctx: StepCtx;
  released: { row: number; day: Day }[];
} {
  const released: { row: number; day: Day }[] = [];
  return {
    ctx: { ...ctx, release: (row: number, day: Day) => void released.push({ row, day }) },
    released
  };
}
