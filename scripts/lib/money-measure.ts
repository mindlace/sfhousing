// The live run's money counts (closing design, Measurements): one current-law run of a dataset in
// the world engine under the money system, read as it steps, and the counts the docs quote from
// it. `scripts/money-measure.ts` prints them; each count is a report, never a gate.
//
// The run is `openWorlds`' (the timeline host's loader, the dataset's default outlook and round
// setting, `withMoney(createMoneySystem(), cars)`), stepped through `horizonMonth(asOf)`.
// `MeasureRun` carries what is read while it steps: a ledger event names no row, so a row's
// `granted` is read at its columns when its 'award' is sent and again after that month's step.
import type { ParcelId } from '../../src/lib/data/parcel';
import { isCityTier } from '../../src/lib/sim/finance/instruments';
import { dayOf } from '../../src/lib/sim/world/dates';
import { ownArrivals } from '../../src/lib/sim/world/money/own';
import { availableOf, moneyOf, type Part } from '../../src/lib/sim/world/money/pools';
import { closingOf, heldOf, offeredOf, priceRow } from '../../src/lib/sim/world/money/price';
import { monthFirstDay, monthLastDay, monthOfDay } from '../../src/lib/sim/world/months';
import type {
  FinanceFrame,
  FrameRound,
  PolicyTimeline
} from '../../src/lib/sim/world/policy/frame';
import { capOn, roundDays } from '../../src/lib/sim/world/policy/round-days';
import { fundedPerYear } from '../../src/lib/sim/world/rules/city';
import type { Statics } from '../../src/lib/sim/world/statics';
import { horizonMonth } from '../../src/lib/sim/world/test/run';
import {
  BACKING_CITY,
  BACKING_OWN,
  END_ENTITLED,
  END_EXIT,
  FIN_BUILDING,
  FIN_NONE,
  FIN_SEEKING,
  NO_BTYPE,
  NO_DAY,
  ORIGIN_SIM,
  type LedgerEvent,
  type StepCtx,
  type World,
  type WorldEvent
} from '../../src/lib/sim/world/types';
import { MONTH_DAYS, type Day } from '../../src/lib/timelapse/time';
import type {
  Calibration,
  Dollars,
  FundingRecord,
  RoundProgramme
} from '../../src/lib/timelapse/types';
import { DEFAULT_POLICY4 } from '../../src/lib/timeline/policy4';
import { openWorlds } from '../record-check';
import type { DataSource } from './engine-runner';
import { stateMoneyShareOf } from './funding-checks';
import { isCallSite } from './standing-conditions';
import type { InFlightProject } from '../../src/lib/timelapse/projects';

/** The recorded call sites of `projects.json` (`recordedCallSitesOf`). */
export interface RecordedCallSites {
  sites: number;
  homes: number;
  withStories: number;
  /** Sites with a lot whose existing homes in the lot data are above 0. */
  withHomesOnLots: number;
  /** The distinct lots of the call sites whose existing homes are above 0. */
  lotsWithHomes: number;
  /** The existing homes on those lots, each lot once however many sites share it. */
  homesOnLots: number;
}

/** One row's ask of one State programme's round, beside the programme's cap. */
export interface StateAsk {
  /** The round pool holding the programme's rounds. */
  pool: string;
  ask: Dollars;
  cap: Dollars | null;
}

export interface MeasureRun {
  /** The dataset version run. */
  datasetVersion: string;
  world: World;
  events: { month: number; e: WorldEvent }[];
  ledger: LedgerEvent[];
  /** Read after each July's step: the site call's target and the City's pipeline that month. */
  julys: { year: number; target: number; pipeline: number }[];
  /** For each City-backed row awarded in the run: its `granted` when its 'award' event was sent, and at the end of that month. */
  awardGranted: { row: number; atAward: Dollars; atMonthEnd: Dollars }[];
  /** Read just after `createWorld`: each City-tier balance pool's free dollars (`availableOf`). */
  startFree: { pool: string; dollars: Dollars }[];
  /**
   * Read at the window's last month: each City-backed row ready and not committed, its ask of
   * each State programme holding rounds then, against that programme's cap on its next round day.
   */
  endAsks: { row: number; asks: StateAsk[] }[];
  /** The run's statics and timeline, as K1's State money share reads them. */
  statics: Statics;
  timeline: PolicyTimeline;
  /**
   * The recorded City call sites of `projects.json` (`affordable.origin` 'call'): all, those with
   * stories on record, and those whose lots hold existing homes in the lot data.
   */
  recordedCallSites: RecordedCallSites;
}

