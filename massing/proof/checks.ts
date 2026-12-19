import { existsSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { readLock } from '../../pipeline/lib/lock';
import { checkPartner } from '../pairs/agreement';
import { judgedScores, readJudged, treeJudgedPath } from '../pairs/judged';
import { readPicks } from '../pairs/server';
import { newestFinishedPicks } from '../pairs/sets';
import { measuresKey } from '../judge/measures-key';
import type { Interval } from '../judge/bootstrap';
import { runStrategy } from '../judge/run';
import { scoreRun, subsetInterval, type StrategyScore } from '../judge/score';
import { CannotRun } from '../lib/cannot-run';
import { MEASURES, type DamageKind } from '../measures';
import { loadPopulation, populationKey, POPULATION_RULES_VERSION } from '../population/build';
import { GROUPS } from '../population/sample';
import type { Population } from '../population/types';
import { today } from '../strategies/today';
import {
  meshPathRun,
  pathControl,
  realControl,
  type MeshPathLot,
  type MeshPathReading
} from './control';
import { DAMAGE_SHARES, DAMAGES, damagedScore, type DamageId } from './damage';

export interface CheckResult {
  check: 1 | 2 | 3 | 4;
  passed: boolean;
  lines: string[];
  /** Check 4 only: the lines are for a judge other than the tree's, which is unchecked. */
  unchecked?: string;
}

/** Real against real, overall. */
const CONTROL_RANGE = { low: 0.45, high: 0.55 };
/** Four bands checked at once: each band's interval widened from 95% to 98.75%. */
const CONTROL_BAND_LEVEL = 0.9875;
/** A lot's mesh path ground and floor are in when within this share of the reference's (the real solids tidied twice). */
const MESH_PATH_KEPT = 0.01;
/** The share of lots that may be out of `MESH_PATH_KEPT`. */
export const MESH_AREA_LOTS_OUT_SHARE = 0.005;
/** No lot may be out by more than this share (a lot with no number counts as out by more). */
export const MESH_AREA_WORST = 0.1;
/** Today's generator, overall. */
const TODAY_AT_LEAST = 0.9;
/** A measure of the damage's kind must be among this many top giveaways at share 1. */
const TOP_GIVEAWAYS = 3;
const KIND_OF: Partial<Record<DamageId, DamageKind>> = {
  'fill-courts': 'court',
  'level-roofs': 'roof',
  'push-front': 'street',
  'straighten-faces': 'face',
  'clear-roofs': 'roof-part',
  'shuffle-parts': 'symmetry'
};
/** For these kinds every measure of the kind must be among the top giveaways, not one. */
const EVERY_OF_KIND: readonly DamageKind[] = ['face', 'roof-part', 'symmetry'];
/** The checks run when none are named: check 4 needs the partner's picks, so it is asked for. */
const DEFAULT_CHECKS = [1, 2, 3];
/** The source the partner's picks are made on (the one source the judge runs on). */
const STRATEGY_SOURCE = 'building-boxes';
/** The seed the proof runs today's generator at. */
const PROOF_SEED = 0;

const repoRoot = resolve(import.meta.dirname, '../..');
const PICKS_DIR = resolve(repoRoot, 'massing/data/picks');

const two = (value: number): string => (Number.isFinite(value) ? value.toFixed(2) : '–');
const range = (i: Interval): string => `${two(i.low)} to ${two(i.high)}`;
const BAND_NAMES = ['under 500 m²', '500 to 3,000 m²', '3,000 to 10,000 m²', '10,000 m² or more'];
const bandName = (band: number): string => BAND_NAMES[band];

/** A band's telling apart with a block interval at `level`; none when the band has no pairs. */
function bandInterval(score: StrategyScore, band: number, level: number): Interval | null {
  const interval = subsetInterval(score.rows, score.scores, (row) => row.band === band, { level });
  return Number.isFinite(interval.estimate) ? interval : null;
}

const inRange = (value: number): boolean =>
  value >= CONTROL_RANGE.low && value <= CONTROL_RANGE.high;

/**
 * Check 1, two controls. Real against real reads 0.45 to 0.55 overall and each band's 98.75%
 * interval holds 0.50. The path control, the real buildings' copies sent down the path every
 * strategy takes, reads 0.45 to 0.55 overall and in each band. The mesh path control, the same
 * copies made a mesh and flattened back, reads the same and keeps every lot's ground and floor
 * within 1% of the real building's.
 */
export function checkControl(
  control: StrategyScore,
  path: StrategyScore,
  meshPath: MeshPathReading
): CheckResult {
  const headline = control.tellingApart.headline.estimate;
  const overall = inRange(headline);
  const lines = [
    `overall ${two(headline)} (${range(control.tellingApart.headline)}), needs 0.45 to 0.55: ` +
      (overall ? 'holds' : 'out')
  ];
  let bands = true;
  for (const band of [0, 1, 2, 3]) {
    const interval = bandInterval(control, band, CONTROL_BAND_LEVEL);
    const holds = interval !== null && interval.low <= 0.5 && interval.high >= 0.5;
    bands &&= holds;
    lines.push(
      interval
        ? `${bandName(band)}: ${two(interval.estimate)}, 98.75% interval ${range(interval)}, ` +
            (holds ? 'holds 0.50' : 'leaves out 0.50')
        : `${bandName(band)}: no pairs`
    );
  }
  const pathHeadline = path.tellingApart.headline;
  const pathBands = path.tellingApart.byBand.map((b) => b.estimate);
  // every copy must reach the judge: a lot dropped would hide what the path does to it
  const { nothing, judgeFailures } = path.guards;
  const whole = nothing === 0 && judgeFailures === 0;
  const pathHolds = whole && inRange(pathHeadline.estimate) && pathBands.every(inRange);
  lines.push(
    `path ${two(pathHeadline.estimate)} (${range(pathHeadline)})` +
      pathBands.map((v, band) => `; ${bandName(band)} ${two(v)}`).join('') +
      `, needs 0.45 to 0.55 overall and in each band and every lot scored` +
      (whole ? '' : ` (${nothing} gave nothing, the judge failed on ${judgeFailures})`) +
      `: ${pathHolds ? 'holds' : 'out'}`
  );
  const meshHeadline = meshPath.score.tellingApart.headline;
  const meshBands = meshPath.score.tellingApart.byBand.map((b) => b.estimate);
  const { nothing: meshNothing, judgeFailures: meshFailures } = meshPath.score.guards;
  const meshWhole = meshNothing === 0 && meshFailures === 0;
  const meshReads = meshWhole && inRange(meshHeadline.estimate) && meshBands.every(inRange);
  const worstOff = (lot: MeshPathLot): number =>
    Math.max(Math.abs(lot.groundOff), Math.abs(lot.floorOff), 0) || 0;
  const readable = (lot: MeshPathLot): boolean =>
    Number.isFinite(lot.groundOff) && Number.isFinite(lot.floorOff);
  const drifted = meshPath.lots
    .filter((lot) => !(readable(lot) && worstOff(lot) <= MESH_PATH_KEPT))
    .sort((a, b) => Number(readable(a)) - Number(readable(b)) || worstOff(b) - worstOff(a));
  const outShare = meshPath.lots.length ? drifted.length / meshPath.lots.length : 0;
  const farOut = drifted.filter((lot) => !readable(lot) || worstOff(lot) > MESH_AREA_WORST);
  const areaHolds = outShare <= MESH_AREA_LOTS_OUT_SHARE && farOut.length === 0;
  const percent = (share: number): string =>
    Number.isFinite(share) ? `${(share * 100).toFixed(2)}%` : '–';
  lines.push(
    `mesh path ${two(meshHeadline.estimate)} (${range(meshHeadline)})` +
      meshBands.map((v, band) => `; ${bandName(band)} ${two(v)}`).join('') +
      `, needs 0.45 to 0.55 overall and in each band and every lot scored` +
      (meshWhole ? '' : ` (${meshNothing} gave nothing, the judge failed on ${meshFailures})`) +
      `: ${meshReads ? 'holds' : 'out'}`,
    `mesh path ground and floor within 1% of the real solids tidied twice: ${drifted.length} of ` +
      `${meshPath.lots.length} lots out (${percent(outShare)}), needs at most ` +
      `${MESH_AREA_LOTS_OUT_SHARE * 100}% and none over ${MESH_AREA_WORST * 100}%: ` +
      (areaHolds ? 'holds' : 'out'),
    ...drifted.map(
      (lot) => `  ${lot.lotId}: ground ${percent(lot.groundOff)}, floor ${percent(lot.floorOff)}`
    )
  );
  return {
    check: 1,
    passed: overall && bands && pathHolds && meshReads && areaHolds,
    lines
  };
}

/** Check 2: today's generator is told apart at 0.90 or more overall. */
export function checkToday(score: StrategyScore): CheckResult {
  const headline = score.tellingApart.headline;
  const passed = headline.estimate >= TODAY_AT_LEAST;
  return {
    check: 2,
    passed,
    lines: [
      `${score.strategy} ${two(headline.estimate)} (${range(headline)}), needs 0.90 or more` +
        score.tellingApart.byBand
          .map((b, band) => `; ${bandName(band)} ${two(b.estimate)}`)
          .join('')
    ]
  };
}

const strictly = (values: number[], rising: boolean): boolean =>
  values.every((v) => Number.isFinite(v)) &&
  values.every((v, k) => k === 0 || (rising ? v > values[k - 1] : v < values[k - 1]));

/**
 * Check 3: for each damage, at shares 0.25, 0.5 and 1, telling apart rises and variety falls
 * (point estimates, strictly); for courts, roofs and fronts a measure of that kind is among the
 * top three giveaways at share 1, and for faces, small roof parts and symmetry every measure of
 * that kind is.
 */
export function checkDamage(scores: Record<DamageId, StrategyScore[]>): CheckResult {
  let passed = true;
  const lines: string[] = [];
  for (const id of DAMAGES) {
    const byShare = scores[id];
    if (!byShare || byShare.length !== DAMAGE_SHARES.length)
      throw new Error(`check 3 needs ${DAMAGE_SHARES.length} shares of ${id}`);
    const telling = byShare.map((s) => s.tellingApart.headline.estimate);
    const variety = byShare.map((s) => s.variety.estimate);
    const rises = strictly(telling, true);
    const falls = strictly(variety, false);
    const kind = KIND_OF[id];
    const top = byShare[byShare.length - 1].giveaways.slice(0, TOP_GIVEAWAYS);
    const topIds = new Set(top.map((g) => g.measure as string));
    const ofKind = MEASURES.filter((m) => m.damage === kind);
    const missing =
      kind !== undefined && EVERY_OF_KIND.includes(kind)
        ? ofKind.filter((m) => !topIds.has(m.id)).map((m) => m.id)
        : [];
    const tagged =
      kind !== undefined &&
      (EVERY_OF_KIND.includes(kind) ? !missing.length : ofKind.some((m) => topIds.has(m.id)));
    const named = kind === undefined || tagged;
    passed &&= rises && falls && named;
    const pairs = byShare[0].rows.length / 2;
    lines.push(
      `${id} (${pairs} buildings): telling apart ${telling.map(two).join(', ')} ` +
        (rises ? 'rising' : 'not rising') +
        `; variety ${variety.map(two).join(', ')} ${falls ? 'falling' : 'not falling'}` +
        `; top three at 1: ${top.map((g) => `${g.measure} ${two(g.separation)}`).join(', ')}` +
        (kind ? (tagged ? ` (a ${kind} measure)` : ` (no ${kind} measure)`) : '') +
        missing.map((id) => `; ${id} not in the top three`).join('')
    );
  }
  return { check: 3, passed, lines };
}

function loadCurrentPopulation(cacheDir: string): Population {
  const lockPath = resolve(repoRoot, 'pipeline/sources.lock.json');
  if (!existsSync(lockPath)) throw new CannotRun(`no lock at ${lockPath}`);
  return loadPopulation(cacheDir, populationKey(readLock(lockPath), POPULATION_RULES_VERSION));
}

/** Check 3's scores: every damage at every share. */
export function damageScores(pop: Population): Record<DamageId, StrategyScore[]> {
  return Object.fromEntries(
    DAMAGES.map((id) => [id, DAMAGE_SHARES.map((share) => damagedScore(pop, id, share))])
  ) as Record<DamageId, StrategyScore[]>;
}

/** The keys of the judge the tree builds: a judged file of other keys checked another judge. */
export interface TreeKeys {
  populationKey: string;
  measuresKey: string;
}

function treeKeys(): TreeKeys {
  const lockPath = resolve(repoRoot, 'pipeline/sources.lock.json');
  if (!existsSync(lockPath)) throw new CannotRun(`no lock at ${lockPath}`);
  return {
    populationKey: populationKey(readLock(lockPath), POPULATION_RULES_VERSION),
    measuresKey: measuresKey()
  };
}

const shortKey = (key: string): string => key.slice(0, 8);
const judgeOf = (keys: TreeKeys): string =>
  `population ${shortKey(keys.populationKey)}, measures ${keys.measuresKey}`;

/**
 * Check 4 on the picks file and the judged file kept beside it: the shapes the partner judged
 * and the judge's scores of their runs. The cache is never read. When the tree's judge has
 * other keys than the kept one, the result is the kept judge's, with `unchecked` saying so.
 */
export function partnerCheck(picksFile: string, tree: TreeKeys): CheckResult {
  const picks = readPicks(picksFile);
  const path = treeJudgedPath(picksFile, tree.measuresKey);
  if (!existsSync(path))
    throw new CannotRun(
      `check 4 reads the shapes the partner judged from ${path}, and there is none: ` +
        `npx tsx massing/cli.ts pairs keep --file ${picksFile} writes it, from the run files ` +
        `(runs/${picks.run}/) of the commit the picks were made at`
    );
  const judged = readJudged(path, picks, picksFile);
  if (
    /-g\d+$/.test(judged.run) ||
    judged.scores.some((score) => (score.groups?.length ?? GROUPS) < GROUPS)
  )
    throw new CannotRun(
      `check 4 reads the judge scored on all ${GROUPS} hidden groups, and ${path} is scored ` +
        `on fewer (${judged.run}): a one-group sheet is read by the spot commands, not the proof`
    );
  if (new Set(picks.pairs.map((p) => p.strategy)).size < 2)
    throw new CannotRun(
      `check 4 compares strategies, and ${picksFile} names fewer than two: ` +
        'a one-strategy sheet has no pair of strategies to check'
    );
  const result = checkPartner(picks, judgedScores(judged));
  const lines = [`judge: ${judgeOf(judged)}, commit ${judged.commit.slice(0, 9)}`, ...result.lines];
  const current =
    judged.populationKey === tree.populationKey && judged.measuresKey === tree.measuresKey;
  return current
    ? { ...result, lines }
    : {
        ...result,
        lines,
        unchecked:
          `these lines are for the judge as it was (${judgeOf(judged)}); ` +
          `the current judge (${judgeOf(tree)}) has not been checked against these picks`
      };
}

/**
 * Runs the checks named, in order, on the built population, one line per result. A check that
 * fails stops the run: nothing after it starts. Exit 0 all passed, 1 a check failed, 2 check 4
 * was of a judge other than the tree's (its lines printed, the current judge unchecked); a check
 * that cannot run (no population, check 4 with no picks or no judged file) throws `CannotRun`.
 */
export async function proofCommand(opts: {
  cacheDir: string;
  /** None named: checks 1 to 3, until check 4 is built. */
  checks?: number[];
  /** Where the partner's picks are, for check 4. */
  picksDir?: string;
  /** Check 4 on this set (any folder) instead of the newest finished set under picksDir. */
  picksFile?: string;
  /** The tree's judge, for check 4: read from the lock and the measures when not given. */
  tree?: TreeKeys;
  out: (l: string) => void;
}): Promise<number> {
  const named = opts.checks ?? DEFAULT_CHECKS;
  const unknown = named.filter((c) => ![1, 2, 3, 4].includes(c));
  if (unknown.length) throw new CannotRun(`no check ${unknown.join(', ')}: checks are 1 to 4`);
  if (opts.picksFile !== undefined && !named.includes(4))
    throw new CannotRun('--file names the set check 4 reads: it goes with --checks 4');
  if (opts.picksFile !== undefined && !existsSync(opts.picksFile))
    throw new CannotRun(`no set of picks at ${opts.picksFile}`);
  const picksFile = named.includes(4)
    ? (opts.picksFile ?? newestFinishedPicks(opts.picksDir ?? PICKS_DIR, STRATEGY_SOURCE))
    : null;
  if (opts.picksFile !== undefined) opts.out(`check 4 reads ${basename(opts.picksFile)}`);
  if (!opts.checks) opts.out('checks 1 to 3 run: check 4 needs --checks 4');
  // check 4 reads only the picks and their judged file: no population is loaded for it alone
  const pop = named.some((c) => c !== 4) ? loadCurrentPopulation(opts.cacheDir) : null;
  const checks = [...new Set(named)].sort((a, b) => a - b);
  for (const [k, check] of checks.entries()) {
    const started = performance.now();
    const result =
      check === 1
        ? checkControl(realControl(pop!), pathControl(pop!), meshPathRun(pop!))
        : check === 2
          ? checkToday(scoreRun(pop!, runStrategy(pop!, today, PROOF_SEED)))
          : check === 3
            ? checkDamage(damageScores(pop!))
            : partnerCheck(picksFile!, opts.tree ?? treeKeys());
    const seconds = ((performance.now() - started) / 1000).toFixed(1);
    const which = result.unchecked ? ' for the judge as it was' : '';
    opts.out(`check ${check} ${result.passed ? 'passed' : 'failed'}${which} (${seconds} s)`);
    for (const line of result.lines) opts.out(`  ${line}`);
    if (result.unchecked) {
      opts.out(result.unchecked);
      return 2;
    }
    if (!result.passed) {
      const rest = checks.slice(k + 1);
      if (rest.length) opts.out(`checks ${rest.join(', ')} not run: check ${check} failed`);
      return 1;
    }
  }
  return 0;
}
