import { describe, expect, it, vi } from 'vitest';
import { P, drawOn, seedHash, streamOf } from '$lib/sim/world/rules/rng';
import type { AffordableInFlight, InFlightProject } from '$lib/timelapse/projects';
import { PATHWAYS, STAGE_ORDER } from '$lib/timelapse/types';
import { addProject, emptyWorld } from './columns';
import { miniAffordable } from './fixtures/money-mini';
import { MINI_AS_OF, MINI_PROJECTS } from './fixtures/mini-projects';
import { miniAffordableModel } from './fixtures/money-mini';
import type { SimInput } from './input/types';
import type { PolicyTimeline } from './policy/frame';
import {
  dueMonthOf,
  markReady,
  phaseDaysOf,
  readyStageOf,
  rowStaticsOf,
  waitsForMoney,
  type Sys3
} from './pipeline';
import { scheduleAt } from './read';
import { staticsOf, type Statics } from './statics';
import { miniInput } from './test/mini';
import { EMPTY_FINANCE, FakeMoney, affordableInput, buildableLot } from './test/money';
import { Recorder, SEEDS, runWorld } from './test/run';
import { changingAt, frameOf, oneFrame } from './test/timeline';
import { affordableBuilding } from './affordable';
import {
  BACKING_CITY,
  BACKING_OWN,
  END_ALIVE,
  FIN_AWARDED,
  FIN_BUILDING,
  FIN_COMMITTED,
  FIN_NONE,
  FIN_SEEKING,
  NO_DAY,
  ORIGIN_MASTER,
  ORIGIN_PHASE,
  ORIGIN_PIPELINE,
  RULE_NONE,
  RULE_PIPELINE,
  type StepSink,
  type World
} from './types';
import { createWorld, step, withMoney } from './world';

// `x.money` as world.ts hands it to system 3: each `createProjects` and `followProject` call's.
const seen = vi.hoisted(() => ({ create: [] as boolean[], follow: [] as boolean[] }));
vi.mock('./pipeline', async (importOriginal) => {
  const m = await importOriginal<typeof import('./pipeline')>();
  return {
    ...m,
    createProjects: (x: Sys3) => {
      seen.create.push(x.money);
      m.createProjects(x);
    },
    followProject: (...a: Parameters<typeof m.followProject>) => {
      seen.follow.push(a[0].money);
      m.followProject(...a);
    }
  };
});

const SEED = 3;
const input = affordableInput();
const statics = staticsOf(input);
const timeline = oneFrame(frameOf(input, { finance: EMPTY_FINANCE }));
const ENTITLED = STAGE_ORDER.indexOf('entitled');
const PERMIT_FILED = STAGE_ORDER.indexOf('permitFiled');

/** Runs a money world through `through`, starting one affordable row in month 1. */
function runWithRow(through: number) {
  const fake = new FakeMoney();
  const rec = new Recorder();
  let row = -1;
  fake.onMonth = (ctx) => {
    if (ctx.month !== 1) return;
    const lot = buildableLot(ctx);
    const b = affordableBuilding(ctx, lot)!;
    row = ctx.startAffordable(lot, ctx.firstDay + 3, {
      backing: BACKING_CITY,
      view: ctx.frame.view,
      ...b
    });
  };
  const m = withMoney(fake, null);
  const w = runWorld(statics, timeline, SEED, through, rec, {
    create: m.createWorld,
    step: m.step,
    plan: m.planDue
  });
  return { w, rec, fake, row };
}

describe('readyStageOf', () => {
  it('is entitled, or permitFiled on permitOnly', () => {
    expect(readyStageOf('discretionary')).toBe(ENTITLED);
    expect(readyStageOf('streamlined')).toBe(ENTITLED);
    expect(readyStageOf('permitOnly')).toBe(PERMIT_FILED);
  });
});

