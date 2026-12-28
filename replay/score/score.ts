/** How close an engine's runs come to the record, line by line and cell by cell. */

import type { Line, MeasureContext, Reading, ReplayedHistory } from '../lib/form';
import { pick, seeded } from '../lib/random';
import { allLines, measure } from '../measures';
import { crps, quantile } from './crps';

/** How often runs are drawn again to find a difference's noise, and from what seed. */
const DRAWS = 200;
const DRAW_SEED = 1;

/**
 * One number a run for each `${line}|${cell}`; null where that run has none. Every list is as long
 * as the runs are many.
 */
export type Runs = { id: string; cells: Map<string, (number | null)[]>; cannotSay: string[] };
export type Verdict = 'better' | 'worse' | 'no finding' | 'not compared';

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
  missing: string[];
  /** The engine's runs. */
  runs: number;
  /** The cells the record has a value for, also on a line that is missing. */
  recordCells: number;
  cells: CellScore[];
  inside: number;
  scored: number;
  meanCrps: number | null;
  /** By the guess's id, over the cells both score: how many, and the guess's mean score, null
   *  when none. */
  against: Record<string, { meanCrps: number | null; verdict: Verdict; cells: number }>;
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

/**
 * The guess's mean score over the cells both score, and whether the engine's differs from it. A
 * finding needs a difference at least half as wide as the record's ranges, and more than twice
 * what drawing the runs again moves it by.
 */
function compare(cells: CellScore[], runs: Runs, guess: Runs): LineScore['against'][string] {
  const count = runsIn(guess);
  const shared = cells.flatMap((cell) => {
    const values = valuesOf(guess, cell.record);
    if (cell.crps === null || !enough(values, count)) return [];
    const { value, low, high } = cell.record;
    const width = (high ?? value!) - (low ?? value!);
    return [{ record: cell.record, own: cell.crps, other: crps(values, value!), width }];
  });
  if (shared.length === 0) return { meanCrps: null, verdict: 'not compared', cells: 0 };
  const other = mean(shared.map((s) => s.other));
  const apart = mean(shared.map((s) => s.own)) - other;
  const size = Math.abs(apart);
  const finding =
    size > 0 &&
    size >= mean(shared.map((s) => s.width)) / 2 &&
    size >
      2 *
        noiseOf(
          shared.map((s) => s.record),
          runs,
          guess
        );
  return {
    meanCrps: other,
    verdict: !finding ? 'no finding' : apart < 0 ? 'better' : 'worse',
    cells: shared.length
  };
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
      against: Object.fromEntries(guesses.map((guess) => [guess.id, compare(cells, runs, guess)]))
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

/**
 * Measures each history. One that is the same object as an earlier one is not measured again, and
 * none is kept once measured.
 */
export function runsOf(
  id: string,
  histories: Iterable<ReplayedHistory>,
  context: MeasureContext
): Runs {
  const measured = new WeakMap<ReplayedHistory, Reading[]>();
  const runs: Reading[][] = [];
  const cannotSay = new Set<string>();
  for (const history of histories) {
    const readings = measured.get(history) ?? measure(history, context);
    measured.set(history, readings);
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
  return { id, cells, cannotSay: [...cannotSay] };
}
