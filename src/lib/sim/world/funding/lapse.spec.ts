// The lapse in system 2 (money-limited spec, sec-design-p3): unspent, uncommitted money of a
// lapsing pool is lost on each arrival day of its yearly inflow, before that day's arrival, and
// booked as a 'lapse' ledger event and the pool's `lapsed` counter.
import { describe, expect, it } from 'vitest';
import type { LedgerEvent } from '$lib/sim/world/types';
import type { Inflow, Pool, Programme } from '$lib/timelapse/types';
import type { SimPolicy4 } from '$lib/timeline/policy4';
import type { PolicyTimeline } from '../policy/frame';
import { baselinePolicy, fundPolicy, miniDoc, termsPolicy } from '../policy/test/fixtures';
import { monthFirstDay, monthLastDay, monthOfDay } from '../months';
import { staticsOf, type Statics } from '../statics';
import type { Award } from '$lib/sim/world/rules/funding';
import { STAGE_ORDER } from '$lib/timelapse/types';
import { NO_DAY, type FundingSystem, type StepCtx, type StepSink, type World } from '../types';
import { withFunding } from '../world';
import { fundOf, poolRowOf } from './columns';
import { frameMoney } from './frame-money';
import { availableOf, commitAward, moneyIn, moneyOnEvent } from './pools';
import { createFundingSystem } from './system';
import { fundedMini, moneyTimeline, runFunded } from './test/fixtures';
import { checkStep, type StepSums } from './test/identities';
import { lapsingFinance, lapsingMini } from './test/lapse-money';

const MONTHS = 60;
const FED = 'federal';
const { asOf } = fundedMini();
const STAGES = STAGE_ORDER.length;
const CONSTRUCTION = STAGE_ORDER.indexOf('construction');

/** A hand-made `StepCtx` for `month` of `world` (no starts, no displacement; as pools.spec has it). */
function ctxOf(
  world: World,
  month: number,
  out: StepSink,
  statics: Statics,
  timeline: PolicyTimeline
): StepCtx {
  return {
    world,
    due: {
      take() {
        throw new Error('no take');
      },
      put() {},
      drop() {}
    },
    statics,
    timeline,
    frame: timeline.frameAt(month),
    month,
    seed: 1,
    out,
    firstDay: monthFirstDay(asOf, month),
    lastDay: monthLastDay(asOf, month),
    startProject() {
      throw new Error('no starts here');
    },
    displace() {
      throw new Error('no displacement here');
    }
  };
}

/** The frames' lapse days of `timeline` through month `through`. */
function lapseDaysOf(timeline: PolicyTimeline, through: number): number[] {
  const days: number[] = [];
  for (let m = 1; m <= through; m++)
    for (const l of timeline.frameAt(m).finance?.lapses ?? []) days.push(l.day);
  return days;
}

/** The mini money's guarantee needs `guaranteeRateCut` once money levers are in force. */
const TERMS = termsPolicy('terms', { guaranteeRateCut: 0.01 });

const lapsesIn = (ledger: readonly LedgerEvent[]) => ledger.filter((e) => e.kind === 'lapse');

/** A funding system whose moneyIn reports the federal pool just before and just after it. */
function watchedSystem(
  seen: { month: number; before: number; after: number; committed: [number, number] }[]
): FundingSystem {
  const base = createFundingSystem();
  return {
    ...base,
    moneyIn(ctx) {
      const { pools } = fundOf(ctx.world);
      const fin = ctx.frame.finance!;
      const k = fin.pools.findIndex((p) => p.id === FED);
      const q = poolRowOf(pools, FED);
      const before = availableOf(pools, q, fin.pools[k]);
      const c0 = pools.committed[q];
      moneyIn(ctx);
      seen.push({
        month: ctx.month,
        before,
        after: availableOf(pools, q, fin.pools[k]),
        committed: [c0, pools.committed[q]]
      });
    }
  };
}

