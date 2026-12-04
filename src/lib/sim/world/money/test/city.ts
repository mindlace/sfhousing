import type { SimInput } from '$lib/sim/world/input/types';
import type { Day } from '$lib/timelapse/time';
import {
  STAGE_ORDER,
  type AffordableModel,
  type RoundsModel,
  type Stage
} from '$lib/timelapse/types';
import { addProject, emptyWorld, ensureLot, lotRow } from '../../columns';
import { dayOf } from '../../dates';
import { FIXTURE_PROVENANCE, miniAffordableModel } from '../../fixtures/money-mini';
import { monthFirstDay, monthLastDay, monthOfDay } from '../../months';
import type { FinanceFrame, FrameRound, PolicyFrame, PolicyTimeline } from '../../policy/frame';
import type { Statics } from '../../statics';
import type { Recorder } from '../../test/run';
import { frameOf } from '../../test/timeline';
import {
  BACKING_CITY,
  FIN_AWARDED,
  FIN_SEEKING,
  LOT_FREE,
  LOT_LIVE,
  ORIGIN_PHASE,
  ORIGIN_PIPELINE,
  ORIGIN_SIM,
  type AffordableStart,
  type LedgerEvent,
  type MoneySystem,
  type StepCtx,
  type World,
  type WorldEvent
} from '../../types';
import { CITY_ENTITY, P, drawOn, seedHash, streamOf } from '../../rules/rng';
import { commitGaps, holdSiteCall, lendPredevelopment, settleGaps } from '../city';
import { arrive, initPools, moneyOnEvent } from '../pools';
import { holdRounds } from '../rounds';
import { affordableRow, asOf, ctxOf, frameWith, input, statics as handStatics } from './hand';

// The City fixture of the money units' specs: test values (tier 4), never dataset figures.
// This unit's own test helper, extended by its later tasks (new exports added, existing ones
// unchanged). It imports other units' helpers and edits none of them.

/** Entries of a row's `entered` columns. */
const STAGES = STAGE_ORDER.length;

/** `miniAffordableModel()` with `over` laid on it. */
export function cityModel(over: Partial<AffordableModel> = {}): AffordableModel {
  return { ...miniAffordableModel(), ...over };
}

/** 1 July 2027, the day of the first site call after the dataset date. */
export const JULY: Day = dayOf(2027, 7, 1);

/** The model month holding `JULY` (9). */
export const CALL = monthOfDay(asOf, JULY);

/** `cityModel()` with a call admitting buildings of 1 to 200 homes. */
export const WIDE: AffordableModel = cityModel({
  call: { minHomes: 1, maxHomes: 200, provenance: structuredClone(FIXTURE_PROVENANCE) }
});

/** `frame` with `calibration.affordable` set to `model`, or removed for null. */
export function withModel(frame: PolicyFrame, model: AffordableModel | null): PolicyFrame {
  const calibration = { ...frame.calibration };
  if (model === null) delete calibration.affordable;
  else calibration.affordable = model;
  return { ...frame, calibration };
}

/**
 * `fin` with `payer` set as E6 sets it, read from `fin.offered` and `fin.programmePool` (no money
 * test: every pool of the hand frames holds money): for each pool that holds rounds of its own
 * (`programmePool[p]` is `p`), `p` when a programme of `p` is on offer, else the first other pool
 * in the frame's order whose `programmePool` is `p` with one on offer, else -1; -1 for every other
 * pool. `over` sets single entries after. A test's stand-in for E6's builder, never the City's.
 */
export function withPayer(fin: FinanceFrame, over: Record<number, number> = {}): FinanceFrame {
  const lead = fin.programmePool;
  const n = fin.pools.length;
  const onOffer = (q: number) =>
    fin.programmes.some((prog, g) => fin.offered[g] === 1 && prog.pool === fin.pools[q].id);
  const payer = new Int32Array(n).fill(-1);
  for (let p = 0; p < n; p++) {
    if (!lead || lead[p] !== p) continue;
    if (onOffer(p)) payer[p] = p;
    else for (let q = 0; q < n && payer[p] < 0; q++) if (lead[q] === p && onOffer(q)) payer[p] = q;
  }
  for (const [p, q] of Object.entries(over)) payer[Number(p)] = q;
  return { ...fin, payer };
}

