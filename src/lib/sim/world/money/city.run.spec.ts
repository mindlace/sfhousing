// The City's four functions over whole runs on the mini city, under `withMoney`, called by the
// test-only money system `cityMoney()` (its month's order is this test's own). Every frame is
// `roundFinance`'s, made by hand: round, scale, programmePool and closing are set.
import { describe, expect, it } from 'vitest';
import { isoOf } from '../dates';
import { monthFirstDay, monthOfDay } from '../months';
import type { FinanceFrame } from '../policy/frame';
import { fundedPerYear } from '../rules/city';
import { staticsOf } from '../statics';
import { affordableInput } from '../test/money';
import { Recorder, runWorld } from '../test/run';
import type { World } from '../types';
import { withMoney } from '../world';
import { CALL, JULY, WIDE, cityMoney, citySites, cityTimeline } from './test/city';
import { asOf } from './test/hand';
import { CITY_BOND, CITY_GR, roundFinance } from './test/rounds';

const input = affordableInput({ model: WIDE });
const statics = staticsOf(input);
const CITY_POOLS = [CITY_GR, CITY_BOND];

/** `roundFinance` with `dollars` arriving on each City pool in month 1. */
function cityFinance(dollars: number, over: Partial<FinanceFrame> = {}): FinanceFrame {
  const day = monthFirstDay(asOf, 1);
  return roundFinance({
    arrivals: CITY_POOLS.map((pool) => ({ pool, day, dollars })),
    ...over
  });
}

/** `fin`'s pools with each City pool's inflows doubled. */
function doubledCityInflows(fin: FinanceFrame): FinanceFrame['pools'] {
  return fin.pools.map((pool, q) => {
    if (!CITY_POOLS.includes(q)) return pool;
    const inflows = pool.inflows.map((inflow) =>
      inflow.kind === 'once'
        ? { ...inflow, dollars: inflow.dollars * 2 }
        : { ...inflow, dollarsPerYear: inflow.dollarsPerYear * 2 }
    );
    return { ...pool, inflows };
  });
}

const AMPLE = cityFinance(100_000_000);
const LOW = cityFinance(1_000_000);
const HIGH = cityFinance(2_000_000, { pools: doubledCityInflows(roundFinance()) });

const runner = () => withMoney(cityMoney());

/** `withMoney(cityMoney())` on the mini city under `fin`, stepped through `through`, recorded. */
function run(seed: number, fin: FinanceFrame, through: number): [World, Recorder] {
  const { createWorld, step, planDue } = runner();
  const rec = new Recorder();
  const world = runWorld(statics, cityTimeline(input, fin), seed, through, rec, {
    create: createWorld,
    step,
    plan: planDue
  });
  return [world, rec];
}

/** The events a run recorded in months `from` and after. */
function eventsFrom(r: { rec: Recorder }, from: number): Recorder['events'] {
  return r.rec.events.filter((e) => e.month >= from);
}

describe('the City over whole runs', () => {
  it('the same seed buys the same sites; another seed buys others', () => {
    const first = citySites(...run(1, AMPLE, CALL));
    expect(first.length).toBeGreaterThan(0);
    expect(citySites(...run(1, AMPLE, CALL))).toEqual(first);
    expect(citySites(...run(2, AMPLE, CALL))).not.toEqual(first);
  });

  it('buys sites only on 1 July, in the month that holds it', () => {
    const sites = citySites(...run(1, AMPLE, 22));
    expect(sites.length).toBeGreaterThan(0);
    for (const s of sites) {
      expect(isoOf(s.day).slice(5)).toBe('07-01');
      expect(s.month).toBe(monthOfDay(asOf, s.day));
    }
  });

  it('with more City money neither the target nor the sites bought fall', () => {
    expect(fundedPerYear(HIGH, JULY, 150_000, 6)).toBeGreaterThan(
      fundedPerYear(LOW, JULY, 150_000, 6)
    );
    let more = 0;
    for (const seed of [1, 2, 3, 4, 5]) {
      const low = citySites(...run(seed, LOW, CALL)).length;
      const high = citySites(...run(seed, HIGH, CALL)).length;
      expect(low).toBeGreaterThan(0);
      expect(high).toBeGreaterThanOrEqual(low);
      if (high > low) more++;
    }
    expect(more).toBeGreaterThan(0);
  });

  it('a world restored from a copy calls and commits identically', () => {
    const [aWorld, aRec] = run(1, AMPLE, 22);
    const a = { world: aWorld, rec: aRec };

    const [before] = run(1, AMPLE, CALL - 1);
    const copy = structuredClone(before);
    const { step, planDue } = runner();
    const timeline = cityTimeline(input, AMPLE);
    const rec = new Recorder();
    const due = planDue(copy, statics, timeline, 1, 22);
    for (let m = CALL; m <= 22; m++) {
      rec.month = m;
      step(copy, due, statics, timeline, 1, rec);
    }
    const b = { world: copy, rec };

    expect(eventsFrom(a, CALL).length).toBeGreaterThan(0);
    expect(eventsFrom(b, CALL)).toEqual(eventsFrom(a, CALL));
    expect(b.world).toEqual(a.world);
  });
});
