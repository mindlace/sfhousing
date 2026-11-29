// world-funding Task 9: a change of policy (spec rules 17, 18, 19, and rule 5 in a stepped world):
// waiting applications re-made or lapsed under the new frame, a lapsed kind's new spell, and what
// a change leaves alone.
import { describe, expect, it } from 'vitest';
import { lineKey } from '$lib/sim/world/rules/funding';
import { miniFinance } from '$lib/sim/world/fixtures/mini-finance';
import { FAST_SLOPE, tinyQueue, tinyStack } from '$lib/sim/world/fixtures/tiny-queue';
import type { LedgerEvent } from '$lib/sim/world/types';
import { seedHash, streamOf } from '$lib/sim/world/rules/rng';
import type { SimInput } from '$lib/sim/world/input/types';
import type { SimPolicy4 } from '$lib/timeline/policy4';
import { MONTH_DAYS, type Day } from '$lib/timelapse/time';
import type { Inflow, Pool, Programme } from '$lib/timelapse/types';
import { ensureLot, lotRow } from '../columns';
import type { DueList } from '../due';
import { monthFirstDay, monthLastDay } from '../months';
import type { PolicyFrame, PolicyTimeline } from '../policy/frame';
import { frameIdOf } from '../policy/intern';
import { lotEntity } from '../rates';
import { staticsOf, type Statics } from '../statics';
import { IDENTITY } from '../test/timeline';
import { LOT_FREE, type FundingSystem, type StepCtx, type StepSink, type World } from '../types';
import { withFunding } from '../world';
import { applyLots, joinLine, planLotMonth, spellsOf } from './apply';
import { kindClock } from './clocks';
import { KIND_AFFORDABLE, KIND_MARKET, fundOf, spellOf, type FundLine } from './columns';
import { frameMoney, sameMoney } from './frame-money';
import { serveLine } from './serve';
import { policyChanged } from './policy';
import { createFundingSystem } from './system';
import {
  MONEY_MONTHS,
  fundedMini,
  moneyTimeline,
  oneMoneyTimeline,
  randomFinance,
  type MonthEvent
} from './test/fixtures';

type Finance = NonNullable<SimInput['finance']>;

const MONTHS = 480;
const TIERS = { veryLow: 0.5, low: 0.5, moderate: 0, aboveModerate: 0 };

/** An application as it joined the line: the month of the `apply` that added it. */
interface Joined {
  month: number;
  lot: number;
  kind: number;
  applied: Day;
  bundle: string;
  level: number;
  key: number;
}

/** One `policyChanged` call: the line just before and just after it. */
interface Change {
  month: number;
  before: FundLine;
  after: FundLine;
}

/**
 * A funding system (`poolClosing` default true) that records each application joining and each
 * `policyChanged` call.
 */
function spied(poolClosing = true): { sys: FundingSystem; joined: Joined[]; changes: Change[] } {
  const sys = createFundingSystem({ poolClosing });
  const joined: Joined[] = [];
  const changes: Change[] = [];
  const apply = sys.apply;
  const changed = sys.policyChanged;
  sys.apply = (ctx, lots) => {
    const from = 'gone' in ctx.world.line ? fundOf(ctx.world).line.n : 0;
    apply(ctx, lots);
    const { line } = fundOf(ctx.world);
    for (let i = from; i < line.n; i++) {
      const { lot, kind, applied, bundle, level, key } = line;
      joined.push({
        month: ctx.month,
        lot: lot[i],
        kind: kind[i],
        applied: applied[i],
        bundle: bundle[i],
        level: level[i],
        key: key[i]
      });
    }
  };
  sys.policyChanged = (ctx) => {
    const before = structuredClone(fundOf(ctx.world).line);
    changed(ctx);
    changes.push({ month: ctx.month, before, after: structuredClone(fundOf(ctx.world).line) });
  };
  return { sys, joined, changes };
}

/** A funded world under `sys`: created, planned through `MONTHS`, stepped on request. */
function worldOf(sys: FundingSystem, s: Statics, t: PolicyTimeline, seed: number) {
  const core = withFunding(sys);
  const events: MonthEvent[] = [];
  const ledger: LedgerEvent[] = [];
  let month = 0;
  const out: StepSink = {
    event: (e) => events.push({ ...e, month }),
    ledger: (e) => ledger.push(e)
  };
  const world = core.createWorld(s, t, seed, out);
  let due: DueList = core.planDue(world, s, t, seed, MONTHS);
  let now = t;
  return {
    world,
    events,
    ledger,
    /** Steps through month `to`. */
    stepTo(to: number) {
      while (world.month < to) {
        month = world.month + 1;
        core.step(world, due, s, now, seed, out);
      }
    },
    /** Goes on under `t2` from here, its due list planned afresh (a resumed world). */
    resume(t2: PolicyTimeline) {
      now = t2;
      due = core.planDue(world, s, t2, seed, MONTHS);
    }
  };
}

