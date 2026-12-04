import { describe, expect, it } from 'vitest';
import { MARKET_TERMS, resolveTerms } from '$lib/sim/finance';
import type { Day } from '$lib/timelapse/time';
import type { Inflow, Pool, PoolKind, Programme } from '$lib/timelapse/types';
import type { FinanceFrame } from '../policy/frame';
import { dayOf } from '../dates';
import { callHomes, fundedPerYear, siteShare } from './city';

// Local, not money/test/hand.ts: that file builds statics, and these specs need only a frame.
// The debt rule is hand.ts's: a bond or COP carries debt, every other kind none.
function pool(id: string, kind: PoolKind, inflows: Inflow[]): Pool {
  const debt = kind === 'goBond' || kind === 'cop' ? { rate: 0.04, termYears: 30 } : null;
  return { id, kind, label: id, inflows, debt, leverage: 1 };
}

interface FrameOptions {
  off?: number[];
  round?: number[];
  scale?: number[];
}

/** One affordable grant programme (share 0.2) per pool; round pools are their own programme pool. */
function financeOf(pools: Pool[], o: FrameOptions = {}): FinanceFrame {
  const programmes: Programme[] = pools.map((p) => ({
    id: `${p.id}-grant`,
    label: p.id,
    pool: p.id,
    reach: 'affordable',
    instrument: { kind: 'grant', share: 0.2 },
    from: 0,
    to: null,
    minHomes: 0,
    tiers: { veryLow: 0.4, low: 0.4, moderate: 0.2, aboveModerate: 0 }
  }));
  const round = o.round ?? pools.map(() => 0);
  return {
    pools,
    programmes,
    offered: Uint8Array.from(pools.map((_, g) => (o.off?.includes(g) ? 0 : 1))),
    terms: resolveTerms(MARKET_TERMS),
    round: Uint8Array.from(round),
    arrivals: [],
    rounds: [],
    scale: Float64Array.from(o.scale ?? pools.map(() => 1)),
    programmePool: Int32Array.from(round.map((r, q) => (r === 1 ? q : -1))),
    closing: [],
    payer: new Int32Array(pools.length).fill(-1)
  };
}

const D0: Day = dayOf(2027, 7, 1);
const yearly = (from: Day, dollarsPerYear: number): Inflow => ({
  kind: 'yearly',
  from,
  to: null,
  dollarsPerYear
});
const once = (day: Day, dollars: number): Inflow => ({ kind: 'once', day, dollars });
const cityGr = (...inflows: Inflow[]) => financeOf([pool('c-gr', 'generalRevenue', inflows)]);