/** What a hand City context records: its world events, its ledger, and each startAffordable call. */
export interface CityRecord {
  events: WorldEvent[];
  ledger: LedgerEvent[];
  bought: { lot: number; day: Day; start: AffordableStart; row: number }[];
}

/**
 * ctxOf(world, frame, out, month) with `seed` (default 1) and `statics` (default hand.ts's), whose
 * out records events and ledger, and whose startAffordable makes a row by hand: throws unless the
 * day is in the month and the lot is free; ensureLot, state LOT_LIVE, project = row; a row of origin
 * ORIGIN_SIM, src lot, kind 1, certain 1, the start's backing, fin FIN_SEEKING, units, stories,
 * level f, btype from the view's option table, entered[filed] = day; sends 'start'; records it in `bought`.
 */
export function cityCtx(
  world: World,
  frame: PolicyFrame,
  o: { month?: number; seed?: number; statics?: Statics } = {}
): { ctx: StepCtx } & CityRecord {
  const events: WorldEvent[] = [];
  const ledger: LedgerEvent[] = [];
  const bought: CityRecord['bought'] = [];
  const out = {
    event: (e: WorldEvent) => events.push(e),
    ledger: (e: LedgerEvent) => ledger.push(e)
  };
  const base = ctxOf(world, frame, out, o.month ?? 2);
  const ctx: StepCtx = {
    ...base,
    seed: o.seed ?? 1,
    statics: o.statics ?? handStatics,
    startAffordable(lot: number, day: Day, start: AffordableStart): number {
      if (day < ctx.firstDay || day > ctx.lastDay) {
        throw new RangeError(`startAffordable: day ${day} is outside month ${ctx.month}`);
      }
      const l = world.lots;
      const at = lotRow(l, lot);
      if (at >= 0 && l.state[at] !== LOT_FREE) {
        throw new Error(`startAffordable: lot ${lot} is not free (state ${l.state[at]})`);
      }
      const li = ensureLot(l, lot, asOf);
      const p = world.projects;
      const row = addProject(p);
      l.state[li] = LOT_LIVE;
      l.project[li] = row;
      const t = start.view.pre.choice.t;
      p.origin[row] = ORIGIN_SIM;
      p.src[row] = lot;
      p.kind[row] = 1;
      p.certain[row] = 1;
      p.backing[row] = start.backing;
      p.fin[row] = FIN_SEEKING;
      p.units[row] = start.units;
      p.stories[row] = start.stories;
      p.level[row] = start.f;
      p.btype[row] = t.type[t.offset[lot] + start.f];
      p.entered[row * STAGES + STAGE_ORDER.indexOf('filed')] = day;
      out.event({ kind: 'start', row, day });
      bought.push({ lot, day, start, row });
      return row;
    }
  };
  return { ctx, events, ledger, bought };
}

/**
 * An empty world, frame = withModel(frameWith(fin, base, step), model) (model default cityModel()),
 * initPools on it, cityCtx on it (month default 2), then arrive(ctx); events and ledger are then
 * emptied, so a test sees only what its own calls record. `edit` maps the frame before initPools.
 * `fin` is handFinance or roundFinance: round, scale, programmePool and closing are set.
 */
export function cityWorld(
  fin: FinanceFrame,
  o: {
    model?: AffordableModel | null;
    month?: number;
    seed?: number;
    base?: SimInput;
    step?: number;
    statics?: Statics;
    edit?: (frame: PolicyFrame) => PolicyFrame;
  } = {}
): { world: World; frame: PolicyFrame; ctx: StepCtx } & CityRecord {
  const world = emptyWorld(0);
  const model = o.model === undefined ? cityModel() : o.model;
  const made = withModel(frameWith(fin, o.base ?? input, o.step), model);
  const frame = o.edit ? o.edit(made) : made;
  const st = o.statics ?? handStatics;
  initPools(world, st, frame, { event() {} });
  const c = cityCtx(world, frame, { month: o.month, seed: o.seed, statics: st });
  arrive(c.ctx);
  c.events.length = 0;
  c.ledger.length = 0;
  return { world, frame, ...c };
}

