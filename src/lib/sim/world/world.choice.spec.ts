// The developer's choice at a start (building-choice Task 9): the option the size draw picks,
// a second start on a demolished lot, a second cost step, and a lot no option gains on.
import { describe, expect, it } from 'vitest';
import { NULL_CAP } from '$lib/data/policy-codec';
import { stockTable } from '$lib/sim/levers/layers';
import { parcelsView } from '$lib/sim/levers/view';
import { bonusEnvelope, priceStepOf } from '$lib/sim/choice/bonus';
import {
  allowedCount,
  capFrom,
  choiceRow,
  optionHomes,
  pickOption,
  topHomes
} from '$lib/sim/choice/choose';
import type { ChoiceModel, PriceStep } from '$lib/sim/choice/types';
import { precomputeOf } from '$lib/sim/world/input/build';
import type { SimInput } from '$lib/sim/world/input/types';
import { MINI_NO_GAIN_ID } from './fixtures/mini-parcels';
import { miniPolicy } from './fixtures/mini-policy';
import { miniCity } from './fixtures/mini-parcels';
import { monthFirstDay } from './months';
import { staticsOf } from './statics';
import { miniInput } from './test/mini';
import { horizonMonth, Recorder, runWorld, SEEDS } from './test/run';
import { changingAt, frameOf, oneFrame, viewOf } from './test/timeline';
import { ORIGIN_SIM, type World } from './types';
import { scheduleAt } from './read';
import { bonusModel, limitedTo, withBonus } from './fixtures/bonus-fixture';
import { drawOn, P } from './rules/rng';
import { fundedMini, oneMoneyTimeline, runFunded } from './funding/test/fixtures';

const input = miniInput();
const t = input.options;

/**
 * A world on `o.input`'s own view. With `stepFrom`, frames from that month read cost step 1, as a
 * compile sets `choiceStep` from the step in force on each month's first day.
 */
function runMini(o: { months: number; seed?: number; input?: SimInput; stepFrom?: number }) {
  const inp = o.input ?? input;
  const f = frameOf(inp);
  const timeline =
    o.stepFrom === undefined
      ? oneFrame(f)
      : changingAt(o.stepFrom, f, { ...f, id: 1, choiceStep: 1 }, null);
  const rec = new Recorder();
  const w = runWorld(staticsOf(inp), timeline, o.seed ?? 1, o.months, rec);
  return { w, rec };
}

/** Simulated rows in row order: lot, start day, option index, units, stories, type. */
function starts(w: World) {
  const p = w.projects;
  const out: { lot: number; day: number; k: number; units: number; stories: number }[] = [];
  for (let r = 0; r < p.n; r++) {
    if (p.origin[r] !== ORIGIN_SIM) continue;
    out.push({
      lot: p.src[r],
      day: p.revDay[firstRev(w, r)],
      k: p.level[r],
      units: p.revUnits[firstRev(w, r)],
      stories: p.revStories[firstRev(w, r)]
    });
  }
  return out;
}

function firstRev(w: World, row: number): number {
  const p = w.projects;
  let at = p.revLast[row];
  while (p.revPrev[at] >= 0) at = p.revPrev[at];
  return at;
}

