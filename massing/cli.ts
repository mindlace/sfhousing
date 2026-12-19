import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { sharedCache } from '../pipeline/lib/cache-root';
import { readLock } from '../pipeline/lib/lock';
import { flairReport } from './judge/flair';
import { measuresKey } from './judge/measures-key';
import { reportMarkdown } from './judge/report';
import { hiddenReached } from './judge/reach';
import { foldsFor, runStrategy, type StrategyRun } from './judge/run';
import { scoreRun, type StrategyScore } from './judge/score';
import { rasterize } from './geom/grid';
import { simplifyToDetail } from './geom/massing';
import { GROUPS } from './population/sample';
import { CannotRun } from './lib/cannot-run';
import { readJsonGz, writeJsonGz } from './lib/gz';
import { massingCacheDir } from './lib/paths';
import { proofCommand } from './proof/checks';
import {
  BAND_NAMES,
  PIECES_STAGE_MESSAGE,
  realControl,
  roundTripGate,
  roundTripRun,
  two,
  type RoundTripStage
} from './proof/control';
import {
  buildPopulation,
  loadAllLots,
  loadPopulation,
  populationKey,
  POPULATION_RULES_VERSION,
  writeSample
} from './population/build';
import { cutParts } from './parts/cut';
import { edgeUseOfMesh } from './mesh/open';
import { meshOfLot, writeModels, type LotMeshMode } from './mesh/models';
import { BANDS, type Population, type RealBuilding } from './population/types';
import { refit } from './strategies/refit';
import { STRATEGIES } from './strategies/registry';
import { runFileName, runsDirName } from './judge/run-files';
import { coverage, parseSizes, readTileIndex, withSizes } from './imagery/look';
import {
  keepJudged,
  keepRejudged,
  openPicksKept,
  readJudged,
  type JudgedFile,
  treeJudgedPath
} from './pairs/judged';
import {
  formsFromJudged,
  formsFromRuns,
  neighbourhoodsFromJudged,
  neighbourhoodsFromPopulation,
  newPicksPath,
  readPicks,
  servePairs,
  type PairsState
} from './pairs/server';
import {
  pairsDigest,
  parseReading,
  partnerReading,
  readerReport,
  readerReportLines,
  readReading,
  setIdentity,
  writeReading
} from './pairs/readings';
import { SHEET_BY_BAND } from './pairs/select';
import { chromiumRenderer, writePictures } from './lib/pictures';
import { makeSpotSheet, shownLots, spotPictures, spotPicturesDir, SPOT_DIR } from './pairs/spot';
import { picksSets } from './pairs/sets';
import { labelSides, SIDES } from './sides/label';
import {
  labelsDigest,
  sheetLots,
  sideSheetHtml,
  sidesReport,
  SIDES_DIR,
  type SidesSheet
} from './sides/sheet';
import { nearbyParcels } from './lib/nearby-parcels';
import {
  checkSheetFull,
  findSheet,
  sheetFilePath,
  sheetPicturesDir,
  sidesReportOf,
  takeSidesReading,
  writeSheetOnce
} from './lib/sides-files';

export { picksSets };

const USAGE =
  'usage: npx tsx massing/cli.ts build [--force] [--write-sample] | ' +
  'score [<strategy>...] [--seed <n>] [--reuse] [--group <g>] [--write-report] | pairs [--port <n>] [--new] [--strategies <a,b> --per-strategy <10|20>] [--file <path>] | spot sheet <strategy> [--group <g>] | spot pictures <set> | spot take <set> --reader <name> [--model <id>] <file> | spot leads <set> --reader <name|partner> | pairs keep [--rejudge] [--file <path>] | proof [--checks 1,2,3,4] [--file <set>] | roundtrip [--group <g>] [--stage volume|pieces] | mesh <strategy|copy|round-trip> <lot>... | flair [--run <runs dir name>] | sides sheet [--seed <n>] | sides take <sheet> --reader <name> [--model <id>] <file> | sides report <sheet> --reader <name> | imagery look [--sizes <file>] <tile-index>...';

const repoRoot = resolve(import.meta.dirname, '..');
export const SAMPLE_PATH = resolve(repoRoot, 'massing/test/sample.json');
export const REPORT_PATH = resolve(repoRoot, 'massing/data/report.md');
export const PICKS_DIR = resolve(repoRoot, 'massing/data/picks');
const LOCK_PATH = resolve(repoRoot, 'pipeline/sources.lock.json');

export { measuresKey };

/** The rules' bar: `other` holds under this share of built floor in every size band. */
export const OTHER_SHARE_BAR = 0.1;

/** `other`'s share of built floor (the raster's) in each size band, over the buildings given. */
export function otherShareByBand(buildings: readonly RealBuilding[]): number[] {
  const other = BANDS.map(() => 0);
  const total = BANDS.map(() => 0);
  for (const b of buildings) {
    const grid = rasterize(simplifyToDetail(b.massing), b.lot.outer, b.lot.streetSides);
    for (const p of cutParts(grid, b.lot).parts) {
      total[b.band] += p.floorAreaM2;
      if (p.kind === 'other') other[b.band] += p.floorAreaM2;
    }
  }
  return total.map((t, band) => (t ? other[band] / t : 0));
}

