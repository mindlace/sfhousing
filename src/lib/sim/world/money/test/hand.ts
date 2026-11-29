import { MARKET_TERMS, resolveTerms } from '$lib/sim/finance';
import type { SimInput } from '$lib/sim/world/input/types';
import type { Day } from '$lib/timelapse/time';
import type { Pool, PoolKind, Programme } from '$lib/timelapse/types';
import type { PrototypeId } from '$lib/sim/finance';
import { addProject, emptyWorld } from '../../columns';
import { monthFirstDay, monthLastDay } from '../../months';
import type { FinanceFrame, PolicyFrame } from '../../policy/frame';
import { staticsOf } from '../../statics';
import { miniInput } from '../../test/mini';
import { frameOf, oneFrame } from '../../test/timeline';
import {
  BACKING_CITY,
  FIN_SEEKING,
  NO_BTYPE,
  ORIGIN_SIM,
  type LedgerEvent,
  type StepCtx,
  type StepSink,
  type World
} from '../../types';
import { initPools } from '../pools';

// The hand fixture of the money units' specs: test values (tier 4), never dataset figures.
// Shared and read-only: later money units import it and never edit it.
export const input = miniInput();
export const statics = staticsOf(input);
export const asOf = input.asOf;
export const TIERS = { veryLow: 0.4, low: 0.4, moderate: 0.2, aboveModerate: 0 };

export function pool(id: string, kind: PoolKind, leverage = 1): Pool {
  const debt = kind === 'goBond' || kind === 'cop' ? { rate: 0.04, termYears: 30 } : null;
  return { id, kind, label: id, inflows: [], debt, leverage };
}
/** The hand pools. Frame pool indices: 0 c-bond, 1 st-ahsc, 2 c-gr, 3 bank, 4 fed-credits, 5 c-tax, 6 fed-behind. */
export const POOLS: Pool[] = [
  pool('c-bond', 'goBond'),
  pool('st-ahsc', 'state'),
  pool('c-gr', 'generalRevenue'),
  pool('bank', 'bank', 0.8),
  pool('fed-credits', 'federal'),
  pool('c-tax', 'dedicatedTax'),
  pool('fed-behind', 'federal')
];
export function prog(
  id: string,
  poolId: string,
  instrument: Programme['instrument'],
  reach: Programme['reach'] = 'affordable'
): Programme {
  const tiers = reach === 'affordable' ? { ...TIERS } : null;
  return {
    id,
    label: id,
    pool: poolId,
    reach,
    instrument,
    from: asOf,
    to: null,
    minHomes: 0,
    tiers
  };
}
/** The hand programmes. Frame programme indices 0 to 9; programme 8 is market reach. */
export const PROGRAMMES: Programme[] = [
  prog('c-bond-grant', 'c-bond', { kind: 'grant', share: 0.3 }),
  prog('st-ahsc-grant', 'st-ahsc', { kind: 'grant', share: 0.2 }),
  prog('c-gr-grant-a', 'c-gr', { kind: 'grant', share: 0.1 }),
  prog('c-gr-grant-b', 'c-gr', { kind: 'grant', share: 0.2 }),
  prog('bank-loan', 'bank', { kind: 'loan', costShare: 0.1, rate: 0.03, requiredReturn: null }),
  prog('bank-guarantee', 'bank', { kind: 'guarantee', costShare: 0.2, reserve: 0.1 }),
  prog('fed-credits-grant', 'fed-credits', { kind: 'grant', share: 0.5 }),
  prog('c-tax-grant', 'c-tax', { kind: 'grant', share: 0.1 }),
  prog('c-bond-market', 'c-bond', { kind: 'grant', share: 0.4 }, 'market'),
  prog('fed-behind-grant', 'fed-behind', { kind: 'grant', share: 0.5 })
];

/**
 * The hand money as one month's frame: everything offered; pools 1, 4 and 6 are round pools, 6
 * riding behind 4; fed-credits (pool 4) pays the closing round.
 */
