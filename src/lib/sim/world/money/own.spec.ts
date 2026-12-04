import { describe, expect, it, vi } from 'vitest';
import type { Day } from '$lib/timelapse/time';
import type { AffordableModel } from '$lib/timelapse/types';
import { affordableUpTo, type AffordableBuilding } from '../affordable';
import { lotRow } from '../columns';
import { dayOf } from '../dates';
import type { PolicyFrame } from '../policy/frame';
import { oddsStepOf, rateOf } from '../rates';
import { staticsOf } from '../statics';
import { benchInput } from '../test/cities.node';
import { BACKING_OWN, LOT_FREE, type StepCtx } from '../types';
import { ownArrivals, startOwn } from './own';
import { CALL, cityCtx, cityWorld, withModel } from './test/city';
import { STEPPED, asOf, handFinance } from './test/hand';
import {
  closeAllBut,
  monthArrivals,
  monthWithArrival,
  ownKey,
  ownModel,
  ownScan,
  takeLots,
  topOption,
  yearOf,
  zeroExcept
} from './test/own';

// The bound's seam: the lots `affordableUpTo` sizes and `rateOf` weighs while `looked.lots` is set,
// through to the real functions; nothing is recorded or changed otherwise.
const looked = vi.hoisted(() => ({ lots: null as Set<number> | null }));
vi.mock('../affordable', async (orig) => {
  const m = await orig<typeof import('../affordable')>();
  return {
    ...m,
    affordableUpTo: (...a: Parameters<typeof m.affordableUpTo>) => {
      looked.lots?.add(a[1]);
      return m.affordableUpTo(...a);
    }
  };
});
vi.mock('../rates', async (orig) => {
  const m = await orig<typeof import('../rates')>();
  return {
    ...m,
    rateOf: (...a: Parameters<typeof m.rateOf>) => {
      looked.lots?.add(a[3]);
      return m.rateOf(...a);
    }
  };
});

const provenance: AffordableModel['own']['provenance'] = {
  tier: 4,
  label: 'test',
  sources: [],
  method: 'test'
};
const own: AffordableModel['own'] = { perYear: 1.5, homes: [40, 90, 150], provenance };
const early: Day = dayOf(2000, 1, 1);

describe('ownArrivals', () => {
  it('is the same for the same seed and year, and differs across years', () => {
    expect(ownArrivals(7, 2030, own, early)).toEqual(ownArrivals(7, 2030, own, early));
    const base = ownArrivals(7, 2030, own, early);
    let differs = false;
    for (let year = 2031; year <= 2039; year++) {
      if (JSON.stringify(ownArrivals(7, year, own, early)) !== JSON.stringify(base)) differs = true;
    }
    expect(differs).toBe(true);
  });

  it('counts the whole part plus one on the fraction', () => {
    let sum = 0;
    for (let seed = 1; seed <= 4000; seed++) {
      const n = ownArrivals(seed, 2030, own, early).length;
      expect([1, 2]).toContain(n);
      sum += n;
    }
    expect(Math.abs(sum / 4000 - 1.5)).toBeLessThan(0.03);
    const two = { ...own, perYear: 2 };
    for (let seed = 1; seed <= 4000; seed++) {
      expect(ownArrivals(seed, 2030, two, early)).toHaveLength(2);
    }
  });

  it('falls on days of its year and draws each size about equally', () => {
    const lo = dayOf(2030, 1, 1);
    const hi = dayOf(2030, 12, 31);
    const counts = new Map<number, number>();
    let total = 0;
    for (let seed = 1; seed <= 3000; seed++) {
      const list = ownArrivals(seed, 2030, own, early);
      for (let i = 0; i < list.length; i++) {
        const a = list[i];
        expect(a.day).toBeGreaterThanOrEqual(lo);
        expect(a.day).toBeLessThanOrEqual(hi);
        expect(own.homes).toContain(a.homes);
        counts.set(a.homes, (counts.get(a.homes) ?? 0) + 1);
        total++;
        if (i > 0) {
          const p = list[i - 1];
          expect(p.day < a.day || (p.day === a.day && p.j < a.j)).toBe(true);
        }
      }
    }
    for (const h of own.homes) {
      expect(Math.abs((counts.get(h) ?? 0) / (total / 3) - 1)).toBeLessThan(0.1);
    }
  });

  it('leaves out the dataset year’s arrivals on or before the dataset date', () => {
    const year = yearOf(asOf);
    const before = dayOf(year - 1, 12, 31);
    for (let seed = 1; seed <= 500; seed++) {
      const got = ownArrivals(seed, year, own, asOf);
      for (const a of got) expect(a.day).toBeGreaterThan(asOf);
      const all = ownArrivals(seed, year, own, before).filter((a) => a.day > asOf);
      expect(got).toEqual(all);
    }
  });

  it('throws naming own.homes when a count is drawn from none', () => {
    expect(() => ownArrivals(1, 2030, { ...own, homes: [], perYear: 1 }, early)).toThrow(
      /own\.homes/
    );
    expect(ownArrivals(1, 2030, { ...own, homes: [], perYear: 0 }, early)).toEqual([]);
  });
});