export interface UncoveredRow {
  row: number;
  /** A simulated row's lot (statics row); -1 for a recorded row or a phase. */
  lot: number;
  homes: number;
  asks: { pool: string; ask: Dollars; cap: Dollars | null }[];
}

export interface MoneyCounts {
  own: { arrivals: number; started: number; dropped: number };
  stateMoneyShare: { awards: number; withState: number };
  sitesByYear: { year: number; sites: number; homes: number }[];
  recordedCallSites: RecordedCallSites;
  pipelineByYear: { year: number; homes: number; target: number }[];
  rounds: { pool: string; year: number; applications: number; awards: number }[];
  longestWait: { row: number; ready: Day; awarded: Day | null; months: number } | null;
  uncommittedAtEnd: { rows: number; homes: number; overEveryCap: UncoveredRow[] };
  /**
   * Rows passed over: at a month's end City-backed, ready and not committed, in a month the City
   * committed a row that became ready later. Distinct rows, and the months in which any was.
   */
  passedOver: { rows: number; months: number };
  /**
   * `made`: rows with a 'committed' event. `settledLower`: City-backed rows awarded in the run (a row
   * loaded committed among them) whose granted at the award month's end is below it at the award.
   * `released`: the dollars of the run's `release` ledger events of City sources.
   */
  commitments: { made: number; settledLower: number; released: Dollars };
  /** At the window's end: affordable rows with no building option (a recorded project's or a phase's), less those loaded in construction. */
  binned: number;
  /** Affordable rows loaded already in construction (closing NO_DAY at load), and their homes. */
  loadedInConstruction: { rows: number; homes: number };
  /** The window's affordable rows, and those that ended unbuilt (expected 0: none exits). */
  affordableRows: { rows: number; endedUnbuilt: number };
  /** City-tier pools below 0 free after initPools on the dataset date, with by how much (dollars above 0). */
  belowZeroAtStart: { pool: string; dollars: Dollars }[];
  /** 'round', 'committed' and 'award' events and ledger events of the run. */
  moneyEvents: number;
}

/** The calendar year of `day`. */
const yearOf = (day: Day): number => new Date(day * 86_400_000).getUTCFullYear();

/** The month of the site call: 1 July (`holdSiteCall`, design M5). */
const CALL_MONTH = 7;

/** 1 July of a year whose 1 July falls in model month `m`; null for a month with none. */
function julyIn(asOf: Day, m: number): Day | null {
  const first = monthFirstDay(asOf, m);
  const last = monthLastDay(asOf, m);
  for (const year of new Set([yearOf(first), yearOf(last)])) {
    const day = dayOf(year, CALL_MONTH, 1);
    if (day >= first && day <= last) return day;
  }
  return null;
}

/**
 * A context on model month `month` of `timeline` for reading the money functions after a step:
 * the due list, starts and releases throw, as nothing here may change the world.
 */
function readCtx(world: World, statics: Statics, timeline: PolicyTimeline, month: number): StepCtx {
  const no = (name: string) => (): never => {
    throw new Error(`money-measure: a read context has no ${name}`);
  };
  return {
    world,
    due: { take: no('take'), put: no('put'), drop: no('drop') },
    statics,
    timeline,
    frame: timeline.frameAt(month),
    month,
    seed: 0,
    out: { event: no('event') },
    firstDay: monthFirstDay(statics.asOf, month),
    lastDay: monthLastDay(statics.asOf, month),
    startAffordable: no('startAffordable'),
    release: no('release')
  };
}

