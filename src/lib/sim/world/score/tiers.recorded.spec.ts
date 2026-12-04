// Ruling closing-34: an affordable row's income tiers are filed by its programmes, whatever its
// origin (a simulated row, a recorded project, an affordable phase). The market pipeline rule, the
// Planning record's affordable count as unrecorded and the rest above moderate, is a market
// project's alone.
import { beforeAll, describe, expect, it } from 'vitest';
import { miniAffordable, miniFinance } from '$lib/sim/world/fixtures/money-mini';
import { MINI_PROJECTS as P } from '$lib/sim/world/fixtures/mini-projects';
import type { TierUnits } from '$lib/timelapse/types';
import { moneyCtx, moneyTimeline } from '../money/test/system';
import { miniDoc } from '../policy/test/fixtures';
import { scheduleAt, tierScheduleAt } from '../read';
import { staticsOf, type Statics } from '../statics';
import { miniInput } from '../test/mini';
import { ORIGIN_PHASE, ORIGIN_PIPELINE, type World } from '../types';
import { splitByShares, tierContext, type TierCtx } from './finance';
import { createWorldSeries, extrasOf } from './series';
import { horizonOf } from './statics';
import { feedFunded, timelineStatics } from './test/feed';
import { tierSeries } from './test/oracles';
import type { ScoreStatics, WorldSeries } from './types';

const [WAITING, AWARD, OWN] = miniAffordable();

/** Every mini programme's tiers (test values): any mix of them is this mix. */
const MIX = { ...miniFinance().programmes[0].tiers!, unrecorded: 0 };

const sumOf = (t: TierUnits) => t.veryLow + t.low + t.moderate + t.aboveModerate + t.unrecorded;

const unentitled2 = miniInput().projects.find((p) => p.id === P.unentitled2)!;

/**
 * The recorded rows of each case. (a) permitFiled loaded awarded, built in the run; (b)
 * permitIssued loaded in construction with a bond award; (c) construction loaded in construction
 * with none, City-backed; (d) the first affordable phase of unentitled2; (e) crossCell, a
 * sponsor's own loaded in construction with no award, so no programme; (f) linked, loaded in
 * construction with a bond award and no Planning count; (g) sharedFirst, a market row whose
 * Planning record counts 1 affordable home. (a) to (e) carry a Planning count the rule ignores.
 */
const PROJECTS = {
  [P.permitFiled]: { affordableHomes: 2, affordable: { ...AWARD } },
  [P.permitIssued]: {
    stage: 'construction' as const,
    affordableHomes: 4,
    affordable: { ...AWARD, cityCommitted: 0 }
  },
  [P.construction]: { affordableHomes: 60, affordable: { ...WAITING, cityCommitted: 0 } },
  [P.unentitled2]: {
    affordableHomes: 150,
    phases: unentitled2.phases!.map((ph) => ({ ...ph, affordable: true }))
  },
  [P.crossCell]: { stage: 'construction' as const, affordableHomes: 48, affordable: { ...OWN } },
  [P.linked]: { stage: 'construction' as const, affordable: { ...AWARD, cityCommitted: 0 } },
  [P.sharedFirst]: { affordableHomes: 1 }
};

