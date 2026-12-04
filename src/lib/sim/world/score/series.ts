// One world's calendar-month series from its events (world-score rules 1, 3 and 5). Each event
// files the deltas `shownSeries` files for the same schedule part, so the
// prefix sums equal `shownSeries` month for month. The series keeps every per-row fact that
// changes in its own state, because `createWorld` sends events before the world exists.
import { TIER_FIELDS, tiersOf, type TierCtx } from '$lib/sim/world/score/finance';
import type { Day } from '$lib/timelapse/time';
import { STAGE_ORDER, type Stage, type TierUnits } from '$lib/timelapse/types';
import { monthLastDay, monthOfDay } from '../months';
import { tierScheduleAt } from '../read';
import type { Statics } from '../statics';
import * as core from '../types';
import type { World, WorldEvent } from '../types';
import { finalTable, horizonOf, tierTableFor } from './statics';
import type { CarSnapshot } from '../cars/columns';
import type { CarRow, MonthRow, ScoreStatics, WorldSeries, WorldSeriesData } from './types';

type Live = Exclude<Stage, 'complete'>;

// Imported constants read once: a bound import can be a getter per read (Vite's SSR modules).
const NO_DAY = core.NO_DAY;
const ORIGIN_MASTER = core.ORIGIN_MASTER;
const ORIGIN_SIM = core.ORIGIN_SIM;
const FIN_NONE = core.FIN_NONE;
const BACKING_CITY = core.BACKING_CITY;
const TIER_KEYS = TIER_FIELDS;

/** `WorldSeriesData.money` bits: an affordable row, City-backed, in `WAITING`, in `CITY_PIPELINE`. */
const AFFORDABLE = 1;
const CITY = 2;
const IN_WAITING = 4;
const IN_PIPELINE = 8;

/** The stages a project can be in progress at, in `STAGE_ORDER` (score.ts `LIVE`). */
const LIVE = STAGE_ORDER.filter((s): s is Live => s !== 'complete');
const NL = LIVE.length;
const ENTITLED = LIVE.indexOf('entitled');
/** `LIVE.indexOf(stage)`, -1 for `'complete'`, by key. */
const LIVE_INDEX = Object.fromEntries(
  STAGE_ORDER.map((s) => [s, LIVE.indexOf(s as Live)])
) as Record<Stage, number>;
const CONSTRUCTION = LIVE.indexOf('construction');

/** Per-month fields of `WorldSeriesData.delta` and `.sum`; the `inProgress` stages follow. */
const PIPELINE = 0;
const FRESH = 1;
const ENTITLED_NEW = 2;
const EXITED = 3;
const STAGE0 = 4;
/**
 * Money extras (rule 2): homes completed by funded projects with a closing day; homes of
 * affordable rows ready with no award, out of construction (`waiting`); homes of City-backed
 * affordable rows started and not yet in construction (`pipeline`).
 */
const FUNDED = STAGE0 + NL;
const WAITING = FUNDED + 1;
const CITY_PIPELINE = WAITING + 1;
/** Homes by income tier (rule 2), `TIER_FIELDS` in order. */
const TIER0 = CITY_PIPELINE + 1;
const TIER_AM = TIER0 + TIER_FIELDS.indexOf('aboveModerate');
/** Fields per month. */
export const SERIES_FIELDS = TIER0 + TIER_FIELDS.length;
/** `WorldSeriesData.version` of this layout. */
const VERSION = 7;

/** No row state yet (no `'start'` seen). */
const UNKNOWN = -2;
/** Started, in no LIVE stage. */
const NONE = -1;
/**
 * `award` of a funded row that completed before its `'award'` arrived (the money system sends it after
 * the chain `startAffordable` began, so a project that passes every stage in its award step completes
 * first): its tiers are filed by the definitions of its completion's model month until the award
 * day is known.
 */
const AWAITING = NO_DAY + 1;
/** `award` of such a row still without its `'award'` when its step was stepped (`unawarded`). */
const UNAWARDED = NO_DAY + 2;
const FIRST_CAPACITY = 64;
/**
 * More deltas than one event files (a completion: its span, net, funded and five tiers; an award
 * after its completion: five tiers out and five in).
 */
const MAX_DELTAS = 16;

