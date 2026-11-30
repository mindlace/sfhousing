import { describe, expect, it } from 'vitest';
import type { ParcelId } from '$lib/data/parcel';
import { bonusEnvelope, pickBonus, priceStepOf } from '$lib/sim/choice/bonus';
import { allowedCount, capFrom, choiceRow, pickOption } from '$lib/sim/choice/choose';
import type { BonusModel } from '$lib/sim/choice/types';
import type { StopType } from '$lib/sim/levers/brushes';
import type { SimInput } from '$lib/sim/world/input/types';
import {
  customQuery,
  queryKey,
  ruleQueries,
  type CustomBrush,
  type TransitBand
} from '$lib/sim-page/policy';
import type { Effect, Policy, SimPolicy4 } from '$lib/timeline/policy4';
import { bonusModel, withBonus } from './fixtures/bonus-fixture';
import { monthOfDay } from './months';
import { bonusOpenOn, nearTransitOn, rowStaticsOf } from './pipeline';
import { compileTimeline } from './policy/compile';
import type { PolicyFrame, PolicyTimeline } from './policy/frame';
import { copyAttribution, hasAttribution, limitsAt } from './policy/limits';
import { miniCompileCtx } from './policy/test/compile-fixtures';
import { closedOver, parkedOver } from './policy/test/derived';
import { miniDoc, span } from './policy/test/fixtures';
import { staticsOf } from './statics';
import { ORIGIN_MASTER, ORIGIN_PHASE, ORIGIN_PIPELINE, ORIGIN_SIM } from './types';
import type { World } from './types';
import { benchInput } from './test/cities.node';
import { miniInput } from './test/mini';
import { createWorld } from './world';
import { reviseOnEntry } from './stage';
import { MINI_PROJECTS } from './fixtures/mini-projects';
import type { InFlightProject } from '$lib/timelapse/projects';
import { STAGE_ORDER } from '$lib/timelapse/types';
import { Recorder, SEEDS, horizonMonth, runWorld } from './test/run';
import { frameOf, oneFrame, viewOf } from './test/timeline';

/** The bench city with one entitled master whose phase 2 is planned before phase 1's gap ends. */
function outOfOrder(): SimInput {
  const bench = benchInput();
  const master = bench.projects.find((p) => p.id === 'CASE:SYN-M1PRX')!;
  const phases = master.phases!.map((ph, j) => ({
    ...ph,
    plannedPermitFiled: j === 0 ? null : j === 1 ? bench.asOf + 1 : ph.plannedPermitFiled
  }));
  return { ...bench, projects: [{ ...master, phases }] };
}

describe('phases', () => {
  const input = outOfOrder();
  const statics = staticsOf(input);

  // Each seed's phase filings, kept from whichever test ran the seed first (each run steps the
  // whole bench city), so each test holds on its own when run alone or shuffled.
  const filings = new Map<number, Recorder['events']>();
  const runOf = (seed: number) => {
    const rec = new Recorder();
    const w = runWorld(statics, oneFrame(frameOf(input)), seed, horizonMonth(input.asOf), rec);
    const filed = rec.events.filter((e) => e.kind === 'phaseFiled');
    filings.set(seed, filed);
    return { w, filed };
  };
  const firstPhase = (seed: number) => {
    const filed = filings.get(seed) ?? runOf(seed).filed;
    const first = filed[0];
    return first !== undefined && first.kind === 'phaseFiled' ? first.phase : 0;
  };

  it.each(SEEDS)('seed %i: phases file in day order when a plan date comes first', (seed) => {
    const { filed } = runOf(seed);
    expect(filed.length).toBe(input.projects[0].phases!.length);
    for (let i = 1; i < filed.length; i++) {
      expect(filed[i].day).toBeGreaterThanOrEqual(filed[i - 1].day);
    }
    for (const e of filed) expect(monthOfDay(input.asOf, e.day)).toBe(e.month);
  });

  it('some seed files a later phase first', () => {
    expect(SEEDS.some((seed) => firstPhase(seed) > 1)).toBe(true);
  });

  it('rowStaticsOf is memoised per statics and view', () => {
    const view = viewOf(input);
    const rs = rowStaticsOf(statics, view);
    expect(rowStaticsOf(statics, view)).toBe(rs);
    expect(rowStaticsOf(staticsOf(input), view)).not.toBe(rs);
    expect(rs[0].phased!.phases.map((ph) => ph.projectId)[1]).toBe('CASE:SYN-M1PRX:phase:2');
  });
});