/** The parts line `build` prints. */
export function partsLine(shares: readonly number[]): string {
  const over = shares.some((s) => s >= OTHER_SHARE_BAR);
  return (
    'parts: other holds ' +
    shares.map((s, band) => `${(s * 100).toFixed(1)}% (${BANDS[band].id})`).join(', ') +
    ` of built floor; ${over ? 'a band is at 10% or more' : 'under 10% in every band'}`
  );
}

async function build(flags: string[]): Promise<number> {
  const unknown = flags.filter((f) => f !== '--force' && f !== '--write-sample');
  if (unknown.length) {
    console.error(`unknown flag: ${unknown.join(' ')}\n${USAGE}`);
    return 2;
  }
  const pop = await buildPopulation({
    rawDir: sharedCache().raw,
    lockPath: resolve(repoRoot, 'pipeline/sources.lock.json'),
    cacheDir: massingCacheDir(),
    force: flags.includes('--force'),
    out: (line) => console.log(line)
  });
  const t = pop.counts.population;
  console.log(
    `population ${t.total} (sample ${pop.buildings.length}), key ${pop.key}; removed ` +
      Object.entries(pop.counts.removals)
        .map(([reason, n]) => `${reason} ${n}`)
        .join(', ')
  );
  console.log(partsLine(otherShareByBand(pop.buildings)));
  if (flags.includes('--write-sample')) {
    writeSample(pop, SAMPLE_PATH);
    console.log(`sample written to ${SAMPLE_PATH}`);
  }
  return 0;
}

/** Typed arrays as plain arrays, so a score reads back as numbers. */
const plain = (_key: string, value: unknown): unknown =>
  ArrayBuffer.isView(value) ? Array.from(value as Float64Array) : value;

/**
 * Why `--write-report` is refused for the strategies named, or null: the committed report holds
 * every registered strategy, so a run of some of them would replace it with those alone.
 */
export function reportRefusal(ids: readonly string[]): string | null {
  const all = STRATEGIES.map((s) => s.id);
  if (ids.length === 0 || all.every((id) => ids.includes(id))) return null;
  return (
    `--write-report needs every strategy scored (${all.join(' ')}): the report would hold ` +
    `${all.filter((id) => ids.includes(id)).join(' ')} alone and replace the committed one`
  );
}

async function score(flags: string[]): Promise<number> {
  const ids: string[] = [];
  let seed = 0;
  let writeReport = false;
  let reuse = false;
  let group: number | undefined;
  for (let k = 0; k < flags.length; k++) {
    const flag = flags[k];
    if (flag === '--write-report') writeReport = true;
    else if (flag === '--reuse') reuse = true;
    else if (flag === '--group') {
      group = Number(flags[++k]);
      if (flags[k] === undefined || !Number.isInteger(group) || group < 0 || group >= GROUPS) {
        console.error(`--group takes one group, 0 to ${GROUPS - 1}\n${USAGE}`);
        return 2;
      }
    } else if (flag === '--seed') {
      seed = Number(flags[++k]);
      if (!Number.isInteger(seed) || seed < 0) {
        console.error(`--seed takes a whole number 0 or more\n${USAGE}`);
        return 2;
      }
    } else if (flag.startsWith('--')) {
      console.error(`unknown flag: ${flag}\n${USAGE}`);
      return 2;
    } else ids.push(flag);
  }
  const unknown = ids.filter((id) => !STRATEGIES.some((s) => s.id === id));
  if (unknown.length) {
    console.error(
      `unknown strategy: ${unknown.join(' ')}; strategies: ${STRATEGIES.map((s) => s.id).join(' ')}`
    );
    return 2;
  }
  if (writeReport && group !== undefined) {
    console.error('--write-report is refused with --group: the committed report holds five groups');
    return 2;
  }
  const refusal = writeReport ? reportRefusal(ids) : null;
  if (refusal) {
    console.error(refusal);
    return 2;
  }
  const chosen = ids.length ? STRATEGIES.filter((s) => ids.includes(s.id)) : [...STRATEGIES];
  const pop = loadPopulation(
    massingCacheDir(),
    populationKey(readLock(LOCK_PATH), POPULATION_RULES_VERSION)
  );
  const reachStarted = performance.now();
  const groups = group === undefined ? undefined : [group];
  const reached = foldsFor(pop)
    .filter((fold) => !groups || groups.includes(fold.group))
    .map(hiddenReached);
  const reachedIds = reached.flatMap((r) => r.ids);
  if (reachedIds.length || reached.some((r) => r.objects))
    throw new CannotRun(
      `a library reaches a hidden building: ${reachedIds.slice(0, 10).join(' ')}` +
        ` (${reached.reduce((n, r) => n + r.objects, 0)} objects)`
    );
  console.error(
    `reach: no hidden building is reachable from any library (${(
      (performance.now() - reachStarted) /
      1000
    ).toFixed(1)} s)`
  );
  const runsDir = join(massingCacheDir(), 'runs', runsDirName(pop.key, measuresKey(), seed, group));
  const scores = chosen.map((strategy) => {
    const started = performance.now();
    const file = join(runsDir, runFileName(strategy));
    if (reuse && existsSync(file)) {
      console.error(`${strategy.id}: reused ${file}`);
      return readJsonGz<{ run: StrategyRun; score: StrategyScore }>(file).score;
    }
    const run = runStrategy(pop, strategy, seed, { groups });
    const scored = scoreRun(pop, run);
    writeJsonGz(file, JSON.parse(JSON.stringify({ run, score: scored }, plain)));
    const seconds = ((performance.now() - started) / 1000).toFixed(1);
    console.error(`${strategy.id}: ${seconds} s, written to ${file}`);
    return scored;
  });
  const report = reportMarkdown(scores, pop, realControl(pop, { groups }));
  console.log(report);
  if (writeReport) {
    mkdirSync(dirname(REPORT_PATH), { recursive: true });
    writeFileSync(REPORT_PATH, report);
    console.error(`report written to ${REPORT_PATH}`);
  }
  return 0;
}

