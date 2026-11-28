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
import { bonusModel, withBonus } from './bonus-fixture';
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

/** The bonus envelope of `lot` in `view` at its own existing homes for `cohort`'s room. */
function envelopeIn(view: ZoningView, lot: number, m: BonusModel, cohort: BonusCohort) {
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
    null
  );
}

const arg = (
  m: BonusModel | undefined,
  cohort: BonusCohort,
  u: number,
  open = m !== undefined
): SizeBonus => ({ u, cohort, model: m, open });

const input = limitedAll(fundedMini(), LIMIT);
const view = viewOf(input);
const t = view.pre.choice.t;
const lots = view.parcels.count;
const takeUp1 = bonusModel({ takeUp: 1, localProgramStacks: true, storyRoom: 1 / 3 });
/** Lots whose bonus envelope opens under the limit, for the market room. */
const openLots: number[] = [];
for (let lot = 0; lot < lots; lot++)
  if (envelopeIn(view, lot, takeUp1, 'market') !== null) openLots.push(lot);

describe('bonusArgOf', () => {
  it('carries the draw, the cohort and the frame’s bonus model; no model is closed', () => {
    const none = oneMoneyTimeline(input, input.finance!).frameAt(1);
    const statics = staticsOf(input);
    expect(bonusArgOf(none, statics, openLots[0], 0.4, 'affordable')).toEqual({
      u: 0.4,
      cohort: 'affordable',
      model: undefined,
      open: false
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
          const pick = pickBonus(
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
            u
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
          uB
        );
        let units: number;
        if (pick !== null) {
          units = pick.units;
          bonusShadows++;
        } else {
          const cum = new Float32Array(allowed);
          choiceRow(choice, step, lot, allowed, cap, existing, 'market', cum);
          units = optionHomes(t, t.offset[lot] + pickOption(cum, allowed, uS), cap, existing);
        }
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
        fundedBonus++;
      }
    }
    expect(displaced).toBeGreaterThan(0);
    expect(bonusShadows).toBeGreaterThan(0);
    expect(fundedBonus).toBeGreaterThan(0);
  });
});