describe('the tiers of a recorded row', () => {
  let statics: Statics;
  let score: ScoreStatics;
  let series: WorldSeries;
  let world: World;
  let ctx: TierCtx;
  let asOf: number;

  beforeAll(() => {
    const c = moneyCtx({ projects: PROJECTS });
    const timeline = moneyTimeline(miniDoc(), c);
    statics = staticsOf(c.input);
    score = timelineStatics(c.input, timeline, c.windowMonths);
    series = createWorldSeries(score);
    world = feedFunded(statics, timeline, 1, c.windowMonths, series).world;
    ctx = tierContext(c.input);
    asOf = c.input.asOf;
  });

  /** The row of recorded project `id` (its phase `sub` for a phase). */
  function rowOf(id: string, sub = 0): number {
    const p = world.projects;
    for (let r = 0; r < p.n; r++) {
      const origin = p.origin[r];
      if (origin !== ORIGIN_PIPELINE && origin !== ORIGIN_PHASE) continue;
      if (statics.projects[p.src[r]].id === id && p.sub[r] === sub) return r;
    }
    throw new Error(`no row for ${id} ${sub}`);
  }

  /**
   * What the series filed for `row` by the last month, gross (its existing homes netted at a
   * construction start in the run added back): the series' tiers less every other row's.
   */
  function filedFor(row: number): TierUnits {
    const H = horizonOf(score);
    const last = score.lastIndex;
    expect(series.finalThrough()).toBe(last);
    const all = extrasOf(series).tiers(0, last)[last];
    const others = [];
    for (let r = 0; r < world.projects.n; r++) {
      if (r === row) continue;
      const sc = tierScheduleAt(world, statics, r, H);
      if (sc) others.push(sc);
    }
    const rest = tierSeries(others, ctx, asOf, H, score.months)[last];
    const sc = scheduleAt(world, statics, row, H)!;
    expect(sc.end.kind).toBe('complete');
    const c = sc.entered.construction;
    const netted = c !== undefined && c > asOf ? sc.existingUnits : 0;
    return {
      veryLow: all.veryLow - rest.veryLow,
      low: all.low - rest.low,
      moderate: all.moderate - rest.moderate,
      aboveModerate: all.aboveModerate - rest.aboveModerate + netted,
      unrecorded: all.unrecorded - rest.unrecorded
    };
  }

  /** The row's final homes. */
  const homesOf = (row: number) => world.projects.units[row];

  /** Checks `row` is affordable with programmes and filed by their mix, summing to its homes. */
  function byMix(row: number): TierUnits {
    const p = world.projects;
    expect(p.kind[row]).toBe(1);
    expect(p.programmes[row]).not.toBe('');
    const got = filedFor(row);
    expect(sumOf(got)).toBe(homesOf(row));
    expect(got).toEqual(splitByShares(homesOf(row), MIX));
    return got;
  }

  it('(a) one loaded awarded and built in the run is filed by its programmes', () => {
    const row = rowOf(P.permitFiled);
    expect(world.projects.funded[row]).toBe(1);
    // Built in the run: it enters construction after the dataset date.
    const c = scheduleAt(world, statics, row, horizonOf(score))!.entered.construction;
    expect(c).toBeGreaterThan(asOf);
    byMix(row);
  });

  it('(b) one loaded in construction with a bond award is filed by its programmes', () => {
    const row = rowOf(P.permitIssued);
    expect(world.projects.funded[row]).toBe(1);
    byMix(row);
  });

  it('(c) one loaded in construction with no award, City-backed, is filed by its programmes', () => {
    const row = rowOf(P.construction);
    expect(world.projects.funded[row]).toBe(0);
    expect(world.projects.backing[row]).toBe(1);
    const got = byMix(row);
    // Not degenerate: 60 homes put some in every tier of the mix.
    expect(got.veryLow).toBeGreaterThan(0);
    expect(got.unrecorded).toBe(0);
  });

  it('(d) an affordable phase is filed by its programmes', () => {
    byMix(rowOf(P.unentitled2, 1));
  });

  it('(e) a recorded affordable row with no programme is all unrecorded', () => {
    const row = rowOf(P.crossCell);
    expect(world.projects.kind[row]).toBe(1);
    expect(world.projects.programmes[row]).toBe('');
    const u = homesOf(row);
    expect(filedFor(row)).toEqual({
      veryLow: 0,
      low: 0,
      moderate: 0,
      aboveModerate: 0,
      unrecorded: u
    });
  });

  it('(f) one whose record has no Planning count has no home above moderate but by its mix', () => {
    const row = rowOf(P.linked);
    expect(statics.projects[world.projects.src[row]].affordableHomes ?? null).toBeNull();
    const got = byMix(row);
    expect(got.aboveModerate).toBe(splitByShares(homesOf(row), MIX).aboveModerate);
    expect(got.aboveModerate).toBeLessThan(homesOf(row));
  });

  it("(g) a market pipeline row is filed by its Planning record's count", () => {
    const row = rowOf(P.sharedFirst);
    expect(world.projects.kind[row]).toBe(0);
    const u = homesOf(row);
    const got = filedFor(row);
    expect(sumOf(got)).toBe(u);
    expect(got).toEqual({ veryLow: 0, low: 0, moderate: 0, aboveModerate: u - 1, unrecorded: 1 });
  });
});
