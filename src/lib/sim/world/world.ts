// The world at the dataset date, the month step and the funding hook (spec S2, S12, rules 14-19).
// Without a funding system in force the step runs systems 1 (policy, when the frame changes: rules
// 7 and 12), 3 (stages due), 4 (lots whose ordinary start falls this month are set aside) and 6
// (they start). `withFunding(f)` adds the calls into `f` in the months whose frame has `finance`;
// `withFunding(f, cars)` also runs the car system every month (it only observes housing).
// `withMoney(money, cars)` plugs the money system into the same core instead (E1, E2).
import * as policyCodecModule from '$lib/data/policy-codec';
import * as bonusModule from '$lib/sim/choice/bonus';
import type { BonusEnvelope } from '$lib/sim/choice/bonus';
import * as chooseModule from '$lib/sim/choice/choose';
import * as stagesModule from '$lib/sim/world/rules/stages';
import * as rngModule from '$lib/sim/world/rules/rng';
import type { Day } from '$lib/timelapse/time';
import * as timelapseTypesModule from '$lib/timelapse/types';
import type { Pathway, Stage } from '$lib/timelapse/types';
import * as columnsModule from './columns';
import * as holdsModule from './holds';
import * as dueModule from './due';
import * as affordableModule from './affordable';
import type { planDue } from './due';
import * as stageModule from './stage';
import * as monthsModule from './months';
import * as pipelineModule from './pipeline';
import type { Sys3 } from './pipeline';
import type { PolicyFrame, PolicyTimeline } from './policy/frame';
import * as ratesModule from './rates';
import type { OrdinaryStart } from './rates';
import type { Statics } from './statics';
import * as typesModule from './types';
import type {
  AffordableStart,
  CarSystem,
  Due,
  FundedStart,
  FundingSystem,
  MoneySystem,
  StepCtx,
  StepSink,
  World,
  WorldEvent
} from './types';

// Imports are bound once, here: under Vite's module runner (the tests and the cost bench) every
// use of an imported name is a getter call (docs/dev/world-core.md, Cost).
const { NULL_CAP } = policyCodecModule;
const { allowedCount, capFrom, capHomes, choiceRow, optionHomes, pickOption, topHomes } =
  chooseModule;
const { bonusEnvelope, pickBonus, priceStepOf } = bonusModule;
const { pathwayFrom } = stagesModule;
const { P, drawOn, seedHash, streamOf } = rngModule;
const { PATHWAYS, STAGE_ORDER } = timelapseTypesModule;
const { addProject, emptyWorld, ensureLot, lotRow, pushDisplacement, pushRev } = columnsModule;
const { createHolds } = holdsModule;
const { addedStoriesOf, bonusArgOf, ruleOf } = affordableModule;
const { DueList, eachFreeLot, planDueWith, plannedMonth } = dueModule;
const { enterStage, reanchor, rowSpeed } = stageModule;
const { monthFirstDay, monthLastDay } = monthsModule;
const {
  bonusOpenOn,
  createProjects,
  dueMonthOf,
  enterConstruction,
  followProject,
  markReady,
  rowStaticsOf,
  waitsForMoney
} = pipelineModule;
const { initDraw, lotEntity, oddsStepOf, ordinaryStart, skipBound } = ratesModule;
const {
  END_ALIVE,
  FIN_AWARDED,
  FIN_BUILDING,
  FIN_NONE,
  FIN_SEEKING,
  LOT_DONE,
  LOT_FREE,
  LOT_LIVE,
  NO_DAY,
  ORIGIN_SIM,
  RULE_NONE,
  RULE_SIM
} = typesModule;

const S = STAGE_ORDER.length;
const SI = Object.fromEntries(STAGE_ORDER.map((s, i) => [s, i])) as Record<Stage, number>;
const PERMIT_ISSUED = SI.permitIssued;
/** The choice row of one start, grown as needed (one start at a time). */
let cum = new Float32Array(64);

/** The world at month 0 under `timeline.frameAt(1)`, with the events already true at the dataset date. */
export function createWorld(
  statics: Statics,
  timeline: PolicyTimeline,
  seed: number,
  out: StepSink
): World {
  return createWorldWith(null, null, null, statics, timeline, seed, out);
}

/** Advances `world` in place by one model month (S2). */
export function step(
  world: World,
  due: Due,
  statics: Statics,
  timeline: PolicyTimeline,
  seed: number,
  out: StepSink
): void {
  stepWith(null, null, null, world, due, statics, timeline, seed, out);
}

