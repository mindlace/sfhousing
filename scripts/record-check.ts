// `npx tsx scripts/record-check.ts <datasetDir> | --version <v> [--from <origin>] [--json]
// [--targets <file>] [--histories <file>]` (building-choice spec, Acceptance): runs current law (the
// empty policy document) in the world engine for its first 120 model months and holds the
// simulated starts and completions to the record targets the calibration step wrote
// (`pipeline/.cache/derived/<datasetVersion>/record-targets.json`, Task 5).
// `--version` reads a published version over HTTP, those targets included (its simulation's list
// names them; an older version has them under `checks/`).
// One line per check, `pass`, `miss`, `accepted` or `report`, with the n of both sides. A miss the
// owner accepted (`scripts/record-check-accepted.ts`) prints as `accepted`. Exits 0 with no other
// miss, 1 with any, 2 when the check could not run (one stderr line, `record-check: {reason}`).
// The stage-month targets are taken on the spells the height-time fit uses
// (`stageMonthTargets`), not the calibration's latest-ten-years selection.
//
// It also holds the world runner `scripts/cap-measure.ts` uses: a dataset directory loaded with the
// timeline host's own loader (`loadDataset`), a document compiled as the host compiles it, its
// lots resolved as the host's brush service resolves them, and one world stepped on the host's
// seed with the dataset's world core (funding and cars), optionally fed to a score series.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { FIXTURE_CAL, LIVE_CAL } from '../pipeline/lib/fzp-cal/config';
import {
  HEIGHT_BANDS,
  bandIndex,
  spellsByBand,
  storiedById,
  survivalMedian,
  type TimedSpell
} from '../pipeline/lib/fzp-cal/height-time';
import { purgeCensor } from '../pipeline/lib/fzp-cal/purge';
import { buildSpells, normalise, qualifies } from '../pipeline/lib/fzp-cal/spells';
import type { CalProfile } from '../pipeline/lib/fzp-cal/types';
import { PLANNING_START } from '../pipeline/lib/fzp-cal/window';
import { isoToDay } from '../pipeline/project-records/multiphase';
import {
  LARGE_LOT_LIMIT,
  LARGE_LOT_M2,
  LIMIT_BUCKETS,
  NEAR_LIMIT,
  PROJECT_MIN_HOMES,
  RECORD_TARGETS_JSON,
  TYPE_MAX_STORIES,
  medianTarget,
  quantile,
  recordTargets,
  stageBandTarget,
  type RecordTargets,
  type StageBandTarget,
  type Target
} from '../pipeline/lib/building-records';
import { groupListUrl, publishedList } from '../pipeline/groups/published';
import { manifestUrl, parseManifest, type Manifest } from '../src/lib/data/manifest';
import type { ParcelId } from '../src/lib/data/parcel';
import type { ScenarioParcels } from '../src/lib/data/scenario-codec';
import { decodeTransit } from '../src/lib/data/transit-codec';
import { generate, generateForUnits, type GeneratedBuilding } from '../src/lib/generator';
import { bonusEnvelope, priceStepOf } from '../src/lib/sim/choice/bonus';
import { capFrom } from '../src/lib/sim/choice/choose';
import { BUILDING_TYPES, type BonusCohort, type BuildingType } from '../src/lib/sim/choice/types';
import {
  BrushDataMissing,
  createLotIndex,
  parseNeighborhoods,
  resolveBrushRows,
  type BrushData,
  type LotIndex
} from '../src/lib/sim/levers/brushes';
import { createLru } from '../src/lib/sim/lru';
import { datasetUrl, simInputUrls } from '../src/lib/sim/world/input/load';
import { applyOutlook } from '../src/lib/sim/world/input/outlook';
import { addedStoriesOf, bonusArgOf } from '../src/lib/sim/world/affordable';
import { monthFirstDay, monthLastDay, monthOfDay } from '../src/lib/sim/world/months';
import { compileTimeline } from '../src/lib/sim/world/policy/compile';
import type { PolicyFrame, PolicyTimeline } from '../src/lib/sim/world/policy/frame';
import {
  createChunkSet,
  loadDataset,
  type Dataset,
  type DatasetDeps
} from '../src/lib/sim/world/runner/dataset';
import { SEED } from '../src/lib/sim/world/runner/ensemble';
import { staticsOf, type Statics } from '../src/lib/sim/world/statics';
import {
  createWorldSeries,
  scoreStaticsOf,
  type MonthRow,
  type ScoreStatics,
  type WorldSeries
} from '../src/lib/sim/world/score';
// The spec (effect audit, §sec-design-runs) has `money` read from the run's own score series, as
// the page's money view reads it, so the record check reads the series' extras directly.
import { extrasOf } from '../src/lib/sim/world/score/series';
import { WINDOW_MONTHS } from '../src/lib/sim/timeline-client';
import {
  END_EXIT,
  NO_BTYPE,
  NO_DAY,
  ORIGIN_SIM,
  type LedgerEvent,
  type StepSink,
  type World,
  type WorldEvent
} from '../src/lib/sim/world/types';
import { MONTH_DAYS, type Day } from '../src/lib/timelapse/time';
import {
  STAGE_ORDER,
  type Calibration,
  type ProjectHistoriesFile,
  type ProjectHistory
} from '../src/lib/timelapse/types';
import type { WorldSetting } from '../src/lib/timeline/world-setting';
import { DEFAULT_POLICY4, queriesOf4, type SimPolicy4 } from '../src/lib/timeline/policy4';
import { reconcilePolicy4 } from '../src/lib/timeline/reconcile4';
import { dirSource, pathInDir, versionSource, type Sources } from './lib/dataset-files';
import { parseSourceArgs, type DataSource } from './lib/engine-runner';
import { fundingCheckLines } from './lib/funding-checks';
import {
  isCallSite,
  recordCallSitesOf,
  type CallSite,
  type Standing,
  type StandingRun
} from './lib/standing-conditions';
import { ACCEPTED_MISSES, type AcceptedMiss } from './record-check-accepted';

export { recordCallSitesOf };

/** The model months the record check runs: the first ten simulated years (spec, Acceptance). */
export const RECORD_MONTHS = 120;

const ROOT = fileURLToPath(new URL('..', import.meta.url));

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

// --- the world runner ---

/** A run's money series, one value per row: as the page's money view reads them. */
export interface RunMoney {
  /** The money view's `fundedHomes`. */
  funded: number[];
  /** Very low, low and moderate homes of the tier row. */
  affordable: number[];
  /** Homes waiting for money. */
  waiting: number[];
  /** S1's `pipeline`: the City's pipeline at each row's month end. */
  pipeline: number[];
}

export interface WorldRun {
  world: World;
  /** The score series' month rows (as the view's `rows`); empty unless `series` was asked. */
  rows: MonthRow[];
  /** The first day of each row's calendar month (the view's `months`); empty as `rows`. */
  months: Day[];
  /** Present only when `run` was asked `money: true` (with `series: true`); one value per row. */
  money?: RunMoney;
  /** The compiled timeline the run stepped (always set by `Worlds.run`). */
  timeline?: PolicyTimeline;
  /** The step's ledger events in the order emitted; present only when `run` was asked `ledger`. */
  ledger?: readonly LedgerEvent[];
  /** Every world event of the run in the order sent, createWorld's first; only when asked `events`. */
  events?: readonly WorldEvent[];
  /** The statics the run stepped with (always set by `Worlds.run`). */
  statics?: Statics;
}

