// Pipeline rows, masters and phases (spec rules 3 and 13; today's `pipelineRow`, `masterOf`,
// `phaseFiledDay` and `phaseSchedule`): made at the dataset date,
// followed through their stages month by month, and phases filed as their days come.
import type { ParcelId } from '$lib/data/parcel';
import type { OptionTable } from '$lib/data/option-table';
import * as bonusModule from '$lib/sim/choice/bonus';
import type { BonusCohort, BonusModel } from '$lib/sim/choice/types';
import type { ScenarioParcels } from '$lib/data/scenario-codec';
import * as chooseModule from '$lib/sim/choice/choose';
import * as stagesModule from '$lib/sim/world/rules/stages';
import * as rngModule from '$lib/sim/world/rules/rng';
import type { AffordableInFlight, InFlightProject } from '$lib/timelapse/projects';
import type { Day } from '$lib/timelapse/time';
import * as timelapseTypesModule from '$lib/timelapse/types';
import type { Pathway, Stage } from '$lib/timelapse/types';
import * as columnsModule from './columns';
import * as holdsModule from './holds';
import * as monthsModule from './months';
import type { PolicyFrame, PolicyTimeline, ZoningView } from './policy/frame';
import * as limitsModule from './policy/limits';
import * as stageModule from './stage';
import type { Statics } from './statics';
import * as typesModule from './types';
import type { StepSink, World } from './types';

// Imports are bound once, here: under Vite's module runner (the tests and the cost bench) every
// use of an imported name is a getter call (docs/dev/world-core.md, Cost).
const { allowedCount, capFrom, topHomes } = chooseModule;
const { bonusEnvelope, priceStepOf, takesBonus } = bonusModule;
const { isSkipped, nextStage } = stagesModule;
const { P, drawOn, jobEntity, streamOf } = rngModule;
const { PATHWAYS, STAGE_ORDER } = timelapseTypesModule;
const { addProject, pushRev } = columnsModule;
const { demolish, heldLots, holdEnd, passToPhases, startEnd } = holdsModule;
const { monthOfDay } = monthsModule;
const { enterStage, reviseOnEntry } = stageModule;
const { hasAttribution, limitsAt } = limitsModule;
const {
  BACKING_CITY,
  BACKING_OWN,
  END_ALIVE,
  END_COMPLETE,
  END_ENTITLED,
  END_EXIT,
  FIN_AWARDED,
  FIN_BUILDING,
  FIN_COMMITTED,
  FIN_NONE,
  FIN_SEEKING,
  NO_DAY,
  ORIGIN_MASTER,
  ORIGIN_PHASE,
  ORIGIN_PIPELINE,
  ORIGIN_SIM,
  RULE_NONE,
  RULE_PIPELINE
} = typesModule;

/**
 * Whether a start on `lot` under `frame` may take the density bonus: false only when the Local
 * Program does not stack with it (`!m.localProgramStacks`), the dataset marks the lot Local
 * Program (`localProgram`, `Statics.localProgram`, never a view's) and the plan owns the lot's
 * limit. The owner is `limitsAt`'s, read only when the first two hold and the frame has an
 * attribution (`hasAttribution`). A frame with no compile behind it (a test's hand-built frame, a
 * measurement script's) carries no policy, so its limits are the dataset's own: the plan owns
 * every lot's limit there, and `limitsAt` is not called.
 */
export function bonusOpenOn(
  frame: PolicyFrame,
  lot: number,
  m: BonusModel,
  localProgram: Uint8Array
): boolean {
  if (m.localProgramStacks || localProgram[lot] !== 1) return true;
  return hasAttribution(frame) && limitsAt(frame, lot).owner.kind !== 'fzp';
}

/** The near-transit set's bytes per bonus model, decoded on first use. */
const nearTransitSets = new WeakMap<BonusModel, Uint8Array>();

/**
 * Whether `lot` is in the bonus model's near-transit set: false when its rule is null or the set
 * has no byte for the lot. The set is decoded once per model object (a WeakMap).
 */
