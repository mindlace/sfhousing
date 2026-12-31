/** Proves on the real record that the score can fail an engine on work space. */

import { averageYear } from '../engines/average-year';
import { allFinished, evenFloors, usesExchanged } from '../engines/faults';
import { independent } from '../engines/independent';
import { shuffledYears } from '../engines/moved-years';
import { recordEngine } from '../engines/record';
import type { Engine, MeasureContext, Reading, ReplayedHistory } from '../lib/form';
import { thousands } from '../run/figures';
import type { LineScore, Runs } from '../score/score';
import {
  cellOf,
  cellSays,
  count,
  lineOf,
  recordCheck,
  scored,
  share,
  sharesNear,
  shown,
  type Check
} from './selftest-shared';

/**
 * How far a size share of the years in the wrong order may be from the record's. One history has no
 * spread, and a building authorised after its project's first falls out when the project moves near
 * the last day. Today's record has none that does, so its shares are the same to the last digit:
 * the limit catches a move that loses or changes buildings.
 */
const SIZE_WITHIN = 0.03;

/** Whether every cell the record has a value for scores 0: the engine gives the same. */
function isExact({ cells, recordCells }: LineScore): boolean {
  const held = cells.filter((c) => c.crps !== null);
  return recordCells > 0 && held.length === recordCells && held.every((c) => c.crps === 0);
}
const exactSays = (line: LineScore): string =>
  `${line.line.id} ${isExact(line) ? 'exact' : `not exact, mean score ${shown(line.meanCrps)}`}`;

/** The verdict against a guess, with both scores. */
function verdictSays(line: LineScore, guess: string): string {
  const { verdict, ownCrps, meanCrps } = line.against[guess];
  return `${verdict} on ${line.line.id} (${thousands(ownCrps)} against ${thousands(meanCrps)})`;
}

const RECORD_YEARS = 'record-years';
const isWorse = (line: LineScore): boolean => line.against[RECORD_YEARS]?.verdict === 'worse';

/** Worse than the record's own years drawn on each of these lines, and what it says of each. */
function worseOn(scores: LineScore[], ids: string[]): { passed: boolean; says: string } {
  const lines = ids.map((id) => lineOf(scores, id));
  return {
    passed: lines.every(isWorse),
    says: `than ${RECORD_YEARS}: ${lines.map((l) => verdictSays(l, RECORD_YEARS)).join(', ')}`
  };
}

function shuffledYearsCheck(scores: LineScore[]): Check {
  const pace = lineOf(scores, 'work/authorised-all');
  const follows = ['work/irregular-all-authorised', 'follows-last'] as const;
  const sizes = sharesNear(lineOf(scores, 'work/buildings-by-size'), SIZE_WITHIN);
  return {
    name: 'shuffled-years',
    passed: share(pace) < 0.5 && cellOf(scores, ...follows)?.inside === false && sizes.passed,
    says: [
      count(pace),
      cellSays(scores, ...follows),
      `work/buildings-by-size largest difference ${shown(sizes.largest)}, limit ${SIZE_WITHIN}`
    ].join('; ')
  };
}

function independentCheck(scores: LineScore[]): Check {
  const largest = ['work/largest-share', '10%'] as const;
  const ratio = ['work/irregular-all-authorised', 'variance-ratio'] as const;
  return {
    name: 'independent',
    passed: cellOf(scores, ...largest)?.inside === true,
    // The ratio is told and not judged: buildings with nothing in common may give the record's.
    says: [cellSays(scores, ...largest), `not judged: ${cellSays(scores, ...ratio)}`].join('; ')
  };
}

/**
 * The average year misses the pace of all work space and of offices by more than a draw of the
 * record's own years does, and beats neither guess on any flow by year.
 */
