// world-funding Task 3: the market and affordable funded clocks (spec rules 2, 3, 4, 5, 7).
import { describe, expect, it } from 'vitest';
import { PROTOTYPES } from '$lib/sim/finance';
import { miniFinance } from '$lib/sim/world/fixtures/mini-finance';
import { NEVER_KEY_DAY, financeIndexOf } from '$lib/sim/world/rules/funding';
import { lastInitiationMonth, precomputeOf } from '$lib/sim/world/input/build';
import { P, drawOn, seedHash, streamOf } from '$lib/sim/world/rules/rng';
import type { SimInput } from '$lib/sim/world/input/types';
import { exp, log } from '$lib/timelapse/math';
import { MONTH_DAYS, type Day } from '$lib/timelapse/time';
import type { ProjectKind } from '$lib/timelapse/types';
import { monthFirstDay } from '../months';
import { lotEntity, ordinaryStart } from '../rates';
import { staticsOf, type Statics } from '../statics';
import { changingAt, frameOf, limited } from '../test/timeline';
import {
  STABLE_FROM,
  bonusArgOf,
  kindClock,
  largestFundedSize,
  logSurvival,
  sizeIn,
  type SizeBonus,
  type Spell
} from './clocks';
import captured from './fixtures/largest-funded-size-mini.json';
import {
  allowedCount,
  capFrom,
  choiceCtxOf,
  choiceRow,
  mostHomes,
  pickOption
} from '$lib/sim/choice/choose';
import type { BonusModel, ChoiceModel } from '$lib/sim/choice/types';
import type { PolicyFrame, PolicyTimeline } from '../policy/frame';
import { frameIdOf } from '../policy/intern';
import { financeFrameOf, fundedMini, oneMoneyTimeline } from './test/fixtures';

type Finance = NonNullable<SimInput['finance']>;

const KINDS: readonly ProjectKind[] = ['market', 'affordable'];
const startOf = (r: Day, T: number) => r + 1 + Math.floor((T - 1) * MONTH_DAYS);

function spellOf(statics: Statics, sh: number, lot: number, r: Day, existing: number): Spell {
  return { lot, k: 0, stream: streamOf(sh, lotEntity(statics, lot), 0), r, existing };
}

/** Every candidate of `input` on seeds 1..n, attempt 0, free since `r`. */
function eachSpell(
  input: SimInput,
  n: number,
  r: Day,
  fn: (spell: Spell, sh: number, seed: number, c: number) => void
) {
  const statics = staticsOf(input);
  const pre = precomputeOf(input);
  for (let seed = 1; seed <= n; seed++) {
    const sh = seedHash(seed);
    pre.candidates.forEach((i, c) =>
      fn(spellOf(statics, sh, i, r, input.parcels.existingUnits[i]), sh, seed, c)
    );
  }
}