export function nearTransitOn(m: BonusModel, lot: number): boolean {
  const rule = m.nearTransit;
  if (rule === null) return false;
  let bytes = nearTransitSets.get(m);
  if (bytes === undefined) {
    const text = atob(rule.lots);
    bytes = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
    nearTransitSets.set(m, bytes);
  }
  return ((bytes[lot >> 3] ?? 0) & (1 << (lot & 7))) !== 0;
}

const S = STAGE_ORDER.length;
const SI = Object.fromEntries(STAGE_ORDER.map((s, i) => [s, i])) as Record<Stage, number>;
const PRE_APPLICATION = SI.preApplication;
const ENTITLED = SI.entitled;
const PERMIT_FILED = SI.permitFiled;
const PERMIT_ISSUED = SI.permitIssued;
const COMPLETE = SI.complete;
const CONSTRUCTION = SI.construction;
const PLANNING: readonly Stage[] = ['preApplication', 'filed', 'entitled'];
/** `SI[nextStage(PATHWAYS[pw], STAGE_ORDER[s])]` at `pw * S + s`; -1 after the last stage. */
const NEXT = Int8Array.from({ length: PATHWAYS.length * S }, (_, i) =>
  i % S === COMPLETE ? -1 : SI[nextStage(PATHWAYS[Math.floor(i / S)], STAGE_ORDER[i % S])]
);

/** Revision caps of a project on some view rows (today's `Caps`). */
interface Caps {
  /** Sum over its rows of the most homes the view's envelope and cap allow (`topHomes`). */
  yieldCap: number;
  /** Largest envelope stories of its rows. */
  envelope: number;
}

/** One phase of a phased row, on one view. */
export interface PhaseStatic extends Caps {
  /** `'<masterId>:phase:<i>'`. */
  projectId: string;
  entity: number;
  rows: Int32Array;
  /**
   * The existing homes the phase takes off net homes at construction: the phase's `demolishes`
   * where it carries one (0 included), else the view's existing homes on its rows.
   */
  existing: number;
}

/** What one `statics.projects` row needs from a view (today's `RowStatic`). */
export interface RowStatic extends Caps {
  entity: number;
  /** View rows of its `parcelIds` present in the view, in order. */
  rows: Int32Array;
  phased: {
    /** Every row of the master and its phases, de-duplicated. */
    all: Int32Array;
    /** The master's rows in no phase. */
    rest: Int32Array;
    phases: PhaseStatic[];
  } | null;
}

/** Index-aligned with `statics.projects`. */
export type RowStatics = readonly RowStatic[];

/** A multi-phase row with phases: a master plus phase rows, not a schedule. */
export function isPhased(p: InFlightProject): boolean {
  return p.multiPhase && p.phases !== null;
}

function rowsOf(parcels: ScenarioParcels, ids: readonly ParcelId[]): Int32Array {
  const out: number[] = [];
  for (const id of ids) {
    const i = parcels.index.get(id);
    if (i !== undefined) out.push(i);
  }
  return Int32Array.from(out);
}

function capsOf(parcels: ScenarioParcels, t: OptionTable, rows: Int32Array): Caps {
  let yieldCap = 0;
  let envelope = 0;
  for (const i of rows) {
    const stories = parcels.envelopeStories[i];
    const allowed = allowedCount(t, i, stories);
    yieldCap += topHomes(t, i, allowed, capFrom(parcels.fzpCap[i]), parcels.existingUnits[i]);
    envelope = Math.max(envelope, stories);
  }
  return { yieldCap, envelope };
}

const rowMemo = new WeakMap<Statics, WeakMap<ZoningView, RowStatics>>();