function emptyData(s: ScoreStatics): WorldSeriesData {
  const n = s.lastIndex + 1;
  return {
    version: VERSION,
    stepped: 0,
    final: -1,
    summed: -1,
    rows: 0,
    unawarded: 0,
    stage: new Int8Array(0),
    since: new Int32Array(0),
    units: new Int32Array(0),
    entitled: new Int32Array(0),
    pending: new Int32Array(0),
    filed: new Int32Array(0),
    award: new Int32Array(0),
    money: new Uint8Array(0),
    done: new Int32Array(0),
    delta: new Int32Array(SERIES_FIELDS * n),
    sum: new Int32Array(SERIES_FIELDS * n),
    roundPools: [],
    roundCounts: new Int32Array(0),
    carRows: new Float64Array(0),
    carZones: new Float32Array(0),
    carZoneCount: 0
  };
}

type RowColumn =
  'stage' | 'since' | 'units' | 'entitled' | 'pending' | 'filed' | 'award' | 'money' | 'done';
const ROW_COLUMNS: RowColumn[] = [
  'stage',
  'since',
  'units',
  'entitled',
  'pending',
  'filed',
  'award',
  'money',
  'done'
];

/** A copy of saved data that shares no array with it. */
function copyData(from: WorldSeriesData): WorldSeriesData {
  return {
    ...from,
    stage: from.stage.slice(),
    since: from.since.slice(),
    units: from.units.slice(),
    entitled: from.entitled.slice(),
    pending: from.pending.slice(),
    filed: from.filed.slice(),
    award: from.award.slice(),
    money: from.money.slice(),
    done: from.done.slice(),
    delta: from.delta.slice(),
    sum: from.sum.slice(),
    roundPools: from.roundPools.slice(),
    roundCounts: from.roundCounts.slice(),
    carRows: from.carRows.slice(),
    carZones: from.carZones.slice()
  };
}

/** Grows the per-row columns to hold row `row`; new rows are `UNKNOWN`. */
function ensureRow(d: WorldSeriesData, row: number): void {
  const cap = d.stage.length;
  if (row < cap) return;
  let next = Math.max(FIRST_CAPACITY, cap * 2);
  while (next <= row) next *= 2;
  for (const name of ROW_COLUMNS) {
    const a = d[name];
    const grown = new (a.constructor as new (n: number) => typeof a)(next);
    grown.set(a as never);
    d[name] = grown as never;
  }
  d.stage.fill(UNKNOWN, cap);
}

/** The units of a row's first revision: `revPrev` walked from `revLast` to the root. */
function firstUnits(w: World, row: number): number {
  const p = w.projects;
  let at = p.revLast[row];
  if (at < 0) throw new Error(`world-score: row ${row} started without a revision`);
  while (p.revPrev[at] >= 0) at = p.revPrev[at];
  return p.revUnits[at];
}

function phaseUnits(statics: Statics, w: World, row: number): number[] {
  return (statics.projects[w.projects.src[row]].phases ?? []).map((ph) => ph.units);
}

/** Cumulative funded homes, waiting, pipeline, rounds and tiers; `WorldSeries` has no channel (Q5). */
export interface Extras {
  /**
   * Cumulative homes completed by funded projects with a closing day, by final calendar month
   * `from..through` (rule 2).
   */
  homes(from: number, through: number): { funded: number }[];
  /** Cumulative homes by income tier, final months `from..through`; throws without finance. */
  tiers(from: number, through: number): TierUnits[];
  /**
   * Homes waiting for money at the end of final calendar months `from..through`: affordable rows
   * ready with no award, never one in or past construction (ruling money-results-3).
   * `world` is not read: kept for scripts/record-check.ts:338, a file of `checks`.
   */
  waiting(world: World, from: number, through: number): number[];
  /**
   * Homes of City-backed affordable rows started and not yet in construction, at the end of final
   * calendar months `from..through`.
   */
  pipeline(from: number, through: number): number[];
  /** Per round pool that had a 'round' event, counts by calendar month (not running totals). */
  rounds(
    from: number,
    through: number
  ): Record<string, { applications: number[]; awards: number[] }>;
  /**
   * Funded rows that completed and whose step was stepped without their `'award'` (a feed bug):
   * their tiers stay filed by their completion month's programme definitions.
   */
  unawarded(): number;
  /** The cars of calendar months `from..through` (final months); null when none were fed. */
  cars(from: number, through: number): CarRow[] | null;
}

const EXTRAS = new WeakMap<WorldSeries, Extras>();

