import { describe, expect, it, vi } from 'vitest';
import type { CannotSay, Reading } from '../lib/form';
import { seeded } from '../lib/random';
import { allLines, FAMILIES } from '../measures';
import { building, CONTEXT, historyOf } from '../test/make';
import { coverage, runsOf, scoreRuns, type Runs } from './score';

const PACE = 'pace/homes-authorised';

const record = (
  line: string,
  cell: string,
  value: number | null,
  low: number | null = value,
  high: number | null = value
) => ({ line, cell, value, low, high, n: 1 }) satisfies Reading;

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
    expect(line.against.guess).toMatchObject({ verdict: 'not compared', cells: 0 });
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
  const readings = [record(PACE, '2005', 10, 8, 12), record(PACE, '2006', 10, 9, 11)];
  const at = (x: number) => runs(PACE, { '2005': [x], '2006': [x] }, { sameEveryRun: true });
  const guess = { ...at(14), id: 'guess' };

  const verdict = (engine: Runs, of = readings) => scoreOf(of, engine, [guess]).against.guess;

  it('says better or worse of a difference that stands at the value and at both ends', () => {
    expect(verdict(at(12.5))).toMatchObject({ meanCrps: 4, ownCrps: 2.5, verdict: 'better' });
    expect(verdict(at(15.5))).toMatchObject({ meanCrps: 4, ownCrps: 5.5, verdict: 'worse' });
  });

  it('makes a finding of a small difference under a wide range, which does not hide it', () => {
    const wide = [record(PACE, '2005', 10, 0, 13), record(PACE, '2006', 10, 0, 13)];
    expect(verdict(at(13.5), wide).verdict).toBe('better');
    expect(verdict(at(14.5), wide).verdict).toBe('worse');
  });

  it('makes no finding where one end of the range is for the engine and the other against', () => {
    // The engine is nearer to 10 and to 8, the guess to 12.5.
    const high = [record(PACE, '2005', 10, 8, 12.5), record(PACE, '2006', 10, 8, 12.5)];
    expect(verdict(at(10), high).verdict).toBe('no finding');
    // The guess is nearer to 14 and to 15, the engine to 11.5.
    const low = [record(PACE, '2005', 14, 11.5, 15), record(PACE, '2006', 14, 11.5, 15)];
    expect(verdict(at(10), low).verdict).toBe('no finding');
  });

  it('makes no finding of a tie at one end', () => {
    // 12 and 14 are as far from 13.
    const tied = [record(PACE, '2005', 10, 9, 13), record(PACE, '2006', 10, 9, 13)];
    expect(verdict(at(12), tied).verdict).toBe('no finding');
  });

  it('takes the value of a cell with no low or high for them', () => {
    const open = [record(PACE, '2005', 10, null, null), record(PACE, '2006', 10, 8, null)];
    expect(verdict(at(12), open).verdict).toBe('better');
    expect(verdict(at(16), open).verdict).toBe('worse');
  });

  it('gives the scores at the value of the record, whatever the range', () => {
    const wide = [record(PACE, '2005', 10, 0, 30), record(PACE, '2006', 10, 0, 30)];
    expect(verdict(at(12), wide)).toMatchObject({ ownCrps: 2, meanCrps: 4 });
  });

  it('makes no finding of a tie on a record with no range', () => {
    const exact = scoreOf([record(PACE, '2005', 10)], at(14), [guess]);
    expect(exact.against.guess.verdict).toBe('no finding');
  });

  it('compares over the cells both have', () => {
    const half = runs(PACE, { '2006': [10] }, { id: 'half', sameEveryRun: true });
    const got = scoreOf(readings, at(14), [half]).against.half;
    expect(got).toMatchObject({ meanCrps: 0, ownCrps: 4, verdict: 'worse', cells: 1 });
  });
});