describe('nearTransitOn', () => {
  it('reads row i at bit i mod 8 of byte floor(i ÷ 8)', () => {
    const m = bonusModel({ nearTransit: { addedStories: 3, rows: [0, 7, 8, 13], count: 20 } });
    const on = Array.from({ length: 20 }, (_, i) => nearTransitOn(m, i));
    expect(on.flatMap((x, i) => (x ? [i] : []))).toEqual([0, 7, 8, 13]);
  });

  it('is false past the set and with the rule null', () => {
    const m = bonusModel({ nearTransit: { addedStories: 3, rows: [0], count: 8 } });
    expect(nearTransitOn(m, 8)).toBe(false);
    expect(nearTransitOn(m, 1000)).toBe(false);
    expect(nearTransitOn(bonusModel(), 0)).toBe(false);
  });

  it('decodes the set once per model object', () => {
    const m = bonusModel({ nearTransit: { addedStories: 3, rows: [2], count: 8 } });
    const lots = m.nearTransit!.lots;
    let reads = 0;
    Object.defineProperty(m.nearTransit, 'lots', { get: () => (reads++, lots) });
    for (let i = 0; i < 100; i++) nearTransitOn(m, i % 8);
    expect(reads).toBe(1);
  });
});

describe('bonusOpenOn: no bonus where the Local Program sets the limit', () => {
  const W = 12;
  const CTX = miniCompileCtx({ windowMonths: W, finance: true, market: true });
  const lpInput = CTX.input;
  const localProgram = staticsOf(lpInput).localProgram;
  const index = CTX.layers.parcels.index;
  const L_ID = '0026T001A' as ParcelId;
  const L = index.get(L_ID)!;
  const OTHER_ID = '2999A013' as ParcelId;
  const stroke = (lng: number) => ({ path: [[lng, 37.7] as [number, number]], radiusM: 50 });
  const PAINT_L: CustomBrush = {
    id: 'paint-l',
    kind: 'paint',
    strokes: [stroke(-122.4)],
    stories: 9
  };
  const PAINT_OTHER: CustomBrush = {
    id: 'paint-other',
    kind: 'paint',
    strokes: [stroke(-122.41)],
    stories: 9
  };
  const BANDS: TransitBand[] = [{ maxM: 402, stories: 9 }];
  const LOTS: Record<string, ParcelId[]> = {
    [queryKey(customQuery(PAINT_L))]: [L_ID],
    [queryKey(customQuery(PAINT_OTHER))]: [OTHER_ID],
    [queryKey(ruleQueries({ id: 'r', kind: 'transit', stopTypes: ['metro'], bands: BANDS })[0])]: [
      L_ID
    ]
  };
  const compile = (doc: SimPolicy4, ctx = CTX): PolicyTimeline => {
    const c = compileTimeline(doc, LOTS, ctx, 'plan');
    expect(c.step(Infinity)).toBe(true);
    return c.result();
  };
  // policies from month 1 on the compile input's own dataset date
  const pol = (id: string, where: Policy['where'], what: Effect): Policy => ({
    id,
    label: id,
    preset: null,
    on: true,
    where,
    spans: [span(lpInput.asOf, 1, null, what)]
  });
  const paintedPolicy = (id: string, brushes: CustomBrush[]) =>
    pol(id, { tag: 'painted' }, { tag: 'brushes', brushes });
  const transitPolicy = (id: string, stopTypes: StopType[], bands: TransitBand[]) =>
    pol(id, { tag: 'transit', stopTypes }, { tag: 'bands', bands });
  const noStack = bonusModel({ takeUp: 1, localProgramStacks: false });
  const stacks = bonusModel({ takeUp: 1, localProgramStacks: true });

  it('the lot is a dataset Local Program lot whose limit is the plan’s under current law', () => {
    expect(localProgram[L]).toBe(1);
    expect(limitsAt(compile(miniDoc()).frameAt(1), L).owner.kind).toBe('fzp');
  });

  it('current law, stacks false: closed on the lot, with the Local Program streamlined or not', () => {
    const on = compile(miniDoc()).frameAt(1);
    expect(on.view.parcels.localProgram[L]).toBe(1);
    expect(bonusOpenOn(on, L, noStack, localProgram)).toBe(false);
    // A reconciled document always streamlines the Local Program (every preset keeps it), so the
    // switch off is the compiled frame over a view whose column is all 0, as zoningLevers makes
    // it, with the compile's limits.
    const parcels = { ...on.view.parcels, localProgram: new Uint8Array(localProgram.length) };
    const off: PolicyFrame = { ...on, view: { ...on.view, parcels } };
    copyAttribution(on, off);
    expect(off.view.parcels.localProgram.every((v) => v === 0)).toBe(true);
    expect(bonusOpenOn(off, L, noStack, localProgram)).toBe(false);
  });

  it('a paint and a transit rule each owning the lot’s limit: open', () => {
    const painted = compile(miniDoc(paintedPolicy('p', [PAINT_L]))).frameAt(1);
    expect(limitsAt(painted, L).owner.kind).toBe('paint');
    expect(bonusOpenOn(painted, L, noStack, localProgram)).toBe(true);
    const ruled = compile(miniDoc(transitPolicy('r', ['metro'], BANDS))).frameAt(1);
    expect(limitsAt(ruled, L).owner.kind).toBe('rule');
    expect(bonusOpenOn(ruled, L, noStack, localProgram)).toBe(true);
  });

  it('stacks true: open; a lot outside the Local Program on a hand-built frame: open, no throw', () => {
    expect(bonusOpenOn(compile(miniDoc()).frameAt(1), L, stacks, localProgram)).toBe(true);
    const bare = frameOf(lpInput);
    const outside = localProgram.indexOf(0);
    expect(outside).toBeGreaterThanOrEqual(0);
    expect(bonusOpenOn(bare, outside, noStack, localProgram)).toBe(true);
    expect(bonusOpenOn(bare, L, stacks, localProgram)).toBe(true);
  });

  it('a hand-built frame: the plan owns every limit, so a Local Program lot is closed, no throw', () => {
    const bare = frameOf(lpInput);
    expect(hasAttribution(bare)).toBe(false);
    expect(() => limitsAt(bare, L)).toThrow(RangeError);
    expect(bonusOpenOn(bare, L, noStack, localProgram)).toBe(false);
    expect(bonusOpenOn(bare, L, stacks, localProgram)).toBe(true);
    const outside = localProgram.indexOf(0);
    expect(bonusOpenOn(bare, outside, noStack, localProgram)).toBe(true);
    for (let lot = 0; lot < localProgram.length; lot++)
      expect(bonusOpenOn(bare, lot, noStack, localProgram)).toBe(localProgram[lot] !== 1);
  });

  it('the same lot and draws in the plan and the comparison give the same bonus decision', () => {
    const plan = compile(miniDoc(paintedPolicy('p', [PAINT_OTHER]))).frameAt(1);
    const law = compile(miniDoc()).frameAt(1);
    const other = index.get(OTHER_ID)!;
    expect(plan.view.parcels.envelopeStories[other]).not.toBe(
      law.view.parcels.envelopeStories[other]
    );
    const draws = [0.01, 0.2, 0.5, 0.8, 0.99];
    let compared = 0;
    let open = 0;
    let closed = 0;
    for (let lot = 0; lot < localProgram.length; lot++) {
      const env = plan.view.parcels.envelopeStories[lot];
      if (env !== law.view.parcels.envelopeStories[lot]) continue;
      const gate = bonusOpenOn(plan, lot, noStack, localProgram);
      expect(bonusOpenOn(law, lot, noStack, localProgram)).toBe(gate);
      if (gate) open++;
      else closed++;
      if (!gate) continue;
      const cap = capFrom(plan.view.parcels.fzpCap[lot]);
      const existing = plan.view.parcels.existingUnits[lot];
      for (const uSize of draws)
        for (const uBonus of draws) {
          const pick = (f: PolicyFrame) => {
            const choice = f.view.pre.choice;
            const step = f.choiceStep ?? f.view.pre.choiceStep;
            // the in-limit size the same draw picks, the bonus's floor
            const allowed = allowedCount(choice.t, lot, env);
            const cum = new Float32Array(allowed);
            if (!choiceRow(choice, step, lot, allowed, cap, existing, 'market', cum)) return null;
            const within = pickOption(cum, allowed, uSize);
            if (within < 0) return null;
            return pickBonus(
              choice,
              step,
              lot,
              env,
              cap,
              existing,
              noStack,
              'market',
              'market',
              uSize,
              uBonus,
              null,
              within
            );
          };
          const a = pick(plan);
          expect(pick(law)).toEqual(a);
          if (a !== null) compared++;
        }
    }
    expect(open).toBeGreaterThan(0);
    expect(closed).toBeGreaterThan(0);
    expect(compared).toBeGreaterThan(0);
  });

  it('a frame of closedTimeline and of a parking view: the same answer as the base, no throw', () => {
    const bases = [compile(miniDoc()), compile(miniDoc(paintedPolicy('p', [PAINT_L])))];
    const k = 3;
    for (const t of bases)
      for (const v of [closedOver(t, lpInput, k), parkedOver(t, lpInput, k)]) {
        const f = v.frameAt(k);
        expect(f).not.toBe(t.frameAt(k));
        for (let lot = 0; lot < localProgram.length; lot++)
          expect(bonusOpenOn(f, lot, noStack, localProgram)).toBe(
            bonusOpenOn(t.frameAt(k), lot, noStack, localProgram)
          );
      }
  });

  it('a mini world on current law, take-up 1, stacks false: no bonus on a Local Program lot', () => {
    const lpRows = (m: BonusModel) => {
      const ctx = miniCompileCtx({ windowMonths: 120 });
      const input = withBonus(ctx.input, m);
      const statics = staticsOf(input);
      const c = compileTimeline(miniDoc(), {}, { ...ctx, input }, 'plan');
      expect(c.step(Infinity)).toBe(true);
      const t = c.result();
      let rows = 0;
      let bonus = 0;
      for (const seed of SEEDS.slice(0, 8)) {
        const w = runWorld(statics, t, seed, 120);
        const p = w.projects;
        for (let r = 0; r < p.n; r++) {
          if (p.origin[r] !== ORIGIN_SIM || statics.localProgram[p.src[r]] !== 1) continue;
          rows++;
          if (p.bonusBase[r] > 0) bonus++;
        }
      }
      return { rows, bonus };
    };
    const shut = lpRows(noStack);
    expect(shut.rows).toBeGreaterThan(0);
    expect(shut.bonus).toBe(0);
    // not vacuous: the same world with stacking takes the bonus on some Local Program lot
    expect(lpRows(stacks).bonus).toBeGreaterThan(0);
  });
});

