import { existsSync } from 'node:fs';
import { basename } from 'node:path';
import type { Massing } from '../geom/massing';
import type { JudgeRow } from '../judge/forest';
import type { StrategyRun } from '../judge/run';
import { runsDirName } from '../judge/run-files';
import type { RowScores } from '../judge/score';
import { CannotRun } from '../lib/cannot-run';
import { readJsonGz, writeJsonGz } from '../lib/gz';
import type { Lot, Population, ShapeSource } from '../population/types';
import { massingDigest, pairForms, type BandPlan, type PicksFile } from './select';
import { openPicks, readPicks, staleStrategies } from './server';

/** One pair as the partner judged it: both forms as drawn before smoothing, its lot and homes. */
export interface JudgedPair {
  pair: string;
  /** The lot, its street sides and neighbours: enough to draw the pair again and measure it. */
  lot: Lot;
  /** The homes the simulated building was asked for, the real one's homes in the judge. */
  homes: number;
  real: Massing;
  simulated: Massing;
}

/** What check 4 reads of a strategy's score: each row without its measures, and its score. */
export interface JudgedScore {
  strategy: string;
  source: ShapeSource;
  detail: string;
  populationKey: string;
  rows: Omit<JudgeRow, 'x'>[];
  scores: number[];
  /** The hidden groups scored; absent in a file written before groups were recorded: all five. */
  groups?: number[];
}

/** The shapes a set of picks was made on and the judge's scores of their runs, kept with it. */
export interface JudgedFile {
  /** The picks file's name, beside this one. */
  picks: string;
  source: ShapeSource;
  detail: string;
  populationKey: string;
  measuresKey: string;
  seed: number;
  /** `<population key>-<measures key>-<seed>`, as the picks name it. */
  run: string;
  /** The commit the file was written at, `+changes` when `massing/` code differed from it. */
  commit: string;
  pairs: JudgedPair[];
  scores: JudgedScore[];
}

/**
 * No key: `<set>.judged.json.gz` beside `<set>.json` (the set's own); a key:
 * `<set>.judged-<measures key>.json.gz`.
 */
export function judgedPathFor(picksFile: string, measuresKey?: string): string {
  return picksFile.replace(
    /\.json$/,
    measuresKey === undefined ? '.judged.json.gz' : `.judged-${measuresKey}.json.gz`
  );
}

/** The judged file of the tree's measures key when it exists, else the set's own. */
export function treeJudgedPath(picksFile: string, measuresKey: string): string {
  const rejudged = judgedPathFor(picksFile, measuresKey);
  return existsSync(rejudged) ? rejudged : judgedPathFor(picksFile);
}

interface KeepOptions {
  picksFile: string;
  pop: Population;
  runs: StrategyRun[];
  /** The scores of the runs, one a strategy the picks name. */
  scores: RowScores[];
  measuresKey: string;
  seed: number;
  /** The one hidden group the runs were scored on; absent or null: all five. */
  group?: number | null;
  commit: string;
}

/** The population key and seed a picks file's run name holds: `<pop>-<measures>-<seed>`. */
function runParts(run: string): { populationKey: string; measuresKey: string; seed: number } {
  const match = /^(.+)-([^-]+)-(\d+)$/.exec(run);
  if (!match) throw new CannotRun(`the picks' run ${run} is not <population>-<measures>-<seed>`);
  return { populationKey: match[1], measuresKey: match[2], seed: Number(match[3]) };
}

/**
 * The judged file of a set of picks, from the runs and scores they were made on. Refused when
 * the picks were made on other runs or when any pair's form is not the one its digest names.
 */
function judgedOf(picks: PicksFile, opts: KeepOptions, rejudged = false): JudgedFile {
  const { pop, runs } = opts;
  const run = runsDirName(pop.key, opts.measuresKey, opts.seed, opts.group);
  if (rejudged) {
    const made = runParts(picks.run);
    if (made.populationKey !== pop.key || made.seed !== opts.seed)
      throw new CannotRun(
        `the picks were made on population ${made.populationKey} at seed ${made.seed}, ` +
          `not ${pop.key} at seed ${opts.seed}`
      );
  } else if (picks.run !== run)
    throw new CannotRun(`the picks were made on runs ${picks.run}, not ${run}`);
  if (picks.source !== pop.source || picks.detail !== pop.detail)
    throw new CannotRun(
      `the picks are of ${picks.source} at ${picks.detail}, not ${pop.source} at ${pop.detail}`
    );
  const stale = staleStrategies(picks, pop, runs);
  if (stale.length)
    throw new CannotRun(
      stale
        .map((s) => `${s.strategy}: ${s.stale} of its ${s.of} pairs no longer match its run file`)
        .join('; ') + ': the judged file is written only from the run files the picks were made on'
    );
  const pairs = picks.pairs.map((pair, k): JudgedPair => {
    const { lot, real, simulated } = pairForms(pair, pop, runs);
    if (
      massingDigest(real) !== pair.realDigest ||
      massingDigest(simulated) !== pair.simulatedDigest
    )
      throw new CannotRun(`pair ${k + 1}'s forms are not the ones the picks were made on`);
    const homes = runs
      .find((r) => r.strategy === pair.strategy)!
      .lots.find((l) => l.lotId === pair.lotId)!.homes;
    return { pair: pair.id, lot, homes, real, simulated };
  });
  const named = new Set(picks.pairs.map((p) => p.strategy));
  const scores = opts.scores
    .filter((score) => named.has(score.strategy))
    .map((score): JudgedScore => {
      if (score.populationKey !== pop.key || score.source !== pop.source)
        throw new CannotRun(`the ${score.strategy} score is not of the picks' population`);
      return {
        strategy: score.strategy,
        source: score.source,
        detail: score.detail,
        populationKey: score.populationKey,
        rows: score.rows.map(({ id, block, band, era, label, nothing }) => ({
          id,
          block,
          band,
          era,
          label,
          ...(nothing ? { nothing } : {})
        })),
        scores: Array.from(score.scores),
        ...(score.groups ? { groups: score.groups } : {})
      };
    });
  const missing = [...named].filter((id) => !scores.some((s) => s.strategy === id));
  if (missing.length) throw new CannotRun(`no score of ${missing.join(', ')} to keep`);
  return {
    picks: basename(opts.picksFile),
    source: pop.source,
    detail: pop.detail,
    populationKey: pop.key,
    measuresKey: opts.measuresKey,
    seed: opts.seed,
    run,
    commit: opts.commit,
    pairs,
    scores
  };
}