export interface Worlds {
  datasetVersion: string;
  /** The key of the simulation the manifest names; null for a fixture and an older version. */
  simulation: string | null;
  asOf: Day;
  cal: Calibration;
  ds: Dataset;
  /** The statics every run steps with. */
  statics: Statics;
  /**
   * One world on `doc` (reconciled here) stepped through `months` (default the host's window).
   * `money` adds the run's money series (with `series`); `base` is the zoning the document
   * compiles from (default `'plan'`; `'preFzp'` as the runner compiles the comparison).
   * `ledger` collects the step's ledger events into the run's `ledger`.
   */
  run(
    doc: SimPolicy4,
    opts?: {
      months?: number;
      series?: boolean;
      money?: boolean;
      base?: 'plan' | 'preFzp';
      ledger?: boolean;
      /** Collect every world event of the run, `createWorld`'s first, into the run's `events`. */
      events?: boolean;
      /** The run's seed (default the host's, `SEED`). */
      seed?: number;
      /**
       * Watches the run without changing it: `event` gets each world event as it is sent, with the
       * model month of the call that sent it (0 for `createWorld`'s); `stepped` gets the world just
       * after `createWorld` (month 0) and after each month's step, with the run's timeline.
       */
      observe?: {
        event?(e: WorldEvent, month: number): void;
        stepped?(world: World, month: number, timeline: PolicyTimeline): void;
      };
    }
  ): WorldRun;
}

/**
 * The brush lots of a document, resolved as the host's brush service resolves them: a query whose
 * optional file (transit, neighborhoods) the dataset lacks resolves to no lot.
 */
function lotResolver(
  file: (u: unknown) => unknown,
  m: Manifest,
  parcels: ScenarioParcels,
  policy: BrushData['policy'],
  warn: (msg: string) => void
): (doc: SimPolicy4) => Record<string, ParcelId[]> {
  let index: LotIndex | null = null;
  let data: BrushData | null = null;
  const dataOf = (): BrushData => {
    if (data !== null) return data;
    const transit = file(m.transit);
    const shapes = file(m.neighborhoods);
    data = {
      parcels,
      policy,
      transit: transit === null ? null : decodeTransit(transit),
      neighborhoods: shapes === null ? null : parseNeighborhoods(shapes)
    };
    return data;
  };
  return (doc) => {
    const lots: Record<string, ParcelId[]> = {};
    for (const { key, query } of queriesOf4(doc)) {
      const d = dataOf();
      index ??= createLotIndex(d.parcels);
      try {
        lots[key] = resolveBrushRows(d, index, query).map((r) => d.parcels.id[r]);
      } catch (e) {
        if (!(e instanceof BrushDataMissing)) throw e;
        warn(`brush ${key}: ${e.message}`);
        lots[key] = [];
      }
    }
    return lots;
  };
}

/** A brush file of a directory, parsed; null when the dataset lacks it or it does not parse. */
function dirFile(dir: string, m: Manifest): (u: unknown) => unknown {
  return (u) => {
    const url = datasetUrl(m, u);
    const path = url === null ? null : pathInDir(dir, m, url);
    if (path === null) return null;
    try {
      return JSON.parse(readFileSync(path, 'utf8'));
    } catch {
      return null;
    }
  };
}

/** The manifest, the fetches and the brush files of a dataset source. */
async function worldSource(src: DataSource): Promise<{
  manifest: Manifest;
  sources: Sources;
  file: (u: unknown) => unknown;
}> {
  if ('dir' in src) {
    let manifest: Manifest;
    try {
      manifest = parseManifest(JSON.parse(readFileSync(join(src.dir, 'manifest.json'), 'utf8')));
    } catch {
      throw new Error(`no dataset at ${src.dir}`);
    }
    return { manifest, sources: dirSource(src.dir, manifest), file: dirFile(src.dir, manifest) };
  }
  // The engine runner's source and messages (`openSource`).
  const sources = versionSource(src.version, src.origin);
  const missing = `no dataset ${src.version} at ${src.origin}`;
  const r = await sources.fetch(manifestUrl(src.version));
  if (!r.ok) throw new Error(missing);
  let manifest: Manifest;
  try {
    manifest = parseManifest(await r.json());
  } catch {
    throw new Error(missing);
  }
  if (manifest.datasetVersion !== src.version) {
    throw new Error(`the manifest of ${src.version} names ${manifest.datasetVersion}`);
  }
  // The brush files are fetched now: the lot resolver reads them synchronously. A file that
  // answers 404 or does not parse is null, as a missing file under a directory is.
  const fetched = new Map<string, unknown>();
  for (const u of [manifest.transit, manifest.neighborhoods]) {
    const url = datasetUrl(manifest, u);
    if (url === null || fetched.has(url)) continue;
    const f = await sources.fetch(url);
    let parsed: unknown = null;
    if (f.ok) {
      try {
        parsed = await f.json();
      } catch {
        parsed = null;
      }
    }
    fetched.set(url, parsed);
  }
  const file = (u: unknown): unknown => {
    const url = datasetUrl(manifest, u);
    return url === null ? null : (fetched.get(url) ?? null);
  };
  return { manifest, sources, file };
}

/**
 * The money series of a run's score series, rows `0..through`. A dataset without finance (its
 * score statics carry no tier baseline, so the series has no tiers) reads as zeros, as the page
 * shows no money; any other error propagates.
 */
function runMoney(
  series: WorldSeries,
  score: ScoreStatics,
  world: World,
  through: number
): RunMoney {
  if (score.tierBaseline === null) {
    const zeros = () => new Array<number>(through + 1).fill(0);
    return { funded: zeros(), affordable: zeros(), waiting: zeros(), pipeline: zeros() };
  }
  const e = extrasOf(series);
  return {
    funded: e.homes(0, through).map((h) => h.funded),
    affordable: e.tiers(0, through).map((t) => t.veryLow + t.low + t.moderate),
    waiting: e.waiting(world, 0, through),
    pipeline: e.pipeline(0, through)
  };
}

/**
 * Loads a dataset (a directory, as a string or `{ dir }`, or a published `{ version, origin }`)
 * with the timeline host's loader. Rejects with `no dataset at <dir>`,
 * `no dataset <version> at <origin>`, `the manifest of <v> names <other>` or
 * `load failed: <code>: <message>`.
 */
