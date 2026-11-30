// A money-only policy change replans no lot's due list (world.ts policyChanged): the property the
// funded-month speed test rests on. Untimed.
import { describe, expect, it } from 'vitest';
import type { Calibration } from '$lib/timelapse/types';
import { reconcilePolicy4 } from '$lib/timeline/reconcile4';
import { DEFAULT_POLICY4, type SimPolicy4 } from '$lib/timeline/policy4';
import { monthFirstDay } from '../months';
import type { CompileCtx } from '../policy/compile';
import type { PolicyTimeline } from '../policy/frame';
import { staticsOf } from '../statics';
import { changingAt } from '../test/timeline';
import type { Due, World } from '../types';
import { withMoney } from '../world';
import { createMoneySystem } from './system';
import { MONEY_MONTHS, MoneyRecorder, moneyCtx, moneyTimeline } from './test/system';

// Month 5, not 13: the mini city starts every lot it can by month 9, so from then on no free lot is
// left to replan and the control below could not show a drop.
const MONTH = 5;
const SEED = 7;

/** `inner` that records the entity of every `drop` made before the first `take`. */
function spyDue(inner: Due): { due: Due; dropsBeforeTake: number[] } {
  const dropsBeforeTake: number[] = [];
  let taken = false;
  const due: Due = {
    take(month) {
      taken = true;
      return inner.take(month);
    },
    put: (entity, month) => inner.put(entity, month),
    drop(entity) {
      if (!taken) dropsBeforeTake.push(entity);
      inner.drop(entity);
    }
  };
  return { due, dropsBeforeTake };
}

const mini = moneyCtx();
const finance = mini.input.finance!;
const asOf = mini.input.asOf;
// The mini calibration offers no funding preset and names no baseline pools, so a scale entry would
// be reconciled away: the calibration here names the finance fixture's pools as its baseline, and
// the document switches one State round pool off (a scale of 0) from month M.
const cal = {
  ...mini.input.calibration,
  baselineFunding: { pools: finance.pools, programmes: finance.programmes }
} as unknown as Calibration;
const ctx: CompileCtx = { ...mini, input: { ...mini.input, calibration: cal } };
const OFF_POOL = 'state-ahsc';
const from = monthFirstDay(asOf, MONTH);
const authored: SimPolicy4 = {
  ...DEFAULT_POLICY4,
  kinds: {
    ...DEFAULT_POLICY4.kinds,
    money: [
      {
        id: 'baseline',
        label: 'City funding scale',
        preset: null,
        on: true,
        where: { tag: 'baseline' },
        spans: [
          { from, to: null, what: { tag: 'scales', entries: [{ pool: OFF_POOL, from, scale: 0 }] } }
        ]
      }
    ]
  }
};
const doc = reconcilePolicy4(authored, cal, asOf).doc;
const timeline = moneyTimeline(doc, ctx);

/** A world stepped through month `MONTH - 1` on `timeline`, then step `MONTH` on `stepTimeline`, spied. */
function monthStep(stepTimeline: PolicyTimeline): { dropsBeforeTake: number[]; world: World } {
  const statics = staticsOf(ctx.input);
  const m = withMoney(createMoneySystem());
  const out = new MoneyRecorder();
  const world = m.createWorld(statics, timeline, SEED, out);
  const due = m.planDue(world, statics, timeline, SEED, MONEY_MONTHS);
  for (let month = 1; month < MONTH; month++) m.step(world, due, statics, timeline, SEED, out);
  const spy = spyDue(due);
  m.step(world, spy.due, statics, stepTimeline, SEED, out);
  return { dropsBeforeTake: spy.dropsBeforeTake, world };
}

describe('a money-only month', () => {
  it('a money policy from month M changes the frame and touches no lot', () => {
    const before = timeline.frameAt(MONTH - 1);
    const after = timeline.frameAt(MONTH);
    expect(timeline.changes()).toContain(MONTH);
    expect(timeline.touched(MONTH)).toHaveLength(0);
    expect(after.view).toBe(before.view);
    expect(after.market).toBe(before.market);
    expect(after.choiceStep).toBe(before.choiceStep);
    expect(after.oddsStep).toBe(before.oddsStep);
    expect(after.finance).not.toEqual(before.finance);
  });

  it('the step at a money-only change drops nothing before it takes', () => {
    const { dropsBeforeTake, world } = monthStep(timeline);
    expect(world.month).toBe(MONTH);
    expect(dropsBeforeTake).toEqual([]);
  });

  it('control: the same step with every lot touched replans', () => {
    const all = changingAt(MONTH, timeline.frameAt(MONTH - 1), timeline.frameAt(MONTH), null);
    const { dropsBeforeTake } = monthStep(all);
    expect(dropsBeforeTake.length).toBeGreaterThan(0);
  });
});