describe('kindClock', () => {
  it('a market clock with nothing shifting is the ordinary clock', () => {
    const base = fundedMini();
    const asOf = base.asOf;
    // only the affordable programmes: no market bundle anywhere
    const fin: Finance = {
      ...miniFinance(asOf),
      programmes: miniFinance(asOf).programmes.filter((g) => g.reach === 'affordable')
    };
    const input = fundedMini(fin);
    const money = financeFrameOf(fin, asOf, 1);
    const a = frameOf(input, { id: 9101, finance: money });
    const sameRates = frameOf(input, { id: 9102, finance: money }); // a change that moves no rate
    const shifted = frameOf(input, { id: 9103, finance: money, market: 0.4 });
    const timelines = [
      oneMoneyTimeline(input, fin),
      changingAt(5, a, sameRates, new Int32Array(0)),
      changingAt(7, a, shifted, null)
    ];
    const statics = staticsOf(input);
    let planned = 0;
    let never = 0;
    for (const t of timelines) {
      for (const r of [asOf, asOf + 100]) {
        for (const month of [1, 12, 30]) {
          eachSpell(input, 3, r, (spell, sh) => {
            const k = kindClock(statics, t, month, sh, spell, 'market');
            const os = ordinaryStart(statics, t, month, sh, spell.lot, r, 0);
            expect(k.day).toBeNull();
            expect(k.bundle).toEqual([]);
            if (os === null) {
              expect(k.T).toBe(0);
              expect(k.keyDay).toBe(NEVER_KEY_DAY);
              never++;
            } else {
              const vO = drawOn(spell.stream, P.INIT_DAY, 0);
              expect(r + 1 + Math.floor((k.T - 1 + vO) * MONTH_DAYS)).toBe(os.day);
              expect(k.keyDay).toBe(startOf(r, k.T));
              planned++;
            }
          });
        }
      }
    }
    expect(planned).toBeGreaterThan(100);
    expect(planned + never).toBe(
      timelines.length * 2 * 3 * 3 * precomputeOf(input).candidates.length
    );
  });

  it('a bundle at level 1 has a finite rate and its own day in the month', () => {
    const input = fundedMini();
    const asOf = input.asOf;
    const t = oneMoneyTimeline(input, input.finance!);
    const statics = staticsOf(input);
    let levelOne = 0;
    let later = 0;
    eachSpell(input, 5, asOf, (spell, sh) => {
      const k = kindClock(statics, t, 1, sh, spell, 'affordable');
      if (k.day === null) return;
      const v = drawOn(spell.stream, P.INIT_DAY_AFFORDABLE, 0);
      expect(k.day).toBe(spell.r + 1 + Math.floor((k.T - 1 + v) * MONTH_DAYS));
      if (k.level !== 1) return;
      levelOne++;
      // under a rate of -Infinity every one passed in its first offered lot-month
      if (k.T > 1) later++;
    });
    expect(levelOne).toBeGreaterThan(0);
    expect(later).toBeGreaterThan(0);
  });

  it('a market loan above coverage 1 shifts as coverage 1 and never starts later than the ordinary clock', () => {
    const asOf = fundedMini().asOf;
    // The mini money's market loan raised to a cost share of 0.8 or 1, at no interest and a 1%
    // required return: its bundle's coverage is above 1 for every prototype at either share.
    const loanAt = (costShare: number): Finance => {
      const fin = miniFinance(asOf);
      return {
        ...fin,
        off: [],
        programmes: fin.programmes.map((g) =>
          g.id === 'm-bank-loan'
            ? { ...g, instrument: { kind: 'loan', costShare, rate: 0, requiredReturn: 0.01 } }
            : g
        )
      };
    };
    const [a, b] = [loanAt(0.8), loanAt(1)];
    const fa = financeIndexOf(a);
    const fb = financeIndexOf(b);
    const market = a.programmes.flatMap((g, i) => (g.reach === 'market' ? [i] : []));
    for (const p of PROTOTYPES) {
      expect(fa.price('market', market, p).coverage).toBeGreaterThan(1);
      expect(fb.price('market', market, p).coverage).toBeGreaterThan(
        fa.price('market', market, p).coverage
      );
    }
    const input = fundedMini(a);
    const ta = oneMoneyTimeline(input, a);
    const tb = oneMoneyTimeline(fundedMini(b), b);
    const statics = staticsOf(input);
    let applying = 0;
    let later = 0;
    let earlier = 0;
    eachSpell(input, 5, asOf, (spell, sh) => {
      const k = kindClock(statics, ta, 1, sh, spell, 'market');
      // More coverage above 1 does not move the clock: the shift is that of coverage 1.
      expect(kindClock(statics, tb, 1, sh, spell, 'market')).toEqual(k);
      const os = ordinaryStart(statics, ta, 1, sh, spell.lot, asOf, 0);
      if (k.day === null) return;
      applying++;
      expect(k.level).toBe(1);
      // A finite rate: the day is drawn in the lot-month, and some pass after lot-month 1.
      const vO = drawOn(spell.stream, P.INIT_DAY, 0);
      expect(k.day).toBe(asOf + 1 + Math.floor((k.T - 1 + vO) * MONTH_DAYS));
      if (k.T > 1) later++;
      if (os !== null) {
        expect(k.day).toBeLessThanOrEqual(os.day);
        if (k.day < os.day) earlier++;
      }
    });
    expect(applying).toBeGreaterThan(0);
    expect(later).toBeGreaterThan(0);
    expect(earlier).toBeGreaterThan(0);
  });

  it('rule 5: a programme opening at month m does not make an earlier pass apply', () => {
    const asOf = fundedMini().asOf;
    const m = 13;
    const opens = monthFirstDay(asOf, m);
    const fin: Finance = {
      ...miniFinance(asOf),
      programmes: miniFinance(asOf).programmes.map((g) =>
        g.reach === 'affordable' ? { ...g, from: opens } : g
      )
    };
    const input = fundedMini(fin);
    const t = oneMoneyTimeline(input, fin);
    expect(t.changes()).toContain(m);
    const statics = staticsOf(input);
    const before = lastInitiationMonth(asOf, opens - 1); // the last lot-month wholly before m
    let early = 0;
    let after = 0;
    eachSpell(input, 20, asOf, (spell, sh) => {
      const k12 = kindClock(statics, t, m - 1, sh, spell, 'affordable');
      const k20 = kindClock(statics, t, 20, sh, spell, 'affordable');
      if (k12.T !== 0 && k12.T <= before) {
        // passed with an empty bundle: the spell is spent, whatever opens later
        expect(k12.day).toBeNull();
        expect(k20.T).toBe(k12.T);
        expect(k20.day).toBeNull();
        expect(k20.month).toBe(0);
        early++;
      } else if (k20.day !== null) {
        expect(k20.day).toBeGreaterThanOrEqual(opens);
        after++;
      }
    });
    expect(early).toBeGreaterThan(0);
    expect(after).toBeGreaterThan(0);
  });

  it('rule 7: keyDay is the ordinary pass (market) or the unshifted affordable pass', () => {
    const asOf = fundedMini().asOf;
    const fin = miniFinance(asOf);
    // the same programmes, none ever offered: every clock runs on the unshifted rates
    const none: Finance = {
      ...fin,
      programmes: fin.programmes.map((g) => ({ ...g, from: asOf + 365 * 1000 }))
    };
    const input = fundedMini(fin);
    const withMoney = oneMoneyTimeline(input, fin);
    const without = oneMoneyTimeline(fundedMini(none), none);
    const statics = staticsOf(input);
    let moved = 0;
    let compared = 0;
    eachSpell(input, 5, asOf, (spell, sh) => {
      for (const kind of KINDS) {
        const k = kindClock(statics, withMoney, 30, sh, spell, kind);
        const ref = kindClock(statics, without, 30, sh, spell, kind);
        expect(k.keyDay).toBe(ref.T === 0 ? NEVER_KEY_DAY : startOf(asOf, ref.T));
        if (kind === 'market') {
          const os = ordinaryStart(statics, withMoney, 30, sh, spell.lot, asOf, 0);
          if (os === null) expect(k.keyDay).toBe(NEVER_KEY_DAY);
          else {
            expect(os.day).toBeGreaterThanOrEqual(k.keyDay);
            expect(os.day).toBeLessThan(startOf(asOf, ref.T + 1) + 1);
          }
        }
        if (k.T !== 0 && k.T !== ref.T) moved++;
        compared++;
      }
    });
    expect(compared).toBeGreaterThan(100);
    expect(moved).toBeGreaterThan(0); // the shifted pass differs, the key does not follow it
  });

  it('reads no frame above `month`', () => {
    const input = fundedMini();
    const asOf = input.asOf;
    const fin = input.finance!;
    const a = frameOf(input, { id: 9201, finance: financeFrameOf(fin, asOf, 1) });
    const b = frameOf(input, {
      id: 9202,
      finance: { ...financeFrameOf(fin, asOf, 1), offered: new Uint8Array(fin.programmes.length) },
      market: 0.5
    });
    const full = changingAt(40, a, b, null);
    const t = limited(full, () => 30);
    const statics = staticsOf(input);
    let checked = 0;
    eachSpell(input, 2, asOf, (spell, sh) => {
      for (const kind of KINDS) {
        const k = kindClock(statics, t, 30, sh, spell, kind);
        expect(k).toEqual(kindClock(statics, full, 30, sh, spell, kind));
        checked++;
      }
    });
    expect(checked).toBeGreaterThan(0);
    // the guard is live: reading month 40 throws
    const spell = spellOf(statics, seedHash(1), precomputeOf(input).candidates[0], asOf, 0);
    expect(() => kindClock(statics, t, 40, seedHash(1), spell, 'market')).toThrow(RangeError);
  });
});