export async function openWorlds(
  src: DataSource | string,
  opts: { warn?: (msg: string) => void; world?: WorldSetting } = {}
): Promise<Worlds> {
  const warn = opts.warn ?? (() => {});
  const { manifest, sources, file } = await worldSource(
    typeof src === 'string' ? { dir: src } : src
  );
  const urls = simInputUrls(manifest);
  if (urls === null) throw new Error(`dataset ${manifest.datasetVersion} has no fzp scenario`);
  const deps: DatasetDeps = {
    ...sources,
    later: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    now: () => performance.now(),
    warn,
    retryDelaysMs: [],
    maxConcurrent: 4,
    stopped: () => false,
    onChunk: () => {},
    onChunksReport: () => {}
  };
  const ds = await loadDataset(
    manifest,
    urls,
    createChunkSet(manifest, deps),
    deps,
    createLru<string, GeneratedBuilding | null>(1),
    { gen: generate, genForUnits: generateForUnits, logOnce: () => {} }
  );
  if ('code' in ds) throw new Error(`load failed: ${ds.code}: ${ds.message}`);
  const input = applyOutlook(ds.loaded.fzp, opts.world);
  const { asOf, calibration: cal } = input;
  const statics = input === ds.loaded.fzp ? ds.statics : staticsOf(input);
  const lotsOf = lotResolver(file, manifest, input.parcels, ds.loaded.policy, warn);
  return {
    datasetVersion: manifest.datasetVersion,
    simulation: manifest.groups?.simulation ?? null,
    asOf,
    cal,
    ds,
    statics,
    run(doc, o = {}) {
      const months = o.months ?? WINDOW_MONTHS;
      const policy = reconcilePolicy4(doc, cal, asOf).doc;
      const base = o.base ?? 'plan';
      const compile = compileTimeline(policy, lotsOf(policy), { ...ds.ctx(months), input }, base);
      compile.step(Infinity);
      const timeline = compile.result();
      const score = o.series
        ? scoreStaticsOf(input, timeline, base, months, ds.loaded.projects.rhnaCompletedNet)
        : null;
      const series = score === null ? null : createWorldSeries(score);
      // The ensemble's plain loop: events of `createWorld` fed once it returns, the rest live.
      const early: WorldEvent[] = [];
      let world: World | null = null;
      const ledger: LedgerEvent[] | null = o.ledger ? [] : null;
      const events: WorldEvent[] | null = o.events ? [] : null;
      const seed = o.seed ?? SEED;
      const observe = o.observe;
      let current = 0;
      const sink: StepSink = {
        event: (e) => {
          events?.push(e);
          observe?.event?.(e, current);
          if (series === null) return;
          if (world === null) early.push(e);
          else series.add(e, world, statics);
        }
      };
      if (ledger !== null) sink.ledger = (e) => ledger.push(e);
      const w = ds.core.createWorld(statics, timeline, seed, sink);
      world = w;
      for (const e of early) series?.add(e, w, statics);
      observe?.stepped?.(w, 0, timeline);
      const due = ds.core.planDue(w, statics, timeline, seed, months);
      for (let m = 1; m <= months; m++) {
        current = m;
        ds.core.step(w, due, statics, timeline, seed, sink);
        series?.stepped(m);
        observe?.stepped?.(w, m, timeline);
      }
      if (series === null || score === null) {
        const bare: WorldRun = { world: w, rows: [], months: [], timeline, statics };
        if (ledger !== null) bare.ledger = ledger;
        if (events !== null) bare.events = events;
        return bare;
      }
      const through = series.finalThrough();
      const run: WorldRun = {
        world: w,
        rows: series.rows(0, through),
        months: score.months.slice(0, through + 1),
        timeline,
        statics
      };
      if (o.money) run.money = runMoney(series, score, w, through);
      if (ledger !== null) run.ledger = ledger;
      if (events !== null) run.events = events;
      return run;
    }
  };
}

// --- simulated starts ---

/** One simulated project, as the record check reads it. Days are `null` when not entered. */
export interface SimProject {
  /** The world's row. */
  row: number;
  /** Its first stage's day. */
  start: Day;
  /**
   * Its stories and homes now: its last revision's, or its start's with no revision or one that
   * states no stories.
   */
  stories: number;
  units: number;
  /** The lot's story limit at the start: `limitStories` on a bonus row, else `env`. */
  limit: number;
  /**
   * The lot could take the bonus in the start's frame: its bonus envelope under `limit` is not
   * null for the start's cohort (room, story room and prices of that frame), and the Local
   * Program rule leaves it open there (`bonusArgOf`'s `open`). False with no bonus model.
   */
  bonusRoom: boolean;
  /**
   * The Local Program rule bars the lot from the bonus in the start's frame: a bonus model in
   * force and `bonusArgOf`'s `open` false. Such a start counts in no height ÷ limit line and in
   * the "Local Program lots" report line.
   */
  localProgramBarred: boolean;
  /**
   * The stories of the lot's bonus envelope for the start's cohort in its start's frame, as
   * `bonusRoom` reads it (the engine's `bonusEnvelope`); null when `bonusRoom` is false.
   */
  envelopeStories: number | null;
  /** A row the City's site call bought (`isCallSite`). */
  callSite: boolean;
  type: BuildingType | null;
  lotAreaM2: number;
  affordable: boolean;
  issued: Day | null;
  construction: Day | null;
  complete: Day | null;
  /** The day the world ended the row with an exit (a withdrawal or a lapse), else null. */
  exit: Day | null;
}

const S = STAGE_ORDER.length;
const STAGE = (s: (typeof STAGE_ORDER)[number]) => STAGE_ORDER.indexOf(s);

/**
 * The bonus gate of a start of `cohort` on `lot` under story limit `limit` against `existing`
 * homes in `frame`. `barred`: a bonus model is in force and `bonusArgOf` gives `open` false (the
 * Local Program rule bars the lot). `room`: `bonusArgOf` leaves the lot open (a model, and the
 * Local Program rule not barring it) and its bonus envelope in the frame's view, at the frame's
 * cost step, with the near-transit rule's added stories when `addedStoriesOf` gives them, is not
 * null. `stories`: that envelope's stories, null without one.
 */
function bonusGateOf(
  frame: PolicyFrame,
  statics: Statics,
  lot: number,
  limit: number,
  existing: number,
  cohort: BonusCohort
): { barred: boolean; room: boolean; stories: number | null } {
  const arg = bonusArgOf(frame, statics, lot, 0, cohort);
  const { model: m, open } = arg;
  if (m === undefined) return { barred: false, room: false, stories: null };
  if (!open) return { barred: true, room: false, stories: null };
  const view = frame.view;
  const choice = view.pre.choice;
  const envelope = bonusEnvelope(
    choice.t,
    lot,
    limit,
    capFrom(view.parcels.fzpCap[lot]),
    existing,
    m.room[cohort],
    m.storyRoom,
    priceStepOf(choice, frame.choiceStep ?? view.pre.choiceStep),
    addedStoriesOf(arg)
  );
  return { barred: false, room: envelope !== null, stories: envelope?.stories ?? null };
}

/**
 * Every simulated row of `world` (pipeline rows, masters and phases left out). Whether its lot
 * could take the bonus is read in the frame of `timeline` in force in its start's month.
 */
export function simProjectsOf(
  world: World,
  parcels: ScenarioParcels,
  timeline: PolicyTimeline,
  statics: Statics
): SimProject[] {
  const p = world.projects;
  const out: SimProject[] = [];
  const day = (row: number, s: number): Day | null => {
    const d = p.entered[row * S + s];
    return d === NO_DAY ? null : d;
  };
  for (let row = 0; row < p.n; row++) {
    if (p.origin[row] !== ORIGIN_SIM) continue;
    let start = Infinity;
    for (let s = 0; s < S; s++) {
      const d = day(row, s);
      if (d !== null && d < start) start = d;
    }
    if (!Number.isFinite(start) || !Number.isFinite(p.stories[row])) continue;
    // The size as the run leaves it: the last revision's homes and stories (as the score series
    // and the effect audit read it); the start's size with no revision or one stating no stories.
    const rev = p.revLast[row];
    const revised = rev >= 0 && !Number.isNaN(p.revStories[rev]);
    const stories = revised ? p.revStories[rev] : p.stories[row];
    const units = revised ? p.revUnits[rev] : p.units[row];
    const limit = p.limitStories[row] > 0 ? p.limitStories[row] : p.env[row];
    // The start's frame is read from its calendar month: an approximation of the engine's
    // frameAt(min(frameMonth, month)), differing only for a start whose month straddles a frame
    // change.
    const month = Math.min(Math.max(monthOfDay(statics.asOf, start), 1), timeline.readyThrough());
    const affordable = p.kind[row] === 1;
    const gate = bonusGateOf(
      timeline.frameAt(month),
      statics,
      p.src[row],
      limit,
      p.existing[row],
      affordable ? 'affordable' : 'market'
    );
    out.push({
      row,
      start,
      stories,
      units,
      limit,
      bonusRoom: gate.room,
      localProgramBarred: gate.barred,
      envelopeStories: gate.stories,
      callSite: isCallSite(p, row),
      type: p.btype[row] === NO_BTYPE ? null : BUILDING_TYPES[p.btype[row]],
      lotAreaM2: parcels.lotAreaM2[p.src[row]],
      affordable,
      issued: day(row, STAGE('permitIssued')),
      construction: day(row, STAGE('construction')),
      complete: day(row, STAGE('complete')),
      exit: p.endKind[row] === END_EXIT ? p.endDay[row] : null
    });
  }
  return out;
}

