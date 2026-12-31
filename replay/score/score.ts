/** How close an engine's runs come to the record, line by line and cell by cell. */

import type {
  CannotSay,
  Family,
  Line,
  MeasureContext,
  Reading,
  ReplayedHistory
} from '../lib/form';
import { pick, seeded } from '../lib/random';
import { allLines, measure } from '../measures';
import { crps, quantile } from './crps';

/** How often runs are drawn again to find a difference's noise, and from what seed. */
const DRAWS = 200;
const DRAW_SEED = 1;
/** A side that draws at random says too little of itself in fewer runs than this. */
const LEAST_RUNS = 5;

/**
 * One number a run for each `${line}|${cell}`; null where that run has none. Every list is as long
 * as the runs are many.
 */
export type Runs = {
  id: string;
  cells: Map<string, (number | null)[]>;
  cannotSay: CannotSay[];
  /** Nothing is drawn at random: every run is the same. */
  sameEveryRun?: boolean;
};
export type Verdict = 'better' | 'worse' | 'no finding' | 'too few runs' | 'not compared';

/** A guess beside the runs on one line, over the cells both score. */
export interface Compared {
  /** The guess's mean score and the runs' over those cells; null when there are none. */
  meanCrps: number | null;
  ownCrps: number | null;
  verdict: Verdict;
  cells: number;
  /** What the line needs and the guess cannot say. */
  cannotSay: CannotSay[];
  /** The record has values on the line and no run of the guess gives any of them. */
  givesNothing: boolean;
}

export interface CellScore {
  line: string;
  cell: string;
  record: Reading;
  runsWithValue: number;
  middle: number | null;
  low80: number | null;
  high80: number | null;
  inside: boolean | null;
  crps: number | null;
}

export interface LineScore {
  line: Line;
  /** What the line needs and the engine cannot say. */
  missing: CannotSay[];
  /** The engine's runs. */
  runs: number;
  /** The cells the record has a value for, also on a line that is missing. */
  recordCells: number;
  cells: CellScore[];
  inside: number;
  scored: number;
  meanCrps: number | null;
  /** The record has values on the line and no run gives any of them, for no reason it names. */
  givesNothing: boolean;
  /** By the guess's id. */
  against: Record<string, Compared>;
}

const mean = (values: number[]): number => values.reduce((a, b) => a + b, 0) / values.length;
const keyOf = (line: string, cell: string): string => `${line}|${cell}`;

const runsIn = (runs: Runs): number =>
  [...runs.cells.values()].reduce((most, values) => Math.max(most, values.length), 0);

/** What a cell's runs give, from the least; `drawn`: of these runs only, each as often as named. */
function valuesOf(runs: Runs, record: Reading, drawn?: number[]): number[] {
  const all = runs.cells.get(keyOf(record.line, record.cell)) ?? [];
  const taken = drawn ? drawn.map((run) => all[run] ?? null) : all;
  return taken.filter((value) => value !== null).sort((a, b) => a - b);
}

/** A cell says something of an engine when at least half its runs have a value. */
const enough = (values: number[], runs: number): boolean =>
  values.length > 0 && values.length * 2 >= runs;

const tooFew = (runs: Runs): boolean => !runs.sameEveryRun && runsIn(runs) < LEAST_RUNS;

/** Whether the record has values here and no run gives a value to any of those cells. */
function nothingFor(readings: Reading[], runs: Runs): boolean {
  const held = readings.filter((r) => r.value !== null);
  return held.length > 0 && held.every((r) => valuesOf(runs, r).length === 0);
}

/** A cell scores when the record has a value and enough runs do. */
function scoreCell(record: Reading, runs: Runs, count: number): CellScore {
  const values = valuesOf(runs, record);
  const [low80, middle, high80] =
    values.length > 0
      ? [0.1, 0.5, 0.9].map((share) => quantile(values, share))
      : [null, null, null];
  const scored = record.value !== null && enough(values, count);
  return {
    line: record.line,
    cell: record.cell,
    record,
    runsWithValue: values.length,
    middle,
    low80,
    high80,
    // The record's value is no surer than its range, so the ranges have only to touch.
    inside: scored
      ? (record.low ?? record.value!) <= high80! && (record.high ?? record.value!) >= low80!
      : null,
    crps: scored ? crps(values, record.value!) : null
  };
}