/** The waiting rows of `line`, as (lot, kind, bundle). */
function waiting(line: FundLine): { lot: number; kind: number; bundle: string }[] {
  const out: { lot: number; kind: number; bundle: string }[] = [];
  for (let i = 0; i < line.n; i++)
    if (line.gone[i] === 0)
      out.push({ lot: line.lot[i], kind: line.kind[i], bundle: line.bundle[i] });
  return out;
}

/**
 * A money policy adding `pool` and `programmes`, in force over `months` (to null: no end); with
 * `mini`, also the mini money's `guaranteeRateCut` (its guarantee needs it), always in force.
 */
function fundDoc(
  asOf: Day,
  pool: Pool,
  programmes: Programme[],
  months: [number, number | null][],
  mini = false
): SimPolicy4 {
  return {
    schema: 4,
    kinds: {
      zoning: [],
      permitting: [],
      money: [
        {
          id: `fund-${pool.id}`,
          label: pool.id,
          preset: null,
          on: true,
          where: { tag: 'fund', pool: pool.id },
          spans: months.map(([a, b]) => ({
            from: monthFirstDay(asOf, a),
            to: b === null ? null : monthLastDay(asOf, b),
            what: {
              tag: 'fund',
              pool: structuredClone(pool),
              programmes: structuredClone(programmes)
            }
          }))
        },
        ...(mini
          ? [
              {
                id: 'terms',
                label: 'terms',
                preset: null,
                on: true,
                where: { tag: 'terms' as const },
                spans: [
                  {
                    from: asOf,
                    to: null,
                    what: { tag: 'terms' as const, terms: { guaranteeRateCut: 0.01 } }
                  }
                ]
              }
            ]
          : [])
      ]
    }
  };
}

const poolOf = (id: string, inflows: Inflow[]): Pool => ({
  id,
  kind: 'generalRevenue',
  label: id,
  inflows,
  debt: null,
  leverage: 1
});

/**
 * An added pool of kind `federal` (P2): dropped when short like any added pool, and priced before
 * the City tier, so a grant of share 1 on it covers a home alone, as a City grant capped at
 * CITY_GAP_CEILING cannot.
 */
const federalPoolOf = (id: string, inflows: Inflow[]): Pool => ({
  ...poolOf(id, inflows),
  kind: 'federal'
});

const grantOf = (id: string, pool: string, share: number, from: Day, minHomes = 1): Programme => ({
  id,
  label: id,
  pool,
  reach: 'affordable',
  instrument: { kind: 'grant', share },
  from,
  to: null,
  minHomes,
  tiers: { ...TIERS }
});

/**
 * The five-lot queue city (each lot one 10-home level, initiation log-odds -12, so ordinary
 * starts are rare) whose base money offers nothing: the tiny stack's programmes open after the run.
 * Its slope is `FAST_SLOPE`, so a fully funded bundle applies in its first month.
 */
const tinyIn: SimInput = (() => {
  const q = tinyQueue({ logOdds: Array(5).fill(-12), units: [10, 10, 10, 10, 10] });
  const stack = tinyStack({ asOf: q.asOf, slope: FAST_SLOPE });
  const never: Finance = {
    ...stack,
    programmes: stack.programmes.map((g) => ({ ...g, from: q.asOf + 100_000 }))
  };
  return { ...q, finance: never };
})();
const tAsOf = tinyIn.asOf;
const ts = staticsOf(tinyIn);
/** Dollars a year that award about one of the tiny lots a year at a share-1 grant. */
const ONE_A_YEAR = 9_000_000;

/** Pool `x` with one award's money a year and a certain grant `gx` on it, over `months`. */
const xDoc = (months: [number, number | null][]) =>
  fundDoc(
    tAsOf,
    federalPoolOf('u-x', [{ kind: 'yearly', from: tAsOf, to: null, dollarsPerYear: ONE_A_YEAR }]),
    [grantOf('gx', 'u-x', 1, tAsOf)],
    months
  );

const commitsTo = (ledger: readonly LedgerEvent[], pool: string) =>
  ledger.filter((e) => e.kind === 'commit' && e.pool === pool);

