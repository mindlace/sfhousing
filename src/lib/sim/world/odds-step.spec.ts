// The odds step (contracts S1): start odds read the cost step in force `valueLagMonths` before the
// month, sizes the one in force on its first day; a frame keeps `oddsStep` only where they differ.
import { describe, expect, it, vi } from 'vitest';
import { seedHash, streamOf } from '$lib/sim/world/rules/rng';
import { precomputeOf, type Precompute } from '$lib/sim/world/input/build';
import { lineKey } from '$lib/sim/world/rules/funding';
import type { SimInput } from '$lib/sim/world/input/types';
import { reconcilePolicy4 } from '$lib/timeline/reconcile4';
import { joinLine, remakeRow } from './funding/apply';
import { kindClock, type Spell } from './funding/clocks';
import { KIND_AFFORDABLE, fundOf } from './funding/columns';
import { frameMoney } from './funding/frame-money';
import { createFundingSystem } from './funding/system';
import { fundedMini, oneMoneyTimeline } from './funding/test/fixtures';
import { monthFirstDay, monthLastDay } from './months';
import { compileTimeline } from './policy/compile';
import type { PolicyFrame, PolicyTimeline, ZoningView } from './policy/frame';
import { frameIdOf } from './policy/intern';
import { fakeClock, miniCompileCtx } from './policy/test/compile-fixtures';
import { miniDoc } from './policy/test/fixtures';
import { lotEntity, oddsStepOf, ordinaryStart } from './rates';
import { staticsOf } from './statics';
import { Recorder, runWorld } from './test/run';
import { changingAt, frameOf } from './test/timeline';
import type { StepCtx, StepSink, World } from './types';
import { withFunding } from './world';

const NOWHERE: StepSink = { event() {} };

type Lag = 0 | 12 | 24;

/**
 * A hand-built model: `input` with a second price step from day `from` (every anchor cost x 1.5)
 * and start odds that read value over cost (the mini model's terms read no cost), so the two
 * steps give different odds. Test values, not data.
 */
function withCostStep(input: SimInput, from: number): SimInput {
  const choice = input.calibration.choice!;
  const initiation = input.calibration.initiation;
  const voc = {
    feature: 'valueOverCost' as const,
    bins: [0, 0.5, 1, 1.5, 2],
    coef: [-1, -0.5, 0, 0.5, 1]
  };
  const step0 = choice.prices[0];
  const anchors = structuredClone(step0.value.anchors);
  for (const id of Object.keys(anchors) as (keyof typeof anchors)[]) anchors[id].costPerHome *= 1.5;
  return {
    ...input,
    calibration: {
      ...input.calibration,
      initiation: { ...initiation, terms: [...initiation.terms, voc] },
      choice: { ...choice, prices: [step0, { from, value: { ...step0.value, anchors } }] }
    }
  };
}

/** `input` with `initiation.valueLagMonths` set, or the key removed (`undefined`). */
function withLag(input: SimInput, lag: Lag | undefined): SimInput {
  const initiation = { ...input.calibration.initiation };
  if (lag === undefined) delete (initiation as { valueLagMonths?: Lag }).valueLagMonths;
  else initiation.valueLagMonths = lag;
  return { ...input, calibration: { ...input.calibration, initiation } };
}

const ctx96 = miniCompileCtx({ windowMonths: 96 });
const asOf = ctx96.input.asOf;
const stepped = withCostStep(ctx96.input, monthFirstDay(asOf, 49));
const lagged = withLag(stepped, 24);
const doc = reconcilePolicy4(miniDoc(), lagged.calibration, asOf).doc;

function compileAll(input: SimInput): PolicyTimeline {
  const c = compileTimeline(doc, {}, { ...ctx96, input }, 'plan');
  expect(c.step(Infinity)).toBe(true);
  return c.result();
}