describe('logSurvival', () => {
  const plain = (x: number) => log(1 - 1 / (1 + exp(-x)));
  it('is the plain form bit for bit up to STABLE_FROM', () => {
    let n = 0;
    for (let x = -30; x <= STABLE_FROM; x += 0.01) {
      expect(logSurvival(x)).toBe(plain(x));
      n++;
    }
    expect(n).toBeGreaterThan(4000);
  });
  it('is finite and negative at x = 50, where the plain form is -Infinity', () => {
    expect(plain(50)).toBe(-Infinity);
    const r = logSurvival(50);
    expect(Number.isFinite(r)).toBe(true);
    expect(r).toBeLessThan(0);
    expect(r).toBeCloseTo(-50, 12);
  });
  it('falls as x rises, across the boundary and far past it', () => {
    let prev = logSurvival(-30);
    for (let x = -29.99; x <= 400; x += 0.01) {
      const r = logSurvival(x);
      expect(Number.isFinite(r)).toBe(true);
      expect(r).toBeLessThanOrEqual(prev);
      prev = r;
    }
    expect(Math.abs(logSurvival(STABLE_FROM + 1e-9) - plain(STABLE_FROM))).toBeLessThan(1e-8);
  });
});

describe('the size and price of a funded latent (building-choice Task 10)', () => {
  /** The mini with `affordableRule` set to `rule`. */
  function withRule(rule: ChoiceModel['affordableRule']): SimInput {
    const base = fundedMini();
    const choice = { ...base.calibration.choice!, affordableRule: rule };
    return { ...base, calibration: { ...base.calibration, choice } };
  }

  it("an affordable latent sizes to the most homes under 'most-homes', to the draw under 'market'", () => {
    for (const rule of ['most-homes', 'market'] as const) {
      const input = withRule(rule);
      const t = oneMoneyTimeline(input, input.finance!);
      const statics = staticsOf(input);
      const ot = input.options;
      let sized = 0;
      let differ = 0;
      eachSpell(input, 5, input.asOf, (spell, sh) => {
        const k = kindClock(statics, t, 1, sh, spell, 'affordable');
        if (k.T === 0 || k.f < 0) return;
        const view = t.frameAt(k.viewMonth).view;
        const lot = spell.lot;
        const allowed = allowedCount(ot, lot, view.parcels.envelopeStories[lot]);
        const cap = capFrom(view.parcels.fzpCap[lot]);
        const most = mostHomes(ot, lot, allowed, cap, spell.existing);
        const cum = new Float32Array(allowed);
        choiceRow(
          view.pre.choice,
          view.pre.choiceStep,
          lot,
          allowed,
          cap,
          spell.existing,
          'market',
          cum
        );
        const drawn = pickOption(cum, allowed, drawOn(spell.stream, P.SIZE, 0));
        expect(k.f).toBe(rule === 'most-homes' ? most : drawn);
        expect(k.btype).toBe(ot.type[ot.offset[lot] + k.f]);
        sized++;
        if (most !== drawn) differ++;
      });
      expect(sized).toBeGreaterThan(0);
      expect(differ).toBeGreaterThan(0);
    }
  });

  it('a clock records the cost step of the frame that sized it and prices on that step', () => {
    const input = fundedMini();
    const choice = input.calibration.choice!;
    const step0 = choice.prices[0];
    const anchors = structuredClone(step0.value.anchors);
    for (const id of ['A', 'B', 'C', 'D', 'E'] as const) anchors[id].costPerHome *= 1.25;
    const from = monthFirstDay(input.asOf, 1) + 3;
    const two: SimInput = {
      ...input,
      calibration: {
        ...input.calibration,
        choice: { ...choice, prices: [step0, { from, value: { ...step0.value, anchors } }] }
      }
    };
    const base = oneMoneyTimeline(two, two.finance!);
    const frames = new Map<number, PolicyFrame>();
    // frames from month 4 read cost step 1, as a compile sets it from the month's first day
    const t: PolicyTimeline = {
      frameAt: (m) => {
        if (m < 4) return base.frameAt(m);
        let f = frames.get(m);
        if (f === undefined) {
          const b = base.frameAt(m);
          frames.set(m, (f = { ...b, id: frameIdOf(`clocks-step|${b.id}`), choiceStep: 1 }));
        }
        return f;
      },
      changes: () => [...new Set([...base.changes(), 4])].sort((a, b) => a - b),
      touched: (m) => (m === 4 ? null : base.touched(m)),
      readyThrough: () => Number.MAX_SAFE_INTEGER
    };
    const statics = staticsOf(two);
    const seen = [0, 0];
    eachSpell(two, 3, two.asOf, (spell, sh) => {
      for (const kind of KINDS) {
        const k = kindClock(statics, t, 12, sh, spell, kind);
        if (k.T === 0 || k.proto === null) continue;
        const cstep = k.viewMonth >= 4 ? 1 : 0;
        expect(k.cstep).toBe(cstep);
        const shipped = PROTOTYPES.some((p) => p === k.proto);
        // step 0 is the shipped anchors; step 1 never is
        expect(shipped).toBe(cstep === 0 && k.proto.id.length === 1);
        if (cstep === 1) expect(k.price.endsWith('@1')).toBe(kind === 'market');
        seen[cstep]++;
      }
    });
    expect(seen[0]).toBeGreaterThan(0);
    expect(seen[1]).toBeGreaterThan(0);
  });
});

