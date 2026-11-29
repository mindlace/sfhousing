import type { Dollars } from '$lib/timelapse/types';
import type { Day } from '$lib/timelapse/time';
import { isCityTier } from '$lib/sim/finance/instruments';
import type { FinanceFrame, PolicyFrame } from '../policy/frame';
import type { Statics } from '../statics';
import type { PoolColumns, StepCtx, StepSink, World, WorldEvent } from '../types';

/** `World.pools` under the money system: the balance pools and every row's bookings. */
export interface MoneyPools extends PoolColumns {
  n: number;
  /** Balance pool ids, in the frame's order. */
  id: string[];
  received: Float64Array;
  /** Dollars held by commitments not yet spent. */
  committed: Float64Array;
  spentGrant: Float64Array;
  outLoan: Float64Array;
  lostLoan: Float64Array;
  lostGuarantee: Float64Array;
  /** The City's gap commitments made in the run: their dollars and their rows' homes. */
  gapDollars: number;
  gapHomes: number;
  /** Bookings: one per programme booked to a project row with events still to come, in booking order. */
  mN: number;
  mRow: Int32Array;
  mProg: string[];
  mPool: string[];
  mInstr: Uint8Array;
  mGrant: Float64Array;
  mLent: Float64Array;
  mReserve: Float64Array;
  mGuaranteed: Float64Array;
}

/** One programme's part of a priced row, in project dollars. */
export interface Part {
  /** The programme's index in the frame. */
  programme: number;
  granted: Dollars;
  lent: Dollars;
  reserve: Dollars;
  guaranteed: Dollars;
}

export function moneyOf(world: World): MoneyPools {
  if (!('gapDollars' in world.pools)) {
    throw new Error('moneyOf: the world has no money pools (initPools was not called)');
  }
  return world.pools as MoneyPools;
}

const BOOKING_ROWS = 8;

/** The balance pools of `frame`, and each recorded row's `cityCommitted` held in them. */
export function initPools(world: World, statics: Statics, frame: PolicyFrame, out: StepSink): void {
  void [statics, out];
  const fin = frame.finance;
  const ids: string[] = [];
  if (fin) {
    for (let p = 0; p < fin.pools.length; p++) {
      if (fin.round?.[p] !== 1) ids.push(fin.pools[p].id);
    }
  }
  const n = ids.length;
  const money: MoneyPools = {
    n,
    id: ids,
    received: new Float64Array(n),
    committed: new Float64Array(n),
    spentGrant: new Float64Array(n),
    outLoan: new Float64Array(n),
    lostLoan: new Float64Array(n),
    lostGuarantee: new Float64Array(n),
    gapDollars: 0,
    gapHomes: 0,
    mN: 0,
    mRow: new Int32Array(BOOKING_ROWS),
    mProg: new Array<string>(BOOKING_ROWS).fill(''),
    mPool: new Array<string>(BOOKING_ROWS).fill(''),
    mInstr: new Uint8Array(BOOKING_ROWS),
    mGrant: new Float64Array(BOOKING_ROWS),
    mLent: new Float64Array(BOOKING_ROWS),
    mReserve: new Float64Array(BOOKING_ROWS),
    mGuaranteed: new Float64Array(BOOKING_ROWS)
  };
  world.pools = money;
}

/** The world's row of balance pool `id`; -1 for a round pool (it has none). */
export function rowOfPool(money: MoneyPools, id: string): number {
  return money.id.indexOf(id);
}

/** System 2: the frame's arrivals to balance pools. */
export function arrive(ctx: StepCtx): void {
  const fin = ctx.frame.finance!;
  const money = moneyOf(ctx.world);
  const ledger = ctx.out.ledger;
  for (const a of fin.arrivals) {
    if (a.dollars === 0) continue;
    const id = fin.pools[a.pool].id;
    const q = rowOfPool(money, id);
    if (q < 0) continue;
    money.received[q] += a.dollars;
    if (ledger) ledger({ day: a.day, pool: id, programme: null, kind: 'in', dollars: a.dollars });
  }
}

/** The dollars balance pool `pool` (frame index) holds free. */
export function availableOf(ctx: StepCtx, pool: number): Dollars {
  const def = ctx.frame.finance!.pools[pool];
  const money = moneyOf(ctx.world);
  const q = rowOfPool(money, def.id);
  if (q < 0)
    throw new RangeError(`availableOf: pool ${def.id} is a round pool and holds no balance`);
  return (
    def.leverage * money.received[q] -
    money.committed[q] -
    money.spentGrant[q] -
    money.outLoan[q] -
    money.lostLoan[q] -
    money.lostGuarantee[q]
  );
}

/** The City-tier balance pools in the pot, in frame order, each with its grant programmes on offer and their shares' sum. */
export function cityWeights(
  fin: FinanceFrame
): { pool: number; weight: number; progs: number[] }[] {
  const out: { pool: number; weight: number; progs: number[] }[] = [];
  for (let p = 0; p < fin.pools.length; p++) {
    if (fin.round?.[p] === 1 || !isCityTier(fin.pools[p].kind)) continue;
    const progs: number[] = [];
    let weight = 0;
    for (let g = 0; g < fin.programmes.length; g++) {
      const prog = fin.programmes[g];
      if (
        prog.pool !== fin.pools[p].id ||
        prog.reach !== 'affordable' ||
        prog.instrument.kind !== 'grant' ||
        fin.offered[g] !== 1
      ) {
        continue;
      }
      progs.push(g);
      weight += prog.instrument.share;
    }
    if (weight > 0) out.push({ pool: p, weight, progs });
  }
  return out;
}

/** The dollars the City tier's balance pools hold free together, a pool below 0 counting as 0. */
export function cityPot(ctx: StepCtx): Dollars {
  let pot = 0;
  for (const w of cityWeights(ctx.frame.finance!)) {
    pot += Math.max(0, Math.floor(availableOf(ctx, w.pool)));
  }
  return pot;
}

/** Holds `dollars` of the City tier for `row`. Throws when the pot is short. */
export function commitCity(ctx: StepCtx, row: number, day: Day, dollars: Dollars): void {
  void [ctx, row, day, dollars];
  throw new Error('not implemented: commitCity');
}

/** Pays `dollars` from the City tier to `row` as a grant spent on `day`. False, and nothing paid, when the pot is short. */
export function payCity(ctx: StepCtx, row: number, day: Day, dollars: Dollars): boolean {
  void [ctx, row, day, dollars];
  throw new Error('not implemented: payCity');
}

/** Returns `dollars` of `row`'s held City money to the pools they were held in. Throws above its `held`. */
export function releaseCity(ctx: StepCtx, row: number, day: Day, dollars: Dollars): void {
  void [ctx, row, day, dollars];
  throw new Error('not implemented: releaseCity');
}

/** Books a balance pool's programme outside the City tier to `row`. Throws when its pool is short. */
export function bookPart(ctx: StepCtx, row: number, day: Day, part: Part): void {
  void [ctx, row, day, part];
  throw new Error('not implemented: bookPart');
}

/** Books a round programme's award to `row`. */
export function bookRound(ctx: StepCtx, row: number, day: Day, part: Part): void {
  void [ctx, row, day, part];
  throw new Error('not implemented: bookRound');
}

/** The money an affordable row's stage event moves. */
export function moneyOnEvent(ctx: StepCtx, e: WorldEvent): void {
  void [ctx, e];
  throw new Error('not implemented: moneyOnEvent');
}
