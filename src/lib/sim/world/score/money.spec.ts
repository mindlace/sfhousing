// The money results under rounds (money-results S1): each pool's round flag and its applications
// and awards by month, a round pool's ledger, the balance pools' identities, and the homes waiting
// and in the City's pipeline, on the mini money world. The oracle reads the run's recorded events
// and its world's columns, never the series.
import { beforeAll, describe, expect, it } from 'vitest';
import type { Day } from '$lib/timelapse/time';
import { moneyCtx, moneyRun, moneyTimeline } from '../money/test/system';
import type { CompileCtx } from '../policy/compile';
import type { FinanceFrame, PolicyFrame, PolicyTimeline } from '../policy/frame';
import { miniDoc } from '../policy/test/fixtures';
import { staticsOf, type Statics } from '../statics';
import { readAll } from '../test/run';
import type { LedgerEvent, World, WorldEvent } from '../types';
import { chunkOf } from './chunk';
import { createWorldSeries } from './series';
import { horizonOf } from './statics';
import { monthIndexer } from './targets';
import { checkMoneyIdentities } from './test/money-identities';
import { feedFunded, timelineStatics } from './test/feed';
import { moneyOf } from './test/oracles';
import type { MoneyFeed, ScoreStatics, SeriesChunk, TimelineView } from './types';
import { viewOf } from './view';

const SEED = 1;

interface Mini {
  ctx: CompileCtx;
  timeline: PolicyTimeline;
  statics: Statics;
  score: ScoreStatics;
  finance: FinanceFrame;
  months: Day[];
  horizon: Day;
  /** The calendar month of a day, month 0 before the first. */
  at: (day: Day) => number;
  /** `moneyRun`'s world, recorded events and ledger: the oracle's input. */
  run: { world: World; events: (WorldEvent & { month: number })[]; ledger: LedgerEvent[] };
  /** One chunk per calendar month of the fed series. */
  chunks: SeriesChunk[];
  view: TimelineView;
}

/**
 * The mini money world on `ctx` under `timeline` (default `miniDoc()` compiled): run once for the
 * oracle, fed once to a series, one chunk a month.
 */
function mini(ctx: CompileCtx, timeline = moneyTimeline(miniDoc(), ctx)): Mini {
  const statics = staticsOf(ctx.input);
  const W = ctx.windowMonths;
  const score = timelineStatics(ctx.input, timeline, W);
  const ran = moneyRun(ctx, timeline, SEED, W);
  const series = createWorldSeries(score);
  const fed = feedFunded(statics, timeline, SEED, W, series);
  // The same world twice: the oracle's run is the fed one.
  expect(fed.ledger).toEqual(ran.ledger);
  const finance = timeline.frameAt(1).finance!;
  const feed: MoneyFeed = { ledger: fed.ledger, finance, world: fed.world, statics };
  const chunks: SeriesChunk[] = [];
  for (let i = 0; i <= score.lastIndex; i++) chunks.push(chunkOf(series, series, feed, i, i));
  const months = score.months;
  const horizon = horizonOf(score);
  const idx = monthIndexer(months, horizon);
  return {
    ctx,
    timeline,
    statics,
    score,
    finance,
    months,
    horizon,
    at: (day) => (day < months[0] ? 0 : idx(day)),
    run: { world: ran.world, events: ran.rec.events, ledger: ran.ledger },
    chunks,
    view: viewOf(chunks, score)
  };
}

/** The money oracle over `m`'s run. */
function oracle(m: Mini) {
  const f = m.finance;
  return moneyOf({
    ledger: m.run.ledger,
    schedules: readAll(m.run.world, m.statics, m.horizon).schedules,
    finance: { pools: f.pools, programmes: f.programmes, off: [], terms: f.terms },
    baseline: m.ctx.input.finance!.pools,
    asOf: m.ctx.input.asOf,
    horizon: m.horizon,
    months: m.months,
    run: { world: m.run.world, events: m.run.events, round: f.round }
  });
}

