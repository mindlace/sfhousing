import type { InFlightProject } from '$lib/timelapse/projects';
import type { Day } from '$lib/timelapse/time';
import type { SimPolicy4 } from '$lib/timeline/policy4';
import { STAGE_ORDER, type AffordableModel } from '$lib/timelapse/types';
import { miniFinance } from '../../fixtures/money-mini';
import type { SimInput } from '../../input/types';
import { compileTimeline, type CompileCtx } from '../../policy/compile';
import type { PolicyTimeline } from '../../policy/frame';
import { miniCompileCtx } from '../../policy/test/compile-fixtures';
import { staticsOf } from '../../statics';
import { affordableInput } from '../../test/money';
import { Recorder, runWorld } from '../../test/run';
import {
  FIN_AWARDED,
  type LedgerEvent,
  type MoneySystem,
  type StepCtx,
  type World
} from '../../types';
import { withMoney } from '../../world';
import { createMoneySystem } from '../system';
import { WIDE } from './city';
import { affordableRow } from './hand';

// The money system's own test helpers: hand rows waiting for release, a context that records
// releases instead of making them, and whole runs on the mini city under the money system.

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

/** The window of `moneyCtx` when none is given: ten years. */
export const MONEY_MONTHS = 120;

/**
 * The mini city's compile context with public money under rounds: `miniCompileCtx({ finance:
 * true })` (window `o.months`, default `MONEY_MONTHS`) whose finance is the money fixture's
 * (`miniFinance` of `fixtures/money-mini.ts`, with `miniRoundsModel` and setting `'today-holds'`;
 * `o.finance` instead when given), and whose calibration and projects are `affordableInput`'s:
 * `calibration.affordable` is `o.model` (default `WIDE`) and the projects named in `o.projects`
 * take the fields given. The two mini inputs hold the same projects and dataset date.
 */
export function moneyCtx(
  o: {
    model?: AffordableModel;
    projects?: Record<string, Partial<InFlightProject>>;
    months?: number;
    finance?: NonNullable<SimInput['finance']>;
  } = {}
): CompileCtx {
  const ctx = miniCompileCtx({ finance: true, windowMonths: o.months ?? MONEY_MONTHS });
  const laid = affordableInput({ model: o.model ?? WIDE, projects: o.projects });
  const input: SimInput = {
    ...ctx.input,
    calibration: laid.calibration,
    projects: laid.projects,
    finance: o.finance ?? miniFinance(ctx.input.asOf)
  };
  return { ...ctx, input };
}

/** `doc` compiled on `ctx` (no lots, base 'plan') to the end of its window. */
export function moneyTimeline(doc: SimPolicy4, ctx: CompileCtx): PolicyTimeline {
  const c = compileTimeline(doc, {}, ctx, 'plan');
  while (!c.step(Infinity));
  return c.result();
}

/**
 * A `Recorder` that also keeps every ledger event, in the order sent. `ledger` is a bound arrow:
 * the money functions read it off the sink and call it unbound.
 */
export class MoneyRecorder extends Recorder {
  booked: LedgerEvent[] = [];
  ledger = (e: LedgerEvent): void => void this.booked.push(e);
}

/**
 * `ctx`'s input stepped through month `through` on `timeline` under
 * `withMoney(o.system ?? createMoneySystem())`, every world event recorded with its month and
 * every ledger event kept.
 */
export function moneyRun(
  ctx: CompileCtx,
  timeline: PolicyTimeline,
  seed: number,
  through: number,
  o: { system?: MoneySystem } = {}
): { world: World; rec: Recorder; ledger: LedgerEvent[] } {
  const m = withMoney(o.system ?? createMoneySystem());
  const rec = new MoneyRecorder();
  const world = runWorld(staticsOf(ctx.input), timeline, seed, through, rec, {
    create: m.createWorld,
    step: m.step,
    plan: m.planDue
  });
  return { world, rec, ledger: rec.booked };
}