// --- simulated statistics ---

export interface SimMedian {
  upTo: number;
  n: number;
  median: number;
  /** The median's standard error over the band's values (`medianSe`). */
  se: number;
}

/**
 * A simulated stage band: the Kaplan-Meier median months of its spells (null when the estimate
 * never reaches 0.5, or with no spell), `n` its completed spells and `unfinished` the others,
 * `se` the median's standard error over the completed lengths (`medianSe`).
 */
export interface SimStageMedian {
  upTo: number;
  n: number;
  unfinished: number;
  median: number | null;
  se: number;
}

/** The simulated side of every record check, over one window of days. */
export interface SimStats {
  /**
   * Starts in the window: stories ÷ limit, by limit bucket (`LIMIT_BUCKETS`), uncapped; starts on
   * lots the Local Program rule bars from the bonus left out.
   */
  heightRatio: { upTo: number; n: number; mean: number; nearLimit: number }[];
  /** The starts `heightRatio` leaves out (`localProgramBarred`), the same statistics. */
  localProgram: { upTo: number; n: number; mean: number; nearLimit: number }[];
  /** Permits issued in the window, by height band (`HEIGHT_BANDS`) and type. */
  typeByBand: { upTo: number; n: number; V: number; III: number; I: number }[];
  /** Starts in the window above the code limits (`TYPE_MAX_STORIES`). */
  over: { V: number; III: number };
  /** Permits issued in the window at 8 to 12 stories, and how many are Type I. */
  typeI8to12: { n: number; k: number };
  /**
   * Kaplan-Meier median months of spells entered in the window, by height band, a spell not
   * finished by the window's end unfinished at its length then: `permitIssued` (issued to
   * construction), `construction` (construction to completion), and `issuedToComplete`, the
   * project's from issue to completion (ruling F8; height-time spec, stage targets). The two from
   * the permit count market rows only; `affordablePermitIssued` is the affordable rows' issued to
   * construction, which holds their wait for money (E1; K1, ruling closing-15).
   */
  stageMonths: {
    permitIssued: SimStageMedian[];
    construction: SimStageMedian[];
    issuedToComplete: SimStageMedian[];
    affordablePermitIssued: SimStageMedian[];
  };
  /** Median homes of permits issued in the window for `PROJECT_MIN_HOMES` or more, by band. */
  homesPerProject: SimMedian[];
  /** Permits issued in the window on lots of `LARGE_LOT_M2` or more with a limit of 13 or more. */
  largeLotTypeI: { n: number; k: number };
  /** Starts in the window: stories ÷ limit by cohort. */
  cohort: { affordable: { n: number; mean: number }; private: { n: number; mean: number } };
  /**
   * Starts in the window with a limit of 1 or more and bonus room, by limit bucket: their n, the
   * share built over the limit and that count, and the median stories ÷ limit among those (0 when
   * none) with its standard error (`medianSe`).
   */
  overLimit: {
    upTo: number;
    n: number;
    share: number;
    overN: number;
    ratio: number;
    ratioSe: number;
  }[];
}

const medians = (): SimMedian[] => HEIGHT_BANDS.map((upTo) => ({ upTo, n: 0, median: 0, se: 0 }));
const stageMedians = (): SimStageMedian[] =>
  HEIGHT_BANDS.map((upTo) => ({ upTo, n: 0, unfinished: 0, median: null, se: 0 }));

/**
 * The standard error of the median of simulated values, as the records' side takes it
 * (`medianTarget`): 1.25 × IQR ÷ (1.35 × √n); 0 for fewer than two values.
 */
export function medianSe(xs: readonly number[]): number {
  return xs.length < 2 ? 0 : medianTarget(xs).se;
}

/** Statistics of no project. */
export function emptySimStats(): SimStats {
  return {
    heightRatio: LIMIT_BUCKETS.map((upTo) => ({ upTo, n: 0, mean: 0, nearLimit: 0 })),
    localProgram: LIMIT_BUCKETS.map((upTo) => ({ upTo, n: 0, mean: 0, nearLimit: 0 })),
    typeByBand: HEIGHT_BANDS.map((upTo) => ({ upTo, n: 0, V: 0, III: 0, I: 0 })),
    over: { V: 0, III: 0 },
    typeI8to12: { n: 0, k: 0 },
    stageMonths: {
      permitIssued: stageMedians(),
      construction: stageMedians(),
      issuedToComplete: stageMedians(),
      affordablePermitIssued: stageMedians()
    },
    homesPerProject: medians(),
    largeLotTypeI: { n: 0, k: 0 },
    cohort: { affordable: { n: 0, mean: 0 }, private: { n: 0, mean: 0 } },
    overLimit: LIMIT_BUCKETS.map((upTo) => ({
      upTo,
      n: 0,
      share: 0,
      overN: 0,
      ratio: 0,
      ratioSe: 0
    }))
  };
}

const mean = (xs: readonly number[]): number =>
  xs.length === 0 ? 0 : xs.reduce((a, x) => a + x, 0) / xs.length;

/** Fills `out` (by band) with the median and n of each band's values. */
function fillMedians(out: SimMedian[], byBand: number[][]): void {
  byBand.forEach((xs, i) => {
    out[i].n = xs.length;
    out[i].median =
      xs.length === 0
        ? 0
        : quantile(
            [...xs].sort((a, b) => a - b),
            0.5
          );
    out[i].se = medianSe(xs);
  });
}

/** Fills `out` (by band) with the Kaplan-Meier median and the counts of each band's spells. */
function fillStageMedians(out: SimStageMedian[], byBand: TimedSpell[][]): void {
  byBand.forEach((xs, i) => {
    const n = xs.filter((x) => x.done).length;
    out[i].n = n;
    out[i].unfinished = xs.length - n;
    out[i].median = survivalMedian(xs);
    out[i].se = medianSe(xs.filter((x) => x.done).map((x) => x.x));
  });
}

/**
 * The simulated statistics over `[from, to]`, computed as the record targets are
 * (`recordTargets`, pipeline/lib/building-records.ts): built height ÷ limit uncapped (Task 5),
 * each stage on its own interval, permits counted by the day they were issued.
 */