describe('ready', () => {
  it('is set on entering entitled and sent just after that enter', () => {
    const { w, rec, fake, row } = runWithRow(240);
    expect(row).toBeGreaterThanOrEqual(0);
    const mine = rec.events.filter((e) => e.row === row);
    const at = mine.findIndex((e) => e.kind === 'enter' && e.stage === 'entitled');
    expect(at).toBeGreaterThanOrEqual(0);
    const enter = mine[at];
    expect(mine[at + 1]).toMatchObject({ kind: 'ready', row, day: enter.day });
    expect(mine.filter((e) => e.kind === 'ready')).toHaveLength(1);
    expect(w.projects.ready[row]).toBe(enter.day);
    const log = fake.events.filter((e) => e.row === row);
    const i = log.findIndex((e) => e.kind === 'enter' && e.stage === 'entitled');
    expect(log[i + 1]).toMatchObject({ kind: 'ready', row, day: enter.day });
  });

  it('is never set or sent for a market row', () => {
    const { w, rec, row } = runWithRow(240);
    const p = w.projects;
    let markets = 0;
    for (let r = 0; r < p.n; r++) {
      if (p.fin[r] !== FIN_NONE) continue;
      markets++;
      expect(p.ready[r]).toBe(NO_DAY);
    }
    expect(markets).toBeGreaterThan(0);
    for (const e of rec.events) {
      if (e.kind === 'ready') expect(e.row).toBe(row);
    }
    // no money system at all: no row is ready, none is sent
    const plain = new Recorder();
    const w2 = runWorld(staticsOf(miniInput()), oneFrame(frameOf(miniInput())), SEED, 120, plain);
    expect(plain.events.some((e) => e.kind === 'ready')).toBe(false);
    for (let r = 0; r < w2.projects.n; r++) expect(w2.projects.ready[r]).toBe(NO_DAY);
  });
});

describe('markReady', () => {
  function rowOf(pathway: string, fin: number) {
    const w: World = emptyWorld(0);
    const row = addProject(w.projects);
    w.projects.pathway[row] = PATHWAYS.indexOf(pathway as (typeof PATHWAYS)[number]);
    w.projects.fin[row] = fin;
    const rec = new Recorder();
    return { x: { w, out: rec as StepSink } as unknown as Sys3, row, rec };
  }

  it('waits for the pathway ready stage, then sets once', () => {
    const { x, row, rec } = rowOf('permitOnly', FIN_SEEKING);
    markReady(x, row, STAGE_ORDER.indexOf('preApplication'), 10);
    expect(x.w.projects.ready[row]).toBe(NO_DAY);
    markReady(x, row, PERMIT_FILED, 20);
    markReady(x, row, PERMIT_FILED + 1, 30);
    expect(x.w.projects.ready[row]).toBe(20);
    expect(rec.events).toEqual([{ kind: 'ready', row, day: 20, month: 0 }]);
  });

  it('a streamlined row is ready on entitled, not before', () => {
    const { x, row } = rowOf('streamlined', FIN_SEEKING);
    markReady(x, row, ENTITLED - 1, 10);
    expect(x.w.projects.ready[row]).toBe(NO_DAY);
    markReady(x, row, ENTITLED, 11);
    expect(x.w.projects.ready[row]).toBe(11);
  });

  it('does nothing on a market row', () => {
    const { x, row, rec } = rowOf('streamlined', FIN_NONE);
    markReady(x, row, ENTITLED, 10);
    expect(x.w.projects.ready[row]).toBe(NO_DAY);
    expect(rec.events).toEqual([]);
  });
});

// Recorded affordable projects (D1) and affordable phases in a money world (E1).
const M = MINI_PROJECTS;
const S = STAGE_ORDER.length;
const PERMIT_ISSUED = STAGE_ORDER.indexOf('permitIssued');
const D1 = miniAffordable();
const IN_CONSTRUCTION: AffordableInFlight = { ...D1[0], cityCommitted: 0, cityPaid: 500_000 };
const NOWHERE: StepSink = { event() {} };

/** D1 on five recorded projects, each with the fields in `over` laid over it. */
function d1(
  over: Record<string, Partial<AffordableInFlight>> = {}
): Record<string, Partial<InFlightProject>> {
  const base: Record<string, AffordableInFlight> = {
    [M.entitledStreamlined]: D1[0],
    [M.permitFiled]: D1[1],
    [M.preApplication]: D1[2],
    [M.permitIssued]: D1[3],
    [M.construction]: IN_CONSTRUCTION
  };
  return Object.fromEntries(
    Object.entries(base).map(([id, a]) => [id, { affordable: { ...a, ...(over[id] ?? {}) } }])
  );
}

const financed = (input: SimInput) => oneFrame(frameOf(input, { finance: EMPTY_FINANCE }));

/** A money world (a `FakeMoney` on frames with finance) made and stepped through `through`. */
function runMoney(
  input: SimInput,
  through: number,
  seed = SEED,
  opts: { rebuildEvery?: number; create?: typeof createWorld } = {}
) {
  const s = staticsOf(input);
  const fake = new FakeMoney();
  const rec = new Recorder();
  const m = withMoney(fake);
  const w = runWorld(s, financed(input), seed, through, rec, {
    create: m.createWorld,
    step: m.step,
    plan: m.planDue,
    ...opts
  });
  return { w, rec, fake, statics: s, asOf: s.asOf };
}