/** Writes a set's judged file beside it, once: an existing one is never written again. */
export function keepJudged(opts: KeepOptions): string {
  const path = judgedPathFor(opts.picksFile);
  if (existsSync(path)) throw new CannotRun(`${path} is kept already: it is never written again`);
  writeJsonGz(path, judgedOf(readPicks(opts.picksFile), opts));
  return path;
}

/**
 * A set judged under other measures, beside its own file: the pairs' forms in `runs` must be
 * their digests, and the runs' population and seed the picks'. Written once.
 */
export function keepRejudged(opts: Omit<KeepOptions, 'group'>): string {
  if ((opts as KeepOptions).group != null)
    throw new CannotRun('a rejudge is always the five-group score: it takes no group');
  const picks = readPicks(opts.picksFile);
  if (runParts(picks.run).measuresKey === opts.measuresKey)
    throw new CannotRun(
      `measures ${opts.measuresKey} are the set's own judge: its own file keeps it`
    );
  const path = judgedPathFor(opts.picksFile, opts.measuresKey);
  if (existsSync(path)) throw new CannotRun(`${path} is kept already: it is never written again`);
  writeJsonGz(path, judgedOf(picks, opts as KeepOptions, true));
  return path;
}

/**
 * A set's judged file, refused unless it is the set's own and every kept shape's sha256 is the
 * digest the picks hold for it. A rejudged file (`<set>.judged-<measures key>.json.gz`) shares
 * the picks' population and seed, and its measures key is the file name's.
 */
export function readJudged(path: string, picks: PicksFile, picksFile: string): JudgedFile {
  const judged = readJsonGz<JudgedFile>(path);
  const named = /\.judged-([^.]+)\.json\.gz$/.exec(path)?.[1];
  let runOk = judged.run === picks.run;
  if (named !== undefined) {
    const made = runParts(picks.run);
    const expected = `${made.populationKey}-${named}-${made.seed}`;
    // always the five-group score: a one-group run's file is refused
    runOk = judged.measuresKey === named && judged.run === expected;
  }
  if (judged.picks !== basename(picksFile) || !runOk)
    throw new CannotRun(`${path} is not the judged file of ${basename(picksFile)}`);
  if (judged.pairs.length !== picks.pairs.length)
    throw new CannotRun(
      `${path} keeps ${judged.pairs.length} pairs, the picks hold ${picks.pairs.length}`
    );
  for (const [k, pair] of picks.pairs.entries()) {
    const kept = judged.pairs[k];
    if (
      kept.pair !== pair.id ||
      massingDigest(kept.real) !== pair.realDigest ||
      massingDigest(kept.simulated) !== pair.simulatedDigest
    )
      throw new CannotRun(
        `pair ${k + 1}'s kept shapes are not the ones the picks were made on (${path})`
      );
  }
  return judged;
}

/** The kept scores as check 4 reads them: rows with no measures, scores as numbers. */
export function judgedScores(judged: JudgedFile): RowScores[] {
  return judged.scores.map((score) => ({
    ...score,
    rows: score.rows.map((row) => ({ ...row, x: new Float64Array(0) })),
    scores: Float64Array.from(score.scores)
  }));
}

/**
 * Opens a set of picks as `openPicks` does; a set it makes gets its judged file at once, from
 * the same runs and their scores. A set that exists is opened as it is.
 */
export function openPicksKept(
  opts: Omit<KeepOptions, 'picksFile'> & {
    file: string;
    run: string;
    made: string;
    /** The seed the pairs are chosen with: the number of sets already made. */
    pairsSeed: number;
    exclude?: ReadonlySet<string>;
    byBand?: BandPlan;
  }
): PicksFile {
  const made = !existsSync(opts.file);
  const picks = openPicks({
    file: opts.file,
    pop: opts.pop,
    runs: opts.runs,
    run: opts.run,
    made: opts.made,
    seed: opts.pairsSeed,
    exclude: opts.exclude,
    byBand: opts.byBand
  });
  if (made) keepJudged({ ...opts, picksFile: opts.file });
  return picks;
}
