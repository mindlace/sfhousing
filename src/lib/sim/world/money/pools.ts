import type { Dollars } from '$lib/timelapse/types';
import type { Day } from '$lib/timelapse/time';
import type { PolicyFrame } from '../policy/frame';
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
  void world;
  throw new Error('not implemented: moneyOf');
}

/** The balance pools of `frame`, and each recorded row's `cityCommitted` held in them; its ledger events go to `out`. */
export function initPools(world: World, statics: Statics, frame: PolicyFrame, out: StepSink): void {
  void [world, statics, frame, out];
  throw new Error('not implemented: initPools');
}

/** System 2: the frame's arrivals to balance pools. */
export function arrive(ctx: StepCtx): void {
  void ctx;
  throw new Error('not implemented: arrive');
}

/** The dollars balance pool `pool` (frame index) holds free. */
export function availableOf(ctx: StepCtx, pool: number): Dollars {
  void [ctx, pool];
  throw new Error('not implemented: availableOf');
}

/** The dollars the City tier's balance pools hold free together, a pool below 0 counting as 0. */
export function cityPot(ctx: StepCtx): Dollars {
  void ctx;
  throw new Error('not implemented: cityPot');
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