async function proof(flags: string[]): Promise<number> {
  let checks: number[] | undefined;
  let picksFile: string | undefined;
  for (let k = 0; k < flags.length; k++) {
    if (flags[k] === '--checks') {
      const value = flags[k + 1];
      if (value === undefined || value.startsWith('--')) {
        console.error(`--checks needs a value, such as 1,2,3\n${USAGE}`);
        return 2;
      }
      k++;
      checks = value.split(',').map(Number);
      if (checks.some((c) => !Number.isInteger(c))) {
        console.error(`--checks takes numbers such as 1,2,3\n${USAGE}`);
        return 2;
      }
    } else if (flags[k] === '--file') {
      const value = flags[k + 1];
      if (value === undefined || value.startsWith('--')) {
        console.error(`--file needs a value, the set of picks check 4 reads\n${USAGE}`);
        return 2;
      }
      k++;
      picksFile = resolve(value);
    } else {
      console.error(`unknown flag: ${flags[k]}\n${USAGE}`);
      return 2;
    }
  }
  if (picksFile !== undefined && !checks?.includes(4)) {
    console.error(`--file names the set check 4 reads: it goes with --checks 4\n${USAGE}`);
    return 2;
  }
  return proofCommand({
    cacheDir: massingCacheDir(),
    checks,
    picksFile,
    out: (line) => console.log(line)
  });
}

/**
 * The round trip scored beside refit on the same groups (refit's run file in `runsDir`, else run, its
 * run scored again here either way), a table by band, the builds' counts and the gate's lines, through `out`. Returns
 * 1 when the volume gate fails; the pieces stage prints and never fails.
 */
export function roundTripReport(
  pop: Population,
  runsDir: string,
  stage: RoundTripStage,
  groups: readonly number[] | undefined,
  out: (line: string) => void
): number {
  const { score: trip, tally, failures } = roundTripRun(pop, stage, { groups });
  // the folder's key does not cover the judge's code: a stored score is never read, the stored run
  // is scored again here, as the round trip is
  const file = join(runsDir, runFileName(refit));
  const refitRun = existsSync(file)
    ? readJsonGz<{ run: StrategyRun; score: StrategyScore }>(file).run
    : runStrategy(pop, refit, 0, { groups });
  const refitScore = scoreRun(pop, refitRun);
  out(`round trip (${stage}) against refit, groups ${(trip.groups ?? [0, 1, 2, 3, 4]).join(',')}`);
  out('| Band | Round trip | Refit |');
  out('| --- | ---: | ---: |');
  out(
    `| All bands | ${two(trip.tellingApart.headline.estimate)} | ` +
      `${two(refitScore.tellingApart.headline.estimate)} |`
  );
  BAND_NAMES.forEach((name, band) =>
    out(
      `| ${name} | ${two(trip.tellingApart.byBand[band].estimate)} | ` +
        `${two(refitScore.tellingApart.byBand[band].estimate)} |`
    )
  );
  out(
    `lots: ${tally.lots} built, ${failures.nothing} gave nothing, ${failures.threw} threw, ` +
      `${failures.invalid} invalid`
  );
  out(
    `builds: ${tally.lots} lots, ${tally.partsDropped} parts dropped (${tally.lotsDropping} lots), ` +
      `${tally.courtsSkipped} courts left uncut, ${tally.emptyOutlines} empty outlines, ` +
      `${tally.outlineFallbacks} outline fallbacks, ${tally.rearYardsSkipped} rear yards skipped, ` +
      `${tally.openGroundDifferences} open grounds under 90% of the layout's`
  );
  const gate = roundTripGate(trip, refitScore);
  for (const line of gate.lines) out(line);
  out(`round trip gate: ${gate.passed ? 'passed' : 'failed'}`);
  return stage === 'volume' && !gate.passed ? 1 : 0;
}

