import { describe, expect, it, vi } from 'vitest';
import type { Reading } from '../lib/form';
import { measure } from '../measures';
import { scoreRuns, type Runs } from '../score/score';
import { building, CONTEXT, historyOf } from '../test/make';
import { HOMES_FAMILIES, run, selftestProblems, selftests, type PartRun } from './selftest';
import { checkLine, sharesNear } from './selftest-shared';

/** The pace lines of a new building, which the average year can score: homes and buildings. */
const PACE_LINES = ['filed', 'authorised', 'work-began', 'completed'].flatMap((step) =>
  ['homes', 'buildings'].map((what) => `pace/${what}-${step}`)
);

/**
 * A record of `homes` homes in one building, and in another whose work alone is dated. The average
 * of one building in so many years is none, so the average year misses each of them.
 */
const made = (homes: number) =>
  historyOf([
    building({
      homes,
      events: { 'permit-filed': '2005-01-01', authorised: '2005-03-01', completed: '2005-09-01' }
    }),
    building({ homes, events: { 'work-began': '2015-03-01' } })
  ]);

/**
 * A guess of each pace line in the one year the record of 3 homes has something in, the same in
 * every run: right on each line but homes authorised, where it says `homes`.
 */
const guessing = (id: string, homes: number, lines = PACE_LINES): Runs => ({
  id,
  cells: new Map(
    lines.map((line) => {
      const cell = line.endsWith('work-began') ? '2015' : '2005';
      const right = line.startsWith('pace/homes') ? 3 : 1;
      const value = line === 'pace/homes-authorised' ? homes : right;
      return [`${line}|${cell}`, Array<number>(10).fill(value)];
    })
  ),
  cannotSay: []
});

// An empty record has no pace to fit.
vi.mock('../guesses/pace-model', () => ({
  paceModelGuess: () => ({ id: 'pace-model', cells: new Map(), cannotSay: [] })
}));
vi.mock('../guesses/work-model', () => ({ workModelCells: () => new Map() }));
// The command reads a record with nothing in it, on which no fault can show.
vi.mock('../record/sites', async () => {
  const { CONTEXT, historyOf } = await import('../test/make');
  return { theRecord: () => ({ history: historyOf([]), context: CONTEXT, key: 'none' }) };
});

describe('selftest', () => {
  // One building: there is no other order to put its years in, and the average year is as right as
  // the guess on the steps it never took.
  const one = historyOf([building({ homes: 3, events: { authorised: '2005-03-01' } })]);
  const checks = selftests(one, CONTEXT, [guessing('record-years', 3)]);

  it('says which check failed on a record that cannot show the fault', () => {
    expect(checks.map((c) => [c.name, c.passed])).toEqual([
      ['record', true],
      ['shuffled-years', false],
      ['independent', true],
      ['average-year', false]
    ]);
  });

  it('prints one line a check', () => {
    expect(checks.map(checkLine).map((l) => l.split(':')[0])).toEqual([
      'pass   record',
      'FAIL   shuffled-years',
      'pass   independent',
      'FAIL   average-year'
    ]);
  });

  it('passes the average year that every guess beats on every pace line', () => {
    const got = selftests(made(3), CONTEXT, [guessing('record-years', 3)]);
    expect(checkLine(got[3])).toBe(
      'pass   average-year: worse than record-years on 8 of 8 pace lines compared'
    );
  });
});

