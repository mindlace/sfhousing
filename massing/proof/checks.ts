import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { readLock } from '../../pipeline/lib/lock';
import { checkPartner } from '../pairs/agreement';
import { readPicks } from '../pairs/server';
import type { Interval } from '../judge/bootstrap';
import { runStrategy } from '../judge/run';
import { scoreRun, subsetInterval, type StrategyScore } from '../judge/score';
import { CannotRun } from '../lib/cannot-run';
import { readJsonGz } from '../lib/gz';
import { MEASURES, type DamageKind } from '../measures';
import { loadPopulation, populationKey, POPULATION_RULES_VERSION } from '../population/build';
import type { Population } from '../population/types';
import { STRATEGIES } from '../strategies/registry';
import { today } from '../strategies/today';
import { pathControl, realControl } from './control';
import { DAMAGE_SHARES, DAMAGES, damagedScore, type DamageId } from './damage';

export interface CheckResult {
  check: 1 | 2 | 3 | 4;
  passed: boolean;
  lines: string[];
}

/** Real against real, overall. */
const CONTROL_RANGE = { low: 0.45, high: 0.55 };
/** Four bands checked at once: each band's interval widened from 95% to 98.75%. */
const CONTROL_BAND_LEVEL = 0.9875;
/** Today's generator, overall. */
const TODAY_AT_LEAST = 0.9;
/** A measure of the damage's kind must be among this many top giveaways at share 1. */
const TOP_GIVEAWAYS = 3;
const KIND_OF: Partial<Record<DamageId, DamageKind>> = {
  'fill-courts': 'court',
  'level-roofs': 'roof',
  'push-front': 'street'
};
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
 * strategy takes, reads 0.45 to 0.55 overall and in each band.
 */
export function checkControl(control: StrategyScore, path: StrategyScore): CheckResult {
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
  return { check: 1, passed: overall && bands && pathHolds, lines };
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
 * top three giveaways at share 1.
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
    const tagged = top.some((g) => MEASURES.find((m) => m.id === g.measure)?.damage === kind);
    const named = kind === undefined || tagged;
    passed &&= rises && falls && named;
    const pairs = byShare[0].rows.length / 2;
    lines.push(
      `${id} (${pairs} buildings): telling apart ${telling.map(two).join(', ')} ` +
        (rises ? 'rising' : 'not rising') +
        `; variety ${variety.map(two).join(', ')} ${falls ? 'falling' : 'not falling'}` +
        `; top three at 1: ${top.map((g) => `${g.measure} ${two(g.separation)}`).join(', ')}` +
        (kind ? (tagged ? ` (a ${kind} measure)` : ` (no ${kind} measure)`) : '')
    );
  }
  return { check: 3, passed, lines };
}

/** The picks files of a source in a folder, oldest first: `<made>[-<n>]-<source>.json`. */
function picksFiles(dir: string, source: string): string[] {
  if (!existsSync(dir)) return [];
  const pattern = new RegExp(`^(\\d{4}-\\d{2}-\\d{2})(?:-(\\d+))?-${source}\\.json$`);
  const order = (name: string): [string, number] => {
    const m = name.match(pattern)!;
    return [m[1], Number(m[2] ?? 1)];
  };
  return readdirSync(dir)
    .filter((name) => pattern.test(name))
    .sort((a, b) => {
      const [madeA, nA] = order(a);
      const [madeB, nB] = order(b);
      return madeA < madeB ? -1 : madeA > madeB ? 1 : nA - nB;
    })
    .map((name) => join(dir, name));
}

/** The partner's picks on a source: the newest set, or none. */
export function newestPicks(dir: string, source: string): string | null {
  return picksFiles(dir, source).at(-1) ?? null;
}

/** The strategies' scores of the run the picks name, from its run files (seed 0 scored them). */
function scoresOfRun(cacheDir: string, run: string, strategies: string[]): StrategyScore[] {
  return strategies.map((id) => {
    const path = join(cacheDir, 'runs', run, `${id}.json.gz`);
    if (!existsSync(path))
      throw new CannotRun(`no ${id} run at ${path}: run npx tsx massing/cli.ts score`);
    const { score } = readJsonGz<{ score: StrategyScore }>(path);
    // a score is stored as plain JSON: its arrays come back as numbers
    return {
      ...score,
      scores: Float64Array.from(score.scores),
      rows: score.rows.map((row) => ({ ...row, x: Float64Array.from(row.x) }))
    };
  });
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

/** Check 4: the picks file, and every strategy's scores from the run it names. */
function partnerCheck(cacheDir: string, picksFile: string): CheckResult {
  const picks = readPicks(picksFile);
  const named = new Set(picks.pairs.map((p) => p.strategy));
  const strategies = STRATEGIES.map((s) => s.id).filter((id) => named.has(id));
  return checkPartner(picks, scoresOfRun(cacheDir, picks.run, strategies));
}

/**
 * Runs the checks named, in order, on the built population, one line per result. A check that
 * fails stops the run: nothing after it starts. Exit 0 all passed, 1 a check failed; a check
 * that cannot run (no population, check 4 with no picks) throws `CannotRun`.
 */
export async function proofCommand(opts: {
  cacheDir: string;
  /** None named: checks 1 to 3, until check 4 is built. */
  checks?: number[];
  /** Where the partner's picks are, for check 4. */
  picksDir?: string;
  out: (l: string) => void;
}): Promise<number> {
  const named = opts.checks ?? DEFAULT_CHECKS;
  const unknown = named.filter((c) => ![1, 2, 3, 4].includes(c));
  if (unknown.length) throw new CannotRun(`no check ${unknown.join(', ')}: checks are 1 to 4`);
  const picksFile = named.includes(4)
    ? newestPicks(opts.picksDir ?? PICKS_DIR, STRATEGY_SOURCE)
    : null;
  if (named.includes(4) && picksFile === null)
    throw new CannotRun("check 4 needs the partner's picks in massing/data/picks/");
  if (!opts.checks) opts.out('checks 1 to 3 run: check 4 needs --checks 4');
  const pop = loadCurrentPopulation(opts.cacheDir);
  const checks = [...new Set(named)].sort((a, b) => a - b);
  for (const [k, check] of checks.entries()) {
    const started = performance.now();
    const result =
      check === 1
        ? checkControl(realControl(pop), pathControl(pop))
        : check === 2
          ? checkToday(scoreRun(pop, runStrategy(pop, today, PROOF_SEED)))
          : check === 3
            ? checkDamage(damageScores(pop))
            : partnerCheck(opts.cacheDir, picksFile!);
    const seconds = ((performance.now() - started) / 1000).toFixed(1);
    opts.out(`check ${check} ${result.passed ? 'passed' : 'failed'} (${seconds} s)`);
    for (const line of result.lines) opts.out(`  ${line}`);
    if (!result.passed) {
      const rest = checks.slice(k + 1);
      if (rest.length) opts.out(`checks ${rest.join(', ')} not run: check ${check} failed`);
      return 1;
    }
  }
  return 0;
}
