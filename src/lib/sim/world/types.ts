import type { Dollars, Stage } from '$lib/timelapse/types';
import type { Day } from '$lib/timelapse/time';
import type { CarColumns } from './cars/columns';
import type { PolicyFrame, PolicyTimeline, ZoningView } from './policy/frame';
import type { Statics } from './statics';

/** The kinds a ledger event's `kind` takes. */
export type LedgerEventKind = 'in' | 'commit' | 'release' | 'spend' | 'repay' | 'loss';

/** F10: one event per programme of a project, in day order; `programme` is null on `in`. */
export type LedgerEvent = {
  day: Day;
  pool: string;
  programme: string | null;
  kind: LedgerEventKind;
  dollars: Dollars;
};

/** The code constants of the columns (spec S1). */
export const NO_DAY = -0x80000000;
export const ORIGIN_PIPELINE = 0;
export const ORIGIN_PHASE = 1;
export const ORIGIN_MASTER = 2;
export const ORIGIN_SIM = 3;
export const LOT_HELD = 0;
export const LOT_FREE = 1;
export const LOT_LIVE = 2;
export const LOT_DONE = 3;
export const END_ALIVE = 0;
export const END_COMPLETE = 1;
export const END_EXIT = 2;
export const END_ENTITLED = 3;
export const RULE_NONE = 0;
export const RULE_PIPELINE = 1;
export const RULE_SIM = 2;
export const NO_STOP = 255;
/** `btype` of a row with no option (recorded rows, masters and phases). */
export const NO_BTYPE = 255;

export const BACKING_NONE = 0;
export const BACKING_CITY = 1;
export const BACKING_OWN = 2;
/** Money states of an affordable row, ascending. */
export const FIN_NONE = 0; // a market row
export const FIN_SEEKING = 1; // not yet committed or awarded
export const FIN_COMMITTED = 2; // the City's gap is committed
export const FIN_AWARDED = 3; // it holds its bond and credit award
export const FIN_BUILDING = 4; // it has entered construction

export type Column =
  Int32Array | Uint32Array | Uint16Array | Uint8Array | Float64Array | number[] | string[];

export interface PoolColumns {
  n: number;
  [column: string]: Column | number;
}

/**
 * One row per lot that has left its starting state (S1, rule 4). Rows are appended and never move;
 * `rowOf` finds a lot's row.
 */
export interface LotColumns {
  n: number;
  /** Statics row. */
  lot: Int32Array;
  /** By lot (not by row): its row + 1, 0 when it has none. Lots past its length have none. */
  rowOf: Int32Array;
  /** `LOT_*`. */
  state: Uint8Array;
  /** Attempt. */
  k: Int32Array;
  /** Day it became free. */
  r: Int32Array;
  holders: Int32Array;
  /** Latest holder exit; the dataset date when none. */
  lastExit: Int32Array;
  blocked: Uint8Array;
  demolished: Uint8Array;
  /** Live simulated row, -1 when none. */
  project: Int32Array;
}

