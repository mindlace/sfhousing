/** Proves on the real record that the score can fail: engines with known faults must show them. */

import { resolve } from 'node:path';
import type { Io } from '../cli';
import { NO_MARKET, NO_START } from '../engines';
import { averageYear } from '../engines/average-year';
import { independent } from '../engines/independent';
import { shuffledYears } from '../engines/moved-years';
import { recordEngine } from '../engines/record';
import { paceModelGuess } from '../guesses/pace-model';
import { recordYearsGuess } from '../guesses/years';
import { yearOf } from '../lib/days';
import type { Engine, MeasureContext, Reading, ReplayedHistory } from '../lib/form';
import { recordedMarket } from '../market/recorded';
import { readSeries } from '../market/series';
import { measure } from '../measures';
import { yearsOf } from '../measures/ranges';
import { theRecord } from '../record/sites';
import { runsOf, scoreRuns, type LineScore, type Runs } from '../score/score';

const SEEDS = Array.from({ length: 100 }, (_, i) => i + 1);
const MONTHS = 252;

/**
 * How far a size share of the years in the wrong order may be from the record's. One history has no
 * spread, the record's shares are points, and a few buildings of moved projects fall past the last
 * day.
 */
const SIZE_WITHIN = 0.01;

export interface Check {
  name: string;
  passed: boolean;
  says: string;
}

function scored(engine: Engine, truth: Reading[], context: MeasureContext): LineScore[] {
  function* histories() {
    for (const seed of SEEDS) yield engine.run(NO_START, NO_MARKET, MONTHS, seed);
  }
  return scoreRuns(truth, runsOf(engine.id, histories(), context), []);
}

const lineOf = (scores: LineScore[], id: string): LineScore =>
  scores.find((s) => s.line.id === id)!;
const cellOf = (scores: LineScore[], id: string, cell: string) =>
  lineOf(scores, id).cells.find((c) => c.cell === cell);

const shown = (value: number | null | undefined): string =>
  value === null || value === undefined ? '-' : String(Number(value.toFixed(3)));

/** A cell's record beside the engine's 80% range, and whether it is inside. */
function cellSays(scores: LineScore[], id: string, cell: string): string {
  const got = cellOf(scores, id, cell);
  const where = got?.inside === true ? 'inside' : got?.inside === false ? 'outside' : 'unscored';
  return (
    `${id} ${cell}: record ${shown(got?.record.value)}, ` +
    `runs ${shown(got?.low80)} to ${shown(got?.high80)}, ${where}`
  );
}

/**
 * Whether every share the record has is within SIZE_WITHIN of the middle of the runs, and the
 * largest difference; null when no share has both.
 */
export function sizesNear({ cells }: LineScore): { passed: boolean; largest: number | null } {
  const held = cells.filter((c) => c.record.value !== null);
  const apart = held.flatMap((c) =>
    c.middle === null ? [] : Math.abs(c.middle - c.record.value!)
  );
  const largest = apart.length > 0 ? Math.max(...apart) : null;
  return {
    passed: largest !== null && apart.length === held.length && largest <= SIZE_WITHIN,
    largest
  };
}

const share = ({ inside, scored }: LineScore): number => inside / scored;
const count = (line: LineScore): string =>
  `${line.line.id} ${line.inside} of ${line.scored} inside`;

/** The two guesses an engine has to beat: the record's own years, and the pace model. */
function guessesOf(
  repoRoot: string,
  record: ReplayedHistory,
  context: MeasureContext,
  truth: Reading[]
): Runs[] {
  const eve = yearOf(context.from) - 1;
  const before = measure(record, { ...context, from: `${eve}-01-01`, until: `${eve}-12-31` });
  const market = recordedMarket(readSeries(repoRoot), `${eve}-01`);
  const first = context.from.slice(0, 7);
  return [
    recordYearsGuess(record, context, SEEDS),
    paceModelGuess(truth, before, market, first, yearsOf(context).length, SEEDS)
  ];
}