/** `roundtrip [--group <g>] [--stage volume|pieces]`. */
function roundtrip(flags: string[]): number {
  let group: number | undefined;
  let stage: RoundTripStage = 'volume';
  for (let k = 0; k < flags.length; k++) {
    if (flags[k] === '--group') {
      group = Number(flags[++k]);
      if (flags[k] === undefined || !Number.isInteger(group) || group < 0 || group >= GROUPS) {
        console.error(`--group takes one group, 0 to ${GROUPS - 1}\n${USAGE}`);
        return 2;
      }
    } else if (flags[k] === '--stage') {
      const value = flags[++k];
      if (value !== 'volume' && value !== 'pieces') {
        console.error(`--stage takes volume or pieces\n${USAGE}`);
        return 2;
      }
      stage = value;
    } else {
      console.error(`unknown flag: ${flags[k]}\n${USAGE}`);
      return 2;
    }
  }
  if (stage === 'pieces') throw new CannotRun(PIECES_STAGE_MESSAGE);
  const pop = loadTreePopulation();
  const runsDir = join(massingCacheDir(), 'runs', runsDirName(pop.key, measuresKey(), 0, group));
  return roundTripReport(pop, runsDir, stage, group === undefined ? undefined : [group], (line) =>
    console.log(line)
  );
}

export const MESH_MODELS_DIR = resolve(repoRoot, 'scratch/massing-models');

/**
 * `mesh <strategy|copy|round-trip> <lot>...`: each lot's mesh (a strategy's own, or its solids as
 * prisms; `copy` the real building; `round-trip` its layout built again) as a glb in
 * `scratch/massing-models/<way>/`, with the lines to paste in the browser console of a dev server.
 */
function mesh(flags: string[]): number {
  const [name, ...lots] = flags;
  const usage = `mesh takes: <strategy|copy|round-trip> <lot>...\n${USAGE}`;
  if (!name || name.startsWith('--') || lots.length === 0 || lots.some((l) => l.startsWith('--'))) {
    console.error(usage);
    return 2;
  }
  const way: LotMeshMode | undefined =
    name === 'copy' || name === 'round-trip' ? name : STRATEGIES.find((s) => s.id === name);
  if (!way) {
    console.error(
      `no way named ${name}: ${[...STRATEGIES.map((s) => s.id), 'copy', 'round-trip'].join(', ')}`
    );
    return 2;
  }
  const pop = loadTreePopulation();
  const byId = new Map(pop.buildings.map((b) => [b.id, b.lot]));
  const made = lots.map((lotId) => {
    const lot = byId.get(lotId);
    if (!lot) throw new CannotRun(`no building on lot ${lotId} in the population`);
    return { lot, mesh: meshOfLot(pop, way, lotId) };
  });
  const dir = join(MESH_MODELS_DIR, name);
  const { entries, paste } = writeModels(dir, made);
  made.forEach(({ mesh: m }, k) => {
    const use = edgeUseOfMesh(m);
    console.log(
      `${entries[k].lotId}: ${entries[k].triangles} triangles, ${use.open} open edges, ` +
        `${use.pinched} pinched; ${entries[k].file}`
    );
  });
  console.log(`models.json is in ${dir}\npaste in the console of npm run dev:`);
  for (const line of paste) console.log(line);
  return 0;
}

/**
 * `flair [--run <runs dir name>]`: edge flair by band for the real buildings (their massing is
 * at DETAIL already) and for each strategy's run lots, from the run files of the folder
 * (default the tree's seed 0).
 */
function flair(flags: string[]): number {
  let run: string | undefined;
  for (let k = 0; k < flags.length; k++) {
    if (flags[k] === '--run' && flags[k + 1] !== undefined && !flags[k + 1].startsWith('--'))
      run = flags[++k];
    else {
      console.error(`flair takes: [--run <runs dir name>]\n${USAGE}`);
      return 2;
    }
  }
  const pop = loadTreePopulation();
  const runsDir = join(massingCacheDir(), 'runs', run ?? runsDirName(pop.key, measuresKey(), 0));
  console.log(flairReport(pop, runsDir, (line) => console.error(line)));
  return 0;
}

/** The blind pairs page's port, beside the preview server's 4173. */
export const PAIRS_PORT = 4180;
const PREVIEW_PORT = 4173;
/** The seed the pairs' runs were scored with. */
const PAIRS_RUN_SEED = 0;

/** HEAD, with `+changes` when code under `massing/` (its data aside) differs from it. */
function treeCommit(): string {
  const git = (args: string[]): string =>
    execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8' }).trim();
  const head = git(['rev-parse', 'HEAD']);
  const changed = git(['status', '--porcelain', '--', 'massing', ':!massing/data']);
  return changed ? `${head}+changes` : head;
}