/**
 * The core with the money system plugged in; with `money` null, the world with no public money.
 * It shares the core with `withFunding` and differs only in the hook it calls. With `money` null,
 * and on a timeline whose frames have `finance` null, no hook is called and the world is the
 * unfunded one.
 *
 * - `createWorld` ends with `money.create(world, statics, frameAt(1), out)`, `out` the sink it was
 *   given, when that frame has `finance`; then `cars.create`.
 * - `step`, in a month whose frame has `finance`: (1) a frame change, replanning as the unfunded
 *   world does; (2) `moneyIn`; (3) the stages due, then `cars.step`; (4) the lots due, planned as
 *   the unfunded world plans them; (5) `month`; (6) the lots set aside start, unless a project
 *   started on the lot this month. Each event of an affordable row (`fin` not `FIN_NONE`) sent by
 *   systems 3, 5 and 6 goes to `onProjectEvent` just after it is sent, its `'start'` included.
 *   `startAffordable` and `release` may be called only from `month` (not from a hook it calls
 *   into, `onProjectEvent` included); elsewhere they throw.
 * - `planDue` plans as the unfunded world does.
 * - The car system sees every event, and both `step` and `planDue` run under `cars.timelineOf`.
 */
export function withMoney(
  money: MoneySystem | null,
  cars: CarSystem | null = null
): {
  createWorld: typeof createWorld;
  step: typeof step;
  planDue: typeof planDue;
} {
  const carsOf = (world: World, statics: Statics, timeline: PolicyTimeline): PolicyTimeline =>
    cars === null ? timeline : cars.timelineOf(world, statics, timeline);
  return {
    createWorld: (statics, timeline, seed, out) =>
      createWorldWith(null, money, cars, statics, timeline, seed, out),
    step: (world, due, statics, timeline, seed, out) =>
      stepWith(null, money, cars, world, due, statics, carsOf(world, statics, timeline), seed, out),
    planDue: (world, statics, timeline, seed, through) =>
      planDueWith(world, statics, carsOf(world, statics, timeline), seed, through, { skip: true })
  };
}

/**
 * The core with the funding system `f` plugged in (S12). With `f` null, and in every month whose
 * frame has `finance` null, no hook is called and the world is the unfunded one (rule 18).
 *
 * - `createWorld` ends with `f.create(world, statics, frameAt(1))`.
 * - `step` runs the systems of rule 16: (1) on a frame change, rules 7 and 12, then
 *   `f.policyChanged`; (2) `f.moneyIn`; (3) the stages due, each event passed to
 *   `f.onProjectEvent` after it is sent; (4) the due free lots (those taken, and those system 3
 *   freed) for which `f.planLot` gives this month go to `f.apply` in rank order, those whose
 *   ordinary start falls this month are set aside, and the rest are planned again after `apply`;
 *   (5) `f.serve`; (6) each lot set aside that no project started on this month starts; every
 *   event of systems 5 and 6 (chains included) is passed to `f.onProjectEvent` after it is sent,
 *   except the `'start'` of a project `f` itself started through `ctx.startProject` (funded or
 *   not); (7) `f.shadow`. Hooks get a plain `StepCtx`.
 * - `planDue` plans each free lot at `plannedMonth(ordinary month, f.planLot(ctx, lot), month)`,
 *   `ctx` being `planCtx`'s (month `world.month + 1`, a sink that drops events, `startProject` and
 *   `displace` that throw).
 *
 * Wherever the core plans a free lot in a funded month it asks `planLot`; an answer before the
 * first month in which the lot can still apply (this month before system 4, the next one after) is
 * not counted. A frame change in a month whose frame, or the month before's, has `finance` plans
 * every free lot again.
 *
 * With the car system `cars` (null: none, and the world is the one without cars):
 * - `createWorld` ends with `cars.create(world, statics)`, after `f.create`; the events it sends
 *   are not passed to `cars`.
 * - `step` sends every event of systems 1 to 7 through a sink that passes it to `cars.onEvent`
 *   after it is sent, and runs `cars.step` between systems 3 and 4 every month.
 * - Both `step` and `planDue` lay the views over the base timeline in the same order: first
 *   `cars.timelineOf`, then funding's (`f.beforeStep` in `step`, `f.timelineOf` in `planDue`)
 *   over that, so a rebuilt plan reads the timeline the world steps under (rule 20).
 */
export function withFunding(
  f: FundingSystem | null,
  cars: CarSystem | null = null
): {
  createWorld: typeof createWorld;
  step: typeof step;
  planDue: typeof planDue;
} {
  const carsOf = (world: World, statics: Statics, timeline: PolicyTimeline): PolicyTimeline =>
    cars === null ? timeline : cars.timelineOf(world, statics, timeline);
  return {
    createWorld: (statics, timeline, seed, out) =>
      createWorldWith(f, null, cars, statics, timeline, seed, out),
    step: (world, due, statics, timeline, seed, out) => {
      const t = carsOf(world, statics, timeline);
      stepWith(
        f,
        null,
        cars,
        world,
        due,
        statics,
        f?.beforeStep ? f.beforeStep(world, statics, t) : t,
        seed,
        out
      );
    },
    planDue: (world, statics, timeline, seed, through) => {
      const t = carsOf(world, statics, timeline);
      return planDueWith(
        world,
        statics,
        f?.timelineOf ? f.timelineOf(world, statics, t) : t,
        seed,
        through,
        { skip: true, funding: f }
      );
    }
  };
}