/** Per `statics.projects` row, its rows, caps and phases on `view`; memoised per (statics, view). */
export function rowStaticsOf(statics: Statics, view: ZoningView): RowStatics {
  let byView = rowMemo.get(statics);
  if (!byView) {
    byView = new WeakMap();
    rowMemo.set(statics, byView);
  }
  const hit = byView.get(view);
  if (hit) return hit;
  const parcels = view.parcels;
  const t = view.pre.choice.t;
  const out = statics.projects.map((p): RowStatic => {
    const own = rowsOf(parcels, p.parcelIds);
    let phased: RowStatic['phased'] = null;
    if (isPhased(p)) {
      const phases = p.phases ?? [];
      const inPhase = new Set(phases.flatMap((ph) => ph.parcelIds));
      phased = {
        all: rowsOf(parcels, [
          ...new Set([...p.parcelIds, ...phases.flatMap((ph) => ph.parcelIds)])
        ]),
        rest: rowsOf(
          parcels,
          p.parcelIds.filter((id) => !inPhase.has(id))
        ),
        phases: phases.map((ph, j) => {
          const projectId = `${p.id}:phase:${j + 1}`;
          const r = rowsOf(parcels, ph.parcelIds);
          let existing = ph.demolishes ?? 0;
          if (ph.demolishes === undefined) {
            for (const i of r) existing += parcels.existingUnits[i];
          }
          return {
            projectId,
            entity: jobEntity(projectId),
            rows: r,
            existing,
            ...capsOf(parcels, t, r)
          };
        })
      };
    }
    return { entity: jobEntity(p.id), rows: own, phased, ...capsOf(parcels, t, own) };
  });
  byView.set(view, out);
  return out;
}

/** What system 3 reads while it follows rows through one month. */
export interface Sys3 {
  w: World;
  statics: Statics;
  timeline: PolicyTimeline;
  /** The frame of the month being stepped (month 1's in `createWorld`). */
  frame: PolicyFrame;
  /** `seedHash(seed)`. */
  sh: number;
  out: StepSink;
  /** Month 1's rows and caps: pipeline rows, masters and phases take them from there. */
  rs: RowStatics;
  /** Lots freed by an end while following rows, in the order freed; the caller plans them. */
  freed: number[];
  /**
   * True exactly in a money world: `withMoney` with a money system, and `frame` has `finance`.
   * Only there are rows affordable rows (E1). Nothing in the world records it.
   */
  money: boolean;
}

/** The day a row filed: the stage after preApplication on its pathway, else the dataset date. */
function filingDay(w: World, row: number, pathway: InFlightProject['pathway'], asOf: Day): Day {
  const d = w.projects.entered[row * S + SI[nextStage(pathway, 'preApplication')]];
  return d === NO_DAY ? asOf : d;
}

function sendEntered(x: Sys3, row: number): void {
  const p = x.w.projects;
  for (let s = 0; s < S; s++) {
    const d = p.entered[row * S + s];
    if (d !== NO_DAY) x.out.event({ kind: 'enter', row, day: d, stage: STAGE_ORDER[s] });
  }
}

/** The earliest entered day of a row, or `fallback` when it has none. */
function firstEntered(x: Sys3, row: number, fallback: Day): Day {
  const p = x.w.projects;
  let first = fallback;
  for (let s = 0; s < S; s++) {
    const d = p.entered[row * S + s];
    if (d !== NO_DAY && d < first) first = d;
  }
  return first;
}

/**
 * Every non-skipped row of `statics.projects`, in order, as a pipeline row or a master at the
 * dataset date (rule 3): `'start'` then `'enter'` for each stage already entered.
 */
export function createProjects(x: Sys3): void {
  const { statics } = x;
  for (let k = 0; k < statics.projects.length; k++) {
    const p = statics.projects[k];
    if (isSkipped(p)) continue;
    if (isPhased(p)) createMaster(x, k, p);
    else createPipelineRow(x, k, p);
  }
}

function baseRow(x: Sys3, origin: number, k: number, sub: number, stream: number, pathway: string) {
  const p = x.w.projects;
  const row = addProject(p);
  p.origin[row] = origin;
  p.src[row] = k;
  p.sub[row] = sub;
  p.stream[row] = stream;
  p.pathway[row] = PATHWAYS.indexOf(pathway as (typeof PATHWAYS)[number]);
  return row;
}

/** A recorded project is affordable when at least this share of its homes are. */
const AFFORDABLE_SHARE = 0.95;

