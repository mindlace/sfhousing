import { describe, expect, it } from 'vitest';
import type { Reading } from '../lib/form';
import { allLines } from '../measures';
import { building, CONTEXT, historyOf } from '../test/make';
import { coverage, runsOf, scoreRuns, type Runs } from './score';

const PACE = 'pace/homes-authorised';

const record = (line: string, cell: string, value: number | null, low = value, high = value) =>
  ({ line, cell, value, low, high, n: 1 }) satisfies Reading;

/** Runs of one line, a list of each cell's values, one a run. */
const runs = (
  line: string,
  cells: Record<string, (number | null)[]>,
  o: Partial<Runs> = {}
): Runs => ({
  id: 'engine',
  cells: new Map(Object.entries(cells).map(([cell, values]) => [`${line}|${cell}`, values])),
  cannotSay: [],
  ...o
});

const scoreOf = (readings: Reading[], engine: Runs, guesses: Runs[] = [], line = PACE) =>
  scoreRuns(readings, engine, guesses).find((s) => s.line.id === line)!;

describe('a cell', () => {
  it('has the middle and the 80% range of its runs', () => {
    const [cell] = scoreOf(
      [record(PACE, '2005', 5)],
      runs(PACE, { '2005': [0, 10, 5, 2, 8, 1, 9, 4, 6, 3, 7] })
    ).cells;
    expect(cell).toMatchObject({ runsWithValue: 11, middle: 5, low80: 1, high80: 9 });
  });

  it("says inside when the record's range touches the engine's", () => {
    const inside = (low: number, high: number) =>
      scoreOf([record(PACE, '2005', low, low, high)], runs(PACE, { '2005': [10, 10] })).cells[0]
        .inside;
    expect(inside(8, 10)).toBe(true);
    expect(inside(10, 12)).toBe(true);
    expect(inside(8, 9)).toBe(false);
    expect(inside(11, 12)).toBe(false);
  });

  it('is scored on the runs that have it, and says how many', () => {
    const [row] = scoreOf([record(PACE, '2005', 5)], runs(PACE, { '2005': [null, 4, 6] })).cells;
    expect(row).toMatchObject({ runsWithValue: 2, middle: 5, crps: 0.5, inside: true });
  });

  it('that no run or no record has is unscored, with no NaN anywhere in the score', () => {
    const scores = scoreRuns(
      [record(PACE, '2005', 5), record(PACE, '2006', null), record(PACE, '2007', 5)],
      runs(PACE, { '2005': [null, null], '2006': [1, 2] }),
      [runs(PACE, { '2005': [1] }, { id: 'guess' })]
    );
    const line = scores.find((s) => s.line.id === PACE)!;
    expect(line).toMatchObject({ inside: 0, scored: 0, meanCrps: null });
    expect(line.cells.map((c) => [c.inside, c.crps])).toEqual(Array(3).fill([null, null]));
    expect(line.cells[0]).toMatchObject({ runsWithValue: 0, middle: null, low80: null });
    expect(line.cells[1]).toMatchObject({ runsWithValue: 2, middle: 1.5 });
    expect(line.against.guess).toEqual({ meanCrps: null, verdict: 'not compared' });
    const numbers: number[] = [];
    JSON.stringify(scores, (_, v: unknown) => {
      if (typeof v === 'number') numbers.push(v);
      return v;
    });
    expect(numbers.some(Number.isNaN)).toBe(false);
  });
});

describe('a line', () => {
  it('counts the cells inside of those scored, and their mean score', () => {
    const line = scoreOf(
      [record(PACE, '2005', 5), record(PACE, '2006', 5)],
      runs(PACE, { '2005': [5], '2006': [9] })
    );
    expect(line).toMatchObject({ inside: 1, scored: 2, meanCrps: 2, missing: [] });
  });

  it('that the engine cannot say is listed as missing', () => {
    const id = 'pace/homes-work-began';
    const line = scoreOf(
      [record(id, '2015', 5)],
      runs(id, {}, { cannotSay: ['event:work-began', 'floor-area'] }),
      [runs(id, { '2015': [5] }, { id: 'guess' })],
      id
    );
    expect(line).toMatchObject({
      missing: ['event:work-began'],
      cells: [],
      scored: 0,
      meanCrps: null
    });
    expect(line.against.guess.verdict).toBe('not compared');
  });

  it('is every line of the measures', () => {
    const ids = scoreRuns([], runs(PACE, {}), []).map((s) => s.line.id);
    expect(ids).toEqual(allLines().map((l) => l.id));
  });
});

describe('against a guess', () => {
  // The record's ranges are 4 and 2 wide, so a mean difference below 1.5 says nothing.
  const readings = [record(PACE, '2005', 10, 8, 12), record(PACE, '2006', 10, 9, 11)];
  const at = (x: number) => runs(PACE, { '2005': [x], '2006': [x] });
  const guess = { ...at(14), id: 'guess' };

  const verdict = (engine: Runs) => scoreOf(readings, engine, [guess]).against.guess;

  it('says better or worse of a difference as large as half the range', () => {
    expect(verdict(at(12.5))).toEqual({ meanCrps: 4, verdict: 'better' });
    expect(verdict(at(15.5))).toEqual({ meanCrps: 4, verdict: 'worse' });
  });

  it("makes no finding of a difference smaller than the record's range", () => {
    expect(verdict(at(12.6)).verdict).toBe('no finding');
    expect(verdict(at(14)).verdict).toBe('no finding');
  });

  it('makes no finding of a tie on a record with no range', () => {
    const exact = scoreOf([record(PACE, '2005', 10)], at(14), [guess]);
    expect(exact.against.guess.verdict).toBe('no finding');
  });

  it('compares over the cells both have', () => {
    const half = runs(PACE, { '2006': [10] }, { id: 'half' });
    const got = scoreOf(readings, at(14), [half]).against.half;
    expect(got).toEqual({ meanCrps: 0, verdict: 'worse' });
  });
});

describe('coverage', () => {
  it('is read without pace and irregularity', () => {
    const size = 'size/buildings';
    const scores = scoreRuns(
      [record(PACE, '2005', 5), record(size, '1', 0.5), record(size, '2-4', 0.5)],
      {
        id: 'engine',
        cells: new Map([
          [`${PACE}|2005`, [5]],
          [`${size}|1`, [0.5]],
          [`${size}|2-4`, [0.2]]
        ]),
        cannotSay: []
      },
      []
    );
    expect(coverage(scores)).toEqual({ inside: 1, scored: 2 });
  });
});

describe('the runs of an engine', () => {
  const made = (homes: number, cannotSay: string[] = []) =>
    historyOf([building({ homes, events: { authorised: '2010-03-01' } })], { cannotSay });

  it('holds one number a run for each cell, null where a run has none', () => {
    const got = runsOf('engine', [made(3), historyOf([]), made(7, ['floor-area'])], CONTEXT);
    expect(got.id).toBe('engine');
    expect(got.cells.get('pace/homes-authorised|2010')).toEqual([3, 0, 7]);
    expect(got.cells.get('size/buildings|2-4')).toEqual([1, null, 0]);
    expect(got.cannotSay).toEqual(['floor-area']);
  });

  it('gives a history that comes again the same numbers', () => {
    const history = made(3);
    const got = runsOf('engine', [history, history], CONTEXT);
    expect(got.cells.get('pace/homes-authorised|2010')).toEqual([3, 3]);
  });
});