/**
 * The average year is better than no guess on any pace line: a score it could win by saying less
 * would be worth nothing. Each guess is compared on every pace line the average year scores.
 */
function averageYearCheck(
  record: ReplayedHistory,
  context: MeasureContext,
  truth: Reading[],
  guesses: Runs[]
): Check {
  const engine = averageYear(record);
  const history = engine.run(NO_START, NO_MARKET, MONTHS, SEEDS[0]);
  const runs = runsOf(
    engine.id,
    SEEDS.map(() => history),
    context
  );
  const pace = scoreRuns(truth, runs, guesses).filter((s) => s.line.family === 'pace');
  const against = guesses.map(({ id }) => {
    const scored = pace.filter((s) => s.meanCrps !== null);
    const compared = scored.filter((s) => s.against[id].verdict !== 'not compared');
    const lost = scored.filter((s) => !compared.includes(s)).map((s) => s.line.id);
    const better = compared.filter((s) => s.against[id].verdict === 'better');
    return { id, compared, lost, better };
  });
  const says = against.map(({ id, compared, lost, better }) => {
    const lines = better.map(
      (s) => `${s.line.id} ${shown(s.meanCrps)} against ${shown(s.against[id].meanCrps)}`
    );
    let found = `better than ${id} on ${better.length} of ${compared.length} pace lines compared`;
    if (lost.length > 0) found += `, not compared on ${lost.join(', ')}`;
    return lines.length > 0 ? `${found}: ${lines.join(', ')}` : found;
  });
  return {
    name: 'average-year',
    passed:
      against.length > 0 &&
      against.every(
        ({ compared, lost, better }) => compared.length > 0 && lost.length + better.length === 0
      ),
    says: says.join('; ')
  };
}

/** `truth`: the readings scored against, the record's own unless a test gives others. */
export function selftests(
  record: ReplayedHistory,
  context: MeasureContext,
  guesses: Runs[],
  truth: Reading[] = measure(record, context)
): Check[] {
  const run = (engine: Engine) => scored(engine, truth, context);

  const exact = run(recordEngine(record));
  const cells = exact.flatMap((s) => s.cells).filter((c) => c.crps !== null);
  const off = cells.filter((c) => c.crps !== 0 || !c.inside).length;
  const valued = truth.filter((r) => r.value !== null).length;

  const shuffled = run(shuffledYears(record));
  const pace = lineOf(shuffled, 'pace/homes-authorised');
  const follows = ['irregularity/homes-authorised', 'follows-last'] as const;
  const sizes = sizesNear(lineOf(shuffled, 'size/buildings'));

  const drawn = run(independent(record));
  const drawnSizes = lineOf(drawn, 'size/buildings');
  const largest = ['irregularity/largest-share', '10%'] as const;
  const ratio = ['irregularity/homes-authorised', 'variance-ratio'] as const;

  return [
    {
      name: 'record',
      passed: cells.length > 0 && cells.length === valued && off === 0,
      says: `${cells.length} of ${valued} cells scored, ${off} not exact and inside`
    },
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

export const checkLine = ({ name, passed, says }: Check): string =>
  `${passed ? 'pass ' : 'FAIL '}  ${name}: ${says}`;

/** The four checks on the committed record. */
function committedChecks(repoRoot: string): Check[] {
  const { history, context } = theRecord(repoRoot);
  const truth = measure(history, context);
  const guesses = guessesOf(repoRoot, history, context, truth);
  return selftests(history, context, guesses, truth);
}

/** The lines of the checks that do not pass, for `check`. */
export function selftestProblems(repoRoot: string): string[] {
  return committedChecks(repoRoot)
    .filter((c) => !c.passed)
    .map(checkLine);
}

export async function run(args: string[], io: Io): Promise<number> {
  if (args.length > 0) {
    io.err('selftest takes nothing');
    return 2;
  }
  const checks = committedChecks(resolve(import.meta.dirname, '../..'));
  for (const check of checks) io.out(checkLine(check));
  return checks.every((c) => c.passed) ? 0 : 1;
}
