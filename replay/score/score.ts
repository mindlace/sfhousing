/** How close an engine's runs come to the record, line by line and cell by cell. */

import type { Line, MeasureContext, Reading, ReplayedHistory } from '../lib/form';
import { allLines, measure } from '../measures';
import { crps, quantile } from './crps';

/** One number a run for each `${line}|${cell}`; null where that run has none. */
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
  cells: CellScore[];
  inside: number;
  scored: number;
  meanCrps: number | null;
  /** By the guess's id. `meanCrps` is the guess's over the cells both have; null when none. */
  against: Record<string, { meanCrps: number | null; verdict: Verdict }>;
}

const mean = (values: number[]): number => values.reduce((a, b) => a + b, 0) / values.length;
const keyOf = (line: string, cell: string): string => `${line}|${cell}`;

const valuesOf = (runs: Runs, record: Reading): number[] =>
  (runs.cells.get(keyOf(record.line, record.cell)) ?? [])
    .filter((value) => value !== null)
    .sort((a, b) => a - b);

/** A cell scores when the record has a value and at least one run does. */
function scoreCell(record: Reading, runs: Runs): CellScore {
  const values = valuesOf(runs, record);
  const [low80, middle, high80] =
    values.length > 0
      ? [0.1, 0.5, 0.9].map((share) => quantile(values, share))
      : [null, null, null];
  const scored = record.value !== null && values.length > 0;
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

/** The guess's mean score over the cells both have, and whether the engine's differs from it. */
function compare(cells: CellScore[], guess: Runs): LineScore['against'][string] {
  const shared = cells.flatMap((cell) => {
    const values = valuesOf(guess, cell.record);
    if (cell.crps === null || values.length === 0) return [];
    const { value, low, high } = cell.record;
    return [
      { own: cell.crps, other: crps(values, value!), width: (high ?? value!) - (low ?? value!) }
    ];
  });
  if (shared.length === 0) return { meanCrps: null, verdict: 'not compared' };
  const other = mean(shared.map((s) => s.other));
  const apart = mean(shared.map((s) => s.own)) - other;
  const small = apart === 0 || Math.abs(apart) < mean(shared.map((s) => s.width)) / 2;
  return { meanCrps: other, verdict: small ? 'no finding' : apart < 0 ? 'better' : 'worse' };
}

export function scoreRuns(record: Reading[], runs: Runs, guesses: Runs[]): LineScore[] {
  const byLine = Map.groupBy(record, (r) => r.line);
  return allLines().map((line) => {
    const missing = line.needs.filter((need) => runs.cannotSay.includes(need));
    const readings = missing.length > 0 ? [] : (byLine.get(line.id) ?? []);
    const cells = readings.map((reading) => scoreCell(reading, runs));
    const scores = cells.flatMap((c) => c.crps ?? []);
    return {
      line,
      missing,
      cells,
      inside: cells.filter((c) => c.inside === true).length,
      scored: scores.length,
      meanCrps: scores.length > 0 ? mean(scores) : null,
      against: Object.fromEntries(guesses.map((guess) => [guess.id, compare(cells, guess)]))
    };
  });
}

/** Over lines with many records only. */
export function coverage(scores: LineScore[]): { inside: number; scored: number } {
  const held = scores.filter((s) => s.line.manyRecords);
  return {
    inside: held.reduce((sum, s) => sum + s.inside, 0),
    scored: held.reduce((sum, s) => sum + s.scored, 0)
  };
}

/** Measures each history. One that is the same object as an earlier one is not measured again. */
export function runsOf(
  id: string,
  histories: Iterable<ReplayedHistory>,
  context: MeasureContext
): Runs {
  const measured = new Map<ReplayedHistory, Reading[]>();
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