/** The homes of City-backed rows that have not entered construction (E4's pipeline). */
function pipelineOf(world: World): number {
  const p = world.projects;
  let homes = 0;
  for (let row = 0; row < p.n; row++) {
    if (p.backing[row] === BACKING_CITY && p.fin[row] < FIN_BUILDING) homes += p.units[row];
  }
  return homes;
}

/**
 * The site call's target seen from `july` after the month's step: `fundedPerYear` over the City's
 * part per home so far (`gapDollars / gapHomes`, C1's `gapPerHome` while `gapDollars` is 0), times
 * `yearsToConstruction` (E4). 0 with no finance or no affordable model.
 */
function targetOf(ctx: StepCtx, july: Day): number {
  const fin = ctx.frame.finance;
  const model = ctx.frame.calibration.affordable;
  if (!fin || !model) return 0;
  const money = moneyOf(ctx.world);
  const perHome =
    money.gapDollars > 0 ? money.gapDollars / money.gapHomes : model.gapPerHome.dollars;
  const years = model.yearsToConstruction.years;
  return fundedPerYear(fin, july, perHome, years) * years;
}

/** Each City-tier balance pool's free dollars, by id; none with no finance. */
function cityFree(ctx: StepCtx): { pool: string; dollars: Dollars }[] {
  const fin = ctx.frame.finance;
  if (!fin) return [];
  const out: { pool: string; dollars: Dollars }[] = [];
  for (let q = 0; q < fin.pools.length; q++) {
    if (fin.round[q] === 1 || !isCityTier(fin.pools[q].kind)) continue;
    out.push({ pool: fin.pools[q].id, dollars: availableOf(ctx, q) });
  }
  return out;
}

/** The paying pool's dollars of `parts`: grant, loan or reserve by instrument (the rounds' ask). */
function askOf(fin: FinanceFrame, parts: readonly Part[], paying: readonly number[]): Dollars {
  let ask = 0;
  for (const part of parts) {
    if (!paying.includes(part.programme)) continue;
    const kind = fin.programmes[part.programme].instrument.kind;
    ask += kind === 'grant' ? part.granted : kind === 'loan' ? part.lent : part.reserve;
  }
  return ask;
}

/** The months before the window's last, with it, in which a State programme's round counts as held "then". */
const HELD_MONTHS = 12;

/**
 * The State programmes holding rounds at the window's last month `last`: each programme of the
 * rounds model that holds its own rounds (rides on none), does not close, and whose pool is a State
 * pool, with a round in the frames of the twelve months ending with `last`. For each, the pool
 * that paid its latest such round, and its cap on its next round day from `last`'s first day.
 */
export function stateRoundsAt(
  timeline: PolicyTimeline,
  asOf: Day,
  programmes: readonly RoundProgramme[],
  last: number
): { programme: RoundProgramme; pays: number; cap: Dollars | null }[] {
  const out: { programme: RoundProgramme; pays: number; cap: Dollars | null }[] = [];
  for (const programme of programmes) {
    if (programme.closes || programme.rides !== null) continue;
    let held: FrameRound | null = null;
    for (let m = Math.max(1, last - HELD_MONTHS + 1); m <= last; m++) {
      const fin = timeline.frameAt(m).finance;
      if (!fin) continue;
      const q = fin.pools.findIndex((d) => d.id === programme.pool);
      if (q < 0 || fin.pools[q].kind !== 'state') continue;
      for (const r of fin.rounds) if (r.pool === q) held = r;
    }
    if (held === null) continue;
    let next: Day | null = null;
    for (let m = last; m <= last + 2 * HELD_MONTHS && next === null; m++) {
      next = roundDays(programme, asOf, m)[0] ?? null;
    }
    out.push({ programme, pays: held.pays, cap: capOn(programme, next ?? held.day) });
  }
  return out;
}

/**
 * Each City-backed row ready and not committed at month `last`, priced (`priceRow`) over the
 * closing programmes (`closingOf`), those it holds (`heldOf`) and each State programme's paying
 * pool's, as an application is priced (E3), its ask held beside that programme's cap.
 */
