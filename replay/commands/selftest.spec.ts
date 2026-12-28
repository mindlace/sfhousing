import { describe, expect, it, vi } from 'vitest';
import type { Reading } from '../lib/form';
import { measure } from '../measures';
import { scoreRuns, type Runs } from '../score/score';
import { building, CONTEXT, historyOf } from '../test/make';
import { checkLine, run, selftests, sizesNear } from './selftest';

/** The pace lines the average year can score: a new building's, of each step, homes and buildings. */
const PACE_LINES = ['filed', 'authorised', 'work-began', 'completed'].flatMap((step) =>
  ['homes', 'buildings'].map((what) => `pace/${what}-${step}`)
);

/**
 * A guess of each pace line in one year, the same in every run: `homes` homes authorised, and on
 * every other line the 0 that the record of one authorised building and the average year both give.
 */
const guessing = (id: string, homes: number, lines = PACE_LINES): Runs => ({
  id,
  cells: new Map(
    lines.map((line) => {
      const cell = line.endsWith('work-began') ? '2015' : '2005';
      const value = line === 'pace/homes-authorised' ? homes : 0;
      return [`${line}|${cell}`, Array<number>(10).fill(value)];
    })
  ),
  cannotSay: []
});

// An empty record has no pace to fit.
vi.mock('../guesses/pace-model', () => ({
  paceModelGuess: () => ({ id: 'pace-model', cells: new Map(), cannotSay: [] })
}));
// The command reads a record with nothing in it, on which no fault can show.
vi.mock('../record/sites', async () => {
  const { CONTEXT, historyOf } = await import('../test/make');
  return { theRecord: () => ({ history: historyOf([]), context: CONTEXT, key: 'none' }) };
});

describe('selftest', () => {
  // One building: there is no other order to put its years in.
  const one = historyOf([building({ homes: 3, events: { authorised: '2005-03-01' } })]);
  // The average of one building in 21 years is none, further from 3 than the guess of 3.
  const checks = selftests(one, CONTEXT, [guessing('record-years', 3)]);

  it('says which check failed on a record that cannot show the fault', () => {
    expect(checks.map((c) => [c.name, c.passed])).toEqual([
      ['record', true],
      ['shuffled-years', false],
      ['independent', true],
      ['average-year', true]
    ]);
  });

  it('prints one line a check', () => {
    expect(checks.map(checkLine).map((l) => l.split(':')[0])).toEqual([
      'pass   record',
      'FAIL   shuffled-years',
      'pass   independent',
      'pass   average-year'
    ]);
    expect(checkLine(checks[3])).toBe(
      'pass   average-year: better than record-years on 0 of 8 pace lines compared'
    );
  });
});

describe('a check that does not hold', () => {
  const made = (homes: number) =>
    historyOf([building({ homes, events: { authorised: '2005-03-01' } })]);
  const failed = (name: string, history = made(3), truth?: Reading[], guesses: Runs[] = []) =>
    selftests(history, CONTEXT, guesses, truth).find((c) => c.name === name)!;

  it('fails the record when its score is not exact', () => {
    expect(failed('record', made(3), measure(made(4), CONTEXT)).passed).toBe(false);
  });

  it('fails the record when a reading with a value is not scored', () => {
    const truth = measure(made(3), CONTEXT);
    const more = { line: 'size/buildings', cell: 'none such', value: 1, low: 1, high: 1, n: 1 };
    const got = failed('record', made(3), [...truth, more]);
    expect(got.passed).toBe(false);
    expect(got.says).toMatch(/^\d+ of \d+ cells scored/);
  });

  it('fails independent projects on a record with no buildings', () => {
    expect(failed('independent', historyOf([])).passed).toBe(false);
  });

  it('fails the average year where it beats either guess', () => {
    // No homes is what the average says of 2005, and the record has none there either.
    const truth = measure(made(3), CONTEXT).map((r) =>
      r.cell === '2005' ? { ...r, value: 0, low: 0, high: 0 } : r
    );
    const guesses = [guessing('record-years', 0), guessing('pace-model', 50)];
    const got = failed('average-year', made(3), truth, guesses);
    expect(got.passed).toBe(false);
    expect(got.says).toBe(
      'better than record-years on 0 of 8 pace lines compared; ' +
        'better than pace-model on 1 of 8 pace lines compared: pace/homes-authorised 0 against 50'
    );
  });

  it('fails the average year where a guess lost a pace line', () => {
    const got = failed('average-year', made(3), undefined, [
      guessing('record-years', 3, PACE_LINES.slice(1))
    ]);
    expect(got.passed).toBe(false);
    expect(got.says).toBe(
      'better than record-years on 0 of 7 pace lines compared, not compared on pace/homes-filed'
    );
  });

  it('fails the average year with nothing compared', () => {
    expect(failed('average-year', made(3)).passed).toBe(false);
    expect(failed('average-year', made(3), undefined, [guessing('none', 3)]).passed).toBe(true);
    const silent = { id: 'silent', cells: new Map(), cannotSay: [] };
    expect(failed('average-year', made(3), undefined, [silent]).passed).toBe(false);
  });

  it('makes the command exit 1', async () => {
    const out: string[] = [];
    const code = await run([], { out: (l) => out.push(l), err: (l) => out.push(l) });
    expect(code).toBe(1);
    expect(out.filter((l) => l.startsWith('FAIL'))).not.toEqual([]);
  });
});

describe('the sizes of the years in the wrong order', () => {
  /** `size/buildings` of one history with these shares, on a record of two halves. */
  const sizes = (...shares: number[]) => {
    const cells = ['1', '2-4'].slice(0, shares.length);
    const record = ['1', '2-4'].map((cell): Reading => ({
      line: 'size/buildings',
      cell,
      value: 0.5,
      low: 0.5,
      high: 0.5,
      n: 2
    }));
    const runs = {
      id: 'engine',
      cells: new Map(cells.map((cell, i) => [`size/buildings|${cell}`, [shares[i]]])),
      cannotSay: []
    };
    return sizesNear(scoreRuns(record, runs, []).find((s) => s.line.id === 'size/buildings')!);
  };

  it("pass within 0.01 of the record's, though outside its points", () => {
    const got = sizes(0.509, 0.491);
    expect(got.passed).toBe(true);
    expect(got.largest).toBeCloseTo(0.009, 10);
  });

  it('fail with one share 0.02 off', () => {
    const got = sizes(0.5, 0.48);
    expect(got.passed).toBe(false);
    expect(got.largest).toBeCloseTo(0.02, 10);
  });

  it('fail with a share the history does not give', () => {
    expect(sizes(0.5).passed).toBe(false);
  });
});