/** `runMoney` through month 0: the world as `createWorld` leaves it. */
const load = (input: SimInput, seed = SEED) => runMoney(input, 0, seed);

/** The row of project `id` with `origin` (and phase `sub`); -1 for none. */
function rowOf(w: World, s: Statics, id: string, origin = ORIGIN_PIPELINE, sub = 0): number {
  const k = s.projects.findIndex((p) => p.id === id);
  const p = w.projects;
  for (let r = 0; r < p.n; r++) {
    if (p.origin[r] === origin && p.src[r] === k && p.sub[r] === sub) return r;
  }
  return -1;
}

const affordableRows = (w: World) =>
  Array.from({ length: w.projects.n }, (_, r) => r).filter((r) => w.projects.fin[r] !== FIN_NONE);

describe('loading a recorded affordable project in a money world', () => {
  it('takes each fin case and the columns from D1', () => {
    const { w, statics: s, asOf } = load(affordableInput({ projects: d1() }));
    const p = w.projects;
    const row = (id: string) => {
      const r = rowOf(w, s, id);
      expect(r).toBeGreaterThanOrEqual(0);
      return r;
    };
    const es = row(M.entitledStreamlined);
    expect([p.fin[es], p.committedOn[es], p.held[es], p.paid[es], p.backing[es]]).toEqual([
      FIN_COMMITTED,
      asOf,
      6_000_000,
      1_000_000,
      BACKING_CITY
    ]);
    expect([p.applied[es], p.awarded[es], p.closing[es], p.funded[es], p.lost[es]]).toEqual([
      NO_DAY,
      NO_DAY,
      NO_DAY,
      0,
      0
    ]);
    const pf = row(M.permitFiled);
    expect([p.fin[pf], p.awarded[pf], p.applied[pf], p.funded[pf], p.lost[pf]]).toEqual([
      FIN_AWARDED,
      20_000,
      20_000,
      1,
      1
    ]);
    expect([p.committedOn[pf], p.held[pf], p.paid[pf], p.backing[pf]]).toEqual([
      NO_DAY,
      4_000_000,
      2_000_000,
      BACKING_CITY
    ]);
    const pa = row(M.preApplication);
    expect([p.fin[pa], p.backing[pa], p.held[pa], p.paid[pa], p.committedOn[pa]]).toEqual([
      FIN_SEEKING,
      BACKING_OWN,
      0,
      0,
      NO_DAY
    ]);
    expect([p.applied[pa], p.awarded[pa], p.funded[pa]]).toEqual([NO_DAY, NO_DAY, 0]);
    const pi = row(M.permitIssued);
    expect([p.fin[pi], p.committedOn[pi], p.held[pi], p.paid[pi]]).toEqual([
      FIN_COMMITTED,
      asOf,
      3_000_000,
      0
    ]);
    const co = row(M.construction);
    expect([p.fin[co], p.held[co], p.paid[co], p.backing[co], p.committedOn[co]]).toEqual([
      FIN_BUILDING,
      0,
      500_000,
      BACKING_CITY,
      NO_DAY
    ]);
    // a construction row's programmes are money-core's (initPools), not the loader's
    expect(p.programmes[co]).toBe('');
    for (const r of [es, pf, pa, pi, co]) {
      expect([p.kind[r], p.certain[r], p.rule[r]]).toEqual([1, 1, RULE_NONE]);
    }
    expect(affordableRows(w).sort()).toEqual([es, pf, pa, pi, co].sort());
    const market = row(M.crossCell);
    expect([p.kind[market], p.certain[market], p.fin[market], p.rule[market]]).toEqual([
      0,
      0,
      FIN_NONE,
      RULE_PIPELINE
    ]);
  });

  it('refuses, naming the project, bad City dollars and lost above 255', () => {
    const loadWith = (over: Record<string, Partial<AffordableInFlight>>) => () =>
      load(affordableInput({ projects: d1(over) }));
    const es = M.entitledStreamlined;
    for (const v of [6_000_000.5, -1, NaN]) {
      expect(loadWith({ [es]: { cityCommitted: v } })).toThrow(es);
      expect(loadWith({ [es]: { cityCommitted: v } })).toThrow(/cityCommitted/);
    }
    for (const v of [1_000_000.25, -1]) {
      expect(loadWith({ [es]: { cityPaid: v } })).toThrow(es);
      expect(loadWith({ [es]: { cityPaid: v } })).toThrow(/cityPaid/);
    }
    // not City-backed, with City dollars
    expect(loadWith({ [M.preApplication]: { cityPaid: 1 } })).toThrow(M.preApplication);
    expect(loadWith({ [M.preApplication]: { cityCommitted: 1 } })).toThrow(M.preApplication);
    // in construction, with City dollars still committed
    expect(loadWith({ [M.construction]: { cityCommitted: 1 } })).toThrow(M.construction);
    expect(loadWith({ [M.construction]: { cityCommitted: 1 } })).toThrow(/cityCommitted/);
    expect(loadWith({ [M.permitFiled]: { lost: 256 } })).toThrow(M.permitFiled);
    expect(loadWith({ [M.permitFiled]: { lost: 256 } })).toThrow(/lost/);
    for (const v of [-1, 1.5]) {
      expect(loadWith({ [M.permitFiled]: { lost: v } })).toThrow(M.permitFiled);
      expect(loadWith({ [M.permitFiled]: { lost: v } })).toThrow(/lost/);
    }
    const ok = load(affordableInput({ projects: d1({ [M.permitFiled]: { lost: 255 } }) }));
    expect(ok.w.projects.lost[rowOf(ok.w, ok.statics, M.permitFiled)]).toBe(255);
    // outside a money world the loader reads none of it
    const bad = affordableInput({ projects: d1({ [es]: { cityCommitted: 0.5, lost: 999 } }) });
    expect(() => createWorld(staticsOf(bad), financed(bad), SEED, NOWHERE)).not.toThrow();
  });

  it('a row loaded in construction keeps closing NO_DAY, funded 1 with a bond award', () => {
    const { w, statics: s } = load(
      affordableInput({ projects: d1({ [M.construction]: { bondAward: MINI_AS_OF - 400 } }) })
    );
    const co = rowOf(w, s, M.construction);
    expect([w.projects.fin[co], w.projects.closing[co], w.projects.funded[co]]).toEqual([
      FIN_BUILDING,
      NO_DAY,
      1
    ]);
  });

  it('a row loaded awarded gets its closing day, never before the dataset date', () => {
    const at = load(affordableInput({ projects: d1() }));
    const pf = rowOf(at.w, at.statics, M.permitFiled);
    expect(at.w.projects.closing[pf]).toBe(at.asOf);
    const early = at.asOf - 30;
    const days = [120, 180, 240];
    const lags = new Set<number>();
    for (const seed of SEEDS) {
      const b = load(
        affordableInput({ projects: d1({ [M.permitFiled]: { bondAward: early } }) }),
        seed
      );
      const r = rowOf(b.w, b.statics, M.permitFiled);
      const p = b.w.projects;
      const u = drawOn(p.stream[r], P.CLOSING, 0);
      const lag = days[Math.floor(u * days.length)];
      lags.add(lag);
      expect(p.closing[r]).toBe(early + lag);
      expect(p.closing[r]).toBeGreaterThan(b.asOf);
      expect([p.fin[r], p.awarded[r], p.applied[r], p.funded[r]]).toEqual([
        FIN_AWARDED,
        early,
        early,
        1
      ]);
    }
    expect(lags.size).toBeGreaterThan(1);
  });

  it('a row loaded awarded with no affordable model closes on the later of its award and the dataset date', () => {
    for (const shift of [-30, 10]) {
      const award = MINI_AS_OF + shift;
      const b = load(
        affordableInput({ model: null, projects: d1({ [M.permitFiled]: { bondAward: award } }) })
      );
      const r = rowOf(b.w, b.statics, M.permitFiled);
      expect(b.w.projects.fin[r]).toBe(FIN_AWARDED);
      expect(b.w.projects.closing[r]).toBe(Math.max(award, MINI_AS_OF));
    }
  });

  it('refuses an empty closing-day table on a row loaded awarded', () => {
    const m = miniAffordableModel();
    const model = { ...m, closingDays: { ...m.closingDays, days: [] } };
    const input = affordableInput({
      model,
      projects: d1({ [M.permitFiled]: { bondAward: MINI_AS_OF - 30 } })
    });
    expect(() => load(input)).toThrow('calibration.affordable.closingDays.days is empty');
  });

  it('a row loaded part-way through a stage leaves it after the dataset date', () => {
    const input = affordableInput({ projects: d1() });
    for (const seed of SEEDS) {
      let checked = 0;
      let partWay = 0;
      const m = withMoney(new FakeMoney());
      const create: typeof createWorld = (st, tl, sd, out) => {
        const w = m.createWorld(st, tl, sd, out);
        const p = w.projects;
        for (const r of affordableRows(w)) {
          checked++;
          expect(p.leave[r] > st.asOf || waitsForMoney(w, r)).toBe(true);
          if (!waitsForMoney(w, r) && p.used[r] > 0) partWay++;
        }
        return w;
      };
      expect(() => runMoney(input, 120, seed, { rebuildEvery: 1, create })).not.toThrow();
      expect(checked).toBe(5);
      expect(partWay).toBe(4);
    }
  });

  it('a row loaded at permitIssued waits from the start', () => {
    const { w, rec, statics: s, asOf } = runMoney(affordableInput({ projects: d1() }), 60);
    const r = rowOf(w, s, M.permitIssued);
    const p = w.projects;
    expect(waitsForMoney(w, r)).toBe(true);
    expect([p.stage[r], p.endKind[r], p.outcome[r]]).toEqual([PERMIT_ISSUED, END_ALIVE, 0]);
    expect(p.leave[r]).toBe(p.entered[r * S + PERMIT_ISSUED]);
    expect(dueMonthOf(w, asOf, r)).toBe(0);
    expect(rec.events.filter((e) => e.row === r && e.month > 0)).toEqual([]);
    expect(rec.events.some((e) => e.row === r && e.kind === 'start')).toBe(true);
  });

  it('draws no exit and no revision over 20 full runs and 1,000 draws per stage', () => {
    const input = affordableInput({ projects: d1() });
    const s = staticsOf(input);
    const tl = financed(input);
    const m = withMoney(new FakeMoney());
    for (let seed = 1; seed <= 1000; seed++) {
      const w = m.createWorld(s, tl, seed, NOWHERE);
      const rows = affordableRows(w);
      expect(rows).toHaveLength(5);
      for (const r of rows) {
        expect([w.projects.outcome[r], w.projects.rule[r]]).toEqual([0, RULE_NONE]);
      }
    }
    const phased = affordableInput({ projects: d1(), phases: { [M.entitled3]: [1, 2] } });
    let ends = 0;
    for (const seed of SEEDS) {
      const { w, rec } = runMoney(phased, 240, seed);
      const mine = new Set(affordableRows(w));
      expect(mine.size).toBe(7);
      for (const e of rec.events) {
        if (!mine.has(e.row)) continue;
        expect(e.kind).not.toBe('revise');
        if (e.kind === 'end') {
          ends++;
          expect(e.how).toBe('complete');
        }
      }
    }
    expect(ends).toBeGreaterThan(0);
  });

  it("ignores a master's own affordable", () => {
    const keyed = runMoney(
      affordableInput({ projects: { [M.entitled3]: { affordable: D1[0] } } }),
      240
    );
    expect(keyed.statics.projects.find((p) => p.id === M.entitled3)?.affordable).toEqual(D1[0]);
    const master = rowOf(keyed.w, keyed.statics, M.entitled3, ORIGIN_MASTER);
    expect(master).toBeGreaterThanOrEqual(0);
    expect([keyed.w.projects.fin[master], keyed.w.projects.kind[master]]).toEqual([FIN_NONE, 0]);
    expect(affordableRows(keyed.w)).toEqual([]);
    const plain = runMoney(affordableInput(), 240);
    expect(keyed.rec.events).toEqual(plain.rec.events);
    expect(keyed.fake.events).toEqual([]);
  });
});