/** The market start rate of `lot` in the ctx's frame, as a rate of starting: `-rateOf(...)`. */
function startRate(ctx: StepCtx, lot: number): number {
  const f = ctx.frame;
  return -rateOf(f.view, f.market, f.parking, lot, oddsStepOf(f));
}

/** Per lot, `affordableUpTo(ctx, lot, homes)` now. */
function upToAll(ctx: StepCtx, homes: number): (AffordableBuilding | null)[] {
  return Array.from({ length: ctx.statics.parcelId.length }, (_, lot) =>
    affordableUpTo(ctx, lot, homes)
  );
}

describe('startOwn', () => {
  const small = ownModel({ perYear: 6, homes: [9, 13] });
  const busy = ownModel({ perYear: 400, homes: [9] });

  it('starts each arrival of the month on its day with BACKING_OWN', () => {
    for (let seed = 1; seed <= 6; seed++) {
      const { month, arrivals } = monthWithArrival(seed, small.own);
      const { ctx, bought } = cityWorld(handFinance(), { model: small, month, seed });
      const before = new Map(small.own.homes.map((h) => [h, upToAll(ctx, h)]));
      startOwn(ctx);
      expect(bought).toHaveLength(arrivals.length);
      bought.forEach((b, i) => {
        const a = arrivals[i];
        expect(b.day).toBe(a.day);
        expect(b.start.backing).toBe(BACKING_OWN);
        expect(b.start.units).toBeLessThanOrEqual(a.homes);
        const want = before.get(a.homes)![b.lot]!;
        expect(b.start).toEqual({ ...want, backing: BACKING_OWN, view: ctx.frame.view });
      });
    }
  });

  it('draws a free lot that holds the homes and has a start rate above 0', () => {
    let seen = 0;
    for (let seed = 1; seed <= 20; seed++) {
      const { ctx, world, bought } = cityWorld(handFinance(), { model: busy, seed });
      closeAllBut(world, [6, 9, 10, 14, 19, 22, 33, 39, 46, 48, 50]);
      const free = Array.from(
        { length: ctx.statics.parcelId.length },
        (_, lot) =>
          lotRow(world.lots, lot) < 0 || world.lots.state[lotRow(world.lots, lot)] === LOT_FREE
      );
      const most = upToAll(ctx, Infinity);
      startOwn(ctx);
      for (const b of bought) {
        expect(free[b.lot]).toBe(true);
        expect(most[b.lot]!.units).toBeGreaterThanOrEqual(9);
        expect(startRate(ctx, b.lot)).toBeGreaterThan(0);
        seen++;
      }
    }
    expect(seen).toBeGreaterThan(20);
  });

  it('follows the weights (lots 48 and 9, rates about 3 to 1)', () => {
    const seeds = 2000;
    let first48 = 0;
    let rate48 = 0;
    let rate9 = 0;
    for (let seed = 1; seed <= seeds; seed++) {
      const { ctx, world, bought } = cityWorld(handFinance(), { model: busy, seed });
      closeAllBut(world, [9, 48]);
      if (seed === 1) {
        rate48 = startRate(ctx, 48);
        rate9 = startRate(ctx, 9);
      }
      startOwn(ctx);
      expect(bought.length).toBeGreaterThan(0);
      if (bought[0].lot === 48) first48++;
      else expect(bought[0].lot).toBe(9);
    }
    expect(rate48 / rate9).toBeGreaterThan(2.9); // guard: the fixture's ratio
    expect(rate48 / rate9).toBeLessThan(3.1);
    expect(Math.abs(first48 / seeds - rate48 / (rate48 + rate9))).toBeLessThan(0.04);
  });

  it(
    'Keys: of two worlds of one seed that differ in one open lot being taken before the month, ' +
      'the arrival whose lot it was takes the open lot of its next key, and every other arrival ' +
      'takes the same lot in both; an arrival’s lot is the same whichever lots other than it ' +
      'are open',
    () => {
      const model = ownModel({ perYear: 48, homes: [9] });
      let alone = 0;
      for (let seed = 1; seed <= 12; seed++) {
        const { month, arrivals } = monthWithArrival(seed, model.own);
        const a = cityWorld(handFinance(), { model, month, seed });
        const n = a.ctx.statics.parcelId.length;
        const open = Array.from({ length: n }, (_, lot) => lot).filter(
          (lot) =>
            affordableUpTo(a.ctx, lot, 9) !== null &&
            affordableUpTo(a.ctx, lot, Infinity)!.units >= 9 &&
            startRate(a.ctx, lot) > 0
        );
        startOwn(a.ctx);
        const lots = a.bought.map((b) => b.lot);
        expect(lots).toHaveLength(arrivals.length);
        /** The open lot of the greatest key for arrival i, leaving out `gone`. */
        const best = (i: number, gone: readonly number[]) => {
          const { day, j } = arrivals[i];
          let pick = -1;
          let top = -Infinity;
          for (const lot of open) {
            if (gone.includes(lot)) continue;
            const key = ownKey(a.ctx, lot, yearOf(day), j);
            if (key > top) [pick, top] = [lot, key];
          }
          return pick;
        };
        lots.forEach((lot, i) => expect(lot).toBe(best(i, lots.slice(0, i))));
        for (let i = 0; i < arrivals.length; i++) {
          const b = cityWorld(handFinance(), { model, month, seed });
          takeLots(b.world, [lots[i]]);
          startOwn(b.ctx);
          const next = best(i, [...lots.slice(0, i), lots[i]]);
          const got = b.bought.map((x) => x.lot);
          expect(got.slice(0, i)).toEqual(lots.slice(0, i));
          expect(got[i]).toBe(next);
          if (lots.slice(i + 1).includes(next)) continue; // a later arrival's lot: it moves on
          expect(got.slice(i + 1)).toEqual(lots.slice(i + 1));
          alone++;
        }
        const c = cityWorld(handFinance(), { model, month, seed });
        takeLots(
          c.world,
          open.filter((lot, k) => lot !== lots[0] && k % 3 !== seed % 3)
        );
        startOwn(c.ctx);
        expect(c.bought[0].lot).toBe(lots[0]);
      }
      expect(alone).toBeGreaterThan(5);
    }
  );

  it('never draws a lot of rate 0', () => {
    for (let seed = 1; seed <= 40; seed++) {
      const { ctx, bought } = cityWorld(handFinance(), {
        model: busy,
        seed,
        edit: (f) => ({ ...f, parking: zeroExcept([9]) })
      });
      for (let lot = 0; lot < ctx.statics.parcelId.length; lot++) {
        if (lot !== 9) expect(Math.abs(startRate(ctx, lot))).toBe(0);
      }
      startOwn(ctx);
      expect(bought.map((b) => b.lot)).toEqual([9]);
    }
    const { ctx, world, bought } = cityWorld(handFinance(), {
      model: busy,
      edit: (f) => ({ ...f, market: -Infinity })
    });
    const before = structuredClone(world);
    expect(() => startOwn(ctx)).not.toThrow();
    expect(bought).toEqual([]);
    expect(world).toEqual(before);
  });

  it('drops an arrival with no open lot', () => {
    const huge = ownModel({ perYear: 400, homes: [1_000_000] });
    const { ctx, world, bought, events, ledger } = cityWorld(handFinance(), { model: huge });
    expect(monthArrivals(1, huge.own, ctx.month).length).toBeGreaterThan(0); // guard
    const before = structuredClone(world);
    expect(() => startOwn(ctx)).not.toThrow();
    expect([bought, events, ledger]).toEqual([[], [], []]);
    expect(world).toEqual(before);
  });

  it('never puts two arrivals of a month on one lot', () => {
    for (let seed = 1; seed <= 10; seed++) {
      const { ctx, bought } = cityWorld(handFinance(), { model: busy, seed });
      startOwn(ctx);
      expect(bought.length).toBeGreaterThan(1);
      expect(new Set(bought.map((b) => b.lot)).size).toBe(bought.length);
    }
  });

  it('is the same under any policy', () => {
    const own = ownModel({ perYear: 24, homes: [9] });
    for (let seed = 1; seed <= 10; seed++) {
      const { month, arrivals } = monthWithArrival(seed, own.own);
      const a = cityWorld(handFinance(), { model: own, month, seed });
      const b = cityWorld(handFinance(), {
        model: own,
        month,
        seed,
        base: STEPPED,
        step: 1,
        edit: (f) => ({ ...f, market: 1 })
      });
      expect(b.frame.view).not.toBe(a.frame.view); // guard: another view
      startOwn(a.ctx);
      startOwn(b.ctx);
      const days = arrivals.map((x) => x.day);
      expect(a.bought.map((x) => x.day)).toEqual(days);
      expect(b.bought.map((x) => x.day)).toEqual(days);
      for (const x of [...a.bought, ...b.bought]) expect(x.start.units).toBeLessThanOrEqual(9);
    }
  });

  it('does nothing with no affordable model or no finance', () => {
    const { world, frame } = cityWorld(handFinance(), { model: busy });
    for (const f of [withModel(frame, null), { ...frame, finance: null }]) {
      const before = structuredClone(world);
      const c = cityCtx(world, f);
      startOwn(c.ctx);
      expect([c.bought, c.events, c.ledger]).toEqual([[], [], []]);
      expect(world).toEqual(before);
    }
  });

  it('a cloned world starts the same projects', () => {
    for (let seed = 1; seed <= 5; seed++) {
      const { world, frame } = cityWorld(handFinance(), { model: busy, seed });
      const twin = structuredClone(world);
      const a = cityCtx(world, frame, { seed });
      const b = cityCtx(twin, frame, { seed });
      startOwn(a.ctx);
      startOwn(b.ctx);
      const strip = (r: typeof a.bought) =>
        r.map(({ lot, day, start }) => ({ lot, day, start: { ...start, view: null } }));
      expect(a.bought.length).toBeGreaterThan(0);
      expect(strip(b.bought)).toEqual(strip(a.bought));
      expect(twin.projects).toEqual(world.projects);
    }
  });

  it('starts nothing dated on or before the dataset date', () => {
    expect(yearOf(asOf)).toBeGreaterThan(2000);
    for (let seed = 1; seed <= 10; seed++) {
      const { ctx, bought } = cityWorld(handFinance(), { model: busy, month: 1, seed });
      startOwn(ctx);
      expect(bought.length).toBeGreaterThan(0);
      for (const b of bought) expect(b.day).toBeGreaterThan(asOf);
    }
  });

  describe('The bound', () => {
    type Opts = NonNullable<Parameters<typeof cityWorld>[1]>;
    const strip = (r: ReturnType<typeof cityWorld>['bought']) =>
      r.map(({ lot, day, start }) => ({ lot, day, start: { ...start, view: null } }));

    /**
     * startOwn and the unbounded scan on two worlds made alike by `o`: the same lots, buildings
     * and days. While startOwn runs, every lot it sizes or weighs has an option of at least the
     * homes. Returns how many arrivals started and how many lots the bound passed over.
     */
    function agrees(homes: number, o: Opts): { started: number; passed: number } {
      const a = cityWorld(handFinance(), o);
      const b = cityWorld(handFinance(), o);
      const n = a.ctx.statics.parcelId.length;
      const lots = new Set<number>();
      looked.lots = lots;
      try {
        startOwn(a.ctx);
      } finally {
        looked.lots = null;
      }
      ownScan(b.ctx);
      expect(strip(a.bought)).toEqual(strip(b.bought));
      let passed = 0;
      for (let lot = 0; lot < n; lot++) {
        if (topOption(a.ctx, lot) >= homes) continue;
        passed++;
        expect(lots.has(lot)).toBe(false);
      }
      return { started: a.bought.length, passed };
    }

    it('mini city: each arrival takes the unbounded scan’s lot, building and day', () => {
      for (const homes of [9, 13, 40]) {
        const model = ownModel({ perYear: 48, homes: [homes] });
        let started = 0;
        let passed = 0;
        for (let seed = 1; seed <= 6; seed++) {
          const { month } = monthWithArrival(seed, model.own);
          for (const o of [
            { model, month, seed },
            { model, month: month + 1, seed },
            { model, month, seed, base: STEPPED, step: 1 }
          ]) {
            const r = agrees(homes, o);
            started += r.started;
            passed += r.passed;
          }
        }
        expect(started).toBeGreaterThan(0); // guard: arrivals start
        expect(passed).toBeGreaterThan(0); // guard: the bound passes over lots
      }
    });

    it('bench city: each arrival takes the unbounded scan’s lot, building and day', () => {
      const base = benchInput();
      const statics = staticsOf(base);
      expect(base.asOf).toBe(asOf); // guard: the hand context's days are the bench city's
      // 12 a year: about one arrival a month, so the unbounded reference stays cheap here
      const model = ownModel({ perYear: 12, homes: [60] });
      let started = 0;
      let passed = 0;
      for (const seed of [1, 2, 3]) {
        for (const o of [
          { month: CALL },
          { month: CALL + 5, edit: (f: PolicyFrame) => ({ ...f, market: 1 }) }
        ]) {
          if (monthArrivals(seed, model.own, o.month).length === 0) continue;
          const r = agrees(60, { ...o, model, seed, base, statics });
          started += r.started;
          passed += r.passed;
        }
      }
      expect(started).toBeGreaterThan(0); // guard: arrivals start
      expect(passed).toBeGreaterThan(0); // guard: the bound passes over lots
    }, 60_000);
  });
});