describe('the bonus seam on a funded size (contracts Task 6)', () => {
  const input = fundedMini();
  const frame = oneMoneyTimeline(input, input.finance!).frameAt(1);
  const view = frame.view;
  const statics = staticsOf(input);
  const PROV = { tier: 4 as const, label: 'invented', sources: [], method: 'test' };
  const ROOM = { A: 0.5, B: 0.5, C: 0.5, D: 0.5, E: 0.5 };
  const MODEL: BonusModel = {
    room: { market: ROOM, affordable: ROOM },
    storyRoom: { A: 0.4, B: 0.375, C: 0.384615, D: 0.333333, E: 0.5 },
    takeUp: {
      market: { upTo: [999999], share: [1] },
      affordable: { upTo: [999999], share: [1] }
    },
    localProgramStacks: false,
    nearTransit: null,
    provenance: {
      room: PROV,
      storyRoom: PROV,
      takeUp: PROV,
      localProgramStacks: PROV,
      nearTransit: PROV
    }
  };

  it('largestFundedSize equals what apply.ts computed, for every lot of the mini city', () => {
    // topYield(view, lot) per lot, captured by a one-off run on the code before the move
    const want = captured as number[];
    expect(want).toHaveLength(view.parcels.count);
    for (let lot = 0; lot < view.parcels.count; lot++) {
      const bonus = bonusArgOf(frame, statics, lot, 0.3, 'market');
      expect(largestFundedSize(view, lot, bonus)).toBe(want[lot]);
    }
  });

  it('bonusArgOf gives no model and a closed lot on a calibration with no bonus', () => {
    for (const lot of [0, 6, 14]) {
      expect(bonusArgOf(frame, statics, lot, 0.4, 'affordable')).toEqual({
        u: 0.4,
        cohort: 'affordable',
        model: undefined,
        open: false,
        nearTransit: false
      });
    }
  });

  it('sizeIn with a closed lot or no model is the size with no bonus', () => {
    const shut: SizeBonus = {
      u: 0.01,
      cohort: 'affordable',
      model: MODEL,
      open: false,
      nearTransit: false
    };
    let sized = 0;
    for (let lot = 0; lot < view.parcels.count; lot++) {
      const existing = view.parcels.existingUnits[lot];
      for (const uS of [0.05, 0.3, 0.6, 0.95]) {
        for (const rule of ['market', 'most-homes'] as const) {
          const none = bonusArgOf(frame, statics, lot, 0.01, 'market');
          const a = sizeIn(view, frame.choiceStep, lot, existing, uS, rule, none);
          const b = sizeIn(view, frame.choiceStep, lot, existing, uS, rule, shut);
          expect(b).toEqual(a);
          if (a !== null) sized++;
        }
      }
    }
    expect(sized).toBeGreaterThan(0);
  });

  it('two choice contexts over one parcels object give each its own priced prototype', () => {
    const choice = view.pre.choice;
    const step0 = choice.m.prices[0];
    const anchors = structuredClone(step0.value.anchors);
    for (const id of ['A', 'B', 'C', 'D', 'E'] as const) anchors[id].costPerHome *= 2;
    const doubledModel: ChoiceModel = {
      ...choice.m,
      prices: [{ from: step0.from, value: { ...step0.value, anchors } }]
    };
    const other = {
      parcels: view.parcels,
      pre: { ...view.pre, choice: choiceCtxOf(choice.t, doubledModel, choice.ht) }
    };
    let compared = 0;
    for (let lot = 0; lot < view.parcels.count; lot++) {
      const existing = view.parcels.existingUnits[lot];
      const B = bonusArgOf(frame, statics, lot, 0.5, 'market');
      const a = sizeIn(view, 0, lot, existing, 0.5, 'market', B);
      const b = sizeIn(other, 0, lot, existing, 0.5, 'market', B);
      // the doubled cost may pick another option: compare where both pick the same one
      if (a === null || b === null || a.f !== b.f) continue;
      expect(b.proto).not.toBe(a.proto);
      expect(b.proto.costPerHome).toBeCloseTo(a.proto.costPerHome * 2, 6);
      compared++;
    }
    expect(compared).toBeGreaterThan(0);
  });
});
