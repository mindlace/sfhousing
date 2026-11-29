// The wait at the permit (E1): an affordable row at permitIssued draws no time and is never due
// until the money system releases it into construction (`StepCtx.release`).
import { describe, expect, it } from 'vitest';
import { P, drawOn } from '$lib/sim/world/rules/rng';
import { sampleAdvance, sampleTransition } from '$lib/timelapse/model';
import { stageMonths } from '$lib/timelapse/time';
import { PATHWAYS, STAGE_ORDER } from '$lib/timelapse/types';
import { affordableBuilding } from './affordable';
import { lotRow } from './columns';
import { monthFirstDay } from './months';
import { dueMonthOf } from './pipeline';
import type { PolicyFrame, PolicyTimeline } from './policy/frame';
import { enterStage, heightMultiplier, speedOf } from './stage';
import { staticsOf } from './statics';
import { EMPTY_FINANCE, FakeMoney, affordableInput, buildableLot } from './test/money';
import { Recorder, horizonMonth, runWorld } from './test/run';
import { changingAt, everyStage, frameOf, oneFrame } from './test/timeline';
import {
  BACKING_CITY,
  END_ALIVE,
  FIN_AWARDED,
  FIN_BUILDING,
  FIN_NONE,
  FIN_SEEKING,
  LOT_DONE,
  LOT_LIVE,
  NO_DAY,
  ORIGIN_SIM,
  type AffordableStart,
  type FundedStart,
  type FundingSystem,
  type StepCtx,
  type StepSink,
  type World,
  type WorldEvent
} from './types';
import { withFunding, withMoney } from './world';

const SEED = 3;
const input = affordableInput();
const statics = staticsOf(input);
const funded = frameOf(input, { finance: EMPTY_FINANCE });
const timeline = oneFrame(funded);
const S = STAGE_ORDER.length;
const PERMIT_ISSUED = STAGE_ORDER.indexOf('permitIssued');
const CONSTRUCTION = STAGE_ORDER.indexOf('construction');
/** Long enough for a row started in month 1 to reach its permit. */
const PROBE = 240;

/** The start `b` asks for on `lot`, City-backed, under the month's view. */
function startOf(ctx: StepCtx, lot: number): AffordableStart {
  const b = affordableBuilding(ctx, lot)!;
  return { backing: BACKING_CITY, view: ctx.frame.view, ...b };
}

/**
 * A fake that starts `n` affordable rows in month 1 (each on the next buildable lot) and calls
 * `then(ctx, rows)` in every month's `month`, month 1's after the starts.
 */
function starter(
  n = 1,
  then: (ctx: StepCtx, rows: number[]) => void = () => {}
): { fake: FakeMoney; rows: number[]; lots: number[] } {
  const fake = new FakeMoney();
  const rows: number[] = [];
  const lots: number[] = [];
  fake.onMonth = (ctx) => {
    if (ctx.month === 1) {
      let from = 0;
      for (let i = 0; i < n; i++) {
        const lot = buildableLot(ctx, from);
        if (lot < 0) throw new Error('no buildable lot');
        rows.push(ctx.startAffordable(lot, ctx.firstDay, startOf(ctx, lot)));
        lots.push(lot);
        from = lot + 1;
      }
    }
    then(ctx, rows);
  };
  return { fake, rows, lots };
}

function run(
  fake: FakeMoney,
  through: number,
  out: StepSink,
  o: { tl?: PolicyTimeline; rebuildEvery?: number } = {}
): World {
  const m = withMoney(fake);
  return runWorld(statics, o.tl ?? timeline, SEED, through, out, {
    rebuildEvery: o.rebuildEvery,
    create: m.createWorld,
    step: m.step,
    plan: m.planDue
  });
}

const enterOf = (rec: Recorder, row: number, stage: string) =>
  rec.events.find((e) => e.row === row && e.kind === 'enter' && e.stage === stage);

/** The month the row started in month 1 entered permitIssued, and its row. */
function permitMonth(): { pm: number; row: number } {
  const { fake, rows } = starter();
  const rec = new Recorder();
  run(fake, PROBE, rec);
  const e = enterOf(rec, rows[0], 'permitIssued');
  if (!e) throw new Error('the row never reached its permit');
  return { pm: e.month, row: rows[0] };
}

const { pm } = permitMonth();