describe('rule 17: a change that leaves money and view alone', () => {
  const input = fundedMini();
  const s = staticsOf(input);
  // Every pool short until long after M (its money arrives in 100 years), so the line waits.
  const fin = miniFinance(input.asOf);
  const late: Inflow[] = [{ kind: 'once', day: input.asOf + 36_500, dollars: 1e12 }];
  const base = oneMoneyTimeline(input, {
    ...fin,
    pools: fin.pools.map((p) => ({ ...p, inflows: late }))
  });
  const M = 30;
  // The same frames with two stages twice as long from month M: a permitting change only.
  const slow = (() => {
    const memo = new Map<number, PolicyFrame>();
    const frameAt = (m: number): PolicyFrame => {
      if (m < M) return base.frameAt(m);
      const hit = memo.get(m);
      if (hit !== undefined) return hit;
      const g = base.frameAt(m);
      const speed = { ...IDENTITY, discretionary: { entitled: 2 }, permitOnly: { filed: 2 } };
      const f: PolicyFrame = { ...g, id: frameIdOf(`policy-spec-slow|${g.id}`), speed };
      memo.set(m, f);
      return f;
    };
    const changes = [...new Set([...base.changes(), M])].sort((a, b) => a - b);
    return {
      frameAt,
      changes: () => changes,
      touched: () => new Int32Array(0),
      readyThrough: () => Number.MAX_SAFE_INTEGER
    } satisfies PolicyTimeline;
  })();

  it('a permitting-speed change at month 30: the line before and after policyChanged is equal', () => {
    let rows = 0;
    for (const seed of [1, 2, 3, 4, 5]) {
      const { sys, changes } = spied();
      const w = worldOf(sys, s, slow, seed);
      w.stepTo(M);
      const at = changes.filter((c) => c.month === M);
      expect(at.length).toBe(1);
      expect(at[0].after).toEqual(at[0].before);
      rows += waiting(at[0].before).length;
    }
    // Not vacuous: applications were waiting when the frame changed.
    expect(rows).toBeGreaterThan(0);
  });
});

describe('a pool switched off from month m', () => {
  const m = 40;
  const off = moneyTimeline(tinyIn, xDoc([[1, m - 1]]));

  it.each([1, 2, 3])(
    'seed %i: no award from it on or after m; emptied applications lapse and are planned again',
    (seed) => {
      const { sys, changes } = spied();
      const w = worldOf(sys, ts, off, seed);
      w.stepTo(m - 1);
      const was = waiting(fundOf(w.world).line);
      // Some awards from x before m, and applications still waiting on it.
      expect(commitsTo(w.ledger, 'u-x').length).toBeGreaterThan(0);
      expect(was.length).toBeGreaterThan(0);
      for (const a of was) expect(a.bundle).toBe('gx');
      w.stepTo(MONTHS);
      expect(changes.map((c) => c.month)).toEqual([m]);
      const first = monthFirstDay(tAsOf, m);
      expect(commitsTo(w.ledger, 'u-x').filter((e) => e.day >= first)).toEqual([]);
      expect(w.events.filter((e) => e.kind === 'award' && e.month >= m)).toEqual([]);
      // Every waiting application lapsed at m, and its kind's new spell starts on m's first day.
      expect(waiting(changes[0].after)).toEqual([]);
      const { line } = fundOf(w.world);
      for (const a of was) {
        const li = lotRow(w.world.lots, a.lot);
        const k = li < 0 ? 0 : w.world.lots.k[li];
        expect(spellOf(line, a.lot, KIND_AFFORDABLE, k)).toBe(first - 1);
      }
      expect(waiting(line)).toEqual([]);
    }
  );

  it.each([1, 2, 3])('seed %i: opened again at m + 12, the lapsed lots apply again', (seed) => {
    const back = moneyTimeline(
      tinyIn,
      xDoc([
        [1, m - 1],
        [m + 12, null]
      ])
    );
    const { sys, joined } = spied();
    const w = worldOf(sys, ts, back, seed);
    w.stepTo(m - 1);
    const was = waiting(fundOf(w.world).line);
    expect(was.length).toBeGreaterThan(0);
    w.stepTo(m + 12);
    const again = joined.filter((j) => j.month === m + 12);
    expect(again.map((j) => j.lot).sort()).toEqual(was.map((a) => a.lot).sort());
    for (const j of again) expect(j.bundle).toBe('gx');
    // Nothing joined while the programme was off.
    expect(joined.filter((j) => j.month >= m && j.month < m + 12)).toEqual([]);
  });
});

describe("rule 18: a lapsed kind's new spell", () => {
  const m = 40;
  const back = moneyTimeline(
    tinyIn,
    xDoc([
      [1, m - 1],
      [m + 12, null]
    ])
  );

  it.each([1, 2, 3])('seed %i: starts on the first day of month m, on the same draws', (seed) => {
    const { sys, joined } = spied();
    const w = worldOf(sys, ts, back, seed);
    w.stepTo(m - 1);
    const was = waiting(fundOf(w.world).line);
    expect(was.length).toBeGreaterThan(0);
    w.stepTo(m + 12);
    const sh = seedHash(seed);
    const r = monthFirstDay(tAsOf, m) - 1;
    for (const a of was) {
      const li = lotRow(w.world.lots, a.lot);
      const k = li < 0 ? 0 : w.world.lots.k[li];
      const stream = streamOf(sh, lotEntity(ts, a.lot), k);
      const spell = { lot: a.lot, k, stream, r, existing: 0 };
      const c = kindClock(ts, back, m + 12, sh, spell, 'affordable');
      const j = joined.find((x) => x.lot === a.lot && x.month === m + 12);
      expect(j).toBeDefined();
      expect(c.day).not.toBeNull();
      expect(j!.applied).toBe(c.day);
      expect(j!.applied).toBeGreaterThanOrEqual(monthFirstDay(tAsOf, m + 12));
      // Its key comes from the new spell too.
      const key = lineKey(c.keyDay, ts.rank[a.lot], 'affordable');
      expect(j!.key).toBe(key);
    }
  });
});