export function simStats(projects: readonly SimProject[], [from, to]: [Day, Day]): SimStats {
  const s = emptySimStats();
  const inWindow = (d: Day | null): d is Day => d !== null && d >= from && d <= to;
  const ratios = LIMIT_BUCKETS.map((): number[] => []);
  const barredRatios = LIMIT_BUCKETS.map((): number[] => []);
  const roomy = LIMIT_BUCKETS.map(() => 0);
  const overRatios = LIMIT_BUCKETS.map((): number[] => []);
  const cohorts = { affordable: [] as number[], private: [] as number[] };
  const months = {
    permitIssued: HEIGHT_BANDS.map((): TimedSpell[] => []),
    construction: HEIGHT_BANDS.map((): TimedSpell[] => []),
    issuedToComplete: HEIGHT_BANDS.map((): TimedSpell[] => []),
    affordablePermitIssued: HEIGHT_BANDS.map((): TimedSpell[] => [])
  };
  // A spell from `entry`, in months: done at `end` when that falls by `to`, else unfinished at
  // min(exit, to); none when the row exited before `entry` (it never entered the stage).
  const spell = (entry: Day, end: Day | null, exit: Day | null): TimedSpell | null => {
    if (end !== null && end <= to) return { x: (end - entry) / MONTH_DAYS, done: true };
    if (exit !== null && exit < entry) return null;
    return { x: (Math.min(exit ?? to, to) - entry) / MONTH_DAYS, done: false };
  };
  const push = (xs: TimedSpell[], x: TimedSpell | null) => {
    if (x !== null) xs.push(x);
  };
  const homes = HEIGHT_BANDS.map((): number[] => []);
  for (const p of projects) {
    const band = bandIndex(HEIGHT_BANDS, p.stories);
    if (inWindow(p.start)) {
      if (p.type === 'V' && p.stories > TYPE_MAX_STORIES.V) s.over.V++;
      if (p.type === 'III' && p.stories > TYPE_MAX_STORIES.III) s.over.III++;
      if (p.limit >= 1) {
        const r = p.stories / p.limit;
        const b = bandIndex(LIMIT_BUCKETS, p.limit);
        (p.localProgramBarred ? barredRatios : ratios)[b].push(r);
        cohorts[p.affordable ? 'affordable' : 'private'].push(r);
        if (p.bonusRoom) {
          roomy[b]++;
          if (p.stories > p.limit) overRatios[b].push(r);
        }
      }
    }
    if (inWindow(p.issued)) {
      if (p.type !== null) {
        const b = s.typeByBand[band];
        b.n++;
        b[p.type]++;
        if (p.stories >= 8 && p.stories <= 12) {
          s.typeI8to12.n++;
          if (p.type === 'I') s.typeI8to12.k++;
        }
        if (p.lotAreaM2 >= LARGE_LOT_M2 && p.limit >= LARGE_LOT_LIMIT) {
          s.largeLotTypeI.n++;
          if (p.type === 'I' && p.stories >= LARGE_LOT_LIMIT) s.largeLotTypeI.k++;
        }
      }
      if (p.units >= PROJECT_MIN_HOMES) homes[band].push(p.units);
      if (p.affordable) {
        push(months.affordablePermitIssued[band], spell(p.issued, p.construction, p.exit));
      } else {
        push(months.permitIssued[band], spell(p.issued, p.construction, p.exit));
        push(months.issuedToComplete[band], spell(p.issued, p.complete, p.exit));
      }
    }
    if (inWindow(p.construction)) {
      push(months.construction[band], spell(p.construction, p.complete, p.exit));
    }
  }
  const fillRatios = (out: SimStats['heightRatio'], byBucket: number[][]) =>
    byBucket.forEach((rs, i) => {
      out[i].n = rs.length;
      out[i].mean = mean(rs);
      out[i].nearLimit = rs.length === 0 ? 0 : rs.filter((r) => r >= NEAR_LIMIT).length / rs.length;
    });
  fillRatios(s.heightRatio, ratios);
  fillRatios(s.localProgram, barredRatios);
  overRatios.forEach((rs, i) => {
    const o = s.overLimit[i];
    o.n = roomy[i];
    o.overN = rs.length;
    o.share = o.n === 0 ? 0 : rs.length / o.n;
    o.ratio =
      rs.length === 0
        ? 0
        : quantile(
            [...rs].sort((a, b) => a - b),
            0.5
          );
    o.ratioSe = medianSe(rs);
  });
  fillStageMedians(s.stageMonths.permitIssued, months.permitIssued);
  fillStageMedians(s.stageMonths.construction, months.construction);
  fillStageMedians(s.stageMonths.issuedToComplete, months.issuedToComplete);
  fillStageMedians(s.stageMonths.affordablePermitIssued, months.affordablePermitIssued);
  fillMedians(s.homesPerProject, homes);
  s.cohort = {
    affordable: { n: cohorts.affordable.length, mean: mean(cohorts.affordable) },
    private: { n: cohorts.private.length, mean: mean(cohorts.private) }
  };
  return s;
}

// --- the checks ---

export interface CheckLine {
  check: string;
  /** `accepted`: a miss the owner accepted (`ACCEPTED_MISSES`); it does not fail the check. */
  status: 'pass' | 'miss' | 'accepted' | 'report';
  /** The simulated statistic; null when the simulation has no project for it. */
  sim: number | null;
  simN: number;
  /** The record statistic and its tolerance; null where the records give none. */
  target: number | null;
  tol: number | null;
  /** The records' n; null where it is not known. */
  n: number | null;
  /** The sides of a stage line whose Kaplan-Meier estimate never reaches 0.5 ("no median"). */
  noMedian?: ('sim' | 'records')[];
  /** The dataset has no record for this line: it prints "no record" and is a report. */
  noRecord?: true;
  /**
   * A listed miss whose entry has a standing condition read in code: the condition's reading, by
   * the entry's ruling ids (`by`). The line is `accepted` only when it holds.
   */
  standing?: Standing & { by: string };
}

/**
 * Median months from permit issued to completion by height band, DBI raw pull (spec, Acceptance:
 * "issued to completion: 28.4, 36.8, 36.5, 33.7, 40.1 months"), on `HEIGHT_BANDS`. Reported
 * beside the two model stages summed per project; not a check (ruling F8 checks each stage).
 */
export const RAW_PULL_ISSUED_TO_COMPLETE = [28.4, 36.8, 36.5, 33.7, 40.1] as const;

const EPS = 1e-9;

/** A checked target: pass within its tolerance; miss without a simulated project. */
function judged(check: string, sim: number, simN: number, t: Target): CheckLine {
  const status = !t.checked
    ? 'report'
    : simN === 0
      ? 'miss'
      : Math.abs(sim - t.stat) <= t.tol + EPS
        ? 'pass'
        : 'miss';
  return { check, status, sim: simN === 0 ? null : sim, simN, target: t.stat, tol: t.tol, n: t.n };
}

/**
 * A share line: `judged` with two standard errors of the difference as its tolerance,
 * 2 × √(se² + p(1 − p) ÷ n), p the target share and n the line's count of starts (the target's
 * own tolerance with no start, which misses a checked target anyway).
 */
function judgedShare(check: string, sim: number, simN: number, t: Target): CheckLine {
  if (simN === 0) return judged(check, sim, simN, t);
  const tol = 2 * Math.sqrt(t.se * t.se + (t.stat * (1 - t.stat)) / simN);
  return judged(check, sim, simN, { ...t, tol });
}

/**
 * A median line: `judged` with two standard errors of the difference as its tolerance,
 * 2 × √(se_t² + se_s²): se_t the target's standard error, half its tolerance (every median
 * target's tolerance is 2 × se, `medianTarget` and `stageBandTarget`), and `simSe` the simulated
 * median's (`medianSe`).
 */
