// bonus-engine Task 5: a funded size draws the density bonus (B2), its eligibility bound, and the
// funded start's bonus row.
import { describe, expect, it } from 'vitest';
import type { ParcelId } from '$lib/data/parcel';
import { bonusEnvelope, pickBonus, priceStepOf, takesBonus } from '$lib/sim/choice/bonus';
import {
  allowedCount,
  capFrom,
  capHomes,
  choiceRow,
  optionHomes,
  pickOption,
  topHomes,
  type ChoiceRule
} from '$lib/sim/choice/choose';
import type { BonusCohort, BonusModel } from '$lib/sim/choice/types';
import type { SimInput } from '$lib/sim/world/input/types';
import { P, drawOn } from '$lib/sim/world/rules/rng';
import { bonusOf } from '../columns';
import { compileTimeline } from '../policy/compile';
import type { PolicyTimeline, ZoningView } from '../policy/frame';
import { miniCompileCtx } from '../policy/test/compile-fixtures';
import { miniDoc } from '../policy/test/fixtures';
import { staticsOf } from '../statics';
import { viewOf } from '../test/timeline';
import { ORIGIN_SIM } from '../types';
import { bonusModel, withBonus } from '../fixtures/bonus-fixture';
import { bonusArgOf, largestFundedSize, ruleOf, sizeIn, type SizeBonus } from './clocks';
import { fundedMini, oneMoneyTimeline, runFunded } from './test/fixtures';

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

const input = limitedAll(fundedMini(), LIMIT);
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
/** The frame at month 1 of the one-money timeline with `m` in its calibration. */
const frameWith = (m: BonusModel | undefined) => {
  const inp = withBonus(input, m);
  return { frame: oneMoneyTimeline(inp, inp.finance!).frameAt(1), statics: staticsOf(inp) };
};

describe('bonusArgOf', () => {
  it('carries the draw, the cohort and the frame’s bonus model; no model is closed', () => {
    const none = oneMoneyTimeline(input, input.finance!).frameAt(1);
    const statics = staticsOf(input);
    expect(bonusArgOf(none, statics, openLots[0], 0.4, 'affordable')).toEqual({
      u: 0.4,
      cohort: 'affordable',
      model: undefined,
      open: false,
      nearTransit: false
    });
    const withModel = withBonus(input, takeUp1);
    const frame = oneMoneyTimeline(withModel, withModel.finance!).frameAt(1);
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
function sameSize(a: { f: number; units: number } | null, b: { f: number; units: number } | null) {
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
        const today = sizeIn(view, step, lot, existing, uS, 'market', arg(undefined, 'market', 0));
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
    const m = bonusModel({ takeUp: 1, localProgramStacks: true, affordableRoom: 4, storyRoom: 10 });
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
        return runFunded(staticsOf(inp), oneMoneyTimeline(inp, inp.finance!), seed, 120).events;
      };
      const a = run(takeUp1);
      expect(a.length).toBeGreaterThan(0);
      expect(run(empty)).toEqual(a);
    }
  });

  it('largestFundedSize with draw 0 is never below a near-transit size sizeIn gives', () => {
    let sized = 0;
    let above = 0;
    for (const m of [nearModel(allLots), nearModel(evenLots)])
      for (let lot = 0; lot < lots; lot++) {
        const existing = view.parcels.existingUnits[lot];
        for (const cohort of COHORTS)
          for (const nearTransit of [true, false]) {
            const bound = largestFundedSize(view, lot, arg(m, cohort, 0, true, nearTransit));
            const ordinary = largestFundedSize(view, lot, arg(m, cohort, 0, true, false));
            for (const open of [true, false])
              for (const rule of RULES)
                for (const uS of DRAWS)
                  for (const u of DRAWS) {
                    const b = arg(m, cohort, u, open, nearTransit);
                    const s = sizeIn(view, undefined, lot, existing, uS, rule, b);
                    if (s === null) continue;
                    expect(s.units).toBeLessThanOrEqual(bound);
                    if (s.units > ordinary) above++;
                    sized++;
                  }
          }
      }
    expect(sized).toBeGreaterThan(0);
    // not vacuous: some near-transit size is above the ordinary bound
    expect(above).toBeGreaterThan(0);
  });
});

describe('largestFundedSize', () => {
  it('the envelope’s cap when the bonus is taken, the in-limit top otherwise', () => {
    const zero = bonusModel({ takeUp: 0, localProgramStacks: true });
    let capped = 0;
    for (let lot = 0; lot < lots; lot++) {
      const p = view.parcels;
      const existing = p.existingUnits[lot];
      const cap = capFrom(p.fzpCap[lot]);
      const top = topHomes(t, lot, allowedCount(t, lot, p.envelopeStories[lot]), cap, existing);
      for (const cohort of COHORTS) {
        const env = envelopeIn(view, lot, takeUp1, cohort);
        const takes = env !== null && takesBonus(takeUp1, cohort, env.base, 0);
        expect(largestFundedSize(view, lot, arg(takeUp1, cohort, 0))).toBe(takes ? env!.cap : top);
        if (takes) capped++;
        expect(largestFundedSize(view, lot, arg(zero, cohort, 0))).toBe(top);
        expect(largestFundedSize(view, lot, arg(undefined, cohort, 0))).toBe(top);
      }
    }
    expect(capped).toBeGreaterThan(0);
  });

  it('with draw 0 it is never below a size sizeIn gives on the same lot and view', () => {
    const half = bonusModel({ takeUp: 0.5, localProgramStacks: true });
    let sized = 0;
    for (const m of [half, takeUp1, undefined])
      for (let lot = 0; lot < lots; lot++) {
        const existing = view.parcels.existingUnits[lot];
        for (const cohort of COHORTS) {
          const bound = largestFundedSize(view, lot, arg(m, cohort, 0));
          for (const open of [true, false])
            for (const rule of RULES)
              for (const uS of DRAWS)
                for (const u of DRAWS) {
                  const b = arg(m, cohort, u, open && m !== undefined);
                  const s = sizeIn(view, undefined, lot, existing, uS, rule, b);
                  if (s === null) continue;
                  expect(s.units).toBeLessThanOrEqual(bound);
                  sized++;
                }
        }
      }
    expect(sized).toBeGreaterThan(0);
  });
});