export function endAsksOf(
  world: World,
  statics: Statics,
  timeline: PolicyTimeline,
  cal: Calibration,
  last: number
): MeasureRun['endAsks'] {
  const ctx = readCtx(world, statics, timeline, last);
  const fin = ctx.frame.finance;
  if (!fin) return [];
  const state = stateRoundsAt(timeline, statics.asOf, cal.rounds?.programmes ?? [], last);
  const p = world.projects;
  const out: MeasureRun['endAsks'] = [];
  for (let row = 0; row < p.n; row++) {
    if (p.backing[row] !== BACKING_CITY || p.fin[row] !== FIN_SEEKING) continue;
    if (p.ready[row] === NO_DAY) continue;
    const asks = state.map(({ programme, pays, cap }) => {
      const paying = offeredOf(fin, pays);
      const set = [...new Set([...closingOf(fin), ...heldOf(ctx, row), ...paying])].sort(
        (a, b) => a - b
      );
      return { pool: programme.pool, ask: askOf(fin, priceRow(ctx, row, set).parts, paying), cap };
    });
    out.push({ row, asks });
  }
  return out;
}

/**
 * Steps current law (the default document, the dataset's default outlook and round setting) on
 * `seed` through `horizonMonth(asOf)`, as `openWorlds` builds its dataset, reading the run as it
 * steps (`MeasureRun`). Rejects as `openWorlds` does.
 */
export async function measureRun(src: DataSource | string, seed: number): Promise<MeasureRun> {
  const worlds = await openWorlds(src);
  const { asOf, cal, statics } = worlds;
  const months = horizonMonth(asOf);
  const events: MeasureRun['events'] = [];
  const julys: MeasureRun['julys'] = [];
  const awardGranted: MeasureRun['awardGranted'] = [];
  let startFree: MeasureRun['startFree'] = [];
  let world: World | null = null;
  let pending: { row: number; atAward: Dollars }[] = [];
  const run = worlds.run(DEFAULT_POLICY4, {
    months,
    seed,
    ledger: true,
    observe: {
      event(e, month) {
        events.push({ month, e });
        if (e.kind === 'award' && world !== null && world.projects.backing[e.row] === BACKING_CITY)
          pending.push({ row: e.row, atAward: world.projects.granted[e.row] });
      },
      stepped(w, month, timeline) {
        world = w;
        if (month === 0) {
          startFree = cityFree(readCtx(w, statics, timeline, 1));
          return;
        }
        for (const a of pending) awardGranted.push({ ...a, atMonthEnd: w.projects.granted[a.row] });
        pending = [];
        const july = julyIn(asOf, month);
        if (july === null) return;
        const ctx = readCtx(w, statics, timeline, month);
        julys.push({ year: yearOf(july), target: targetOf(ctx, july), pipeline: pipelineOf(w) });
      }
    }
  });
  const timeline = run.timeline!;
  return {
    datasetVersion: worlds.datasetVersion,
    world: run.world,
    events,
    ledger: [...(run.ledger ?? [])],
    julys,
    awardGranted,
    startFree,
    endAsks: endAsksOf(run.world, statics, timeline, cal, months),
    statics,
    timeline,
    recordedCallSites: recordedCallSitesOf(
      worlds.ds.loaded.projects.projects,
      timeline.frameAt(1).view.parcels
    )
  };
}

/**
 * The recorded call sites of `projects.json`: every 'call' project, its homes, those with stories,
 * and those whose lots hold existing homes in `parcels` (the view's `existingUnits`, the field a
 * site call's admission reads): the sites, and the distinct lots with their homes, a lot two sites
 * share counted once; a parcel not in the view holds none.
 */
