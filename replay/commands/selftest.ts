/** Proves on the real record that the score can fail: engines with known faults must show them. */

import { resolve } from 'node:path';
import type { Io } from '../cli';
import { NO_MARKET, NO_START } from '../engines';
import { independent } from '../engines/independent';
import { shuffledYears } from '../engines/moved-years';
import { recordEngine } from '../engines/record';
import type { Engine, MeasureContext, Reading, ReplayedHistory } from '../lib/form';
import { measure } from '../measures';
import { theRecord } from '../record/sites';
import { runsOf, scoreRuns, type LineScore } from '../score/score';

const SEEDS = Array.from({ length: 100 }, (_, i) => i + 1);
const MONTHS = 252;

/**
 * How far a size share of the years in the wrong order may be from the record's. One history has no
 * spread, the record's shares are points, and a few buildings of moved projects fall past the last
 * day.
 */
const SIZE_WITHIN = 0.01;

/** `passed` null: the check cannot be made yet. */
export interface Check {
  name: string;
  passed: boolean | null;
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

/** `truth`: the readings scored against, the record's own unless a test gives others. */
export function selftests(
  record: ReplayedHistory,
  context: MeasureContext,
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
    { name: 'average-year', passed: null, says: 'waits for the guesses' }
  ];
}

export const checkLine = ({ name, passed, says }: Check): string =>
  `${passed === null ? 'waits' : passed ? 'pass ' : 'FAIL '}  ${name}: ${says}`;

export async function run(args: string[], io: Io): Promise<number> {
  if (args.length > 0) {
    io.err('selftest takes nothing');
    return 2;
  }
  const { history, context } = theRecord(resolve(import.meta.dirname, '../..'));
  const checks = selftests(history, context);
  for (const check of checks) io.out(checkLine(check));
  return checks.some((c) => c.passed === false) ? 1 : 0;
}