describe('an arrival raised from month m', () => {
  const input = fundedMini();
  const s = staticsOf(input);
  const m = 36;
  const prog = grantOf('gx', 'u-x', 0.3, input.asOf, 2);
  const yearly: Inflow = { kind: 'yearly', from: input.asOf, to: null, dollarsPerYear: 4_000_000 };
  const raised: Inflow = { kind: 'once', day: monthFirstDay(input.asOf, m), dollars: 60_000_000 };
  const a = moneyTimeline(
    input,
    fundDoc(input.asOf, poolOf('u-x', [yearly]), [prog], [[1, null]], true)
  );
  const b = moneyTimeline(
    input,
    fundDoc(input.asOf, poolOf('u-x', [yearly, raised]), [prog], [[1, null]], true)
  );

  it('the two timelines have the same frame ids: arrivals are not money identity', () => {
    for (let k = 1; k <= MONEY_MONTHS; k++) expect(b.frameAt(k).id).toBe(a.frameAt(k).id);
    expect(b.frameAt(m).finance!.arrivals).not.toEqual(a.frameAt(m).finance!.arrivals);
  });

  it.each([1, 2, 3])(
    'seed %i: every event and ledger entry before month m is identical',
    (seed) => {
      const wa = worldOf(createFundingSystem(), s, a, seed);
      const wb = worldOf(createFundingSystem(), s, b, seed);
      wa.stepTo(MONTHS);
      wb.stepTo(MONTHS);
      const first = monthFirstDay(input.asOf, m);
      const before = (ev: MonthEvent[]) => ev.filter((e) => e.month < m);
      expect(before(wb.events).length).toBeGreaterThan(0);
      expect(before(wb.events)).toEqual(before(wa.events));
      const early = (l: LedgerEvent[]) => l.filter((e) => e.day < first);
      expect(early(wb.ledger)).toEqual(early(wa.ledger));
      // The raised arrival itself is the first difference.
      expect(wb.ledger).not.toEqual(wa.ledger);
      const ins = (l: LedgerEvent[]) => l.filter((e) => e.kind === 'in' && e.pool === 'u-x');
      expect(ins(wb.ledger).length).toBe(ins(wa.ledger).length + 1);
    }
  );
});

describe('rule 16 continued: ending the spent programme', () => {
  const m = 24;
  const one = 300027 * 10;
  const tiny: SimInput = {
    ...tinyQueue({ logOdds: Array(5).fill(-6), units: [10, 10, 10, 10, 10] }),
    finance: tinyStack({
      asOf: tAsOf,
      city: [{ kind: 'once', day: tAsOf, dollars: Math.round(one * 1.5) }],
      cityTo: monthLastDay(tAsOf, m - 1),
      slope: FAST_SLOPE
    })
  };
  const s = staticsOf(tiny);
  const t = oneMoneyTimeline(tiny, tiny.finance!);

  it.each([1, 2, 3])(
    'seed %i: the rest wait on the spent pool; the programme ends with no commit after it',
    (seed) => {
      const { sys, joined } = spied(false);
      const w = worldOf(sys, s, t, seed);
      w.stepTo(m - 1);
      const was = joined.filter((j) => j.month < m);
      expect(was.length).toBeGreaterThan(1);
      for (const a of was) expect(a.bundle).toBe('t-fed,t-state,t-city');
      // P2: the spent City pool is dropped, and federal and state alone leave part of the cost
      // uncovered, so every application after the first award waits
      const awarded = w.events.filter((e) => e.kind === 'award').length;
      expect(awarded).toBe(1);
      const waits = waiting(fundOf(w.world).line);
      expect(waits.length).toBeGreaterThan(0);
      expect(waits.length).toBeLessThanOrEqual(was.length - awarded);
      for (const a of waits) expect(a.bundle).toBe('t-fed,t-state,t-city');
      // the City once inflow pays the one award, with the federal and state shares
      expect(commitsTo(w.ledger, 't-city').length).toBe(1);
      expect(commitsTo(w.ledger, 't-fed').length).toBe(awarded);
      expect(commitsTo(w.ledger, 't-state').length).toBe(awarded);
      w.stepTo(MONTHS);
      expect(commitsTo(w.ledger, 't-city').filter((e) => e.day >= monthFirstDay(tAsOf, m))).toEqual(
        []
      );
    }
  );
});

