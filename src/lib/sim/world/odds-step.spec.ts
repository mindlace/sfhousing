// The odds step (contracts S1): start odds read the cost step in force `valueLagMonths` before the
// month, sizes the one in force on its first day; a frame keeps `oddsStep` only where they differ.
import { describe, expect, it, vi } from 'vitest';
import type { SimInput } from '$lib/sim/world/input/types';
import { reconcilePolicy4 } from '$lib/timeline/reconcile4';
import { monthFirstDay } from './months';
import { compileTimeline } from './policy/compile';
import type { PolicyTimeline } from './policy/frame';
import { fakeClock, miniCompileCtx } from './policy/test/compile-fixtures';
import { miniDoc } from './policy/test/fixtures';
import { oddsStepOf } from './rates';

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