/**
 * The resize ceilings of a recorded row that takes the density bonus (B2): the bonus envelope's
 * cap and stories (its bonus story limit) on its lot. Null, the row keeping today's ceilings,
 * with no bonus model in month 1's frame; on a project on other than one lot (the envelope and
 * the room are a lot's); at or after construction at the dataset date; over its lot's capacity or
 * its story limit (null stories within its limit when its units are within capacity); on a lot
 * `bonusOpenOn` closes; with no envelope; and when the row's BONUS draw on its job's stream does
 * not take it. Cohort `'affordable'` when its recorded affordable homes are at least 95% of its
 * homes; an affordable row on a lot in the near-transit set (`nearTransitOn`) takes the rule's
 * added stories (the near-transit envelope).
 */
function bonusCapsOf(x: Sys3, rs: RowStatic, ip: InFlightProject): Caps | null {
  const m = x.frame.calibration.bonus;
  if (m === undefined || rs.rows.length !== 1 || SI[ip.stage] >= CONSTRUCTION) return null;
  if (ip.units > rs.yieldCap || (ip.stories !== null && ip.stories > rs.envelope)) return null;
  const lot = rs.rows[0];
  if (!bonusOpenOn(x.frame, lot, m, x.statics.localProgram)) return null;
  const view = x.frame.view;
  const parcels = view.parcels;
  const choice = view.pre.choice;
  const affordable = ip.affordableHomes ?? null;
  const cohort: BonusCohort =
    affordable !== null && affordable >= AFFORDABLE_SHARE * ip.units ? 'affordable' : 'market';
  const env = bonusEnvelope(
    choice.t,
    lot,
    parcels.envelopeStories[lot],
    capFrom(parcels.fzpCap[lot]),
    parcels.existingUnits[lot],
    m.room[cohort],
    m.storyRoom,
    priceStepOf(choice, x.frame.choiceStep ?? view.pre.choiceStep),
    cohort === 'affordable' && m.nearTransit !== null && nearTransitOn(m, lot)
      ? m.nearTransit.addedStories
      : null
  );
  if (env === null) return null;
  const u = drawOn(streamOf(x.sh, rs.entity, 0), P.BONUS, 0);
  if (!takesBonus(m, cohort, env.base, u)) return null;
  return { yieldCap: env.cap, envelope: env.stories };
}

/** A whole number of dollars at least 0 (NaN is not). */
const isDollars = (v: number) => Number.isInteger(v) && v >= 0;

/**
 * The refusals of a recorded affordable project (D1), checked before any column is set: City
 * dollars that are not a whole number at least 0 (nothing is rounded), `lost` beyond the column,
 * City dollars on a project the City does not back, and dollars still committed in construction.
 */
function checkRecorded(ip: InFlightProject, a: AffordableInFlight): void {
  const no = (what: string) => {
    throw new Error(`createWorld: recorded affordable project ${ip.id} ${what}`);
  };
  for (const key of ['cityCommitted', 'cityPaid'] as const) {
    if (!isDollars(a[key])) no(`has ${key} ${a[key]}, not a whole number of dollars at least 0`);
  }
  if (!(Number.isInteger(a.lost) && a.lost >= 0 && a.lost <= 255)) {
    no(`has lost ${a.lost}, not a whole number from 0 to 255`);
  }
  if (!a.cityBacked && (a.cityCommitted > 0 || a.cityPaid > 0)) {
    no(`is not City-backed but has cityCommitted ${a.cityCommitted} and cityPaid ${a.cityPaid}`);
  }
  if (ip.stage === 'construction' && a.cityCommitted > 0) {
    no(`is in construction with cityCommitted ${a.cityCommitted}`);
  }
}

/**
 * A recorded affordable row's columns from D1 (E1), set before its `'start'` and its stage draw:
 * an affordable, certain row with no revision rule; its backing, City dollars, lost rounds, award
 * and money state. A row loaded awarded closes one `closingDays` draw (`P.CLOSING` at index 0 on
 * its stream, month 1's calibration) after its award, never before the dataset date; with no
 * affordable model the lag is 0. Its programmes are money-core's (`initPools`), not set here.
 */