function judgedMedian(
  check: string,
  sim: number,
  simN: number,
  t: Target,
  simSe: number
): CheckLine {
  const targetSe = t.tol / 2;
  const tol = 2 * Math.sqrt(targetSe * targetSe + simSe * simSe);
  return judged(check, sim, simN, { ...t, tol });
}

const report = (
  check: string,
  sim: number | null,
  simN: number,
  target: number | null,
  n: number | null
): CheckLine => ({ check, status: 'report', sim, simN, target, tol: null, n });

/** The sides of a stage line with spells but no median; undefined when both have one. */
function noMedianSides(
  sim: SimStageMedian | undefined,
  recordsStat?: number | null
): CheckLine['noMedian'] {
  const sides: ('sim' | 'records')[] = [];
  if (sim !== undefined && sim.median === null && sim.n + sim.unfinished > 0) sides.push('sim');
  if (recordsStat === null) sides.push('records');
  return sides.length === 0 ? undefined : sides;
}

/**
 * A stage line: judged as `judged` when both sides have a median; a report when either side has
 * spells but no median. A simulation with no spell misses a checked target, as `judged`.
 */
function judgedStage(check: string, s: SimStageMedian | undefined, t: StageBandTarget): CheckLine {
  const noMedian = noMedianSides(s, t.stat);
  const simN = s?.n ?? 0;
  if (noMedian === undefined && t.stat !== null) {
    return judgedMedian(check, s?.median ?? 0, simN, { ...t, stat: t.stat }, s?.se ?? 0);
  }
  return {
    ...report(check, s?.median ?? null, simN, t.stat, t.n),
    ...(noMedian === undefined ? {} : { noMedian })
  };
}

const bandName = (upTo: number, prev: number | undefined): string =>
  upTo === 999 ? `above ${prev}` : `≤ ${upTo}`;

/**
 * Built height ÷ limit targets over the records built at or under their limit, the check's report
 * lines beside the all-record ones (the density bonus lets a start build over its limit). The same
 * `recordTargets` the calibration step runs, on those histories only.
 */
export function inLimitHeightRatio(
  histories: readonly ProjectHistory[],
  asOf: Day
): RecordTargets['heightRatio'] {
  // A history without stories or a base is kept here and dropped by recordTargets itself.
  const over = (h: ProjectHistory) =>
    h.storiesProposed !== null &&
    h.baseStoriesAtFiling !== null &&
    h.storiesProposed > h.baseStoriesAtFiling;
  const within = histories.filter((h) => !over(h));
  const none = { index: new Map(), lotAreaM2: new Uint32Array(0), baseStories: new Uint8Array(0) };
  return recordTargets(within, [], none, asOf).heightRatio;
}

/**
 * Every check of the spec's Acceptance table, simulated against the records. The height ÷ limit
 * checks are judged on every record (`targets.heightRatio`); with `inLimit` (the records at or under
 * their limit, `inLimitHeightRatio`) the same two lines per bucket print as reports. Each bucket
 * reports the share of all its records built over their limit, and each `targets.overLimit` entry
 * checks the share of starts with bonus room built over their limit and their median stories ÷
 * limit.
 */
export function checkLines(
  targets: RecordTargets,
  sim: SimStats,
  inLimit?: RecordTargets['heightRatio']
): CheckLine[] {
  const lines: CheckLine[] = [];
  const hr = targets.heightRatio;
  hr.forEach((t, i) => {
    const s = sim.heightRatio.find((b) => b.upTo === t.upTo);
    const name = `height ÷ limit ${bandName(t.upTo, hr[i - 1]?.upTo)}`;
    lines.push(judged(`${name}: mean`, s?.mean ?? 0, s?.n ?? 0, t.mean));
    lines.push(
      judgedShare(`${name}: share ≥ ${NEAR_LIMIT}`, s?.nearLimit ?? 0, s?.n ?? 0, t.nearLimit)
    );
    const n = t.mean.n;
    lines.push(report(`${name}: records over their limit`, null, 0, n ? t.overLimit / n : null, n));
    // Starts the Local Program rule bars from the bonus: the records have no like for them.
    const lp = sim.localProgram.find((b) => b.upTo === t.upTo);
    const lpN = lp?.n ?? 0;
    const lpName = `Local Program lots: ${name}`;
    lines.push(report(`${lpName}: mean`, lpN === 0 ? null : (lp?.mean ?? null), lpN, null, null));
    lines.push(
      report(
        `${lpName}: share ≥ ${NEAR_LIMIT}`,
        lpN === 0 ? null : (lp?.nearLimit ?? null),
        lpN,
        null,
        null
      )
    );
  });
  inLimit?.forEach((t, i) => {
    const s = sim.heightRatio.find((b) => b.upTo === t.upTo);
    const simN = s?.n ?? 0;
    const name = `height ÷ limit ${bandName(t.upTo, inLimit[i - 1]?.upTo)}, records within their limit`;
    const at = (x: number | undefined) => (simN === 0 ? null : (x ?? null));
    lines.push(report(`${name}: mean`, at(s?.mean), simN, t.mean.stat, t.mean.n));
    lines.push(
      report(
        `${name}: share ≥ ${NEAR_LIMIT}`,
        at(s?.nearLimit),
        simN,
        t.nearLimit.stat,
        t.nearLimit.n
      )
    );
  });
  targets.overLimit.forEach((t, i) => {
    const s = sim.overLimit.find((b) => b.upTo === t.upTo);
    const name = `over limit ${bandName(t.upTo, targets.overLimit[i - 1]?.upTo)}`;
    lines.push(judgedShare(`${name}: share of starts`, s?.share ?? 0, s?.n ?? 0, t.share));
    lines.push(
      judgedMedian(
        `${name}: median stories ÷ limit`,
        s?.ratio ?? 0,
        s?.overN ?? 0,
        t.ratio,
        s?.ratioSe ?? 0
      )
    );
  });

  const ct = targets.constructionType;
  const starts = [...sim.heightRatio, ...sim.localProgram].reduce((a, b) => a + b.n, 0);
  for (const type of ['V', 'III'] as const) {
    const over = sim.over[type];
    lines.push({
      check: `Type ${type} above ${ct.maxStories[type]} stories`,
      status: over === 0 ? 'pass' : 'miss',
      sim: over,
      simN: starts,
      target: 0,
      tol: 0,
      n: null
    });
  }
  const i8 = sim.typeI8to12;
  lines.push(
    judged('Type I share 8 to 12 stories', i8.n === 0 ? 0 : i8.k / i8.n, i8.n, ct.typeIShare8to12)
  );
  ct.byBand.forEach((t, i) => {
    const s = sim.typeByBand.find((b) => b.upTo === t.upTo);
    const name = `${bandName(t.upTo, ct.byBand[i - 1]?.upTo)} stories`;
    for (const type of ['V', 'III', 'I'] as const) {
      const simN = s?.n ?? 0;
      lines.push(
        report(
          `Type ${type} share ${name}`,
          simN === 0 ? null : s![type] / simN,
          simN,
          t.n === 0 ? null : t[type] / t.n,
          t.n
        )
      );
    }
  });

  const stages = [
    ['permitIssued', 'permit issued to construction'],
    ['construction', 'construction to completion']
  ] as const;
  for (const [key, label] of stages) {
    targets.stageMonths[key].forEach((t, i) => {
      const s = sim.stageMonths[key].find((b) => b.upTo === t.upTo);
      const name = `${label} ${bandName(t.upTo, targets.stageMonths[key][i - 1]?.upTo)} stories (months)`;
      lines.push(judgedStage(name, s, t));
    });
  }
  sim.stageMonths.affordablePermitIssued.forEach((s, i) => {
    const name = `permit issued to construction, affordable ${bandName(s.upTo, HEIGHT_BANDS[i - 1])} stories (months)`;
    const noMedian = noMedianSides(s);
    lines.push({
      ...report(name, s.median, s.n, null, null),
      ...(noMedian === undefined ? {} : { noMedian })
    });
  });
  sim.stageMonths.issuedToComplete.forEach((s, i) => {
    const name = `issued to completion ${bandName(s.upTo, HEIGHT_BANDS[i - 1])} stories (months)`;
    const noMedian = noMedianSides(s);
    lines.push({
      ...report(name, s.median, s.n, RAW_PULL_ISSUED_TO_COMPLETE[i], null),
      ...(noMedian === undefined ? {} : { noMedian })
    });
  });

  targets.homesPerProject.forEach((t, i) => {
    const s = sim.homesPerProject.find((b) => b.upTo === t.upTo);
    const name = `homes per project ${bandName(t.upTo, targets.homesPerProject[i - 1]?.upTo)} stories`;
    lines.push(judgedMedian(name, s?.median ?? 0, s?.n ?? 0, t, s?.se ?? 0));
  });

  const ll = sim.largeLotTypeI;
  lines.push(
    judged(
      'large lots, Type I at 13 or more stories',
      ll.n === 0 ? 0 : ll.k / ll.n,
      ll.n,
      targets.largeLotTypeI
    )
  );

  const c = targets.cohort;
  const sc = sim.cohort;
  lines.push(
    report(
      'height ÷ limit, affordable',
      sc.affordable.n === 0 ? null : sc.affordable.mean,
      sc.affordable.n,
      c.affordable.mean,
      c.affordable.n
    )
  );
  lines.push(
    report(
      'height ÷ limit, private',
      sc.private.n === 0 ? null : sc.private.mean,
      sc.private.n,
      c.private.mean,
      c.private.n
    )
  );
  const both = sc.affordable.n > 0 && sc.private.n > 0;
  lines.push(
    report(
      'height ÷ limit, affordable − private',
      both ? sc.affordable.mean - sc.private.mean : null,
      Math.min(sc.affordable.n, sc.private.n),
      c.diff,
      null
    )
  );
  return lines;
}

