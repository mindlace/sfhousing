import { describe, expect, it } from 'vitest';
import { MARKET_TERMS, resolveTerms } from '$lib/sim/finance';
import type { SimInput } from '$lib/sim/world/input/types';
import type { Day } from '$lib/timelapse/time';
import type { Pool, PoolKind, Programme } from '$lib/timelapse/types';
import { emptyWorld } from '../columns';
import { monthFirstDay, monthLastDay } from '../months';
import type { FinanceFrame, PolicyFrame } from '../policy/frame';
import { staticsOf } from '../statics';
import { miniInput } from '../test/mini';
import { frameOf, oneFrame } from '../test/timeline';
import type { LedgerEvent, StepCtx, StepSink, World } from '../types';
import { arrive, availableOf, cityPot, initPools, moneyOf } from './pools';

// Fixture: test values, tier 4 (money-core tests).
const input = miniInput();
const statics = staticsOf(input);
const asOf = input.asOf;
const TIERS = { veryLow: 0.4, low: 0.4, moderate: 0.2, aboveModerate: 0 };

function pool(id: string, kind: PoolKind, leverage = 1): Pool {
  const debt = kind === 'goBond' || kind === 'cop' ? { rate: 0.04, termYears: 30 } : null;
  return { id, kind, label: id, inflows: [], debt, leverage };
}
/** Frame pool indices: 0 c-bond, 1 st-ahsc, 2 c-gr, 3 bank, 4 fed-credits, 5 c-tax, 6 fed-behind. */
const POOLS: Pool[] = [
  pool('c-bond', 'goBond'),
  pool('st-ahsc', 'state'),
  pool('c-gr', 'generalRevenue'),
  pool('bank', 'bank', 0.8),
  pool('fed-credits', 'federal'),
  pool('c-tax', 'dedicatedTax'),
  pool('fed-behind', 'federal')
];
function prog(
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
/** Frame programme indices 0 to 9. */
const PROGRAMMES: Programme[] = [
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

/** The hand money as one month's frame: everything offered; pools 1, 4 and 6 are round pools. */
function handFinance(over: Partial<FinanceFrame> = {}): FinanceFrame {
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
    ...over
  };
}
function frameWith(finance: FinanceFrame | null, base: SimInput = input): PolicyFrame {
  return frameOf(base, { finance });
}
/** A hand StepCtx with the starts and displacement hooks throwing. */
function ctxOf(world: World, frame: PolicyFrame, out: StepSink, month = 2): StepCtx {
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
function sink(): { out: StepSink; events: LedgerEvent[] } {
  const events: LedgerEvent[] = [];
  return { out: { event() {}, ledger: (e) => events.push(e) }, events };
}
const NOWHERE: StepSink = { event() {} };
const DAY: Day = monthFirstDay(asOf, 2) + 3;

/** Arrivals the booking tests start from: c-bond 10M, c-gr 6M, bank 10M (8M free), c-tax 4M. */
const ARRIVALS: FinanceFrame['arrivals'] = [
  { pool: 0, day: DAY, dollars: 10_000_000 },
  { pool: 2, day: DAY, dollars: 6_000_000 },
  { pool: 3, day: DAY, dollars: 10_000_000 },
  { pool: 5, day: DAY, dollars: 4_000_000 }
];

function started(over: Partial<FinanceFrame> = {}) {
  const world = emptyWorld(0);
  const frame = frameWith(handFinance(over));
  initPools(world, statics, frame, NOWHERE);
  const s = sink();
  return { world, frame, ...s, ctx: ctxOf(world, frame, s.out) };
}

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
});
