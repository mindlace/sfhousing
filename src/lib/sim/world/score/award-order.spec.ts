// Under rounds a funded row's 'award' comes in an earlier step than its completion (it closes, then
// builds); the series still counts, not throws on, a funded row that completes without one.
import { beforeAll, describe, expect, it } from 'vitest';
import { tierContext } from '$lib/sim/world/score/finance';
import type { SimInput } from '$lib/sim/world/input/types';
import { moneyCtx, moneyTimeline } from '../money/test/system';
import type { PolicyTimeline } from '../policy/frame';
import { miniDoc } from '../policy/test/fixtures';
import { scheduleAt } from '../read';
import { staticsOf, type Statics } from '../statics';
import { NO_DAY, type World, type WorldEvent } from '../types';
import { createWorldSeries, extrasOf } from './series';
import { horizonOf } from './statics';
import { feedFunded, timelineStatics } from './test/feed';
import { tierSeries } from './test/oracles';
import type { ScoreStatics, WorldSeries } from './types';

const MONTHS = 240;

interface Fed {
  series: WorldSeries;
  world: World;
  /** Every event in the order the series got it, with the model month that sent it. */
  events: { e: WorldEvent; month: number }[];
}

describe('award order under rounds', () => {
  let input: SimInput;
  let statics: Statics;
  let timeline: PolicyTimeline;
  let score: ScoreStatics;
  const fed = new Map<string, Fed>();
  const feed = (seed = 1, drop = false): Fed => {
    const key = `${seed}|${drop}`;
    let r = fed.get(key);
    if (r !== undefined) return r;
    const series = createWorldSeries(score);
    const events: Fed['events'] = [];
    const into: WorldSeries = drop
      ? { ...series, add: (e, w, s) => (e.kind === 'award' ? undefined : series.add(e, w, s)) }
      : series;
    const got = feedFunded(statics, timeline, seed, MONTHS, into, (e, _w, m) =>
      events.push({ e, month: m })
    );
    r = { series, world: got.world, events };
    fed.set(key, r);
    return r;
  };

  beforeAll(() => {
    const ctx = moneyCtx({ months: MONTHS });
    input = ctx.input;
    statics = staticsOf(input);
    timeline = moneyTimeline(miniDoc(), ctx);
    score = timelineStatics(input, timeline, MONTHS);
  });

  it("every funded row's award precedes its completion", () => {
    const H = horizonOf(score);
    let checked = 0;
    for (const seed of [1, 2, 3]) {
      const r = feed(seed);
      const awardMonth = new Map<number, number>();
      for (const { e, month } of r.events) {
        if (e.kind === 'award' && month > 0) awardMonth.set(e.row, month);
      }
      for (const { e, month } of r.events) {
        if (e.kind !== 'end' || e.how !== 'complete') continue;
        const at = awardMonth.get(e.row);
        if (at === undefined) continue;
        expect(at).toBeLessThan(month);
        if (e.day <= H) checked++;
      }
      expect(extrasOf(r.series).unawarded()).toBe(0);
    }
    // Not degenerate: some in-run award whose row completes inside the horizon.
    expect(checked).toBeGreaterThan(0);
  });

  it("a funded row completing without its 'award' is counted, not thrown", () => {
    const r = feed(1, true);
    const withAward = feed(1);
    const last = score.lastIndex;
    let funded = 0;
    for (let row = 0; row < r.world.projects.n; row++) {
      if (r.world.projects.funded[row] === 1 && r.series.data().done[row] !== NO_DAY) {
        // Only rows whose 'award' was dropped (in the run) are missing one.
        if (r.events.some((v) => v.e.kind === 'award' && v.e.row === row)) funded++;
      }
    }
    expect(funded).toBeGreaterThan(0);
    expect(extrasOf(r.series).unawarded()).toBe(funded);
    // Filed by the completion month's definitions: the programmes never change here, so the
    // tiers are those of the fed run and of the schedules at the horizon.
    const tiers = extrasOf(r.series).tiers(0, last);
    expect(tiers).toEqual(extrasOf(withAward.series).tiers(0, last));
    const H = horizonOf(score);
    const schedules = [];
    for (let row = 0; row < r.world.projects.n; row++) {
      const sc = scheduleAt(r.world, statics, row, H);
      if (sc) schedules.push(sc);
    }
    expect(tiers).toEqual(tierSeries(schedules, tierContext(input), input.asOf, H, score.months));
  });
});