describe('ready at load and on permitFiled', () => {
  it('a row loaded at or past its ready stage is ready on the dataset date, with the opening events', () => {
    const { w, rec, statics: s, asOf } = runMoney(affordableInput({ projects: d1() }), 120);
    for (const id of [M.entitledStreamlined, M.permitFiled, M.permitIssued, M.construction]) {
      const r = rowOf(w, s, id);
      const opening = rec.events.filter((e) => e.row === r && e.month === 0);
      const last = opening.map((e) => e.kind).lastIndexOf('enter');
      expect(last).toBeGreaterThan(0);
      expect(opening[last + 1]).toEqual({ kind: 'ready', row: r, day: asOf, month: 0 });
      expect(opening.slice(last + 2)).toEqual([]);
      expect(rec.events.filter((e) => e.row === r && e.kind === 'ready')).toHaveLength(1);
      expect(w.projects.ready[r]).toBe(asOf);
    }
    const pa = rowOf(w, s, M.preApplication);
    expect(rec.events.some((e) => e.row === pa && e.month === 0 && e.kind === 'ready')).toBe(false);
    // and none for a market row loaded past its ready stage
    const market = rowOf(w, s, M.crossCell);
    expect(rec.events.some((e) => e.row === market && e.kind === 'ready')).toBe(false);
  });

  it('on a pathway with no entitled stage, ready on entering permitFiled', () => {
    const projects = { ...d1(), [M.preApplication]: { pathway: 'permitOnly', affordable: D1[2] } };
    const {
      w,
      rec,
      fake,
      statics: s
    } = runMoney(
      affordableInput({ projects: projects as Record<string, Partial<InFlightProject>> }),
      240
    );
    const r = rowOf(w, s, M.preApplication);
    expect(PATHWAYS[w.projects.pathway[r]]).toBe('permitOnly');
    const mine = rec.events.filter((e) => e.row === r);
    const at = mine.findIndex((e) => e.kind === 'enter' && e.stage === 'permitFiled');
    expect(at).toBeGreaterThan(0);
    expect(mine[at + 1]).toMatchObject({ kind: 'ready', row: r, day: mine[at].day });
    expect(mine.filter((e) => e.kind === 'ready')).toHaveLength(1);
    expect(w.projects.ready[r]).toBe(mine[at].day);
    expect(fake.events.some((e) => e.row === r && e.kind === 'ready')).toBe(true);
  });
});

