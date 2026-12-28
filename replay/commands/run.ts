/** Runs an engine, or one of the two guesses, and writes its score to scratch/replay/. */

import { mkdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tempSibling } from '../../pipeline/lib/atomic';
import type { Io } from '../cli';
import { ENGINES } from '../engines';
import {
  GUESS_IDS,
  GUESS_NOTES,
  keptGuesses,
  makeGuesses,
  paceTerms,
  type GuessId
} from '../guesses/readings';
import { monthsBetween, WINDOW, yearOf } from '../lib/days';
import type { Engine } from '../lib/form';
import { recordedMarket } from '../market/recorded';
import { readSeries } from '../market/series';
import { measure } from '../measures';
import { theRecord } from '../record/sites';
import { reportData, reportText, type ReportInput } from '../run/report';
import { EngineFailed, runEngine, SEEDS } from '../run/runner';
import { scoreRuns } from '../score/score';
import { readStart } from '../start/state';
import { startComparison } from './start-check';

const REPO_ROOT = resolve(import.meta.dirname, '../..');
const OUT = 'scratch/replay';
const NAMES = [...Object.keys(ENGINES), ...GUESS_IDS];
const USAGE = `usage: npx tsx replay/cli.ts run ${NAMES.join(' | ')} [--seeds <n>] [--json]`;
const START_YEAR = 2005;
const MONTHS = Math.round(monthsBetween(WINDOW.from, WINDOW.until));

interface Asked {
  name: string;
  seeds: number;
  json: boolean;
}

/** Null when the arguments are not a run. */
function asked(args: string[]): Asked | null {
  const [name = '', ...rest] = args;
  if (!NAMES.includes(name)) return null;
  const got = { name, seeds: SEEDS.length, json: false };
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--json') got.json = true;
    else if (rest[i] === '--seeds' && /^[1-9]\d*$/.test(rest[i + 1] ?? '')) {
      got.seeds = Number(rest[++i]);
    } else return null;
  }
  return got;
}

/** Everything the report needs: nothing is written until all of it is made. */
async function reportOf({ name, seeds: count }: Asked): Promise<ReportInput> {
  const { history, context, key } = theRecord(REPO_ROOT);
  const seeds = Array.from({ length: count }, (_, i) => i + 1);
  const guesses = keptGuesses({
    repoRoot: REPO_ROOT,
    codeRoot: REPO_ROOT,
    recordKey: key,
    seeds,
    make: () => makeGuesses(REPO_ROOT, history, context, seeds)
  });
  const start = readStart(REPO_ROOT, START_YEAR);
  let engine: Pick<Engine, 'id' | 'notes'>;
  let runs = guesses.find((g) => g.id === name);
  if (runs) engine = { id: name, notes: GUESS_NOTES[name as GuessId] };
  else {
    const tried = await ENGINES[name]();
    const points = readSeries(REPO_ROOT);
    const market = () => recordedMarket(points, WINDOW.from.slice(0, 7));
    engine = tried;
    runs = runEngine({ engine: tried, start, market, months: MONTHS, seeds, context });
  }
  const check = startComparison(REPO_ROOT);
  return {
    engine,
    seeds: count,
    months: MONTHS,
    start: start.counts,
    startYear: yearOf(start.day),
    recordKey: key,
    cannotSay: runs.cannotSay,
    scores: scoreRuns(
      measure(history, context),
      runs,
      guesses.filter((g) => g.id !== name)
    ),
    startGap: check.gap,
    startCauses: check.causes,
    paceModel: paceTerms(REPO_ROOT, history, context)
  };
}

/**
 * Writes each file under a temporary name beside it, and renames them once all are written, so a
 * failure to write leaves the files that were there. A rename that fails after the first is done
 * leaves the first file new and the others as they were.
 */
function writeBoth(files: [path: string, text: string][]): void {
  const written: [temp: string, path: string][] = [];
  try {
    for (const [path, text] of files) {
      if (statSync(path, { throwIfNoEntry: false })?.isDirectory()) {
        throw new Error(`${path} is a folder`);
      }
      const temp = tempSibling(path);
      written.push([temp, path]);
      writeFileSync(temp, text);
    }
    for (const [temp, path] of written) renameSync(temp, path);
  } finally {
    for (const [temp] of written) rmSync(temp, { force: true });
  }
}

/**
 * Exits 0 whatever the score; 1 when the engine fails; 2 when the files cannot be written.
 * `root`: where scratch/ is.
 */
export async function run(args: string[], io: Io, root: string = REPO_ROOT): Promise<number> {
  const wanted = asked(args);
  if (!wanted) {
    io.err(USAGE);
    return 2;
  }
  let input: ReportInput;
  try {
    input = await reportOf(wanted);
  } catch (e) {
    if (!(e instanceof EngineFailed)) throw e;
    io.err(e.message);
    if (e.cause instanceof Error && e.cause.stack) io.err(e.cause.stack);
    return 1;
  }
  const text = reportText(input);
  const json = JSON.stringify(reportData(input), null, 2);
  // A short trial never takes the place of a full run.
  const trial = wanted.seeds === SEEDS.length ? '' : `-${wanted.seeds}-seeds`;
  const file = join(root, OUT, wanted.name + trial);
  try {
    mkdirSync(join(root, OUT), { recursive: true });
    writeBoth([
      [`${file}.txt`, `${text}\n`],
      [`${file}.json`, `${json}\n`]
    ]);
  } catch (e) {
    io.err(`cannot write ${file}.txt and .json: ${(e as Error).message}`);
    return 2;
  }
  io.out(wanted.json ? json : text);
  return 0;
}
