/**
 * Proves on the real record that the score can fail: engines with known faults must show them. The
 * checks of homes are here and those of work space in selftest-work.ts; each part measures only its
 * own families, and the command runs them as two processes side by side.
 */

import { execFile } from 'node:child_process';
import { join, resolve } from 'node:path';
import type { Io } from '../cli';
import { averageYear } from '../engines/average-year';
import { independent } from '../engines/independent';
import { shuffledYears } from '../engines/moved-years';
import { recordEngine } from '../engines/record';
import { paceModelGuess } from '../guesses/pace-model';
import { workModelCells } from '../guesses/work-model';
import { drawnLines } from '../guesses/years';
import { yearOf } from '../lib/days';
import type { Engine, Family, MeasureContext, Reading, ReplayedHistory } from '../lib/form';
import { recordedMarket } from '../market/recorded';
import { readSeries } from '../market/series';
import { FAMILIES, measure } from '../measures';
import { yearsOf } from '../measures/ranges';
import { theRecord } from '../record/sites';
import { SEEDS } from '../run/runner';
import type { Runs } from '../score/score';
import {
  cellOf,
  cellSays,
  checkLine,
  count,
  lineOf,
  recordCheck,
  scored,
  share,
  sharesNear,
  shown,
  type Check
} from './selftest-shared';
import { workSelftests } from './selftest-work';

/**
 * How far a size share of the years in the wrong order may be from the record's. One history has no
 * spread, the record's shares are points, and a few buildings of moved projects fall past the last
 * day.
 */
const SIZE_WITHIN = 0.01;

/** Every family but that of work space. */
export const HOMES_FAMILIES = (Object.keys(FAMILIES) as Family[]).filter((f) => f !== 'work');

/**
 * The average year is worse than each guess on every pace line it scores. A score it could win by
 * saying less would be worth nothing, and so would a comparison that finds nothing here.
 */
function averageYearCheck(
  record: ReplayedHistory,
  context: MeasureContext,
  truth: Reading[],
  guesses: Runs[]
): Check {
  const ofPace = truth.filter((r) => r.line.startsWith('pace/'));
  const pace = scored(averageYear(record), ofPace, context, ['pace'], guesses).filter(
    (s) => s.line.family === 'pace'
  );
  const against = guesses.map(({ id }) => {
    const held = pace.filter((s) => s.meanCrps !== null);
    const compared = held.filter((s) => s.against[id].verdict !== 'not compared');
    const lost = held.filter((s) => !compared.includes(s)).map((s) => s.line.id);
    const others = compared.filter((s) => s.against[id].verdict !== 'worse');
    return { id, compared, lost, others };
  });
  const says = against.map(({ id, compared, lost, others }) => {
    const worse = compared.length - others.length;
    const lines = others.map((s) => {
      const { verdict, ownCrps, meanCrps } = s.against[id];
      return `, but ${verdict} on ${s.line.id} (${shown(ownCrps)} against ${shown(meanCrps)})`;
    });
    const missed = lost.length > 0 ? `, not compared on ${lost.join(', ')}` : '';
    const of = `${worse} of ${compared.length} pace lines compared`;
    return `worse than ${id} on ${of}${missed}${lines.join('')}`;
  });
  return {
    name: 'average-year',
    passed:
      against.length > 0 &&
      against.every(
        ({ compared, lost, others }) => compared.length > 0 && lost.length + others.length === 0
      ),
    says: says.join('; ')
  };
}

/** The four checks of homes. `truth`: the readings scored against, the record's own by default. */
export function selftests(
  record: ReplayedHistory,
  context: MeasureContext,
  guesses: Runs[],
  truth: Reading[] = measure(record, context, HOMES_FAMILIES)
): Check[] {
  const run = (engine: Engine) => scored(engine, truth, context, HOMES_FAMILIES);

  const exact = run(recordEngine(record));

  const shuffled = run(shuffledYears(record));
  const pace = lineOf(shuffled, 'pace/homes-authorised');
  const follows = ['irregularity/homes-authorised', 'follows-last'] as const;
  const sizes = sharesNear(lineOf(shuffled, 'size/buildings'), SIZE_WITHIN);

  const drawn = run(independent(record));
  const drawnSizes = lineOf(drawn, 'size/buildings');
  const largest = ['irregularity/largest-share', '10%'] as const;
  const ratio = ['irregularity/homes-authorised', 'variance-ratio'] as const;

  return [
    recordCheck(exact, truth),
    {
      name: 'shuffled-years',
      passed:
        share(pace) < 0.5 &&
        // A score that is 0 whatever it is given would pass the record, so this must cost.
        pace.meanCrps! > Math.max(0, lineOf(exact, 'pace/homes-authorised').meanCrps!) &&
        cellOf(shuffled, ...follows)?.inside === false &&
        sizes.passed,
      says: [
        `${count(pace)}, mean score ${shown(pace.meanCrps)}`,
        cellSays(shuffled, ...follows),
        `size/buildings largest difference ${shown(sizes.largest)}, limit ${SIZE_WITHIN}`
      ].join('; ')
    },
    {
      name: 'independent',
      passed:
        share(drawnSizes) >= 0.8 &&
        cellOf(drawn, ...largest)?.inside === true &&
        cellOf(drawn, ...ratio)?.inside === false,
      says: [count(drawnSizes), cellSays(drawn, ...largest), cellSays(drawn, ...ratio)].join('; ')
    },
    averageYearCheck(record, context, truth, guesses)
  ];
}