describe('the odds step', () => {
  it('a lag of 24 and a cost step in year 5 give an odds step that changes in year 7', () => {
    const t = compileAll(lagged);
    expect([t.frameAt(48).choiceStep, t.frameAt(48).oddsStep]).toEqual([0, undefined]);
    expect([t.frameAt(49).choiceStep, t.frameAt(49).oddsStep]).toEqual([1, 0]);
    expect([t.frameAt(72).choiceStep, t.frameAt(72).oddsStep]).toEqual([1, 0]);
    expect([t.frameAt(73).choiceStep, t.frameAt(73).oddsStep]).toEqual([1, undefined]);
    expect('oddsStep' in t.frameAt(73)).toBe(false);
    expect(oddsStepOf(t.frameAt(49))).toBe(0);
    expect(oddsStepOf(t.frameAt(73))).toBe(1);
    expect(t.changes()).toEqual(expect.arrayContaining([49, 73]));
    expect(t.frameAt(73).id).not.toBe(t.frameAt(72).id); // the two differ only in odds step
  });

  it('a lag of 0 gives no odds step and the frame ids of a key without o', () => {
    // One input object, its lag set in place: the input's serial (and so the key) is unchanged.
    const input = withLag(stepped, 0);
    const initiation = input.calibration.initiation as { valueLagMonths?: Lag };
    const zero = compileAll(input);
    delete initiation.valueLagMonths;
    const absent = compileAll(input);
    initiation.valueLagMonths = 24;
    const lag24 = compileAll(input);
    for (let m = 1; m <= 96; m++) {
      expect('oddsStep' in zero.frameAt(m)).toBe(false);
      expect('oddsStep' in absent.frameAt(m)).toBe(false);
      expect(absent.frameAt(m).id).toBe(zero.frameAt(m).id);
      // where the lag changes nothing, its frames have the ids of the key without o
      if (lag24.frameAt(m).oddsStep === undefined)
        expect(lag24.frameAt(m).id).toBe(zero.frameAt(m).id);
      else expect(lag24.frameAt(m).id).not.toBe(zero.frameAt(m).id);
    }
    expect(zero.changes()).toEqual([49]);
  });

  it("calls columns for a frame's two steps before the frame is assembled", () => {
    // A first compile interns the view; a second finds it at once, so its pre can be watched.
    const pre = compileAll(lagged).frameAt(1).view.pre;
    const spy = vi.spyOn(pre, 'columns');
    try {
      const clock = fakeClock();
      const c = compileTimeline(doc, {}, { ...ctx96, input: lagged, now: clock.now }, 'plan');
      expect(c.step(0)).toBe(false);
      expect(spy.mock.calls).toEqual([[0]]);
      expect(() => c.result()).toThrow(); // month 1 does not exist yet
      let first1 = -1;
      let units = 1;
      let done = false;
      while (!done) {
        done = c.step(0);
        units++;
        if (first1 < 0 && spy.mock.calls.some(([s]) => s === 1)) first1 = c.result().readyThrough();
      }
      expect(first1).toBe(48);
      expect(spy.mock.calls).toEqual([[0], [1]]);
      // one unit per month and one per new step
      expect(units).toBe(96 + 2);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('the odds step in the clocks', () => {
  const input = withCostStep(fundedMini(), monthFirstDay(fundedMini().asOf, 49));
  const statics = staticsOf(input);
  const base = oneMoneyTimeline(input, input.finance!);

  /** `base` with frames from month 49 on rewritten by `edit`, each with a new id. */
  function from49(tag: string, edit: (f: PolicyFrame) => PolicyFrame): PolicyTimeline {
    const frames = new Map<number, PolicyFrame>();
    return {
      frameAt: (m) => {
        if (m < 49) return base.frameAt(m);
        let f = frames.get(m);
        if (f === undefined) {
          const b = base.frameAt(m);
          frames.set(m, (f = { ...edit(b), id: frameIdOf(`odds-step|${tag}|${b.id}`) }));
        }
        return f;
      },
      changes: () => [...new Set([...base.changes(), 49])].sort((a, b) => a - b),
      touched: (m) => (m === 49 ? null : base.touched(m)),
      readyThrough: () => Number.MAX_SAFE_INTEGER
    };
  }

  it('reads start odds at the odds step and sizes at the cost step, ordinary and funded', () => {
    const T1 = from49('t1', (f) => ({ ...f, choiceStep: 1, oddsStep: 0 }));
    const T0 = from49('t0', (f) => ({ ...f, choiceStep: 0 }));
    const T2 = from49('t2', (f) => ({ ...f, choiceStep: 1 })); // odds at the cost step
    const pre = precomputeOf(input);
    let moved = 0;
    let sized = 0;
    for (let seed = 1; seed <= 3; seed++) {
      const sh = seedHash(seed);
      for (const lot of pre.candidates) {
        const one = ordinaryStart(statics, T1, 60, sh, lot, input.asOf, 0);
        expect(one).toEqual(ordinaryStart(statics, T0, 60, sh, lot, input.asOf, 0));
        const two = ordinaryStart(statics, T2, 60, sh, lot, input.asOf, 0);
        if (JSON.stringify(two) !== JSON.stringify(one)) moved++;
        // free since month 50's first day: every frame the clock reads is from month 49 on
        const r = monthFirstDay(input.asOf, 50);
        const spell: Spell = {
          lot,
          k: 0,
          stream: streamOf(sh, lotEntity(statics, lot), 0),
          r,
          existing: input.parcels.existingUnits[lot]
        };
        const c = kindClock(statics, T1, 60, sh, spell, 'market');
        const c0 = kindClock(statics, T0, 60, sh, spell, 'market');
        // the market's reference clock is the ordinary one: start odds at step 0 in both
        expect(c.keyDay).toBe(c0.keyDay);
        if (c.proto !== null) {
          expect(c.cstep).toBe(1);
          sized++;
        }
      }
    }
    expect(moved).toBeGreaterThan(0);
    expect(sized).toBeGreaterThan(0);
  });

  /**
   * The view of `base`'s frames with step 1's logits replaced by `logit` (every other column, the
   * choice and the parcels as they are): a frame on it with `choiceStep` 1 sizes at step 1 and reads
   * `logit` as its start odds.
   */
  function stepOneLogits(logit: Float64Array): ZoningView {
    const view = base.frameAt(1).view;
    const pre = view.pre;
    const patched: Precompute = {
      ...pre,
      columns: (s) => (s === 1 ? { ...pre.columns(1), logit } : pre.columns(s))
    };
    return { parcels: view.parcels, pre: patched };
  }

  it("pins the funded clocks' start odds to the odds step and their sizes to the cost step", () => {
    // T1 reads odds at step 0 and sizes at step 1. Tw is the same on a view whose step 1 carries
    // step 0's logits, with no odds step: the two clocks are equal, both kinds, only if every odds
    // read of `segOn` takes the odds step and every size read the cost step.
    const pre = precomputeOf(input);
    const view = stepOneLogits(pre.columns(0).logit);
    const T1 = from49('pin-t1', (f) => ({ ...f, choiceStep: 1, oddsStep: 0 }));
    const Tw = from49('pin-tw', (f) => ({ ...f, view, choiceStep: 1 }));
    const T2 = from49('pin-t2', (f) => ({ ...f, choiceStep: 1 })); // odds at the cost step
    const r = monthFirstDay(input.asOf, 50);
    let differ = 0;
    let sized = 0;
    for (let seed = 1; seed <= 3; seed++) {
      const sh = seedHash(seed);
      for (const lot of pre.candidates) {
        const spell: Spell = {
          lot,
          k: 0,
          stream: streamOf(sh, lotEntity(statics, lot), 0),
          r,
          existing: input.parcels.existingUnits[lot]
        };
        for (const kind of ['market', 'affordable'] as const) {
          const c = kindClock(statics, T1, 60, sh, spell, kind);
          expect(c).toEqual(kindClock(statics, Tw, 60, sh, spell, kind));
          if (c.proto !== null) {
            expect(c.cstep).toBe(1);
            sized++;
          }
          const two = kindClock(statics, T2, 60, sh, spell, kind);
          if (kind === 'affordable' && (two.T !== c.T || two.keyDay !== c.keyDay)) differ++;
        }
      }
    }
    // the affordable odds read z directly: at the cost step they would move
    expect(differ).toBeGreaterThan(0);
    expect(sized).toBeGreaterThan(0);
  });

  it("pins a waiting row's remake to the odds step's chance and the cost step's size", () => {
    // Step 1's logits all -Infinity: a frame reading its odds at step 1 sees no chance and lapses
    // every row; one reading them at step 0 (oddsStep 0) remakes rows its step-1 size can fund.
    const pre = precomputeOf(input);
    const none = new Float64Array(pre.columns(1).logit.length).fill(-Infinity);
    const view = stepOneLogits(none);
    const T1 = from49('remake-t1', (f) => ({ ...f, view, choiceStep: 1, oddsStep: 0 }));
    const T2 = from49('remake-t2', (f) => ({ ...f, view, choiceStep: 1 }));
    const lots = Array.from(pre.candidates);
    const remakes = (t: PolicyTimeline) => {
      const world = withFunding(createFundingSystem()).createWorld(statics, t, 1, NOWHERE);
      const { line } = fundOf(world);
      joinLine(
        line,
        1,
        lots.map((lot, j) => ({
          lot,
          kind: KIND_AFFORDABLE,
          applied: input.asOf,
          keyDay: input.asOf + j,
          key: lineKey(input.asOf + j, statics.rank[lot], 'affordable'),
          bundle: 'p',
          f: 0,
          btype: 0,
          cstep: 0,
          price: '',
          units: 1,
          stories: 1,
          level: 0,
          viewMonth: 1
        }))
      );
      const ctx = ctxAt(world, t, 60);
      const fm = frameMoney(t, ctx.frame);
      const out: { lapsed: boolean; cstep: number }[] = [];
      for (let i = 0; i < line.n; i++)
        out.push({ lapsed: remakeRow(ctx, fm, line, i), cstep: line.cstep[i] });
      return out;
    };
    const one = remakes(T1);
    const two = remakes(T2);
    expect(two.every((x) => x.lapsed)).toBe(true);
    const kept = one.filter((x) => !x.lapsed);
    expect(kept.length).toBeGreaterThan(0);
    // a kept row is sized at the cost step
    for (const x of kept) expect(x.cstep).toBe(1);
  });

  /** A hand-made `StepCtx` for `month` (no starts, no displacement). */
  function ctxAt(world: World, t: PolicyTimeline, month: number): StepCtx {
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
      timeline: t,
      frame: t.frameAt(month),
      month,
      seed: 1,
      out: NOWHERE,
      firstDay: monthFirstDay(statics.asOf, month),
      lastDay: monthLastDay(statics.asOf, month),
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
  }

  it('replans every free lot when only the odds step changes', () => {
    const plain = withCostStep(miniCompileCtx().input, monthFirstDay(asOf, 49));
    const f1: PolicyFrame = { ...frameOf(plain), id: 1, choiceStep: 1 };
    const f2: PolicyFrame = { ...f1, id: 2, oddsStep: 0 };
    // touched is empty: no lot's row or zoning moves, only the odds step
    const t = changingAt(2, f1, f2, new Int32Array(0));
    const st = staticsOf(plain);
    const through = 120;
    let checked = 0;
    for (let seed = 1; seed <= 3; seed++) {
      const once = new Recorder();
      const w = runWorld(st, t, seed, through, once);
      const rebuilt = new Recorder();
      runWorld(st, t, seed, through, rebuilt, { rebuildEvery: 1 });
      // a due list planned once and replanned at month 2 gives what one rebuilt each month gives
      expect(once.events).toEqual(rebuilt.events);
      const sh = seedHash(seed);
      for (const e of once.events) {
        if (e.kind !== 'start' || e.month < 2) continue;
        // a first start on a lot free since the dataset date
        if (w.projects.sub[e.row] !== 0) continue;
        const lot = w.projects.src[e.row];
        const s = ordinaryStart(st, t, 2, sh, lot, plain.asOf, 0);
        const old = ordinaryStart(st, changingAt(2, f1, f1, null), 2, sh, lot, plain.asOf, 0);
        if (s === null || old === null || s.day === old.day) continue;
        expect(e.day).toBe(s.day);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(0);
  });
});