describe('Review Focus 4: a resumed world under an edited timeline', () => {
  const M = 12;
  const tA = moneyTimeline(tinyIn, xDoc([[1, null]]));
  const tB = moneyTimeline(
    tinyIn,
    fundDoc(
      tAsOf,
      poolOf('u-y', [{ kind: 'yearly', from: tAsOf, to: null, dollarsPerYear: 1e12 }]),
      [grantOf('gy', 'u-y', 0.8, tAsOf)],
      [[1, null]]
    )
  );

  it.each([1, 2, 3])(
    'seed %i: gets rows for new pool ids and lapses applications naming unknown programmes',
    (seed) => {
      const { sys, joined, changes } = spied();
      const w = worldOf(sys, ts, tA, seed);
      w.stepTo(M);
      const was = waiting(fundOf(w.world).line);
      expect(was.length).toBeGreaterThan(0);
      for (const a of was) expect(a.bundle).toBe('gx');
      expect(fundOf(w.world).pools.id).not.toContain('u-y');
      w.resume(tB);
      w.stepTo(M + 1);
      // The edited timeline has no change at M + 1, but the world last stepped another frame.
      expect(tB.changes()).not.toContain(M + 1);
      expect(changes.map((c) => c.month)).toEqual([M + 1]);
      const { pools, line } = fundOf(w.world);
      expect(pools.id).toContain('u-y');
      expect(pools.id).toContain('u-x');
      expect(
        line.bundle.slice(0, line.n).filter((b, i) => line.gone[i] === 0 && b.includes('gx'))
      ).toEqual([]);
      for (const a of was) {
        const li = lotRow(w.world.lots, a.lot);
        const k = li < 0 ? 0 : w.world.lots.k[li];
        expect(spellOf(line, a.lot, KIND_AFFORDABLE, k)).toBe(monthFirstDay(tAsOf, M + 1) - 1);
      }
      w.stepTo(MONTHS);
      // Nothing is drawn on the programme the edited timeline lacks; what joins later names gy.
      expect(commitsTo(w.ledger, 'u-x').filter((e) => e.day > monthLastDay(tAsOf, M))).toEqual([]);
      for (const j of joined.filter((x) => x.month > M)) expect(j.bundle).toBe('gy');
    }
  );
});

describe('rule 5 in a stepped world: a programme opening at month m', () => {
  const input = fundedMini();
  const s = staticsOf(input);
  const m = 48;
  // The mini money with its affordable programmes never offered, and an affordable grant from m.
  const fin = miniFinance(input.asOf);
  const noAffordable: Finance = {
    ...fin,
    programmes: fin.programmes.map((g) =>
      g.reach === 'affordable' ? { ...g, from: input.asOf + 100_000 } : g
    )
  };
  const base = { ...input, finance: noAffordable };
  const t = moneyTimeline(
    base,
    fundDoc(
      input.asOf,
      poolOf('u-x', [{ kind: 'yearly', from: input.asOf, to: null, dollarsPerYear: 1e9 }]),
      [grantOf('gx', 'u-x', 0.6, input.asOf, 1)],
      [[m, null]],
      true
    )
  );

  it('seeds 1 to 12: lots whose affordable total passed earlier (spell spent) never apply, from m on', () => {
    let spentAll = 0;
    let fromM = 0;
    // seeds 7, 9 and 10 spend a spell before m on the option rows
    for (let seed = 1; seed <= 12; seed++) {
      const { sys, joined } = spied();
      const w = worldOf(sys, s, t, seed);
      w.stepTo(m - 1);
      const sh = seedHash(seed);
      // Free lots on attempt 0 whose affordable pass fell before m, with nothing on offer.
      const spent: number[] = [];
      for (let lot = 0; lot < s.parcelId.length; lot++) {
        if (lotRow(w.world.lots, lot) >= 0) continue;
        const stream = streamOf(sh, lotEntity(s, lot), 0);
        const existing = input.parcels.existingUnits[lot];
        const spell = { lot, k: 0, stream, r: s.asOf, existing };
        const c = kindClock(s, t, m - 1, sh, spell, 'affordable');
        // The pass is in a lot-month that began before m (a later one is read on frames to come).
        const began = s.asOf + 1 + Math.floor((c.T - 1) * MONTH_DAYS);
        if (c.T > 0 && c.day === null && began < monthFirstDay(s.asOf, m)) spent.push(lot);
      }
      w.stepTo(m + 24);
      const aff = joined.filter((j) => j.kind === KIND_AFFORDABLE);
      expect(aff.filter((j) => j.month < m)).toEqual([]);
      for (const j of aff) expect(spent).not.toContain(j.lot);
      spentAll += spent.length;
      fromM += aff.length;
    }
    // Not vacuous: spells were spent before m, and the programme drew applications from m on.
    expect(spentAll).toBeGreaterThan(0);
    expect(fromM).toBeGreaterThan(0);
  });
});