describe('the money results on the mini money world', () => {
  let m: Mini;
  beforeAll(() => {
    m = mini(moneyCtx());
  });

  /** The recorded 'round' events dated inside the horizon. */
  const rounds = () =>
    m.run.events.filter(
      (e): e is Extract<WorldEvent, { kind: 'round' }> & { month: number } =>
        e.kind === 'round' && e.day <= m.horizon
    );

  it('applications and awards are the round events of each pool by month', () => {
    const rs = rounds();
    expect(rs.length).toBeGreaterThan(0);
    const perMonth = new Map<string, number>();
    for (const e of rs) {
      const key = `${e.pool}|${m.at(e.day)}`;
      perMonth.set(key, (perMonth.get(key) ?? 0) + 1);
    }
    // Two applications of one pool in one month.
    expect(Math.max(...perMonth.values())).toBeGreaterThanOrEqual(2);
    const money = m.view.money!;
    const n = m.view.filledThrough + 1;
    for (const pool of money.pools) {
      expect(pool.applications).toHaveLength(n);
      expect(pool.awards).toHaveLength(n);
      for (let i = 0; i < n; i++) {
        const here = rs.filter((e) => e.pool === pool.id && m.at(e.day) === i);
        expect(pool.applications[i], `${pool.id} month ${i}`).toBe(here.length);
        expect(pool.awards[i], `${pool.id} month ${i}`).toBe(here.filter((e) => e.won).length);
      }
    }
  });

  it('a round with no San Francisco application', () => {
    const rs = rounds();
    const empty: { q: number; i: number }[] = [];
    for (let month = 1; month <= m.ctx.windowMonths; month++) {
      const fin = m.timeline.frameAt(month).finance!;
      for (const r of fin.rounds ?? []) {
        if (r.day > m.horizon || fin.round?.[r.pool] !== 1) continue;
        const id = fin.pools[r.pool].id;
        const i = m.at(r.day);
        if (!rs.some((e) => e.pool === id && m.at(e.day) === i)) empty.push({ q: r.pool, i });
      }
    }
    expect(empty.length).toBeGreaterThan(0);
    const pools = m.view.money!.pools;
    for (const { q, i } of empty) {
      expect(pools[q].id).toBe(m.finance.pools[q].id);
      expect(pools[q].round).toBe(true);
      expect(pools[q].applications[i]).toBe(0);
      expect(pools[q].awards[i]).toBe(0);
    }
  });

  it('a balance pool has neither', () => {
    const pools = m.view.money!.pools;
    const balance = pools.filter((_, q) => m.finance.round![q] !== 1);
    expect(balance.length).toBeGreaterThan(0);
    for (const p of balance) {
      expect(p.round).toBe(false);
      expect(p.applications.every((x) => x === 0)).toBe(true);
      expect(p.awards.every((x) => x === 0)).toBe(true);
    }
  });

  it("a round pool's received, loans and losses are 0 and its committed is its awards less its spent", () => {
    const pools = m.view.money!.pools;
    const n = m.view.filledThrough + 1;
    const round = pools.filter((_, q) => m.finance.round![q] === 1);
    expect(round.length).toBeGreaterThan(0);
    let booked = 0;
    for (const p of round) {
      expect(p.round).toBe(true);
      const commits = new Array<number>(n).fill(0);
      for (const e of m.run.ledger) {
        if (e.pool === p.id && e.kind === 'commit' && e.day <= m.horizon) {
          commits[m.at(e.day)] += e.dollars;
        }
      }
      let sum = 0;
      for (let i = 0; i < n; i++) {
        sum += commits[i];
        expect(p.received[i]).toBe(0);
        expect(p.out[i]).toBe(0);
        expect(p.lost[i]).toBe(0);
        expect(p.lostCredit[i]).toBe(0);
        expect(p.committed[i], `${p.id} month ${i}`).toBe(sum - p.spent[i]);
      }
      booked += sum;
    }
    // Not degenerate: some award was booked.
    expect(booked).toBeGreaterThan(0);
  });

  it("the balance pools' identities hold over a full run on the mini fixture", () => {
    const money = m.view.money!;
    expect(money.pools.some((p) => !p.round)).toBe(true);
    checkMoneyIdentities(money, m.finance.pools, {
      events: m.run.ledger,
      finance: m.finance,
      months: m.months,
      horizon: m.horizon
    });
  });

  it('waiting and pipeline in the view match the oracle', () => {
    const want = oracle(m);
    const money = m.view.money!;
    // Not degenerate: homes wait and the City's pipeline holds some.
    expect(want.waiting.some((x) => x > 0)).toBe(true);
    expect(want.pipeline.some((x) => x > 0)).toBe(true);
    expect(money.waiting).toEqual(want.waiting);
    expect(money.pipeline).toEqual(want.pipeline);
    expect(money.pools.map((p) => [p.id, p.round, p.applications, p.awards])).toEqual(
      want.pools.map((p) => [p.id, p.round, p.applications, p.awards])
    );
    expect(m.view.waitingMoney).toEqual(money.waiting);
    expect(m.view.pipelineMoney).toEqual(money.pipeline);
  });
});

/**
 * `t`'s frames with finance as a frame before rounds has it: no round flags and none of the rounds
 * parts (`round`, `rounds`, `scale`, `programmePool`, `closing`, `payer`). An input without its rounds
 * model compiles to frames with no finance at all, so the frames are stripped instead.
 */
function withoutRounds(t: PolicyTimeline): PolicyTimeline {
  const memo = new Map<number, PolicyFrame>();
  return {
    frameAt(month) {
      let f = memo.get(month);
      if (f === undefined) {
        const g = t.frameAt(month);
        if (g.finance === null) f = g;
        else {
          const { pools, programmes, offered, terms, arrivals } = g.finance;
          const n = pools.length;
          f = {
            ...g,
            finance: {
              pools,
              programmes,
              offered,
              terms,
              arrivals,
              round: new Uint8Array(n),
              rounds: [],
              scale: new Float64Array(n).fill(1),
              programmePool: new Int32Array(n).fill(-1),
              closing: [],
              payer: new Int32Array(n).fill(-1)
            }
          };
        }
        memo.set(month, f);
      }
      return f;
    },
    changes: () => t.changes(),
    touched: (month) => t.touched(month),
    readyThrough: () => t.readyThrough()
  };
}

describe('finance with no rounds', () => {
  it('every pool reads round false with no application or award; waiting and pipeline fill', () => {
    const ctx = moneyCtx();
    const m = mini(ctx, withoutRounds(moneyTimeline(miniDoc(), ctx)));
    expect(m.finance.round.every((x) => x === 0)).toBe(true);
    expect(m.run.events.some((e) => e.kind === 'round')).toBe(false);
    const money = m.view.money!;
    expect(money.pools.length).toBeGreaterThan(0);
    for (const p of money.pools) {
      expect(p.round).toBe(false);
      expect(p.applications.every((x) => x === 0)).toBe(true);
      expect(p.awards.every((x) => x === 0)).toBe(true);
    }
    expect(money.waiting).toHaveLength(m.view.filledThrough + 1);
    expect(money.pipeline).toHaveLength(m.view.filledThrough + 1);
  });
});
