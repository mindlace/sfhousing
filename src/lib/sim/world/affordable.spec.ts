import { describe, expect, it } from 'vitest';
import type { ParcelId } from '$lib/data/parcel';
import {
  allowedCount,
  capFrom,
  capHomes,
  optionHomes,
  type ChoiceRule
} from '$lib/sim/choice/choose';
import { bonusEnvelope, pickBonus, priceStepOf } from '$lib/sim/choice/bonus';
import type { BonusCohort, BonusModel } from '$lib/sim/choice/types';
import type { SimInput } from '$lib/sim/world/input/types';
import { P, drawOn, seedHash, streamOf } from '$lib/sim/world/rules/rng';
import {
  addedStoriesOf,
  affordableBuilding,
  affordableUpTo,
  bonusArgOf,
  ruleOf,
  sizeIn,
  type SizeBonus
} from './affordable';
import { ensureLot } from './columns';
import { bonusModel, withBonus } from './fixtures/bonus-fixture';
import { lotEntity } from './rates';
import { LOT_DONE, LOT_FREE, LOT_HELD, LOT_LIVE } from './types';
import { DueList, planCtx } from './due';
import { emptyWorld } from './columns';
import { staticsOf } from './statics';
import { compileTimeline } from './policy/compile';
import type { PolicyTimeline, ZoningView } from './policy/frame';
import { miniCompileCtx } from './policy/test/compile-fixtures';
import { miniDoc } from './policy/test/fixtures';
import { miniInput } from './test/mini';
import { Recorder, runWorld } from './test/run';
import { oneFrame, frameOf, viewOf } from './test/timeline';
import {
  BACKING_CITY,
  BACKING_NONE,
  BACKING_OWN,
  FIN_AWARDED,
  FIN_BUILDING,
  FIN_COMMITTED,
  FIN_NONE,
  FIN_SEEKING,
  type StepCtx
} from './types';

it('the constants have the values E1 gives', () => {
  expect([BACKING_NONE, BACKING_CITY, BACKING_OWN]).toEqual([0, 1, 2]);
  expect([FIN_NONE, FIN_SEEKING, FIN_COMMITTED, FIN_AWARDED, FIN_BUILDING]).toEqual([
    0, 1, 2, 3, 4
  ]);
});

const SEED = 11;
const plain = miniInput();
/** A planning context on month 1 of `input`'s one frame, with `statics`. */
function ctxOf(input = plain, frameOpts = {}) {
  const statics = staticsOf(input);
  const timeline = oneFrame(frameOf(input, frameOpts));
  return { ctx: planCtx(emptyWorld(0), new DueList(10), statics, timeline, SEED), statics };
}
const lotsOf = (input = plain) => Array.from({ length: input.parcels.count }, (_, i) => i);

function wantOf(ctx: StepCtx, lot: number, k: number, existing: number) {
  const view = ctx.frame.view;
  const stream = streamOf(seedHash(SEED), lotEntity(ctx.statics, lot), k);
  return sizeIn(
    view,
    ctx.frame.choiceStep,
    lot,
    existing,
    drawOn(stream, P.SIZE, 0),
    ruleOf(view, 'affordable'),
    bonusArgOf(ctx.frame, ctx.statics, lot, drawOn(stream, P.BONUS, 0), 'affordable')
  );
}
const asBuilding = (w: ReturnType<typeof wantOf>) =>
  w === null ? null : { f: w.f, units: w.units, stories: w.stories };