/** The core's `createWorld` with the funding hook `f` or the money hook `money` (at most one). */
function createWorldWith(
  f: FundingSystem | null,
  money: MoneySystem | null,
  cars: CarSystem | null,
  statics: Statics,
  timeline: PolicyTimeline,
  seed: number,
  out: StepSink
): World {
  const frame = timeline.frameAt(1);
  const w = emptyWorld(frame.id);
  const x: Sys3 = {
    w,
    statics,
    timeline,
    frame,
    sh: seedHash(seed),
    out,
    rs: rowStaticsOf(statics, frame.view),
    freed: [],
    money: money !== null && frame.finance !== null
  };
  createHolds(w, statics, x.rs);
  createProjects(x);
  if (x.freed.length > 0) throw new Error('createWorld: a lot was freed at the dataset date');
  if (f !== null && frame.finance !== null) f.create(w, statics, frame);
  if (money !== null && frame.finance !== null) money.create(w, statics, frame, out);
  cars?.create(w, statics);
  return w;
}

/** A lot's attempt and the day it became free: its row's, or attempt 0 from the dataset date. */
function freeSince(w: World, statics: Statics, lot: number): { r: Day; k: number } {
  const i = lotRow(w.lots, lot);
  return i < 0 ? { r: statics.asOf, k: 0 } : { r: w.lots.r[i], k: w.lots.k[i] };
}

/** The ordinary start of a free lot, reading frames up to `month` (rules 5 and 6). */
function startOf(
  w: World,
  statics: Statics,
  timeline: PolicyTimeline,
  month: number,
  sh: number,
  lot: number
): OrdinaryStart | null {
  const { r, k } = freeSince(w, statics, lot);
  return ordinaryStart(statics, timeline, month, sh, lot, r, k);
}

/** True when `a[from..]`, ascending, holds `v`. */
function sortedHas(a: Int32Array, from: number, v: number): boolean {
  let lo = from;
  let hi = a.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (a[mid] < v) lo = mid + 1;
    else hi = mid;
  }
  return lo < a.length && a[lo] === v;
}

/** True when the lot has no row or its row is `LOT_FREE`. */
function isFree(w: World, lot: number): boolean {
  const i = lotRow(w.lots, lot);
  return i < 0 || w.lots.state[i] === LOT_FREE;
}

/** One step's context: `StepCtx` (S12) plus what the core's own systems share. */
interface Step extends StepCtx {
  x: Sys3;
  /** The due list itself; `due` is the guarded view the hooks get. */
  list: Due;
  /** The funding system plugged in, whether or not it is in force this month. */
  hook: FundingSystem | null;
  /** `hook` when this month's frame has `finance`, else null: the one the systems call. */
  fund: FundingSystem | null;
  /**
   * The money system when one is plugged in and this month's frame has `finance`, else null: the
   * one the systems call. At most one of `hook` and `money` is set.
   */
  money: MoneySystem | null;
  /** True while the money system's `month` runs (and not inside a hook it calls into). */
  inMonth: boolean;
  /** Lots a start was made on this month (including one refused for want of homes). */
  started: Set<number>;
  /** True once this month has been taken from the due list (system 3 on). */
  taken: boolean;
  /** True while system 3 follows the stages due: `startProject` throws. */
  following: boolean;
  /** The `StepCtx` the hooks are handed (S12), and nothing more. */
  pub: StepCtx;
  /** Puts a row at the month it is next due, if any. */
  put(row: number): void;
  /** The month a free lot whose ordinary month is `ord` (0 = none) is put at, asking `planLot`. */
  planLot(lot: number, ord: number): number;
  /** Plans every lot in `x.freed` from position `from` on, then forgets them (rule 14). */
  planFreed(from: number): void;
  /** Starts a free lot on its ordinary start `s`, which falls in this month (system 6). */
  startOrdinary(lot: number, s: OrdinaryStart): number;
}

