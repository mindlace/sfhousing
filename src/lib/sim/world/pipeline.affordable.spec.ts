import { describe, expect, it } from 'vitest';
import { PATHWAYS, STAGE_ORDER } from '$lib/timelapse/types';
import { addProject, emptyWorld } from './columns';
import { markReady, readyStageOf, type Sys3 } from './pipeline';
import { staticsOf } from './statics';
import { miniInput } from './test/mini';
import { EMPTY_FINANCE, FakeMoney, affordableInput, buildableLot } from './test/money';
import { Recorder, runWorld } from './test/run';
import { frameOf, oneFrame } from './test/timeline';
import { affordableBuilding } from './affordable';
import { BACKING_CITY, FIN_NONE, FIN_SEEKING, NO_DAY, type StepSink, type World } from './types';
import { withMoney } from './world';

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
