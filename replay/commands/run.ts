/**
 * Runs an engine, or one of the two guesses, and writes its score to scratch/replay/. With
 * `--from 1990` it writes instead the swings of 1990 to 2004 under that time's market.
 */

import { mkdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tempSibling } from '../../pipeline/lib/atomic';
import type { Io } from '../cli';
import { ENGINES, type AskedData } from '../engines';
import {
  GUESS_IDS,
  GUESS_NOTES,
  keptGuesses,
  makeGuesses,
  paceTerms,
  type GuessId
} from '../guesses/readings';
import { paceModelGuess } from '../guesses/pace-model';
import { workModelTerms } from '../guesses/work-model';
import { monthsBetween, WINDOW, yearOf } from '../lib/days';
import type { ReplayedHistory } from '../lib/form';
import { recordedMarket } from '../market/recorded';
import { readCityPermits, readSeries } from '../market/series';
import { measure } from '../measures';
import { yearsOf } from '../measures/ranges';
import { theRecord } from '../record/sites';
import {
  reportData,
  reportText,
  swingsData,
  swingsText,
  type ReportedEngine,
  type ReportInput,
  type SwingsInput
} from '../run/report';
import { EngineFailed, runEngine, SEEDS } from '../run/runner';
import { inStep, movedStart, SWING_YEARS, swingsBeside, usualOf } from '../run/swings';
import { authorisedByOrigin, windowTotals, type ByOrigin } from '../run/totals';
import { scoreRuns, type Runs } from '../score/score';
import { readStart } from '../start/state';
import { startComparison } from './start-check';

const REPO_ROOT = resolve(import.meta.dirname, '../..');
const OUT = 'scratch/replay';
const NAMES = [...Object.keys(ENGINES), ...GUESS_IDS];
const USAGE =
  `usage: npx tsx replay/cli.ts run ${NAMES.join(' | ')} ` +
  '[--from 1990] [--seeds <n>] [--json]\n' +
  '       the engines of today also take --dataset <folder> or --version <version>';
const START_YEAR = 2005;
const MONTHS = Math.round(monthsBetween(WINDOW.from, WINDOW.until));
const SWING_FROM = String(yearOf(SWING_YEARS.from));
const SWING_MONTHS = Math.round(monthsBetween(SWING_YEARS.from, SWING_YEARS.until));
/** The line both series of the swings are read from. */
const SWING_LINE = 'pace/homes-authorised';

/** The engines that read a dataset, and the words that name another than the tree's. */
const TODAY = ['today', 'today-without-cases'];
const DATA: Record<string, keyof AskedData> = { '--dataset': 'dir', '--version': 'version' };

interface Asked {
  name: string;
  seeds: number;
  json: boolean;
  from1990: boolean;
  /** The dataset today's engine is to read; neither for the tree's own. */
  data: AskedData;
}

/** An engine or guess that cannot be run as asked. */
class Refused extends Error {}

/** Null when the arguments are not a run. */
function asked(args: string[]): Asked | null {
  const [name = '', ...rest] = args;
  if (!NAMES.includes(name)) return null;
  const got: Asked = { name, seeds: SEEDS.length, json: false, from1990: false, data: {} };
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--json') got.json = true;
    else if (rest[i] === '--from' && rest[i + 1] === SWING_FROM) {
      got.from1990 = true;
      i++;
    } else if (rest[i] === '--seeds' && /^[1-9]\d*$/.test(rest[i + 1] ?? '')) {
      got.seeds = Number(rest[++i]);
    } else if (TODAY.includes(name) && Object.hasOwn(DATA, rest[i]) && rest[i + 1]) {
      got.data[DATA[rest[i]]] = rest[++i];
    } else return null;
  }
  return got.data.dir && got.data.version ? null : got;
}

/** Everything the report needs: nothing is written until all of it is made. */
async function reportOf({ name, seeds: count, data }: Asked): Promise<ReportInput> {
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
  let engine: ReportedEngine;
  let runs = guesses.find((g) => g.id === name);
  const originsOf = (of: ReplayedHistory) => authorisedByOrigin(of, start, yearsOf(context));
  // Only an engine that reads the city has projects that go on from it.
  let origins: ByOrigin[] | null = null;
  if (runs) engine = { id: name, notes: GUESS_NOTES[name as GuessId] };
  else {
    const tried = await ENGINES[name](data);
    const points = readSeries(REPO_ROOT);
    const market = () => recordedMarket(points, WINDOW.from.slice(0, 7));
    engine = tried;
    const tallied: ByOrigin[] = [];
    if (tried.reads.start === 'city') origins = tallied;
    const each = (of: ReplayedHistory) => tallied.push(originsOf(of));
    runs = runEngine({ engine: tried, start, market, months: MONTHS, seeds, context, each });
  }
  const truth = measure(history, context);
  const check = startComparison(REPO_ROOT);
  // The model of work space reads the market from the January before the window.
  const market = recordedMarket(readSeries(REPO_ROOT), `${START_YEAR - 1}-01`);
  const first = WINDOW.from.slice(0, 7);
  return {
    engine,
    seeds: count,
    months: MONTHS,
    start: start.counts,
    jobsUnderWay: start.jobsUnderWay.length,
    office: start.office,
    startYear: yearOf(start.day),
    recordKey: key,
    cannotSay: runs.cannotSay,
    scores: scoreRuns(
      truth,
      runs,
      guesses.filter((g) => g.id !== name)
    ),
    totals: windowTotals({ truth, runs, record: originsOf(history), engine: origins }),
    startGap: check.gap,
    startCauses: check.causes,
    paceModel: paceTerms(REPO_ROOT, history, context),
    workModel: workModelTerms(truth, market, first, yearsOf(context).length)
  };
}