describe('affordableBuilding', () => {
  it("is sizeIn for the affordable cohort on the lot's own draws at the month's cost step", () => {
    const { ctx } = ctxOf();
    let found = 0;
    for (const lot of lotsOf()) {
      const want = wantOf(ctx, lot, 0, ctx.frame.view.parcels.existingUnits[lot]);
      expect(affordableBuilding(ctx, lot)).toEqual(asBuilding(want));
      if (want !== null) found++;
    }
    expect(found).toBeGreaterThanOrEqual(5);
  });

  it("reads the lot's attempt and 0 existing homes once demolished", () => {
    const { ctx } = ctxOf();
    let differs = 0;
    for (const lot of lotsOf()) {
      const row = ensureLot(ctx.world.lots, lot, 0);
      ctx.world.lots.k[row] = 2;
      ctx.world.lots.demolished[row] = 1;
      const got = affordableBuilding(ctx, lot);
      expect(got).toEqual(asBuilding(wantOf(ctx, lot, 2, 0)));
      if (
        JSON.stringify(got) !==
        JSON.stringify(asBuilding(wantOf(ctx, lot, 0, ctx.frame.view.parcels.existingUnits[lot])))
      )
        differs++;
    }
    expect(differs).toBeGreaterThan(0);
  });

  it('reads the frame of ctx.month: a frame with another choiceStep sizes at that step', () => {
    const base = ctxOf().ctx;
    const steps = base.frame.view.pre.choice.from.length;
    const other = (base.frame.choiceStep ?? base.frame.view.pre.choiceStep) === 0 ? steps - 1 : 0;
    const { ctx } = ctxOf(plain, {});
    const stepped = { ...ctx, frame: { ...ctx.frame, choiceStep: other } };
    for (const lot of lotsOf())
      expect(affordableBuilding(stepped, lot)).toEqual(
        asBuilding(wantOf(stepped, lot, 0, stepped.frame.view.parcels.existingUnits[lot]))
      );
  });

  it('takes the affordable bonus: some building is above its limit', () => {
    const input = withBonus(plain, bonusModel({ affordableTakeUp: 1, localProgramStacks: true }));
    const { ctx } = ctxOf(input);
    const t = ctx.frame.view.pre.choice.t;
    let above = 0;
    for (const lot of lotsOf(input)) {
      const b = affordableBuilding(ctx, lot);
      expect(b).toEqual(asBuilding(wantOf(ctx, lot, 0, input.parcels.existingUnits[lot])));
      if (b !== null && b.f >= allowedCount(t, lot, input.parcels.envelopeStories[lot])) above++;
    }
    expect(above).toBeGreaterThan(0);
  });

  it('is null on a lot that is held, live or done', () => {
    const { ctx } = ctxOf();
    const lot = lotsOf().find((x) => affordableBuilding(ctx, x) !== null)!;
    const row = ensureLot(ctx.world.lots, lot, 0);
    expect(ctx.world.lots.state[row]).toBe(LOT_FREE);
    for (const state of [LOT_HELD, LOT_LIVE, LOT_DONE]) {
      ctx.world.lots.state[row] = state;
      expect(affordableBuilding(ctx, lot)).toBeNull();
    }
  });
});

