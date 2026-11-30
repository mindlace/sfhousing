// The money hook (`withMoney`, E1/E2 and the plug) and `startAffordable`, driven by a fake
// `MoneySystem` on the mini city with a finance frame that has nothing in it.
import { describe, expect, it } from 'vitest';
import { allowedCount, capFrom } from '$lib/sim/choice/choose';
import { bonusEnvelope, priceStepOf } from '$lib/sim/choice/bonus';
import { P, drawOn, seedHash, streamOf } from '$lib/sim/world/rules/rng';
import { PATHWAYS, STAGE_ORDER } from '$lib/timelapse/types';
import { addedStoriesOf, affordableBuilding, bonusArgOf, ruleOf, sizeIn } from './affordable';
import { lotRow, revisionsOf } from './columns';
import { DueList, planCtx, planDue } from './due';
import golden from './fixtures/world-events-mini-seed1.json';
import { bonusModel, withBonus } from './fixtures/bonus-fixture';
import { precomputeOf } from './input/build';
import type { SimInput } from './input/types';
import type { PolicyTimeline } from './policy/frame';
import { lotEntity } from './rates';
import { waitsForMoney } from './pipeline';
import { enterStage, reviseOnEntry } from './stage';
import { staticsOf, type Statics } from './statics';
import { miniInput } from './test/mini';
import {
  EMPTY_FINANCE,
  FakeMoney,
  affordableInput,
  buildableLot,
  lotDueIn,
  lotDueThisMonth
} from './test/money';
import { Recorder, SEEDS, runWorld } from './test/run';
import {
  changingAt,
  everyStage,
  frameOf,
  marketAt,
  oneFrame,
  touchedRows,
  upzoned
} from './test/timeline';
import {
  BACKING_CITY,
  FIN_AWARDED,
  FIN_BUILDING,
  FIN_NONE,
  FIN_SEEKING,
  LOT_HELD,
  LOT_LIVE,
  NO_DAY,
  ORIGIN_SIM,
  RULE_NONE,
  type AffordableStart,
  type CarSystem,
  type Due,
  type StepCtx,
  type StepSink,
  type World,
  type WorldEvent
} from './types';
import { createWorld, step, withMoney } from './world';
import {
  WORLD_GOLDEN_CHANGE,
  WORLD_GOLDEN_SEED,
  WORLD_GOLDEN_THROUGH,
  type GoldenWorldEvent
} from './world.golden.cases';

const SEED = 3;
const PERMIT_ISSUED = STAGE_ORDER.indexOf('permitIssued');
const input = affordableInput();
const statics = staticsOf(input);
const funded = frameOf(input, { finance: EMPTY_FINANCE });
const timeline = oneFrame(funded);

/** The start `b` asks for on `lot`, City-backed, under the month's view. */
function startOf(ctx: StepCtx, lot: number): AffordableStart {
  const b = affordableBuilding(ctx, lot)!;
  return { backing: BACKING_CITY, view: ctx.frame.view, ...b };
}

/** Runs `fake` (and `cars`) under `withMoney` through `through`, its events to `out`. */
function runMoney(
  fake: FakeMoney | null,
  through: number,
  out: StepSink,
  o: { tl?: PolicyTimeline; seed?: number; cars?: CarSystem | null; st?: Statics } = {}
): World {
  const m = withMoney(fake, o.cars ?? null);
  return runWorld(o.st ?? statics, o.tl ?? timeline, o.seed ?? SEED, through, out, {
    create: m.createWorld,
    step: m.step,
    plan: m.planDue
  });
}

/**
 * Awards and releases every row waiting at its permit (E1's wait), on the first day it may: the
 * month's first day, or its permit day when later. Call it from `month`.
 */
function releaseWaiting(ctx: StepCtx): void {
  const p = ctx.world.projects;
  for (let row = 0; row < p.n; row++) {
    if (!waitsForMoney(ctx.world, row)) continue;
    const day = Math.max(ctx.firstDay, p.entered[row * STAGE_ORDER.length + PERMIT_ISSUED]);
    p.fin[row] = FIN_AWARDED;
    p.closing[row] = day;
    ctx.release(row, day);
  }
}

const strip = (events: (WorldEvent & { month: number })[]): WorldEvent[] =>
  events.map(({ month: _m, ...e }) => {
    void _m;
    return e as WorldEvent;
  });