describe("a finding and the runs' own noise", () => {
  const years = Array.from({ length: 21 }, (_, i) => String(2005 + i));
  const truth = years.map((year) => record(PACE, year, 10));
  /** 100 runs a year, each `middle` give or take 5. */
  const noisy = (id: string, middle: number, seed: number): Runs => {
    const draw = seeded(seed);
    const cells = years.map((year) => [
      year,
      Array.from({ length: 100 }, () => middle - 5 + 10 * draw())
    ]);
    return runs(PACE, Object.fromEntries(cells), { id });
  };
  const verdict = (engine: Runs, guess: Runs) =>
    scoreOf(truth, engine, [guess]).against[guess.id].verdict;

  it('makes no finding between two sets of runs of one engine', () => {
    for (let seed = 1; seed <= 9; seed += 2)
      expect(verdict(noisy('a', 11, seed), noisy('b', 11, seed + 100))).toBe('no finding');
  });

  it('says worse of an engine that is plainly off, and better seen from the other side', () => {
    const [off, near] = [noisy('off', 25, 1), noisy('near', 10, 2)];
    expect(verdict(off, near)).toBe('worse');
    expect(verdict(near, off)).toBe('better');
  });

  it('makes no finding where the difference at one end is no more than chance', () => {
    const [far, near] = [noisy('far', 30, 1), noisy('near', 29, 2)];
    const at = (high: number) => {
      const ranged = years.map((year) => record(PACE, year, 10, 10, high));
      return scoreOf(ranged, far, [near]).against.near.verdict;
    };
    expect(at(11)).toBe('worse');
    // As far from the middle of the one as of the other.
    expect(at(29.5)).toBe('no finding');
  });

  it('works the noise out at each end, where it may be more than at the value', () => {
    // 100 runs spread evenly from -6 to 6: twice the noise is 0.19 at 0, and 0.70 far from them.
    const spread = Array.from({ length: 100 }, (_, i) => -6 + (12 * (i + 0.5)) / 100);
    const guess = runs(PACE, { '2005': spread }, { id: 'guess' });
    const at = (value: number, high: number) =>
      scoreOf(
        [record(PACE, '2005', 0, 0, high)],
        runs(PACE, { '2005': [value] }, { sameEveryRun: true }),
        [guess]
      ).against.guess.verdict;
    // Worse by 0.6 at 0, and by 0.4 at 30: more than chance at 0, and less than chance at 30.
    expect(at(1.6, 0)).toBe('worse');
    expect(at(1.6, 30)).toBe('no finding');
    // Worse by 0.25 at 0, and by 0.75 at 30: more than chance at both.
    expect(at(1.25, 30)).toBe('worse');
  });

  it('gives the same verdicts when run twice', () => {
    const score = () => scoreRuns(truth, noisy('a', 10.6, 3), [noisy('b', 10, 4)]);
    expect(score()).toEqual(score());
  });
});

describe('a verdict from few runs', () => {
  const truth = [record(PACE, '2005', 10)];
  const side = (id: string, count: number, value: number, sameEveryRun?: boolean) =>
    runs(PACE, { '2005': Array<number>(count).fill(value) }, { id, sameEveryRun });
  const verdict = (engine: Runs, guess: Runs) => scoreOf(truth, engine, [guess]).against[guess.id];

  it('needs 5 runs of each side that draws at random', () => {
    expect(verdict(side('a', 5, 10), side('b', 5, 20)).verdict).toBe('better');
    for (const [own, other] of [
      [4, 5],
      [5, 4],
      [1, 1]
    ])
      expect(verdict(side('a', own, 10), side('b', other, 20))).toMatchObject({
        verdict: 'too few runs',
        cells: 1,
        ownCrps: 0,
        meanCrps: 10
      });
  });

  it('needs no number of runs of a side that draws nothing', () => {
    expect(verdict(side('a', 1, 10, true), side('b', 5, 20)).verdict).toBe('better');
    expect(verdict(side('a', 5, 10), side('b', 1, 20, true)).verdict).toBe('better');
  });
});

describe('a line given nothing', () => {
  const truth = [record(PACE, '2005', 10), record(PACE, '2006', null)];
  const silent = runs(PACE, { '2006': [1] }, { id: 'silent' });

  it('is said of the engine and of a guess', () => {
    const line = scoreOf(truth, silent, [{ ...silent, id: 'guess' }]);
    expect(line.givesNothing).toBe(true);
    expect(line.against.guess).toMatchObject({ givesNothing: true, cannotSay: [] });
    const full = runs(PACE, { '2005': [1] });
    expect(scoreOf(truth, full, [{ ...full, id: 'guess' }])).toMatchObject({
      givesNothing: false,
      against: { guess: { givesNothing: false } }
    });
  });

  it('is said with what cannot be said, where that is why', () => {
    const id = 'pace/homes-work-began';
    const cannot = runs(id, {}, { id: 'guess', cannotSay: ['event:work-began', 'stories'] });
    const line = scoreOf([record(id, '2015', 5)], runs(id, {}), [cannot], id);
    expect(line.against.guess.cannotSay).toEqual(['event:work-began']);
  });

  it('is not said of a record with no value', () => {
    expect(scoreOf([record(PACE, '2006', null)], silent).givesNothing).toBe(false);
  });
});