describe('affordable phases', () => {
  it('an affordable phase takes its columns when it files and is ready on its filing day', () => {
    const {
      w,
      rec,
      fake,
      statics: s
    } = runMoney(affordableInput({ phases: { [M.entitled3]: [1] } }), 60);
    const p = w.projects;
    const ph1 = rowOf(w, s, M.entitled3, ORIGIN_PHASE, 1);
    expect(ph1).toBeGreaterThanOrEqual(0);
    expect([p.kind[ph1], p.backing[ph1], p.certain[ph1], p.rule[ph1]]).toEqual([
      1,
      BACKING_CITY,
      1,
      RULE_NONE
    ]);
    expect(p.fin[ph1]).toBe(FIN_SEEKING);
    const filed = p.entered[ph1 * S + PERMIT_FILED];
    const mine = rec.events.filter((e) => e.row === ph1);
    expect(mine.slice(0, 3).map(({ month: _m, ...e }) => e)).toEqual([
      { kind: 'start', row: ph1, day: filed },
      { kind: 'enter', row: ph1, day: filed, stage: 'permitFiled' },
      { kind: 'ready', row: ph1, day: filed }
    ]);
    expect(p.ready[ph1]).toBe(filed);
    // the columns were set before its 'start': the money tee passed it on
    expect(fake.events.filter((e) => e.row === ph1).slice(0, 3)).toEqual(
      mine.slice(0, 3).map(({ month: _m, ...e }) => e)
    );
    const ph2 = rowOf(w, s, M.entitled3, ORIGIN_PHASE, 2);
    expect(ph2).toBeGreaterThanOrEqual(0);
    expect([p.kind[ph2], p.fin[ph2], p.rule[ph2], p.ready[ph2]]).toEqual([
      0,
      FIN_NONE,
      RULE_PIPELINE,
      NO_DAY
    ]);
  });

  /** Phase `i`'s drawn gap of entitled3 (i 2 or 3) and the uniform it was drawn on. */
  function gapOf(input: SimInput, money: boolean, i: number, seed = SEED) {
    const s = staticsOf(input);
    const tl = financed(input);
    const frame = tl.frameAt(1);
    const w = withMoney(new FakeMoney()).createWorld(s, tl, seed, NOWHERE);
    const x: Sys3 = {
      w,
      statics: s,
      timeline: tl,
      frame,
      sh: seedHash(seed),
      out: NOWHERE,
      rs: rowStaticsOf(s, frame.view),
      freed: [],
      money
    };
    const k = s.projects.findIndex((p) => p.id === M.entitled3);
    const days = phaseDaysOf(x, rowOf(w, s, M.entitled3, ORIGIN_MASTER));
    const u = drawOn(streamOf(x.sh, x.rs[k].entity, i), P.PHASE_GAP, 0);
    return { gap: days[i - 1] - Math.max(days[i - 2], s.asOf) - 1, u, cal: frame.calibration };
  }

  it("the gap between two affordable phases is one of affordable.phaseGap.days, today's with no model", () => {
    const both = affordableInput({ phases: { [M.entitled3]: [1, 2] } });
    const bare = affordableInput({ model: null, phases: { [M.entitled3]: [1, 2] } });
    let differs = 0;
    for (const seed of SEEDS) {
      const a = gapOf(both, true, 2, seed);
      const days = a.cal.affordable!.phaseGap.days;
      expect(a.gap).toBe(days[Math.floor(a.u * days.length)]);
      const today = a.cal.phaseGap.days;
      const todays = today[Math.floor(a.u * today.length)];
      if (a.gap !== todays) differs++;
      // the same input outside a money world, and with no model: today's
      expect(gapOf(both, false, 2, seed).gap).toBe(todays);
      const n = gapOf(bare, true, 2, seed);
      expect(n.gap).toBe(n.cal.phaseGap.days[Math.floor(n.u * n.cal.phaseGap.days.length)]);
      // phase 3 is a market phase after an affordable one: today's
      const c = gapOf(both, true, 3, seed);
      expect(c.gap).toBe(today[Math.floor(c.u * today.length)]);
    }
    expect(differs).toBeGreaterThan(0);
  });

  it('refuses an empty phase-gap table where an affordable pair reads it', () => {
    const m = miniAffordableModel();
    const model = { ...m, phaseGap: { ...m.phaseGap, days: [] } };
    const input = affordableInput({ model, phases: { [M.entitled3]: [1, 2] } });
    expect(() => gapOf(input, true, 2)).toThrow('calibration.affordable.phaseGap.days is empty');
  });

  it("the gap of an affordable phase to a market one is today's", () => {
    const one = affordableInput({ phases: { [M.entitled3]: [1] } });
    for (const seed of SEEDS) {
      const a = gapOf(one, true, 2, seed);
      const today = a.cal.phaseGap.days;
      expect(a.gap).toBe(today[Math.floor(a.u * today.length)]);
    }
  });
});

