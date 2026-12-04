// The City's four functions over whole runs on the mini city, under `withMoney`, called by the
// test-only money systems `cityMoney()` and `cityRoundsMoney()` (their months' order is this
// test's own). Every frame is `roundFinance`'s, made by hand: round, scale, programmePool and
// closing are set, and `payer` as E6 sets it (`withPayer`).
import { describe, expect, it } from 'vitest';
import type { Day } from '$lib/timelapse/time';
import type { Dollars } from '$lib/timelapse/types';
import { dayOf, isoOf } from '../dates';
import { isCityTier } from '$lib/sim/finance/instruments';
import { miniAffordable, miniRoundsModel } from '../fixtures/money-mini';
import { MINI_PROJECTS as M } from '../fixtures/mini-projects';
import { monthFirstDay, monthOfDay } from '../months';
import type { FinanceFrame, FrameRound, PolicyTimeline } from '../policy/frame';
import { lotEntity } from '../rates';
import { fundedPerYear } from '../rules/city';
import { P, drawOn, seedHash, streamOf } from '../rules/rng';
import { staticsOf } from '../statics';
import { affordableInput } from '../test/money';
import { Recorder, runWorld } from '../test/run';
import { affordableBuilding, type AffordableBuilding } from '../affordable';
import {
  BACKING_CITY,
  FIN_AWARDED,
  NO_DAY,
  ORIGIN_SIM,
  type MoneySystem,
  type StepCtx,
  type World,
  type WorldEvent
} from '../types';
import { frameOf } from '../test/timeline';
import { withMoney } from '../world';
import { lotRow } from '../columns';
import { commitGaps } from './city';
import { cityPot, moneyOf, rowOfPool } from './pools';
import {
  CALL,
  JULY,
  WIDE,
  cityModel,
  cityMoney,
  cityRoundsMoney,
  cityRoundsTimeline,
  citySites,
  cityTimeline,
  withPayer
} from './test/city';
import { asOf } from './test/hand';
import { AHSC, CITY_BOND, CITY_GR, FED, PROP1, roundFinance } from './test/rounds';

const input = affordableInput({ model: WIDE });
const statics = staticsOf(input);
const CITY_POOLS = [CITY_GR, CITY_BOND];