/**
 * The standard deviation of the line's mean difference when whole runs are drawn again, with
 * replacement, on both sides. A run is drawn for all its cells, since they move together.
 */
function noiseOf(records: Reading[], runs: Runs, guess: Runs): number {
  const draw = seeded(DRAW_SEED);
  const sides = [runs, guess].map((side) => ({
    side,
    all: Array.from({ length: runsIn(side) }, (_, i) => i)
  }));
  const differences: number[] = [];
  for (let i = 0; i < DRAWS; i++) {
    const [own, other] = sides.map(({ side, all }) => ({
      side,
      drawn: all.map(() => pick(all, draw))
    }));
    const apart = records.flatMap((record) => {
      const a = valuesOf(own.side, record, own.drawn);
      const b = valuesOf(other.side, record, other.drawn);
      return a.length > 0 && b.length > 0 ? crps(a, record.value!) - crps(b, record.value!) : [];
    });
    if (apart.length > 0) differences.push(mean(apart));
  }
  const middle = mean(differences);
  const squares = differences.reduce((sum, d) => sum + (d - middle) ** 2, 0);
  return Math.sqrt(squares / Math.max(1, differences.length - 1));
}

/** The ends of the record's range, where a finding has to hold too: the value, where it has none. */
const ENDS: ((record: Reading) => number)[] = [
  ({ value, low }) => low ?? value!,
  ({ value, high }) => high ?? value!
];

const meanScore = (records: Reading[], runs: Runs): number =>
  mean(records.map((record) => crps(valuesOf(runs, record), record.value!)));

/** The verdict with these values for the record: a finding is over twice the noise there. */
function verdictOf(records: Reading[], runs: Runs, guess: Runs): Verdict {
  const apart = meanScore(records, runs) - meanScore(records, guess);
  if (apart === 0 || Math.abs(apart) <= 2 * noiseOf(records, runs, guess)) return 'no finding';
  return apart < 0 ? 'better' : 'worse';
}

/**
 * The guess's mean score over the cells both score, and whether the engine's differs from it.
 *
 * The record's doubt does not fall between the two: wherever it truly stands, both are scored
 * against that same figure. So how wide its range is says nothing of whether one is nearer. What
 * could undo a finding is that the other is nearer elsewhere in the range. Three places are tried:
 * all cells at their value, all at their low and all at their high. The verdict has to be the same
 * at each, by more than twice what drawing the runs again moves the difference by there. A record
 * with some cells low and others high is not tried, and a finding may turn there.
 */
function compare(
  cells: CellScore[],
  runs: Runs,
  guess: Runs
): Pick<Compared, 'meanCrps' | 'ownCrps' | 'verdict' | 'cells'> {
  const count = runsIn(guess);
  const shared = cells.flatMap(({ record, crps: own }) => {
    const values = valuesOf(guess, record);
    if (own === null || !enough(values, count)) return [];
    return [{ record, own, other: crps(values, record.value!) }];
  });
  if (shared.length === 0) {
    return { meanCrps: null, ownCrps: null, verdict: 'not compared', cells: 0 };
  }
  const both = {
    meanCrps: mean(shared.map((s) => s.other)),
    ownCrps: mean(shared.map((s) => s.own)),
    cells: shared.length
  };
  if (tooFew(runs) || tooFew(guess)) return { ...both, verdict: 'too few runs' };
  const records = shared.map(({ record }) => record);
  const verdict = verdictOf(records, runs, guess);
  const holds = (end: (record: Reading) => number) =>
    verdictOf(
      records.map((record) => ({ ...record, value: end(record) })),
      runs,
      guess
    ) === verdict;
  const stands = verdict !== 'no finding' && ENDS.every(holds);
  return { ...both, verdict: stands ? verdict : 'no finding' };
}