function stepCtx(
  hook: FundingSystem | null,
  moneyHook: MoneySystem | null,
  world: World,
  list: Due,
  statics: Statics,
  timeline: PolicyTimeline,
  seed: number,
  out: StepSink,
  month: number,
  frame: PolicyFrame
): Step {
  const asOf = statics.asOf;
  const firstDay = monthFirstDay(asOf, month);
  const lastDay = monthLastDay(asOf, month);
  const sh = seedHash(seed);
  const fund = hook !== null && frame.finance !== null ? hook : null;
  const money = moneyHook !== null && frame.finance !== null ? moneyHook : null;
  const x: Sys3 = {
    w: world,
    statics,
    timeline,
    frame,
    sh,
    out,
    rs: rowStaticsOf(statics, timeline.frameAt(1).view),
    freed: [],
    money: money !== null
  };
  const started = new Set<number>();
  const put = (row: number) => {
    const m = dueMonthOf(world, asOf, row);
    if (m > 0) list.put(-1 - row, m);
  };
  // The hooks' view of the due list: once this month is taken nothing can be put in it or before
  // it (it would never be taken again), and only the core takes.
  const due: Due = {
    take() {
      throw new Error('StepCtx.due: only the core takes from the due list');
    },
    put(entity, m) {
      if (m < month || (m === month && ctx.taken)) {
        throw new RangeError(`StepCtx.due: month ${m} has already been taken`);
      }
      list.put(entity, m);
    },
    drop: (entity) => list.drop(entity)
  };

  const planLot = (lot: number, ord: number): number =>
    plannedMonth(
      ord,
      fund === null ? 0 : fund.planLot(ctx.pub, lot),
      ctx.taken ? month + 1 : month
    );

  /**
   * Plans the lots freed from position `from` of `x.freed` on, inside a chain (rule 14): a start
   * this month is made at once, a later one (or an application) is put.
   */
  const planFreed = (from: number): void => {
    while (x.freed.length > from) {
      const lot = x.freed[from];
      x.freed.splice(from, 1);
      const s = startOf(world, statics, timeline, month, sh, lot);
      if (s !== null && s.month < month)
        throw new Error(`lot ${lot} freed in month ${month} starts in ${s.month}`);
      if (s !== null && s.month === month) {
        startRow(lot, s.day, s, null, null, false);
        continue;
      }
      const m = planLot(lot, s === null ? 0 : s.month);
      if (m > 0) list.put(lot, m);
    }
  };

  /**
   * Makes the row of a start on `lot`: an ordinary start (`ordinary`, or neither given start), a
   * funded one (`funded`) or an affordable one (`afford`: kind affordable, pathway `streamlined`,
   * certain). A given start shares the sizing, the bonus envelope and the row's columns. `byHook`
   * is true for a start the funding system made through its `StepCtx`: its `'start'` is not passed
   * back to `onProjectEvent` (rule 16 as amended). An affordable start's `'start'` goes through
   * `x.out`, so it reaches the money system's `onProjectEvent`.
   */
  const startRow = (
    lot: number,
    day: Day,
    ordinary: OrdinaryStart | null,
    funded: FundedStart | null,
    afford: AffordableStart | null,
    byHook: boolean
  ): number => {
    const who = afford !== null ? 'startAffordable' : 'startProject';
    const given = funded ?? afford;
    const givenKind = funded !== null ? funded.kind : 'affordable';
    const l = world.lots;
    const i0 = lotRow(l, lot);
    if (i0 >= 0 && l.state[i0] !== LOT_FREE) {
      throw new Error(`${who}: lot ${lot} is not free (state ${l.state[i0]})`);
    }
    if (given !== null) {
      if (day < firstDay || day > lastDay) {
        throw new RangeError(`${who}: day ${day} is outside month ${month}`);
      }
    }
    if (funded !== null) {
      for (const id of funded.programmes) {
        if (id === '' || id.includes(',')) {
          throw new Error(`startProject: programme id ${JSON.stringify(id)} is empty or holds ','`);
        }
      }
    }
    started.add(lot);
    // The lot leaves the free state: the month it was due in no longer applies.
    list.drop(lot);
    let li = ensureLot(l, lot, asOf);
    const k = l.k[li];
    const stream = streamOf(sh, lotEntity(statics, lot), k);
    // Rule 8 and Open question 3: route shares, Local Program and the building from the frame of
    // the model month holding the lot-month's first day (its view and its cost step).
    const from = ordinary === null ? frame : timeline.frameAt(Math.min(ordinary.frameMonth, month));
    const view = given === null ? from.view : given.view;
    const parcels = view.parcels;
    const existing = l.demolished[li] === 1 ? 0 : parcels.existingUnits[lot];
    // The developer's choice: the options the view's envelope allows, their homes clipped by its
    // cap, against the homes there now (0 once demolished), at that frame's cost step (as the
    // funded clocks and the shadows read it).
    const choice = view.pre.choice;
    const t = choice.t;
    const env = parcels.envelopeStories[lot];
    const allowed = allowedCount(t, lot, env);
    const cap = capFrom(parcels.fzpCap[lot]);
    let f: number;
    // The density bonus a start takes (B2). An ordinary start: none when the frame's calibration has
    // no bonus model, the lot takes no bonus (`bonusOpenOn`: a Local Program limit that does not
    // stack), the lot's envelope does not open, or the start's BONUS draw does not take it. A funded
    // start: its size (`sizeIn`) drew the bonus when its option is above the limit; its envelope is
    // recomputed here, with the near-transit added stories its size was drawn under. `within` is
    // the option the same SIZE draw picks among the in-limit ones. An affordable start: as a
    // funded affordable one.
    let envelope: BonusEnvelope | null = null;
    let within = -1;
    const step = from.choiceStep ?? view.pre.choiceStep;
    if (given !== null) {
      const what = funded !== null ? 'funded' : 'affordable';
      f = given.f;
      if (f >= allowed) {
        const m = from.calibration.bonus;
        if (m !== undefined)
          envelope = bonusEnvelope(
            t,
            lot,
            env,
            cap,
            existing,
            m.room[givenKind],
            m.storyRoom,
            priceStepOf(choice, step),
            addedStoriesOf(bonusArgOf(from, statics, lot, 0, givenKind))
          );
        if (envelope === null)
          throw new Error(
            `${who}: lot ${lot}'s ${what} option ${f} is above its limit with no bonus envelope`
          );
        if (cum.length < allowed) cum = new Float32Array(allowed);
        choiceRow(choice, step, lot, allowed, cap, existing, ruleOf(view, givenKind), cum);
        const w = pickOption(cum, allowed, drawOn(stream, P.SIZE, 0));
        if (w < 0) throw new Error(`${who}: lot ${lot}'s ${what} bonus has no in-limit size`);
        within = t.offset[lot] + w;
      }
    } else {
      if (cum.length < allowed) cum = new Float32Array(allowed);
      choiceRow(choice, step, lot, allowed, cap, existing, 'market', cum);
      const uSize = drawOn(stream, P.SIZE, 0);
      f = pickOption(cum, allowed, uSize);
      if (f < 0) {
        l.state[li] = LOT_DONE;
        return -1;
      }
      const m = from.calibration.bonus;
      if (m !== undefined && bonusOpenOn(from, lot, m, statics.localProgram)) {
        const uBonus = drawOn(stream, P.BONUS, 0);
        const bonus = pickBonus(
          choice,
          step,
          lot,
          env,
          cap,
          existing,
          m,
          'market',
          'market',
          uSize,
          uBonus,
          null,
          f
        );
        if (bonus !== null) {
          envelope = bonus.envelope;
          within = t.offset[lot] + f;
          f = bonus.f;
        }
      }
    }
    const j = t.offset[lot] + f;
    const cal = from.newCalibration;
    const path: Pathway =
      funded?.pathway ??
      (afford !== null ? 'streamlined' : null) ??
      (parcels.localProgram[lot] === 1 ? 'streamlined' : pathwayFrom(cal.pathwayForNew, stream));
    const first: Stage =
      drawOn(stream, P.PPA, 0) < cal.ppaShare[path]
        ? 'preApplication'
        : path === 'permitOnly'
          ? 'permitFiled'
          : 'filed';
    const p = world.projects;
    const row = addProject(p);
    const certain = (funded !== null && funded.certain) || afford !== null;
    p.origin[row] = ORIGIN_SIM;
    p.src[row] = lot;
    p.sub[row] = k;
    p.stream[row] = stream;
    p.pathway[row] = PATHWAYS.indexOf(path);
    p.isNew[row] = 1;
    p.filed[row] = first === 'preApplication' ? NO_DAY : day;
    p.certain[row] = certain ? 1 : 0;
    p.rule[row] = certain ? RULE_NONE : RULE_SIM;
    const units =
      given !== null
        ? given.units
        : capHomes(t.homes[j], envelope !== null ? envelope.cap : cap, existing);
    const stories = given !== null ? given.stories : t.stories[j];
    p.level[row] = f;
    p.btype[row] = t.type[j];
    p.units[row] = units;
    p.stories[row] = stories;
    p.existing[row] = existing;
    p.top[row] = topHomes(t, lot, allowed, cap, existing);
    if (envelope !== null) {
      // A bonus row resizes within the envelope: its cap and its bonus story limit.
      p.optCap[row] = envelope.cap;
      p.env[row] = envelope.stories;
      p.bonusBase[row] = envelope.base;
      p.withinUnits[row] = optionHomes(t, within, cap, existing);
      p.withinStories[row] = t.stories[within];
      p.limitStories[row] = env;
    } else {
      p.optCap[row] = cap ?? NULL_CAP;
      p.env[row] = env;
      p.bonusBase[row] = 0;
      p.withinUnits[row] = 0;
      p.withinStories[row] = 0;
      p.limitStories[row] = 0;
    }
    p.entered[row * S + SI[first]] = day;
    pushRev(p, row, day, units, stories, f);
    if (funded !== null) {
      p.funded[row] = 1;
      p.kind[row] = funded.kind === 'affordable' ? 1 : 0;
      p.applied[row] = funded.applied;
      p.granted[row] = funded.granted;
      p.lent[row] = funded.lent;
      p.guaranteed[row] = funded.guaranteed;
      p.programmes[row] = funded.programmes.join(',');
    }
    if (afford !== null) {
      // Seeking its money: not funded, no funding columns; `ready` and the rest stay NO_DAY.
      p.kind[row] = 1;
      p.backing[row] = afford.backing;
      p.fin[row] = FIN_SEEKING;
    }
    li = lotRow(l, lot);
    l.state[li] = LOT_LIVE;
    l.project[li] = row;
    // A start the funding system made itself (an award, or an ordinary start it chose to make) is
    // not passed back to it (rule 16 as amended); every later event of the row goes through `x.out`.
    (byHook ? out : x.out).event({ kind: 'start', row, day });
    x.out.event({ kind: 'enter', row, day, stage: first });
    markReady(x, row, SI[first], day);
    // Stage draws and speeds come from the step's frame (rules 10 and 11).
    enterStage(world, row, SI[first], day, 0, frame);
    const mark = x.freed.length;
    followProject(x, row, lastDay, put);
    planFreed(mark);
    return row;
  };

  const ctx: Step = {
    world,
    due,
    statics,
    timeline,
    frame,
    month,
    seed,
    out,
    firstDay,
    lastDay,
    x,
    list,
    hook,
    fund,
    money,
    inMonth: false,
    started,
    taken: false,
    following: false,
    pub: null as unknown as StepCtx,
    put,
    planLot,
    planFreed,
    startOrdinary: (lot, s) => startRow(lot, s.day, s, null, null, false),
    startProject(lot, day, funded) {
      if (ctx.following) {
        throw new Error('startProject: no project can start while system 3 follows the stages');
      }
      if (funded !== null) return startRow(lot, day, null, funded, null, true);
      const s = startOf(world, statics, timeline, month, sh, lot);
      if (s === null || s.day !== day) {
        throw new Error(`startProject: day ${day} is not lot ${lot}'s ordinary start`);
      }
      return startRow(lot, day, s, null, null, true);
    },
    displace(row, lot, day, units) {
      const p = world.projects;
      if (!(row >= 0 && row < p.n) || p.funded[row] !== 1 || p.src[row] !== lot) {
        throw new Error(`displace: row ${row} is not a funded start on lot ${lot}`);
      }
      if (day < firstDay || day > lastDay) {
        throw new RangeError(`displace: day ${day} is outside month ${month}`);
      }
      pushDisplacement(p, row, day, units);
      out.event({ kind: 'displaced', row, lot, day, units });
    },
    startAffordable(lot, day, start) {
      if (!ctx.inMonth) throw new Error("startAffordable: only from the money system's month");
      return startRow(lot, day, null, null, start, false);
    },
    release(row, day) {
      if (!ctx.inMonth) throw new Error("release: only from the money system's month");
      const p = world.projects;
      if (!(Number.isInteger(row) && row >= 0 && row < p.n) || p.fin[row] === FIN_NONE) {
        throw new Error(`release: row ${row} is not an affordable row`);
      }
      if (!waitsForMoney(world, row)) {
        throw new Error(`release: row ${row} is not waiting at permitIssued`);
      }
      const issued = p.entered[row * S + PERMIT_ISSUED];
      if (issued > day) {
        throw new Error(`release: row ${row}'s permit was issued on ${issued}, after day ${day}`);
      }
      if (p.fin[row] !== FIN_AWARDED) {
        throw new Error(`release: row ${row} is not awarded (fin ${p.fin[row]})`);
      }
      if (day < firstDay || day > lastDay) {
        throw new RangeError(`release: day ${day} is outside month ${month}`);
      }
      if (day < p.closing[row]) {
        throw new Error(`release: day ${day} is before row ${row}'s closing ${p.closing[row]}`);
      }
      p.fin[row] = FIN_BUILDING;
      // `x.out` is the money tee here (system 5), so the row's events reach `onProjectEvent`.
      const mark = x.freed.length;
      enterConstruction(x, row, day);
      followProject(x, row, lastDay, put);
      planFreed(mark);
    }
  };
  // What the hooks get: exactly a `StepCtx`, with nothing of the core's own state behind it.
  ctx.pub = {
    world,
    due,
    statics,
    timeline,
    frame,
    month,
    seed,
    out,
    firstDay,
    lastDay,
    startProject: (lot, day, funded) => ctx.startProject(lot, day, funded),
    displace: (row, lot, day, units) => ctx.displace(row, lot, day, units),
    startAffordable: (lot, day, start) => ctx.startAffordable(lot, day, start),
    release: (row, day) => ctx.release(row, day)
  };
  return ctx;
}