/** `roundFinance` with `dollars` on each City pool in month 1, and `payer` set (`withPayer`). */
function cityFinance(dollars: number, over: Partial<FinanceFrame> = {}): FinanceFrame {
  const day = monthFirstDay(asOf, 1);
  return withPayer(
    roundFinance({
      arrivals: CITY_POOLS.map((pool) => ({ pool, day, dollars })),
      ...over
    })
  );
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

/** The sizes a call draws on the mini city in the call.homes run: test values, tier 4. */
const SIZES = [5, 11, 78];
const AMPLE = cityFinance(100_000_000);
const LOW = cityFinance(2_000_000);

const runner = () => withMoney(cityMoney());

/**
 * `withMoney(money)` (default `cityMoney()`) on the mini city under `timeline` (default
 * `cityTimeline(input, fin)`), stepped through `through`, recorded.
 */
function run(
  seed: number,
  fin: FinanceFrame,
  through: number,
  o: { money?: MoneySystem; timeline?: PolicyTimeline } = {}
): [World, Recorder] {
  const { createWorld, step, planDue } = withMoney(o.money ?? cityMoney());
  const rec = new Recorder();
  const world = runWorld(statics, o.timeline ?? cityTimeline(input, fin), seed, through, rec, {
    create: createWorld,
    step,
    plan: planDue
  });
  return [world, rec];
}

/** A lot's key at `seed` with no siteDraw: P.SITE at index 0 on its own stream at attempt 0. */
function keyOf(seed: number, lot: number): number {
  return drawOn(streamOf(seedHash(seed), lotEntity(statics, lot), 0), P.SITE, 0);
}

/** The months of the State housing rounds of `stateRounds`: State AHSC's and State Prop 1's. */
const STATE_ROUNDS: { pool: number; month: number }[] = [
  { pool: AHSC, month: 6 },
  { pool: PROP1, month: 11 }
];

/**
 * The frame's rounds of a month from `firstDay` to `lastDay`: State AHSC on 1 June and State
 * Prop 1 on 1 November of each year, each paid by its own pool, closes false, no riders, lead 90
 * days, the cap `caps[pool]`. Odds 0: a row is never awarded, so a row ready for a round and not
 * passed over for its cap applies to it, with a 'round' event, every year.
 */
function stateRounds(caps: Record<number, Dollars | null>) {
  return (firstDay: Day, lastDay: Day): FrameRound[] => {
    const out: FrameRound[] = [];
    const from = Number(isoOf(firstDay).slice(0, 4));
    const to = Number(isoOf(lastDay).slice(0, 4));
    for (let year = from; year <= to; year++) {
      for (const { pool, month } of STATE_ROUNDS) {
        const day = dayOf(year, month, 1);
        if (day < firstDay || day > lastDay) continue;
        const cap = caps[pool];
        out.push({ pool, pays: pool, day, leadDays: 90, closes: false, odds: 0, cap, riders: [] });
      }
    }
    return out.sort((a, b) => a.day - b.day || a.pool - b.pool);
  };
}

/** `miniRoundsModel()` with each State housing programme's caps one cap from day 0 of `caps`. */
function roundsWithCaps(caps: Record<number, Dollars | null>) {
  const fin = roundFinance();
  const rounds = miniRoundsModel();
  rounds.programmes = rounds.programmes.map((prog) => {
    const q = fin.pools.findIndex((d) => d.id === prog.pool);
    if (prog.closes || prog.rides !== null || !(q in caps)) return prog;
    return { ...prog, caps: [{ from: 0, dollars: caps[q] }] };
  });
  return rounds;
}

/** `run` with the rounds held (`cityRoundsMoney()`) under the State caps `caps`. */
function runWithRounds(
  seed: number,
  fin: FinanceFrame,
  through: number,
  caps: Record<number, Dollars | null>
): [World, Recorder] {
  const timeline = cityRoundsTimeline(input, fin, roundsWithCaps(caps), stateRounds(caps));
  return run(seed, fin, through, { money: cityRoundsMoney(), timeline });
}

/** The events a run recorded in months `from` and after. */
function eventsFrom(r: { rec: Recorder }, from: number): Recorder['events'] {
  return r.rec.events.filter((e) => e.month >= from);
}

/**
 * The gaps of the ready, covered, uncommitted City rows at `ctx`: the dollars `commitGaps`
 * commits on a copy of the world whose City-tier balance pools each hold 1e12 more, so the pot
 * stops none of them.
 */
function gapsOf(ctx: StepCtx): Dollars {
  const world = structuredClone(ctx.world);
  const money = moneyOf(world);
  const fin = ctx.frame.finance!;
  for (let q = 0; q < fin.pools.length; q++) {
    if (fin.round?.[q] === 1 || !isCityTier(fin.pools[q].kind)) continue;
    money.received[rowOfPool(money, fin.pools[q].id)] += 1e12;
  }
  let gaps = 0;
  const out = {
    event: (e: WorldEvent) => {
      if (e.kind === 'committed') gaps += e.dollars;
    },
    ledger() {}
  };
  commitGaps({ ...ctx, world, out });
  return gaps;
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
    // 4,000,000 and 8,000,000 on each City pool in month 1, the second with the City's inflows
    // doubled: the sites' share of each pot buys a site at every seed
    const lowFin = cityFinance(4_000_000);
    const highFin = cityFinance(8_000_000, { pools: doubledCityInflows(roundFinance()) });
    expect(fundedPerYear(highFin, JULY, 150_000, 6)).toBeGreaterThan(
      fundedPerYear(lowFin, JULY, 150_000, 6)
    );
    let more = 0;
    for (const seed of [1, 2, 3, 4, 5]) {
      const low = citySites(...run(seed, lowFin, CALL)).length;
      const high = citySites(...run(seed, highFin, CALL)).length;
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

  it('over a whole run with a backlog of ready rows the call still buys a site in each of its first three Julys', () => {
    // Four recorded City projects ready and seeking on the dataset date, the federal credits at
    // half the cost so a ready row's bundle covers it, and 6,000,000 on each City pool on each
    // 1 July from 2027, none before. Each call takes its share; the rows' commitments follow it.
    // (At the record's gap per home the share is 70,000 over 150,000: 10,000,000 a pool would buy
    // the mini city's few admitted lots within two Julys.)
    const seeking = { affordable: { ...miniAffordable()[0], cityCommitted: 0, cityPaid: 0 } };
    const ids = [M.entitledStreamlined, M.crossCell, M.permitFiled, M.permitIssued];
    const backlogInput = affordableInput({
      model: WIDE,
      projects: Object.fromEntries(ids.map((id) => [id, seeking]))
    });
    const fin = withPayer(roundFinance({ arrivals: [] }, { [FED]: 0.5 }));
    const julys = [2027, 2028, 2029].map((year) => dayOf(year, 7, 1));
    const months = julys.map((day) => monthOfDay(asOf, day));
    expect(months).toEqual([CALL, CALL + 12, CALL + 24]); // guard
    const plain = frameOf(backlogInput, { finance: fin });
    const paid = julys.map((day) => {
      const arrivals = CITY_POOLS.map((pool) => ({ pool, day, dollars: 6_000_000 }));
      return frameOf(backlogInput, { finance: { ...fin, arrivals } });
    });
    const timeline: PolicyTimeline = {
      frameAt: (m) => (months.includes(m) ? paid[months.indexOf(m)] : plain),
      changes: () => [],
      touched: () => new Int32Array(0),
      readyThrough: () => Number.MAX_SAFE_INTEGER
    };
    // At each call, just before the City's month: the pot, and the gaps of the ready, covered,
    // uncommitted rows, those `commitGaps` commits on a copy of the world whose City pools hold
    // 1e12 more.
    // And the admitted lots: those that hold no home whose building is of the call's sizes.
    const at = new Map<number, { pot: Dollars; gaps: Dollars; lots: number }>();
    const base = cityMoney();
    const money: MoneySystem = {
      ...base,
      month(ctx) {
        if (months.includes(ctx.month)) {
          let lots = 0;
          for (let lot = 0; lot < ctx.statics.parcelId.length; lot++) {
            const row = lotRow(ctx.world.lots, lot);
            const demolished = row >= 0 && ctx.world.lots.demolished[row] === 1;
            if (!demolished && ctx.frame.view.parcels.existingUnits[lot] > 0) continue;
            const b = affordableBuilding(ctx, lot);
            if (b && b.units >= WIDE.call.minHomes && b.units <= WIDE.call.maxHomes) lots++;
          }
          at.set(ctx.month, { pot: cityPot(ctx), gaps: gapsOf(ctx), lots });
        }
        base.month!(ctx);
      }
    };
    const { createWorld, step, planDue } = withMoney(money);
    const rec = new Recorder();
    const world = runWorld(staticsOf(backlogInput), timeline, 1, CALL + 24, rec, {
      create: createWorld,
      step,
      plan: planDue
    });
    const sites = citySites(world, rec);
    for (const month of months) {
      const seen = at.get(month)!;
      expect(seen.pot, `month ${month}`).toBeGreaterThan(0);
      // guard: the backlog's gaps together take the pot
      expect(seen.gaps, `month ${month}`).toBeGreaterThanOrEqual(seen.pot);
      // guard: an admitted lot is left to buy
      expect(seen.lots, `month ${month}`).toBeGreaterThan(0);
      expect(
        sites.some((s) => s.month === month),
        `month ${month}`
      ).toBe(true);
    }
  });

  it('a lot bought in one July is not bought the next, and the lots after it keep their order', () => {
    // At the low pot each call buys what the money holds; with no call.homes and no cap every
    // call takes its admitted lots greatest key first, and the keys hold over the run.
    let both = 0;
    for (let seed = 1; seed <= 10; seed++) {
      const sites = citySites(...run(seed, LOW, CALL + 12));
      const first = sites.filter((s) => s.month === CALL).map((s) => s.lot);
      const next = sites.filter((s) => s.month === CALL + 12).map((s) => s.lot);
      expect(first.length + next.length).toBe(sites.length);
      if (first.length === 0 || next.length === 0) continue;
      both++;
      const descending = (lots: number[]) => {
        const keys = lots.map((lot) => keyOf(seed, lot));
        expect(keys).toEqual([...keys].sort((a, b) => b - a));
      };
      // within each July, greatest key first
      descending(first);
      descending(next);
      // no lot bought in both
      expect(next.filter((lot) => first.includes(lot))).toEqual([]);
      // the lots after the first call's last purchase, bought the next July, keep their order
      const last = keyOf(seed, first[first.length - 1]);
      const after = next.filter((lot) => keyOf(seed, lot) < last);
      expect(after.length).toBeGreaterThan(0); // guard
      expect(after).toEqual(next.filter((lot) => after.includes(lot)));
      descending(after);
    }
    expect(both).toBeGreaterThan(0); // guard: some seed buys in both Julys
  });

  it('no row a call started is passed by every State housing round of a year for its cap', () => {
    // State AHSC's cap is under some admitted lots' asks on the mini city, State Prop 1's under
    // more: a row may be passed over by Prop 1 for its cap, never by both in one year.
    const caps = { [AHSC]: 1_900_000, [PROP1]: 1_000_000 };
    const through = CALL + 72;
    const [world, rec] = runWithRounds(1, AMPLE, through, caps);
    const sites = citySites(world, rec);

    // guard: the caps keep out at least one lot the call would buy without them
    const free = citySites(...runWithRounds(1, AMPLE, CALL, { [AHSC]: null, [PROP1]: null }));
    const bought = new Set(sites.filter((s) => s.month === CALL).map((s) => s.lot));
    expect(free.some((s) => !bought.has(s.lot))).toBe(true);

    const p = world.projects;
    const rows = rec.events.flatMap((e) =>
      e.kind === 'start' && sites.some((s) => s.lot === p.src[e.row] && s.day === e.day)
        ? [e.row]
        : []
    );
    expect(rows.length).toBe(sites.length);
    const applied = new Map<number, Set<Day>>();
    for (const e of rec.events) {
      if (e.kind !== 'round') continue;
      if (!applied.has(e.row)) applied.set(e.row, new Set());
      applied.get(e.row)!.add(e.day);
    }
    const lastYear = Number(isoOf(monthFirstDay(asOf, through)).slice(0, 4)) - 1;
    const startYear = Number(isoOf(JULY).slice(0, 4));
    let years = 0;
    let passedByProp1 = 0;
    for (const row of rows) {
      expect(p.fin[row]).toBeLessThan(FIN_AWARDED); // odds 0: never awarded
      const ready = p.ready[row];
      if (ready === NO_DAY) continue;
      for (let year = startYear; year <= lastYear; year++) {
        // a year the row was ready for every State housing round of: a round it was not ready
        // for did not pass it over for its cap
        const open = STATE_ROUNDS.map(({ month }) => dayOf(year, month, 1));
        if (open.some((day) => day <= JULY || ready > day - 90)) continue;
        years++;
        expect(
          open.some((day) => applied.get(row)?.has(day)),
          `row ${row} in ${year}`
        ).toBe(true);
        // open[0] is State AHSC's round, open[1] State Prop 1's
        if (applied.get(row)?.has(open[0]) && !applied.get(row)?.has(open[1])) passedByProp1++;
      }
    }
    expect(years).toBeGreaterThan(rows.length); // guard: rows ready over several years
    // guard: some row ready for both rounds was passed over by State Prop 1 for its cap
    expect(passedByProp1).toBeGreaterThan(0);
  });

  it('over a whole run no row a call started stands on a lot that held a home at its start, and none takes a home off net homes at construction', () => {
    const through = CALL + 72;
    // Each month, just before the City's month: each lot's existing homes in the month's view,
    // whether its lot row is marked demolished; and in the first call's month, the free lots
    // holding a home whose affordable building is of the call's sizes (the call would admit them
    // but for their homes).
    const at = new Map<number, { homes: number[]; demolished: boolean[] }>();
    let heldOut = 0;
    const base = cityMoney();
    const money: MoneySystem = {
      ...base,
      month(ctx) {
        const l = ctx.world.lots;
        const existing = ctx.frame.view.parcels.existingUnits;
        const homes: number[] = [];
        const demolished: boolean[] = [];
        for (let lot = 0; lot < ctx.statics.parcelId.length; lot++) {
          const row = lotRow(l, lot);
          homes.push(existing[lot]);
          demolished.push(row >= 0 && l.demolished[row] === 1);
          if (ctx.month !== CALL || homes[lot] === 0 || demolished[lot]) continue;
          const b = affordableBuilding(ctx, lot);
          if (b && b.units >= WIDE.call.minHomes && b.units <= WIDE.call.maxHomes) heldOut++;
        }
        at.set(ctx.month, { homes, demolished });
        base.month!(ctx);
      }
    };
    const [world, rec] = run(1, AMPLE, through, { money });

    const p = world.projects;
    const rows = rec.events.filter(
      (e) =>
        e.kind === 'start' && p.origin[e.row] === ORIGIN_SIM && p.backing[e.row] === BACKING_CITY
    );
    expect(rows.length).toBeGreaterThan(0); // guard: the run's calls start rows
    expect(heldOut).toBeGreaterThan(0); // guard: a free lot with homes the sizes would admit
    for (const e of rows) {
      const lot = p.src[e.row];
      const seen = at.get(e.month)!;
      expect(seen.homes[lot] === 0 || seen.demolished[lot], `lot ${lot} in month ${e.month}`).toBe(
        true
      );
      // The homes a row takes off net homes when it enters construction (score/series.ts: its
      // 'enter' of construction counts -existing), whenever it gets there.
      expect(p.existing[e.row], `row ${e.row}`).toBe(0);
    }
  });

  it("One queue: of two runs of one seed with call.homes whose calls differ only in the money they hold, over several Julys, the poorer run's sites are the first of the richer's, in the same order", () => {
    const sizedInput = affordableInput({
      model: cityModel({ call: { ...WIDE.call, homes: SIZES } })
    });
    const sizedStatics = staticsOf(sizedInput);
    const through = CALL + 36;
    const sitesOf = (seed: number, fin: FinanceFrame) => {
      const { createWorld, step, planDue } = withMoney(cityMoney());
      const rec = new Recorder();
      const timeline = cityTimeline(sizedInput, fin);
      const world = runWorld(sizedStatics, timeline, seed, through, rec, {
        create: createWorld,
        step,
        plan: planDue
      });
      return citySites(world, rec);
    };
    let checked = 0;
    for (let seed = 1; seed <= 6; seed++) {
      const poor = sitesOf(seed, LOW);
      const rich = sitesOf(seed, cityFinance(4_000_000));
      expect(rich.length, `seed ${seed}`).toBeGreaterThanOrEqual(poor.length);
      expect(
        poor.map((s) => s.lot),
        `seed ${seed}`
      ).toEqual(rich.slice(0, poor.length).map((s) => s.lot));
      // guard: the poorer run's sites span Julys, and the richer run buys further down the queue
      // or sooner
      const julys = new Set(poor.map((s) => s.month));
      const sooner = poor.some((s, i) => rich[i].month < s.month);
      if (julys.size > 1 && (rich.length > poor.length || sooner)) checked++;
    }
    expect(checked).toBeGreaterThan(0);
  });

  it("with call.homes every site a call bought is its lot's own building in the call's month", () => {
    const sizedInput = affordableInput({
      model: cityModel({ call: { ...WIDE.call, homes: SIZES } })
    });
    // Each month, every lot's affordableBuilding just before the City's month, as the call reads it.
    const before = new Map<number, (AffordableBuilding | null)[]>();
    const base = cityMoney();
    const money: MoneySystem = {
      ...base,
      month(ctx) {
        const lots = ctx.statics.parcelId.length;
        before.set(
          ctx.month,
          Array.from({ length: lots }, (_, lot) => affordableBuilding(ctx, lot))
        );
        base.month!(ctx);
      }
    };
    const { createWorld, step, planDue } = withMoney(money);
    const rec = new Recorder();
    const timeline = cityTimeline(sizedInput, LOW);
    const world = runWorld(staticsOf(sizedInput), timeline, 2, CALL + 24, rec, {
      create: createWorld,
      step,
      plan: planDue
    });

    const p = world.projects;
    const rows = rec.events.filter(
      (e) =>
        e.kind === 'start' && p.origin[e.row] === ORIGIN_SIM && p.backing[e.row] === BACKING_CITY
    );
    for (const e of rows) {
      const own = before.get(e.month)![p.src[e.row]];
      expect(own, `lot ${p.src[e.row]} in month ${e.month}`).not.toBeNull();
      expect([p.units[e.row], p.stories[e.row]]).toEqual([own!.units, own!.stories]);
    }
    // guards: sites in more than one July, of more than one size, and some site's homes are
    // none of the sizes, so no site was cut to a size
    expect(new Set(rows.map((e) => e.month)).size).toBeGreaterThan(1);
    const homes = rows.map((e) => p.units[e.row]);
    expect(new Set(homes).size).toBeGreaterThan(1);
    expect(homes.some((h) => !SIZES.includes(h))).toBe(true);
  });
});