/**
 * A hand row as E1 sets it: affordableRow(world, homes, stories ?? 8) (ORIGIN_SIM, kind 1,
 * BACKING_CITY, FIN_SEEKING), then `origin`, `backing`, `fin`, `ready`, `awarded`, `held`, and
 * entered[stage] = started when given. For ORIGIN_PHASE: stage 'permitFiled', filed = asOf and
 * ready = started (pipeline.ts:578-606); for ORIGIN_PIPELINE: filed = asOf.
 */
export function cityRow(
  world: World,
  homes: number,
  o: {
    stories?: number;
    origin?: number;
    backing?: number;
    fin?: number;
    ready?: Day;
    awarded?: Day;
    held?: number;
    started?: Day;
    stage?: Stage;
  } = {}
): number {
  const row = affordableRow(world, homes, o.stories ?? 8);
  const p = world.projects;
  const origin = o.origin ?? ORIGIN_SIM;
  p.origin[row] = origin;
  if (o.backing !== undefined) p.backing[row] = o.backing;
  if (o.fin !== undefined) p.fin[row] = o.fin;
  if (o.awarded !== undefined) p.awarded[row] = o.awarded;
  if (o.held !== undefined) p.held[row] = o.held;
  const phase = origin === ORIGIN_PHASE;
  if (origin === ORIGIN_PHASE || origin === ORIGIN_PIPELINE) p.filed[row] = asOf;
  if (o.started !== undefined) {
    const stage = o.stage ?? (phase ? 'permitFiled' : 'filed');
    p.entered[row * STAGES + STAGE_ORDER.indexOf(stage)] = o.started;
    if (phase) p.ready[row] = o.started;
  }
  if (o.ready !== undefined) p.ready[row] = o.ready;
  return row;
}

/**
 * A world and ctx at `month` holding one row of each kind the four functions act on: a City call
 * row started on the month's second day, a City phase filed that day, a City row ready on
 * `firstDay - 30` and FIN_SEEKING, and a City row awarded on the month's second day, FIN_AWARDED.
 */
export function busyWorld(
  fin: FinanceFrame,
  o: { model?: AffordableModel | null; month?: number } = {}
): { world: World; frame: PolicyFrame; ctx: StepCtx } & CityRecord {
  const b = cityWorld(fin, { model: o.model, month: o.month });
  const second = monthFirstDay(asOf, b.ctx.month) + 1;
  cityRow(b.world, 40, { started: second });
  cityRow(b.world, 30, { origin: ORIGIN_PHASE, started: second });
  cityRow(b.world, 20, { stories: 4, ready: b.ctx.firstDay - 30 });
  cityRow(b.world, 60, { backing: BACKING_CITY, fin: FIN_AWARDED, awarded: second });
  return b;
}

/**
 * A test-only money system for whole runs: create is initPools; moneyIn is arrive; onProjectEvent
 * is moneyOnEvent; month calls holdSiteCall, lendPredevelopment, commitGaps, settleGaps, in that
 * order. The order is this test's own, not the money system's (the money-system unit owns it).
 */
export function cityMoney(): MoneySystem {
  return {
    create: (world, statics, frame, out) => initPools(world, statics, frame, out),
    moneyIn: (ctx) => arrive(ctx),
    onProjectEvent: (ctx, e) => moneyOnEvent(ctx, e),
    month(ctx) {
      holdSiteCall(ctx);
      lendPredevelopment(ctx);
      commitGaps(ctx);
      settleGaps(ctx);
    }
  };
}

/**
 * A test-only money system for whole runs with the rounds held: as `cityMoney()`, but month calls
 * holdSiteCall, lendPredevelopment, holdRounds(ctx, false), holdRounds(ctx, true), settleGaps,
 * commitGaps, in that order. The order is this test's own: the money system's
 * (`createMoneySystem`, system.ts) less its sponsors' own projects and its releases.
 */
export function cityRoundsMoney(): MoneySystem {
  return {
    ...cityMoney(),
    month(ctx) {
      holdSiteCall(ctx);
      lendPredevelopment(ctx);
      holdRounds(ctx, false);
      holdRounds(ctx, true);
      settleGaps(ctx);
      commitGaps(ctx);
    }
  };
}

