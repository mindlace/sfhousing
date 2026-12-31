/** What the two parts of the self-test have in common: an engine's runs scored, and the words. */

import { NO_LAWS, NO_MARKET, NO_START } from '../engines';
import type { Engine, Family, MeasureContext, Reading } from '../lib/form';
import { SEEDS } from '../run/runner';
import { runsOf, scoreRuns, type LineScore, type Runs } from '../score/score';

const MONTHS = 252;

export interface Check {
  name: string;
  passed: boolean;
  says: string;
}

export const checkLine = ({ name, passed, says }: Check): string =>
  `${passed ? 'pass ' : 'FAIL '}  ${name}: ${says}`;

/** The engine's runs, one a seed, on the lines of these families, scored against `truth`. */
export function scored(
  engine: Engine,
  truth: Reading[],
  context: MeasureContext,
  families: readonly Family[],
  guesses: Runs[] = []
): LineScore[] {
  function* histories() {
    for (const seed of SEEDS) yield engine.run(NO_START, NO_MARKET, MONTHS, seed, NO_LAWS);
  }
  const runs = runsOf(engine.id, histories(), context, engine.sameEveryRun, families);
  return scoreRuns(truth, runs, guesses);
}

export const lineOf = (scores: LineScore[], id: string): LineScore =>
  scores.find((s) => s.line.id === id)!;
export const cellOf = (scores: LineScore[], id: string, cell: string) =>
  lineOf(scores, id).cells.find((c) => c.cell === cell);

export const shown = (value: number | null | undefined): string =>
  value === null || value === undefined ? '-' : String(Number(value.toFixed(3)));

/** A cell's record beside the engine's 80% range, and whether it is inside. */
export function cellSays(scores: LineScore[], id: string, cell: string): string {
  const got = cellOf(scores, id, cell);
  const where = got?.inside === true ? 'inside' : got?.inside === false ? 'outside' : 'unscored';
  return (
    `${id} ${cell}: record ${shown(got?.record.value)}, ` +
    `runs ${shown(got?.low80)} to ${shown(got?.high80)}, ${where}`
  );
}

/**
 * Whether every share the record has is within `within` of the middle of the runs, and the largest
 * difference; null when no share has both.
 */
export function sharesNear(
  { cells }: LineScore,
  within: number
): { passed: boolean; largest: number | null } {
  const held = cells.filter((c) => c.record.value !== null);
  const apart = held.flatMap((c) =>
    c.middle === null ? [] : Math.abs(c.middle - c.record.value!)
  );
  const largest = apart.length > 0 ? Math.max(...apart) : null;
  return {
    passed: largest !== null && apart.length === held.length && largest <= within,
    largest
  };
}

export const share = ({ inside, scored }: LineScore): number => inside / scored;
export const count = (line: LineScore): string =>
  `${line.line.id} ${line.inside} of ${line.scored} inside`;

/** The record against itself: every cell with a value scores, at 0 and inside. */
export function recordCheck(exact: LineScore[], truth: Reading[]): Check {
  const cells = exact.flatMap((s) => s.cells).filter((c) => c.crps !== null);
  const off = cells.filter((c) => c.crps !== 0 || !c.inside).length;
  const valued = truth.filter((r) => r.value !== null).length;
  return {
    name: 'record',
    passed: cells.length > 0 && cells.length === valued && off === 0,
    says: `${cells.length} of ${valued} cells scored, ${off} not exact and inside`
  };
}