/** One row per project, master and phase; a row never moves (S7). */
export interface ProjectColumns {
  n: number;
  origin: Uint8Array;
  /** `statics.projects` index, or the lot for a simulated row. */
  src: Int32Array;
  /** Phase index (1-based), or attempt k. */
  sub: Int32Array;
  stream: Uint32Array;
  /** `PATHWAYS` index. */
  pathway: Uint8Array;
  isNew: Uint8Array;
  /** Filing day; `NO_DAY` = not yet. */
  filed: Int32Array;
  certain: Uint8Array;
  rule: Uint8Array;
  /** `STAGE_ORDER` index. */
  stage: Uint8Array;
  stopAt: Uint8Array;
  /** 0 advance, 1 + `EXIT_ORDER` index. */
  outcome: Uint8Array;
  length: Float64Array;
  used: Float64Array;
  anchor: Int32Array;
  speed: Float64Array;
  leave: Int32Array;
  endKind: Uint8Array;
  endDay: Int32Array;
  endStage: Uint8Array;
  /** 7 per row, `NO_DAY` when not entered. */
  entered: Int32Array;
  units: Int32Array;
  /** NaN = null. */
  stories: Float64Array;
  existing: Int32Array;
  yieldCap: Int32Array;
  envelope: Int32Array;
  /**
   * A simulated row's option: its index in the lot's row of the option table, the latest one (a
   * revision moves it; the revision table keeps only units and stories).
   */
  level: Uint16Array;
  /** The option's construction type (a code into `BUILDING_TYPES`); `NO_BTYPE` for none. */
  btype: Uint8Array;
  /** The unit cap the option's homes were clipped by at the start; `NULL_CAP` for none. */
  optCap: Uint16Array;
  /** The envelope stories the start's options were allowed up to. */
  env: Int32Array;
  /** The most homes among the options the start allowed (after the cap). */
  top: Int32Array;
  /** `BonusEnvelope.base` on a bonus start; 0 on any other row. */
  bonusBase: Int32Array;
  /** The in-limit option's homes after the lot's cap on a bonus start; 0 on any other row. */
  withinUnits: Int32Array;
  /** The in-limit option's stories on a bonus start; 0 on any other row. */
  withinStories: Uint8Array;
  /** The lot's story limit at the start on a bonus start (`env` holds the envelope's); 0 else. */
  limitStories: Int32Array;
  /** 0 = none. */
  phaseNext: Int32Array;
  phaseDay: Int32Array;
  /** 0 market, 1 affordable. */
  kind: Uint8Array;
  funded: Uint8Array;
  applied: Int32Array;
  granted: Float64Array;
  lent: Float64Array;
  guaranteed: Float64Array;
  /** Ids joined with ','. */
  programmes: string[];
  backing: Uint8Array;
  fin: Uint8Array;
  /** The day it first held its land-use approvals; NO_DAY before. */
  ready: Int32Array;
  /** The day of its bond and credit award; NO_DAY before. */
  awarded: Int32Array;
  /** The earliest day it may enter construction once awarded; NO_DAY before. */
  closing: Int32Array;
  /** Bond and credit rounds applied to and lost. */
  lost: Uint8Array;
  /** City dollars committed to it and not yet spent. */
  held: Float64Array;
  /** City dollars already paid to it: its site and its predevelopment loan. */
  paid: Float64Array;
  /** The day the City committed its gap; NO_DAY before, and on a row the City never commits. */
  committedOn: Int32Array;
  revLast: Int32Array;
  /** Rows used in the revision side table (like `n`). */
  revN: number;
  revDay: Int32Array;
  revUnits: Int32Array;
  revStories: Float64Array;
  /** A simulated row's option at the revision (`level` then); 0 on any other row. */
  revLevel: Uint16Array;
  revPrev: Int32Array;
}

/** What a `MoneySteps` entry records (S1). */
export const STEP_LOADED = 0;
export const STEP_ROUND = 1;
export const STEP_COMMITTED = 2;
export const STEP_AWARD = 3;

/** The dated money steps of affordable rows, in the order they happened. */
export interface MoneySteps {
  n: number;
  row: Int32Array;
  day: Int32Array;
  what: Uint8Array;
  /** The round's pool id on a STEP_ROUND entry; '' on every other. */
  pool: string[];
  /** 1 on a STEP_ROUND entry of an application that won; 0 on every other. */
  won: Uint8Array;
  /** The row's `programmes` and `lost` columns just after the step. */
  programmes: string[];
  lost: Uint8Array;
}

/** The whole state of one run between steps; `structuredClone(world)` is a full copy (S1). */
export interface World {
  month: number;
  frame: number;
  lots: LotColumns;
  projects: ProjectColumns;
  pools: PoolColumns;
  /**
   * One `STEP_LOADED` entry per affordable row loaded at the dataset date, then one per
   * `'round'`, `'committed'` and `'award'` event, written as the event is sent. No rule reads it.
   */
  steps: MoneySteps;
  /** The car population (`world/cars`), present when a car system is plugged in. */
  cars?: CarColumns;
}

