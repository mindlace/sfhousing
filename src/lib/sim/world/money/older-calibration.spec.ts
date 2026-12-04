// An older dataset's calibration: no affordable model, no rounds, and the four retired keys
// (affordableRoutes, a pool's lapse and holdYears, baselineFunding.roster), which the parser drops
// unread. A published policy on such a dataset runs with no public money: shown by a run of the
// mini world, not by the track alone. Every number is a test value (tier 4).
import { describe, expect, it } from 'vitest';
import { DEFAULT_POLICY4 } from '$lib/timeline/policy4';
import { parseCalibration } from '$lib/timelapse/model';
import type { InFlightProject } from '$lib/timelapse/projects';
import type { Calibration } from '$lib/timelapse/types';
import { MINI_PROJECTS } from '../fixtures/mini-projects';
import { miniAffordable } from '../fixtures/money-mini';
import type { SimInput } from '../input/types';
import type { CompileCtx } from '../policy/compile';
import { staticsOf } from '../statics';
import { horizonMonth } from '../test/run';
import { FIN_NONE, ORIGIN_PIPELINE, type World } from '../types';
import { moneyCtx, moneyRun, moneyTimeline } from './test/system';

type Finance = NonNullable<SimInput['finance']>;

const PROVENANCE = {
  tier: 4,
  label: 'A test value (invented)',
  sources: [{ label: 'test', url: 'https://example.invalid' }],
  method: 'Invented for this test.'
};

/**
 * The mini calibration of `moneyCtx()` as JSON, with `affordable` and `rounds` deleted, the
 * baseline funding its finance's pools and programmes (the mini calibration has none of its own),
 * and the four retired keys added, through `parseCalibration`.
 */
function olderCalibration(ctx: CompileCtx): Calibration {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const json: any = JSON.parse(JSON.stringify(ctx.input.calibration));
  delete json.affordable;
  delete json.rounds;
  const { pools, programmes } = ctx.input.finance!;
  json.baselineFunding = JSON.parse(
    JSON.stringify({
      pools,
      programmes,
      provenance: Array.from({ length: pools.length + 1 }, () => PROVENANCE),
      check: { impliedHomesPerYear: 0, observedHomesPerYear: 0, provenance: PROVENANCE }
    })
  );
  json.affordableRoutes = {
    discretionary: 0.6,
    streamlined: 0.3,
    permitOnly: 0.1,
    provenance: PROVENANCE
  };
  for (const pool of json.baselineFunding.pools) {
    pool.lapse = 'yearly';
    pool.holdYears = 1.5;
  }
  json.baselineFunding.roster = {
    homes: 9421,
    developments: 38,
    asOf: '2025-07-01',
    provenance: { ...PROVENANCE, n: 6 }
  };
  return parseCalibration(json);
}

/** `moneyCtx`'s input to the horizon, with the older calibration and finance without rounds. */
function olderCtx(projects?: Record<string, Partial<InFlightProject>>): CompileCtx {
  // the window runs to the horizon: the whole window a published policy is run over
  const months = horizonMonth(moneyCtx().input.asOf);
  const ctx = moneyCtx({ projects, months });
  const finance: Finance = { ...ctx.input.finance! };
  delete finance.rounds;
  delete finance.roundSetting;
  return {
    ...ctx,
    input: { ...ctx.input, calibration: olderCalibration(ctx), finance }
  };
}

function run(ctx: CompileCtx) {
  return moneyRun(ctx, moneyTimeline(DEFAULT_POLICY4, ctx), 1, horizonMonth(ctx.input.asOf));
}

/** The row of the recorded project `id`; -1 when it has none. */
function rowOf(world: World, ctx: CompileCtx, id: string): number {
  const statics = staticsOf(ctx.input);
  const p = world.projects;
  for (let r = 0; r < p.n; r++) {
    if (p.origin[r] === ORIGIN_PIPELINE && statics.projects[p.src[r]].id === id) return r;
  }
  return -1;
}

describe('an older calibration runs with no public money', () => {
  it('steps the mini world over the whole window with nothing thrown', () => {
    const ctx = olderCtx();
    expect(ctx.input.calibration.baselineFunding).toBeDefined();
    expect(() => run(ctx)).not.toThrow();
  });

  it("sends no 'round', 'committed' or 'award' event and no ledger event", () => {
    const { rec, ledger } = run(olderCtx());
    const money = rec.events.filter(
      (e) => e.kind === 'round' || e.kind === 'committed' || e.kind === 'award'
    );
    expect(money).toEqual([]);
    expect(ledger).toEqual([]);
  });

  it('builds a recorded project with affordable as one with none', () => {
    const id = MINI_PROJECTS.permitIssued;
    const withCtx = olderCtx({ [id]: { affordable: { ...miniAffordable()[1] } } });
    const withoutCtx: CompileCtx = {
      ...withCtx,
      input: {
        ...withCtx.input,
        projects: withCtx.input.projects.map((p) => {
          if (p.id !== id) return p;
          const { affordable: _affordable, ...rest } = p;
          return rest;
        })
      }
    };
    expect(withCtx.input.projects.find((p) => p.id === id)!.affordable).toBeDefined();
    const a = run(withCtx);
    const b = run(withoutCtx);
    const rowA = rowOf(a.world, withCtx, id);
    const rowB = rowOf(b.world, withoutCtx, id);
    expect(rowA).toBeGreaterThanOrEqual(0);
    expect(rowB).toBeGreaterThanOrEqual(0);
    const stages = (events: typeof a.rec.events, row: number) =>
      events
        .filter((e) => e.row === row && (e.kind === 'enter' || e.kind === 'end'))
        .map((e) => [e.kind, e.day]);
    expect(stages(a.rec.events, rowA).length).toBeGreaterThan(0);
    expect(stages(a.rec.events, rowA)).toEqual(stages(b.rec.events, rowB));
    expect(a.world.projects.fin[rowA]).toBe(FIN_NONE);
    expect(b.world.projects.fin[rowB]).toBe(FIN_NONE);
  });
});