describe('outside a money world nothing changes', () => {
  const keyed = affordableInput({ projects: d1(), phases: { [M.entitled3]: [1] } });

  /** Events of 240 months in the unfunded world and under withMoney(null). */
  function runs(input: SimInput) {
    const s = staticsOf(input);
    const tl = financed(input);
    const modes = {
      plain: { create: createWorld, step },
      fundingNull: withMoney(null)
    };
    return Object.fromEntries(
      Object.entries(modes).map(([name, api]) => {
        const rec = new Recorder();
        const opts =
          'createWorld' in api
            ? { create: api.createWorld, step: api.step, plan: api.planDue }
            : api;
        const w = runWorld(s, tl, SEED, 240, rec, opts);
        expect(affordableRows(w)).toEqual([]);
        expect(w.projects.n).toBeGreaterThan(0);
        return [name, rec.events];
      })
    );
  }

  it('under withMoney(null) and in the unfunded world, D1 projects and an affordable phase give the same events as without the key', () => {
    const s = staticsOf(keyed);
    expect(s.projects.filter((p) => p.affordable !== undefined)).toHaveLength(5);
    expect(s.projects.find((p) => p.id === M.entitled3)?.phases?.[0].affordable).toBe(true);
    const a = runs(keyed);
    const b = runs(affordableInput());
    for (const name of ['plain', 'fundingNull']) {
      expect(a[name].length).toBeGreaterThan(0);
      expect(a[name]).toEqual(b[name]);
    }
  });

  it('a money system on a timeline with no finance loads D1 projects as today', () => {
    const s = staticsOf(keyed);
    const tl = oneFrame(frameOf(keyed));
    const fake = new FakeMoney();
    const m = withMoney(fake);
    const rec = new Recorder();
    const w = runWorld(s, tl, SEED, 240, rec, {
      create: m.createWorld,
      step: m.step,
      plan: m.planDue
    });
    expect(fake.log).toEqual([]);
    expect(affordableRows(w)).toEqual([]);
    const plain = new Recorder();
    runWorld(s, tl, SEED, 240, plain);
    expect(rec.events).toEqual(plain.events);
  });
});