describe('the lapse in system 2', () => {
  const plain = lapsingMini();
  const run = runFunded(plain.statics, plain.timeline, 1, MONTHS);
  const lapseDays = lapseDaysOf(plain.timeline, MONTHS);

  it('loses unspent, uncommitted federal money on an arrival day and books it', () => {
    const lapses = lapsesIn(run.ledger);
    expect(lapses.length).toBeGreaterThan(0);
    for (const e of lapses) {
      expect(e.pool).toBe(FED);
      expect(e.programme).toBeNull();
      expect(lapseDays).toContain(e.day);
    }
    const { pools } = fundOf(run.world);
    const q = poolRowOf(pools, FED);
    expect(pools.lapsed[q]).toBe(lapses.reduce((s, e) => s + e.dollars, 0));
  });

  it("lapses before the day's arrival", () => {
    let checked = 0;
    run.ledger.forEach((e, i) => {
      if (e.kind !== 'lapse') return;
      const j = run.ledger.findIndex(
        (x) => x.kind === 'in' && x.pool === e.pool && x.day === e.day
      );
      expect(j).toBeGreaterThan(i);
      checked++;
    });
    expect(checked).toBeGreaterThan(0);
  });

  it('does not lapse committed money', () => {
    const seen: Parameters<typeof watchedSystem>[0] = [];
    const r = runFunded(plain.statics, plain.timeline, 1, MONTHS, { system: watchedSystem(seen) });
    const lapseMonths = new Set(lapseDays.map((d) => monthOfDay(asOf, d)));
    let committedSeen = 0;
    for (const s of seen) {
      if (!lapseMonths.has(s.month)) continue;
      const fin = plain.timeline.frameAt(s.month).finance!;
      const k = fin.pools.findIndex((p) => p.id === FED);
      const arrived = fin.arrivals
        .filter((a) => a.pool === k)
        .reduce((sum, a) => sum + a.dollars, 0);
      // Everything available lapsed; only the day's arrival is available after it.
      expect(s.after).toBe(fin.pools[k].leverage * arrived);
      expect(s.committed[1]).toBe(s.committed[0]);
      const lapsed = lapsesIn(r.ledger)
        .filter((e) => monthOfDay(asOf, e.day) === s.month)
        .reduce((sum, e) => sum + e.dollars, 0);
      expect(lapsed).toBe(Math.max(0, s.before));
      if (s.committed[0] > 0) committedSeen++;
    }
    // Not vacuous: some lapse day finds federal money committed and keeps it.
    expect(committedSeen).toBeGreaterThan(0);
  });

  it('does not lapse on the dataset date, nor an opening', () => {
    expect(run.ledger.some((e) => e.kind === 'lapse' && e.day === asOf)).toBe(false);
    expect(lapseDays).not.toContain(asOf);
  });

  it('lapses money released back at the next arrival day', () => {
    // A funded federal row that exits before construction, by hand on the lapsing money: its
    // commit in month 2 and its release in month 6, then the first lapse day. The released
    // dollars lapse with the rest: the lapse is the twin's without a release plus the release.
    const firstLapse = monthOfDay(asOf, lapseDays[0]);
    const lapseWith = (exits: boolean): { lapsed: number; released: number } => {
      const ledger: LedgerEvent[] = [];
      const out: StepSink = { event() {}, ledger: (e) => ledger.push(e) };
      const t = plain.timeline;
      const world = withFunding(createFundingSystem()).createWorld(plain.statics, t, 1, out);
      const row = world.projects.n - 1;
      world.projects.entered[row * STAGES + CONSTRUCTION] = NO_DAY;
      for (let m = 1; m <= firstLapse; m++) {
        const ctx = ctxOf(world, m, out, plain.statics, t);
        moneyIn(ctx);
        if (m === 2) {
          const fm = frameMoney(t, ctx.frame);
          const g = fm.fin.programmes.findIndex((p) => p.id === 'federal-grant');
          const award: Award = {
            set: [g],
            priced: {
              items: [{ grantEquivalent: 0, granted: 50_000, lent: 0, guaranteed: 0, reserve: 0 }],
              grantEquivalent: 0,
              coverage: 0,
              certain: false
            },
            asks: new Map()
          };
          commitAward(ctx, fm, row, ctx.firstDay + 3, award, 40);
        }
        if (m === 6 && exits)
          moneyOnEvent(ctx, { kind: 'end', row, day: ctx.firstDay + 5, how: 'exit' });
      }
      const sum = (kind: LedgerEvent['kind']) =>
        ledger.filter((e) => e.kind === kind && e.pool === FED).reduce((a, e) => a + e.dollars, 0);
      return { lapsed: sum('lapse'), released: sum('release') };
    };
    const kept = lapseWith(false);
    const freed = lapseWith(true);
    expect(kept.released).toBe(0);
    expect(freed.released).toBe(50_000 * 40);
    expect(kept.lapsed).toBeGreaterThan(0);
    expect(freed.lapsed).toBe(kept.lapsed + freed.released);
  });

  it('still lapses a pool switched off or scaled to 0', () => {
    const scaled = lapsingMini(
      miniDoc(TERMS, baselinePolicy('b', [{ pool: FED, from: monthFirstDay(asOf, 2), scale: 0 }]))
    );
    const offInput = fundedMini({
      ...lapsingFinance(asOf),
      off: [...lapsingFinance(asOf).off, { pool: FED, from: asOf + 1, to: null }]
    });
    const offTimeline = moneyTimeline(offInput, miniDoc());
    for (const [statics, timeline] of [
      [scaled.statics, scaled.timeline],
      [staticsOf(offInput), offTimeline]
    ] as const) {
      expect(lapseDaysOf(timeline, MONTHS)).toEqual(lapseDays);
      const r = runFunded(statics, timeline, 1, MONTHS);
      const lapses = lapsesIn(r.ledger);
      // The opening year's money, uncommitted, lapses on the first anniversary.
      expect(lapses.length).toBeGreaterThan(0);
      expect(lapses[0].day).toBe(lapseDays[0]);
      for (const e of lapses) expect(lapseDays).toContain(e.day);
    }
  });

  it('holds the ledger identity after every event', () => {
    let prev: StepSums | null = null;
    let steps = 0;
    const r = runFunded(plain.statics, plain.timeline, 1, MONTHS, {
      afterStep(w, m, ledger) {
        prev = checkStep(ledger, w, plain.timeline.frameAt(m).finance!, prev);
        steps++;
      }
    });
    expect(steps).toBe(MONTHS);
    expect(lapsesIn(r.ledger).length).toBeGreaterThan(0);
  });

  it('keeps the lapsed column in a clone, and a pool it has not seen starts at 0', () => {
    const K = 30;
    const core = withFunding(createFundingSystem());
    const recorded = (): { out: StepSink; ledger: LedgerEvent[] } => {
      const ledger: LedgerEvent[] = [];
      return { out: { event() {}, ledger: (e) => ledger.push(e) }, ledger };
    };
    const a = recorded();
    const w = core.createWorld(plain.statics, plain.timeline, 1, a.out);
    const due = core.planDue(w, plain.statics, plain.timeline, 1, MONTHS);
    for (let m = 1; m <= K; m++) core.step(w, due, plain.statics, plain.timeline, 1, a.out);
    const clone: World = structuredClone(w);
    const q = poolRowOf(fundOf(w).pools, FED);
    expect(fundOf(w).pools.lapsed[q]).toBeGreaterThan(0);
    expect(fundOf(clone).pools.lapsed[q]).toBe(fundOf(w).pools.lapsed[q]);
    const cloneDue = core.planDue(clone, plain.statics, plain.timeline, 1, MONTHS);
    const b = recorded();
    const tail = a.ledger.length;
    for (let m = K + 1; m <= MONTHS; m++) {
      core.step(w, due, plain.statics, plain.timeline, 1, a.out);
      core.step(clone, cloneDue, plain.statics, plain.timeline, 1, b.out);
    }
    expect(b.ledger).toEqual(a.ledger.slice(tail));
    expect(structuredClone(clone)).toEqual(structuredClone(w));

    // Resumed under a timeline adding pool u-new.
    const NEW = 'u-new';
    const pool: Pool = {
      id: NEW,
      kind: 'generalRevenue',
      label: NEW,
      inflows: [{ kind: 'yearly', from: asOf, to: null, dollarsPerYear: 1_000_000 } as Inflow],
      debt: null,
      leverage: 1
    };
    const grant: Programme = {
      id: `${NEW}-grant`,
      label: NEW,
      pool: NEW,
      reach: 'affordable',
      instrument: { kind: 'grant', share: 0.2 },
      from: asOf,
      to: null,
      minHomes: 2,
      tiers: { veryLow: 0.4, low: 0.4, moderate: 0.2, aboveModerate: 0 }
    };
    const added: SimPolicy4 = miniDoc(TERMS, fundPolicy('f', NEW, pool, [grant]));
    const edited = lapsingMini(added).timeline;
    const resumed: World = structuredClone(clone);
    const resumedDue = core.planDue(resumed, plain.statics, edited, 1, MONTHS + 12);
    for (let m = MONTHS + 1; m <= MONTHS + 12; m++)
      core.step(resumed, resumedDue, plain.statics, edited, 1, b.out);
    const pools = fundOf(resumed).pools;
    const n = poolRowOf(pools, NEW);
    expect(pools.id[n]).toBe(NEW);
    expect(pools.lapsed[n]).toBe(0);
    expect(pools.lapsed[poolRowOf(pools, FED)]).toBeGreaterThan(0);
  });

  it('a finance without a lapsing pool steps as before', () => {
    const input = fundedMini();
    const timeline = moneyTimeline(input, miniDoc());
    const r = runFunded(staticsOf(input), timeline, 1, MONTHS);
    expect(r.ledger.some((e) => e.kind === 'lapse')).toBe(false);
    const { pools } = fundOf(r.world);
    expect(pools.n).toBeGreaterThan(0);
    for (let q = 0; q < pools.n; q++) expect(pools.lapsed[q]).toBe(0);
  });
});