describe('the funded mini world with the bonus', () => {
  const through = 120;
  const seeds = [1, 2, 3, 4];
  const run = (m: BonusModel | undefined, seed: number) => {
    const inp = withBonus(input, m);
    const statics = staticsOf(inp);
    return { ...runFunded(statics, oneMoneyTimeline(inp, inp.finance!), seed, through), inp };
  };

  it('take-up 0 has the same events as no model', () => {
    const zero = bonusModel({ takeUp: 0, localProgramStacks: true });
    for (const seed of seeds) {
      const a = run(undefined, seed);
      const b = run(zero, seed);
      expect(a.events.length).toBeGreaterThan(0);
      expect(b.events).toEqual(a.events);
    }
  });

  it('take-up 1: a displacement is the shadow’s market bonus size less the existing homes; a funded bonus row keeps its envelope and in-limit pick', () => {
    let displaced = 0;
    let bonusShadows = 0;
    let fundedBonus = 0;
    const p0 = view.parcels;
    const choice = view.pre.choice;
    const step = view.pre.choiceStep;
    for (const seed of seeds) {
      const { world, events } = run(takeUp1, seed);
      const p = world.projects;
      for (const e of events) {
        if (e.kind !== 'displaced') continue;
        const lot = e.lot;
        const existing = p.existing[e.row];
        const cap = capFrom(p0.fzpCap[lot]);
        const limit = p0.envelopeStories[lot];
        const allowed = allowedCount(t, lot, limit);
        const uS = drawOn(p.stream[e.row], P.SIZE, 0);
        const uB = drawOn(p.stream[e.row], P.BONUS, 0);
        const cum = new Float32Array(allowed);
        choiceRow(choice, step, lot, allowed, cap, existing, 'market', cum);
        const within = pickOption(cum, allowed, uS);
        const pick = pickBonus(
          choice,
          step,
          lot,
          limit,
          cap,
          existing,
          takeUp1,
          'market',
          'market',
          uS,
          uB,
          null,
          within
        );
        let units: number;
        if (pick !== null) {
          units = pick.units;
          bonusShadows++;
        } else units = optionHomes(t, t.offset[lot] + within, cap, existing);
        expect(e.units).toBe(units - existing);
        displaced++;
      }
      for (let r = 0; r < p.n; r++) {
        if (p.origin[r] !== ORIGIN_SIM || p.funded[r] !== 1 || p.bonusBase[r] === 0) continue;
        const lot = p.src[r];
        const kind = p.kind[r] === 1 ? 'affordable' : 'market';
        const existing = p.existing[r];
        const cap = capFrom(p0.fzpCap[lot]);
        const limit = p0.envelopeStories[lot];
        const allowed = allowedCount(t, lot, limit);
        const env = bonusEnvelope(
          t,
          lot,
          limit,
          cap,
          existing,
          takeUp1.room[kind],
          takeUp1.storyRoom,
          priceStepOf(choice, step),
          null
        )!;
        // the bonus story limit: the row and every revision within round(limit × 4/3)
        expect(p.env[r]).toBeLessThanOrEqual(Math.round(limit * (1 + 1 / 3)));
        for (let at = p.revLast[r]; at >= 0; at = p.revPrev[at])
          expect(p.revStories[at]).toBeLessThanOrEqual(p.env[r]);
        expect(p.level[r]).toBeGreaterThanOrEqual(allowed);
        expect(p.optCap[r]).toBe(env.cap);
        expect(p.env[r]).toBe(env.stories);
        expect(p.limitStories[r]).toBe(limit);
        expect(p.top[r]).toBe(topHomes(t, lot, allowed, cap, existing));
        const cum = new Float32Array(allowed);
        choiceRow(choice, step, lot, allowed, cap, existing, ruleOf(view, kind), cum);
        const w = t.offset[lot] + pickOption(cum, allowed, drawOn(p.stream[r], P.SIZE, 0));
        expect(bonusOf(p, r)).toEqual({
          base: env.base,
          within: { units: optionHomes(t, w, cap, existing), stories: t.stories[w] }
        });
        // the pick's floor: the start holds more homes than its in-limit size
        let first = p.revLast[r];
        while (p.revPrev[first] >= 0) first = p.revPrev[first];
        expect(p.revUnits[first]).toBeGreaterThan(p.withinUnits[r]);
        fundedBonus++;
      }
    }
    expect(displaced).toBeGreaterThan(0);
    expect(bonusShadows).toBeGreaterThan(0);
    expect(fundedBonus).toBeGreaterThan(0);
  });
});