/**
 * System 1, when the frame differs from last month's.
 *
 * Rule 7: the free lots among `touched(month)` are planned again at their ordinary start read
 * through this month's frame (none when null); every free lot is when `touched` is null, when the
 * market or the cost step moved, or when a funding system is plugged in and this month's frame or
 * the month before's has `finance` (in a funded month, at the earlier of that start and the month
 * `planLot` gives), unless the timeline says the change is in `parking` alone (`parkingOnly`, and
 * the world last stepped the month before's frame): then only `touched`. `take(month)` has not run yet, so
 * every entity still on the due list is due in this month or later: the lots due in a month
 * before this one were taken and started in that month's step (or are no longer free). Rule 6 keeps every lot-month that began before this month on the
 * frame it ran on, so a lot's new ordinary start can never fall before this month; one that did
 * would mean the due list was out of step, and it throws.
 *
 * The whole-city replan uses the skip shortcut when `due` is a `DueList` (it knows its `through`):
 * a lot with no row whose `INIT` draw is above its `skipBound` starts after `through`, so its
 * ordinary clock is not read (unfunded, it is dropped and not put).
 *
 * Rule 12: every live row whose speed under the new frame differs is re-anchored on the month's
 * first day and put at the month of its new leave (this month when the carried end lands in it,
 * so the row is stepped by system 3 below). An affordable row waiting for money at its permit
 * (`waitsForMoney`) is skipped: its wait is for money, not for a permit.
 */