const PARTS = ['homes', 'work'] as const;
type Part = (typeof PARTS)[number];

/**
 * Both guesses on the lines they read from the drawn years alone, the flows by year among them,
 * which are all that the checks compare. The whole guesses (`makeGuesses`) take longer than all of
 * the self-test.
 */
function flowGuesses(
  repoRoot: string,
  part: Part,
  record: ReplayedHistory,
  context: MeasureContext,
  truth: Reading[]
): Runs[] {
  const eve = yearOf(context.from) - 1;
  const families: readonly Family[] = part === 'work' ? ['work'] : ['pace'];
  const before = measure(
    record,
    { ...context, from: `${eve}-01-01`, until: `${eve}-12-31` },
    families
  );
  const market = recordedMarket(readSeries(repoRoot), `${eve}-01`);
  const first = context.from.slice(0, 7);
  const years = yearsOf(context).length;
  const { cannotSay } = record;
  return [
    { id: 'record-years', cells: drawnLines(record, context, SEEDS).cells, cannotSay },
    part === 'homes'
      ? paceModelGuess(truth, before, market, first, years, SEEDS)
      : {
          id: 'pace-model',
          cells: workModelCells({ record: truth, before, market, first, years, seeds: SEEDS }),
          cannotSay
        }
  ];
}

/** The checks of one part on the committed record. */
function committedChecks(repoRoot: string, part: Part): Check[] {
  const { history, context } = theRecord(repoRoot);
  const truth = measure(history, context, part === 'work' ? ['work'] : HOMES_FAMILIES);
  const guesses = flowGuesses(repoRoot, part, history, context, truth);
  return (part === 'work' ? workSelftests : selftests)(history, context, guesses, truth);
}

/** What the process of one part printed, and its exit code. */
export interface PartRun {
  part: string;
  code: number;
  out: string[];
  err: string[];
}

/** Runs each part as a process of its own, side by side. */
function inProcesses(repoRoot: string): Promise<PartRun[]> {
  const linesOf = (text: string): string[] => text.split('\n').filter((line) => line !== '');
  return Promise.all(
    PARTS.map((part) => {
      const cli = ['--import', 'tsx', join(repoRoot, 'replay/cli.ts')];
      return new Promise<PartRun>((done) => {
        execFile(
          process.execPath,
          [...cli, 'selftest', '--part', part],
          { cwd: repoRoot, maxBuffer: 2 ** 26 },
          (error, out, err) => {
            // One that was killed has no exit code.
            const code = !error ? 0 : typeof error.code === 'number' ? error.code : 1;
            done({ part, code, out: linesOf(out), err: linesOf(err) });
          }
        );
      });
    })
  );
}

/** The lines of the checks that do not pass, for `check`, and why a part could not say. */
export async function selftestProblems(
  repoRoot: string,
  runParts = inProcesses
): Promise<string[]> {
  return (await runParts(repoRoot)).flatMap(({ part, code, out, err }) => {
    const failed = out.filter((line) => line.startsWith('FAIL'));
    if (code === 0 || failed.length > 0) return failed;
    const why = err.length > 0 ? err : [`stopped with exit code ${code}`];
    return why.map((line) => `selftest --part ${part}: ${line}`);
  });
}

export async function run(args: string[], io: Io, runParts = inProcesses): Promise<number> {
  const repoRoot = resolve(import.meta.dirname, '../..');
  const [flag, name, ...rest] = args;
  if (args.length === 0) {
    const parts = await runParts(repoRoot);
    for (const { out } of parts) for (const line of out) io.out(line);
    for (const { err } of parts) for (const line of err) io.err(line);
    return Math.max(...parts.map(({ code }) => code));
  }
  const part = PARTS.find((p) => p === name);
  if (flag !== '--part' || !part || rest.length > 0) {
    io.err(`usage: npx tsx replay/cli.ts selftest [--part ${PARTS.join(' | ')}]`);
    return 2;
  }
  const checks = committedChecks(repoRoot, part);
  for (const check of checks) io.out(checkLine(check));
  return checks.every((c) => c.passed) ? 0 : 1;
}
