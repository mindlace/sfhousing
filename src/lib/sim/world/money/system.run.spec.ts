// The money system over whole runs on the mini city: a timeline the money track compiles from an
// input with rounds (`moneyCtx`: the money fixture's finance, `miniRoundsModel`, setting
// 'today-holds', the affordable model `WIDE`), stepped under `withMoney(createMoneySystem())`.
// Every number is a test value (tier 4), never a dataset figure.
import { describe, expect, it } from 'vitest';
import { isCityTier, projectDollars } from '$lib/sim/finance/instruments';
import { MARKET_TERMS, resolveTerms } from '$lib/sim/finance/terms';
import type { Policy, SimPolicy4 } from '$lib/timeline/policy4';
import type { Day } from '$lib/timelapse/time';
import { STAGE_ORDER, type Instrument, type Pool, type Programme } from '$lib/timelapse/types';
import { isoOf } from '../dates';
import { miniFunding } from '../fixtures/mini-market';
import { MINI_PROJECTS } from '../fixtures/mini-projects';
import { miniAffordable, miniFinance } from '../fixtures/money-mini';
import type { SimInput } from '../input/types';
import { monthFirstDay } from '../months';
import { waitsForMoney } from '../pipeline';
import type { CompileCtx } from '../policy/compile';
import type { PolicyTimeline } from '../policy/frame';
import {
  baselinePolicy,
  fundPolicy,
  miniDoc,
  off,
  span,
  type Months
} from '../policy/test/fixtures';
import { fundedPerYear } from '../rules/city';
import { staticsOf } from '../statics';
import { FakeMoney } from '../test/money';
import { Recorder, runWorld } from '../test/run';
import {
  BACKING_CITY,
  BACKING_OWN,
  END_ALIVE,
  FIN_BUILDING,
  FIN_NONE,
  ORIGIN_PIPELINE,
  ORIGIN_SIM,
  type Due,
  type LedgerEvent,
  type MoneySystem,
  type StepCtx,
  type World
} from '../types';
import { withMoney } from '../world';
import { closingOf, heldOf, offeredOf, priceRow } from './price';
import { createMoneySystem } from './system';
import { CALL, JULY, WIDE } from './test/city';
import { MoneyRecorder, moneyCtx, moneyRun, moneyTimeline } from './test/system';

type Finance = NonNullable<SimInput['finance']>;
type Ev = Recorder['events'][number];

const STAGES = STAGE_ORDER.length;
const PERMIT_ISSUED = STAGE_ORDER.indexOf('permitIssued');
const CONSTRUCTION = STAGE_ORDER.indexOf('construction');

const CTX = moneyCtx();
const ASOF = CTX.input.asOf;
const FIN = CTX.input.finance!;
const ROUNDS = FIN.rounds!;
/** The pools whose rounds close (the bond and credit rounds): 'federal-tax-credits'. */
const CLOSING = new Set(ROUNDS.programmes.filter((p) => p.closes).map((p) => p.pool));
/** The State-kind pools. */
const STATE = new Set(FIN.pools.filter((p) => p.kind === 'state').map((p) => p.id));
/** The City-tier pools: 'city-general' and 'city-bond'. */
const CITY = new Set(FIN.pools.filter((p) => isCityTier(p.kind)).map((p) => p.id));
/** The closing pool's programme (its one grant in the fixture). */
const FED_PROG = 'federal-tax-credits-grant';
/** The days before a closing round by which a row must be ready and committed. */
const LEAD = ROUNDS.programmes.find((p) => p.closes)!.leadDays;

const BASE = moneyTimeline(miniDoc(), CTX);

/**
 * `CTX` whose calibration lists the money fixture's pools and programmes as its baseline funding:
 * a policy's scale entries name baseline pools, and the compile's reconcile drops an entry whose
 * pool the calibration's `baselineFunding` lacks (the mini calibration has none).
 */