export function recordedCallSitesOf(
  projects: readonly InFlightProject[],
  parcels?: { index: ReadonlyMap<ParcelId, number>; existingUnits: ArrayLike<number> }
): RecordedCallSites {
  const calls = projects.filter((p) => p.affordable?.origin === 'call');
  let withHomesOnLots = 0;
  const held = new Map<number, number>();
  for (const p of calls) {
    let any = false;
    for (const id of p.parcelIds ?? []) {
      const lot = parcels?.index.get(id);
      if (lot === undefined) continue;
      const homes = parcels!.existingUnits[lot];
      if (homes <= 0) continue;
      any = true;
      held.set(lot, homes);
    }
    if (any) withHomesOnLots++;
  }
  let homesOnLots = 0;
  for (const homes of held.values()) homesOnLots += homes;
  return {
    sites: calls.length,
    homes: calls.reduce((n, p) => n + p.units, 0),
    withStories: calls.filter((p) => p.stories !== null).length,
    withHomesOnLots,
    lotsWithHomes: held.size,
    homesOnLots
  };
}

/** A row loaded already in construction: in or past construction with no closing day (E1). */
function loadedInConstruction(world: World, row: number): boolean {
  const p = world.projects;
  return p.fin[row] === FIN_BUILDING && p.closing[row] === NO_DAY;
}

/** Months of `days`, to one decimal. */
const monthsOf = (days: number): number => Math.round((days / MONTH_DAYS) * 10) / 10;