/** What a step reports (S7). */
export type WorldEvent =
  | { kind: 'start'; row: number; day: Day }
  | { kind: 'enter'; row: number; day: Day; stage: Stage }
  | { kind: 'revise'; row: number; day: Day; units: number; stories: number | null }
  | { kind: 'end'; row: number; day: Day; how: 'complete' | 'exit' | 'entitled' }
  | { kind: 'phaseFiled'; row: number; day: Day; phase: number }
  | { kind: 'award'; row: number; day: Day }
  | { kind: 'ready'; row: number; day: Day }
  | { kind: 'round'; row: number; day: Day; pool: string; won: boolean }
  | { kind: 'committed'; row: number; day: Day; dollars: number };

export interface StepSink {
  event(e: WorldEvent): void;
  ledger?(e: LedgerEvent): void;
}

/** What is due in which model month (S11). An entity is a lot (its row) or a project (`-1 - row`). */
export interface Due {
  take(month: number): Int32Array;
  put(entity: number, month: number): void;
  drop(entity: number): void;
}

/** A start the money side decides. */
export interface AffordableStart {
  backing: typeof BACKING_CITY | typeof BACKING_OWN;
  view: ZoningView;
  /** The option started: its index in the lot's row of the option table. */
  f: number;
  units: number;
  stories: number;
}

/** What a hook is handed during a step (S12). `frame` is `timeline.frameAt(month)`. */
export interface StepCtx {
  world: World;
  /**
   * The due list. Inside a step only the core takes from it (`take` throws), and once the month
   * has been taken (system 3 on) nothing can be put in it or in an earlier month (`put` throws).
   * Putting a free lot at a month no later than the one it is due in is safe: when that month is
   * taken the core plans the lot again.
   */
  due: Due;
  statics: Statics;
  timeline: PolicyTimeline;
  frame: PolicyFrame;
  month: number;
  seed: number;
  out: StepSink;
  firstDay: Day;
  lastDay: Day;
  /** Begins an affordable project on `lot` on `day` and returns its row. */
  startAffordable(lot: number, day: Day, start: AffordableStart): number;
  /** Lets a waiting affordable row enter construction on `day`. */
  release(row: number, day: Day): void;
}

/** The money system's hook; see `withMoney` in `world.ts`. */
export interface MoneySystem {
  /** At the end of createWorld, with frameAt(1) and createWorld's sink: sets the pools and the recorded commitments. */
  create(world: World, statics: Statics, frame: PolicyFrame, out: StepSink): void;
  /** System 2: the month's arrivals to balance pools. */
  moneyIn(ctx: StepCtx): void;
  /** Just after it is sent, each event of an affordable row. */
  onProjectEvent(ctx: StepCtx, e: WorldEvent): void;
  /** System 5, every month. */
  month(ctx: StepCtx): void;
}

/**
 * The hook the car system plugs into `world-core` beside money (`withMoney(money, cars)`). It
 * observes housing: nothing it does changes a start, an event or the due list.
 */
export interface CarSystem {
  /** At the end of `createWorld`, after money's `create`: sets `world.cars`. */
  create(world: World, statics: Statics): void;
  /**
   * Every event a step sends, from every system (hook-started chains included), just after it
   * is sent; it only buffers. Events of `createWorld` are not passed.
   */
  onEvent(world: World, statics: Statics, e: WorldEvent): void;
  /** Between systems 3 and 4, every month, whether or not the frame has `finance`. */
  step(ctx: StepCtx): void;
  /** The timeline the world steps and plans under; changes nothing. */
  timelineOf(world: World, statics: Statics, timeline: PolicyTimeline): PolicyTimeline;
}