/** True when `row` is a simulated row on `lot`. */
const simOn = (w: World, row: number, lot: number) =>
  w.projects.origin[row] === ORIGIN_SIM && w.projects.src[row] === lot;

/** A `Recorder` whose events also land in a shared log, as `'ev:kind:row'`. */
class LogRecorder extends Recorder {
  constructor(readonly log: string[]) {
    super();
  }
  override event(e: WorldEvent): void {
    super.event(e);
    this.log.push(`ev:${e.kind}:${e.row}`);
  }
}

/** A car system that logs `create` and `step`, counts the events, and lays a view of its own. */
class LogCars implements CarSystem {
  seen = 0;
  views: PolicyTimeline[] = [];
  constructor(
    readonly log: string[],
    readonly view: (t: PolicyTimeline) => PolicyTimeline = (t) => ({ ...t })
  ) {}
  create(): void {
    this.log.push('cars.create');
  }
  onEvent(): void {
    this.seen++;
  }
  step(ctx: StepCtx): void {
    this.log.push(`cars.step:${ctx.month}`);
  }
  timelineOf(_w: World, _s: Statics, t: PolicyTimeline): PolicyTimeline {
    const v = this.view(t);
    this.views.push(v);
    return v;
  }
}

describe('startAffordable', () => {
  it('makes the row as a simulated start, affordable, and holds the lot', () => {
    const fake = new FakeMoney();
    const rec = new Recorder();
    let got: {
      row: number;
      nBefore: number;
      lot: number;
      day: number;
      b: NonNullable<ReturnType<typeof affordableBuilding>>;
      from: number;
      t: StepCtx['frame']['view']['pre']['choice']['t'];
    } | null = null;
    fake.onMonth = (ctx) => {
      if (ctx.month !== 1) return;
      const lot = buildableLot(ctx);
      const b = affordableBuilding(ctx, lot)!;
      const day = ctx.firstDay + 3;
      const nBefore = ctx.world.projects.n;
      const from = rec.events.length;
      const row = ctx.startAffordable(lot, day, {
        backing: BACKING_CITY,
        view: ctx.frame.view,
        ...b
      });
      got = { row, nBefore, lot, day, b, from, t: ctx.frame.view.pre.choice.t };
    };
    const w = runMoney(fake, 1, rec);
    expect(got).not.toBeNull();
    const { row, nBefore, lot, day, b, from, t } = got!;
    const p = w.projects;
    expect(row).toBe(nBefore);
    expect([p.origin[row], p.src[row], p.sub[row]]).toEqual([ORIGIN_SIM, lot, 0]);
    expect(p.stream[row]).toBe(streamOf(seedHash(SEED), lotEntity(statics, lot), 0));
    expect(PATHWAYS[p.pathway[row]]).toBe('streamlined');
    expect([p.isNew[row], p.kind[row], p.backing[row], p.fin[row]]).toEqual([
      1,
      1,
      BACKING_CITY,
      FIN_SEEKING
    ]);
    expect([p.certain[row], p.rule[row], p.funded[row]]).toEqual([1, RULE_NONE, 0]);
    expect([p.level[row], p.units[row], p.stories[row]]).toEqual([b.f, b.units, b.stories]);
    expect(p.btype[row]).toBe(t.type[t.offset[lot] + b.f]);
    expect([p.ready[row], p.awarded[row], p.closing[row], p.committedOn[row]]).toEqual([
      NO_DAY,
      NO_DAY,
      NO_DAY,
      NO_DAY
    ]);
    expect([p.held[row], p.paid[row], p.lost[row]]).toEqual([0, 0, 0]);
    expect([p.applied[row], p.granted[row], p.lent[row], p.programmes[row]]).toEqual([
      NO_DAY,
      0,
      0,
      ''
    ]);
    expect(revisionsOf(p, row, day, true)).toEqual([
      { day, units: b.units, stories: b.stories, option: b.f }
    ]);
    expect(w.lots.state[lotRow(w.lots, lot)]).toBe(LOT_LIVE);
    expect(w.lots.project[lotRow(w.lots, lot)]).toBe(row);
    const first =
      drawOn(p.stream[row], P.PPA, 0) < funded.newCalibration.ppaShare.streamlined
        ? 'preApplication'
        : 'filed';
    const events = strip(rec.events.slice(from)).filter((e) => e.row === row);
    expect(events.slice(0, 2)).toEqual([
      { kind: 'start', row, day },
      { kind: 'enter', row, day, stage: first }
    ]);
    expect(p.filed[row]).toBe(first === 'preApplication' ? NO_DAY : day);
    // the start and its first entry reach the money system too
    expect(fake.events.slice(0, 2)).toEqual(events.slice(0, 2));
  });

  it("sets the bonus columns of an option above the lot's limit", () => {
    const bonusInput = withBonus(
      input,
      bonusModel({ affordableTakeUp: 1, localProgramStacks: true })
    );
    const st = staticsOf(bonusInput);
    const f = frameOf(bonusInput, { finance: EMPTY_FINANCE });
    const fake = new FakeMoney();
    let got: { row: number; lot: number; want: Record<string, number> } | null = null;
    fake.onMonth = (ctx) => {
      if (ctx.month !== 1) return;
      const view = ctx.frame.view;
      const parcels = view.parcels;
      const choice = view.pre.choice;
      const t = choice.t;
      for (let lot = buildableLot(ctx); lot >= 0; lot = buildableLot(ctx, lot + 1)) {
        const b = affordableBuilding(ctx, lot)!;
        const limit = parcels.envelopeStories[lot];
        if (b.f < allowedCount(t, lot, limit)) continue;
        const existing = parcels.existingUnits[lot];
        const cap = capFrom(parcels.fzpCap[lot]);
        const step = ctx.frame.choiceStep ?? view.pre.choiceStep;
        const env = bonusEnvelope(
          t,
          lot,
          limit,
          cap,
          existing,
          ctx.frame.calibration.bonus!.room.affordable,
          ctx.frame.calibration.bonus!.storyRoom,
          priceStepOf(choice, step),
          addedStoriesOf(bonusArgOf(ctx.frame, ctx.statics, lot, 0, 'affordable'))
        )!;
        const stream = streamOf(seedHash(ctx.seed), lotEntity(ctx.statics, lot), 0);
        const within = sizeIn(
          view,
          ctx.frame.choiceStep,
          lot,
          existing,
          drawOn(stream, P.SIZE, 0),
          ruleOf(view, 'affordable'),
          { u: 0, cohort: 'affordable', model: undefined, open: false, nearTransit: false }
        )!;
        const row = ctx.startAffordable(lot, ctx.firstDay, startOf(ctx, lot));
        got = {
          row,
          lot,
          want: {
            optCap: env.cap,
            env: env.stories,
            bonusBase: env.base,
            limitStories: limit,
            withinUnits: within.units,
            withinStories: within.stories
          }
        };
        return;
      }
    };
    const w = runMoney(fake, 1, new Recorder(), { tl: oneFrame(f), st });
    expect(got).not.toBeNull();
    const { row, want } = got!;
    const p = w.projects;
    expect({
      optCap: p.optCap[row],
      env: p.env[row],
      bonusBase: p.bonusBase[row],
      limitStories: p.limitStories[row],
      withinUnits: p.withinUnits[row],
      withinStories: p.withinStories[row]
    }).toEqual(want);
    expect(want.bonusBase).toBeGreaterThan(0);
  });

  // Moved from world.choice.spec.ts 'a funded affordable start near transit' (the line's runner
  // gave way to `startAffordable`): every buildable lot started at month 1.
  it('an affordable size above the ordinary envelope starts with the near-transit row', () => {
    // every lot limited to 5 stories and in the near-transit set: the ordinary envelope reaches
    // round(5 × 4/3) = 7 stories, the near-transit one max(7, 5 + 3) = 8
    const LIMIT = 5;
    const base = input;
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
    const st = staticsOf(inp);
    const tl = oneFrame(frameOf(inp, { finance: EMPTY_FINANCE }));
    let near = 0;
    let taller = 0;
    for (const seed of [1, 2, 3, 4]) {
      const fake = new FakeMoney();
      fake.onMonth = (ctx) => {
        if (ctx.month !== 1) return;
        for (let lot = buildableLot(ctx); lot >= 0; lot = buildableLot(ctx, lot + 1))
          ctx.startAffordable(lot, ctx.firstDay, startOf(ctx, lot));
      };
      const world = runMoney(fake, 1, new Recorder(), { tl, st, seed });
      const view = tl.frameAt(1).view;
      const parcels = view.parcels;
      const choice = view.pre.choice;
      const t = choice.t;
      const prices = priceStepOf(choice, view.pre.choiceStep);
      const p = world.projects;
      for (let r = 0; r < p.n; r++) {
        if (p.origin[r] !== ORIGIN_SIM || p.backing[r] !== BACKING_CITY || p.bonusBase[r] === 0)
          continue;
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
    // not vacuous: some affordable size is above the ordinary envelope's stories (or has none)
    expect(taller).toBeGreaterThan(0);
  });

  it('throws on a lot not free, on a day outside the month, and from any hook but month', () => {
    const fake = new FakeMoney();
    const caught: Record<string, unknown> = {};
    let phase: 'none' | 'sys3' | 'month' = 'none';
    let row = -1;
    const tryIt = (name: string, f: () => unknown) => {
      try {
        f();
        caught[name] = 'no throw';
      } catch (e) {
        caught[name] = e;
      }
    };
    fake.onMoneyIn = (ctx) => {
      phase = 'sys3';
      if (ctx.month === 2) {
        const lot = buildableLot(ctx);
        tryIt('moneyIn', () => ctx.startAffordable(lot, ctx.firstDay, startOf(ctx, lot)));
        tryIt('moneyIn release', () => ctx.release(row, ctx.firstDay));
      }
    };
    fake.onEvent = (ctx, e) => {
      if (phase === 'sys3' && e.row === row && !('sys3' in caught)) {
        const lot = buildableLot(ctx);
        tryIt('sys3', () => ctx.startAffordable(lot, e.day, startOf(ctx, lot)));
        tryIt('sys3 release', () => ctx.release(row, e.day));
      }
    };
    fake.onMonth = (ctx) => {
      phase = 'month';
      if (ctx.month !== 1) return;
      const l = ctx.world.lots;
      let held = -1;
      for (let i = 0; i < l.n && held < 0; i++) if (l.state[i] === LOT_HELD) held = l.lot[i];
      const lot = buildableLot(ctx);
      const s = startOf(ctx, lot);
      tryIt('outside before', () => ctx.startAffordable(lot, ctx.firstDay - 1, s));
      tryIt('outside after', () => ctx.startAffordable(lot, ctx.lastDay + 1, s));
      tryIt('held', () => ctx.startAffordable(held, ctx.firstDay, s));
      row = ctx.startAffordable(lot, ctx.firstDay, s);
      tryIt('live', () => ctx.startAffordable(lot, ctx.firstDay, s));
      tryIt('month release', () => ctx.release(row, ctx.firstDay));
      caught.heldLot = held;
      caught.lot = lot;
    };
    runMoney(fake, 120, new Recorder());
    const month = "startAffordable: only from the money system's month";
    expect(caught.moneyIn).toEqual(new Error(month));
    expect(caught.sys3).toEqual(new Error(month));
    expect(caught['moneyIn release']).toEqual(
      new Error("release: only from the money system's month")
    );
    expect(caught['sys3 release']).toEqual(
      new Error("release: only from the money system's month")
    );
    expect(caught['month release']).toEqual(
      new Error(`release: row ${row} is not waiting at permitIssued`)
    );
    expect(caught['outside before']).toBeInstanceOf(RangeError);
    expect(caught['outside after']).toBeInstanceOf(RangeError);
    const firstDay = (caught['outside before'] as Error).message;
    expect(firstDay).toMatch(/^startAffordable: day -?\d+ is outside month 1$/);
    expect((caught['outside after'] as Error).message).toMatch(
      /^startAffordable: day -?\d+ is outside month 1$/
    );
    expect(caught.heldLot).toBeGreaterThanOrEqual(0);
    expect(caught.held).toEqual(
      new Error(`startAffordable: lot ${caught.heldLot} is not free (state ${LOT_HELD})`)
    );
    expect(caught.live).toEqual(
      new Error(`startAffordable: lot ${caught.lot} is not free (state ${LOT_LIVE})`)
    );
  });

  it("onProjectEvent inside month cannot start or release, and month's own calls stay open", () => {
    const fake = new FakeMoney();
    const caught: Record<string, unknown> = {};
    let inMonth = false;
    let row = -1;
    fake.onEvent = (ctx, e) => {
      if (!inMonth || e.kind !== 'start' || 'start' in caught) return;
      const lot = buildableLot(ctx);
      for (const [name, f] of [
        ['start', () => ctx.startAffordable(lot, e.day, startOf(ctx, lot))],
        ['release', () => ctx.release(e.row, e.day)]
      ] as const) {
        try {
          f();
          caught[name] = 'no throw';
        } catch (err) {
          caught[name] = err;
        }
      }
    };
    fake.onMonth = (ctx) => {
      if (ctx.month !== 1) return;
      inMonth = true;
      const lot = buildableLot(ctx);
      row = ctx.startAffordable(lot, ctx.firstDay, startOf(ctx, lot));
      // Back in `month` after the hook: release is open again (and refuses a row in its first stage).
      try {
        ctx.release(row, ctx.firstDay);
      } catch (err) {
        caught.after = err;
      }
      inMonth = false;
    };
    runMoney(fake, 1, new Recorder());
    expect(row).toBeGreaterThanOrEqual(0);
    expect(fake.events.filter((e) => e.kind === 'start').map((e) => e.row)).toEqual([row]);
    expect(caught.start).toEqual(new Error("startAffordable: only from the money system's month"));
    expect(caught.release).toEqual(new Error("release: only from the money system's month"));
    expect(caught.after).toEqual(new Error(`release: row ${row} is not waiting at permitIssued`));
  });

  it('refuses a second start on the lot the same month', () => {
    const fake = new FakeMoney();
    let got: { e: unknown; lot: number; row: number; added: number } | null = null;
    fake.onMonth = (ctx) => {
      if (ctx.month !== 1) return;
      const lot = buildableLot(ctx);
      const s = startOf(ctx, lot);
      const row = ctx.startAffordable(lot, ctx.firstDay, s);
      const n = ctx.world.projects.n;
      let e: unknown = null;
      try {
        ctx.startAffordable(lot, ctx.lastDay, s);
      } catch (err) {
        e = err;
      }
      got = { e, lot, row, added: ctx.world.projects.n - n };
    };
    const rec = new Recorder();
    const w = runMoney(fake, 1, rec);
    const { e, lot, row, added } = got!;
    expect(e).toEqual(new Error(`startAffordable: lot ${lot} is not free (state ${LOT_LIVE})`));
    expect(added).toBe(0);
    expect(w.lots.project[lotRow(w.lots, lot)]).toBe(row);
    const starts = rec.events.filter((x) => x.kind === 'start' && simOn(w, x.row, lot));
    expect(starts.map((x) => x.row)).toEqual([row]);
  });

  it('a start on a lot set aside or due later leaves the due list in step', () => {
    const fake = new FakeMoney();
    type Made = { m: number; aside: number; later: number; rows: number[] };
    const found: { made: Made | null } = { made: null };
    fake.onMonth = (ctx) => {
      if (found.made !== null) return;
      const aside = lotDueThisMonth(ctx);
      if (aside < 0) return;
      let later = -1;
      for (let k = 1; k <= 12 && later < 0; k++) later = lotDueIn(ctx, ctx.month + k);
      if (later < 0) return;
      const rows = [
        ctx.startAffordable(aside, ctx.firstDay, startOf(ctx, aside)),
        ctx.startAffordable(later, ctx.firstDay, startOf(ctx, later))
      ];
      found.made = { m: ctx.month, aside, later, rows };
    };
    const rec = new Recorder();
    const m = withMoney(fake);
    const w = m.createWorld(statics, timeline, SEED, rec);
    const through = 360;
    const due = m.planDue(w, statics, timeline, SEED, through);
    let last = 0;
    for (let month = 1; month <= through; month++) {
      rec.month = month;
      m.step(w, due, statics, timeline, SEED, rec);
      last = month;
      if (found.made !== null && month >= found.made.m + 12) break;
    }
    expect(found.made).not.toBeNull();
    const { m: at, aside, later, rows } = found.made!;
    expect(last).toBe(at + 12);
    expect(w.projects.src[rows[1]]).toBe(later);
    const startsOn = (lot: number) =>
      rec.events.filter((e) => e.kind === 'start' && simOn(w, e.row, lot) && e.month > 0);
    expect(startsOn(aside).map((e) => e.row)).toEqual([rows[0]]);
    expect(startsOn(later).map((e) => e.row)).toEqual([rows[1]]);
  });

  it('an affordable row draws no exit and no revision', () => {
    let rowsSeen = 0;
    let ends = 0;
    let lastWorld: World | null = null;
    let lastRow = -1;
    for (const seed of SEEDS) {
      const fake = new FakeMoney();
      let row = -1;
      fake.onMonth = (ctx) => {
        releaseWaiting(ctx);
        if (ctx.month !== 1) return;
        const lot = buildableLot(ctx);
        row = ctx.startAffordable(lot, ctx.firstDay, startOf(ctx, lot));
      };
      const rec = new Recorder();
      const w = runMoney(fake, 240, rec, { seed });
      expect(row).toBeGreaterThanOrEqual(0);
      const mine = rec.events.filter((e) => e.row === row);
      expect(mine.filter((e) => e.kind === 'end' && e.how === 'exit')).toEqual([]);
      expect(mine.filter((e) => e.kind === 'revise')).toEqual([]);
      ends += mine.filter((e) => e.kind === 'end').length;
      rowsSeen += mine.length > 2 ? 1 : 0;
      lastWorld = w;
      lastRow = row;
    }
    expect(rowsSeen).toBe(SEEDS.length);
    expect(ends).toBeGreaterThan(0);
    // Every streamlined stage with a table, on 1,000 streams: never an exit, never a revision.
    const w = lastWorld!;
    const row = lastRow;
    const p = w.projects;
    const table = funded.newCalibration.transitions.streamlined;
    let exits = 0;
    let revised = 0;
    let marketExits = 0;
    let stages = 0;
    for (let s = 0; s < STAGE_ORDER.length; s++) {
      const name = STAGE_ORDER[s];
      if (name === 'complete' || table[name] === undefined) continue;
      stages++;
      for (let i = 0; i < 1000; i++) {
        p.stream[row] = Math.imul(i + 1, 2654435761) >>> 0;
        p.certain[row] = 1;
        enterStage(w, row, s, 400, 0, funded);
        if (p.outcome[row] !== 0) exits++;
        if (reviseOnEntry(w, row, s, 400, funded)) revised++;
        // the same streams on a row that may exit do exit, so the draw above is a real one
        p.certain[row] = 0;
        enterStage(w, row, s, 400, 0, funded);
        if (p.outcome[row] !== 0) marketExits++;
      }
    }
    p.certain[row] = 1;
    // Released from its wait at the permit and built: still an affordable row.
    expect(p.fin[row]).toBe(FIN_BUILDING);
    expect(stages).toBeGreaterThan(0);
    expect({ exits, revised }).toEqual({ exits: 0, revised: 0 });
    expect(marketExits).toBeGreaterThan(0);
  });
});

describe('withMoney', () => {
  it('calls create at the end of createWorld with its own sink, then the car system', () => {
    const log: string[] = [];
    const fake = new FakeMoney(log);
    const cars = new LogCars(log);
    const rec = new LogRecorder(log);
    let nAtCreate = -1;
    const create = fake.create.bind(fake);
    fake.create = (w, s, f, out) => {
      nAtCreate = w.projects.n;
      create(w, s, f, out);
    };
    const w = withMoney(fake, cars).createWorld(statics, timeline, SEED, rec);
    expect(fake.createOut).toBe(rec);
    expect(nAtCreate).toBe(w.projects.n);
    const opening = rec.events.length;
    expect(opening).toBeGreaterThan(0);
    expect(log.slice(opening)).toEqual(['create', 'cars.create']);
    expect(log.slice(0, opening).every((x) => x.startsWith('ev:'))).toBe(true);
  });

  it("calls the hooks in E2's order within one step", () => {
    const log: string[] = [];
    const fake = new FakeMoney(log);
    const cars = new LogCars(log);
    const rec = new LogRecorder(log);
    fake.onMonth = (ctx) => {
      if (ctx.month % 12 !== 1) return;
      const lot = buildableLot(ctx);
      if (lot >= 0) ctx.startAffordable(lot, ctx.lastDay, startOf(ctx, lot));
    };
    const through = 120;
    runMoney(fake, through, rec, { cars });
    const opening = log.indexOf('create');
    expect(log.slice(opening, opening + 2)).toEqual(['create', 'cars.create']);
    let sys3Events = 0;
    let laterStarts = 0;
    for (let m = 1; m <= through; m++) {
      const at = log.indexOf(`moneyIn:${m}`);
      const end = m < through ? log.indexOf(`moneyIn:${m + 1}`) : log.length;
      expect(at, `month ${m}`).toBeGreaterThan(0);
      const seg = log.slice(at, end);
      const carStep = seg.indexOf(`cars.step:${m}`);
      // system 3's events lie between moneyIn and the car system's month; then `month` at once
      expect(seg[carStep + 1], `month ${m}`).toBe(`month:${m}`);
      for (const x of seg.slice(1, carStep)) expect(x).toMatch(/^(ev|event):/);
      sys3Events += seg.slice(1, carStep).filter((x) => x.startsWith('ev:')).length;
      for (const x of seg.slice(carStep + 2)) expect(x).toMatch(/^(ev|event):/);
      laterStarts += seg.slice(carStep + 2).filter((x) => x.startsWith('ev:start')).length;
      expect(seg.filter((x) => x.startsWith('month:') || x.startsWith('cars.step:'))).toEqual([
        `cars.step:${m}`,
        `month:${m}`
      ]);
    }
    expect(sys3Events).toBeGreaterThan(0);
    expect(laterStarts).toBeGreaterThan(0);
    // each money event comes just after it is sent; the car system sees every event of a step
    let passed = 0;
    log.forEach((x, i) => {
      if (!x.startsWith('event:')) return;
      expect(log[i - 1]).toBe(`ev:${x.slice('event:'.length)}`);
      passed++;
    });
    expect(passed).toBeGreaterThan(0);
    expect(cars.seen).toBe(rec.events.filter((e) => e.month > 0).length);
  });

  it('passes exactly the events of affordable rows to onProjectEvent, the start included', () => {
    const fake = new FakeMoney();
    fake.onMonth = (ctx) => {
      releaseWaiting(ctx);
      if (ctx.month % 12 !== 1) return;
      const lot = buildableLot(ctx);
      if (lot >= 0) ctx.startAffordable(lot, ctx.firstDay + 1, startOf(ctx, lot));
    };
    const rec = new Recorder();
    const w = runMoney(fake, 240, rec);
    const want = strip(rec.events.filter((e) => e.month > 0 && w.projects.fin[e.row] !== FIN_NONE));
    expect(fake.events).toEqual(want);
    expect(want.filter((e) => e.kind === 'start').length).toBeGreaterThan(5);
    expect(want.filter((e) => e.kind === 'end').length).toBeGreaterThan(0);
    expect(rec.events.length).toBeGreaterThan(want.length);
  });

  it('calls nothing, create included, on a timeline whose finance is null', () => {
    const plain = oneFrame(frameOf(input));
    const log: string[] = [];
    const fake = new FakeMoney(log);
    fake.onMonth = () => {
      throw new Error('month called');
    };
    const rec = new Recorder();
    runMoney(fake, 120, rec, { tl: plain });
    expect(log).toEqual([]);
    const base = new Recorder();
    runWorld(statics, plain, SEED, 120, base);
    expect(rec.events).toEqual(base.events);
    // and with no money system at all, on a timeline with finance, the world is the unfunded one
    const none = new Recorder();
    runMoney(null, 120, none);
    const unfunded = new Recorder();
    runWorld(statics, timeline, SEED, 120, unfunded);
    expect(none.events).toEqual(unfunded.events);
    expect(base.events.length).toBeGreaterThan(0);
  });

  it("with a money system that does nothing gives the world golden's events", () => {
    const mini = miniInput();
    const st = staticsOf(mini);
    const f = frameOf(mini, { finance: EMPTY_FINANCE });
    const g = frameOf(mini, {
      id: 1,
      market: marketAt(mini, mini.asOf) + 0.4,
      speed: everyStage(0.7),
      finance: EMPTY_FINANCE
    });
    const fake = new FakeMoney();
    const rec = new Recorder();
    runMoney(fake, WORLD_GOLDEN_THROUGH, rec, {
      tl: changingAt(WORLD_GOLDEN_CHANGE, f, g, new Int32Array(0)),
      seed: WORLD_GOLDEN_SEED,
      st
    });
    expect(fake.log.filter((x) => x.startsWith('month:')).length).toBe(WORLD_GOLDEN_THROUGH);
    expect(JSON.parse(JSON.stringify(rec.events))).toEqual(golden as unknown as GoldenWorldEvent[]);
  });

  it('replans on a frame change exactly the lots the unfunded world replans', () => {
    const M = 25;
    const p2 = upzoned(
      input,
      precomputeOf(input).candidates.filter((_, i) => i % 5 === 0)
    );
    const g = frameOf(input, {
      id: 1,
      view: { parcels: p2, pre: precomputeOf({ ...input, parcels: p2 } as SimInput) },
      finance: EMPTY_FINANCE
    });
    const tl = changingAt(M, funded, g, touchedRows(input.parcels, p2));
    /** The due list's puts and drops in month `M`. */
    const changeLog = (
      create: typeof createWorld,
      stepOf: typeof step,
      plan: typeof planDue
    ): string[] => {
      const w = create(statics, tl, SEED, { event() {} });
      const inner = plan(w, statics, tl, SEED, 120);
      const log: string[] = [];
      let on = false;
      const due: Due = {
        take: (m) => inner.take(m),
        put(e, m) {
          if (on) log.push(`put:${e}:${m}`);
          inner.put(e, m);
        },
        drop(e) {
          if (on) log.push(`drop:${e}`);
          inner.drop(e);
        }
      };
      for (let m = 1; m <= M; m++) {
        on = m === M;
        stepOf(w, due, statics, tl, SEED, { event() {} });
      }
      return log;
    };
    const m = withMoney(new FakeMoney());
    const want = changeLog(createWorld, step, planDue);
    expect(changeLog(m.createWorld, m.step, m.planDue)).toEqual(want);
    expect(
      want.filter((x) => x.startsWith('drop:') && !x.startsWith('drop:-')).length
    ).toBeGreaterThan(0);
    // fewer than every free lot: a money world that replanned the whole city would differ
    expect(new Set(want.filter((x) => x.startsWith('drop:')).map((x) => x)).size).toBeLessThan(
      input.parcels.count
    );
  });

  it("plans the due list as planDue does, under the car system's timeline", () => {
    const shifted = oneFrame(
      frameOf(input, { market: marketAt(input, input.asOf) + 1, finance: EMPTY_FINANCE })
    );
    const cars = new LogCars([], () => ({ ...shifted }));
    const fake = new FakeMoney();
    const m = withMoney(fake, cars);
    const w = m.createWorld(statics, timeline, SEED, { event() {} });
    const through = 120;
    const takes = (d: DueList) =>
      Array.from({ length: through }, (_, i) => Array.from(d.take(i + 1)));
    const check = () => {
      const got = takes(m.planDue(w, statics, timeline, SEED, through));
      expect(cars.views.length).toBeGreaterThan(0);
      expect(got).toEqual(takes(planDue(w, statics, shifted, SEED, through)));
      expect(got).not.toEqual(takes(planDue(w, statics, timeline, SEED, through)));
    };
    check();
    const due = m.planDue(w, statics, timeline, SEED, through);
    for (let month = 1; month <= 24; month++)
      m.step(w, due, statics, timeline, SEED, { event() {} });
    check();
  });

  it("lays the car system's view over the timeline it steps under", () => {
    const cars = new LogCars([]);
    const fake = new FakeMoney();
    let checked = 0;
    fake.onMoneyIn = (ctx) => {
      expect(ctx.timeline).toBe(cars.views.at(-1));
      expect(ctx.timeline).not.toBe(timeline);
      checked++;
    };
    runMoney(fake, 24, new Recorder(), { cars });
    expect(checked).toBe(24);
  });
});

it('the planning context refuses an affordable start and a release', () => {
  const w = createWorld(statics, timeline, SEED, { event() {} });
  const ctx = planCtx(w, new DueList(10), statics, timeline, SEED);
  const lot = buildableLot(ctx);
  expect(() => ctx.startAffordable(lot, ctx.firstDay, startOf(ctx, lot))).toThrow(
    'planLot: no affordable project starts while the due list is planned'
  );
  expect(() => ctx.release(0, ctx.firstDay)).toThrow(
    'planLot: nothing is released while the due list is planned'
  );
});