describe('Sys3.money', () => {
  function moneyIn(
    api: Partial<ReturnType<typeof withMoney>>,
    tl: (i: SimInput) => PolicyTimeline
  ) {
    const input = affordableInput();
    seen.create.length = 0;
    seen.follow.length = 0;
    runWorld(staticsOf(input), tl(input), SEED, 24, NOWHERE, {
      create: api.createWorld,
      step: api.step,
      plan: api.planDue
    });
    expect(seen.create).toHaveLength(1);
    expect(seen.follow.length).toBeGreaterThan(0);
    return { create: seen.create[0], follow: [...new Set(seen.follow)] };
  }
  const none = (i: SimInput) => oneFrame(frameOf(i));

  it('is true only under withMoney with a money system on a timeline with finance', () => {
    expect(moneyIn(withMoney(new FakeMoney()), financed)).toEqual({ create: true, follow: [true] });
    expect(moneyIn(withMoney(new FakeMoney()), none)).toEqual({ create: false, follow: [false] });
    expect(moneyIn(withMoney(null), financed)).toEqual({ create: false, follow: [false] });
    expect(moneyIn({ createWorld, step }, financed)).toEqual({ create: false, follow: [false] });
  });

  it("follows the month's frame: false from the month finance stops", () => {
    const input = affordableInput();
    const tl = changingAt(
      13,
      frameOf(input, { finance: EMPTY_FINANCE }),
      frameOf(input, { id: 1 }),
      new Int32Array(0)
    );
    const m = withMoney(new FakeMoney());
    seen.follow.length = 0;
    const months: [number, boolean][] = [];
    const stepAndLog: typeof step = (w, due, st, t, sd, out) => {
      const from = seen.follow.length;
      m.step(w, due, st, t, sd, out);
      for (const b of seen.follow.slice(from)) months.push([w.month, b]);
    };
    runWorld(staticsOf(input), tl, SEED, 24, NOWHERE, {
      create: m.createWorld,
      step: stepAndLog,
      plan: m.planDue
    });
    expect(months.some(([mo]) => mo < 13)).toBe(true);
    expect(months.some(([mo]) => mo >= 13)).toBe(true);
    for (const [mo, b] of months) expect(b).toBe(mo < 13);
  });
});