/**
 * cityTimeline(input, fin)'s frames with `calibration.rounds` set to `rounds` and, in each month,
 * `finance.rounds` set to `roundsIn(firstDay, lastDay)` of that month: one frame object per month,
 * made once, all id 0.
 */
export function cityRoundsTimeline(
  input: SimInput,
  fin: FinanceFrame,
  rounds: RoundsModel,
  roundsIn: (firstDay: Day, lastDay: Day) => FrameRound[]
): PolicyTimeline {
  const frames = new Map<number, PolicyFrame>();
  const frameAt = (month: number): PolicyFrame => {
    const m = Math.max(month, 1);
    let frame = frames.get(m);
    if (!frame) {
      const made = frameOf(input, {
        finance: {
          ...fin,
          arrivals: m === 1 ? fin.arrivals : [],
          rounds: roundsIn(monthFirstDay(input.asOf, m), monthLastDay(input.asOf, m))
        }
      });
      frame = { ...made, calibration: { ...made.calibration, rounds } };
      frames.set(m, frame);
    }
    return frame;
  };
  return {
    frameAt,
    changes: () => [],
    touched: () => new Int32Array(0),
    readyThrough: () => Number.MAX_SAFE_INTEGER
  };
}

/**
 * frameOf(input, { finance: fin }) in month 1, the same with arrivals [] after: two frame
 * objects made once, both id 0, so the money of `fin.arrivals` arrives once.
 */
export function cityTimeline(input: SimInput, fin: FinanceFrame): PolicyTimeline {
  const first = frameOf(input, { finance: fin });
  const rest = frameOf(input, { finance: { ...fin, arrivals: [] } });
  return {
    frameAt: (month) => (month <= 1 ? first : rest),
    changes: () => [],
    touched: () => new Int32Array(0),
    readyThrough: () => Number.MAX_SAFE_INTEGER
  };
}

/** The 'start' events of rows with origin ORIGIN_SIM and backing BACKING_CITY, as { lot, day, month }. */
export function citySites(world: World, rec: Recorder): { lot: number; day: Day; month: number }[] {
  const p = world.projects;
  const out: { lot: number; day: Day; month: number }[] = [];
  for (const e of rec.events) {
    if (e.kind !== 'start') continue;
    if (p.origin[e.row] !== ORIGIN_SIM || p.backing[e.row] !== BACKING_CITY) continue;
    out.push({ lot: p.src[e.row], day: e.day, month: e.month });
  }
  return out;
}

/**
 * The size site `n`'s `j`-th draw takes from `homes` at `seed`, as the spec reads it: `P.SITE` at
 * index `j` on `streamOf(seedHash(seed), CITY_ENTITY, n)`, evenly over `homes`.
 */
export function siteSize(seed: number, homes: readonly number[], n: number, j: number): number {
  const stream = streamOf(seedHash(seed), CITY_ENTITY, n);
  return homes[Math.floor(drawOn(stream, P.SITE, j) * homes.length)];
}

/**
 * The lots of one sequence of sites as the spec reads it, from site `first`: site n makes draws j
 * from 0 to 254 (`siteSize`), and takes the first lot of `order` not yet taken, not `out`, whose
 * size (`sizeOfLot`) is the size drawn; a draw that finds none is no site, and a site whose 255
 * draws find none ends the sequence, as does `count` sites or no lot left. `misses` counts the
 * draws that found no lot.
 */
export function siteSequence(
  seed: number,
  homes: readonly number[],
  order: readonly number[],
  sizeOfLot: (lot: number) => number,
  o: { first?: number; count?: number; out?: (lot: number) => boolean } = {}
): { lots: number[]; misses: number } {
  const lots: number[] = [];
  const taken = new Set<number>();
  let misses = 0;
  for (let n = o.first ?? 0; lots.length < (o.count ?? Infinity); n++) {
    let pick: number | undefined;
    for (let j = 0; j < 255 && pick === undefined; j++) {
      const want = siteSize(seed, homes, n, j);
      pick = order.find((l) => !taken.has(l) && !o.out?.(l) && sizeOfLot(l) === want);
      if (pick === undefined) misses++;
    }
    if (pick === undefined) break;
    lots.push(pick);
    taken.add(pick);
  }
  return { lots, misses };
}