describe('createPipelineRow: a recorded project in flight draws the density bonus', () => {
  const MINI = miniInput();
  const byId = (id: string): InFlightProject => MINI.projects.find((p) => p.id === id)!;
  const edited = (id: string, o: Partial<InFlightProject>): InFlightProject => ({
    ...byId(id),
    ...o
  });
  const inputOf = (ip: InFlightProject, m: BonusModel | undefined): SimInput =>
    withBonus({ ...MINI, projects: [ip] }, m);
  const created = (input: SimInput, seed = 1): { w: World; rec: Recorder } => {
    const rec = new Recorder();
    const w = createWorld(staticsOf(input), oneFrame(frameOf(input)), seed, rec);
    return { w, rec };
  };
  /** The recorded row's ceilings, units, stories and first revision at take-up `takeUp`. */
  const rowOf = (
    ip: InFlightProject,
    takeUp: number,
    o: {
      stacks?: boolean;
      room?: number;
      storyRoom?: number;
      nearTransit?: { addedStories: number; rows: readonly number[]; count: number };
    } = {}
  ) => {
    const m = bonusModel({
      takeUp,
      localProgramStacks: o.stacks ?? true,
      affordableRoom: o.room,
      storyRoom: o.storyRoom ?? 1 / 3,
      nearTransit: o.nearTransit
    });
    const { w } = created(inputOf(ip, m));
    const p = w.projects;
    expect(p.origin[0]).toBe(ORIGIN_PIPELINE);
    return {
      yieldCap: p.yieldCap[0],
      envelope: p.envelope[0],
      units: p.units[0],
      stories: p.stories[0],
      rev: [p.revDay[0], p.revUnits[0], p.revStories[0]]
    };
  };
  // Single-lot rows before construction within their limit and capacity (mini city, view of the
  // input's own lots): entitled on lot 39 (9 homes, 6 of 14 stories, capacity 155, envelope 207
  // homes up to round(14 × 4/3) = 19 of its 41 stories); permitFiled on lot 34 with null stories
  // (2 homes, capacity 9, envelope 14 homes up to round(4 × 4/3) = 5 of its 6 stories).
  const ENTITLED = byId(MINI_PROJECTS.entitledStreamlined);
  const NULL_STORIES = byId(MINI_PROJECTS.permitFiled);
  const AFFORDABLE = { ...ENTITLED, affordableHomes: ENTITLED.units };
  /** The near-transit envelope of `lot` in the mini view: affordable room, no story room, 3 more. */
  const nearOracle = (lot: number) => {
    const m = bonusModel({ takeUp: 1, localProgramStacks: true, storyRoom: 0 });
    const view = viewOf(MINI);
    const parcels = view.parcels;
    const choice = view.pre.choice;
    return bonusEnvelope(
      choice.t,
      lot,
      parcels.envelopeStories[lot],
      capFrom(parcels.fzpCap[lot]),
      parcels.existingUnits[lot],
      m.room.affordable,
      m.storyRoom,
      priceStepOf(choice, view.pre.choiceStep),
      3
    );
  };

  it('an affordable recorded row on a lot whose tallest near option holds fewer homes than the ordinary cap keeps the ordinary cap', () => {
    // lot 39: base 155 as D, ordinary cap round(155 × 4/3) = 207; its tallest option within the
    // near stories (17) holds 183
    const near = { addedStories: 3, rows: [39], count: MINI.parcels.count };
    const env = nearOracle(39);
    expect(env!.cap).toBe(207);
    expect(rowOf(AFFORDABLE, 1, { storyRoom: 0, nearTransit: near }).yieldCap).toBe(207);
    expect(rowOf(ENTITLED, 1).yieldCap).toBe(207);
  });

  it('an affordable recorded row on a near-transit lot resizes up to the near-transit envelope', () => {
    const near = { addedStories: 3, rows: [39], count: MINI.parcels.count };
    const row = rowOf(AFFORDABLE, 1, { storyRoom: 0, nearTransit: near });
    const env = nearOracle(39);
    expect(env).not.toBeNull();
    expect(row.envelope).toBe(17); // max(round(14 × 1), 14 + 3), within its 41 stories
    expect(env!.stories).toBe(17);
    expect(row.yieldCap).toBe(env!.cap);
    expect(row.units).toBe(rowOf(AFFORDABLE, 0).units);
  });

  it('a market recorded row on the same lot, and an affordable one off the set, keep the ordinary envelope', () => {
    const near = { addedStories: 3, rows: [39], count: MINI.parcels.count };
    expect(rowOf(ENTITLED, 1, { storyRoom: 0, nearTransit: near }).envelope).toBe(14);
    expect(
      rowOf(AFFORDABLE, 1, { storyRoom: 0, nearTransit: { ...near, rows: [] } }).envelope
    ).toBe(14);
  });

  it('a single-lot row within its limit and capacity resizes up to the bonus envelope', () => {
    const today = rowOf(ENTITLED, 0);
    const bonus = rowOf(ENTITLED, 1);
    expect(today.yieldCap).toBe(155);
    expect(today.envelope).toBe(14);
    expect(bonus.yieldCap).toBe(207);
    expect(bonus.envelope).toBe(Math.round(today.envelope * (1 + 1 / 3)));
    expect(bonus.envelope).toBe(19);
    expect(bonus.units).toBe(today.units);
    expect(bonus.stories).toBe(today.stories);
    expect(bonus.rev).toEqual(today.rev);
  });

  it("a bonus recorded row's every revision stays within round(limit × 4/3) stories", () => {
    let revisions = 0;
    for (const ip of [ENTITLED, NULL_STORIES]) {
      const today = rowOf(ip, 0).envelope;
      const input = inputOf(
        ip,
        bonusModel({ takeUp: 1, localProgramStacks: true, storyRoom: 1 / 3 })
      );
      for (const seed of SEEDS.slice(0, 8)) {
        const w = runWorld(
          staticsOf(input),
          oneFrame(frameOf(input)),
          seed,
          horizonMonth(input.asOf)
        );
        const p = w.projects;
        expect(p.origin[0]).toBe(ORIGIN_PIPELINE);
        expect(p.envelope[0]).toBeLessThanOrEqual(Math.round(today * (1 + 1 / 3)));
        for (let at = p.revLast[0]; at >= 0; at = p.revPrev[at]) {
          if (Number.isNaN(p.revStories[at])) continue;
          expect(p.revStories[at]).toBeLessThanOrEqual(p.envelope[0]);
          revisions++;
        }
      }
    }
    expect(revisions).toBeGreaterThan(0);
  });

  it('null stories within capacity draws', () => {
    const today = rowOf(NULL_STORIES, 0);
    const bonus = rowOf(NULL_STORIES, 1);
    expect(today).toMatchObject({ yieldCap: 9, envelope: 4 });
    expect(bonus).toMatchObject({ yieldCap: 14, envelope: 5, units: 2 });
    expect(bonus.rev).toEqual(today.rev);
  });

  it.each([
    ['two lots', edited(MINI_PROJECTS.filedPair, { units: 10 })],
    ['null stories, units above capacity', { ...NULL_STORIES, units: 20 }],
    ['over its limit', { ...ENTITLED, stories: 20 }],
    ['in construction', byId(MINI_PROJECTS.construction)]
  ])('%s: today’s ceilings at take-up 1', (_name, ip) => {
    const today = rowOf(ip, 0);
    expect(rowOf(ip, 1)).toEqual(today);
  });

  it('the in-construction row has a bonus envelope, so keeping its ceilings is the rule', () => {
    const ip = byId(MINI_PROJECTS.construction);
    expect(ip.stage).toBe('construction');
    expect(rowOf(ip, 1).yieldCap).toBe(99);
  });

  it('a master and its phases keep today’s ceilings', () => {
    const master = byId(MINI_PROJECTS.singlePhase);
    const ceilings = (takeUp: number) => {
      const input = inputOf(master, bonusModel({ takeUp, localProgramStacks: true }));
      const w = runWorld(staticsOf(input), oneFrame(frameOf(input)), 1, horizonMonth(input.asOf));
      const p = w.projects;
      const out: number[][] = [];
      for (let r = 0; r < p.n; r++) {
        if (p.origin[r] === ORIGIN_MASTER || p.origin[r] === ORIGIN_PHASE)
          out.push([p.origin[r], p.yieldCap[r], p.envelope[r]]);
      }
      return out;
    };
    const today = ceilings(0);
    expect(today.some(([o]) => o === ORIGIN_PHASE)).toBe(true);
    expect(ceilings(1)).toEqual(today);
  });

  it('96 of 100 affordable homes read the affordable room; null the market room', () => {
    const base = byId(MINI_PROJECTS.linked);
    const affordable = rowOf({ ...base, units: 100, affordableHomes: 96 }, 1, { room: 1 });
    const market = rowOf({ ...base, units: 100, affordableHomes: null }, 1, { room: 1 });
    const below = rowOf({ ...base, units: 100, affordableHomes: 94 }, 1, { room: 1 });
    expect(rowOf({ ...base, units: 100 }, 0).yieldCap).toBe(589);
    expect(affordable.yieldCap).toBe(1178);
    expect(market.yieldCap).toBe(785);
    expect(below.yieldCap).toBe(785);
  });

  it('take-up 0 leaves the events equal to no bonus model', () => {
    const eventsOf = (m: BonusModel | undefined) => {
      const input = withBonus(MINI, m);
      const rec = new Recorder();
      runWorld(staticsOf(input), oneFrame(frameOf(input)), 3, 120, rec);
      return rec.events;
    };
    const none = eventsOf(undefined);
    expect(none.length).toBeGreaterThan(0);
    expect(eventsOf(bonusModel({ takeUp: 0, localProgramStacks: true }))).toEqual(none);
  });

  it('reviseOnEntry at probability 1 and ratio 10: to the bonus cap, or no more than today', () => {
    const next = STAGE_ORDER.indexOf('permitIssued');
    const revised = (ip: InFlightProject, takeUp: number, stage: number) => {
      const input = inputOf(ip, bonusModel({ takeUp, localProgramStacks: true }));
      const { w } = created(input);
      const calibration = {
        ...input.calibration,
        revision: {
          ...input.calibration.revision,
          at: STAGE_ORDER.map((s) => ({
            stage: s,
            probability: 1,
            ratio: { edges: [10, 10], probs: [1] }
          }))
        }
      };
      const frame: PolicyFrame = { ...frameOf(input), calibration };
      reviseOnEntry(w, 0, stage, input.asOf + 1, frame);
      return w.projects.revUnits[w.projects.revLast[0]];
    };
    // 2 homes × 10 = 20, held to the bonus cap 14, above the lot's capacity 9
    expect(revised(NULL_STORIES, 1, next)).toBe(14);
    expect(revised(NULL_STORIES, 0, next)).toBe(9);
    // over its limit: 9 × 10 = 90 under today's cap 155, the same at take-up 0 and 1
    const over = { ...ENTITLED, stories: 20 };
    const permitFiled = STAGE_ORDER.indexOf('permitFiled');
    const today = revised(over, 0, permitFiled);
    expect(today).toBeLessThanOrEqual(155);
    expect(revised(over, 1, permitFiled)).toBe(today);
  });
});