export function scoreRuns(record: Reading[], runs: Runs, guesses: Runs[]): LineScore[] {
  const byLine = Map.groupBy(record, (r) => r.line);
  const count = runsIn(runs);
  return allLines().map((line) => {
    const missing = line.needs.filter((need) => runs.cannotSay.includes(need));
    const readings = byLine.get(line.id) ?? [];
    const cells = missing.length > 0 ? [] : readings.map((r) => scoreCell(r, runs, count));
    const scores = cells.flatMap((c) => c.crps ?? []);
    return {
      line,
      missing,
      runs: count,
      recordCells: readings.filter((r) => r.value !== null).length,
      cells,
      inside: cells.filter((c) => c.inside === true).length,
      scored: scores.length,
      meanCrps: scores.length > 0 ? mean(scores) : null,
      givesNothing: missing.length === 0 && nothingFor(readings, runs),
      against: Object.fromEntries(
        guesses.map((guess) => [
          guess.id,
          {
            ...compare(cells, runs, guess),
            cannotSay: line.needs.filter((need) => guess.cannotSay.includes(need)),
            givesNothing: nothingFor(readings, guess)
          }
        ])
      )
    };
  });
}

/** Over lines with many records only. */
export function coverage(scores: LineScore[]): {
  inside: number;
  scored: number;
  recordCells: number;
} {
  const held = scores.filter((s) => s.line.manyRecords);
  const total = (of: 'inside' | 'scored' | 'recordCells') =>
    held.reduce((sum, s) => sum + s[of], 0);
  return { inside: total('inside'), scored: total('scored'), recordCells: total('recordCells') };
}

/** The first cell the two sets of readings give different values; null when there is none. */
function differsAt(one: Reading[], other: Reading[]): string | null {
  const values = (readings: Reading[]) =>
    new Map(readings.map((r) => [keyOf(r.line, r.cell), r.value]));
  const [a, b] = [values(one), values(other)];
  for (const key of new Set([...a.keys(), ...b.keys()])) if (a.get(key) !== b.get(key)) return key;
  return null;
}

/**
 * Measures each history. One that is the same object as an earlier one is not measured again, and
 * none is kept once measured. With `sameEveryRun`, a history measuring unlike the first throws.
 * `families`: those measured, all of them when not given.
 */
export function runsOf(
  id: string,
  histories: Iterable<ReplayedHistory>,
  context: MeasureContext,
  sameEveryRun?: boolean,
  families?: readonly Family[]
): Runs {
  const measured = new WeakMap<ReplayedHistory, Reading[]>();
  // Only the values of a run are read, and a sum's range takes time.
  const valuesOnly: MeasureContext = { ...context, ranges: false };
  const runs: Reading[][] = [];
  const cannotSay = new Set<CannotSay>();
  for (const history of histories) {
    const readings = measured.get(history) ?? measure(history, valuesOnly, families);
    measured.set(history, readings);
    const differs = sameEveryRun && runs.length > 0 ? differsAt(runs[0], readings) : null;
    if (differs !== null) {
      throw new Error(
        `${id} is marked as giving the same history every seed, ` +
          `but run ${runs.length + 1} differs from the first at ${differs}`
      );
    }
    runs.push(readings);
    for (const what of history.cannotSay) cannotSay.add(what);
  }
  const cells = new Map<string, (number | null)[]>();
  runs.forEach((readings, run) => {
    for (const { line, cell, value } of readings) {
      const key = keyOf(line, cell);
      let values = cells.get(key);
      if (!values) cells.set(key, (values = Array<number | null>(runs.length).fill(null)));
      values[run] = value;
    }
  });
  return { id, cells, cannotSay: [...cannotSay], ...(sameEveryRun && { sameEveryRun }) };
}