const SCALED: CompileCtx = {
  ...CTX,
  input: {
    ...CTX.input,
    calibration: {
      ...CTX.input.calibration,
      baselineFunding: {
        ...miniFunding(),
        pools: structuredClone(FIN.pools),
        programmes: structuredClone(FIN.programmes)
      }
    }
  }
};

/** `p` with its spans laid on the mini input's months (the fixtures' AS_OF is another date). */
function onMini(p: Policy, months: Months = [[1, null]]): Policy {
  const what = p.spans[0].what;
  return { ...p, spans: months.map(([a, b]) => span(ASOF, a, b, what)) };
}

/** Each row's events in the order sent. */
function byRow(rec: Recorder): Map<number, Ev[]> {
  const out = new Map<number, Ev[]>();
  for (const e of rec.events) {
    const list = out.get(e.row) ?? [];
    list.push(e);
    out.set(e.row, list);
  }
  return out;
}

/** The events of `events` matching `steps` in that order (earliest match each), or null. */
function inOrder(events: Ev[], steps: ((e: Ev) => boolean)[]): Ev[] | null {
  const out: Ev[] = [];
  let i = 0;
  for (const step of steps) {
    while (i < events.length && !step(events[i])) i++;
    if (i === events.length) return null;
    out.push(events[i++]);
  }
  return out;
}

const isRound = (e: Ev): e is Extract<Ev, { kind: 'round' }> => e.kind === 'round';
const isEnter = (e: Ev, stage: string) => e.kind === 'enter' && e.stage === stage;

/**
 * The index of the first run of the ledger, at or after `from`, of `kinds` repeated (each a whole
 * repeat, on `day`, on a pool `pools` holds, of one programme and one dollars per repeat) whose
 * dollars sum to `total`; -1 when none.
 */
function runOf(
  ledger: LedgerEvent[],
  from: number,
  day: Day,
  kinds: LedgerEvent['kind'][],
  pools: Set<string>,
  total: number
): number {
  for (let i = from; i < ledger.length; i++) {
    let sum = 0;
    for (let j = i; j + kinds.length <= ledger.length; j += kinds.length) {
      const group = ledger.slice(j, j + kinds.length);
      const ok = group.every(
        (e, k) =>
          e.kind === kinds[k] &&
          e.day === day &&
          pools.has(e.pool) &&
          e.programme === group[0].programme &&
          e.dollars === group[0].dollars
      );
      if (!ok) break;
      sum += group[0].dollars;
      if (sum === total) return i;
    }
  }
  return -1;
}

/** The first ledger index at or after `from` matching `pred`; -1 when none. */
function indexOf(ledger: LedgerEvent[], from: number, pred: (e: LedgerEvent) => boolean): number {
  for (let i = Math.max(0, from); i < ledger.length; i++) if (pred(ledger[i])) return i;
  return -1;
}