/** The columns a wait holds still. */
const still = (w: World, row: number) => {
  const p = w.projects;
  return {
    anchor: p.anchor[row],
    leave: p.leave[row],
    speed: p.speed[row],
    length: p.length[row],
    used: p.used[row],
    stage: p.stage[row]
  };
};

describe('the wait at the permit', () => {
  it('draws no time at permitIssued and stays there, with no event, for 24 months', () => {
    const { fake, rows } = starter();
    const rec = new Recorder();
    const w = run(fake, pm + 24, rec, { rebuildEvery: 1 });
    const row = rows[0];
    const p = w.projects;
    expect(enterOf(rec, row, 'permitIssued')!.month).toBe(pm);
    expect(p.fin[row]).toBe(FIN_SEEKING);
    expect(p.endKind[row]).toBe(END_ALIVE);
    expect(p.leave[row]).toBe(p.entered[row * S + PERMIT_ISSUED]);
    expect(p.length[row]).toBe(p.used[row]);
    expect(p.outcome[row]).toBe(0);
    expect(p.anchor[row]).toBe(p.entered[row * S + PERMIT_ISSUED] + p.used[row]);
    expect(STAGE_ORDER[p.stage[row]]).toBe('permitIssued');
    expect(rec.events.filter((e) => e.row === row && e.month > pm)).toEqual([]);
    expect(dueMonthOf(w, statics.asOf, row)).toBe(0);
    expect(p.entered[row * S + CONSTRUCTION]).toBe(NO_DAY);
  });

  it('a speed change or a timer policy in that time does not move it', () => {
    const changes: [string, PolicyFrame][] = [
      ['speed', { ...funded, id: 1, speed: everyStage(0.5) }],
      [
        'speedNew',
        // From month 1's first day: it reaches every row filed in the run, the waiting one too.
        {
          ...funded,
          id: 1,
          speedNew: [{ from: monthFirstDay(statics.asOf, 1), scale: everyStage(0.5) }]
        }
      ]
    ];
    for (const [name, g] of changes) {
      let before: ReturnType<typeof still> | null = null;
      const { fake, rows } = starter(1, (ctx, r) => {
        if (ctx.month === pm + 2) before = still(ctx.world, r[0]);
      });
      const rec = new Recorder();
      const w = run(fake, pm + 24, rec, { tl: changingAt(pm + 3, funded, g, null) });
      const row = rows[0];
      expect(before, name).not.toBeNull();
      expect(STAGE_ORDER[before!.stage], name).toBe('permitIssued');
      expect(still(w, row), name).toEqual(before);
      expect(
        rec.events.filter((e) => e.row === row && e.month > pm),
        name
      ).toEqual([]);
      // The change is a real one for the row: its speed under the new frame differs.
      const p = w.projects;
      const pathway = PATHWAYS[p.pathway[row]];
      expect(speedOf(g, pathway, 'permitIssued', p.filed[row]), name).not.toBe(p.speed[row]);
      // And it moved some other live row.
      let moved = 0;
      for (let r = 0; r < p.n; r++)
        if (r !== row && p.endKind[r] === END_ALIVE && p.speed[r] === 0.5) moved++;
      expect(moved, name).toBeGreaterThan(0);
    }
  });

  it('a market row at permitIssued draws its time as before', () => {
    const { fake, rows } = starter();
    const w = run(fake, 2, new Recorder());
    const row = rows[0];
    const p = w.projects;
    const day = monthFirstDay(statics.asOf, 2);
    const pathway = PATHWAYS[p.pathway[row]];
    const t = funded.newCalibration.transitions[pathway].permitIssued!;
    const stories = p.revStories[p.revLast[row]];
    const mult = heightMultiplier(funded.newCalibration.heightTime, 'permitIssued', stories, day);
    // As a market row (kind 0, fin FIN_NONE, not certain): one sampleTransition draw.
    p.kind[row] = 0;
    p.fin[row] = FIN_NONE;
    p.certain[row] = 0;
    enterStage(w, row, PERMIT_ISSUED, day, 0, funded);
    const r = sampleTransition(
      t,
      drawOn(p.stream[row], P.STAGE, PERMIT_ISSUED),
      drawOn(p.stream[row], P.STAGE_TIME, PERMIT_ISSUED),
      stageMonths(0)
    );
    const length = mult === 1 ? r.days : r.days * mult;
    expect(p.length[row]).toBe(length);
    expect(p.anchor[row]).toBe(day);
    expect(p.leave[row]).toBe(day + Math.floor(p.speed[row] * length));
    expect(p.leave[row]).toBeGreaterThan(day);
    // The same row as an affordable row waits instead.
    p.fin[row] = FIN_SEEKING;
    p.certain[row] = 1;
    enterStage(w, row, PERMIT_ISSUED, day, 0, funded);
    expect([p.leave[row], p.length[row], p.used[row], p.outcome[row]]).toEqual([day, 0, 0, 0]);
  });

  it('a funded affordable start of the funding line, kind 1 with fin FIN_NONE, leaves its permit as today', () => {
    // enterStage directly: the market table's advance draw.
    {
      const { fake, rows } = starter();
      const w = run(fake, 2, new Recorder());
      const row = rows[0];
      const p = w.projects;
      const day = monthFirstDay(statics.asOf, 2);
      p.kind[row] = 1;
      p.fin[row] = FIN_NONE;
      p.certain[row] = 1;
      enterStage(w, row, PERMIT_ISSUED, day, 0, funded);
      const t = funded.newCalibration.transitions[PATHWAYS[p.pathway[row]]].permitIssued!;
      const days = sampleAdvance(t, drawOn(p.stream[row], P.STAGE_TIME, PERMIT_ISSUED)).days;
      const stories = p.revStories[p.revLast[row]];
      const mult = heightMultiplier(funded.newCalibration.heightTime, 'permitIssued', stories, day);
      expect(p.length[row]).toBe(mult === 1 ? days : days * mult);
      expect(p.leave[row]).toBeGreaterThan(day);
    }
    // Under withFunding: a funded affordable start, its 'enter' construction on the leave it drew.
    const stub = new AwardOnce();
    const rec = new Recorder();
    const m = withFunding(stub);
    const w = runWorld(statics, timeline, SEED, PROBE, rec, {
      create: m.createWorld,
      step: m.step,
      plan: m.planDue
    });
    const row = stub.row;
    expect(row).toBeGreaterThanOrEqual(0);
    const p = w.projects;
    expect([p.kind[row], p.fin[row], p.funded[row]]).toEqual([1, FIN_NONE, 1]);
    const permit = enterOf(rec, row, 'permitIssued');
    const built = enterOf(rec, row, 'construction');
    expect(permit).toBeDefined();
    expect(built).toBeDefined();
    expect(built!.day).toBeGreaterThan(permit!.day);
    // The leave its permitIssued entry drew, worked out again on a copy: that is the entry day.
    const c = structuredClone(w);
    enterStage(c, row, PERMIT_ISSUED, permit!.day, 0, funded);
    expect(c.projects.leave[row]).toBe(built!.day);
  });
});