/** The seed-0 runs of the tree's judge and their scores, from the run files `score` wrote. */
export function readRuns(
  runsDir: string,
  only?: readonly string[]
): { runs: StrategyRun[]; scores: StrategyScore[] } {
  const files = STRATEGIES.filter((strategy) => !only || only.includes(strategy.id)).map(
    (strategy) => {
      const path = join(runsDir, runFileName(strategy));
      if (!existsSync(path))
        throw new CannotRun(
          `no ${strategy.id} run for these measures (${runFileName(strategy)} in ${runsDir}): ` +
            'run npx tsx massing/cli.ts score'
        );
      return readJsonGz<{ run: StrategyRun; score: StrategyScore }>(path);
    }
  );
  return { runs: files.map((f) => f.run), scores: files.map((f) => f.score) };
}

const loadTreePopulation = () =>
  loadPopulation(massingCacheDir(), populationKey(readLock(LOCK_PATH), POPULATION_RULES_VERSION));

/**
 * `pairs keep [--rejudge] [--file <path>]`: writes the judged file of a set (the newest by
 * default) from the run files it was made on, once; refused when they no longer give its pairs.
 * `--rejudge` writes the set's file for the tree's measures from the tree's seed-0 runs.
 */
function keep(flags: string[]): number {
  let file: string | undefined;
  let rejudge = false;
  for (let k = 0; k < flags.length; k++) {
    if (flags[k] === '--rejudge') rejudge = true;
    else if (flags[k] === '--file' && flags[k + 1] !== undefined && !flags[k + 1].startsWith('--'))
      file = resolve(flags[++k]);
    else {
      console.error(`pairs keep takes: [--rejudge] [--file <path>]\n${USAGE}`);
      return 2;
    }
  }
  const sets = picksSets(PICKS_DIR);
  file ??= sets[sets.length - 1];
  if (!file || !existsSync(file)) throw new CannotRun(`no set of picks at ${file ?? PICKS_DIR}`);
  const pop = loadTreePopulation();
  const keepFile = rejudge ? keepRejudged : keepJudged;
  // a rejudge reads the tree's own seed-0 runs; the first judge's file reads the picks' runs
  const { runs, scores } = readRuns(
    join(
      massingCacheDir(),
      'runs',
      rejudge ? runsDirName(pop.key, measuresKey(), PAIRS_RUN_SEED) : readPicks(file).run
    )
  );
  const path = keepFile({
    picksFile: file,
    pop,
    runs,
    scores,
    measuresKey: measuresKey(),
    seed: PAIRS_RUN_SEED,
    commit: treeCommit()
  });
  console.log(`the shapes the partner judged are kept in ${path}`);
  return 0;
}

async function pairs(flags: string[]): Promise<number> {
  if (flags[0] === 'keep') return keep(flags.slice(1));
  let port = PAIRS_PORT;
  let fresh = false;
  let file: string | undefined;
  let strategyIds: string[] | undefined;
  let perStrategy: number | undefined;
  for (let k = 0; k < flags.length; k++) {
    const flag = flags[k];
    if (flag === '--new') fresh = true;
    else if (flag === '--strategies') {
      const value = flags[++k];
      strategyIds = value === undefined || value.startsWith('--') ? [] : value.split(',');
      const known = STRATEGIES.map((s) => s.id as string);
      if (!strategyIds.length || strategyIds.some((id) => !known.includes(id))) {
        console.error(`--strategies takes strategy ids of ${known.join(', ')}\n${USAGE}`);
        return 2;
      }
    } else if (flag === '--per-strategy') {
      perStrategy = Number(flags[++k]);
      if (perStrategy !== 10 && perStrategy !== 20) {
        console.error(`--per-strategy takes 10 or 20\n${USAGE}`);
        return 2;
      }
    } else if (flag === '--port') {
      port = Number(flags[++k]);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        console.error(`--port takes a port number\n${USAGE}`);
        return 2;
      }
      if (port === PREVIEW_PORT) {
        console.error(`port ${PREVIEW_PORT} belongs to the preview server: choose another`);
        return 2;
      }
    } else if (flag === '--file') {
      file = flags[++k];
      if (file === undefined || file.startsWith('--')) {
        console.error(`--file needs a path\n${USAGE}`);
        return 2;
      }
      file = resolve(file);
    } else {
      console.error(`unknown flag: ${flag}\n${USAGE}`);
      return 2;
    }
  }
  if ((strategyIds || perStrategy !== undefined) && !fresh) {
    console.error(`--strategies and --per-strategy go with --new\n${USAGE}`);
    return 2;
  }
  if (file && existsSync(file) && (fresh || strategyIds || perStrategy !== undefined)) {
    console.error(
      `--new, --strategies and --per-strategy do not go with a --file that exists\n${USAGE}`
    );
    return 2;
  }
  const made = new Date().toISOString().slice(0, 10);
  const sets = picksSets(PICKS_DIR);
  if (!file && !fresh && sets.length) file = sets[sets.length - 1];
  if (file && existsSync(file)) {
    // a set that exists opens from its judged file: no population and no run file
    const picks = readPicks(file);
    const judged = keptJudged(file, picks);
    return await servePicks(file, picks, port, {
      file,
      formsOf: formsFromJudged(judged),
      neighbourhoodOf: neighbourhoodsFromJudged(judged, picks)
    });
  }
  const pop = loadTreePopulation();
  const run = `${pop.key}-${measuresKey()}-${PAIRS_RUN_SEED}`;
  const { runs, scores } = readRuns(join(massingCacheDir(), 'runs', run), strategyIds);
  file ??= newPicksPath(PICKS_DIR, made);
  const earlier = sets.filter((set) => set !== file);
  // a set made here keeps its shapes and the judge's scores beside it at once
  const picks = openPicksKept({
    file,
    pop,
    runs,
    scores,
    measuresKey: measuresKey(),
    seed: PAIRS_RUN_SEED,
    commit: treeCommit(),
    run,
    made,
    pairsSeed: earlier.length,
    exclude: new Set([
      ...earlier.flatMap((set) => readPicks(set).pairs.map((p) => p.lotId)),
      ...shownLots()
    ]),
    byBand: perStrategy === 20 ? SHEET_BY_BAND : undefined
  });
  return await servePicks(file, picks, port, {
    file,
    formsOf: formsFromRuns(pop, runs),
    neighbourhoodOf: neighbourhoodsFromPopulation(pop)
  });
}