/** The extras of a series from `createWorldSeries`; for sibling files only, not `index.ts`. */
export function extrasOf(series: WorldSeries): Extras {
  const x = EXTRAS.get(series);
  if (x === undefined) throw new Error('world-score: not a series of createWorldSeries');
  return x;
}

/** The cars of a series' calendar months `from..through`; null for a series without any. */
export function carRowsOf(series: WorldSeries, from: number, through: number): CarRow[] | null {
  return EXTRAS.get(series)?.cars(from, through) ?? null;
}

const describeEvent = (e: WorldEvent): string =>
  `'${e.kind}'${e.kind === 'end' ? ` '${e.how}'` : e.kind === 'enter' ? ` '${e.stage}'` : ''}` +
  ` on day ${e.day}`;

interface Tables {
  /** The horizon. */
  H: Day;
  /** The first day of calendar month 0. */
  m0: Day;
  /** `monthIndexer(s.months, H)`'s table: `[day - m0]` is the calendar month of `day`. */
  monthTable: Uint16Array;
  /** `finalTable(s)`. */
  table: Int32Array;
}

/** One set of tables per statics, shared by all its series (one copy stays in cache). */
// Keyed by the statics object, like TIER_TABLES: a statics object must not be mutated after its
// first series is created, or the cached tables go stale.
const TABLES = new WeakMap<ScoreStatics, Tables>();

function tablesOf(s: ScoreStatics): Tables {
  let t = TABLES.get(s);
  if (t === undefined) {
    const H = horizonOf(s);
    const m0 = s.months[0];
    const monthTable = new Uint16Array(H - m0 + 1);
    for (let i = 0; i < s.months.length; i++) {
      const to = i + 1 < s.months.length ? s.months[i + 1] : H + 1;
      monthTable.fill(i, s.months[i] - m0, to - m0);
    }
    t = { H, m0, monthTable, table: finalTable(s) };
    TABLES.set(s, t);
  }
  return t;
}

/** A checked copy of saved data. */
function restored(s: ScoreStatics, from: WorldSeriesData): WorldSeriesData {
  if (from.version !== VERSION)
    throw new Error(`world-score: saved series version ${from.version}`);
  if (from.delta.length !== SERIES_FIELDS * (s.lastIndex + 1)) {
    throw new Error('world-score: saved series does not match these statics');
  }
  const cz = from.carZoneCount;
  const rowsOk =
    from.carRows.length === 0 ? cz === 0 : from.carRows.length === 4 * (s.lastIndex + 1);
  if (
    !rowsOk ||
    from.carZones.length !== (from.carRows.length === 0 ? 0 : cz * (s.lastIndex + 1))
  ) {
    throw new Error('world-score: saved series cars do not match these statics');
  }
  const roundsOk =
    Array.isArray(from.roundPools) &&
    from.roundCounts.length === from.roundPools.length * 2 * (s.lastIndex + 1);
  if (!roundsOk || from.money.length !== from.stage.length) {
    throw new Error('world-score: saved series money does not match these statics');
  }
  return copyData(from);
}

/**
 * One world's series. `from` restores a saved state (copied, never shared); without it the series
 * starts empty at model month 0.
 */