/** Homes by year, one series a run; empty for a run that lacks a year. */
function seriesOf(runs: Runs, years: number[], count: number): number[][] {
  return Array.from({ length: count }, (_, run) => {
    const held = years.map((year) => runs.cells.get(`${SWING_LINE}|${year}`)?.[run] ?? null);
    return held.every((v) => v !== null) ? held : [];
  });
}

/**
 * The swings of 1990 to 2004: the engine's runs and the pace model's beside the Census count of
 * homes permitted in the city, which neither is shown.
 */
async function swingsOfRun({ name, seeds: count, data }: Asked): Promise<SwingsInput> {
  const refused = (why: string) => new Refused(`${name} ${why}, so it cannot be run from 1990`);
  if (name === 'record-years') throw refused('has no market');
  const tried = name === 'pace-model' ? null : await ENGINES[name](data);
  if (tried?.ownYearsOnly) throw refused('gives only the years of its own record');
  const { history, context, key } = theRecord(REPO_ROOT);
  const seeds = Array.from({ length: count }, (_, i) => i + 1);
  const window = { ...context, ...SWING_YEARS };
  const first = yearOf(window.from);
  const years = Array.from({ length: SWING_MONTHS / 12 }, (_, i) => first + i);
  const permitted = new Map(readCityPermits(REPO_ROOT).map((p) => [p.year, p.homes]));
  const census = years.map((year) => {
    const homes = permitted.get(year);
    if (homes === undefined) throw new Error(`no count of homes permitted in ${year}`);
    return homes;
  });
  const points = readSeries(REPO_ROOT);

  // The pace model is fitted on the record and, the level not counting, starts at its mean. Its
  // market starts in the January before the first year, whose price its first change is from.
  const fitted = measure(history, context).filter((r) => r.line === SWING_LINE);
  const usual = usualOf(fitted);
  const before = { ...fitted[0], cell: String(first - 1), value: usual, low: usual, high: usual };
  const market = recordedMarket(points, `${first - 1}-01`);
  const guess = paceModelGuess(fitted, [before], market, `${first}-01`, years.length, seeds);
  const sides = [guess];
  if (tried) {
    const runs = runEngine({
      engine: tried,
      start: movedStart(readStart(REPO_ROOT, START_YEAR), window.from),
      market: () => recordedMarket(points, window.from.slice(0, 7)),
      months: SWING_MONTHS,
      seeds,
      context: window
    });
    sides.unshift(runs);
  }
  // How far the history's own series is from the Census: no engine built on it can be expected
  // to come closer.
  const own = measure(history, window)
    .filter((r) => r.line === SWING_LINE)
    .flatMap((r) => r.value ?? []);
  const historyInStep = own.length === census.length ? inStep(own, census) : null;
  return {
    // The pace model's notes are of the run of 2005: the report says what it is here itself.
    engine: tried ?? { id: name },
    seeds: count,
    recordKey: key,
    startYear: START_YEAR,
    historyInStep,
    sides: sides.map((runs) => ({
      id: runs.id,
      rows: swingsBeside(census, seriesOf(runs, years, count))
    }))
  };
}

/** The report asked for as text and as data, and the name of its files. */
async function madeOf(wanted: Asked): Promise<{ text: string; data: object; name: string }> {
  // A short trial never takes the place of a full run.
  const trial = wanted.seeds === SEEDS.length ? '' : `-${wanted.seeds}-seeds`;
  if (wanted.from1990) {
    const input = await swingsOfRun(wanted);
    const name = `${wanted.name}-from-${SWING_FROM}${trial}`;
    return { text: swingsText(input), data: swingsData(input), name };
  }
  const input = await reportOf(wanted);
  return { text: reportText(input), data: reportData(input), name: wanted.name + trial };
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
  let made: Awaited<ReturnType<typeof madeOf>>;
  try {
    made = await madeOf(wanted);
  } catch (e) {
    if (e instanceof Refused) {
      io.err(e.message);
      return 2;
    }
    if (!(e instanceof EngineFailed)) throw e;
    io.err(e.message);
    if (e.cause instanceof Error && e.cause.stack) io.err(e.cause.stack);
    return 1;
  }
  const { text } = made;
  const json = JSON.stringify(made.data, null, 2);
  const file = join(root, OUT, made.name);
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