describe('an application whose lot-month began before a change of money', () => {
  const input = fundedMini();
  const s = staticsOf(input);
  const kinds = ['market', 'affordable'] as const;
  type Kind = (typeof kinds)[number];
  const code = (k: Kind) => (k === 'affordable' ? KIND_AFFORDABLE : KIND_MARKET);
  const kindName = (c: number): Kind => (c === KIND_AFFORDABLE ? 'affordable' : 'market');

  /** The attempt of free `lot` in `world`. */
  const attemptOf = (world: World, lot: number) => {
    const li = lotRow(world.lots, lot);
    return li < 0 ? 0 : world.lots.k[li];
  };
  /** The clock of `kind` on `lot`'s attempt `k` respelled from `ctx`'s first day (rule 18). */
  const respelled = (ctx: StepCtx, t: PolicyTimeline, lot: number, k: number, kind: Kind) => {
    const sh = seedHash(ctx.seed);
    const stream = streamOf(sh, lotEntity(s, lot), k);
    const existing = spellsOf(ctx, lot)[kind].existing;
    const spell = { lot, k, stream, r: ctx.firstDay - 1, existing };
    return kindClock(s, t, ctx.month, sh, spell, kind);
  };
  /** The row of `lot`'s `kind` among rows `from..n-1`, -1 when none. */
  const rowIn = (line: FundLine, from: number, lot: number, kind: number) => {
    for (let i = from; i < line.n; i++) if (line.lot[i] === lot && line.kind[i] === kind) return i;
    return -1;
  };

  it('random finances 1 to 120: it joins re-made, or lapses and applies again as policyChanged has it', () => {
    let stale = 0;
    let lapsed = 0;
    for (let seed = 1; seed <= 120; seed++) {
      const finance = randomFinance(seed);
      const t = oneMoneyTimeline({ ...input, finance }, finance);
      // The checks read the base timeline `t`: closing off, the world steps under it.
      const sys = createFundingSystem({ poolClosing: false });
      const apply = sys.apply;
      const changed = sys.policyChanged;
      /** Applications `apply` must join this month, as (lot, kind code, day, key day). */
      let expected: { month: number; lot: number; kind: number; day: Day; keyDay: Day }[] = [];
      sys.policyChanged = (ctx) => {
        const was = waiting(fundOf(ctx.world).line);
        changed(ctx);
        const { line } = fundOf(ctx.world);
        // Each kind that lapsed here and whose new spell's day is in this month.
        for (const a of was) {
          const li = lotRow(ctx.world.lots, a.lot);
          if (li >= 0 && ctx.world.lots.state[li] !== LOT_FREE) continue;
          const k = attemptOf(ctx.world, a.lot);
          if (spellOf(line, a.lot, a.kind, k) !== ctx.firstDay - 1) continue;
          const c = respelled(ctx, t, a.lot, k, kindName(a.kind));
          if (c.day === null || c.month !== ctx.month) continue;
          const keyDay = c.keyDay;
          expected.push({ month: ctx.month, lot: a.lot, kind: a.kind, day: c.day, keyDay });
        }
      };
      sys.apply = (ctx, lots) => {
        const sh = seedHash(ctx.seed);
        const { line } = fundOf(ctx.world);
        // The applications whose size and bundle come from a frame other in money than this one.
        const want: { lot: number; kind: Kind; spell: number }[] = [];
        for (const lot of lots) {
          const spells = spellsOf(ctx, lot);
          for (const kind of kinds) {
            if (waiting(line).some((a) => a.lot === lot && a.kind === code(kind))) continue;
            const c = kindClock(s, t, ctx.month, sh, spells[kind], kind);
            if (c.day === null || c.month !== ctx.month) continue;
            if (sameMoney(t.frameAt(c.viewMonth), ctx.frame, t)) continue;
            want.push({ lot, kind, spell: spells[kind].r });
          }
        }
        const from = line.n;
        apply(ctx, lots);
        const fm = frameMoney(t, ctx.frame);
        for (const e of expected.filter((x) => x.month === ctx.month)) {
          const i = rowIn(line, from, e.lot, e.kind);
          expect(i).toBeGreaterThanOrEqual(0);
          expect(line.applied[i]).toBe(e.day);
          expect(line.keyDay[i]).toBe(e.keyDay);
        }
        expected = expected.filter((x) => x.month > ctx.month);
        for (const w of want) {
          stale++;
          const k = attemptOf(ctx.world, w.lot);
          const i = rowIn(line, from, w.lot, code(w.kind));
          if (spellOf(line, w.lot, code(w.kind), k) !== ctx.firstDay - 1) {
            // Re-made: it joined under this month's frame.
            expect(i).toBeGreaterThanOrEqual(0);
            expect(line.viewMonth[i]).toBe(ctx.month);
            expect(fm.bundleIds(line.bundle[i])).not.toBeNull();
            continue;
          }
          // Lapsed: its new spell from the first day applies this month when its day is in it.
          lapsed++;
          const c = respelled(ctx, t, w.lot, k, w.kind);
          if (c.day === null || c.month !== ctx.month) {
            expect(i).toBe(-1);
            continue;
          }
          expect(i).toBeGreaterThanOrEqual(0);
          expect(line.applied[i]).toBe(c.day);
          expect(line.keyDay[i]).toBe(c.keyDay);
          expect(line.viewMonth[i]).toBe(c.viewMonth);
          expect(fm.bundleIds(line.bundle[i])).not.toBeNull();
        }
        // The month's new rows are in key order (rule 9).
        for (let i = from + 1; i < line.n; i++)
          expect(line.key[i]).toBeGreaterThan(line.key[i - 1]);
      };
      worldOf(sys, s, t, seed).stepTo(MONTHS);
      expect(expected).toEqual([]);
    }
    // Not vacuous: such applications occur and some lapse (one applying again in the same month
    // is rare here; the next test builds one).
    expect(stale).toBeGreaterThan(0);
    expect(lapsed).toBeGreaterThan(0);
  });

  it('a kind lapsed on joining applies again in the same month, as one lapsed in policyChanged', () => {
    // A hot tiny city (log-odds -4, slope 30) whose money is grant gA (share 0.99) through month
    // 2, then grant gB (share 0.98) from month 3: each spell passes in its first lot-month. A lot
    // freed in the middle of month 2 has its first lot-month straddle months 2 and 3.
    const c = 3;
    const q = tinyQueue({ logOdds: Array(5).fill(-4), units: [10, 10, 10, 10, 10] });
    const stack = tinyStack({ asOf: q.asOf, slope: 30 });
    const hot: SimInput = {
      ...q,
      finance: { ...stack, programmes: stack.programmes.map((g) => ({ ...g, from: q.asOf + 1e5 })) }
    };
    const hs = staticsOf(hot);
    const ample: Inflow[] = [{ kind: 'yearly', from: q.asOf, to: null, dollarsPerYear: 1e12 }];
    const docA = fundDoc(
      q.asOf,
      federalPoolOf('u-a', ample),
      [grantOf('gA', 'u-a', 0.99, q.asOf)],
      [[1, c - 1]]
    );
    const docB = fundDoc(
      q.asOf,
      federalPoolOf('u-b', ample),
      [grantOf('gB', 'u-b', 0.98, q.asOf)],
      [[c, null]]
    );
    const money = [...docA.kinds.money, ...docB.kinds.money];
    const t = moneyTimeline(hot, { schema: 4, kinds: { zoning: [], permitting: [], money } });
    const lot = 2;
    const other = 0;
    const tRoster = moneyTimeline(
      { ...hot, finance: { ...hot.finance!, rosterHomes: 10 } },
      { schema: 4, kinds: { zoning: [], permitting: [], money } }
    );
    const r = monthFirstDay(q.asOf, c - 1) + 15;
    const firstDay = monthFirstDay(q.asOf, c);

    /** A funded world whose `lot` is free since `r`, and month `c`'s context on it. */
    const setUp = (seed: number, tl: PolicyTimeline = t) => {
      const world = withFunding(createFundingSystem()).createWorld(hs, tl, seed, { event() {} });
      const li = ensureLot(world.lots, lot, hs.asOf);
      world.lots.r[li] = r;
      world.month = c - 1;
      const puts: [number, number][] = [];
      const ctx: StepCtx = {
        world,
        due: {
          take() {
            throw new Error('no take');
          },
          put: (e, m) => puts.push([e, m]),
          drop() {}
        },
        statics: hs,
        timeline: tl,
        frame: tl.frameAt(c),
        month: c,
        seed,
        out: { event() {} },
        firstDay,
        lastDay: monthLastDay(q.asOf, c),
        startProject() {
          throw new Error('no starts here');
        },
        displace() {
          throw new Error('no displacement here');
        },
        startAffordable() {
          throw new Error('not implemented: startAffordable');
        },
        release() {
          throw new Error('not implemented: release');
        }
      };
      return { world, ctx, puts };
    };

    let found = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const sh = seedHash(seed);
      const stream = streamOf(sh, lotEntity(hs, lot), 0);
      // Its gA application falls in month c on a lot-month that began in month c - 1.
      const c0 = kindClock(hs, t, c, sh, { lot, k: 0, stream, r, existing: 0 }, 'affordable');
      if (c0.day === null || c0.month !== c || c0.viewMonth !== c - 1) continue;
      // Its spell from month c's first day applies in month c too.
      const spell = { lot, k: 0, stream, r: firstDay - 1, existing: 0 };
      const again = kindClock(hs, t, c, sh, spell, 'affordable');
      if (again.day === null || again.month !== c) continue;
      found++;
      const want = {
        applied: again.day,
        key: lineKey(again.keyDay, hs.rank[lot], 'affordable'),
        bundle: 'gB',
        viewMonth: c
      };
      const rowOf = (line: FundLine) => {
        let i = line.n - 1;
        while (i >= 0 && !(line.gone[i] === 0 && line.lot[i] === lot)) i--;
        const { applied, key, bundle, viewMonth } = line;
        return i < 0
          ? null
          : {
              applied: applied[i],
              key: key[i],
              bundle: bundle[i],
              viewMonth: viewMonth[i]
            };
      };

      // On joining: the gA application lapses as it joins, and gB's joins in its place.
      const a = setUp(seed);
      applyLots(a.ctx, Int32Array.of(lot));
      const lineA = fundOf(a.world).line;
      expect(waiting(lineA).length).toBe(1);
      expect(rowOf(lineA)).toEqual(want);
      expect(spellOf(lineA, lot, KIND_AFFORDABLE, 0)).toBe(firstDay - 1);

      // In policyChanged: the same application, waiting from month c - 1, lapses at month c; the
      // lot is planned for month c and its apply there joins the same application.
      const b = setUp(seed);
      const lineB = fundOf(b.world).line;
      joinLine(lineB, c - 1, [
        {
          lot,
          kind: KIND_AFFORDABLE,
          applied: c0.day,
          keyDay: c0.keyDay,
          key: lineKey(c0.keyDay, hs.rank[lot], 'affordable'),
          bundle: 'gA',
          f: c0.f,
          btype: c0.btype,
          cstep: c0.cstep,
          price: c0.price,
          units: c0.units,
          stories: c0.stories,
          level: c0.level,
          viewMonth: c - 1
        }
      ]);
      lineB.appliedThrough = c - 1;
      policyChanged(b.ctx);
      expect(waiting(lineB)).toEqual([]);
      expect(b.puts).toEqual([[lot, c]]);
      applyLots(b.ctx, Int32Array.of(lot));
      expect(rowOf(lineB)).toEqual(want);

      // Turned away after that respell (review I1, ruling 19): with the roster held full by
      // another lot's row, the gB application the respell gave is turned away; its kind's spell
      // moves to the next month's first day, so it is planned for a later month, not lost.
      const d = setUp(seed, tRoster);
      const lineD = fundOf(d.world).line;
      joinLine(lineD, c - 1, [
        {
          lot: other,
          kind: KIND_AFFORDABLE,
          applied: firstDay - 2,
          keyDay: firstDay - 2,
          key: lineKey(firstDay - 2, hs.rank[other], 'affordable'),
          bundle: 'gB',
          f: c0.f,
          btype: c0.btype,
          cstep: c0.cstep,
          price: c0.price,
          units: 10,
          stories: c0.stories,
          level: c0.level,
          viewMonth: c
        }
      ]);
      applyLots(d.ctx, Int32Array.of(lot));
      expect(rowOf(lineD)).toBeNull();
      expect(spellOf(lineD, lot, KIND_AFFORDABLE, 0)).toBe(monthLastDay(q.asOf, c));
      expect(planLotMonth(d.ctx, lot)).toBeGreaterThan(c);
    }
    expect(found).toBeGreaterThan(0);
  });
});