describe('a check that does not hold', () => {
  const failed = (name: string, history = made(3), truth?: Reading[], guesses: Runs[] = []) =>
    selftests(history, CONTEXT, guesses, truth).find((c) => c.name === name)!;

  it('fails the record when its score is not exact', () => {
    expect(failed('record', made(3), measure(made(4), CONTEXT, HOMES_FAMILIES)).passed).toBe(false);
  });

  it('fails the record when a reading with a value is not scored', () => {
    const truth = measure(made(3), CONTEXT, HOMES_FAMILIES);
    const more = { line: 'size/buildings', cell: 'none such', value: 1, low: 1, high: 1, n: 1 };
    const got = failed('record', made(3), [...truth, more]);
    expect(got.passed).toBe(false);
    expect(got.says).toMatch(/^\d+ of \d+ cells scored/);
  });

  it('fails independent projects on a record with no buildings', () => {
    expect(failed('independent', historyOf([])).passed).toBe(false);
  });

  it('fails the average year where it beats either guess', () => {
    const guesses = [guessing('record-years', 3), guessing('pace-model', 50)];
    const got = failed('average-year', made(3), undefined, guesses);
    expect(got.passed).toBe(false);
    expect(got.says).toBe(
      'worse than record-years on 8 of 8 pace lines compared; ' +
        'worse than pace-model on 7 of 8 pace lines compared, ' +
        'but better on pace/homes-authorised (3 against 47)'
    );
  });

  it('fails the average year where the score finds nothing', () => {
    // As far from the record as the average year: a comparison that tells nothing apart.
    const got = failed('average-year', made(3), undefined, [guessing('record-years', 0)]);
    expect(got.passed).toBe(false);
    expect(got.says).toBe(
      'worse than record-years on 7 of 8 pace lines compared, ' +
        'but no finding on pace/homes-authorised (3 against 3)'
    );
  });

  it('fails the average year where a guess lost a pace line', () => {
    const got = failed('average-year', made(3), undefined, [
      guessing('record-years', 3, PACE_LINES.slice(1))
    ]);
    expect(got.passed).toBe(false);
    expect(got.says).toBe(
      'worse than record-years on 7 of 7 pace lines compared, not compared on pace/homes-filed'
    );
  });

  it('fails the average year with nothing compared', () => {
    expect(failed('average-year', made(3)).passed).toBe(false);
    expect(failed('average-year', made(3), undefined, [guessing('none', 3)]).passed).toBe(true);
    const silent = { id: 'silent', cells: new Map(), cannotSay: [] };
    expect(failed('average-year', made(3), undefined, [silent]).passed).toBe(false);
  });

  it.each([
    ['homes', 4],
    ['work', 7]
  ])('makes the command exit 1 for the part of %s, with a line a check', async (part, lines) => {
    const out: string[] = [];
    const code = await run(['--part', part], { out: (l) => out.push(l), err: (l) => out.push(l) });
    expect(code).toBe(1);
    expect(out).toHaveLength(lines);
    expect(out.filter((l) => l.startsWith('FAIL'))).not.toEqual([]);
  });
});

describe('the two parts of the command', () => {
  const homes: PartRun = { part: 'homes', code: 0, out: ['pass   record: homes'], err: [] };
  const work: PartRun = { part: 'work', code: 0, out: ['pass   record: work'], err: [] };
  const ran = async (args: string[], parts: PartRun[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const io = { out: (l: string) => out.push(l), err: (l: string) => err.push(l) };
    return { code: await run(args, io, async () => parts), out, err };
  };
  const failing: PartRun = { ...work, code: 1, out: ['pass   record: a', 'FAIL   even-floors: b'] };
  const broken: PartRun = { ...work, code: 1, out: [], err: ['Error: no record'] };

  it('are printed one after the other, and pass when both do', async () => {
    expect(await ran([], [homes, work])).toEqual({
      code: 0,
      out: ['pass   record: homes', 'pass   record: work'],
      err: []
    });
  });

  it('fail when one does, or cannot run', async () => {
    expect((await ran([], [homes, failing])).code).toBe(1);
    expect(await ran([], [homes, broken])).toMatchObject({ code: 1, err: ['Error: no record'] });
    expect(
      (
        await ran(
          [],
          [
            { ...homes, code: 1 },
            { ...work, code: 2 }
          ]
        )
      ).code
    ).toBe(2);
  });

  it('take no other argument', async () => {
    for (const args of [['x'], ['--part'], ['--part', 'x'], ['--part', 'homes', 'x']])
      expect(await ran(args, [homes, work])).toEqual({
        code: 2,
        out: [],
        err: ['usage: npx tsx replay/cli.ts selftest [--part homes | work]']
      });
  });

  it('give `check` the lines that do not pass, and why a part said nothing', async () => {
    const problems = (parts: PartRun[]) => selftestProblems('.', async () => parts);
    expect(await problems([homes, work])).toEqual([]);
    expect(await problems([homes, failing])).toEqual(['FAIL   even-floors: b']);
    expect(await problems([homes, broken])).toEqual(['selftest --part work: Error: no record']);
    expect(await problems([homes, { ...broken, err: [] }])).toEqual([
      'selftest --part work: stopped with exit code 1'
    ]);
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
    const [line] = scoreRuns(record, runs, []).filter((s) => s.line.id === 'size/buildings');
    return sharesNear(line, 0.01);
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