describe('fundedPerYear', () => {
  it('a yearly source arriving on day counts once a year, for 6 and 5.4 years, from four Julys running', () => {
    const f = cityGr(yearly(D0, 12_000_000));
    for (const y of [2027, 2028, 2029, 2030]) {
      expect(fundedPerYear(f, dayOf(y, 7, 1), 200_000, 6)).toBe(60); // n 6: 72,000,000 / 6
      expect(fundedPerYear(f, dayOf(y, 7, 1), 200_000, 5.4)).toBe(60); // n 5: 60,000,000 / 5
    }
  });
  it('pins both ends: day is in, the day before the last anniversary is in, the anniversary is out', () => {
    const f = cityGr(
      once(D0, 6_000_000),
      once(dayOf(2033, 6, 30), 6_000_000),
      once(dayOf(2033, 7, 1), 6_000_000),
      once(D0 - 1, 6_000_000)
    );
    expect(fundedPerYear(f, D0, 200_000, 6)).toBe(10); // 12,000,000 / 6 / 200,000
  });
  it('rounds a fractional years to whole years, at least 1', () => {
    const f = cityGr(yearly(D0, 12_000_000), once(dayOf(2032, 7, 15), 6_000_000));
    expect(fundedPerYear(f, D0, 200_000, 5.4)).toBe(60); // n 5: the 2032-07-15 issuance is out
    expect(fundedPerYear(f, D0, 200_000, 5.5)).toBe(65); // n 6: 78,000,000 / 6
    expect(fundedPerYear(f, D0, 200_000, 0.3)).toBe(60); // n 1: one arrival
  });
  it('a bond counts its dated issuances inside the window only', () => {
    const f = financeOf([
      pool('c-bond', 'goBond', [
        once(D0 - 1, 30_000_000),
        once(D0 + 100, 30_000_000),
        once(D0 + 800, 30_000_000),
        once(D0 + 3000, 30_000_000)
      ])
    ]);
    expect(fundedPerYear(f, D0, 200_000, 6)).toBe(50);
  });
  it('a pool switched off counts nothing', () => {
    const pools = [
      pool('c-gr', 'generalRevenue', [yearly(D0, 12_000_000)]),
      pool('c-bond', 'goBond', [once(D0 + 100, 30_000_000)])
    ];
    expect(fundedPerYear(financeOf(pools), D0, 200_000, 6)).toBe(85);
    expect(fundedPerYear(financeOf(pools, { off: [1] }), D0, 200_000, 6)).toBe(60);
  });
  it('a pool whose inflows a policy has doubled counts double, once, whatever the frame scale says', () => {
    for (const scale of [1, 2, 0.5]) {
      const f = financeOf([pool('c-gr', 'generalRevenue', [yearly(D0, 24_000_000)])], {
        scale: [scale]
      });
      expect(fundedPerYear(f, D0, 200_000, 6)).toBe(120);
    }
  });
  it('inflows past the window are left out', () => {
    const f = cityGr(
      yearly(D0, 12_000_000),
      once(dayOf(2033, 7, 2), 6_000_000),
      once(dayOf(2040, 1, 1), 6_000_000)
    );
    expect(fundedPerYear(f, D0, 200_000, 6)).toBe(60);
  });
  it('counts no pool outside the City tier and no round pool', () => {
    const f = financeOf(
      [
        pool('c-gr', 'generalRevenue', [yearly(D0, 12_000_000)]),
        pool('bank', 'bank', [yearly(D0, 12_000_000)]),
        pool('st', 'state', [yearly(D0, 12_000_000)]),
        pool('c-tax', 'dedicatedTax', [yearly(D0, 12_000_000)])
      ],
      { round: [0, 0, 1, 1] }
    );
    expect(fundedPerYear(f, D0, 200_000, 6)).toBe(60);
  });
  it('from 29 February counts a yearly source arriving that day once a year', () => {
    const leap = dayOf(2028, 2, 29);
    expect(fundedPerYear(cityGr(yearly(leap, 12_000_000)), leap, 200_000, 3)).toBe(60);
  });
});

describe('callHomes', () => {
  it('is the target less the pipeline below the target', () => {
    expect(callHomes(100, 50, 6)).toBe(200);
  });
  it('is 0 at and above the target', () => {
    expect(callHomes(300, 50, 6)).toBe(0);
    expect(callHomes(400, 50, 6)).toBe(0);
  });
  it('rounds to the nearest whole home and uses a fractional years as it is', () => {
    expect(callHomes(0, 10.4, 1)).toBe(10);
    expect(callHomes(0, 10.6, 1)).toBe(11);
    expect(callHomes(0, 10, 5.4)).toBe(54);
  });
});

describe("The sites' share", () => {
  it("is a home's acquisition and predevelopment over the gap per home", () => {
    expect(siteShare(50_000, 20_000, 150_000)).toBeCloseTo(70_000 / 150_000, 12);
  });
  it('with a calibration whose gapPerHome is half as large the share is twice as large', () => {
    const record = 150_000;
    expect(siteShare(50_000, 20_000, record / 2)).toBeCloseTo(
      2 * siteShare(50_000, 20_000, record),
      12
    );
    expect(2 * siteShare(50_000, 20_000, record)).toBeLessThan(1); // guard: neither share is 1
  });
  it('a share above 1 is 1', () => {
    expect(siteShare(50_000, 20_000, 35_000)).toBe(1);
    expect(siteShare(50_000, 20_000, 70_000)).toBe(1);
    expect(siteShare(50_000, 20_000, 70_001)).toBeLessThan(1);
  });
});
