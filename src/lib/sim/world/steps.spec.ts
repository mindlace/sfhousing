// `World.steps` (S1): the dated money steps of affordable rows, written by the world where
// `createWorld` and the step take their sink. Whole runs on the mini money world (`moneyCtx`, with
// `MINI_PROJECTS.permitFiled` recorded affordable); every number is a test value (tier 4).
import { describe, expect, it } from 'vitest';
import { MINI_PROJECTS } from './fixtures/mini-projects';
import { miniAffordable } from './fixtures/money-mini';
import { moneyCtx, moneyTimeline } from './money/test/system';
import { miniDoc } from './policy/test/fixtures';
import { MONEY_WORLD, snapshotRun, stepEntries } from './test/steps';
import {
  FIN_NONE,
  STEP_AWARD,
  STEP_COMMITTED,
  STEP_LOADED,
  STEP_ROUND,
  type WorldEvent
} from './types';

const CTX = moneyCtx({
  projects: { [MINI_PROJECTS.permitFiled]: { affordable: { ...miniAffordable()[0], lost: 2 } } }
});
const TL = moneyTimeline(miniDoc(), CTX);
const END = CTX.windowMonths;
const FIN = CTX.input.finance!;
/** The pools that close a deal: a loss there is a bond and credit round lost. */
const CLOSING = new Set(FIN.rounds!.programmes.filter((p) => p.closes).map((p) => p.pool));
const POOL_OF = new Map(FIN.programmes.map((g) => [g.id, g.pool]));
const WHAT = { round: STEP_ROUND, committed: STEP_COMMITTED, award: STEP_AWARD };

type Money = Extract<WorldEvent, { kind: 'round' | 'committed' | 'award' }>;
const isMoney = (e: WorldEvent): e is Money =>
  e.kind === 'round' || e.kind === 'committed' || e.kind === 'award';

describe('World.steps', () => {
  it('one loaded entry for each recorded affordable row and none for a market row', () => {
    const { world, statics, loaded } = snapshotRun(CTX, TL, 1, 0);
    const want: number[] = [];
    for (let r = 0; r < loaded.n; r++) if (loaded.fin[r] !== FIN_NONE) want.push(r);
    // The precondition: the recorded row and at least one market row.
    expect(want.length).toBeGreaterThan(0);
    expect(want.length).toBeLessThan(loaded.n);
    const all = stepEntries(world.steps);
    expect(all.every((x) => x.what === STEP_LOADED)).toBe(true);
    expect(all.map((x) => x.row)).toEqual(want);
    for (const x of all) {
      expect(x.day).toBe(statics.asOf);
      expect([x.pool, x.won]).toEqual(['', 0]);
      expect(x.programmes).toBe(loaded.programmes[x.row]);
      expect(x.lost).toBe(loaded.lost[x.row]);
    }
    expect(all.some((x) => x.lost === 2)).toBe(true);
  });

  it("an entry for each round, committed and award event with the row's columns just after it", () => {
    let lostChecked = 0;
    let wonChecked = 0;
    const kinds = new Set<string>();
    for (const seed of [1, 2, 3]) {
      const { world, seen } = snapshotRun(CTX, TL, seed, END);
      const all = stepEntries(world.steps);
      const logged = all.filter((x) => x.what !== STEP_LOADED);
      const sent = seen.filter((s) => isMoney(s.e));
      expect(logged).toHaveLength(sent.length);
      const lostBy = new Map<number, number>();
      for (const x of all) if (x.what === STEP_LOADED) lostBy.set(x.row, x.lost);
      for (let i = 0; i < sent.length; i++) {
        const { programmes, lost } = sent[i];
        const e = sent[i].e as Money;
        kinds.add(e.kind);
        const x = logged[i];
        const isRound = e.kind === 'round';
        expect(x).toEqual({
          row: e.row,
          day: e.day,
          what: WHAT[e.kind],
          pool: isRound ? e.pool : '',
          won: isRound && e.won ? 1 : 0,
          programmes,
          lost
        });
        const before = lostBy.get(e.row) ?? 0;
        if (isRound && !e.won && CLOSING.has(e.pool)) {
          // The loss is counted before the round is sent (E3).
          expect(x.lost).toBe(Math.min(255, before + 1));
          lostChecked++;
        } else expect(x.lost).toBe(before);
        lostBy.set(e.row, x.lost);
        if (isRound && e.won) {
          const pools = x.programmes.split(',').map((g) => POOL_OF.get(g));
          expect(pools).toContain(e.pool);
          wonChecked++;
        }
      }
    }
    // The precondition: the runs send each kind, and lose and win rounds.
    expect([...kinds].sort()).toEqual(['award', 'committed', 'round']);
    expect(lostChecked).toBeGreaterThan(0);
    expect(wonChecked).toBeGreaterThan(0);
  });

  it('a world copied and stepped on writes the same entries as one never copied', () => {
    const seed = 2;
    const mid = 40;
    const { world: ref, statics } = snapshotRun(CTX, TL, seed, mid);
    const copy = structuredClone(ref);
    const at = ref.steps.n;
    for (const w of [ref, copy]) {
      const due = MONEY_WORLD.planDue(w, statics, TL, seed, END);
      for (let m = mid + 1; m <= END; m++)
        MONEY_WORLD.step(w, due, statics, TL, seed, { event() {} });
    }
    // The precondition: the copy went on writing.
    expect(copy.steps.n).toBeGreaterThan(at);
    expect(stepEntries(copy.steps)).toEqual(stepEntries(ref.steps));
  });
});