function policyChanged(ctx: Step): void {
  const { world, list: due, statics, timeline, frame, month, x, hook } = ctx;
  const before = timeline.frameAt(Math.max(1, month - 1));
  let bound: Float64Array | null = null;
  const replan = (lot: number, r: Day, k: number, rowless: boolean, never: boolean) => {
    due.drop(lot);
    let ord = 0;
    if (!never && !(bound !== null && rowless && initDraw(statics, x.sh, lot, 0) > bound[lot])) {
      const s = ordinaryStart(statics, timeline, month, x.sh, lot, r, k);
      if (s !== null) {
        if (s.month < month)
          throw new Error(`lot ${lot} replanned in month ${month} starts in ${s.month}`);
        ord = s.month;
      }
    }
    const m = ctx.planLot(lot, ord);
    if (m > 0) due.put(lot, m);
  };
  const touched = timeline.touched(month);
  // A change of parking alone (`world/cars/parking.ts`) moves only the rates of `touched`'s lots:
  // every other lot keeps its ordinary and funded clocks (their new segment has the old rate and
  // the same money), so they keep their months, funded month or not.
  const parkingOnly =
    touched !== null && before.id === world.frame && timeline.parkingOnly?.(month) === true;
  const money =
    hook !== null && !parkingOnly && (frame.finance !== null || before.finance !== null);
  const odds =
    frame.market !== before.market ||
    frame.choiceStep !== before.choiceStep ||
    oddsStepOf(frame) !== oddsStepOf(before);
  if (touched === null || money || odds) {
    if (due instanceof DueList) bound = skipBound(statics, timeline, month, due.through);
    // With money in force now or last month every free lot is visited, zero-rate lots included:
    // a lot only `planLot` put on the list must be dropped when the money stops.
    eachFreeLot(world, statics, timeline, month, replan, money);
  } else {
    const l = world.lots;
    for (const lot of touched) {
      const i = lotRow(l, lot);
      if (i < 0) replan(lot, statics.asOf, 0, true, false);
      else if (l.state[i] === LOT_FREE) replan(lot, l.r[i], l.k[i], false, false);
    }
  }
  const p = world.projects;
  for (let row = 0; row < p.n; row++) {
    // A row waiting for money at its permit is not moved by a speed change (E1).
    if (p.endKind[row] !== END_ALIVE || waitsForMoney(world, row)) continue;
    const speed = rowSpeed(world, row, frame);
    if (speed === p.speed[row]) continue;
    reanchor(world, row, ctx.firstDay, speed);
    due.drop(-1 - row);
    ctx.put(row);
  }
}