/** Serves a set on the pairs page and keeps the process running until it is stopped. */
async function servePicks(
  file: string,
  picks: ReturnType<typeof readPicks>,
  port: number,
  state: PairsState
): Promise<number> {
  try {
    await servePairs({ port, state });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EADDRINUSE') {
      console.error(`port ${port} is taken: start with --port <n>`);
      return 1;
    }
    throw e;
  }
  const done = picks.picks.length;
  const total = picks.pairs.length;
  console.log(
    done >= total
      ? `all ${total} pairs picked; the answers are at http://127.0.0.1:${port}/ and the picks in ${file}`
      : `blind pairs at http://127.0.0.1:${port}/ (pair ${done + 1} of ${total}); stop with Ctrl-C`
  );
  // the server keeps the process running until it is stopped
  return new Promise<number>(() => {});
}

/** A set's judged file for the tree's measures; a set with none names the command that makes it. */
function keptJudged(file: string, picks: ReturnType<typeof readPicks>): JudgedFile {
  const path = treeJudgedPath(file, measuresKey());
  if (!existsSync(path))
    throw new CannotRun(`no judged file for ${basename(file)}: run pairs keep --file ${file}`);
  return readJudged(path, picks, file);
}

/** A set named by path, or by its file name in the spot or picks folder. */
function findSet(name: string): string {
  for (const candidate of [resolve(name), join(SPOT_DIR, name), join(PICKS_DIR, name)])
    if (existsSync(candidate) && candidate.endsWith('.json')) return candidate;
  throw new CannotRun(`no set of picks named ${name}`);
}

/**
 * `spot take <set> --reader <name> [--model <id>] <file>` keeps a reader's reading of a set;
 * `spot leads <set> --reader <name|partner>` prints how the reader did and its leads.
 */
function spotReading(sub: 'take' | 'leads', rest: string[], usage: string): number {
  const [name, ...flags] = rest;
  let reader: string | undefined;
  let model: string | undefined;
  const files: string[] = [];
  for (let k = 0; k < flags.length; k++) {
    const value = flags[k + 1];
    if (flags[k] === '--reader' && value !== undefined && !value.startsWith('--'))
      reader = flags[++k];
    else if (
      sub === 'take' &&
      flags[k] === '--model' &&
      value !== undefined &&
      !value.startsWith('--')
    )
      model = flags[++k];
    else if (sub === 'take' && !flags[k].startsWith('--')) files.push(flags[k]);
    else {
      console.error(usage);
      return 2;
    }
  }
  if (!name || name.startsWith('--') || !reader || (sub === 'take' ? files.length !== 1 : false)) {
    console.error(usage);
    return 2;
  }
  const file = findSet(name);
  const picks = readPicks(file);
  if (sub === 'take') {
    if (!existsSync(files[0])) throw new CannotRun(`no reading file at ${files[0]}`);
    const path = writeReading(file, {
      set: setIdentity(file),
      pairsDigest: pairsDigest(picks),
      reader,
      model: model ?? null,
      read: new Date().toISOString(),
      picks: parseReading(readFileSync(files[0], 'utf8'), picks)
    });
    console.log(`the reading is kept in ${path}`);
    return 0;
  }
  const judged = keptJudged(file, picks);
  const partner = reader === 'partner';
  if (partner && picks.picks.length === 0) throw new CannotRun(`${basename(file)} holds no picks`);
  const report = readerReport(
    picks,
    judged,
    partner ? partnerReading(picks) : readReading(file, reader).picks,
    !partner && picks.picks.length ? picks.picks : undefined
  );
  for (const line of readerReportLines(reader, report)) console.log(line);
  return 0;
}