export function handFinance(over: Partial<FinanceFrame> = {}): FinanceFrame {
  return {
    pools: POOLS,
    programmes: PROGRAMMES,
    offered: new Uint8Array(PROGRAMMES.length).fill(1),
    slope: 0,
    terms: resolveTerms(MARKET_TERMS, { guaranteeRateCut: 0.01 }),
    round: Uint8Array.from([0, 1, 0, 0, 1, 0, 1]),
    programmePool: Int32Array.from([-1, 1, -1, -1, 4, -1, 4]),
    arrivals: [],
    rounds: [],
    scale: new Float64Array(POOLS.length).fill(1),
    closing: [4],
    ...over
  };
}
/** A frame of `base` with `finance`, at cost step `step` when given (else the view's own). */
export function frameWith(
  finance: FinanceFrame | null,
  base: SimInput = input,
  step?: number
): PolicyFrame {
  const f = frameOf(base, { finance });
  return step === undefined ? f : { ...f, choiceStep: step };
}
/** A hand StepCtx with the starts and displacement hooks throwing. */
export function ctxOf(world: World, frame: PolicyFrame, out: StepSink, month = 2): StepCtx {
  const no = (name: string) => () => {
    throw new Error(`no ${name}`);
  };
  return {
    world,
    due: { take: no('take'), put() {}, drop() {} },
    statics,
    timeline: oneFrame(frame),
    frame,
    month,
    seed: 1,
    out,
    firstDay: monthFirstDay(asOf, month),
    lastDay: monthLastDay(asOf, month),
    startProject: no('startProject'),
    displace: no('displace'),
    startAffordable: no('startAffordable'),
    release: no('release')
  };
}
export function sink(): { out: StepSink; events: LedgerEvent[] } {
  const events: LedgerEvent[] = [];
  return { out: { event() {}, ledger: (e) => events.push(e) }, events };
}
export const NOWHERE: StepSink = { event() {} };
export const DAY: Day = monthFirstDay(asOf, 2) + 3;

/** Arrivals the booking tests start from: c-bond 10M, c-gr 6M, bank 10M (8M free), c-tax 4M. */
export const ARRIVALS: FinanceFrame['arrivals'] = [
  { pool: 0, day: DAY, dollars: 10_000_000 },
  { pool: 2, day: DAY, dollars: 6_000_000 },
  { pool: 3, day: DAY, dollars: 10_000_000 },
  { pool: 5, day: DAY, dollars: 4_000_000 }
];

/** A fresh world with the balance pools of `handFinance(over)` made, a ledger sink and a ctx on month 2. */
export function started(over: Partial<FinanceFrame> = {}) {
  const world = emptyWorld(0);
  const frame = frameWith(handFinance(over));
  initPools(world, statics, frame, NOWHERE);
  const s = sink();
  return { world, frame, ...s, ctx: ctxOf(world, frame, s.out) };
}

/** An affordable simulated row by hand: `homes`, `stories` (NaN unknown), option type or none. */
export function affordableRow(
  world: World,
  homes: number,
  stories: number,
  btype: number = NO_BTYPE
): number {
  const p = world.projects;
  const row = addProject(p);
  p.origin[row] = ORIGIN_SIM;
  p.kind[row] = 1;
  p.units[row] = homes;
  p.stories[row] = stories;
  p.btype[row] = btype;
  p.backing[row] = BACKING_CITY;
  p.fin[row] = FIN_SEEKING;
  return row;
}

/** `base` with a second price step from `from`, each anchor's cost per home times its factor. */
export function withCostStep(
  base: SimInput,
  from: Day,
  factor: Record<PrototypeId, number>
): SimInput {
  const choice = base.calibration.choice!;
  const step0 = choice.prices[0];
  const anchors = structuredClone(step0.value.anchors);
  for (const id of Object.keys(anchors) as PrototypeId[]) anchors[id].costPerHome *= factor[id];
  return {
    ...base,
    calibration: {
      ...base.calibration,
      choice: { ...choice, prices: [step0, { from, value: { ...step0.value, anchors } }] }
    }
  };
}

/** Anchors A, C, D, E x 1.5 and B x 2 from month 13: tells A from B at cost step 1. */
export const STEPPED = withCostStep(input, monthFirstDay(asOf, 13), {
  A: 1.5,
  B: 2,
  C: 1.5,
  D: 1.5,
  E: 1.5
});