const byId = (a: { id: string }, b: { id: string }): number =>
  a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/**
 * Stage-month targets on the intervals the height-time fit uses (spec, Call: the fits and the
 * checks use the same intervals): the spells `shippedStep` builds (qualifying histories,
 * normalised, purge-censored) entered from PLANNING_START to `asOf`, as the fit selects them
 * (`spellsByBand`: open, exited and purge-censored spells unfinished at their observed length), by
 * height band, each band's target the Kaplan-Meier median of `stageBandTarget`. The calibration's
 * `recordTargets` takes the latest ten years without the purge censor, which timed `≤ 4`
 * construction differently from its fit.
 */
export function stageMonthTargets(
  histories: readonly ProjectHistory[],
  asOf: Day,
  cal: CalProfile
): RecordTargets['stageMonths'] {
  const q = histories.filter(qualifies).sort(byId);
  const norm = purgeCensor(normalise(q, asOf).norm, cal).norm;
  const { spells } = buildSpells(norm, asOf);
  const storied = storiedById(norm);
  const window: [Day, Day] = [isoToDay(PLANNING_START), asOf];
  const bands = (stage: 'permitIssued' | 'construction'): StageBandTarget[] =>
    spellsByBand(spells, storied, stage, HEIGHT_BANDS, window).flatMap((xs, i) =>
      xs.length === 0 ? [] : [stageBandTarget(HEIGHT_BANDS[i], xs)]
    );
  return { permitIssued: bands('permitIssued'), construction: bands('construction') };
}

/**
 * What the standing conditions read of a run: its rows, its window, the market rows' statistics,
 * the calibration's site draw and the recorded call sites.
 */
export function standingRunOf(o: {
  projects: readonly SimProject[];
  window: [Day, Day];
  siteDraw: StandingRun['siteDraw'];
  recordCallSites: readonly CallSite[];
}): StandingRun {
  return {
    ...o,
    market: simStats(
      o.projects.filter((p) => !p.affordable),
      o.window
    )
  };
}

/**
 * `lines` with each miss whose check is accepted marked `accepted`. An entry with a standing
 * condition (`AcceptedMiss.standing`) marks it only when the condition holds on `run`; otherwise,
 * or with no run to read, the line stays a miss and carries the question. A plain set of checks
 * accepts by key alone.
 */
export function acceptMisses(
  lines: readonly CheckLine[],
  accepted: ReadonlySet<string> | readonly AcceptedMiss[] = ACCEPTED_MISSES,
  run?: StandingRun
): CheckLine[] {
  const entries: ReadonlyMap<string, AcceptedMiss | null> =
    accepted instanceof Set
      ? new Map([...accepted].map((c) => [c, null]))
      : new Map((accepted as readonly AcceptedMiss[]).map((m) => [m.check, m]));
  return lines.map((l) => {
    if (l.status !== 'miss' || !entries.has(l.check)) return l;
    const entry = entries.get(l.check);
    if (!entry?.standing) return { ...l, status: 'accepted' };
    const by = (entry.ids ?? [entry.ruling]).join(', ');
    const standing: Standing =
      run === undefined
        ? { holds: false, notes: [], question: 'no run to read its standing condition' }
        : entry.standing(l, run, lines);
    return { ...l, status: standing.holds ? 'accepted' : 'miss', standing: { ...standing, by } };
  });
}

/** 1 when any check misses (an accepted miss does not count), else 0. */
export function recordExit(lines: readonly CheckLine[]): 0 | 1 {
  return lines.some((l) => l.status === 'miss') ? 1 : 0;
}

const num = (x: number): string =>
  Number.isInteger(x) ? x.toLocaleString('en-US') : x.toFixed(Math.abs(x) < 10 ? 3 : 1);

/** One printed line: status, check, the simulated figure and the records'. */
export function formatLine(l: CheckLine): string {
  const sim = l.sim !== null ? num(l.sim) : l.noMedian?.includes('sim') ? 'no median' : 'none';
  const target = l.noRecord
    ? 'no record'
    : l.target !== null
      ? num(l.target)
      : l.noMedian?.includes('records')
        ? 'no median'
        : '—';
  const tol = l.tol === null ? '' : ` ± ${num(l.tol)}`;
  const n = l.n === null ? '' : ` (n ${num(l.n)})`;
  return `${l.status.padEnd(8)} ${l.check}: sim ${sim} (n ${num(l.simN)}), records ${target}${tol}${n}`;
}

const NOTE = ' '.repeat(9);

/**
 * The text report's lines: each line (`formatLine`), under a line read by a standing condition its
 * reading and, when it does not hold, that it needs an owner's question; then each accepted miss
 * that now passes, and the counts.
 */
