// The expiry of a waiting application (money-limited spec, sec-design-p4): a row still waiting at
// the end of the month it reaches WAIT_EXPIRY_MONTHS model months of waiting, after that month's
// arrivals and awards, expires and applies again at once: the same lot, kind, building and size on
// the next month's first day, behind every earlier row, with a fresh clock, its spell unchanged.
import { describe, expect, it } from 'vitest';
import { WAIT_EXPIRY_MONTHS } from '$lib/sim/finance/instruments';
import { miniFinance } from '$lib/sim/world/fixtures/mini-finance';
import type { SimInput } from '$lib/sim/world/input/types';
import type { Pool, Programme } from '$lib/timelapse/types';
import { DEFAULT_POLICY4 } from '$lib/timeline/policy4';
import { allowedCount, capFrom, mostHomes, optionHomes } from '$lib/sim/choice/choose';
import { lineKey } from '$lib/sim/world/rules/funding';
import { addProject, lotRow } from '../columns';
import { monthFirstDay, monthLastDay } from '../months';
import { fundPolicy, miniDoc, span, termsPolicy } from '../policy/test/fixtures';
import type { PolicyTimeline } from '../policy/frame';
import { staticsOf } from '../statics';
import { LOT_FREE, ORIGIN_SIM, type StepCtx, type World } from '../types';
import { withFunding } from '../world';
import { joinLine, type Application } from './apply';
import { KIND_AFFORDABLE, fundOf, poolRowOf, spellOf, type FundLine } from './columns';
import { expiryMonth } from './expiry';
import { createFundingSystem } from './system';
import {
  fundedMini,
  moneyTimeline,
  oneMoneyTimeline,
  runFunded,
  type MonthEvent
} from './test/fixtures';

type Finance = NonNullable<SimInput['finance']>;

const { asOf } = fundedMini();
const WAIT = WAIT_EXPIRY_MONTHS.value;
const ADDED = 'u-added';
/** The mini money's guarantee needs `guaranteeRateCut` once money levers are in force. */
const TERMS = termsPolicy('terms', { guaranteeRateCut: 0.01 });

/** `miniFinance(asOf)` with the federal pool off for good: every affordable application waits. */
function creditsOffFinance(): Finance {
  const fin = miniFinance(asOf);
  return { ...fin, off: [...fin.off, { pool: 'federal', from: asOf, to: null }] };
}

const creditsOff = fundedMini(creditsOffFinance());
const statics = staticsOf(creditsOff);
const timeline = moneyTimeline(creditsOff, DEFAULT_POLICY4);

/** One waiting row as seen at a month's end. */
interface Seen {
  seq: number;
  lot: number;
  kind: number;
  month: number;
  applied: number;
  viewMonth: number;
  units: number;
  stories: number;
  f: number;
  btype: number;
  bundle: string;
}

/** The waiting rows of `world` now, by seq. */
function waitingRows(world: World): Map<number, Seen> {
  const { line } = fundOf(world);
  const rows = new Map<number, Seen>();
  for (let i = 0; i < line.n; i++) {
    if (line.gone[i] === 1) continue;
    rows.set(line.seq[i], {
      seq: line.seq[i],
      lot: line.lot[i],
      kind: line.kind[i],
      month: line.month[i],
      applied: line.applied[i],
      viewMonth: line.viewMonth[i],
      units: line.units[i],
      stories: line.stories[i],
      f: line.f[i],
      btype: line.btype[i],
      bundle: line.bundle[i]
    });
  }
  return rows;
}

/** Seeds the line tests run: the mini city's line is short, so each test runs several. */
const SEEDS = Array.from({ length: 12 }, (_, i) => i + 1);

/** A run of `t` through `through` with each month's waiting rows recorded at its end. */
function recorded(t: PolicyTimeline, through: number, seed: number) {
  const byMonth: Map<number, Seen>[] = [new Map()];
  const spells: Map<string, number>[] = [new Map()];
  const got = runFunded(statics, t, seed, through, {
    afterStep(w, m) {
      byMonth[m] = waitingRows(w);
      // Each free lot's spell of each kind for its attempt now.
      const { line } = fundOf(w);
      const s = new Map<string, number>();
      for (let i = 0; i < line.spellN; i++) {
        const lot = line.spellLot[i];
        const li = lotRow(w.lots, lot);
        if (li >= 0 && w.lots.state[li] !== LOT_FREE) continue;
        const k = li < 0 ? 0 : w.lots.k[li];
        s.set(`${lot}:${line.spellKind[i]}`, spellOf(line, lot, line.spellKind[i], k));
      }
      spells[m] = s;
    }
  });
  return { ...got, byMonth, spells };
}