/**
 * `spot sheet <strategy> [--group <g>]` makes a sheet of 20 blind pairs of one strategy's seed-0
 * run and draws its pictures; `spot pictures <set>` draws any set's pictures again.
 */
async function spot(flags: string[]): Promise<number> {
  const [sub, ...rest] = flags;
  const usage =
    `spot takes: sheet <strategy> [--group <g>] | pictures <set> | ` +
    `take <set> --reader <name> [--model <id>] <file> | leads <set> --reader <name|partner>\n${USAGE}`;
  const render = async (file: string, picks: ReturnType<typeof readPicks>): Promise<void> => {
    const judged = keptJudged(file, picks);
    const folder = spotPicturesDir(file);
    const renderer = await chromiumRenderer();
    try {
      await spotPictures(picks, judged, folder, renderer.render);
    } finally {
      await renderer.close();
    }
    console.log(`the pictures of ${file} are in ${folder}`);
  };
  if (sub === 'pictures') {
    if (rest.length !== 1 || rest[0].startsWith('--')) {
      console.error(usage);
      return 2;
    }
    const file = findSet(rest[0]);
    await render(file, readPicks(file));
    return 0;
  }
  if (sub === 'take' || sub === 'leads') return spotReading(sub, rest, usage);
  const id = rest[0];
  let group: number | null = null;
  if (sub !== 'sheet' || !id || id.startsWith('--')) {
    console.error(usage);
    return 2;
  }
  for (let k = 1; k < rest.length; k++) {
    if (rest[k] === '--group' && rest[k + 1] !== undefined) {
      group = Number(rest[++k]);
      if (!Number.isInteger(group) || group < 0 || group >= GROUPS) {
        console.error(`--group takes a hidden group, 0 to ${GROUPS - 1}\n${USAGE}`);
        return 2;
      }
    } else {
      console.error(usage);
      return 2;
    }
  }
  const strategy = STRATEGIES.find((s) => s.id === id);
  if (!strategy) {
    console.error(`unknown strategy: ${id}\n${USAGE}`);
    return 2;
  }
  const pop = loadTreePopulation();
  const dirName = runsDirName(pop.key, measuresKey(), PAIRS_RUN_SEED, group);
  const path = join(massingCacheDir(), 'runs', dirName, runFileName(strategy));
  if (!existsSync(path))
    throw new CannotRun(
      `no ${id} run for these measures (${runFileName(strategy)} in ${dirName}): run ` +
        `npx tsx massing/cli.ts score ${id}${group === null ? '' : ` --group ${group}`}`
    );
  const kept = readJsonGz<{ run: StrategyRun; score: StrategyScore }>(path);
  const file = makeSpotSheet({
    dir: SPOT_DIR,
    pop,
    run: kept.run,
    score: kept.score,
    measuresKey: measuresKey(),
    seed: PAIRS_RUN_SEED,
    group,
    commit: treeCommit(),
    made: new Date().toISOString().slice(0, 10),
    exclude: shownLots()
  });
  console.log(`the sheet is ${file}`);
  await render(file, readPicks(file));
  return 0;
}

const SIDES_USAGE =
  'sides takes: sheet [--seed <n>] | take <sheet> --reader <name> [--model <id>] <file> | ' +
  `report <sheet> --reader <name>\n${USAGE}`;

/**
 * `sides sheet [--seed n]` makes the 60-lot sheet of side labels and draws it; `sides take`
 * keeps a reader's reading of it, once; `sides report` prints the reading's report (exit 1 on FAIL).
 */
