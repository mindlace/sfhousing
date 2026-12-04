import { describe, expect, it } from 'vitest';
import { PROTOTYPES, fundBundle, projectDollars } from '$lib/sim/finance';
import { affordableBuilding, affordableUpTo, type AffordableBuilding } from '../affordable';
import { emptyWorld, pushRev } from '../columns';
import type { FinanceFrame, FrameRound, PolicyFrame } from '../policy/frame';
import { staticsOf } from '../statics';
import { FakeMoney, affordableInput, buildableLot } from '../test/money';
import { runWorld } from '../test/run';
import { frameOf, oneFrame } from '../test/timeline';
import { BACKING_CITY, type StepCtx, type World } from '../types';
import { withMoney } from '../world';
import { closingOf, offeredOf, priceBuilding, priceRow, type RowPrice } from './price';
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

describe('priceBuilding', () => {
  /** A building and its price, and the row startAffordable made of it priced the same month. */
  interface Pair {
    building: AffordableBuilding;
    before: RowPrice;
    after: RowPrice;
  }

  /**
   * In month 1 of a world the real core steps: prices each `pick`'s building (asserting the world
   * is unchanged by it), starts it through `startAffordable`, and prices the row.
   */
  function pairs(pick: ((ctx: StepCtx, from: number) => [number, AffordableBuilding])[]): Pair[] {
    const input = affordableInput();
    const frame = frameOf(input, { finance: handFinance() });
    const out: Pair[] = [];
    const fake = new FakeMoney();
    fake.onMonth = (ctx) => {
      if (ctx.month !== 1) return;
      let from = 0;
      for (const p of pick) {
        const [lot, building] = p(ctx, from);
        from = lot + 1;
        const was = structuredClone(ctx.world);
        const before = priceBuilding(ctx, lot, building, [0, 4, 5, 6]);
        expect(ctx.world).toEqual(was);
        const row = ctx.startAffordable(lot, ctx.firstDay, {
          backing: BACKING_CITY,
          view: ctx.frame.view,
          ...building
        });
        out.push({ building, before, after: priceRow(ctx, row, [0, 4, 5, 6]) });
      }
    };
    const m = withMoney(fake);
    runWorld(staticsOf(input), oneFrame(frame), 3, 1, undefined, {
      create: m.createWorld,
      step: m.step,
      plan: m.planDue
    });
    return out;
  }

  const byBuilding = (ctx: StepCtx, from: number): [number, AffordableBuilding] => {
    const lot = buildableLot(ctx, from);
    if (lot < 0) throw new Error('no buildable lot');
    return [lot, affordableBuilding(ctx, lot)!];
  };
  const byUpTo = (ctx: StepCtx, from: number): [number, AffordableBuilding] => {
    for (let lot = buildableLot(ctx, from); lot >= 0; lot = buildableLot(ctx, lot + 1)) {
      const most = affordableBuilding(ctx, lot)!.units;
      const b = affordableUpTo(ctx, lot, Math.max(1, most - 1));
      if (b !== null) return [lot, b];
    }
    throw new Error('no lot with a smaller building');
  };

  it('equals priceRow of the row startAffordable makes of it, the same month, changing nothing', () => {
    const got = pairs([byBuilding, byUpTo]);
    expect(got).toHaveLength(2);
    for (const g of got) {
      expect(g.building.units).toBeGreaterThan(0);
      expect(g.before.parts.map((p) => p.programme)).toEqual([0, 4, 5, 6]);
      expect(g.before.parts[0].granted).toBeGreaterThan(0);
      expect(g.before.parts[1].lent).toBeGreaterThan(0);
      expect(g.before.parts[2].guaranteed).toBeGreaterThan(0);
      expect(g.after).toEqual(g.before);
    }
  });

  it("prices each option of a lot as a row of that option's type", () => {
    const world = emptyWorld(0);
    const frame = frameWith(handFinance(), STEPPED, 1);
    const ctx = ctxOf(world, frame, NOWHERE);
    const t = frame.view.pre.choice.t;
    const seen = new Set<number>();
    for (let lot = 0; lot < t.count; lot++) {
      for (let f = 0; t.offset[lot] + f < t.offset[lot + 1]; f++) {
        const j = t.offset[lot] + f;
        const b = { f, units: t.homes[j], stories: t.stories[j] };
        const row = affordableRow(world, b.units, b.stories, t.type[j]);
        expect(priceBuilding(ctx, lot, b, ALL)).toEqual(priceRow(ctx, row, ALL));
        seen.add(t.type[j]);
      }
    }
    expect([...seen].sort()).toEqual([0, 1, 2]);
  });

  it('throws for an option the lot does not have', () => {
    const world = emptyWorld(0);
    const frame = frameWith(handFinance());
    const t = frame.view.pre.choice.t;
    const n = t.offset[1] - t.offset[0];
    const ctx = ctxOf(world, frame, NOWHERE);
    expect(() => priceBuilding(ctx, 0, { f: n, units: 10, stories: 4 }, [6])).toThrow(RangeError);
    expect(() => priceBuilding(ctx, 0, { f: -1, units: 10, stories: 4 }, [6])).toThrow(RangeError);
  });
});