/** Lots that left the line in month `m` for an award or an ordinary start (either kind). */
function startedLots(world: World, events: readonly MonthEvent[], m: number): Set<number> {
  const lots = new Set<number>();
  for (const e of events)
    if (e.month === m && (e.kind === 'award' || e.kind === 'start'))
      lots.add(world.projects.src[e.row]);
  return lots;
}

describe('expiryMonth', () => {
  it('expiryMonth is the month the wait from the day applied reaches 24 months', () => {
    expect(expiryMonth(asOf, 5, monthFirstDay(asOf, 5))).toBe(5 + 24);
    expect(expiryMonth(asOf, 5, monthFirstDay(asOf, 5) + 3)).toBe(5 + 24);
  });
});

describe('the expiry in a world with federal credits off', () => {
  it('with federal credits off an affordable application waits', () => {
    let joined = 0;
    const got = runFunded(statics, timeline, 1, 36, {
      afterStep(w) {
        for (const r of waitingRows(w).values()) if (r.kind === KIND_AFFORDABLE) joined++;
      }
    });
    const affordableAwards = got.events.filter(
      (e) => e.kind === 'award' && got.world.projects.kind[e.row] === KIND_AFFORDABLE
    );
    expect(affordableAwards).toEqual([]);
    expect(joined).toBeGreaterThan(0);
  });

  it('expires a row still waiting at the end of its 24th month and re-applies it at once behind the line', () => {
    const through = 120;
    const changes = new Set(timeline.changes());
    let expired = 0;
    for (const seed of SEEDS) {
      const run = recorded(timeline, through, seed);
      for (let m = 2; m <= through; m++) {
        // In a month whose frame changes a row may be re-made or lapse instead (policyChanged).
        if (changes.has(m)) continue;
        const started = startedLots(run.world, run.events, m);
        for (const r of run.byMonth[m - 1].values()) {
          if (expiryMonth(asOf, r.month, r.applied) !== m || started.has(r.lot)) continue;
          // Still waiting at the end of the month it reaches the wait: it expired.
          expect(run.byMonth[m].has(r.seq)).toBe(false);
          expect(m - r.month).toBe(WAIT);
          expired++;
          // It applied again at once: the same lot, kind and size on the next month's first day.
          const again = [...run.byMonth[m].values()].filter(
            (x) => x.lot === r.lot && x.kind === r.kind
          );
          expect(again).toHaveLength(1);
          const n = again[0];
          expect([n.units, n.stories, n.f, n.btype, n.bundle]).toEqual([
            r.units,
            r.stories,
            r.f,
            r.btype,
            r.bundle
          ]);
          expect([n.month, n.applied]).toEqual([m + 1, monthFirstDay(asOf, m + 1)]);
          // Behind every row that applied before it.
          for (const x of run.byMonth[m].values())
            if (x.month <= m) expect(n.seq).toBeGreaterThan(x.seq);
          // Its spell is not restarted.
          expect(run.spells[m].get(`${r.lot}:${r.kind}`)).toBe(
            run.spells[m - 1].get(`${r.lot}:${r.kind}`)
          );
        }
      }
    }
    expect(expired).toBeGreaterThan(0);
  });

  it('a re-make keeps the clock', () => {
    // A City grant is offered from month 10: every waiting row is re-made then.
    const pool: Pool = {
      id: ADDED,
      kind: 'generalRevenue',
      label: ADDED,
      inflows: [{ kind: 'yearly', from: asOf, to: null, dollarsPerYear: 1_000_000 }],
      debt: null,
      leverage: 1
    };
    const grant: Programme = {
      id: `${ADDED}-grant`,
      label: ADDED,
      pool: ADDED,
      reach: 'affordable',
      instrument: { kind: 'grant', share: 0.2 },
      from: asOf,
      to: null,
      minHomes: 2,
      tiers: { veryLow: 0.4, low: 0.4, moderate: 0.2, aboveModerate: 0 }
    };
    // The fixtures' spans count months from their own AS_OF: this one is rebuilt on the mini's.
    const added = fundPolicy('added', ADDED, pool, [grant]);
    added.spans = [span(asOf, 10, null, added.spans[0].what)];
    const doc = miniDoc(TERMS, added);
    const t = moneyTimeline(creditsOff, doc);
    expect(t.changes()).toContain(10);
    const through = 48;
    let remakes = 0;
    let checked = 0;
    for (const seed of SEEDS) {
      const run = recorded(t, through, seed);
      const remade = [...run.byMonth[10].values()].filter(
        (r) => r.viewMonth === 10 && run.byMonth[9].has(r.seq)
      );
      remakes += remade.length;
      for (const r of remade) {
        const first = run.byMonth[9].get(r.seq)!;
        expect([r.month, r.applied]).toEqual([first.month, first.applied]);
        const due = expiryMonth(asOf, first.month, first.applied);
        if (due > through) continue;
        // Waiting through the month before its expiry, gone at the end of that month.
        if (!run.byMonth[due - 1].has(r.seq)) continue;
        if (startedLots(run.world, run.events, due).has(r.lot)) continue;
        expect(run.byMonth[due].has(r.seq)).toBe(false);
        checked++;
      }
    }
    expect(remakes).toBeGreaterThan(0);
    expect(checked).toBeGreaterThan(0);
  });

  it('keeps the line bounded with credits withdrawn', () => {
    let rows = 0;
    const got = runFunded(statics, timeline, 1, 120, {
      afterStep(w) {
        const seen = new Set<string>();
        for (const r of waitingRows(w).values()) {
          expect(expiryMonth(asOf, r.month, r.applied)).toBeGreaterThan(w.month);
          // At most one row of a kind a lot: a re-application replaces its expired row.
          expect(seen.has(`${r.lot}:${r.kind}`)).toBe(false);
          seen.add(`${r.lot}:${r.kind}`);
          rows++;
        }
      }
    });
    expect(rows).toBeGreaterThan(0);
    expect(fundOf(got.world).line.expiries).toBeGreaterThan(0);
  });

  it('switches off with expiry false', () => {
    let overdue = 0;
    const got = runFunded(statics, timeline, 1, 60, {
      system: createFundingSystem({ expiry: false }),
      afterStep(w) {
        for (const r of waitingRows(w).values())
          if (expiryMonth(asOf, r.month, r.applied) <= w.month) overdue++;
      }
    });
    expect(fundOf(got.world).line.expiries).toBe(0);
    // Off, a row waits past its expiry.
    expect(overdue).toBeGreaterThan(0);
  });
});

