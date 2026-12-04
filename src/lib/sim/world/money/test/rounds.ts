import { MARKET_TERMS, resolveTerms } from '$lib/sim/finance';
import type { Day } from '$lib/timelapse/time';
import type { Dollars, Pool, Programme } from '$lib/timelapse/types';
import { emptyWorld } from '../../columns';
import { miniAffordableModel, miniFinance } from '../../fixtures/money-mini';
import { monthFirstDay } from '../../months';
import type { FinanceFrame, FrameRound, PolicyFrame } from '../../policy/frame';
import type { Statics } from '../../statics';
import {
  FIN_SEEKING,
  NO_DAY,
  ORIGIN_PIPELINE,
  type LedgerEvent,
  type StepCtx,
  type World,
  type WorldEvent
} from '../../types';
import { initPools } from '../pools';
import { closingOf, heldOf, offeredOf, priceRow } from '../price';
import { affordableRow, asOf, ctxOf, frameWith, input } from './hand';

// The rounds fixture of the money units' specs: test values (tier 4), never dataset figures.
// Shared and read-only once Task 3 imports it: later units import it and never edit it.

/** Frame pool indices; programme g is pool g's one grant ('<pool>-grant'). */
export const FED = 0,
  AHSC = 1,
  PROP1 = 2,
  STC = 3,
  MHP = 4,
  CITY_GR = 5,
  CITY_BOND = 6,
  RENEW_AHSC = 7;

/** The round's day: month 2's first day + 14. */
export const RDAY: Day = monthFirstDay(asOf, 2) + 14;

/**
 * miniFinance's pools and programmes plus 'u-renew-state-ahsc-1' (kind 'state', grant share 0.2),
 * everything offered; round [1,1,1,1,1,0,0,1]; programmePool [0,1,2,3,2,-1,-1,1]; closing [FED];
 * rounds []; scale 1; terms resolveTerms(MARKET_TERMS). `share` overrides a programme's grant
 * share.
 */
export function roundFinance(
  over: Partial<FinanceFrame> = {},
  share: Record<number, number> = {}
): FinanceFrame {
  const mini = miniFinance(asOf);
  const renew: Pool = {
    ...mini.pools[1],
    id: 'u-renew-state-ahsc-1',
    label: 'u-renew-state-ahsc-1'
  };
  const pools: Pool[] = [...mini.pools, renew];
  const programmes: Programme[] = pools.map((d, g) => {
    const base = mini.programmes[g] ?? {
      ...mini.programmes[1],
      id: `${d.id}-grant`,
      label: d.id,
      pool: d.id
    };
    const s = share[g];
    return s === undefined ? base : { ...base, instrument: { kind: 'grant', share: s } };
  });
  return {
    pools,
    programmes,
    offered: new Uint8Array(programmes.length).fill(1),
    terms: resolveTerms(MARKET_TERMS),
    round: Uint8Array.from([1, 1, 1, 1, 1, 0, 0, 1]),
    programmePool: Int32Array.from([0, 1, 2, 3, 2, -1, -1, 1]),
    arrivals: [],
    rounds: [],
    scale: new Float64Array(pools.length).fill(1),
    closing: [FED],
    payer: new Int32Array(pools.length).fill(-1),
    ...over
  };
}

/**
 * frameWith(fin) with calibration.affordable = miniAffordableModel() unless `affordable` is
 * false.
 */
export function roundFrame(fin: FinanceFrame, affordable = true): PolicyFrame {
  if (!affordable) return frameWith(fin);
  return frameWith(fin, {
    ...input,
    calibration: { ...input.calibration, affordable: miniAffordableModel() }
  });
}

/** One entry: pays = pool, day RDAY, leadDays 90, odds 1, cap null, riders [], then `over`. */
export function entry(over: Partial<FrameRound> & Pick<FrameRound, 'pool' | 'closes'>): FrameRound {
  return { pays: over.pool, day: RDAY, leadDays: 90, odds: 1, cap: null, riders: [], ...over };
}

/**
 * An empty world, initPools on `frame`, a recording sink and ctxOf(world, frame, out, 2) with
 * `st`.
 */
export function roundWorld(
  frame: PolicyFrame,
  st?: Statics
): { world: World; ctx: StepCtx; events: WorldEvent[]; ledger: LedgerEvent[] } {
  const world = emptyWorld(0);
  const events: WorldEvent[] = [];
  const ledger: LedgerEvent[] = [];
  const out = {
    event: (e: WorldEvent) => events.push(e),
    ledger: (e: LedgerEvent) => ledger.push(e)
  };
  const base = ctxOf(world, frame, out, 2);
  initPools(world, st ?? base.statics, frame, { event() {} });
  const ctx = st ? { ...base, statics: st } : base;
  return { world, ctx, events, ledger };
}

/**
 * affordableRow(world, 60, NaN), then backing, ready (default RDAY - 90), committedOn (NO_DAY),
 * stream (default row + 1), applied NO_DAY, fin (FIN_SEEKING).
 */
export function applicant(
  world: World,
  o: { backing?: number; ready?: Day; committedOn?: Day; stream?: number; fin?: number } = {}
): number {
  const row = affordableRow(world, 60, NaN);
  const p = world.projects;
  if (o.backing !== undefined) p.backing[row] = o.backing;
  p.ready[row] = o.ready ?? RDAY - 90;
  p.committedOn[row] = o.committedOn ?? NO_DAY;
  p.stream[row] = o.stream ?? row + 1;
  p.applied[row] = NO_DAY;
  p.fin[row] = o.fin ?? FIN_SEEKING;
  return row;
}

/**
 * `st` with one more project carrying an `affordable` record whose `awarded` is `awarded`, and a
 * row of origin ORIGIN_PIPELINE whose src is that project; returns both.
 */
export function recorded(
  world: World,
  st: Statics,
  awarded: string[]
): { row: number; statics: Statics } {
  const src = st.projects.length;
  const project = {
    ...st.projects[0],
    affordable: {
      origin: 'call' as const,
      cityBacked: true,
      cityCommitted: 0,
      cityPaid: 0,
      awarded,
      bondAward: null,
      lost: 0,
      site: null
    }
  };
  const row = applicant(world);
  world.projects.origin[row] = ORIGIN_PIPELINE;
  world.projects.src[row] = src;
  return { row, statics: { ...st, projects: [...st.projects, project] } };
}

/**
 * The City tier's granted dollars when `row` is priced over closingOf ∪ heldOf ∪ the City pools'
 * offered.
 */
export function cityPartOf(ctx: StepCtx, row: number): Dollars {
  const fin = ctx.frame.finance!;
  const city = [...offeredOf(fin, CITY_GR), ...offeredOf(fin, CITY_BOND)];
  const set = [...new Set([...closingOf(fin), ...heldOf(ctx, row), ...city])].sort((a, b) => a - b);
  const want = new Set(city);
  let sum = 0;
  for (const part of priceRow(ctx, row, set).parts)
    if (want.has(part.programme)) sum += part.granted;
  return sum;
}
