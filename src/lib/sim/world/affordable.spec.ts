import { describe, expect, it } from 'vitest';
import { allowedCount, capFrom, capHomes, optionHomes } from '$lib/sim/choice/choose';
import { bonusEnvelope, priceStepOf } from '$lib/sim/choice/bonus';
import { P, drawOn, seedHash, streamOf } from '$lib/sim/world/rules/rng';
import {
  addedStoriesOf,
  affordableBuilding,
  affordableUpTo,
  bonusArgOf,
  ruleOf,
  sizeIn
} from './affordable';
import { ensureLot } from './columns';
import { bonusModel, withBonus } from './funding/bonus-fixture';
import { lotEntity } from './rates';
import { LOT_DONE, LOT_FREE, LOT_HELD, LOT_LIVE } from './types';
import { DueList, planCtx } from './due';
import { emptyWorld } from './columns';
import { staticsOf } from './statics';
import { miniInput } from './test/mini';
import { oneFrame, frameOf } from './test/timeline';
import {
  BACKING_CITY,
  BACKING_NONE,
  BACKING_OWN,
  FIN_AWARDED,
  FIN_BUILDING,
  FIN_COMMITTED,
  FIN_NONE,
  FIN_SEEKING,
  type AffordableStart,
  type StepCtx
} from './types';
import { withMoney } from './world';

it('the constants have the values E1 gives', () => {
  expect([BACKING_NONE, BACKING_CITY, BACKING_OWN]).toEqual([0, 1, 2]);
  expect([FIN_NONE, FIN_SEEKING, FIN_COMMITTED, FIN_AWARDED, FIN_BUILDING]).toEqual([
    0, 1, 2, 3, 4
  ]);
});

it('withMoney is a stub', () => {
  expect(() => withMoney(null)).toThrow('not implemented: withMoney');
});

it('the planning context refuses an affordable start and a release', () => {
  const input = miniInput();
  const statics = staticsOf(input);
  const timeline = oneFrame(frameOf(input));
  const ctx = planCtx(emptyWorld(0), new DueList(10), statics, timeline, 1);
  const start: AffordableStart = {
    backing: BACKING_CITY,
    view: ctx.frame.view,
    f: 0,
    units: 1,
    stories: 1
  };
  expect(() => ctx.startAffordable(0, ctx.firstDay, start)).toThrow(
    'not implemented: startAffordable'
  );
  expect(() => ctx.release(0, ctx.firstDay)).toThrow('not implemented: release');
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