describe('a City-backed project end to end', () => {
  // Setting 'today-holds' (the fixture's default) at its multiples of 1: the closing pool's odds
  // of 3 in 4 lose a first bond round on some seed and win a later one.
  it('a City-backed project end to end', () => {
    const closingDays = WIDE.closingDays.days;
    let found: {
      seed: number;
      row: number;
      world: World;
      ledger: LedgerEvent[];
      hit: Ev[];
    } | null = null;
    for (let seed = 1; seed <= 200 && found === null; seed++) {
      const { world, rec, ledger } = moneyRun(CTX, BASE, seed, CTX.windowMonths);
      const p = world.projects;
      for (const [row, events] of byRow(rec)) {
        if (p.origin[row] !== ORIGIN_SIM || p.backing[row] !== BACKING_CITY) continue;
        const hit = inOrder(events, [
          (e) => e.kind === 'start' && isoOf(e.day).slice(5) === '07-01',
          (e) => e.kind === 'ready',
          (e) => isRound(e) && STATE.has(e.pool) && e.won,
          (e) => e.kind === 'committed',
          (e) => isRound(e) && CLOSING.has(e.pool) && !e.won,
          (e) => isRound(e) && CLOSING.has(e.pool) && e.won,
          (e) => e.kind === 'award',
          (e) =>
            isEnter(e, 'construction') &&
            e.day >= p.closing[row] &&
            closingDays.includes(p.closing[row] - p.awarded[row]),
          (e) => e.kind === 'end' && e.how === 'complete'
        ]);
        if (hit) {
          found = { seed, row, world, ledger, hit };
          break;
        }
      }
    }
    expect(found).not.toBeNull();
    const { row, world, ledger, hit } = found!;
    const [start, , state, committed, , , award, built] = hit;
    expect(award.day).toBe(world.projects.awarded[row]);

    // The start day: its predevelopment loan, a commit and a spend per City pool.
    const units = world.projects.units[row];
    const predev = projectDollars(WIDE.predevelopmentPerHome.dollars, units);
    const a = runOf(ledger, 0, start.day, ['commit', 'spend'], CITY, predev);
    expect(a).toBeGreaterThanOrEqual(0);
    // The State award's commit on its round day.
    const b = indexOf(
      ledger,
      a + 1,
      (e) => e.kind === 'commit' && e.day === state.day && STATE.has(e.pool)
    );
    expect(b).toBeGreaterThan(a);
    // The City's commits on the committed day, summing to the dollars committed.
    const dollars = (committed as Extract<Ev, { kind: 'committed' }>).dollars;
    expect(dollars).toBeGreaterThan(0);
    const c = runOf(ledger, b + 1, committed.day, ['commit'], CITY, dollars);
    expect(c).toBeGreaterThan(b);
    // The spends on the construction day: the City's and the closing pool's.
    const d = indexOf(
      ledger,
      c + 1,
      (e) => e.kind === 'spend' && e.day === built.day && CLOSING.has(e.pool)
    );
    expect(d).toBeGreaterThan(c);
    expect(ledger.some((e) => e.kind === 'spend' && e.day === built.day && CITY.has(e.pool))).toBe(
      true
    );
    const days = [start.day, state.day, committed.day, built.day];
    expect([...days].sort((x, y) => x - y)).toEqual(days);
  });
});

/** The money fixture with the closing pool's programme's instrument replaced by `instrument`. */
function withClosingInstrument(instrument: Instrument): Finance {
  const f = miniFinance(ASOF);
  return {
    ...f,
    // A guarantee is priced with a rate cut, which the market terms leave unsourced.
    terms: resolveTerms(MARKET_TERMS, { guaranteeRateCut: 0.01 }),
    programmes: f.programmes.map((g) => (g.id === FED_PROG ? { ...g, instrument } : g))
  };
}

/**
 * The money system with a look before each month: for every closing round of the month and every
 * affordable row, the dollars of its application's ask, priced as `holdRounds` prices it (the
 * closing programmes, those it holds, those the round's paying pool and its riders offer), keyed
 * `row:day`. The State rounds never share a month with the closing ones in the fixture (June and
 * November against March and September), and the site call is in July, so what the row holds at
 * the month's start is what the closing round prices.
 */
function askingSystem(pick: (part: { lent: number; reserve: number }) => number): {
  system: MoneySystem;
  asks: Map<string, number>;
} {
  const inner = createMoneySystem();
  const asks = new Map<string, number>();
  const system: MoneySystem = {
    ...inner,
    month(ctx: StepCtx) {
      const fin = ctx.frame.finance;
      const p = ctx.world.projects;
      for (const r of fin?.rounds ?? []) {
        if (!r.closes) continue;
        for (let row = 0; row < p.n; row++) {
          if (p.kind[row] !== 1) continue;
          const set = new Set([
            ...closingOf(fin!),
            ...heldOf(ctx, row),
            ...offeredOf(fin!, r.pays)
          ]);
          for (const rider of r.riders) for (const g of offeredOf(fin!, rider.pool)) set.add(g);
          const sorted = [...set].sort((x, y) => x - y);
          const g = fin!.programmes.findIndex((x) => x.id === FED_PROG);
          const part = priceRow(ctx, row, sorted).parts.find((x) => x.programme === g)!;
          asks.set(`${row}:${r.day}`, pick(part));
        }
      }
      inner.month(ctx);
    }
  };
  return { system, asks };
}