describe('release', () => {
  it('throws on each condition', () => {
    const caught: Record<string, unknown> = {};
    const tryIt = (name: string, f: () => unknown) => {
      try {
        f();
        caught[name] = 'no throw';
      } catch (e) {
        caught[name] = e;
      }
    };
    let entry = NO_DAY;
    let other = -1;
    let market = -1;
    const at = pm + 1;
    const { fake, rows } = starter(1, (ctx, r) => {
      if (ctx.month !== at) return;
      const row = r[0];
      const p = ctx.world.projects;
      entry = p.entered[row * S + PERMIT_ISSUED];
      for (let i = 0; i < p.n && market < 0; i++) {
        if (p.fin[i] === FIN_NONE && p.endKind[i] === END_ALIVE) market = i;
      }
      const lot = buildableLot(ctx);
      other = ctx.startAffordable(lot, ctx.firstDay, startOf(ctx, lot));
      tryIt('market', () => ctx.release(market, ctx.firstDay));
      tryIt('no row', () => ctx.release(p.n, ctx.firstDay));
      tryIt('negative', () => ctx.release(-1, ctx.firstDay));
      tryIt('filed', () => ctx.release(other, ctx.firstDay));
      tryIt('before permit', () => ctx.release(row, entry - 1));
      tryIt('seeking', () => ctx.release(row, ctx.firstDay));
      p.fin[row] = FIN_AWARDED;
      p.awarded[row] = ctx.firstDay;
      p.closing[row] = ctx.firstDay + 10;
      tryIt('outside after', () => ctx.release(row, ctx.lastDay + 1));
      tryIt('before closing', () => ctx.release(row, ctx.firstDay + 9));
      // Left as it was: nothing above moved it.
      caught.stage = STAGE_ORDER[p.stage[row]];
      caught.fin = p.fin[row];
      p.fin[row] = FIN_SEEKING;
    });
    fake.onMoneyIn = (ctx) => {
      if (ctx.month === at) tryIt('moneyIn', () => ctx.release(rows[0], ctx.firstDay));
    };
    const rec = new Recorder();
    run(fake, at, rec);
    const row = rows[0];
    expect(market).toBeGreaterThanOrEqual(0);
    expect(entry).not.toBe(NO_DAY);
    expect(caught.moneyIn).toEqual(new Error("release: only from the money system's month"));
    expect(caught.market).toEqual(new Error(`release: row ${market} is not an affordable row`));
    expect((caught['no row'] as Error).message).toMatch(
      /^release: row \d+ is not an affordable row$/
    );
    expect(caught.negative).toEqual(new Error('release: row -1 is not an affordable row'));
    expect(caught.filed).toEqual(new Error(`release: row ${other} is not waiting at permitIssued`));
    expect(caught['before permit']).toEqual(
      new Error(`release: row ${row}'s permit was issued on ${entry}, after day ${entry - 1}`)
    );
    expect(caught.seeking).toEqual(
      new Error(`release: row ${row} is not awarded (fin ${FIN_SEEKING})`)
    );
    expect(caught['outside after']).toBeInstanceOf(RangeError);
    expect((caught['outside after'] as Error).message).toMatch(
      new RegExp(`^release: day -?\\d+ is outside month ${at}$`)
    );
    expect((caught['before closing'] as Error).message).toMatch(
      new RegExp(`^release: day -?\\d+ is before row ${row}'s closing -?\\d+$`)
    );
    expect([caught.stage, caught.fin]).toEqual(['permitIssued', FIN_AWARDED]);
    expect(rec.events.filter((e) => e.row === row && e.month === at)).toEqual([]);
  });

  it('enters construction on the day given and follows the row to completion', () => {
    let day = NO_DAY;
    let after: { fin: number; stage: string } | null = null;
    const { fake, rows, lots } = starter(1, (ctx, r) => {
      if (ctx.month !== pm + 2) return;
      const p = ctx.world.projects;
      p.fin[r[0]] = FIN_AWARDED;
      p.awarded[r[0]] = ctx.firstDay;
      p.closing[r[0]] = ctx.firstDay + 10;
      day = ctx.firstDay + 10;
      ctx.release(r[0], day);
      after = { fin: p.fin[r[0]], stage: STAGE_ORDER[p.stage[r[0]]] };
    });
    const rec = new Recorder();
    const w = run(fake, horizonMonth(statics.asOf), rec);
    const row = rows[0];
    const lot = lots[0];
    const enter = { kind: 'enter', row, day, stage: 'construction' };
    expect(after).toEqual({ fin: FIN_BUILDING, stage: 'construction' });
    expect(rec.events).toContainEqual({ ...enter, month: pm + 2 });
    expect(fake.events).toContainEqual(enter);
    const p = w.projects;
    expect(p.entered[row * S + CONSTRUCTION]).toBe(day);
    expect(w.lots.demolished[lotRow(w.lots, lot)]).toBe(1);
    const end = rec.events.find((e) => e.row === row && e.kind === 'end');
    expect(end).toMatchObject({ kind: 'end', how: 'complete' });
    expect(end!.day).toBeGreaterThan(day);
    expect(fake.events.some((e) => e.row === row && e.kind === 'end')).toBe(true);
    expect(w.lots.state[lotRow(w.lots, lot)]).toBe(LOT_DONE);
    expect(p.fin[row]).toBe(FIN_BUILDING);
  });

  it('a release in the month the permit was issued', () => {
    let entry = NO_DAY;
    const { fake, rows } = starter(1, (ctx, r) => {
      if (ctx.month !== pm) return;
      const p = ctx.world.projects;
      entry = p.entered[r[0] * S + PERMIT_ISSUED];
      p.fin[r[0]] = FIN_AWARDED;
      p.closing[r[0]] = entry;
      ctx.release(r[0], entry);
    });
    const rec = new Recorder();
    run(fake, pm, rec);
    const row = rows[0];
    expect(entry).toBeGreaterThanOrEqual(monthFirstDay(statics.asOf, pm));
    expect(enterOf(rec, row, 'construction')).toEqual({
      kind: 'enter',
      row,
      day: entry,
      stage: 'construction',
      month: pm
    });
  });
});