/**
 * A sink that sends each event to `out`, then passes it to the car system; `ledger` is `out`'s
 * own (callers take it unbound).
 */
function carTee(out: StepSink, cars: CarSystem, world: World, statics: Statics): StepSink {
  const sink: StepSink = {
    event(e: WorldEvent) {
      out.event(e);
      cars.onEvent(world, statics, e);
    }
  };
  if (out.ledger) sink.ledger = out.ledger;
  return sink;
}

/** A sink that sends each event to `out`, then passes it to `onProjectEvent`. */
function tee(out: StepSink, fund: FundingSystem, ctx: StepCtx): StepSink {
  return {
    event(e: WorldEvent) {
      out.event(e);
      fund.onProjectEvent(ctx, e);
    }
  };
}

/**
 * A sink that sends each event to `out`, then, when its row is an affordable row (`fin` not
 * `FIN_NONE`), passes it to the money system's `onProjectEvent` (never with `startAffordable` or
 * `release` open to it); `ledger` is `out`'s own.
 */
function moneyTee(out: StepSink, money: MoneySystem, ctx: Step): StepSink {
  const p = ctx.world.projects;
  const sink: StepSink = {
    event(e: WorldEvent) {
      out.event(e);
      if (p.fin[e.row] === FIN_NONE) return;
      const was = ctx.inMonth;
      ctx.inMonth = false;
      try {
        money.onProjectEvent(ctx.pub, e);
      } finally {
        ctx.inMonth = was;
      }
    }
  };
  if (out.ledger) sink.ledger = out.ledger;
  return sink;
}