describe('affordableUpTo', () => {
  /** The brute-force in-limit answer. */
  function bruteForce(ctx: StepCtx, lot: number, homes: number) {
    const view = ctx.frame.view;
    const p = view.parcels;
    const t = view.pre.choice.t;
    const existing = p.existingUnits[lot];
    const cap = capFrom(p.fzpCap[lot]);
    let best = -1;
    let most = existing;
    const n = allowedCount(t, lot, p.envelopeStories[lot]);
    for (let k = 0; k < n; k++) {
      const h = optionHomes(t, t.offset[lot] + k, cap, existing);
      if (h > most && h <= homes) {
        best = k;
        most = h;
      }
    }
    return best < 0 ? null : { f: best, units: most, stories: t.stories[t.offset[lot] + best] };
  }

  it('is the in-limit option of the most homes at most `homes`, first on a tie', () => {
    const { ctx } = ctxOf();
    let some = 0;
    for (const lot of lotsOf())
      for (const homes of [1, 3, 8, 20, 60, 1000]) {
        const got = affordableUpTo(ctx, lot, homes);
        expect(got).toEqual(bruteForce(ctx, lot, homes));
        if (got !== null) some++;
      }
    expect(some).toBeGreaterThan(0);
  });

  it('is null when no gaining option has at most `homes` homes', () => {
    const { ctx } = ctxOf();
    for (const lot of lotsOf()) expect(affordableUpTo(ctx, lot, 0)).toBeNull();
  });

  it("adds the affordable bonus envelope's options where the bonus model opens the lot", () => {
    const input = withBonus(plain, bonusModel({ localProgramStacks: true }));
    const { ctx } = ctxOf(input);
    const m = ctx.frame.calibration.bonus!;
    const view = ctx.frame.view;
    const p = view.parcels;
    const choice = view.pre.choice;
    const t = choice.t;
    let above = 0;
    for (const lot of lotsOf(input)) {
      const existing = p.existingUnits[lot];
      const limit = p.envelopeStories[lot];
      const cap = capFrom(p.fzpCap[lot]);
      const env = bonusEnvelope(
        t,
        lot,
        limit,
        cap,
        existing,
        m.room.affordable,
        m.storyRoom,
        priceStepOf(choice, ctx.frame.choiceStep ?? view.pre.choiceStep),
        addedStoriesOf(bonusArgOf(ctx.frame, ctx.statics, lot, 0, 'affordable'))
      );
      if (env === null) continue;
      const got = affordableUpTo(ctx, lot, env.cap);
      const allowed = allowedCount(t, lot, limit);
      // brute force over the in-limit options and the envelope's
      let best = -1;
      let most = existing;
      const upTo = allowedCount(t, lot, env.stories);
      for (let k = 0; k < upTo; k++) {
        const h =
          k < allowed
            ? optionHomes(t, t.offset[lot] + k, cap, existing)
            : capHomes(t.homes[t.offset[lot] + k], env.cap, existing);
        if (h > most && h <= env.cap) {
          best = k;
          most = h;
        }
      }
      expect(got).toEqual(
        best < 0 ? null : { f: best, units: most, stories: t.stories[t.offset[lot] + best] }
      );
      if (got !== null && got.f >= allowed) above++;
    }
    expect(above).toBeGreaterThan(0);
  });

  it('keeps to the limit on a lot the bonus model does not open', () => {
    const input = withBonus(plain, bonusModel({ localProgramStacks: false }));
    const { ctx, statics } = ctxOf(input);
    const closed = {
      ...ctx,
      statics: { ...statics, localProgram: new Uint8Array(input.parcels.count).fill(1) }
    };
    const t = closed.frame.view.pre.choice.t;
    for (const lot of lotsOf(input)) {
      const got = affordableUpTo(closed, lot, 100000);
      if (got !== null)
        expect(got.f).toBeLessThan(allowedCount(t, lot, input.parcels.envelopeStories[lot]));
      expect(got).toEqual(bruteForce(closed, lot, 100000));
    }
  });

  it('is null on a lot that is not free', () => {
    const { ctx } = ctxOf();
    const lot = lotsOf().find((x) => affordableUpTo(ctx, x, 100000) !== null)!;
    const row = ensureLot(ctx.world.lots, lot, 0);
    ctx.world.lots.state[row] = LOT_LIVE;
    expect(affordableUpTo(ctx, lot, 100000)).toBeNull();
  });
});