describe('a round programme that lends or guarantees', () => {
  const cases: [string, Instrument, (part: { lent: number; reserve: number }) => number][] = [
    [
      'a round programme that lends',
      { kind: 'loan', costShare: 0.3, rate: 0.04, requiredReturn: null },
      (part) => part.lent
    ],
    [
      'a round programme that guarantees',
      { kind: 'guarantee', costShare: 0.5, reserve: 0.1 },
      (part) => part.reserve
    ]
  ];
  for (const [name, instrument, pick] of cases) {
    it(name, () => {
      const ctx = moneyCtx({ finance: withClosingInstrument(instrument) });
      const tl = moneyTimeline(miniDoc(), ctx);
      const loan = instrument.kind === 'loan';
      let checked = 0;
      for (let seed = 1; seed <= 5; seed++) {
        const { system, asks } = askingSystem(pick);
        const { world, rec, ledger } = moneyRun(ctx, tl, seed, ctx.windowMonths, { system });
        const p = world.projects;
        for (const [row, events] of byRow(rec)) {
          const hit = inOrder(events, [
            (e) => e.kind === 'award',
            (e) => isEnter(e, 'construction'),
            (e) => e.kind === 'end' && e.how === 'complete'
          ]);
          if (!hit || p.origin[row] === ORIGIN_PIPELINE) continue;
          const [award, built, done] = hit;
          const ask = asks.get(`${row}:${award.day}`)!;
          expect(ask).toBeGreaterThan(0);
          const own = (e: LedgerEvent, kind: LedgerEvent['kind'], day: Day) =>
            e.kind === kind && e.day === day && e.programme === FED_PROG && e.dollars === ask;
          // The award books the ask on the round's day.
          expect(ledger.some((e) => own(e, 'commit', award.day))).toBe(true);
          if (loan) {
            expect(p.lent[row]).toBeGreaterThanOrEqual(ask);
            expect(ledger.some((e) => own(e, 'spend', built.day))).toBe(true);
            expect(ledger.some((e) => own(e, 'repay', done.day))).toBe(true);
          } else {
            expect(ledger.some((e) => own(e, 'release', done.day))).toBe(true);
            expect(ledger.some((e) => own(e, 'spend', built.day))).toBe(false);
          }
          checked++;
        }
      }
      expect(checked).toBeGreaterThan(0);
    });
  }
});

describe('a sponsor own project end to end', () => {
  it('a sponsor own project end to end takes no City money', () => {
    let found: { row: number; world: World; ledger: LedgerEvent[]; rec: Recorder } | null = null;
    for (let seed = 1; seed <= 200 && found === null; seed++) {
      const { world, rec, ledger } = moneyRun(CTX, BASE, seed, CTX.windowMonths);
      const p = world.projects;
      for (const [row, events] of byRow(rec)) {
        if (p.backing[row] !== BACKING_OWN || p.origin[row] !== ORIGIN_SIM) continue;
        const hit = inOrder(events, [
          (e) => e.kind === 'start',
          (e) => e.kind === 'ready',
          (e) => isRound(e) && CLOSING.has(e.pool) && e.won,
          (e) => isEnter(e, 'construction'),
          (e) => e.kind === 'end' && e.how === 'complete'
        ]);
        if (hit) {
          found = { row, world, ledger, rec };
          break;
        }
      }
    }
    expect(found).not.toBeNull();
    const { row, world, ledger, rec } = found!;
    const p = world.projects;
    expect(rec.events.some((e) => e.row === row && e.kind === 'committed')).toBe(false);
    expect(p.held[row]).toBe(0);
    expect(p.paid[row]).toBe(0);
    const programmes = p.programmes[row].split(',').filter((id) => id !== '');
    expect(programmes.length).toBeGreaterThan(0);
    const poolOf = new Map(FIN.programmes.map((g) => [g.id, g.pool]));
    for (const id of programmes) expect(CITY.has(poolOf.get(id)!)).toBe(false);
    expect(ledger.some((e) => CITY.has(e.pool) && programmes.includes(e.programme ?? ''))).toBe(
      false
    );
  });
});