/** The counts of a measured run (closing design, Measurements). */
export function moneyCounts(run: MeasureRun, cal: Calibration, seed: number): MoneyCounts {
  const { world, events, ledger } = run;
  const p = world.projects;
  const asOf = cal.asOf;
  const end = monthLastDay(asOf, world.month);
  const affordable = (row: number): boolean => p.fin[row] !== FIN_NONE;

  // Sponsors' own projects: the seed's arrivals in the window, the rows they started.
  const own = cal.affordable?.own;
  let arrivals = 0;
  if (own) {
    for (let year = yearOf(asOf); year <= yearOf(end); year++) {
      arrivals += ownArrivals(seed, year, own, asOf).filter((a) => a.day <= end).length;
    }
  }
  let started = 0;
  for (let row = 0; row < p.n; row++) {
    if (p.origin[row] === ORIGIN_SIM && p.backing[row] === BACKING_OWN) started++;
  }

  // K1's State money share over every award of the run.
  const awards = [...new Set(events.filter(({ e }) => e.kind === 'award').map(({ e }) => e.row))];
  const programmes = run.timeline.frameAt(world.month).finance?.programmes ?? [];
  const stateMoneyShare = stateMoneyShareOf(world, run.statics, cal, programmes, awards);

  // Sites the City's call bought: its rows (City-backed, simulated) started on 1 July.
  const sitesByYear = run.julys.map(({ year }) => {
    const july = dayOf(year, CALL_MONTH, 1);
    let sites = 0;
    let homes = 0;
    for (const { e } of events) {
      if (e.kind !== 'start' || e.day !== july) continue;
      if (!isCallSite(p, e.row)) continue;
      sites++;
      homes += p.units[e.row];
    }
    return { year, sites, homes };
  });
  const pipelineByYear = run.julys.map(({ year, pipeline, target }) => ({
    year,
    homes: pipeline,
    target
  }));

  // Applications and awards by round pool and calendar year.
  const byRound = new Map<
    string,
    { pool: string; year: number; applications: number; awards: number }
  >();
  for (const { e } of events) {
    if (e.kind !== 'round') continue;
    const year = yearOf(e.day);
    const key = `${year}\u0000${e.pool}`;
    let entry = byRound.get(key);
    if (!entry) byRound.set(key, (entry = { pool: e.pool, year, applications: 0, awards: 0 }));
    entry.applications++;
    if (e.won) entry.awards++;
  }
  const rounds = [...byRound.values()].sort(
    (a, b) => a.year - b.year || (a.pool < b.pool ? -1 : a.pool > b.pool ? 1 : 0)
  );

  // The longest wait from ready to award; an unawarded row waits to the window's end. A row
  // awarded on or before the dataset date, or loaded in construction, waited before the run.
  let longestWait: MoneyCounts['longestWait'] = null;
  let longestDays = -1;
  for (let row = 0; row < p.n; row++) {
    if (!affordable(row) || p.ready[row] === NO_DAY || loadedInConstruction(world, row)) continue;
    const awarded = p.awarded[row] === NO_DAY ? null : p.awarded[row];
    if (awarded !== null && awarded <= asOf) continue;
    const days = (awarded ?? end) - p.ready[row];
    if (days > longestDays) {
      longestDays = days;
      longestWait = { row, ready: p.ready[row], awarded, months: monthsOf(days) };
    }
  }

  // City-backed rows ready at the end with no commitment; those over every State cap.
  const asksOf = new Map(run.endAsks.map((a) => [a.row, a.asks]));
  let uncommittedRows = 0;
  let uncommittedHomes = 0;
  const overEveryCap: UncoveredRow[] = [];
  for (let row = 0; row < p.n; row++) {
    if (p.backing[row] !== BACKING_CITY || p.fin[row] !== FIN_SEEKING) continue;
    if (p.ready[row] === NO_DAY || p.ready[row] > end) continue;
    uncommittedRows++;
    uncommittedHomes += p.units[row];
    const asks = asksOf.get(row) ?? [];
    if (asks.length > 0 && asks.every((a) => a.cap !== null && a.ask > a.cap)) {
      overEveryCap.push({
        row,
        lot: p.origin[row] === ORIGIN_SIM ? p.src[row] : -1,
        homes: p.units[row],
        asks
      });
    }
  }

  // Rows passed over, month by month.
  const committedIn = new Map<number, number[]>();
  for (const { e } of events) {
    if (e.kind !== 'committed') continue;
    const m = monthOfDay(asOf, e.day);
    const list = committedIn.get(m) ?? [];
    list.push(e.row);
    committedIn.set(m, list);
  }
  const passed = new Set<number>();
  let passedMonths = 0;
  for (const [m, committed] of committedIn) {
    const monthEnd = monthLastDay(asOf, m);
    const latestReady = Math.max(...committed.map((row) => p.ready[row]));
    let any = false;
    for (let row = 0; row < p.n; row++) {
      if (p.backing[row] !== BACKING_CITY || loadedInConstruction(world, row)) continue;
      const ready = p.ready[row];
      if (ready === NO_DAY || ready > monthEnd || ready >= latestReady) continue;
      const committedOn = p.committedOn[row];
      if (committedOn !== NO_DAY && committedOn <= monthEnd) continue;
      if (p.awarded[row] !== NO_DAY && p.awarded[row] <= monthEnd) continue;
      passed.add(row);
      any = true;
    }
    if (any) passedMonths++;
  }

  // Commitments, settles and the City's releases.
  const cityPools = new Set(
    (cal.baselineFunding?.pools ?? []).filter((q) => isCityTier(q.kind)).map((q) => q.id)
  );
  const made = new Set(events.filter(({ e }) => e.kind === 'committed').map(({ e }) => e.row));
  let released = 0;
  for (const l of ledger) if (l.kind === 'release' && cityPools.has(l.pool)) released += l.dollars;
  const settledLower = run.awardGranted.filter((a) => a.atMonthEnd < a.atAward).length;

  // Rows at the end: binned, loaded in construction, affordable and ended unbuilt.
  let binned = 0;
  let loadedRows = 0;
  let loadedHomes = 0;
  let rows = 0;
  let endedUnbuilt = 0;
  for (let row = 0; row < p.n; row++) {
    if (!affordable(row)) continue;
    rows++;
    if (p.endKind[row] === END_EXIT || p.endKind[row] === END_ENTITLED) endedUnbuilt++;
    if (loadedInConstruction(world, row)) {
      loadedRows++;
      loadedHomes += p.units[row];
    } else if (p.btype[row] === NO_BTYPE) binned++;
  }

  const belowZeroAtStart = run.startFree
    .filter((f) => f.dollars < 0)
    .map((f) => ({ pool: f.pool, dollars: -f.dollars }));

  let moneyEvents = ledger.length;
  for (const { e } of events) {
    if (e.kind === 'round' || e.kind === 'committed' || e.kind === 'award') moneyEvents++;
  }

  return {
    own: { arrivals, started, dropped: arrivals - started },
    stateMoneyShare,
    sitesByYear,
    recordedCallSites: run.recordedCallSites,
    pipelineByYear,
    rounds,
    longestWait,
    uncommittedAtEnd: { rows: uncommittedRows, homes: uncommittedHomes, overEveryCap },
    passedOver: { rows: passed.size, months: passedMonths },
    commitments: { made: made.size, settledLower, released },
    binned,
    loadedInConstruction: { rows: loadedRows, homes: loadedHomes },
    affordableRows: { rows, endedUnbuilt },
    belowZeroAtStart,
    moneyEvents
  };
}

