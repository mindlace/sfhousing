// Test support for the money hook (`withMoney`): a finance frame with nothing in it, a fake
// `MoneySystem` that logs its calls, the mini input with an affordable model, and lot finders.
// Browser-safe.
import { MARKET_TERMS, resolveTerms } from '$lib/sim/finance/terms';
import { seedHash } from '$lib/sim/world/rules/rng';
import type { InFlightProject } from '$lib/timelapse/projects';
import type { AffordableModel } from '$lib/timelapse/types';
import { affordableBuilding } from '../affordable';
import { lotRow } from '../columns';
import { miniAffordableModel } from '../fixtures/money-mini';
import type { SimInput } from '../input/types';
import type { FinanceFrame } from '../policy/frame';
import { ordinaryStart } from '../rates';
import type { MoneySystem, StepCtx, StepSink, World, WorldEvent } from '../types';
import { LOT_FREE } from '../types';
import { miniInput } from './mini';

/** A finance frame with no pools, no programmes, nothing offered and no arrivals. */
export const EMPTY_FINANCE: FinanceFrame = {
  pools: [],
  programmes: [],
  offered: new Uint8Array(0),
  terms: resolveTerms(MARKET_TERMS),
  arrivals: [],
  round: new Uint8Array(0),
  rounds: [],
  scale: new Float64Array(0),
  programmePool: new Int32Array(0),
  closing: [],
  payer: new Int32Array(0)
};

/**
 * A `MoneySystem` that logs each call (`'create'`, `'moneyIn:m'`, `'month:m'`,
 * `'event:kind:row'`), keeps the events passed to it, and does nothing else but call the
 * callbacks a test sets. `log` may be shared with other loggers to see one order.
 */
export class FakeMoney implements MoneySystem {
  events: WorldEvent[] = [];
  createOut: StepSink | null = null;
  onMoneyIn: (ctx: StepCtx) => void = () => {};
  onMonth: (ctx: StepCtx) => void = () => {};
  onEvent: (ctx: StepCtx, e: WorldEvent) => void = () => {};
  constructor(readonly log: string[] = []) {}
  create(_world: World, _statics: unknown, _frame: unknown, out: StepSink): void {
    this.log.push('create');
    this.createOut = out;
  }
  moneyIn(ctx: StepCtx): void {
    this.log.push(`moneyIn:${ctx.month}`);
    this.onMoneyIn(ctx);
  }
  onProjectEvent(ctx: StepCtx, e: WorldEvent): void {
    this.log.push(`event:${e.kind}:${e.row}`);
    this.events.push(e);
    this.onEvent(ctx, e);
  }
  month(ctx: StepCtx): void {
    this.log.push(`month:${ctx.month}`);
    this.onMonth(ctx);
  }
}

/**
 * A copy of `miniInput()` whose calibration carries `affordable` (`miniAffordableModel()` by
 * default, none for `model: null`), and whose projects named in `projects` (by id, as
 * `MINI_PROJECTS` names them) take the fields given, the phases listed in `phases` (1-based, as a
 * phase row's `sub` counts them) marked `affordable: true`. Simulated-only by default: no project
 * is changed unless named.
 */
export function affordableInput(
  o: {
    model?: AffordableModel | null;
    projects?: Record<string, Partial<InFlightProject>>;
    phases?: Record<string, number[]>;
  } = {}
): SimInput {
  const base = miniInput();
  const calibration = { ...base.calibration };
  if (o.model === null) delete calibration.affordable;
  else calibration.affordable = o.model ?? miniAffordableModel();
  const named = new Set([...Object.keys(o.projects ?? {}), ...Object.keys(o.phases ?? {})]);
  for (const id of named) {
    if (!base.projects.some((p) => p.id === id))
      throw new Error(`affordableInput: no project ${id}`);
  }
  const projects = base.projects.map((p) => {
    if (!named.has(p.id)) return p;
    const out: InFlightProject = { ...p, ...(o.projects?.[p.id] ?? {}) };
    const marked = o.phases?.[p.id];
    if (marked !== undefined) {
      if (out.phases === null) throw new Error(`affordableInput: ${p.id} has no phases`);
      out.phases = out.phases.map((ph, j) =>
        marked.includes(j + 1) ? { ...ph, affordable: true } : ph
      );
      for (const i of marked) {
        if (!(i >= 1 && i <= out.phases.length))
          throw new Error(`affordableInput: ${p.id} has no phase ${i}`);
      }
    }
    return out;
  });
  return { ...base, calibration, projects };
}

/** The model month of the free lot's ordinary start as `ctx`'s month reads it; 0 for none. */
export function ordinaryMonthOf(ctx: StepCtx, lot: number): number {
  const l = ctx.world.lots;
  const i = lotRow(l, lot);
  const r = i < 0 ? ctx.statics.asOf : l.r[i];
  const k = i < 0 ? 0 : l.k[i];
  const s = ordinaryStart(ctx.statics, ctx.timeline, ctx.month, seedHash(ctx.seed), lot, r, k);
  return s === null ? 0 : s.month;
}

function isFreeLot(ctx: StepCtx, lot: number): boolean {
  const i = lotRow(ctx.world.lots, lot);
  return i < 0 || ctx.world.lots.state[i] === LOT_FREE;
}

/** The first free lot at or after `from` with an affordable building, due in `month`; -1 if none. */
export function lotDueIn(ctx: StepCtx, month: number, from = 0): number {
  for (let lot = from; lot < ctx.statics.parcelId.length; lot++) {
    if (!isFreeLot(ctx, lot) || affordableBuilding(ctx, lot) === null) continue;
    if (ordinaryMonthOf(ctx, lot) === month) return lot;
  }
  return -1;
}

/** The first free lot with an affordable building whose ordinary start is in `ctx.month`; -1 if none. */
export function lotDueThisMonth(ctx: StepCtx, from = 0): number {
  return lotDueIn(ctx, ctx.month, from);
}

/**
 * The first free lot at or after `from` with an affordable building whose ordinary start is not in
 * `ctx.month` (so no start is due on it this month); -1 if none.
 */
export function buildableLot(ctx: StepCtx, from = 0): number {
  for (let lot = from; lot < ctx.statics.parcelId.length; lot++) {
    if (!isFreeLot(ctx, lot) || affordableBuilding(ctx, lot) === null) continue;
    if (ordinaryMonthOf(ctx, lot) !== ctx.month) return lot;
  }
  return -1;
}
