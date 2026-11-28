// The expiry of a waiting application (money-limited spec, sec-design-p4): a row that has waited
// WAIT_EXPIRY_MONTHS model months leaves the line at the next month start, its kind's spell
// restarting on the month's first day, behind the rows already waiting.
import { describe, expect, it } from 'vitest';
import { WAIT_EXPIRY_MONTHS } from '$lib/sim/finance/instruments';
import { miniFinance } from '$lib/sim/world/fixtures/mini-finance';
import type { SimInput } from '$lib/sim/world/input/types';
import type { Pool, Programme } from '$lib/timelapse/types';
import { DEFAULT_POLICY4 } from '$lib/timeline/policy4';
import { lotRow } from '../columns';
import { monthFirstDay } from '../months';
import { fundPolicy, miniDoc, span, termsPolicy } from '../policy/test/fixtures';
import type { PolicyTimeline } from '../policy/frame';
import { staticsOf } from '../statics';
import { LOT_FREE, type World } from '../types';
import { KIND_AFFORDABLE, fundOf, spellOf } from './columns';
import { expiryMonth } from './expiry';
import { createFundingSystem } from './system';
import { fundedMini, moneyTimeline, runFunded, type MonthEvent } from './test/fixtures';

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
      viewMonth: line.viewMonth[i]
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

/** The rows seen at month m's end and gone at m + 1's end without a start on their lot. */
function leftUnstarted(run: ReturnType<typeof recorded>, m: number): Seen[] {
  const before = run.byMonth[m];
  const after = run.byMonth[m + 1];
  const started = startedLots(run.world, run.events, m + 1);
  return [...before.values()].filter((r) => !after.has(r.seq) && !started.has(r.lot));
}

describe('expiryMonth', () => {
  it('expiryMonth counts from the day applied', () => {
    expect(expiryMonth(asOf, 5, monthFirstDay(asOf, 5))).toBe(5 + 24);
    expect(expiryMonth(asOf, 5, monthFirstDay(asOf, 5) + 3)).toBe(5 + 25);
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

  it('expires a row waiting 24 months at the next month start and re-applies behind the line', () => {
    const through = 120;
    const changes = new Set(timeline.changes());
    let expired = 0;
    let reapplied = 0;
    for (const seed of SEEDS) {
      const run = recorded(timeline, through, seed);
      for (let m = 1; m < through; m++) {
        // In a month whose frame changes a row may lapse instead (policyChanged).
        if (changes.has(m + 1)) continue;
        for (const r of leftUnstarted(run, m)) {
          // A row that leaves without a start leaves by expiry.
          expect(expiryMonth(asOf, r.month, r.applied)).toBe(m + 1);
          expect(m + 1 - r.month).toBeGreaterThanOrEqual(WAIT);
          expired++;
          // Its kind's spell restarts on the month's first day, on the lot's attempt now.
          expect(run.spells[m + 1].get(`${r.lot}:${r.kind}`)).toBe(monthFirstDay(asOf, m + 1) - 1);
          // Its next row of the kind joins behind every row waiting at m.
          const top = Math.max(...run.byMonth[m].keys());
          for (let n = m + 1; n <= through; n++) {
            const next = [...run.byMonth[n].values()].find(
              (x) => x.lot === r.lot && x.kind === r.kind && x.seq !== r.seq
            );
            if (next === undefined) continue;
            expect(next.seq).toBeGreaterThan(top);
            expect(next.month).toBeGreaterThanOrEqual(m + 1);
            reapplied++;
            break;
          }
        }
      }
    }
    expect(expired).toBeGreaterThan(0);
    expect(reapplied).toBeGreaterThan(0);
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
        for (const r of waitingRows(w).values()) {
          expect(expiryMonth(asOf, r.month, r.applied)).toBeGreaterThan(w.month);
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