describe('the expiry month, after its arrivals and awards', () => {
  const input = fundedMini();
  const st = staticsOf(input);
  const fin = miniFinance(asOf);
  const AFF = 'm-city-grant,federal-grant';
  const SEED = 7;
  /** The month a row applied on month 2's first day reaches the wait. */
  const E = 2 + WAIT;
  const day = (m: number, d: number) => monthFirstDay(asOf, m) + d;
  /** `fin` with m-city's only money arriving on `on` (none when null). */
  const timelineWith = (on: number | null) =>
    oneMoneyTimeline(input, {
      ...fin,
      pools: fin.pools.map((p) =>
        p.id === 'm-city'
          ? { ...p, inflows: on === null ? [] : [{ kind: 'once', day: on, dollars: 1e12 }] }
          : p
      )
    });

  /** Lots free in a new world whose most-homes option has at least 2 homes. */
  const lots = (t: PolicyTimeline): number[] => {
    const w = withFunding(createFundingSystem()).createWorld(st, t, SEED, { event() {} });
    const out: number[] = [];
    for (let lot = 0; lot < st.parcelId.length && out.length < 2; lot++)
      if (lotRow(w.lots, lot) < 0 && best(lot) !== null && best(lot)!.units >= 2) out.push(lot);
    return out;
  };
  function best(lot: number) {
    const p = input.parcels;
    const o = input.options;
    const cap = capFrom(p.fzpCap[lot]);
    const k = mostHomes(
      o,
      lot,
      allowedCount(o, lot, p.envelopeStories[lot]),
      cap,
      p.existingUnits[lot]
    );
    if (k < 0) return null;
    const j = o.offset[lot] + k;
    return {
      k,
      units: optionHomes(o, j, cap, p.existingUnits[lot]),
      stories: o.stories[j],
      btype: o.type[j]
    };
  }
  function application(lot: number, applied: number, t: PolicyTimeline): Application {
    const b = best(lot)!;
    return {
      lot,
      kind: KIND_AFFORDABLE,
      applied,
      keyDay: applied,
      key: lineKey(applied, st.rank[lot], 'affordable'),
      bundle: AFF,
      f: b.k,
      btype: b.btype,
      cstep: 0,
      price: '',
      units: b.units,
      stories: b.stories,
      level: 1,
      viewMonth: 1
    };
    void t;
  }
  /** A hand-made StepCtx for `month` (as serve.spec's harness), recording starts and awards. */
  function ctxAt(world: World, t: PolicyTimeline, month: number) {
    const log: { lot: number; day: number }[] = [];
    const ctx: StepCtx = {
      world,
      due: {
        take() {
          throw new Error('no take');
        },
        put() {},
        drop() {}
      },
      statics: st,
      timeline: t,
      frame: t.frameAt(month),
      month,
      seed: SEED,
      out: { event() {}, ledger() {} },
      firstDay: monthFirstDay(asOf, month),
      lastDay: monthLastDay(asOf, month),
      startProject(lot, d, funded) {
        const p = world.projects;
        const row = addProject(p);
        p.origin[row] = ORIGIN_SIM;
        p.src[row] = lot;
        p.funded[row] = funded === null ? 0 : 1;
        log.push({ lot, day: d });
        return row;
      },
      displace() {
        throw new Error('no displacement here');
      }
    };
    return { ctx, log };
  }
  /** A world whose line holds row A (applied month 2's first day) and, from month E, row B. */
  function setUp(t: PolicyTimeline) {
    const w = withFunding(createFundingSystem()).createWorld(st, t, SEED, { event() {} });
    const { pools } = fundOf(w);
    const q = poolRowOf(pools, 'federal');
    pools.received[q] = 1e13;
    pools.moneyDay[q] = asOf;
    pools.moneyMonth[q] = 1;
    const [a, b] = lots(t);
    joinLine(fundOf(w).line, 2, [application(a, day(2, 0), t)]);
    return { w, a, b };
  }
  /** Month `m` in system order: money in, B applies (month E), serving, the month's end. */
  function step(w: World, t: PolicyTimeline, m: number, b: number) {
    const sys = createFundingSystem();
    const h = ctxAt(w, t, m);
    sys.moneyIn(h.ctx);
    if (m === E) joinLine(fundOf(w).line, m, [application(b, day(m, 3), t)]);
    sys.serve(h.ctx);
    sys.shadow(h.ctx);
    return h.log;
  }

  it('a row in its 24th month is served by money arriving that month and does not expire', () => {
    const t = timelineWith(day(E, 10));
    const { w, a, b } = setUp(t);
    expect(expiryMonth(asOf, 2, day(2, 0))).toBe(E);
    const { line } = fundOf(w);
    const log = step(w, t, E, b);
    expect(log.map((x) => x.lot)).toContain(a);
    expect(log.find((x) => x.lot === a)!.day).toBe(day(E, 10));
    expect(line.expiries).toBe(0);
  });

  it('a row still waiting at its 24th month end re-applies at once, behind the line, the same project', () => {
    const t = timelineWith(null);
    const { w, a, b } = setUp(t);
    const { line } = fundOf(w);
    const first = { ...rowOf(line, a) };
    const spell = spellOf(line, a, KIND_AFFORDABLE, 0);
    // The month before: nothing expires.
    step(w, t, E - 1, b);
    expect(line.expiries).toBe(0);
    expect(rowOf(line, a).seq).toBe(first.seq);
    // The month it reaches the wait: no money, so at its end it expires and applies again.
    expect(step(w, t, E, b)).toEqual([]);
    expect(line.expiries).toBe(1);
    const again = rowOf(line, a);
    expect(again.seq).not.toBe(first.seq);
    expect(again.seq).toBeGreaterThan(rowOf(line, b).seq);
    expect([again.month, again.applied]).toEqual([E + 1, monthFirstDay(asOf, E + 1)]);
    expect(expiryMonth(asOf, again.month, again.applied)).toBe(E + 1 + WAIT);
    for (const c of [
      'kind',
      'bundle',
      'f',
      'btype',
      'cstep',
      'price',
      'units',
      'stories',
      'level'
    ] as const)
      expect(again[c]).toEqual(first[c]);
    // No new draw: the spell is the one it had.
    expect(spellOf(line, a, KIND_AFFORDABLE, 0)).toBe(spell);
    // Next month it is not expired again, and it waits as one row.
    step(w, t, E + 1, b);
    expect(line.expiries).toBe(1);
    expect(rowOf(line, a).seq).toBe(again.seq);
  });
});

/** The one waiting row of `lot` (throws unless there is exactly one). */
function rowOf(line: FundLine, lot: number) {
  const rows: number[] = [];
  for (let i = 0; i < line.n; i++) if (line.gone[i] === 0 && line.lot[i] === lot) rows.push(i);
  if (rows.length !== 1) throw new Error(`lot ${lot} has ${rows.length} waiting rows`);
  const i = rows[0];
  return {
    seq: line.seq[i],
    kind: line.kind[i],
    month: line.month[i],
    applied: line.applied[i],
    bundle: line.bundle[i],
    f: line.f[i],
    btype: line.btype[i],
    cstep: line.cstep[i],
    price: line.price[i],
    units: line.units[i],
    stories: line.stories[i],
    level: line.level[i]
  };
}