export function reportText(
  lines: readonly CheckLine[],
  accepted: readonly AcceptedMiss[] = ACCEPTED_MISSES
): string[] {
  const out: string[] = [];
  const count = (s: CheckLine['status']) => lines.filter((l) => l.status === s).length;
  for (const l of lines) {
    out.push(formatLine(l));
    const st = l.standing;
    if (st === undefined) continue;
    if (st.notes.length > 0) out.push(`${NOTE}standing (${st.by}): ${st.notes.join('; ')}`);
    if (st.question !== null)
      out.push(`${NOTE}needs an owner's question (${st.by}): ${st.question}`);
  }
  const passing = accepted.filter((m) =>
    lines.some((l) => l.check === m.check && l.status === 'pass')
  );
  for (const m of passing) out.push(`accepted miss now passes: ${m.check}`);
  out.push(
    `${count('pass')} pass, ${count('miss')} miss, ${count('accepted')} accepted, ` +
      `${count('report')} report`
  );
  return out;
}

// --- the command ---

const USAGE =
  'usage: npx tsx scripts/record-check.ts <datasetDir> | --version <v> [--from <origin>] ' +
  '[--json] [--targets <file>] [--histories <file>]';

export interface RecordIo {
  out(line: string): void;
  err(line: string): void;
}

const CONSOLE_IO: RecordIo = {
  out: (line) => console.log(line),
  err: (line) => console.error(line)
};

/**
 * Where a published version's copies of the build's files are served, by name: at their addresses
 * in the list of the simulation the manifest names, or under the version's `checks/` when it names
 * none.
 */
async function publishedCheckFiles(src: {
  version: string;
  origin: string;
}): Promise<(name: string) => string> {
  const origin = src.origin.replace(/\/+$/, '');
  const r = await fetch(`${origin}${manifestUrl(src.version)}`);
  if (!r.ok) throw new Error(`no dataset ${src.version} at ${src.origin}`);
  const { groups } = parseManifest(await r.json());
  if (!groups) return (name) => `${origin}/data/${src.version}/checks/${name}`;
  const key = groups.simulation;
  const list = await publishedList('simulation', key, { origin, fetchImpl: fetch });
  if (!list) throw new Error(`${origin}${groupListUrl('simulation', key)} is not published`);
  // A simulation's list is refused unless it has every check file.
  return (name) => `${origin}${list.checkFiles.find((f) => f.name === name)!.url}`;
}

/** The text of a build file at `at`: a path, or the address a published version serves it at. */
async function buildFileText(at: string): Promise<string> {
  if (!/^https?:/.test(at)) return readFileSync(at, 'utf8');
  const r = await fetch(at);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.text();
}

/** `project-histories.json` as the projects step wrote it. */
async function readHistories(path: string): Promise<ProjectHistoriesFile> {
  let f: ProjectHistoriesFile;
  try {
    f = JSON.parse(await buildFileText(path)) as ProjectHistoriesFile;
  } catch (e) {
    throw new Error(`no project histories at ${path} (${messageOf(e)})`, { cause: e });
  }
  if (f.schema !== 1 || !Array.isArray(f.histories))
    throw new Error(`project histories at ${path} are not schema 1`);
  return f;
}

/** `record-targets.json` as the calibration step wrote it. */
async function readTargets(path: string): Promise<RecordTargets> {
  let t: RecordTargets;
  try {
    t = JSON.parse(await buildFileText(path)) as RecordTargets;
  } catch (e) {
    throw new Error(`no record targets at ${path} (${messageOf(e)})`, { cause: e });
  }
  if (t.schema !== 1)
    throw new Error(`record targets at ${path} have schema ${String(t.schema)}, not 1`);
  return t;
}

export async function main(argv: string[], io: RecordIo = CONSOLE_IO): Promise<0 | 1 | 2> {
  const parsed = parseSourceArgs(argv, { json: 'bool', targets: 'value', histories: 'value' });
  if ('error' in parsed) {
    const missing = parsed.error.startsWith('give a dataset directory');
    io.err(`record-check: ${missing ? USAGE : `${parsed.error}; ${USAGE}`}`);
    return 2;
  }
  const { src, flags } = parsed;
  try {
    let version: string;
    if ('version' in src) version = src.version;
    else {
      try {
        version = parseManifest(
          JSON.parse(readFileSync(join(src.dir, 'manifest.json'), 'utf8'))
        ).datasetVersion;
      } catch {
        throw new Error(`no dataset at ${src.dir}`);
      }
    }
    // The build's files: where it wrote them, or where `upload` published them.
    const bothGiven = typeof flags.targets === 'string' && typeof flags.histories === 'string';
    const built =
      'version' in src && !bothGiven
        ? await publishedCheckFiles(src)
        : (name: string) => join(ROOT, 'pipeline/.cache/derived', version, name);
    const at = (given: string | true | undefined, name: string): string =>
      typeof given === 'string' ? given : built(name);
    const targetsPath = at(flags.targets, RECORD_TARGETS_JSON);
    const targets = await readTargets(targetsPath);
    const historiesPath = at(flags.histories, 'project-histories.json');
    const hf = await readHistories(historiesPath);
    if (hf.asOf !== targets.asOf) {
      throw new Error(
        `asOf differs: targets ${targetsPath} ${targets.asOf}, histories ${historiesPath} ` +
          `${hf.asOf} (not one build)`
      );
    }
    const inLimit = inLimitHeightRatio(hf.histories, hf.asOf);
    const cal = /^fixture-\d+$/.test(version) ? FIXTURE_CAL : LIVE_CAL;
    const checked: RecordTargets = {
      ...targets,
      stageMonths: stageMonthTargets(hf.histories, hf.asOf, cal)
    };
    const warnings: string[] = [];
    const worlds = await openWorlds(src, { warn: (m) => warnings.push(m) });
    const run = worlds.run(DEFAULT_POLICY4, {
      months: RECORD_MONTHS,
      series: true,
      money: true,
      ledger: true,
      events: true
    });
    const { world, timeline } = run;
    if (timeline === undefined) throw new Error('record-check: the run carries no timeline');
    const window: [Day, Day] = [
      monthFirstDay(worlds.asOf, 1),
      monthLastDay(worlds.asOf, RECORD_MONTHS)
    ];
    const { parcels } = worlds.ds.loaded.fzp;
    const projects = simProjectsOf(world, parcels, timeline, worlds.statics);
    const sim = simStats(projects, window);
    const standingRun = standingRunOf({
      projects,
      window,
      siteDraw: worlds.cal.affordable?.siteDraw ?? null,
      recordCallSites: recordCallSitesOf(worlds.ds.loaded.projects.projects)
    });
    const lines = acceptMisses(
      [...checkLines(checked, sim, inLimit), ...fundingCheckLines(run, worlds.cal)],
      ACCEPTED_MISSES,
      standingRun
    );
    for (const w of warnings) io.err(w);
    if (flags.json === true) {
      io.out(
        JSON.stringify(
          {
            datasetVersion: version,
            months: RECORD_MONTHS,
            window,
            targets: targetsPath,
            histories: historiesPath,
            sim,
            lines
          },
          null,
          2
        )
      );
    } else {
      io.out(`Dataset ${version}; records ${targets.window[0]} to ${targets.window[1]}`);
      io.out(`Current law, model months 1 to ${RECORD_MONTHS}`);
      for (const line of reportText(lines)) io.out(line);
    }
    return recordExit(lines);
  } catch (e) {
    io.err(`record-check: ${messageOf(e)}`);
    return 2;
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (e: unknown) => {
      console.error(`record-check: ${messageOf(e)}`);
      process.exitCode = 2;
    }
  );
}