/** The days of the closing rounds of `tl`'s frames through `months`, each with its lead. */
function closingRounds(tl: PolicyTimeline, months: number): { day: Day; leadDays: number }[] {
  const out: { day: Day; leadDays: number }[] = [];
  for (let m = 1; m <= months; m++) {
    for (const r of tl.frameAt(m).finance?.rounds ?? []) {
      if (r.closes) out.push({ day: r.day, leadDays: r.leadDays });
    }
  }
  return out;
}

describe('commitment and the bond rounds', () => {
  it('a recorded row loaded committed applies at the first bond round past its lead', () => {
    const id = MINI_PROJECTS.permitFiled;
    const ctx = moneyCtx({
      projects: { [id]: { affordable: { ...miniAffordable()[0] } } }
    });
    const tl = moneyTimeline(miniDoc(), ctx);
    const first = closingRounds(tl, ctx.windowMonths).find((r) => r.day >= ASOF + r.leadDays)!;
    expect(first).toBeDefined();
    const statics = staticsOf(ctx.input);
    for (const seed of [1, 2, 3]) {
      const { world, rec } = moneyRun(ctx, tl, seed, ctx.windowMonths);
      const p = world.projects;
      let row = -1;
      for (let r = 0; r < p.n; r++) {
        if (p.origin[r] === ORIGIN_PIPELINE && statics.projects[p.src[r]].id === id) row = r;
      }
      expect(row).toBeGreaterThanOrEqual(0);
      expect(p.ready[row]).toBe(ASOF);
      expect(p.committedOn[row]).toBe(ASOF);
      const mine = rec.events.filter((e) => e.row === row);
      expect(mine.some((e) => e.kind === 'committed')).toBe(false);
      const round = mine.find((e) => isRound(e) && CLOSING.has(e.pool));
      expect(round?.day).toBe(first.day);
    }
  });

  it('a row the City commits applies to no bond round less than its lead after the commitment', () => {
    let checked = 0;
    for (const seed of [1, 2, 3, 4, 5]) {
      const { world, rec } = moneyRun(CTX, BASE, seed, CTX.windowMonths);
      const p = world.projects;
      for (const [row, events] of byRow(rec)) {
        if (p.backing[row] !== BACKING_CITY) continue;
        const committed = events.find((e) => e.kind === 'committed');
        if (!committed) continue;
        for (const e of events) {
          if (!isRound(e) || !CLOSING.has(e.pool)) continue;
          expect(e.day - committed.day).toBeGreaterThanOrEqual(LEAD);
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(0);
  });
});

describe('release', () => {
  // With the recorded award the mini fixture carries (bondAward 20,000): its closing is clamped
  // to the dataset date, so it is released on month 1's first day (pre-flight F6).
  it('no time is drawn at permitIssued', () => {
    const id = MINI_PROJECTS.permitIssued;
    const ctx = moneyCtx({ projects: { [id]: { affordable: { ...miniAffordable()[1] } } } });
    const tl = moneyTimeline(miniDoc(), ctx);
    const statics = staticsOf(ctx.input);
    let checked = 0;
    let firstDay = 0;
    for (const seed of [1, 2, 3, 4, 5]) {
      const { world, rec } = moneyRun(ctx, tl, seed, ctx.windowMonths);
      const p = world.projects;
      for (const e of rec.events) {
        if (e.month < 1 || !isEnter(e, 'construction') || p.kind[e.row] !== 1) continue;
        const issued = p.entered[e.row * STAGES + PERMIT_ISSUED];
        const release = Math.max(p.closing[e.row], issued, monthFirstDay(ASOF, e.month));
        expect(p.entered[e.row * STAGES + CONSTRUCTION]).toBe(release);
        expect(e.day).toBe(release);
        checked++;
        const recorded = p.origin[e.row] === ORIGIN_PIPELINE;
        if (recorded && statics.projects[p.src[e.row]].id === id) {
          expect(p.closing[e.row]).toBe(ASOF);
          expect(e.day).toBe(monthFirstDay(ASOF, 1));
          firstDay++;
        }
      }
    }
    expect(checked).toBeGreaterThan(5);
    expect(firstDay).toBe(5);
  });
});

describe('a policy that switches every source off', () => {
  it('a policy that switches every source off', () => {
    const entries = FIN.pools.map((pool) => ({ pool: pool.id, from: ASOF, scale: 0 }));
    const doc = miniDoc(onMini(baselinePolicy('none', entries)));
    const tl = moneyTimeline(doc, SCALED);
    for (const pool of tl.frameAt(1).finance!.scale!) expect(pool).toBe(0);
    let waiting = 0;
    for (const seed of [1, 2, 3]) {
      const { world, rec } = moneyRun(SCALED, tl, seed, SCALED.windowMonths);
      expect(rec.events.some((e) => e.kind === 'committed' || e.kind === 'award')).toBe(false);
      const p = world.projects;
      for (let row = 0; row < p.n; row++) {
        if (p.kind[row] !== 1 || p.endKind[row] !== END_ALIVE) continue;
        if (p.stage[row] === PERMIT_ISSUED) waiting++;
      }
    }
    expect(waiting).toBeGreaterThan(0);
  });
});

describe('the same run again', () => {
  it('a world cloned at any month steps identically', () => {
    const W = 60;
    const ctx = moneyCtx({ months: W });
    const tl = moneyTimeline(miniDoc(), ctx);
    const statics = staticsOf(ctx.input);
    const seed = 1;
    const m = withMoney(createMoneySystem());
    const rec = new Recorder();
    const world = m.createWorld(statics, tl, seed, rec);
    const due = m.planDue(world, statics, tl, seed, W);
    const after: World[] = [];
    for (let k = 1; k <= W; k++) {
      rec.month = k;
      m.step(world, due, statics, tl, seed, rec);
      after[k] = structuredClone(world);
    }
    // the clones cross a row waiting at its permit with City dollars held
    const heldAtPermit = (w: World) => {
      const p = w.projects;
      for (let row = 0; row < p.n; row++)
        if (p.backing[row] === BACKING_CITY && waitsForMoney(w, row) && p.held[row] > 0)
          return true;
      return false;
    };
    expect(after.slice(1, W).some(heldAtPermit)).toBe(true);
    for (let k = 1; k < W; k++) {
      const clone = structuredClone(after[k]);
      const fresh = withMoney(createMoneySystem());
      const again = new Recorder();
      const plan = fresh.planDue(clone, statics, tl, seed, W);
      for (let j = k + 1; j <= W; j++) {
        again.month = j;
        fresh.step(clone, plan, statics, tl, seed, again);
      }
      expect(again.events).toEqual(rec.events.filter((e) => e.month > k));
      expect(clone).toEqual(world);
    }
  });

  it('the same seed, document and dataset give the same events twice', () => {
    const a = moneyRun(CTX, BASE, 7, CTX.windowMonths);
    const b = moneyRun(CTX, moneyTimeline(miniDoc(), moneyCtx()), 7, CTX.windowMonths);
    expect(a.rec.events.length).toBeGreaterThan(0);
    expect(b.rec.events).toEqual(a.rec.events);
    expect(a.ledger.length).toBeGreaterThan(0);
    expect(b.ledger).toEqual(a.ledger);
  });
});

/** A City pool a policy adds, and its grant: test values. */
function addedCity(): { pool: Pool; programme: Programme } {
  const pool: Pool = {
    id: 'u-city',
    kind: 'generalRevenue',
    label: 'Added City pool',
    inflows: [{ kind: 'yearly', from: ASOF, to: null, dollarsPerYear: 20_000_000 }],
    debt: null,
    leverage: 1
  };
  const programme: Programme = {
    id: 'u-city-grant',
    label: 'Added City grant',
    pool: 'u-city',
    reach: 'affordable',
    instrument: { kind: 'grant', share: 0.2 },
    from: ASOF,
    to: null,
    minHomes: 0,
    tiers: { veryLow: 0.3, low: 0.4, moderate: 0.2, aboveModerate: 0.1 }
  };
  return { pool, programme };
}

/**
 * A run of `doc` through `month` whose due list logs each `put` and `drop` of a lot (entity 0 or
 * more) in `month`'s step, and counts those sent before `moneyIn` (the frame change's replan).
 */
function lotLog(
  doc: SimPolicy4,
  ctx: CompileCtx,
  seed: number,
  month: number
): { log: string[]; replanned: number; tl: PolicyTimeline } {
  const tl = moneyTimeline(doc, ctx);
  const statics = staticsOf(ctx.input);
  const log: string[] = [];
  let logging = false;
  let beforeMoney = false;
  let replanned = 0;
  const inner = createMoneySystem();
  const system: MoneySystem = {
    ...inner,
    moneyIn(c) {
      beforeMoney = false;
      inner.moneyIn(c);
    }
  };
  const m = withMoney(system);
  const note = (entry: string, entity: number) => {
    if (!logging || entity < 0) return;
    log.push(entry);
    if (beforeMoney) replanned++;
  };
  const rec = new Recorder();
  const world = m.createWorld(statics, tl, seed, rec);
  const planned = m.planDue(world, statics, tl, seed, month);
  const due: Due = {
    take: (k) => planned.take(k),
    put(entity, k) {
      note(`put ${entity} ${k}`, entity);
      planned.put(entity, k);
    },
    drop(entity) {
      note(`drop ${entity}`, entity);
      planned.drop(entity);
    }
  };
  for (let k = 1; k <= month; k++) {
    logging = k === month;
    beforeMoney = logging;
    rec.month = k;
    m.step(world, due, statics, tl, seed, rec);
  }
  return { log, replanned, tl };
}

describe('money and the plan', () => {
  // Month K (3, mid December 2026 to mid January 2027) holds no 1 July: the City's site call buys
  // free lots in the month holding it, each purchase dropping a due entry for a reason other than
  // a replan (pre-flight F7). On seeds 1 to 10 some month-3 steps put or drop lots of their own
  // (the base log is not empty), so the comparison is not of two empty logs.
  const K = 3;

  it('a change in money replans no free lot', () => {
    const { pool, programme } = addedCity();
    const added = onMini(fundPolicy('more', pool.id, pool, [programme]), [[K, null]]);
    let logged = 0;
    // JULY is the first 1 July after the dataset date, in month CALL.
    expect(K).toBeLessThan(CALL);
    for (let seed = 1; seed <= 10; seed++) {
      const base = lotLog(miniDoc(), CTX, seed, K);
      const more = lotLog(miniDoc(added), CTX, seed, K);
      expect(more.tl.frameAt(K).id).not.toBe(more.tl.frameAt(K - 1).id);
      expect(more.tl.frameAt(K).finance!.pools.some((d) => d.id === pool.id)).toBe(true);
      expect(more.replanned).toBe(0);
      expect(more.log).toEqual(base.log);
      logged += base.log.length;
    }
    expect(logged).toBeGreaterThan(0);
  });

  it('doubling a City source doubles fundedPerYear, not four times', () => {
    const entries = ['city-general', 'city-bond'].map((pool) => ({ pool, from: ASOF, scale: 2 }));
    const doubled = moneyTimeline(miniDoc(onMini(baselinePolicy('double', entries))), SCALED);
    const none = moneyTimeline(miniDoc(), SCALED);
    const twice = fundedPerYear(doubled.frameAt(CALL).finance!, JULY, 150_000, 6);
    const once = fundedPerYear(none.frameAt(CALL).finance!, JULY, 150_000, 6);
    expect(once).toBeGreaterThan(0);
    expect(twice / once).toBeCloseTo(2, 9);
  });
});

describe('no finance', () => {
  it('no finance calls no hook and releases nothing', () => {
    const { finance: _finance, ...rest } = CTX.input;
    void _finance;
    const ctx: CompileCtx = { ...CTX, input: rest };
    const tl = moneyTimeline(miniDoc(), ctx);
    for (let k = 1; k <= ctx.windowMonths; k++) expect(tl.frameAt(k).finance).toBeNull();
    const statics = staticsOf(ctx.input);
    const fake = new FakeMoney();
    const m = withMoney(fake);
    const rec = new MoneyRecorder();
    const world = runWorld(statics, tl, 1, ctx.windowMonths, rec, {
      create: m.createWorld,
      step: m.step,
      plan: m.planDue
    });
    expect(fake.log).toEqual([]);
    expect(rec.booked).toEqual([]);
    const plain = new Recorder();
    const other = runWorld(statics, tl, 1, ctx.windowMonths, plain);
    expect(rec.events).toEqual(plain.events);
    expect(world).toEqual(other);
    // Nothing is released: no row holds money, so none enters construction by an award.
    expect(rec.events.some((e) => e.kind === 'award' || e.kind === 'round')).toBe(false);
    expect(world.projects.fin.every((f) => f !== FIN_BUILDING)).toBe(true);
  });
});

/** `ctx` whose finance has no `rounds` and no `roundSetting`: a dataset from before rounds. */
function withoutRounds(ctx: CompileCtx): CompileCtx {
  const finance: Finance = { ...ctx.input.finance! };
  delete finance.rounds;
  delete finance.roundSetting;
  return { ...ctx, input: { ...ctx.input, finance } };
}

describe('finance with no rounds', () => {
  it('finance with no rounds runs with no public money', () => {
    const id = MINI_PROJECTS.permitIssued;
    const ctx = withoutRounds(
      moneyCtx({ projects: { [id]: { affordable: { ...miniAffordable()[1] } } } })
    );
    const tl = moneyTimeline(miniDoc(), ctx);
    for (let k = 1; k <= ctx.windowMonths; k++) expect(tl.frameAt(k).finance).toBeNull();
    const statics = staticsOf(ctx.input);
    const { world, rec, ledger } = moneyRun(ctx, tl, 1, ctx.windowMonths);
    const plain = new Recorder();
    const other = runWorld(statics, tl, 1, ctx.windowMonths, plain);
    expect(rec.events).toEqual(plain.events);
    expect(ledger).toEqual([]);
    const p = world.projects;
    let row = -1;
    for (let r = 0; r < p.n; r++) {
      if (p.origin[r] === ORIGIN_PIPELINE && statics.projects[p.src[r]].id === id) row = r;
    }
    expect(row).toBeGreaterThanOrEqual(0);
    expect(p.fin[row]).toBe(FIN_NONE);
    const ends = (events: Ev[]) => events.filter((e) => e.row === row && e.kind === 'end');
    expect(ends(rec.events)).toEqual(ends(plain.events));
    expect(p.endKind[row]).toBe(other.projects.endKind[row]);
    expect(p.entered.slice(row * STAGES, (row + 1) * STAGES)).toEqual(
      other.projects.entered.slice(row * STAGES, (row + 1) * STAGES)
    );
  });

  it('a published money document on a dataset without rounds still runs', () => {
    const ctx = withoutRounds(SCALED);
    const { pool, programme } = addedCity();
    const other: Pool = { ...pool, id: 'u-other', label: 'Another added pool' };
    const grant: Programme = { ...programme, id: 'u-other-grant', pool: other.id };
    const entries = ['city-general', 'city-bond'].map((pool) => ({ pool, from: ASOF, scale: 2 }));
    const doc = miniDoc(
      onMini(fundPolicy('more', pool.id, pool, [programme])),
      onMini(baselinePolicy('double', entries)),
      off(onMini(fundPolicy('other', other.id, other, [grant])))
    );
    const tl = moneyTimeline(doc, ctx);
    for (let k = 1; k <= 60; k++) expect(tl.frameAt(k).finance).toBeNull();
    expect(() => moneyRun(ctx, tl, 1, 60)).not.toThrow();
  });
});