function loadRecorded(x: Sys3, row: number, ip: InFlightProject, a: AffordableInFlight): void {
  const p = x.w.projects;
  const asOf = x.statics.asOf;
  p.kind[row] = 1;
  p.certain[row] = 1;
  p.rule[row] = RULE_NONE;
  p.backing[row] = a.cityBacked ? BACKING_CITY : BACKING_OWN;
  p.held[row] = a.cityCommitted;
  p.paid[row] = a.cityPaid;
  p.lost[row] = a.lost;
  const award = a.bondAward ?? NO_DAY;
  p.awarded[row] = award;
  p.applied[row] = award;
  p.funded[row] = a.bondAward === null ? 0 : 1;
  if (ip.stage === 'construction') p.fin[row] = FIN_BUILDING;
  else if (a.bondAward !== null) {
    p.fin[row] = FIN_AWARDED;
    const days = x.frame.calibration.affordable?.closingDays.days;
    if (days !== undefined && days.length === 0) {
      throw new Error('calibration.affordable.closingDays.days is empty');
    }
    const u = drawOn(p.stream[row], P.CLOSING, 0);
    const lag = days === undefined ? 0 : days[Math.floor(u * days.length)];
    p.closing[row] = Math.max(asOf, a.bondAward + lag);
  } else if (a.cityCommitted > 0) {
    p.fin[row] = FIN_COMMITTED;
    p.committedOn[row] = asOf;
  } else p.fin[row] = FIN_SEEKING;
}

function createPipelineRow(x: Sys3, k: number, ip: InFlightProject): void {
  const asOf = x.statics.asOf;
  const rs = x.rs[k];
  // Only in a money world is a recorded project with D1 an affordable row (E1).
  const a = x.money ? (ip.affordable ?? null) : null;
  if (a !== null) checkRecorded(ip, a);
  const row = baseRow(x, ORIGIN_PIPELINE, k, 0, streamOf(x.sh, rs.entity, 0), ip.pathway);
  const p = x.w.projects;
  for (const s of STAGE_ORDER) {
    const d = ip.history[s];
    if (d !== undefined) p.entered[row * S + SI[s]] = Math.min(d, asOf);
  }
  const cur = SI[ip.stage];
  let e = p.entered[row * S + cur];
  if (e === NO_DAY) {
    e = asOf;
    p.entered[row * S + cur] = e;
  }
  const isNew = ip.stage === 'preApplication';
  p.isNew[row] = isNew ? 1 : 0;
  p.filed[row] = isNew ? NO_DAY : filingDay(x.w, row, ip.pathway, asOf);
  p.rule[row] = RULE_PIPELINE;
  p.units[row] = ip.units;
  p.stories[row] = ip.stories === null ? NaN : ip.stories;
  p.existing[row] = ip.existingUnits;
  const caps = bonusCapsOf(x, rs, ip) ?? rs;
  p.yieldCap[row] = caps.yieldCap;
  p.envelope[row] = caps.envelope;
  if (a !== null) loadRecorded(x, row, ip, a);
  const first = firstEntered(x, row, e);
  pushRev(p, row, first, ip.units, ip.stories);
  x.out.event({ kind: 'start', row, day: first });
  sendEntered(x, row);
  // Loaded at or past its ready stage: ready on the dataset date, not on a historic day.
  if (a !== null && cur >= readyStageOf(ip.pathway)) {
    p.ready[row] = asOf;
    x.out.event({ kind: 'ready', row, day: asOf });
  }
  enterStage(x.w, row, cur, e, asOf + 1 - e, x.frame);
}