describe("a phase's existing homes", () => {
  /** Entitled3's phase 1 (affordable) and phase 2 (market) given `demolishes` (absent for undefined). */
  function withDemolishes(d1: number | undefined, d2: number | undefined) {
    const base = affordableInput({ phases: { [M.entitled3]: [1] } });
    const projects = base.projects.map((p) =>
      p.id !== M.entitled3
        ? p
        : {
            ...p,
            phases: p.phases!.map((ph, j) => {
              const d = j === 0 ? d1 : j === 1 ? d2 : undefined;
              if (d === undefined) return ph;
              return { ...ph, demolishes: d };
            })
          }
    );
    return { ...base, projects };
  }

  /** The `existing` column and the schedule's existingUnits of phases 1 and 2, money or not. */
  function existingOf(input: SimInput, money: boolean) {
    const s = staticsOf(input);
    const w = money
      ? runMoney(input, 60).w
      : runWorld(s, financed(input), SEED, 60, new Recorder(), {});
    return [1, 2].map((i) => {
      const row = rowOf(w, s, M.entitled3, ORIGIN_PHASE, i);
      expect(row).toBeGreaterThanOrEqual(0);
      const at = scheduleAt(w, s, row, s.asOf + 20000);
      return [w.projects.existing[row], at?.existingUnits];
    });
  }

  it('a phase with demolishes takes that count, one with none takes its lots', () => {
    const s = staticsOf(affordableInput());
    const view = frameOf(affordableInput(), { finance: EMPTY_FINANCE }).view;
    const rs = rowStaticsOf(s, view);
    const k = s.projects.findIndex((p) => p.id === M.entitled3);
    const lots = rs[k].phased!.phases.map((ph) => ph.existing);
    // with none given: the lots' homes, in both worlds
    for (const money of [true, false]) {
      const none = existingOf(withDemolishes(undefined, undefined), money);
      expect(none).toEqual(lots.slice(0, 2).map((n) => [n, n]));
    }
    // given: that count, not the lots', in both worlds, for the affordable and the market phase
    for (const money of [true, false]) {
      const a = existingOf(withDemolishes(lots[0] + 7, lots[1] + 11), money);
      expect(a).toEqual([
        [lots[0] + 7, lots[0] + 7],
        [lots[1] + 11, lots[1] + 11]
      ]);
      // zero is a count too
      expect(existingOf(withDemolishes(0, 0), money)).toEqual([
        [0, 0],
        [0, 0]
      ]);
      // one given, one not
      expect(existingOf(withDemolishes(undefined, 4), money)).toEqual([
        [lots[0], lots[0]],
        [4, 4]
      ]);
    }
  });

  it('demolishes is read at the static, 0 included', () => {
    const input = withDemolishes(0, 9);
    const rs = rowStaticsOf(staticsOf(input), frameOf(input, { finance: EMPTY_FINANCE }).view);
    const k = staticsOf(input).projects.findIndex((p) => p.id === M.entitled3);
    expect(rs[k].phased!.phases.map((ph) => ph.existing).slice(0, 2)).toEqual([0, 9]);
  });
});