async function sides(flags: string[]): Promise<number> {
  const [sub, ...rest] = flags;
  if (sub === 'sheet') {
    let seed = 0;
    for (let k = 0; k < rest.length; k++) {
      if (rest[k] === '--seed' && rest[k + 1] !== undefined && /^\d+$/.test(rest[k + 1]))
        seed = Number(rest[++k]);
      else {
        console.error(SIDES_USAGE);
        return 2;
      }
    }
    const pop = loadTreePopulation();
    const made = new Date().toISOString().slice(0, 10);
    const file = sheetFilePath(SIDES_DIR, made, seed);
    if (existsSync(file)) throw new CannotRun(`${file} is kept already: it is never written again`);
    const picked = sheetLots(pop, seed);
    checkSheetFull(picked, pop);
    const byId = new Map(pop.buildings.map((b) => [b.lot.id, b.lot]));
    const labelled = picked.map((p) => labelSides(byId.get(p.lotId)!));
    const nearby = await nearbyParcels(
      pop.key,
      labelled.map((l) => l.lot)
    );
    const lots = picked.map((p, k) => ({
      lotId: p.lotId,
      pattern: p.pattern,
      sides: labelled[k].sides.map((s) => s.label)
    }));
    const sheet: SidesSheet = { made, seed, rules: SIDES, labelsDigest: labelsDigest(lots), lots };
    const folder = sheetPicturesDir(massingCacheDir(), made, seed);
    const renderer = await chromiumRenderer();
    try {
      await writePictures(
        labelled.map((l, k) => ({
          name: `lot-${String(k + 1).padStart(2, '0')}`,
          html: sideSheetHtml(l, nearby.get(l.lot.id) ?? [])
        })),
        folder,
        renderer.render,
        { widthPx: 960, heightPx: 1100 }
      );
    } finally {
      await renderer.close();
    }
    writeSheetOnce(file, sheet);
    console.log(`the sheet is ${file}\nthe pictures are in ${folder}`);
    return 0;
  }
  if (sub === 'take' || sub === 'report') {
    const [name, ...more] = rest;
    let reader: string | undefined;
    let model: string | undefined;
    const files: string[] = [];
    for (let k = 0; k < more.length; k++) {
      const value = more[k + 1];
      if (more[k] === '--reader' && value !== undefined && !value.startsWith('--'))
        reader = more[++k];
      else if (sub === 'take' && more[k] === '--model' && value && !value.startsWith('--'))
        model = more[++k];
      else if (sub === 'take' && !more[k].startsWith('--')) files.push(more[k]);
      else {
        console.error(SIDES_USAGE);
        return 2;
      }
    }
    if (!name || name.startsWith('--') || !reader || (sub === 'take' && files.length !== 1)) {
      console.error(SIDES_USAGE);
      return 2;
    }
    const sheetFile = findSheet(name, SIDES_DIR);
    if (sub === 'take') {
      if (!existsSync(files[0])) throw new CannotRun(`no reading file at ${files[0]}`);
      const path = takeSidesReading(
        sheetFile,
        reader,
        model ?? null,
        readFileSync(files[0], 'utf8')
      );
      console.log(`the reading is kept in ${path}`);
      return 0;
    }
    const done = sidesReportOf(sheetFile, reader, sidesReport);
    console.log(done.text);
    return done.pass ? 0 : 1;
  }
  console.error(SIDES_USAGE);
  return 2;
}

/** Prints, per tile index, how many population lots one tile holds whole and which tiles. */
async function imagery(flags: string[]): Promise<number> {
  const [sub, ...rest] = flags;
  const files: string[] = [];
  let sizesFile: string | undefined;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--sizes') sizesFile = rest[++i];
    else files.push(rest[i]);
  }
  if (sub !== 'look' || files.length === 0 || (rest.includes('--sizes') && !sizesFile)) {
    console.error(`imagery takes: look [--sizes <file>] <tile-index>...\n${USAGE}`);
    return 2;
  }
  if (sizesFile && !existsSync(sizesFile)) throw new CannotRun(`no sizes file at ${sizesFile}`);
  const sizes = sizesFile ? parseSizes(readFileSync(sizesFile, 'utf8')) : new Map<string, number>();
  const lots = loadAllLots(
    massingCacheDir(),
    populationKey(readLock(LOCK_PATH), POPULATION_RULES_VERSION)
  );
  for (const file of files) {
    if (!existsSync(file)) throw new CannotRun(`no tile index at ${file}`);
    const result = coverage(lots, withSizes(await readTileIndex(file), sizes));
    const known = result.tiles.filter((t) => t.bytes !== null);
    const totalBytes = known.reduce((sum, t) => sum + (t.bytes ?? 0), 0);
    const unsized = result.tiles.length - known.length;
    console.log(
      `${file}: ${result.covered} of ${result.of} lots covered (${(result.share * 100).toFixed(1)}%)`
    );
    for (const tile of result.tiles) {
      console.log(
        `  ${tile.name}  ${tile.bytes === null ? 'size not given' : `${tile.bytes} bytes`}  ${tile.lots} lots`
      );
    }
    console.log(
      `  ${result.tiles.length} tiles, ${totalBytes} bytes` +
        (unsized ? ` (${unsized} without a size)` : '')
    );
  }
  return 0;
}

/** Runs one command and returns the exit code: 0 ran, 1 a check or fetch failed, 2 could not run. */
export async function main(argv: string[]): Promise<number> {
  const [command, ...flags] = argv;
  try {
    if (command === 'build') return await build(flags);
    if (command === 'score') return await score(flags);
    if (command === 'pairs') return await pairs(flags);
    if (command === 'spot') return await spot(flags);
    if (command === 'sides') return await sides(flags);
    if (command === 'proof') return await proof(flags);
    if (command === 'roundtrip') return roundtrip(flags);
    if (command === 'mesh') return mesh(flags);
    if (command === 'flair') return flair(flags);
    if (command === 'imagery') return await imagery(flags);
    console.error(command ? `unknown command: ${command}\n${USAGE}` : USAGE);
    return 2;
  } catch (e) {
    if (e instanceof CannotRun) {
      console.error(e.message);
      return 2;
    }
    throw e;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      console.error(e instanceof Error ? e.message : String(e));
      process.exit(2);
    }
  );
}