function createMaster(x: Sys3, k: number, ip: InFlightProject): void {
  const asOf = x.statics.asOf;
  const rs = x.rs[k];
  const row = baseRow(x, ORIGIN_MASTER, k, 0, streamOf(x.sh, rs.entity, 0), ip.pathway);
  const p = x.w.projects;
  for (const s of PLANNING) {
    const d = ip.history[s];
    if (d !== undefined) p.entered[row * S + SI[s]] = Math.min(d, asOf);
  }
  p.rule[row] = RULE_NONE;
  p.units[row] = ip.units;
  p.stories[row] = ip.stories === null ? NaN : ip.stories;
  p.stopAt[row] = ENTITLED;
  if (ip.history.entitled !== undefined || SI[ip.stage] >= ENTITLED) {
    let E = p.entered[row * S + ENTITLED];
    if (E === NO_DAY) {
      let found: Day | undefined;
      for (let i = ENTITLED + 1; i < S && found === undefined; i++) {
        const d = ip.history[STAGE_ORDER[i]];
        if (d !== undefined) found = Math.min(d, asOf);
      }
      E = found ?? asOf;
      if (ip.pathway !== 'permitOnly') p.entered[row * S + ENTITLED] = E;
    }
    p.filed[row] = filingDay(x.w, row, ip.pathway, asOf);
    const first = firstEntered(x, row, E);
    pushRev(p, row, first, ip.units, ip.stories);
    x.out.event({ kind: 'start', row, day: first });
    sendEntered(x, row);
    p.stage[row] = ENTITLED;
    endRow(x, row, END_ENTITLED, E, ENTITLED);
    planPhases(x, row);
    return;
  }
  const cur = SI[ip.stage];
  let e = p.entered[row * S + cur];
  if (e === NO_DAY) {
    e = asOf;
    p.entered[row * S + cur] = e;
  }
  p.filed[row] = filingDay(x.w, row, ip.pathway, asOf);
  const first = firstEntered(x, row, e);
  pushRev(p, row, e, ip.units, ip.stories);
  x.out.event({ kind: 'start', row, day: first });
  sendEntered(x, row);
  enterStage(x.w, row, cur, e, asOf + 1 - e, x.frame);
}

function endRow(x: Sys3, row: number, kind: number, day: Day, stage: number): void {
  const p = x.w.projects;
  p.endKind[row] = kind;
  p.endDay[row] = day;
  p.endStage[row] = stage;
  const how = kind === END_COMPLETE ? 'complete' : kind === END_EXIT ? 'exit' : 'entitled';
  x.out.event({ kind: 'end', row, day, how });
  // Rule 9: the row's holds end with it.
  const exitDay = kind === END_EXIT ? day : null;
  const origin = p.origin[row];
  if (origin === ORIGIN_SIM) startEnd(x.w, row, exitDay, x.freed);
  else if (origin === ORIGIN_MASTER && kind === END_ENTITLED) {
    passToPhases(x.w, x.rs, row, x.statics.asOf);
  } else holdEnd(x.w, heldLots(x.w, x.rs, row), exitDay, x.freed);
}

/**
 * The filing days F_1..F_n of a master's phases (today's `phaseFiledDay`): the plan date when after
 * the dataset date (not before E + 1), else one `PHASE_GAP` draw after the base (max(E, asOf) for
 * phase 1, max(F_{i-1}, asOf) after). Gaps come from the calibration of the month the master was
 * entitled in (month 1 for one entitled by the dataset date), so the days never change once set.
 * In a money world a drawn gap between two affordable phases (`i - 1` and `i`) reads that
 * calibration's `affordable.phaseGap` when it has an affordable model, on the same draw.
 */
export function phaseDaysOf(x: Sys3, master: number): Int32Array {
  const p = x.w.projects;
  const asOf = x.statics.asOf;
  const ip = x.statics.projects[p.src[master]];
  const phases = ip.phases ?? [];
  const E = p.endDay[master];
  const cal = x.timeline.frameAt(Math.max(1, monthOfDay(asOf, E))).calibration;
  const gaps = cal.phaseGap.days;
  const affordableGaps = x.money ? cal.affordable?.phaseGap.days : undefined;
  const entity = x.rs[p.src[master]].entity;
  const out = new Int32Array(phases.length);
  let prev = E;
  for (let j = 0; j < phases.length; j++) {
    const i = j + 1;
    const plan = phases[j].plannedPermitFiled;
    let F_i: Day;
    if (plan !== null && plan > asOf) F_i = Math.max(plan, E + 1);
    else {
      const u = drawOn(streamOf(x.sh, entity, i), P.PHASE_GAP, 0);
      const base = Math.max(i === 1 ? E : prev, asOf);
      const both = i >= 2 && phases[j - 1].affordable === true && phases[j].affordable === true;
      if (both && affordableGaps?.length === 0) {
        throw new Error('calibration.affordable.phaseGap.days is empty');
      }
      const g = both && affordableGaps !== undefined ? affordableGaps : gaps;
      F_i = base + 1 + g[Math.floor(u * g.length)];
    }
    out[j] = F_i;
    prev = F_i;
  }
  return out;
}

