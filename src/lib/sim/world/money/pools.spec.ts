import { describe, expect, it } from 'vitest';
import {
  PROGRAMMES,
  NOWHERE,
  statics,
  ARRIVALS,
  DAY,
  frameWith,
  handFinance,
  started,
  ctxOf,
  prog
} from './test/hand';
import { emptyWorld } from '../columns';
import { arrive, availableOf, cityPot, initPools, moneyOf } from './pools';

describe('initPools and moneyOf', () => {
  it('makes one row per balance pool, in the frame order, every counter 0', () => {
    const world = emptyWorld(0);
    initPools(world, statics, frameWith(handFinance()), NOWHERE);
    const m = moneyOf(world);
    expect(m.n).toBe(4);
    expect(m.id).toEqual(['c-bond', 'c-gr', 'bank', 'c-tax']);
    for (const col of [
      m.received,
      m.committed,
      m.spentGrant,
      m.outLoan,
      m.lostLoan,
      m.lostGuarantee
    ]) {
      expect(Array.from(col.subarray(0, m.n))).toEqual([0, 0, 0, 0]);
    }
    expect([m.mN, m.gapDollars, m.gapHomes]).toEqual([0, 0, 0]);
  });
  it('throws before initPools', () => {
    expect(() => moneyOf(emptyWorld(0))).toThrow(/initPools/);
  });
  it('a frame with no round flags makes every pool a balance pool', () => {
    const world = emptyWorld(0);
    initPools(world, statics, frameWith(handFinance({ round: undefined })), NOWHERE);
    expect(moneyOf(world).n).toBe(7);
  });
  it('a frame with no finance makes no pools', () => {
    const world = emptyWorld(0);
    initPools(world, statics, frameWith(null), NOWHERE);
    expect(moneyOf(world).n).toBe(0);
  });
  it('survives structuredClone', () => {
    const { world } = started();
    expect(structuredClone(moneyOf(world))).toEqual(moneyOf(world));
  });
});

describe('arrive', () => {
  it('books each arrival in list order with an in event; 0 skipped; a round pool never arrives', () => {
    const { world, events, ctx } = started({
      arrivals: [
        { pool: 0, day: DAY, dollars: 10_000_000 },
        { pool: 1, day: DAY, dollars: 5_000_000 },
        { pool: 3, day: DAY + 1, dollars: 0 },
        { pool: 2, day: DAY + 1, dollars: 6_000_000 }
      ]
    });
    arrive(ctx);
    const m = moneyOf(world);
    expect(Array.from(m.received.subarray(0, m.n))).toEqual([10_000_000, 6_000_000, 0, 0]);
    expect(events).toEqual([
      { day: DAY, pool: 'c-bond', programme: null, kind: 'in', dollars: 10_000_000 },
      { day: DAY + 1, pool: 'c-gr', programme: null, kind: 'in', dollars: 6_000_000 }
    ]);
  });
  it('moves the counters with no ledger on the sink', () => {
    const { world, frame } = started({ arrivals: ARRIVALS });
    arrive(ctxOf(world, frame, NOWHERE));
    const m = moneyOf(world);
    expect(Array.from(m.received.subarray(0, m.n))).toEqual([
      10_000_000, 6_000_000, 10_000_000, 4_000_000
    ]);
  });
});

describe('availableOf and cityPot', () => {
  it('reads leverage from the month frame', () => {
    const { ctx } = started({ arrivals: ARRIVALS });
    arrive(ctx);
    expect(availableOf(ctx, 3)).toBe(8_000_000);
    expect(availableOf(ctx, 0)).toBe(10_000_000);
    expect(() => availableOf(ctx, 1)).toThrow(RangeError);
  });
  it('a pool below 0 counts as 0 in the pot', () => {
    const { world, ctx } = started({ arrivals: ARRIVALS });
    arrive(ctx);
    expect(cityPot(ctx)).toBe(20_000_000);
    moneyOf(world).committed[3] = 5_000_000;
    expect(availableOf(ctx, 5)).toBe(-1_000_000);
    expect(cityPot(ctx)).toBe(16_000_000);
  });
  it('a pool switched off is not in the pot', () => {
    const { world, frame, ctx } = started({ arrivals: ARRIVALS });
    arrive(ctx);
    const off = (...g: number[]) => {
      const offered = new Uint8Array(PROGRAMMES.length).fill(1);
      for (const i of g) offered[i] = 0;
      return ctxOf(world, frameWith(handFinance({ arrivals: ARRIVALS, offered })), NOWHERE);
    };
    expect(cityPot(off(7))).toBe(16_000_000);
    expect(cityPot(off(0))).toBe(10_000_000);
    expect(frame.finance!.offered[0]).toBe(1);
  });
  it('a City pool whose only programme on offer is a loan is not in the pot', () => {
    const programmes = PROGRAMMES.slice();
    programmes[7] = prog('c-tax-loan', 'c-tax', {
      kind: 'loan',
      costShare: 0.1,
      rate: 0.03,
      requiredReturn: null
    });
    const { ctx } = started({ arrivals: ARRIVALS, programmes });
    arrive(ctx);
    expect(availableOf(ctx, 5)).toBe(4_000_000);
    expect(cityPot(ctx)).toBe(16_000_000);
  });
});