// Moved from funding/funded-size.spec.ts (removed with the line): the bonus and the near-transit
// envelope in `bonusArgOf` and `sizeIn`, on the plain mini input.
describe('the bonus in sizeIn', () => {
  const COHORTS: readonly BonusCohort[] = ['market', 'affordable'];
  const RULES: readonly ChoiceRule[] = ['market', 'most-homes'];
  const DRAWS = [0.01, 0.2, 0.45, 0.7, 0.95];
  const LIMIT = 5;

  /** A new input whose every lot's story limit is at most `stories` (copied `envelopeStories`). */
  function limitedAll(input: SimInput, stories: number): SimInput {
    const envelopeStories = input.parcels.envelopeStories.map((s) => Math.min(s, stories));
    return { ...input, parcels: { ...input.parcels, envelopeStories } };
  }

  /**
   * The bonus envelope of `lot` in `view` at its own existing homes for `cohort`'s room, with the
   * near-transit rule's `addedStories` (null: none).
   */
  function envelopeIn(
    view: ZoningView,
    lot: number,
    m: BonusModel,
    cohort: BonusCohort,
    addedStories: number | null = null
  ) {
    const p = view.parcels;
    const choice = view.pre.choice;
    return bonusEnvelope(
      choice.t,
      lot,
      p.envelopeStories[lot],
      capFrom(p.fzpCap[lot]),
      p.existingUnits[lot],
      m.room[cohort],
      m.storyRoom,
      priceStepOf(choice, view.pre.choiceStep),
      addedStories
    );
  }

  /** The near-transit envelope of `lot` in `view`: the affordable room, 3 added stories. */
  const nearEnvelopeIn = (view: ZoningView, lot: number, m: BonusModel) =>
    envelopeIn(view, lot, m, 'affordable', 3);

  const arg = (
    m: BonusModel | undefined,
    cohort: BonusCohort,
    u: number,
    open = m !== undefined,
    nearTransit = false
  ): SizeBonus => ({ u, cohort, model: m, open, nearTransit });

  const input = limitedAll(miniInput(), LIMIT);
  const view = viewOf(input);
  const t = view.pre.choice.t;
  const lots = view.parcels.count;
  const takeUp1 = bonusModel({ takeUp: 1, localProgramStacks: true, storyRoom: 1 / 3 });
  /** Lots whose bonus envelope opens under the limit, for the market room. */
  const openLots: number[] = [];
  for (let lot = 0; lot < lots; lot++)
    if (envelopeIn(view, lot, takeUp1, 'market') !== null) openLots.push(lot);
  /** `takeUp1` with the near-transit rule (3 added stories) over the set of `rows`. */
  const nearModel = (rows: readonly number[]) =>
    bonusModel({
      takeUp: 1,
      localProgramStacks: true,
      storyRoom: 1 / 3,
      nearTransit: { addedStories: 3, rows, count: lots }
    });
  const allLots = Array.from({ length: lots }, (_, i) => i);
  const evenLots = allLots.filter((i) => i % 2 === 0);
  /** The one frame of `input` with `m` in its calibration. */
  const frameWith = (m: BonusModel | undefined) => {
    const inp = withBonus(input, m);
    return { frame: frameOf(inp), statics: staticsOf(inp) };
  };

  describe('bonusArgOf', () => {
    it('carries the draw, the cohort and the frame’s bonus model; no model is closed', () => {
      const none = frameOf(input);
      const statics = staticsOf(input);
      expect(bonusArgOf(none, statics, openLots[0], 0.4, 'affordable')).toEqual({
        u: 0.4,
        cohort: 'affordable',
        model: undefined,
        open: false,
        nearTransit: false
      });
      const withModel = withBonus(input, takeUp1);
      const frame = frameOf(withModel);
      const b = bonusArgOf(frame, staticsOf(withModel), openLots[0], 0.3, 'market');
      expect(b.u).toBe(0.3);
      expect(b.cohort).toBe('market');
      expect(b.model).toBe(takeUp1);
      expect(b.open).toBe(true);
    });

    it('a Local Program lot whose limit the plan owns: closed unless the Local Program stacks', () => {
      const ctx = miniCompileCtx({ windowMonths: 12, finance: true, market: true });
      const L = ctx.layers.parcels.index.get('0026T001A' as ParcelId)!;
      const frameWith = (m: BonusModel): ReturnType<PolicyTimeline['frameAt']> => {
        const inp = withBonus(ctx.input, m);
        const c = compileTimeline(miniDoc(), {}, { ...ctx, input: inp }, 'plan');
        expect(c.step(Infinity)).toBe(true);
        return c.result().frameAt(1);
      };
      const statics = staticsOf(ctx.input);
      expect(statics.localProgram[L]).toBe(1);
      const noStack = bonusModel({ takeUp: 1, localProgramStacks: false });
      const stacks = bonusModel({ takeUp: 1, localProgramStacks: true });
      const shut = bonusArgOf(frameWith(noStack), statics, L, 0.5, 'market');
      expect(shut.model).toBe(noStack);
      expect(shut.open).toBe(false);
      expect(bonusArgOf(frameWith(stacks), statics, L, 0.5, 'market').open).toBe(true);
    });
  });

  describe('bonusArgOf and the near-transit set', () => {
    it('bonusArgOf: nearTransit true on a lot in the set, false off it and everywhere with the rule null', () => {
      const near = frameWith(nearModel(evenLots));
      const plain = frameWith(takeUp1);
      for (let lot = 0; lot < lots; lot++)
        for (const cohort of COHORTS) {
          const b = bonusArgOf(near.frame, near.statics, lot, 0.3, cohort);
          expect(b.nearTransit).toBe(lot % 2 === 0);
          expect(b.open).toBe(true);
          expect(bonusArgOf(plain.frame, plain.statics, lot, 0.3, cohort).nearTransit).toBe(false);
        }
    });

    it('bonusArgOf on a barred Local Program lot in the set: open false, so no bonus at all', () => {
      const ctx = miniCompileCtx({ windowMonths: 12, finance: true, market: true });
      const L = ctx.layers.parcels.index.get('0026T001A' as ParcelId)!;
      const count = ctx.input.parcels.count;
      const near = (stacks: boolean) =>
        bonusModel({
          takeUp: 1,
          localProgramStacks: stacks,
          storyRoom: 1 / 3,
          nearTransit: { addedStories: 3, rows: [L], count }
        });
      const frameOf = (m: BonusModel) => {
        const inp = withBonus(ctx.input, m);
        const c = compileTimeline(miniDoc(), {}, { ...ctx, input: inp }, 'plan');
        expect(c.step(Infinity)).toBe(true);
        return c.result().frameAt(1);
      };
      const statics = staticsOf(ctx.input);
      expect(statics.localProgram[L]).toBe(1);
      const barred = frameOf(near(false));
      const stacked = frameOf(near(true));
      const existing = barred.view.parcels.existingUnits[L];
      for (const cohort of COHORTS)
        for (const rule of RULES)
          for (const u of DRAWS) {
            const shut = bonusArgOf(barred, statics, L, u, cohort);
            expect(shut.nearTransit).toBe(true);
            expect(shut.open).toBe(false);
            expect(bonusArgOf(stacked, statics, L, u, cohort).open).toBe(true);
            const size = (b: SizeBonus) =>
              sizeIn(barred.view, barred.choiceStep, L, existing, u, rule, b);
            expect(size(shut)).toEqual(size(arg(undefined, cohort, u)));
          }
      // L's limit is its last option's stories, so no bonus could open there: on the lots where one
      // opens, the same argument closed is the size with no bonus, open it is not
      const m = nearModel(allLots);
      let differ = 0;
      for (const lot of openLots) {
        const existing = view.parcels.existingUnits[lot];
        const size = (b: SizeBonus) => sizeIn(view, undefined, lot, existing, 0.5, 'most-homes', b);
        const none = size(arg(undefined, 'affordable', 0.5));
        expect(size(arg(m, 'affordable', 0.5, false, true))).toEqual(none);
        if (!sameSize(size(arg(m, 'affordable', 0.5, true, true)), none)) differ++;
      }
      expect(differ).toBeGreaterThan(0);
    });
  });

  /** Whether two sizes are the same option with the same homes (null equal only to null). */
  function sameSize(
    a: { f: number; units: number } | null,
    b: { f: number; units: number } | null
  ) {
    return a === null || b === null ? a === b : a.f === b.f && a.units === b.units;
  }

  describe('sizeIn with the bonus', () => {
    it('the fixture opens a bonus on some lot under the limit', () => {
      expect(openLots.length).toBeGreaterThan(0);
    });

    it('a funded affordable start with take-up 1 takes the most homes above the limit under the envelope', () => {
      const m = bonusModel({ takeUp: 1, localProgramStacks: true, storyRoom: 1 / 3 });
      let tall = 0;
      for (const lot of openLots) {
        const existing = view.parcels.existingUnits[lot];
        const env = envelopeIn(view, lot, m, 'affordable')!;
        const from = t.offset[lot];
        const n = t.offset[lot + 1] - from;
        const allowed = allowedCount(t, lot, view.parcels.envelopeStories[lot]);
        // the options above the limit and at or below the envelope's stories
        const upTo = allowedCount(t, lot, env.stories);
        expect(upTo).toBeLessThanOrEqual(n);
        let best = -1;
        let most = existing;
        for (let k = allowed; k < upTo; k++) {
          const h = capHomes(t.homes[from + k], env.cap, existing);
          if (h > most) [best, most] = [k, h];
        }
        const s = sizeIn(
          view,
          undefined,
          lot,
          existing,
          0.5,
          'most-homes',
          arg(m, 'affordable', 0.5)
        );
        expect(s).not.toBeNull();
        expect(s!.f).toBe(best);
        expect(s!.units).toBe(most);
        expect(s!.units).toBeLessThanOrEqual(env.cap);
        expect(s!.stories).toBe(t.stories[from + best]);
        expect(s!.stories).toBeLessThanOrEqual(env.stories);
        expect(s!.btype).toBe(t.type[from + best]);
        if (t.stories[from + n - 1] > env.stories) tall++;
      }
      // not vacuous: some lot has options above the envelope's stories
      expect(tall).toBeGreaterThan(0);
    });

    it('a market size with take-up 1 is the ordinary start’s pickBonus; at the share it is today’s', () => {
      const at = bonusModel({ takeUp: 0.45, localProgramStacks: true, storyRoom: 1 / 3 });
      const step = view.pre.choiceStep;
      let picked = 0;
      for (const lot of openLots) {
        const p = view.parcels;
        const existing = p.existingUnits[lot];
        const cap = capFrom(p.fzpCap[lot]);
        for (const uS of DRAWS) {
          const today = sizeIn(
            view,
            step,
            lot,
            existing,
            uS,
            'market',
            arg(undefined, 'market', 0)
          );
          for (const u of DRAWS) {
            // the ordinary start's pick, floored at the in-limit size the same draw picks
            const pick =
              today === null
                ? null
                : pickBonus(
                    view.pre.choice,
                    step,
                    lot,
                    p.envelopeStories[lot],
                    cap,
                    existing,
                    takeUp1,
                    'market',
                    'market',
                    uS,
                    u,
                    null,
                    today.f
                  );
            const s = sizeIn(view, step, lot, existing, uS, 'market', arg(takeUp1, 'market', u));
            if (pick === null) expect(s).toEqual(today);
            else {
              expect(s).not.toBeNull();
              expect(s!.stories).toBeLessThanOrEqual(pick.envelope.stories);
              expect(pick.envelope.stories).toBeLessThanOrEqual(
                Math.round(p.envelopeStories[lot] * (1 + 1 / 3))
              );
              expect({ f: s!.f, units: s!.units, stories: s!.stories }).toEqual({
                f: pick.f,
                units: pick.units,
                stories: pick.stories
              });
              picked++;
            }
          }
          // u at the share: takesBonus is u < share, so the size is today's
          const atShare = sizeIn(view, step, lot, existing, uS, 'market', arg(at, 'market', 0.45));
          expect(atShare).toEqual(today);
        }
      }
      expect(picked).toBeGreaterThan(0);
    });

    it('the same lot with and without the bonus gives two sizes, each again from the cache', () => {
      const lot = openLots[0];
      const existing = view.parcels.existingUnits[lot];
      const off = arg(undefined, 'market', 0.5);
      const on = arg(takeUp1, 'market', 0.5);
      const a = sizeIn(view, undefined, lot, existing, 0.5, 'most-homes', off)!;
      const b = sizeIn(view, undefined, lot, existing, 0.5, 'most-homes', on)!;
      expect(b.f).not.toBe(a.f);
      expect(b.units).toBeGreaterThan(a.units);
      expect(sizeIn(view, undefined, lot, existing, 0.5, 'most-homes', off)).toBe(a);
      expect(sizeIn(view, undefined, lot, existing, 0.5, 'most-homes', on)).toBe(b);
    });

    it('one bonus option under two cohorts’ rooms gives each its own homes, cached or not', () => {
      // a story room wide enough to reach every lot's last option: the cohorts' rooms alone differ
      const m = bonusModel({
        takeUp: 1,
        localProgramStacks: true,
        affordableRoom: 4,
        storyRoom: 10
      });
      let differ = 0;
      for (const lot of openLots) {
        const existing = view.parcels.existingUnits[lot];
        const size = (cohort: BonusCohort) =>
          sizeIn(view, undefined, lot, existing, 0.5, 'most-homes', arg(m, cohort, 0.5));
        for (let round = 0; round < 2; round++) {
          const mk = size('market');
          const af = size('affordable');
          const envM = envelopeIn(view, lot, m, 'market')!;
          const envA = envelopeIn(view, lot, m, 'affordable')!;
          expect(mk!.units).toBe(capHomes(t.homes[t.offset[lot] + mk!.f], envM.cap, existing));
          expect(af!.units).toBe(capHomes(t.homes[t.offset[lot] + af!.f], envA.cap, existing));
          if (mk!.f === af!.f && mk!.units !== af!.units) differ++;
        }
      }
      expect(differ).toBeGreaterThan(0);
    });
  });

  describe('sizeIn with the near-transit envelope', () => {
    it('a funded affordable start with take-up 1 on a near-transit lot builds the most homes at or below the near-transit stories', () => {
      const m = nearModel(allLots);
      let taller = 0;
      for (const lot of openLots) {
        const existing = view.parcels.existingUnits[lot];
        const limit = view.parcels.envelopeStories[lot];
        const env = nearEnvelopeIn(view, lot, m)!;
        expect(env).not.toBeNull();
        const from = t.offset[lot];
        const allowed = allowedCount(t, lot, limit);
        const upTo = allowedCount(t, lot, env.stories);
        let best = -1;
        let most = existing;
        for (let k = allowed; k < upTo; k++) {
          const h = capHomes(t.homes[from + k], env.cap, existing);
          if (h > most) [best, most] = [k, h];
        }
        const s = sizeIn(
          view,
          undefined,
          lot,
          existing,
          0.5,
          'most-homes',
          arg(m, 'affordable', 0.5, true, true)
        );
        expect(s).not.toBeNull();
        expect(s!.f).toBe(best);
        expect(s!.units).toBe(most);
        expect(s!.stories).toBeLessThanOrEqual(env.stories);
        if (s!.stories > Math.round(limit * (1 + 1 / 3))) taller++;
      }
      // not vacuous: some lot builds above the ordinary story room's limit
      expect(taller).toBeGreaterThan(0);
    });

    it('the same start off the set, and a market start on it, build within the ordinary envelope', () => {
      const m = nearModel(allLots);
      let sized = 0;
      for (let lot = 0; lot < lots; lot++) {
        const existing = view.parcels.existingUnits[lot];
        for (const rule of RULES)
          for (const uS of DRAWS)
            for (const u of DRAWS) {
              const size = (b: SizeBonus) => sizeIn(view, undefined, lot, existing, uS, rule, b);
              const offSet = size(arg(m, 'affordable', u, true, false));
              expect(offSet).toEqual(size(arg(takeUp1, 'affordable', u)));
              const market = size(arg(m, 'market', u, true, true));
              expect(market).toEqual(size(arg(takeUp1, 'market', u)));
              sized++;
            }
      }
      expect(sized).toBeGreaterThan(0);
      // and through bonusArgOf: the lots off the set take the ordinary envelope
      const near = frameWith(nearModel(evenLots));
      for (const lot of openLots) {
        if (lot % 2 === 0) continue;
        const existing = view.parcels.existingUnits[lot];
        const b = bonusArgOf(near.frame, near.statics, lot, 0.5, 'affordable');
        expect(sizeIn(view, undefined, lot, existing, 0.5, 'most-homes', b)).toEqual(
          sizeIn(view, undefined, lot, existing, 0.5, 'most-homes', arg(takeUp1, 'affordable', 0.5))
        );
      }
    });

    it('a model with nearTransit null changes no start', () => {
      const { frame, statics } = frameWith(takeUp1);
      for (let lot = 0; lot < lots; lot++) {
        const existing = view.parcels.existingUnits[lot];
        for (const cohort of COHORTS)
          for (const rule of RULES)
            for (const u of DRAWS) {
              const b = bonusArgOf(frame, statics, lot, u, cohort);
              expect(b.nearTransit).toBe(false);
              expect(sizeIn(view, undefined, lot, existing, u, rule, b)).toEqual(
                sizeIn(view, undefined, lot, existing, u, rule, arg(takeUp1, cohort, u))
              );
            }
      }
      const empty = nearModel([]);
      for (const seed of [1, 2, 3, 4]) {
        const run = (m: BonusModel) => {
          const inp = withBonus(input, m);
          const out = new Recorder();
          runWorld(staticsOf(inp), oneFrame(frameOf(inp)), seed, 120, out);
          return out.events;
        };
        const a = run(takeUp1);
        expect(a.length).toBeGreaterThan(0);
        expect(run(empty)).toEqual(a);
      }
    });
  });
});