it('a market start never takes a lot an affordable row holds, over the whole window', () => {
  const { fake, rows, lots } = starter(5);
  const rec = new Recorder();
  const through = horizonMonth(statics.asOf);
  const m = withMoney(fake);
  const w = m.createWorld(statics, timeline, SEED, rec);
  const due = m.planDue(w, statics, timeline, SEED, through);
  let checked = 0;
  for (let month = 1; month <= through; month++) {
    rec.month = month;
    m.step(w, due, statics, timeline, SEED, rec);
    for (let i = 0; i < rows.length; i++) {
      if (w.projects.endKind[rows[i]] !== END_ALIVE) continue;
      const li = lotRow(w.lots, lots[i]);
      expect(w.lots.project[li]).toBe(rows[i]);
      expect(w.lots.state[li]).toBe(LOT_LIVE);
      checked++;
    }
  }
  expect(rows).toHaveLength(5);
  // Every row waits at its permit by the end, never released: alive the whole window.
  expect(checked).toBe(5 * through);
  for (const row of rows) expect(STAGE_ORDER[w.projects.stage[row]]).toBe('permitIssued');
  const mine = new Set(rows);
  const taken = rec.events.filter(
    (e) =>
      e.kind === 'start' &&
      !mine.has(e.row) &&
      w.projects.origin[e.row] === ORIGIN_SIM &&
      lots.includes(w.projects.src[e.row])
  );
  expect(taken).toEqual([]);
});

