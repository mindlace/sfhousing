import { expect, expectTypeOf, it } from 'vitest';
import type { Dollars } from '$lib/timelapse/types';
import type { Day } from '$lib/timelapse/time';
import type { FinanceFrame, PolicyFrame } from '../policy/frame';
import type { Statics } from '../statics';
import type { MoneySystem, PoolColumns, StepCtx, StepSink, World, WorldEvent } from '../types';
import { callHomes, fundedPerYear } from '../rules/city';
import { wins } from '../rules/rounds';
import { commitGaps, holdSiteCall, lendPredevelopment, settleGaps } from './city';
import { startOwn } from './own';
import {
  arrive,
  availableOf,
  bookPart,
  bookRound,
  cityPot,
  commitCity,
  initPools,
  moneyOf,
  moneyOnEvent,
  payCity,
  releaseCity,
  type MoneyPools,
  type Part
} from './pools';
import { closingOf, heldOf, offeredOf, priceRow, type RowPrice } from './price';
import { holdRounds } from './rounds';
import { createMoneySystem } from './system';

const x = {} as never;

it.each([
  ['moneyOf', () => moneyOf(x)],
  ['initPools', () => initPools(x, x, x, x)],
  ['arrive', () => arrive(x)],
  ['availableOf', () => availableOf(x, 0)],
  ['cityPot', () => cityPot(x)],
  ['commitCity', () => commitCity(x, 0, 0, 0)],
  ['payCity', () => payCity(x, 0, 0, 0)],
  ['releaseCity', () => releaseCity(x, 0, 0, 0)],
  ['bookPart', () => bookPart(x, 0, 0, x)],
  ['bookRound', () => bookRound(x, 0, 0, x)],
  ['moneyOnEvent', () => moneyOnEvent(x, x)],
  ['offeredOf', () => offeredOf(x, 0)],
  ['closingOf', () => closingOf(x)],
  ['heldOf', () => heldOf(x, 0)],
  ['priceRow', () => priceRow(x, 0, x)],
  ['wins', () => wins(0, 'p', 0, 0)],
  ['holdRounds', () => holdRounds(x, true)],
  ['fundedPerYear', () => fundedPerYear(x, 0, 0, 0)],
  ['callHomes', () => callHomes(0, 0, 0)],
  ['lendPredevelopment', () => lendPredevelopment(x)],
  ['commitGaps', () => commitGaps(x)],
  ['settleGaps', () => settleGaps(x)],
  ['holdSiteCall', () => holdSiteCall(x)],
  ['startOwn', () => startOwn(x)],
  ['createMoneySystem', () => createMoneySystem()]
])('each money stub throws its name', (name, call) => {
  expect(call).toThrow(`not implemented: ${name}`);
});

it('the money types and signatures are the spec blocks', () => {
  expectTypeOf<MoneyPools>().toExtend<PoolColumns>();
  expectTypeOf<MoneyPools['mProg']>().toEqualTypeOf<string[]>();
  expectTypeOf<MoneyPools['gapDollars']>().toEqualTypeOf<number>();
  expectTypeOf<Part>().toEqualTypeOf<{
    programme: number;
    granted: Dollars;
    lent: Dollars;
    reserve: Dollars;
    guaranteed: Dollars;
  }>();
  expectTypeOf<RowPrice>().toEqualTypeOf<{ parts: Part[]; covered: boolean }>();
  expectTypeOf(moneyOf).toEqualTypeOf<(world: World) => MoneyPools>();
  expectTypeOf(initPools).toEqualTypeOf<
    (world: World, statics: Statics, frame: PolicyFrame, out: StepSink) => void
  >();
  expectTypeOf<Parameters<MoneySystem['create']>>().toEqualTypeOf<
    [World, Statics, PolicyFrame, StepSink]
  >();
  expectTypeOf(arrive).toEqualTypeOf<(ctx: StepCtx) => void>();
  expectTypeOf(availableOf).toEqualTypeOf<(ctx: StepCtx, pool: number) => Dollars>();
  expectTypeOf(cityPot).toEqualTypeOf<(ctx: StepCtx) => Dollars>();
  expectTypeOf(commitCity).toEqualTypeOf<
    (ctx: StepCtx, row: number, day: Day, dollars: Dollars) => void
  >();
  expectTypeOf(payCity).toEqualTypeOf<
    (ctx: StepCtx, row: number, day: Day, dollars: Dollars) => boolean
  >();
  expectTypeOf(releaseCity).toEqualTypeOf<
    (ctx: StepCtx, row: number, day: Day, dollars: Dollars) => void
  >();
  expectTypeOf(bookPart).toEqualTypeOf<(ctx: StepCtx, row: number, day: Day, part: Part) => void>();
  expectTypeOf(bookRound).toEqualTypeOf<
    (ctx: StepCtx, row: number, day: Day, part: Part) => void
  >();
  expectTypeOf(moneyOnEvent).toEqualTypeOf<(ctx: StepCtx, e: WorldEvent) => void>();
  expectTypeOf(offeredOf).toEqualTypeOf<(frame: FinanceFrame, pool: number) => number[]>();
  expectTypeOf(closingOf).toEqualTypeOf<(frame: FinanceFrame) => number[]>();
  expectTypeOf(heldOf).toEqualTypeOf<(ctx: StepCtx, row: number) => number[]>();
  expectTypeOf(priceRow).toEqualTypeOf<
    (ctx: StepCtx, row: number, set: readonly number[]) => RowPrice
  >();
  expectTypeOf(wins).toEqualTypeOf<
    (stream: number, pool: string, day: Day, odds: number) => boolean
  >();
  expectTypeOf(holdRounds).toEqualTypeOf<(ctx: StepCtx, closes: boolean) => void>();
  expectTypeOf(fundedPerYear).toEqualTypeOf<
    (finance: FinanceFrame, day: Day, gapPerHome: Dollars, years: number) => number
  >();
  expectTypeOf(callHomes).toEqualTypeOf<
    (pipelineHomes: number, perYear: number, years: number) => number
  >();
  for (const f of [lendPredevelopment, commitGaps, settleGaps, holdSiteCall, startOwn]) {
    expectTypeOf(f).toEqualTypeOf<(ctx: StepCtx) => void>();
  }
  expectTypeOf(createMoneySystem).toEqualTypeOf<() => MoneySystem>();
  expect(true).toBe(true);
});
