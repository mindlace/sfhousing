import { describe, expect, it } from 'vitest';
import { PROTOTYPES, fundBundle, projectDollars } from '$lib/sim/finance';
import { emptyWorld, pushRev } from '../columns';
import type { FinanceFrame, FrameRound, PolicyFrame } from '../policy/frame';
import type { World } from '../types';
import { closingOf, offeredOf, priceRow } from './price';
import { DAY, NOWHERE, STEPPED, affordableRow, ctxOf, frameWith, handFinance } from './test/hand';

function offering(off: number[], over: Partial<FinanceFrame> = {}): FinanceFrame {
  const offered = new Uint8Array(10).fill(1);
  for (const g of off) offered[g] = 0;
  return handFinance({ offered, ...over });
}

/** The row's part of programme 6 (fed-credits' grant) priced over the set [6]. */
function fedPart(world: World, frame: PolicyFrame, row: number): number {
  return priceRow(ctxOf(world, frame, NOWHERE), row, [6]).parts[0].granted;
}

const ALL = [0, 1, 2, 3, 6];

describe('offeredOf', () => {
  it('lists the affordable programmes on offer from a pool, in frame order', () => {
    const f = handFinance();
    expect(offeredOf(f, 0)).toEqual([0]);
    expect(offeredOf(f, 2)).toEqual([2, 3]);
    expect(offeredOf(offering([3]), 2)).toEqual([2]);
    expect(offeredOf(f, 4)).toEqual([6]);
  });
});

describe('closingOf', () => {
  it("the lead pool's programmes while it pays", () => {
    expect(closingOf(handFinance({ closing: [4] }))).toEqual([6]);
  });
  it("the pool behind's when the lead is switched off", () => {
    expect(closingOf(offering([6], { closing: [6] }))).toEqual([9]);
  });
  it('none when neither pays', () => {
    expect(closingOf(offering([6, 9], { closing: [] }))).toEqual([]);
  });
  it('the same in a month with no round', () => {
    const round: FrameRound = {
      pool: 4,
      pays: 4,
      day: DAY,
      leadDays: 60,
      closes: true,
      odds: 0.5,
      cap: null,
      riders: []
    };
    expect(closingOf(handFinance({ closing: [4], rounds: [] }))).toEqual([6]);
    expect(closingOf(handFinance({ closing: [4], rounds: [round] }))).toEqual([6]);
  });
  it('lists programmes on offer only, in frame order', () => {
    expect(closingOf(handFinance({ closing: [4, 2] }))).toEqual([2, 3, 6]);
    expect(closingOf(offering([3], { closing: [4, 2] }))).toEqual([2, 6]);
  });
  it('reads an absent closing as none', () => {
    const f = handFinance();
    delete f.closing;
    expect(closingOf(f)).toEqual([]);
  });
});

describe('priceRow', () => {
  it('parts and covered equal fundBundle on the same items', () => {
    const world = emptyWorld(0);
    const finance = handFinance();
    const frame = frameWith(finance);
    const row = affordableRow(world, 40, 8);
    const price = priceRow(ctxOf(world, frame, NOWHERE), row, ALL);
    expect(price.parts.map((p) => p.programme)).toEqual(ALL);
    expect(price.parts.map((p) => p.granted)).toEqual([
      5_169_150, 6_892_200, 1_723_050, 3_446_100, 17_230_500
    ]);
    for (const p of price.parts) {
      expect([p.lent, p.reserve, p.guaranteed]).toEqual([0, 0, 0]);
    }
    expect(price.covered).toBe(true);
    const items = ALL.map((g) => {
      const prog = finance.programmes[g];
      const kind = finance.pools.find((q) => q.id === prog.pool)!.kind;
      return { instrument: prog.instrument, poolKind: kind };
    });
    const b = fundBundle(items, 'affordable', PROTOTYPES[1], finance.terms);
    price.parts.forEach((p, i) => {
      expect(p).toEqual({
        programme: ALL[i],
        granted: projectDollars(b.items[i].granted, 40),
        lent: projectDollars(b.items[i].lent, 40),
        reserve: projectDollars(b.items[i].reserve, 40),
        guaranteed: projectDollars(b.items[i].guaranteed, 40)
      });
    });
    expect(price.covered).toBe(b.certain);
  });

  it('covered is false when the City ceiling leaves the row short', () => {
    const world = emptyWorld(0);
    const row = affordableRow(world, 40, 8);
    const price = priceRow(ctxOf(world, frameWith(handFinance()), NOWHERE), row, [0, 1, 2, 3]);
    expect(price.covered).toBe(false);
    expect(price.parts[0].granted).toBe(9_800_000);
  });

  it('prices a loan and a guarantee', () => {
    const world = emptyWorld(0);
    const row = affordableRow(world, 40, 8);
    const price = priceRow(ctxOf(world, frameWith(handFinance()), NOWHERE), row, [4, 5]);
    expect(price.parts[0].lent).toBe(3_816_508);
    expect(price.parts[1].guaranteed).toBe(7_633_016);
    expect(price.parts[1].reserve).toBe(763_302);
    expect(price.covered).toBe(false);
  });

  it('a row with an option prices as the binning gives for the same anchor', () => {
    const world = emptyWorld(0);
    const a = affordableRow(world, 40, 5, 0);
    const b = affordableRow(world, 40, 5);
    for (const frame of [frameWith(handFinance()), frameWith(handFinance(), STEPPED, 1)]) {
      expect(priceRow(ctxOf(world, frame, NOWHERE), a, ALL)).toEqual(
        priceRow(ctxOf(world, frame, NOWHERE), b, ALL)
      );
    }
  });

  it('a later cost step prices higher', () => {
    const world = emptyWorld(0);
    const a = affordableRow(world, 40, 5, 0);
    const b = affordableRow(world, 40, 8);
    expect(fedPart(world, frameWith(handFinance(), STEPPED, 0), a)).toBe(17_230_500);
    expect(fedPart(world, frameWith(handFinance(), STEPPED, 1), a)).toBe(26_771_770);
    expect(fedPart(world, frameWith(handFinance(), STEPPED, 1), b)).toBe(36_313_040);
  });

  it('unknown stories price as B', () => {
    const world = emptyWorld(0);
    const frame = frameWith(handFinance(), STEPPED, 1);
    expect(frame.view.pre.choice.from.length).toBe(2);
    expect(fedPart(world, frame, affordableRow(world, 40, NaN))).toBe(36_313_040);
    expect(fedPart(world, frame, affordableRow(world, 10, NaN))).toBe(9_078_260);
  });

  it("prices the row's latest homes", () => {
    const world = emptyWorld(0);
    const row = affordableRow(world, 40, 8);
    pushRev(world.projects, row, DAY, 30, 8);
    expect(fedPart(world, frameWith(handFinance()), row)).toBe(12_922_875);
  });

  it('throws when the frame has no money', () => {
    const world = emptyWorld(0);
    const row = affordableRow(world, 40, 8);
    expect(() => priceRow(ctxOf(world, frameWith(null), NOWHERE), row, [6])).toThrow();
  });

  it('changes nothing in the world', () => {
    const world = emptyWorld(0);
    const row = affordableRow(world, 40, 5, 0);
    affordableRow(world, 40, NaN);
    const before = structuredClone(world);
    const frame = frameWith(handFinance(), STEPPED, 1);
    priceRow(ctxOf(world, frame, NOWHERE), row, ALL);
    priceRow(ctxOf(world, frame, NOWHERE), row + 1, [4, 5, 6]);
    expect(world).toEqual(before);
  });
});