/** The core's step with the funding hook `hook` or the money hook `moneyHook` (at most one). */
function stepWith(
  hook: FundingSystem | null,
  moneyHook: MoneySystem | null,
  cars: CarSystem | null,
  world: World,
  due: Due,
  statics: Statics,
  timeline: PolicyTimeline,
  seed: number,
  out: StepSink
): void {
  const month = world.month + 1;
  const ready = timeline.readyThrough();
  if (ready < month) throw new RangeError(`step: month ${month} is past readyThrough ${ready}`);
  const frame = timeline.frameAt(month);
  // Every event of the step, whichever system or hook sends it, reaches the car system.
  if (cars !== null) out = carTee(out, cars, world, statics);
  const ctx = stepCtx(hook, moneyHook, world, due, statics, timeline, seed, out, month, frame);
  const { x, put, fund, money, pub } = ctx;
  // With money in force, the events of affordable rows reach it through this sink.
  const mout = money === null ? out : moneyTee(out, money, ctx);
  // System 1: policy (rules 7 and 12), then the funding system's. The money system has none: a
  // frame change replans as the unfunded world does.
  if (frame.id !== world.frame) {
    policyChanged(ctx);
    fund?.policyChanged(pub);
  }
  // System 2: money in.
  fund?.moneyIn(pub);
  money?.moneyIn(pub);
  const entities = due.take(month);
  ctx.taken = true;
  // System 3: projects (entity -1 - row) in ascending row order, the reverse of `take`'s order.
  let lotsFrom = 0;
  while (lotsFrom < entities.length && entities[lotsFrom] < 0) lotsFrom++;
  x.out = fund !== null ? tee(out, fund, pub) : mout;
  ctx.following = true;
  for (let i = lotsFrom - 1; i >= 0; i--) followProject(x, -1 - entities[i], ctx.lastDay, put);
  ctx.following = false;
  x.out = out;
  // The car system's month: after the stages due, before the lots due.
  cars?.step(pub);
  // System 4: the lots due this month and those system 3 freed, in rank order (rule 2). A lot met
  // twice means the due list is out of step.
  const lots: number[] = [];
  for (let i = lotsFrom; i < entities.length; i++) lots.push(entities[i]);
  // The lots system 3 freed (usually none); a lot met twice means the due list is out of step.
  // `entities` is ascending, so a taken lot is found by binary search.
  let freed: Set<number> | null = null;
  if (x.freed.length > 0) {
    freed = new Set<number>();
    for (const lot of x.freed) {
      if (freed.has(lot) || sortedHas(entities, lotsFrom, lot)) {
        throw new Error(`due list out of step: lot ${lot} met twice`);
      }
      freed.add(lot);
      lots.push(lot);
    }
    x.freed.length = 0;
  }
  const rank = statics.rank;
  lots.sort((a, b) => rank[a] - rank[b]);
  const aside: number[] = [];
  const asideStart: { s: OrdinaryStart; r: Day; k: number }[] = [];
  const applying: number[] = [];
  const later: number[] = [];
  const laterOrd: number[] = [];
  const asOf = statics.asOf;
  for (const lot of lots) {
    const l = world.lots;
    const i = lotRow(l, lot);
    if (i >= 0 && l.state[i] !== LOT_FREE) {
      throw new Error(`due list out of step: lot ${lot} is not free`);
    }
    const r = i < 0 ? asOf : l.r[i];
    const k = i < 0 ? 0 : l.k[i];
    const s = ordinaryStart(statics, timeline, month, x.sh, lot, r, k);
    if (s !== null && s.month < month) throw new Error('due list out of step');
    const ord = s === null ? 0 : s.month;
    if (ord === month) {
      aside.push(lot);
      asideStart.push({ s: s!, r, k });
    } else {
      // Unfunded, a lot taken this month is due only in the month of its ordinary start.
      if (fund === null && !freed?.has(lot)) throw new Error('due list out of step');
      later.push(lot);
      laterOrd.push(ord);
    }
    if (fund !== null && fund.planLot(pub, lot) === month) applying.push(lot);
  }
  fund?.apply(pub, Int32Array.from(applying));
  // The rest are planned again after `apply`; an application now counts from next month on.
  for (let j = 0; j < later.length; j++) {
    if (!isFree(world, later[j])) continue;
    const m = ctx.planLot(later[j], laterOrd[j]);
    if (m > 0) due.put(later[j], m);
  }
  // Systems 5 and 6 (rule 16 as amended): every event of a start made here and of its chain to the
  // month's end is passed to `onProjectEvent`, except the `'start'` of a start the funding system
  // made through its `StepCtx` (`startRow` sends that one past the tee).
  if (fund !== null) x.out = tee(out, fund, pub);
  // System 5: the funding system serves its line, or the money system's month (the only place
  // `startAffordable` and `release` are open), its starts' events through the money tee.
  fund?.serve(pub);
  if (money !== null) {
    x.out = mout;
    ctx.inMonth = true;
    try {
      money.month(pub);
    } finally {
      ctx.inMonth = false;
    }
  }
  // System 6: each lot set aside starts (rule 2 order), its chain followed to the month's end
  // (rule 14), unless a start was made on it this month.
  // A lot's ordinary start depends only on its attempt and the day it became free: when those are
  // the ones system 4 read, its start is the one worked out there.
  for (let j = 0; j < aside.length; j++) {
    const lot = aside[j];
    if (ctx.started.has(lot)) continue;
    const l = world.lots;
    const i = lotRow(l, lot);
    if (i >= 0 && l.state[i] !== LOT_FREE) throw new Error('due list out of step');
    const r = i < 0 ? asOf : l.r[i];
    const k = i < 0 ? 0 : l.k[i];
    const a = asideStart[j];
    const s = r === a.r && k === a.k ? a.s : startOf(world, statics, timeline, month, x.sh, lot);
    if (s === null || s.month !== month) throw new Error('due list out of step');
    ctx.startOrdinary(lot, s);
  }
  x.out = out;
  // System 7: the funding system's shadow starts.
  fund?.shadow(pub);
  world.month = month;
  world.frame = frame.id;
}