export function createWorldSeries(s: ScoreStatics, from?: WorldSeriesData): WorldSeries {
  const d = from === undefined ? emptyData(s) : restored(s, from);
  const tierTable = tierTableFor(s);
  const { H, m0, monthTable, table } = tablesOf(s);
  const asOf = s.asOf;
  const last = s.lastIndex;
  /** The event being filed, for the guard's message. */
  let current: WorldEvent | null = null;
  /**
   * The event's deltas (`n` of them), applied once all of them are checked, so an event that throws
   * files nothing (its per-row state may still have moved; a series that threw is not used again).
   */
  const at = new Int32Array(MAX_DELTAS);
  const by = new Int32Array(MAX_DELTAS);
  let n = 0;
  /** Rows set `AWAITING` since the last `stepped` (a restore finds them again). */
  const awaiting: number[] = [];
  for (let row = 0; row < d.rows; row++) if (d.award[row] === AWAITING) awaiting.push(row);

  /** The calendar month of `day`, a day no later than the horizon. */
  // Callers must check `day <= H` first: no bounds check here (hot path).
  const monthOf = (day: Day): number => (day < m0 ? 0 : monthTable[day - m0]);

  /** Adds `v` to field `f` of calendar month `i`; a final month throws. */
  function bump(f: number, i: number, v: number): void {
    if (i <= d.final) {
      const e = current;
      throw new Error(
        `world-score: row ${e ? e.row : '?'} event ${e ? describeEvent(e) : '?'} files into ` +
          `month ${i}, final through ${d.final}`
      );
    }
    if (n === MAX_DELTAS) throw new Error('world-score: an event files too many deltas');
    at[n] = i * SERIES_FIELDS + f;
    by[n++] = v;
  }

  /** A dated delta: nothing after the horizon. */
  function on(f: number, day: Day, v: number): void {
    if (day <= H) bump(f, monthOf(day), v);
  }

  /** Opens stage `st` at `a` with `u` (`addSpan`'s +). */
  function open(st: number, a: Day, u: number): void {
    if (a <= H) bump(STAGE0 + st, monthOf(a), u);
  }

  /** Closes stage `st`, opened at `a`, at `b` with `u` (`addSpan`'s −, or undoes the open). */
  function close(st: number, a: Day, b: Day, u: number): void {
    if (a < b) {
      if (b <= H) bump(STAGE0 + st, monthOf(b), -u);
    } else if (a <= H) bump(STAGE0 + st, monthOf(a), -u);
  }

  /** Ends the row's open span at `day`, if any, with `u`. */
  function closeRow(row: number, day: Day, u: number): void {
    const st = d.stage[row];
    if (st >= 0) close(st, d.since[row], day, u);
  }

  /** Moves `u` from the row's open span into stage `st` from `day`. */
  function move(row: number, st: number, day: Day, u: number): void {
    closeRow(row, day, u);
    d.stage[row] = st;
    d.since[row] = day;
    open(st, day, u);
  }

  function known(row: number): void {
    if (row >= d.stage.length || d.stage[row] === UNKNOWN) {
      throw new Error(`world-score: row ${row} has no 'start' before ${describeEvent(current!)}`);
    }
  }

  /** The programme definitions in force in the model month of `day` (design 3.4). */
  function ctxOn(row: number, day: Day): TierCtx {
    const ctx = tierTable!.byMonth[Math.max(1, monthOfDay(asOf, day))];
    if (!ctx) throw new Error(`world-score: row ${row} awarded on day ${day} without finance`);
    return ctx;
  }

  /**
   * The programme definitions a completed row's tiers are filed by: the base ones for a market
   * row, a funded row's those in force in the month of its award (the dataset date's for one
   * awarded before it), or, while its award is still to come (`AWAITING`, `UNAWARDED`), in the
   * month of its completion `done`. An affordable row with no award (one loaded in construction
   * with none on record) takes the dataset date's (ruling closing-34).
   */
  function ctxOf(row: number, w: World, done: Day): TierCtx {
    if (w.projects.funded[row] !== 1) {
      if (w.projects.kind[row] !== 1) return tierTable!.base;
      return tierTable!.byMonth[1] ?? tierTable!.base;
    }
    const award = d.award[row];
    return ctxOn(row, award === AWAITING || award === UNAWARDED ? done : award);
  }

  /**
   * A completed row's homes by income tier at its completion day `day` (rule 2, `tierSeries`):
   * `tiersOf` of its schedule on that day under `ctx`, times `sign`, in the completion's month.
   */
  function fileTiers(
    row: number,
    day: Day,
    ctx: TierCtx,
    sign: number,
    w: World,
    statics: Statics
  ): void {
    const sc = tierScheduleAt(w, statics, row, day);
    const revs = sc?.revisions;
    if (!sc || revs![revs!.length - 1].units !== d.units[row]) {
      throw new Error(`world-score: row ${row}'s schedule on day ${day} is not the one filed`);
    }
    const t = tiersOf(sc, ctx);
    const i = monthOf(day);
    for (let k = 0; k < TIER_KEYS.length; k++) bump(TIER0 + k, i, sign * t[TIER_KEYS[k]]);
  }

  function addMasterEvent(e: WorldEvent, w: World, statics: Statics): void {
    const row = e.row;
    switch (e.kind) {
      case 'enter': {
        const st = LIVE.indexOf(e.stage as Live);
        if (st < 0 || st > ENTITLED) {
          throw new Error(`world-score: master ${row} enters '${e.stage}'`);
        }
        move(row, st, e.day, d.pending[row]);
        return;
      }
      case 'end':
        if (e.how === 'entitled') {
          if (d.stage[row] !== ENTITLED) move(row, ENTITLED, e.day, d.pending[row]);
        } else if (e.how === 'exit') {
          closeRow(row, e.day, d.pending[row]);
          d.stage[row] = NONE;
          if (e.day > asOf) {
            let total = 0;
            for (const u of phaseUnits(statics, w, row)) total += u;
            on(EXITED, e.day, total);
          }
        } else throw new Error(`world-score: master ${row} completes`);
        return;
      case 'phaseFiled': {
        const u = phaseUnits(statics, w, row)[e.phase - 1];
        if (u === undefined) throw new Error(`world-score: master ${row} has no phase ${e.phase}`);
        if (e.phase > 31) throw new Error(`world-score: master ${row} has phase ${e.phase}`);
        const bit = 1 << (e.phase - 1);
        if (d.filed[row] & bit) {
          throw new Error(`world-score: master ${row} phase ${e.phase} filed twice`);
        }
        d.filed[row] |= bit;
        const st = d.stage[row];
        if (st >= 0) close(st, d.since[row], e.day, u);
        d.pending[row] -= u;
        return;
      }
      case 'revise':
        // A master's phases keep their own units (`addMaster` reads `phaseUnits` only).
        return;
      default:
        throw new Error(`world-score: master ${row} gets ${describeEvent(e)}`);
    }
  }

  function add(e: WorldEvent, w: World, statics: Statics): void {
    n = 0;
    fileEvent(e, w, statics);
    const delta = d.delta;
    for (let k = 0; k < n; k++) delta[at[k]] += by[k];
  }

  type Of<K extends WorldEvent['kind']> = Extract<WorldEvent, { kind: K }>;

  // One function per kind, each reading its own event's fields: a field read shared by every
  // kind sees every event shape and is a slow (megamorphic) load; `kind` is read once.
  function fileEvent(e: WorldEvent, w: World, statics: Statics): void {
    current = e;
    switch (e.kind) {
      case 'enter':
        return fileEnter(e, w, statics);
      case 'end':
        return fileEnd(e, w, statics);
      case 'revise':
        return fileRevise(e, w, statics);
      case 'start':
        return fileStart(e, w, statics);
      case 'award':
        return fileAward(e, w, statics);
      case 'ready':
        return fileReady(e);
      case 'round':
        return fileRound(e);
      case 'committed':
        return known(e.row);
      default:
        return fileOther(e, w, statics);
    }
  }

  function fileAward(e: Of<'award'>, w: World, statics: Statics): void {
    const row = e.row;
    known(row);
    const was = d.award[row];
    if (was === NO_DAY) {
      d.award[row] = e.day;
      leave(row, IN_WAITING, WAITING, e.day);
      return;
    }
    if (was !== AWAITING && was !== UNAWARDED) {
      throw new Error(`world-score: row ${row} awarded twice`);
    }
    // Completed first: its tiers went in by its completion month's definitions. Within one step
    // the award month is the completion's, so this re-files only for an award of a later step.
    const done = d.done[row];
    const day = e.day;
    d.award[row] = day;
    if (tierTable === null || done > H) return;
    const filed = ctxOn(row, done);
    const ctx = ctxOn(row, day);
    if (ctx === filed) return;
    fileTiers(row, done, filed, -1, w, statics);
    fileTiers(row, done, ctx, 1, w, statics);
  }

  /** Takes the row out of field `f` on `day` when it holds `bit`, and clears the bit. */
  function leave(row: number, bit: number, f: number, day: Day): void {
    const m = d.money[row];
    if ((m & bit) === 0) return;
    d.money[row] = m & ~bit;
    on(f, day, -d.units[row]);
  }

  function fileReady(e: Of<'ready'>): void {
    const row = e.row;
    known(row);
    const m = d.money[row];
    if ((m & AFFORDABLE) === 0 || (m & IN_WAITING) !== 0 || d.award[row] !== NO_DAY) return;
    // Ruling money-results-3: a row in or past construction is never waiting. A loaded row's
    // 'enter' events come before its 'ready', so `stage` is its loaded one; a row that completed
    // or exited has stage NONE and `done` or no 'ready' after its end.
    const st = d.stage[row];
    if (st >= CONSTRUCTION || d.done[row] !== NO_DAY) return;
    d.money[row] = m | IN_WAITING;
    on(WAITING, e.day, d.units[row]);
  }

  function fileRound(e: Of<'round'>): void {
    known(e.row);
    const day = e.day;
    if (day > H) return;
    const i = monthOf(day);
    if (i <= d.final) {
      throw new Error(
        `world-score: row ${e.row} event ${describeEvent(e)} files into month ${i}, ` +
          `final through ${d.final}`
      );
    }
    const block = 2 * (last + 1);
    let k = d.roundPools.indexOf(e.pool);
    if (k < 0) {
      k = d.roundPools.length;
      const grown = new Int32Array(d.roundCounts.length + block);
      grown.set(d.roundCounts);
      d.roundCounts = grown;
      d.roundPools.push(e.pool);
    }
    const at = k * block + i;
    d.roundCounts[at]++;
    if (e.won) d.roundCounts[at + last + 1]++;
  }

  function fileStart(e: Of<'start'>, w: World, statics: Statics): void {
    const row = e.row;
    ensureRow(d, row);
    if (row >= d.rows) d.rows = row + 1;
    d.stage[row] = NONE;
    d.since[row] = NO_DAY;
    d.entitled[row] = NO_DAY;
    d.filed[row] = 0;
    d.award[row] = NO_DAY;
    d.money[row] = 0;
    d.done[row] = NO_DAY;
    const p = w.projects;
    if (p.origin[row] === ORIGIN_MASTER) {
      let total = 0;
      for (const u of phaseUnits(statics, w, row)) total += u;
      d.pending[row] = total;
      d.units[row] = 0;
      return;
    }
    const units = firstUnits(w, row);
    d.units[row] = units;
    // Set before the 'start' on every affordable start and never changed (`fin` never returns
    // to FIN_NONE, `backing` is fixed), so the final world reads the same as the live one.
    if (p.fin[row] === FIN_NONE) return;
    // A recorded award (set at load, at or before the dataset date): no 'award' comes for it.
    const awarded = p.awarded[row];
    if (awarded !== NO_DAY && awarded <= asOf) d.award[row] = awarded;
    if (p.backing[row] === BACKING_CITY) {
      d.money[row] = AFFORDABLE | CITY | IN_PIPELINE;
      on(CITY_PIPELINE, e.day, units);
    } else d.money[row] = AFFORDABLE;
  }

  /** Any other kind: a master's (`'phaseFiled'`), else an error. */
  function fileOther(e: WorldEvent, w: World, statics: Statics): void {
    const row = e.row;
    known(row);
    if (w.projects.origin[row] === ORIGIN_MASTER) addMasterEvent(e, w, statics);
    else throw new Error(`world-score: row ${row} gets ${describeEvent(e)}`);
  }

  function fileEnter(e: Of<'enter'>, w: World, statics: Statics): void {
    const row = e.row;
    known(row);
    const p = w.projects;
    const origin = p.origin[row];
    if (origin === ORIGIN_MASTER) return addMasterEvent(e, w, statics);
    const st = LIVE_INDEX[e.stage];
    if (st < 0) return; // 'complete': the 'end' files it
    const day = e.day;
    const units = d.units[row];
    move(row, st, day, units);
    if (st === CONSTRUCTION) {
      // Ruling money-results-3: a row in construction is never waiting.
      leave(row, IN_WAITING, WAITING, day);
      leave(row, IN_PIPELINE, CITY_PIPELINE, day);
    }
    if (day > asOf) {
      if (st === ENTITLED && origin === ORIGIN_SIM) {
        d.entitled[row] = day;
        on(ENTITLED_NEW, day, units - p.existing[row]);
      } else if (st === CONSTRUCTION) {
        on(origin === ORIGIN_SIM ? FRESH : PIPELINE, day, -p.existing[row]);
        if (tierTable !== null) on(TIER_AM, day, -p.existing[row]);
      }
    }
  }

  function fileRevise(e: Of<'revise'>, w: World, statics: Statics): void {
    const row = e.row;
    known(row);
    if (w.projects.origin[row] === ORIGIN_MASTER) return addMasterEvent(e, w, statics);
    const day = e.day;
    const units = e.units;
    const was = d.units[row];
    const st = d.stage[row];
    if (st >= 0) {
      close(st, d.since[row], day, was);
      d.since[row] = day;
      open(st, day, units);
    }
    if (day === d.entitled[row]) on(ENTITLED_NEW, day, units - was);
    // A row in `waiting` or `pipeline` carries its current homes there, so leaving takes them all.
    const m = d.money[row];
    if (m & IN_WAITING) on(WAITING, day, units - was);
    if (m & IN_PIPELINE) on(CITY_PIPELINE, day, units - was);
    d.units[row] = units;
  }

  function fileEnd(e: Of<'end'>, w: World, statics: Statics): void {
    const row = e.row;
    known(row);
    const p = w.projects;
    const origin = p.origin[row];
    if (origin === ORIGIN_MASTER) return addMasterEvent(e, w, statics);
    const day = e.day;
    const how = e.how;
    const units = d.units[row];
    closeRow(row, day, units);
    d.stage[row] = NONE;
    leave(row, IN_WAITING, WAITING, day);
    leave(row, IN_PIPELINE, CITY_PIPELINE, day);
    if (how === 'complete') {
      on(origin === ORIGIN_SIM ? FRESH : PIPELINE, day, units);
      // Read from the row, never from event order: the 'award' follows the start chain.
      if (p.funded[row] === 1) {
        // Built with money awarded in the run or loaded awarded and not yet building: a row loaded
        // in construction has no closing day and adds nothing.
        if (p.closing[row] !== NO_DAY) on(FUNDED, day, units - p.existing[row]);
        d.done[row] = day;
        if (d.award[row] === NO_DAY) {
          d.award[row] = AWAITING;
          awaiting.push(row);
        }
      }
      if (tierTable !== null && day <= H) fileTiers(row, day, ctxOf(row, w, day), 1, w, statics);
    } else if (how === 'exit') {
      if (day > asOf) on(EXITED, day, units);
    } else throw new Error(`world-score: row ${row} ends 'entitled' but is not a master`);
  }

  /** The largest i with `table[i] <= m`, capped at `last`, or -1. */
  function finalAt(m: number): number {
    let f = d.final;
    while (f < last && table[f + 1] <= m) f++;
    return f;
  }
  d.final = finalAt(d.stepped);

  /** Prefix sums through `through` (a final month). */
  function sumThrough(through: number): void {
    for (let i = d.summed + 1; i <= through; i++) {
      const at = i * SERIES_FIELDS;
      const prev = at - SERIES_FIELDS;
      for (let f = 0; f < SERIES_FIELDS; f++) {
        d.sum[at + f] = (i > 0 ? d.sum[prev + f] : 0) + d.delta[at + f];
      }
    }
    if (through > d.summed) d.summed = through;
  }

  function rowAt(i: number): MonthRow {
    const at = i * SERIES_FIELDS;
    const inProgress = {} as MonthRow['inProgress'];
    for (let st = 0; st < NL; st++) inProgress[LIVE[st]] = d.sum[at + STAGE0 + st];
    const pipeline = d.sum[at + PIPELINE];
    const fresh = d.sum[at + FRESH];
    return {
      completedNet: pipeline + fresh,
      completedNetPipeline: pipeline,
      completedNetNew: fresh,
      entitledNew: d.sum[at + ENTITLED_NEW],
      inProgress,
      exitedUnits: d.sum[at + EXITED]
    };
  }

  function checkRange(name: string, from: number, through: number): void {
    if (!(Number.isInteger(from) && Number.isInteger(through))) {
      throw new RangeError(`world-score: ${name}(${from}, ${through}) needs whole months`);
    }
    if (!(0 <= from && from <= through && through <= d.final)) {
      throw new RangeError(`world-score: ${name}(${from}, ${through}) outside 0..${d.final}`);
    }
  }

  /** Files a snapshot in the calendar month holding model month `m`'s last day (a later one overwrites). */
  function fileCars(m: number, c: CarSnapshot): void {
    const day = monthLastDay(asOf, m);
    if (day > H) return;
    const i = monthOf(day);
    const Z = c.zones.length;
    if (d.carRows.length === 0) {
      d.carRows = new Float64Array(4 * (last + 1)).fill(NaN);
      d.carZones = new Float32Array(Z * (last + 1)).fill(NaN);
      d.carZoneCount = Z;
    } else if (Z !== d.carZoneCount) {
      throw new Error(`world-score: ${Z} car zones after ${d.carZoneCount}`);
    }
    d.carRows[4 * i] = c.households;
    d.carRows[4 * i + 1] = c.cars;
    d.carRows[4 * i + 2] = c.carless;
    d.carRows[4 * i + 3] = c.spacesPerHome === null ? NaN : c.spacesPerHome;
    d.carZones.set(c.zones, i * Z);
  }

  /** Field `f`'s prefix sums for final months `from..through`. */
  function fieldOf(name: string, f: number, from: number, through: number): number[] {
    checkRange(name, from, through);
    sumThrough(through);
    const out: number[] = [];
    for (let i = from; i <= through; i++) out.push(d.sum[i * SERIES_FIELDS + f]);
    return out;
  }

  const series: WorldSeries = {
    add,
    created(cars: CarSnapshot | null): void {
      if (d.stepped !== 0) {
        throw new Error(`world-score: created after month ${d.stepped}`);
      }
      // Model month 0's last day is the dataset date: its calendar month (a model month 1 ending
      // there too overwrites it, as any later model month does).
      if (cars) fileCars(0, cars);
    },
    stepped(month: number, cars?: CarSnapshot | null): void {
      if (month !== d.stepped + 1) {
        throw new Error(`world-score: stepped(${month}) after month ${d.stepped}`);
      }
      d.stepped = month;
      if (cars) fileCars(month, cars);
      // An award comes in its start's step: a row still awaiting one is a feed bug, counted.
      for (let k = 0; k < awaiting.length; k++) {
        const row = awaiting[k];
        if (d.award[row] === AWAITING) {
          d.award[row] = UNAWARDED;
          d.unawarded++;
        }
      }
      awaiting.length = 0;
      d.final = finalAt(month);
    },
    finalThrough: () => d.final,
    rows(from: number, through: number): MonthRow[] {
      checkRange('rows', from, through);
      sumThrough(through);
      const out: MonthRow[] = [];
      for (let i = from; i <= through; i++) out.push(rowAt(i));
      return out;
    },
    data: () => copyData(d)
  };
  EXTRAS.set(series, {
    homes(from: number, through: number) {
      checkRange('homes', from, through);
      sumThrough(through);
      const out: { funded: number }[] = [];
      for (let i = from; i <= through; i++) out.push({ funded: d.sum[i * SERIES_FIELDS + FUNDED] });
      return out;
    },
    tiers(from: number, through: number) {
      if (tierTable === null) throw new Error('world-score: no tiers without finance');
      checkRange('tiers', from, through);
      sumThrough(through);
      const out: TierUnits[] = [];
      for (let i = from; i <= through; i++) {
        const at = i * SERIES_FIELDS + TIER0;
        out.push({
          veryLow: d.sum[at],
          low: d.sum[at + 1],
          moderate: d.sum[at + 2],
          aboveModerate: d.sum[at + 3],
          unrecorded: d.sum[at + 4]
        });
      }
      return out;
    },
    waiting(_world: World, from: number, through: number) {
      return fieldOf('waiting', WAITING, from, through);
    },
    pipeline(from: number, through: number) {
      return fieldOf('pipeline', CITY_PIPELINE, from, through);
    },
    rounds(from: number, through: number) {
      checkRange('rounds', from, through);
      const n = last + 1;
      const out: Record<string, { applications: number[]; awards: number[] }> = {};
      for (let k = 0; k < d.roundPools.length; k++) {
        const at = k * 2 * n;
        out[d.roundPools[k]] = {
          applications: Array.from(d.roundCounts.subarray(at + from, at + through + 1)),
          awards: Array.from(d.roundCounts.subarray(at + n + from, at + n + through + 1))
        };
      }
      return out;
    },
    unawarded: () => d.unawarded,
    cars(from: number, through: number) {
      if (d.carRows.length === 0) return null;
      checkRange('cars', from, through);
      const Z = d.carZoneCount;
      // The last filled month at or before `from`: months no model month ended in carry it.
      let at = from;
      while (at >= 0 && Number.isNaN(d.carRows[4 * at])) at--;
      const out: CarRow[] = [];
      for (let i = from; i <= through; i++) {
        if (!Number.isNaN(d.carRows[4 * i])) at = i;
        if (at < 0) {
          out.push({
            households: 0,
            cars: 0,
            carless: 0,
            spacesPerHome: null,
            zones: null
          });
          continue;
        }
        const sp = d.carRows[4 * at + 3];
        out.push({
          households: d.carRows[4 * at],
          cars: d.carRows[4 * at + 1],
          carless: d.carRows[4 * at + 2],
          spacesPerHome: Number.isNaN(sp) ? null : sp,
          zones: d.carZones.slice(at * Z, (at + 1) * Z)
        });
      }
      return out;
    }
  });
  return series;
}