const whole = (n: number): string => Math.round(n).toLocaleString('en-US');

/** One line per count, the State money share beside the record's. */
export function formatMoneyCounts(c: MoneyCounts, record: FundingRecord | undefined): string[] {
  const share = (part: number, of: number): string =>
    of === 0 ? `${part} of ${of}` : `${part} of ${of} (${(part / of).toFixed(3)})`;
  const recorded = record?.stateMoneyShare;
  const lines = [
    `own arrivals: ${c.own.arrivals}, started ${c.own.started}, dropped ${c.own.dropped}`,
    `State money share of City-backed awards, every award of the run: ${share(c.stateMoneyShare.withState, c.stateMoneyShare.awards)}; ` +
      (recorded
        ? `record (its own window, not like for like) ${share(recorded.withState, recorded.awards)}`
        : 'no record')
  ];
  for (const s of c.sitesByYear)
    lines.push(`sites bought, ${s.year}: ${s.sites} sites, ${whole(s.homes)} homes`);
  const rc = c.recordedCallSites;
  lines.push(
    `recorded call sites (projects.json): ${rc.sites} sites, ${whole(rc.homes)} homes, ${rc.withStories} with stories on record`,
    `recorded call sites on lots with existing homes (lot data, month 1): ${rc.withHomesOnLots} of ${rc.sites} sites, ${rc.lotsWithHomes} lots, ${whole(rc.homesOnLots)} homes`
  );
  for (const y of c.pipelineByYear)
    lines.push(`pipeline, July ${y.year}: ${whole(y.homes)} homes, target ${whole(y.target)}`);
  for (const r of c.rounds)
    lines.push(`round ${r.pool}, ${r.year}: ${r.applications} applications, ${r.awards} awards`);
  const w = c.longestWait;
  lines.push(
    w === null
      ? 'longest wait from ready to award: none'
      : `longest wait from ready to award: row ${w.row}, ${w.months} months, ready day ${w.ready}, ` +
          (w.awarded === null ? 'not awarded by the window end' : `awarded day ${w.awarded}`)
  );
  const u = c.uncommittedAtEnd;
  lines.push(
    `City-backed rows ready at the end with no commitment: ${u.rows} rows, ${whole(u.homes)} homes; over every State cap: ${u.overEveryCap.length}`
  );
  for (const r of u.overEveryCap) {
    const asks = r.asks
      .map((a) => `${a.pool} ask ${whole(a.ask)} cap ${a.cap === null ? 'none' : whole(a.cap)}`)
      .join('; ');
    lines.push(`over every State cap: row ${r.row}, lot ${r.lot}, ${r.homes} homes: ${asks}`);
  }
  lines.push(`rows passed over: ${c.passedOver.rows} rows, in ${c.passedOver.months} months`);
  lines.push(
    `commitments: ${c.commitments.made} made, ${c.commitments.settledLower} settled lower, ${whole(c.commitments.released)} dollars released`
  );
  lines.push(`rows priced by the binning at the end: ${c.binned}`);
  lines.push(
    `rows loaded in construction: ${c.loadedInConstruction.rows} rows, ${whole(c.loadedInConstruction.homes)} homes`
  );
  lines.push(
    `affordable rows: ${c.affordableRows.rows}, ended unbuilt ${c.affordableRows.endedUnbuilt}`
  );
  if (c.belowZeroAtStart.length === 0) lines.push('City pools below zero free at the start: none');
  for (const b of c.belowZeroAtStart)
    lines.push(
      `City pool below zero free at the start: ${b.pool}, ${whole(b.dollars)} dollars below`
    );
  lines.push(`money events: ${c.moneyEvents}`);
  return lines;
}