it('a world cloned mid-run with a row waiting steps identically', () => {
  const releaseAt = pm + 12;
  const releaser = (fake: FakeMoney, row: () => number) => {
    const prev = fake.onMonth;
    fake.onMonth = (ctx) => {
      prev(ctx);
      if (ctx.month !== releaseAt) return;
      const p = ctx.world.projects;
      p.fin[row()] = FIN_AWARDED;
      p.closing[row()] = ctx.firstDay;
      ctx.release(row(), ctx.firstDay);
    };
  };
  const { fake, rows } = starter();
  releaser(fake, () => rows[0]);
  const through = pm + 2 + 36;
  const m = withMoney(fake);
  const rec = new Recorder();
  const w = m.createWorld(statics, timeline, SEED, rec);
  const due = m.planDue(w, statics, timeline, SEED, through);
  for (let month = 1; month <= pm + 2; month++) {
    rec.month = month;
    m.step(w, due, statics, timeline, SEED, rec);
  }
  const row = rows[0];
  expect(STAGE_ORDER[w.projects.stage[row]]).toBe('permitIssued');
  const copy = structuredClone(w);
  const fake2 = new FakeMoney();
  releaser(fake2, () => row);
  const m2 = withMoney(fake2);
  const due2 = m2.planDue(copy, statics, timeline, SEED, through);
  const a = new Recorder();
  const b = new Recorder();
  for (let month = pm + 3; month <= through; month++) {
    a.month = month;
    b.month = month;
    m.step(w, due, statics, timeline, SEED, a);
    m2.step(copy, due2, statics, timeline, SEED, b);
  }
  expect(
    a.events.some((e) => e.row === row && e.kind === 'enter' && e.stage === 'construction')
  ).toBe(true);
  expect(b.events).toEqual(a.events);
  expect(copy).toEqual(w);
});

/** A funding system that awards one funded affordable start (kind 1, fin FIN_NONE) in month 1. */
class AwardOnce implements FundingSystem {
  row = -1;
  create(): void {}
  policyChanged(): void {}
  moneyIn(): void {}
  onProjectEvent(_ctx: StepCtx, _e: WorldEvent): void {}
  apply(): void {}
  shadow(): void {}
  planLot(): number {
    return 0;
  }
  serve(ctx: StepCtx): void {
    if (ctx.month !== 1) return;
    const lot = buildableLot(ctx);
    const b = affordableBuilding(ctx, lot)!;
    const start: FundedStart = {
      kind: 'affordable',
      view: ctx.frame.view,
      ...b,
      applied: ctx.firstDay,
      programmes: ['bond'],
      granted: 1000,
      lent: 0,
      guaranteed: 0,
      certain: true,
      pathway: 'streamlined'
    };
    this.row = ctx.startProject(lot, ctx.firstDay, start);
  }
}