function averageYearCheck(scores: LineScore[], guesses: Runs[]): Check {
  const worse = worseOn(scores, [
    'work/completed-all',
    'work/completed-office',
    'work/authorised-office'
  ]);
  const flows = scores.filter((s) => s.line.family === 'work' && s.line.yearly);
  const compared = flows.flatMap((s) =>
    guesses.filter(({ id }) => s.against[id].cells > 0).map(({ id }) => ({ line: s, id }))
  );
  const better = compared.filter(({ line, id }) => line.against[id].verdict === 'better');
  const wins = better.map(({ line, id }) => `, but than ${id} ${verdictSays(line, id)}`).join('');
  return {
    name: 'average-year',
    passed: worse.passed && compared.length > 0 && better.length === 0,
    says:
      `${worse.says}; ` +
      `better in ${better.length} of ${compared.length} comparisons by year${wins}`
  };
}

/** Offices, shops and industrial space, authorised and completed. */
const EXCHANGED = ['authorised', 'completed'].flatMap((step) =>
  ['office', 'retail', 'industrial'].map((use) => `work/${step}-${use}`)
);

function usesExchangedCheck(scores: LineScore[]): Check {
  const worse = worseOn(scores, EXCHANGED);
  const same = ['work/authorised-all', 'work/mixed-buildings'].map((id) => lineOf(scores, id));
  return {
    name: 'uses-exchanged',
    passed: worse.passed && same.every(isExact),
    says: [worse.says, ...same.map(exactSays)].join('; ')
  };
}

function evenFloorsCheck(scores: LineScore[]): Check {
  const id = 'work/largest-share';
  const cells = ['1%', '5%', '10%'];
  const buildings = lineOf(scores, 'work/buildings-authorised');
  return {
    name: 'even-floors',
    passed: cells.every((cell) => cellOf(scores, id, cell)?.inside === false) && isExact(buildings),
    says: [...cells.map((cell) => cellSays(scores, id, cell)), exactSays(buildings)].join('; ')
  };
}

/**
 * 0 in every cell that the record has a value for, and outside in each whose record is surely above
 * 0, of which there is one. A cell that the engine gives nothing for is not 0.
 */
function noneOn(line: LineScore): { passed: boolean; says: string } {
  const held = line.cells.filter((c) => c.record.value !== null);
  const zero = held.filter((c) => c.crps !== null && c.low80 === 0 && c.high80 === 0);
  const above = held.filter((c) => c.record.low! > 0);
  const outside = above.filter((c) => c.inside === false);
  return {
    passed: zero.length === held.length && above.length > 0 && outside.length === above.length,
    says:
      `${line.line.id} 0 in ${zero.length} of ${held.length} cells, ` +
      `outside in ${outside.length} of ${above.length} whose low is above 0`
  };
}

function allFinishedCheck(scores: LineScore[]): Check {
  const lines = ['work/endings-authorised-ended', 'work/office-given-back'].map((id) =>
    noneOn(lineOf(scores, id))
  );
  return {
    name: 'all-finished',
    passed: lines.every((l) => l.passed),
    says: lines.map((l) => l.says).join('; ')
  };
}

/**
 * The seven checks of work space by name, each worked out when it is asked for. `truth`: the
 * readings of the family scored against. Of the guesses only the flows by year are read.
 */
export function workChecks(
  record: ReplayedHistory,
  context: MeasureContext,
  guesses: Runs[],
  truth: Reading[]
) {
  const run = (engine: Engine, beside: Runs[] = []) =>
    scored(engine, truth, context, ['work'], beside);

  return {
    record: () => recordCheck(run(recordEngine(record)), truth),
    'shuffled-years': () => shuffledYearsCheck(run(shuffledYears(record))),
    independent: () => independentCheck(run(independent(record))),
    'average-year': () => averageYearCheck(run(averageYear(record), guesses), guesses),
    'uses-exchanged': () => {
      const recordYears = guesses.filter(({ id }) => id === RECORD_YEARS);
      return usesExchangedCheck(run(usesExchanged(record), recordYears));
    },
    'even-floors': () => evenFloorsCheck(run(evenFloors(record))),
    'all-finished': () => allFinishedCheck(run(allFinished(record)))
  };
}

/** All seven, in that order. */
export const workSelftests = (...given: Parameters<typeof workChecks>): Check[] =>
  Object.values(workChecks(...given)).map((check) => check());