describe("a start chooses among the lot's options", () => {
  it('starts the option the size draw picks and records its type and stories', () => {
    const { w } = runMini({ months: horizonMonth(input.asOf) });
    const p = w.projects;
    let seen = 0;
    for (let r = 0; r < p.n; r++) {
      if (p.origin[r] !== ORIGIN_SIM || p.funded[r] === 1) continue;
      const lot = p.src[r];
      // the row's option as last revised (a revision moves within the type)
      const j = t.offset[lot] + p.level[r];
      expect(p.revStories[p.revLast[r]]).toBe(t.stories[j]);
      expect(p.btype[r]).toBe(t.type[j]);
      expect(p.level[r]).toBeLessThan(allowedCount(t, lot, input.parcels.envelopeStories[lot]));
      seen++;
    }
    expect(seen).toBeGreaterThan(0);
  });

  it("a simulated schedule's revisions carry their options, the last the row's", () => {
    let revised = 0;
    let seen = 0;
    for (const seed of SEEDS.slice(0, 4)) {
      const { w } = runMini({ months: horizonMonth(input.asOf), seed });
      const p = w.projects;
      const statics = staticsOf(input);
      for (let r = 0; r < p.n; r++) {
        if (p.origin[r] !== ORIGIN_SIM) continue;
        const s = scheduleAt(w, statics, r, Number.MAX_SAFE_INTEGER)!;
        const lot = p.src[r];
        for (const rev of s.revisions) {
          expect(rev.option).toBeDefined();
          expect(rev.stories).toBe(t.stories[t.offset[lot] + rev.option!]);
        }
        expect(s.revisions.at(-1)!.option).toBe(p.level[r]);
        if (s.revisions.length > 1) revised++;
        seen++;
      }
    }
    expect(seen).toBeGreaterThan(0);
    expect(revised).toBeGreaterThan(0);
  });

  it('rebuilds the choice row against 0 existing on a demolished lot', () => {
    let checked = 0;
    for (const seed of SEEDS) {
      const { w } = runMini({ months: horizonMonth(input.asOf), seed });
      const p = w.projects;
      const byLot = new Map<number, number[]>();
      for (let r = 0; r < p.n; r++) {
        if (p.origin[r] !== ORIGIN_SIM || p.funded[r] === 1) continue;
        byLot.set(p.src[r], [...(byLot.get(p.src[r]) ?? []), r]);
      }
      for (const [lot, rows] of byLot) {
        for (const r of rows.slice(1)) {
          if (p.existing[r] !== 0 || input.parcels.existingUnits[lot] === 0) continue;
          const cap = input.parcels.fzpCap[lot];
          const j = t.offset[lot] + p.level[r];
          expect(p.revUnits[firstRev(w, r)]).toBe(
            optionHomes(t, j, cap === NULL_CAP ? null : cap, 0)
          );
          checked++;
        }
      }
      if (checked > 0) break;
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('changes the choice for starts after a second cost step only', () => {
    const months = 120;
    const D = monthFirstDay(input.asOf, 60);
    const choice = input.calibration.choice!;
    const step0 = choice.prices[0];
    const anchors = structuredClone(step0.value.anchors);
    for (const id of ['C', 'D'] as const) anchors[id].costPerHome *= 0.7;
    const cheaperTypeI: PriceStep = { ...step0.value, anchors };
    const two: ChoiceModel = { ...choice, prices: [step0, { from: D, value: cheaperTypeI }] };
    const twoInput: SimInput = {
      ...input,
      calibration: { ...input.calibration, choice: two }
    };
    const before = (s: ReturnType<typeof starts>) => s.filter((x) => x.day < D);
    const after = (s: ReturnType<typeof starts>) => s.filter((x) => x.day >= D);
    let differs = false;
    for (const seed of SEEDS) {
      const one = starts(runMini({ months, seed }).w);
      const other = starts(runMini({ months, seed, input: twoInput, stepFrom: 60 }).w);
      expect(before(other)).toEqual(before(one));
      if (JSON.stringify(after(other)) !== JSON.stringify(after(one))) differs = true;
    }
    expect(differs).toBe(true);
  });

  it('marks a lot whose cap is at or below existing homes as not hostable', () => {
    const city = miniCity();
    const layers = { parcels: input.parcels, policy: miniPolicy(city), options: t };
    const lot = input.parcels.index.get(MINI_NO_GAIN_ID)!;
    const table = stockTable(layers, 'fzp');
    expect(table.cap[lot]).toBeLessThanOrEqual(input.parcels.existingUnits[lot]);
    const parcels = parcelsView(input.parcels, table, input.parcels.localProgram, t);
    expect(parcels.hostable[lot]).toBe(0);
    const pre = precomputeOf({ ...input, parcels });
    expect(pre.hazard[lot]).toBe(0);
    expect(pre.logit[lot]).toBe(-Infinity);
  });
});

/**
 * The first candidate lot whose envelope under a 5-story limit opens (an in-limit option gains a
 * home, one above 5 stories gains after the bonus cap), against its homes now.
 */
function bonusLot(o: { tall?: boolean } = {}): number {
  const m = bonusModel({ takeUp: 1, localProgramStacks: true, storyRoom: 1 / 3 });
  const pre = precomputeOf(input);
  const prices = priceStepOf(pre.choice, pre.choiceStep);
  for (const lot of pre.candidates) {
    const cap = capFrom(input.parcels.fzpCap[lot]);
    const existing = input.parcels.existingUnits[lot];
    if (input.parcels.envelopeStories[lot] <= 5) continue;
    if (o.tall && t.stories[t.offset[lot + 1] - 1] <= Math.round(5 * (1 + 1 / 3))) continue;
    const env = bonusEnvelope(t, lot, 5, cap, existing, m.room.market, m.storyRoom, prices, null);
    if (env !== null) return lot;
  }
  throw new Error('no mini lot opens a bonus at 5 stories');
}

describe('a start takes the density bonus', () => {
  const takeUp1 = bonusModel({ takeUp: 1, localProgramStacks: true, storyRoom: 1 / 3 });

  it('a start with take-up 1 on a lot limited to 5 stories builds above 5 stories within the bonus cap', () => {
    const lot = bonusLot();
    const inp = limitedTo(withBonus(input, takeUp1), lot, 5);
    const pre = precomputeOf(inp);
    const step = pre.choiceStep;
    const prices = priceStepOf(pre.choice, step);
    const cap = capFrom(inp.parcels.fzpCap[lot]);
    const statics = staticsOf(inp);
    const allowed = allowedCount(t, lot, 5);
    const cum = new Float32Array(t.offset[lot + 1] - t.offset[lot]);
    let seen = 0;
    for (const seed of SEEDS) {
      const { w } = runMini({ months: horizonMonth(input.asOf), seed, input: inp });
      const p = w.projects;
      for (let r = 0; r < p.n; r++) {
        if (p.origin[r] !== ORIGIN_SIM || p.funded[r] === 1 || p.src[r] !== lot) continue;
        const existing = p.existing[r];
        const envelope = bonusEnvelope(
          t,
          lot,
          5,
          cap,
          existing,
          takeUp1.room.market,
          takeUp1.storyRoom,
          prices,
          null
        )!;
        const s = scheduleAt(w, statics, r, Number.MAX_SAFE_INTEGER)!;
        const first = s.revisions[0];
        expect(first.stories!).toBeGreaterThan(5);
        expect(first.units).toBeLessThanOrEqual(envelope.cap);
        expect(first.option!).toBeGreaterThanOrEqual(allowed);
        choiceRow(pre.choice, step, lot, allowed, cap, existing, 'market', cum);
        const f = pickOption(cum, allowed, drawOn(p.stream[r], P.SIZE, 0));
        const j = t.offset[lot] + f;
        expect(s.bonus).toEqual({
          base: envelope.base,
          within: { units: optionHomes(t, j, cap, existing), stories: t.stories[j] }
        });
        expect(p.limitStories[r]).toBe(5);
        expect(p.env[r]).toBe(envelope.stories);
        expect(p.optCap[r]).toBe(envelope.cap);
        expect(p.top[r]).toBe(topHomes(t, lot, allowed, cap, existing));
        expect(p.top[r]).toBe(envelope.base);
        seen++;
      }
    }
    expect(seen).toBeGreaterThan(0);
  });

  it('take-up 0 and no model leave every start as it was', () => {
    const none = withBonus(input, undefined);
    const zero = withBonus(input, bonusModel({ takeUp: 0, localProgramStacks: true }));
    const months = horizonMonth(input.asOf);
    for (const seed of SEEDS.slice(0, 4)) {
      const plain = runMini({ months, seed });
      const a = runMini({ months, seed, input: none });
      const b = runMini({ months, seed, input: zero });
      expect(a.rec.events).toEqual(plain.rec.events);
      expect(b.rec.events).toEqual(plain.rec.events);
      for (const [w, inp] of [
        [b.w, zero],
        [a.w, none]
      ] as const) {
        const statics = staticsOf(inp);
        for (let r = 0; r < w.projects.n; r++) {
          if (w.projects.origin[r] !== ORIGIN_SIM) continue;
          expect(scheduleAt(w, statics, r, Number.MAX_SAFE_INTEGER)!.bonus).toBeUndefined();
          expect(w.projects.limitStories[r]).toBe(0);
        }
      }
    }
  });

  it("a bonus project's resizes stay within the bonus cap and its type", () => {
    const lot = bonusLot();
    const inp = limitedTo(withBonus(input, takeUp1), lot, 5);
    let bonusRows = 0;
    for (const seed of SEEDS) {
      const { w } = runMini({ months: horizonMonth(input.asOf), seed, input: inp });
      const p = w.projects;
      for (let r = 0; r < p.n; r++) {
        if (p.origin[r] !== ORIGIN_SIM || p.bonusBase[r] === 0) continue;
        const from = t.offset[p.src[r]];
        for (let at = p.revLast[r]; at >= 0; at = p.revPrev[at]) {
          expect(p.revUnits[at]).toBeLessThanOrEqual(p.optCap[r]);
          expect(t.type[from + p.revLevel[at]]).toBe(p.btype[r]);
        }
        bonusRows++;
      }
    }
    expect(bonusRows).toBeGreaterThan(0);
  });

  it("every bonus row's revisions stay within its story limit, the bonus's round(limit × 4/3)", () => {
    const lot = bonusLot({ tall: true });
    expect(t.stories[t.offset[lot + 1] - 1]).toBeGreaterThan(7);
    const inp = limitedTo(withBonus(input, takeUp1), lot, 5);
    let onLot = 0;
    let rows = 0;
    for (const seed of SEEDS) {
      const { w } = runMini({ months: horizonMonth(input.asOf), seed, input: inp });
      const p = w.projects;
      for (let r = 0; r < p.n; r++) {
        if (p.origin[r] !== ORIGIN_SIM || p.bonusBase[r] === 0) continue;
        const most = Math.round(p.limitStories[r] * (1 + 1 / 3));
        expect(p.env[r]).toBeLessThanOrEqual(most);
        expect(p.stories[r]).toBeLessThanOrEqual(p.env[r]);
        for (let at = p.revLast[r]; at >= 0; at = p.revPrev[at])
          expect(p.revStories[at]).toBeLessThanOrEqual(p.env[r]);
        if (p.src[r] === lot) {
          expect(p.env[r]).toBe(7);
          onLot++;
        }
        rows++;
      }
    }
    expect(onLot).toBeGreaterThan(0);
    expect(rows).toBeGreaterThan(0);
  });

  it("every bonus row starts with more homes than its in-limit size (the pick's floor)", () => {
    // The tall lots limited to 12 stories, where their options above the limit begin with fewer
    // homes than the tallest within it (13 stories: 332 against 380 on one); the others above 5
    // limited to 5.
    let inp = withBonus(input, takeUp1);
    for (let lot = 0; lot < inp.parcels.envelopeStories.length; lot++) {
      const last = t.stories[t.offset[lot + 1] - 1];
      if (last > 13) inp = limitedTo(inp, lot, 12);
      else if (inp.parcels.envelopeStories[lot] > 5) inp = limitedTo(inp, lot, 5);
    }
    let rows = 0;
    for (const seed of SEEDS) {
      const { w } = runMini({ months: horizonMonth(input.asOf), seed, input: inp });
      const p = w.projects;
      for (let r = 0; r < p.n; r++) {
        if (p.origin[r] !== ORIGIN_SIM || p.bonusBase[r] === 0) continue;
        expect(p.revUnits[firstRev(w, r)]).toBeGreaterThan(p.withinUnits[r]);
        rows++;
      }
    }
    expect(rows).toBeGreaterThan(0);
  });

  it('the bonus never makes a lot host', () => {
    const lot = input.parcels.index.get(MINI_NO_GAIN_ID)!;
    const inp = withBonus(input, takeUp1);
    for (const seed of SEEDS.slice(0, 4)) {
      const { w } = runMini({ months: horizonMonth(input.asOf), seed, input: inp });
      const p = w.projects;
      let rows = 0;
      for (let r = 0; r < p.n; r++) if (p.origin[r] === ORIGIN_SIM && p.src[r] === lot) rows++;
      expect(rows).toBe(0);
    }
  });

  it('capacity and the start-odds features are the same with and without a bonus model', () => {
    const other = withBonus(input, bonusModel({ takeUp: 1 }));
    const a = precomputeOf(input);
    const b = precomputeOf(other);
    expect(b).not.toBe(a);
    expect(Array.from(b.candidates)).toEqual(Array.from(a.candidates));
    for (let s = 0; s < a.choice.from.length; s++) {
      const ca = a.columns(s);
      const cb = b.columns(s);
      expect(cb.expHomes).toEqual(ca.expHomes);
      expect(cb.expStories).toEqual(ca.expStories);
      expect(cb.valueOverCost).toEqual(ca.valueOverCost);
      expect(cb.gains).toEqual(ca.gains);
      expect(cb.best).toEqual(ca.best);
      expect(cb.logit).toEqual(ca.logit);
    }
    expect(viewOf(other).parcels.hostable).toEqual(viewOf(input).parcels.hostable);
  });
});

describe('a funded affordable start near transit', () => {
  it('a funded affordable size above the ordinary envelope starts with the near-transit row', () => {
    // every lot limited to 5 stories and in the near-transit set: the ordinary envelope reaches
    // round(5 × 4/3) = 7 stories, the near-transit one max(7, 5 + 3) = 8
    const LIMIT = 5;
    const base = fundedMini();
    const envelopeStories = base.parcels.envelopeStories.map((s) => Math.min(s, LIMIT));
    const limited = { ...base, parcels: { ...base.parcels, envelopeStories } };
    const lots = limited.parcels.count;
    const m = bonusModel({
      takeUp: 1,
      localProgramStacks: true,
      storyRoom: 1 / 3,
      nearTransit: { addedStories: 3, rows: Array.from({ length: lots }, (_, i) => i), count: lots }
    });
    const inp = withBonus(limited, m);
    const view = viewOf(inp);
    const parcels = view.parcels;
    const choice = view.pre.choice;
    const prices = priceStepOf(choice, view.pre.choiceStep);
    let near = 0;
    let taller = 0;
    for (const seed of [1, 2, 3, 4]) {
      const { world } = runFunded(staticsOf(inp), oneMoneyTimeline(inp, inp.finance!), seed, 120);
      const p = world.projects;
      for (let r = 0; r < p.n; r++) {
        if (p.origin[r] !== ORIGIN_SIM || p.funded[r] !== 1 || p.bonusBase[r] === 0) continue;
        if (p.kind[r] !== 1) continue;
        const lot = p.src[r];
        const envelopeOf = (added: number | null) =>
          bonusEnvelope(
            t,
            lot,
            parcels.envelopeStories[lot],
            capFrom(parcels.fzpCap[lot]),
            p.existing[r],
            m.room.affordable,
            m.storyRoom,
            prices,
            added
          );
        const env = envelopeOf(3)!;
        expect(p.optCap[r]).toBe(env.cap);
        expect(p.env[r]).toBe(env.stories);
        const ordinary = envelopeOf(null);
        if (ordinary === null || t.stories[t.offset[lot] + p.level[r]] > ordinary.stories) taller++;
        near++;
      }
    }
    expect(near).toBeGreaterThan(0);
    // not vacuous: some funded size is above the ordinary envelope's stories (or has none)
    expect(taller).toBeGreaterThan(0);
  });
});