/**
 * The phases in the order they file: by filing day, then by index (a plan date can come before
 * an earlier phase's gap-drawn day).
 */
function filingOrder(days: Int32Array): number[] {
  return Array.from(days.keys()).sort((a, b) => days[a] - days[b] || a - b);
}

/** Points the master at the `pos`-th filing (1-based), or at none past the last. */
function pointAt(x: Sys3, master: number, pos: number): void {
  const p = x.w.projects;
  const days = phaseDaysOf(x, master);
  if (pos > days.length) {
    p.phaseNext[master] = 0;
    p.phaseDay[master] = NO_DAY;
    return;
  }
  p.phaseNext[master] = pos;
  p.phaseDay[master] = days[filingOrder(days)[pos - 1]];
}

/** At entitlement: the master waits for its first phase filing. */
function planPhases(x: Sys3, master: number): void {
  pointAt(x, master, 1);
}

/**
 * Files the master's next phase (today's `phaseSchedule`) and returns the new row. In a money
 * world an affordable phase files as an affordable row seeking its money (E1), its columns set
 * before its `'start'`, and is ready on its filing day.
 */
function filePhase(x: Sys3, master: number): number {
  const p = x.w.projects;
  const k = p.src[master];
  const ip = x.statics.projects[k];
  const days = phaseDaysOf(x, master);
  const j = filingOrder(days)[p.phaseNext[master] - 1];
  const i = j + 1;
  const day = days[j];
  const ph = (ip.phases ?? [])[j];
  const pst = x.rs[k].phased!.phases[j];
  x.out.event({ kind: 'phaseFiled', row: master, day, phase: i });
  const row = baseRow(x, ORIGIN_PHASE, k, i, streamOf(x.sh, pst.entity, 0), ip.pathway);
  const q = x.w.projects;
  q.filed[row] = x.statics.asOf;
  const affordable = x.money && ph.affordable === true;
  q.rule[row] = affordable ? RULE_NONE : RULE_PIPELINE;
  if (affordable) {
    q.kind[row] = 1;
    q.backing[row] = BACKING_CITY;
    q.fin[row] = FIN_SEEKING;
    q.certain[row] = 1;
  }
  q.units[row] = ph.units;
  q.existing[row] = pst.existing;
  q.yieldCap[row] = pst.yieldCap;
  q.envelope[row] = pst.envelope;
  q.entered[row * S + PERMIT_FILED] = day;
  pushRev(q, row, day, ph.units, null);
  x.out.event({ kind: 'start', row, day });
  x.out.event({ kind: 'enter', row, day, stage: 'permitFiled' });
  markReady(x, row, PERMIT_FILED, day);
  enterStage(x.w, row, PERMIT_FILED, day, 0, x.frame);
  pointAt(x, master, q.phaseNext[master] + 1);
  return row;
}

/**
 * Follows `row` to the end of the month whose last day is `lastDay` (rule 14): its stage ends and
 * entries, and for a master its phase filings, each phase row followed in turn. `put(row)` is
 * called for every row touched that is still due after the month.
 */
export function followProject(
  x: Sys3,
  row: number,
  lastDay: Day,
  put: (row: number) => void
): void {
  const p = x.w.projects;
  while (p.endKind[row] === END_ALIVE && p.leave[row] <= lastDay && !waitsForMoney(x.w, row)) {
    leaveStage(x, row);
  }
  while (p.phaseNext[row] > 0 && p.phaseDay[row] <= lastDay) {
    const phase = filePhase(x, row);
    followProject(x, phase, lastDay, put);
  }
  put(row);
}

