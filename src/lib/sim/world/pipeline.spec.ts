import { describe, expect, it } from 'vitest';
import type { ParcelId } from '$lib/data/parcel';
import { pickBonus } from '$lib/sim/choice/bonus';
import { capFrom } from '$lib/sim/choice/choose';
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
import { bonusModel, withBonus } from './funding/bonus-fixture';
import { monthOfDay } from './months';
import { bonusOpenOn, rowStaticsOf } from './pipeline';
import { compileTimeline } from './policy/compile';
import type { PolicyFrame, PolicyTimeline } from './policy/frame';
import { copyAttribution, hasAttribution, limitsAt } from './policy/limits';
import { miniCompileCtx } from './policy/test/compile-fixtures';
import { closedOver, parkedOver } from './policy/test/derived';
import { miniDoc, span } from './policy/test/fixtures';
import { staticsOf } from './statics';
import { ORIGIN_SIM } from './types';
import { benchInput } from './test/cities.node';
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
          const pick = (f: PolicyFrame) =>
            pickBonus(
              f.view.pre.choice,
              f.choiceStep ?? f.view.pre.choiceStep,
              lot,
              env,
              cap,
              existing,
              noStack,
              'market',
              'market',
              uSize,
              uBonus
            );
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