describe('serve finds only applications the frame offers', () => {
  const input = fundedMini();
  const s = staticsOf(input);
  const t = oneMoneyTimeline(input, miniFinance(input.asOf));

  it.each([true, false])(
    'grouped %s: a waiting row naming a programme the frame does not offer throws',
    (grouped) => {
      const world = withFunding(createFundingSystem()).createWorld(s, t, 1, { event() {} });
      const lot = 5;
      joinLine(fundOf(world).line, 1, [
        {
          lot,
          kind: KIND_AFFORDABLE,
          applied: s.asOf + 1,
          keyDay: s.asOf + 1,
          key: lineKey(s.asOf + 1, s.rank[lot], 'affordable'),
          bundle: 'no-such-programme',
          f: 0,
          btype: 0,
          cstep: 0,
          price: '',
          units: 5,
          stories: 4,
          level: 1,
          viewMonth: 1
        }
      ]);
      const ctx: StepCtx = {
        world,
        due: {
          take() {
            throw new Error('no take');
          },
          put() {},
          drop() {}
        },
        statics: s,
        timeline: t,
        frame: t.frameAt(2),
        month: 2,
        seed: 1,
        out: { event() {} },
        firstDay: monthFirstDay(s.asOf, 2),
        lastDay: monthLastDay(s.asOf, 2),
        startProject() {
          throw new Error('no starts here');
        },
        displace() {
          throw new Error('no displacement here');
        },
        startAffordable() {
          throw new Error('not implemented: startAffordable');
        },
        release() {
          throw new Error('not implemented: release');
        }
      };
      expect(() => serveLine(ctx, { grouped })).toThrow(/does not offer/);
    }
  );
});