/** True for an affordable row alive at permitIssued: it waits for money, draws no time and is never due. */
export function waitsForMoney(w: World, row: number): boolean {
  const p = w.projects;
  return p.fin[row] !== FIN_NONE && p.endKind[row] === END_ALIVE && p.stage[row] === PERMIT_ISSUED;
}

/**
 * The model month in which `row` is next due, or 0 when nothing is left for it (a row waiting for
 * money is never due: only `release` moves it).
 */
export function dueMonthOf(w: World, asOf: Day, row: number): number {
  const p = w.projects;
  if (waitsForMoney(w, row)) return 0;
  if (p.endKind[row] === END_ALIVE) return monthOfDay(asOf, p.leave[row]);
  if (p.phaseNext[row] > 0) return monthOfDay(asOf, p.phaseDay[row]);
  return 0;
}

/** The stage at which a row on `pathway` holds its land-use approvals: entitled, or permitFiled on permitOnly. */
export function readyStageOf(pathway: Pathway): number {
  return pathway === 'permitOnly' ? PERMIT_FILED : ENTITLED;
}

/**
 * After an 'enter' of `stage` on `day`: an affordable row (`fin` not `FIN_NONE`) not yet ready, at
 * or past its pathway's ready stage, becomes ready and 'ready' is sent (E1).
 */
export function markReady(x: Sys3, row: number, stage: number, day: Day): void {
  const p = x.w.projects;
  if (p.fin[row] === FIN_NONE || p.ready[row] !== NO_DAY) return;
  if (stage < readyStageOf(PATHWAYS[p.pathway[row]])) return;
  p.ready[row] = day;
  x.out.event({ kind: 'ready', row, day });
}

/** One stage ending on the row's `leave` day: exit, or entry into the next stage. */
function leaveStage(x: Sys3, row: number): void {
  const p = x.w.projects;
  const day = p.leave[row];
  const s = p.stage[row];
  if (p.outcome[row] !== 0) {
    endRow(x, row, END_EXIT, day, s);
    return;
  }
  let n = NEXT[p.pathway[row] * S + s];
  // Past the last stage: today's `nextStage` throws.
  if (n < 0) n = SI[nextStage(PATHWAYS[p.pathway[row]], STAGE_ORDER[s])];
  const stop = p.stopAt[row];
  if (n >= stop) {
    if (n === stop) {
      p.entered[row * S + n] = day;
      x.out.event({ kind: 'enter', row, day, stage: STAGE_ORDER[n] });
      markReady(x, row, n, day);
    }
    p.stage[row] = n;
    endRow(x, row, END_ENTITLED, day, n);
    planPhases(x, row);
    return;
  }
  enterNext(x, row, n, day, s === PRE_APPLICATION);
}

/** Enters construction on `day`: the entry, 'enter', the held lots demolished, the stage drawn. */
export function enterConstruction(x: Sys3, row: number, day: Day): void {
  enterNext(x, row, CONSTRUCTION, day, false);
}

/**
 * Enters stage `n` of the row on `day` (leaving a stage, or released into construction): the
 * entry, `'enter'`, readiness, the held lots demolished on construction, the end on complete, the
 * filing day when `fromPre` (it leaves preApplication), the revision, the stage drawn.
 */
function enterNext(x: Sys3, row: number, n: number, day: Day, fromPre: boolean): void {
  const p = x.w.projects;
  p.entered[row * S + n] = day;
  x.out.event({ kind: 'enter', row, day, stage: STAGE_ORDER[n] });
  markReady(x, row, n, day);
  if (n === CONSTRUCTION) demolish(x.w, heldLots(x.w, x.rs, row), x.statics.asOf);
  if (n === COMPLETE) {
    p.stage[row] = n;
    endRow(x, row, END_COMPLETE, day, n);
    return;
  }
  if (fromPre && p.filed[row] === NO_DAY) p.filed[row] = day;
  if (reviseOnEntry(x.w, row, n, day, x.frame)) {
    const last = p.revLast[row];
    const st = p.revStories[last];
    x.out.event({
      kind: 'revise',
      row,
      day,
      units: p.revUnits[last],
      stories: Number.isNaN(st) ? null : st
    });
  }
  enterStage(x.w, row, n, day, 0, x.frame);
}