describe('an engine that says less', () => {
  const size = 'size/buildings';
  const truth = [record(size, '1', 0.5), record(size, '2-4', 0.5)];
  const once = runs(size, { '1': [0.5, ...Array<null>(99).fill(null)] });
  const full = runs(
    size,
    { '1': Array<number>(100).fill(0.6), '2-4': Array<number>(100).fill(0.4) },
    { id: 'full' }
  );

  it('gets no score and no verdict from a cell 1 run in 100 has', () => {
    const scores = scoreRuns(truth, once, [full]);
    const line = scores.find((s) => s.line.id === size)!;
    expect(line).toMatchObject({ runs: 100, recordCells: 2, inside: 0, scored: 0, meanCrps: null });
    expect(line.cells.map((c) => c.runsWithValue)).toEqual([1, 0]);
    expect(line.against.full).toMatchObject({
      meanCrps: null,
      ownCrps: null,
      verdict: 'not compared',
      cells: 0
    });
    expect(coverage(scores)).toEqual({ inside: 0, scored: 0, recordCells: 2 });
  });

  it('is scored on a cell half the runs have, and not below', () => {
    const scored = (values: (number | null)[]) =>
      scoreOf(truth, runs(size, { '1': values }), [], size).scored;
    expect(scored([0.5, null])).toBe(1);
    expect(scored([0.5, null, null])).toBe(0);
  });

  it('is not compared on a cell few runs of the guess have', () => {
    const rare = { ...once, id: 'rare' };
    expect(scoreOf(truth, full, [rare], size).against.rare.cells).toBe(0);
  });

  it("shows the record's cells on a line it cannot say", () => {
    const id = 'pace/homes-work-began';
    const line = scoreOf(
      [record(id, '2015', 5), record(id, '2016', null)],
      runs(id, {}, { cannotSay: ['event:work-began'] }),
      [],
      id
    );
    expect(line.recordCells).toBe(1);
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
    expect(coverage(scores)).toEqual({ inside: 1, scored: 2, recordCells: 2 });
  });
});

describe('the runs of an engine', () => {
  const made = (homes: number, cannotSay: CannotSay[] = []) =>
    historyOf([building({ homes, events: { authorised: '2010-03-01' } })], { cannotSay });

  it('holds one number a run for each cell, null where a run has none', () => {
    const got = runsOf('engine', [made(3), historyOf([]), made(7, ['floor-area'])], CONTEXT);
    expect(got.id).toBe('engine');
    expect(got.cells.get('pace/homes-authorised|2010')).toEqual([3, 0, 7]);
    expect(got.cells.get('size/buildings|2-4')).toEqual([1, null, 0]);
    expect(got.cannotSay).toEqual(['floor-area']);
  });

  it('are measured for their values alone, with no range', () => {
    const read = vi.spyOn(FAMILIES.work, 'read');
    try {
      runsOf('engine', [made(3)], CONTEXT);
      expect(read.mock.calls.map(([, context]) => context)).toEqual([
        { ...CONTEXT, ranges: false }
      ]);
    } finally {
      read.mockRestore();
    }
  });

  it('gives a history that comes again the same numbers', () => {
    const history = made(3);
    const got = runsOf('engine', [history, history], CONTEXT);
    expect(got.cells.get('pace/homes-authorised|2010')).toEqual([3, 3]);
  });
});

describe('an engine that says every run is the same', () => {
  const made = (homes: number) =>
    historyOf([building({ id: 'one', homes, events: { authorised: '2005-03-01' } })]);

  it('is refused when its runs differ, by name', () => {
    expect(() => runsOf('steady', [made(3), made(3), made(4)], CONTEXT, true)).toThrow(
      /^steady is marked as giving the same history every seed, but run 3 differs/
    );
    expect(runsOf('steady', [made(3), made(3)], CONTEXT, true).sameEveryRun).toBe(true);
    expect(() => runsOf('steady', [made(3), made(4)], CONTEXT)).not.toThrow();
  });
});
