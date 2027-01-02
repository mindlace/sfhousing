import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { main, suiteTimes } from './suite-times';

const dir = mkdtempSync(join(tmpdir(), 'suite-times-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const DAY = 24 * 60 * 60_000;
const START = Date.UTC(2026, 0, 1);

interface Run {
  label?: string;
  repo?: string;
  origin?: string;
  state?: string;
  /** Days after 1 January 2026. */
  day?: number;
  /** Seconds by file. */
  files?: Record<string, number>;
}

let made = 0;
/** The lines chreode writes for one run: its grant, a telemetry line a file, its release. */
function run({
  label = 'test:app',
  repo = 'mindlace/sfhousing',
  origin = 'signoff',
  state = 'passed',
  day = 0,
  files = { 'a.spec.ts': 1 }
}: Run): string[] {
  const grantId = `grant-${made++}`;
  const at = START + day * DAY;
  return [
    { v: 1, at, type: 'grant', grantId, unit: { key: { repo, label, variant: '' } }, origin },
    ...Object.entries(files).map(([file, seconds]) => ({
      v: 1,
      at,
      type: 'telemetry',
      grantId,
      records: [
        { type: 'file', runner: 'vitest', project: 'app', file, durationMs: seconds * 1000 },
        { type: 'failure', event: {} }
      ]
    })),
    { v: 1, at, type: 'release', grantId, outcome: { state, exitCode: 0, durationMs: 5 } }
  ].map((line) => JSON.stringify(line));
}

describe('suiteTimes', () => {
  it('sums the files of a run and takes the median of the runs', () => {
    const lines = [
      ...run({ files: { 'a.spec.ts': 1, 'b.spec.ts': 2 } }),
      ...run({ files: { 'a.spec.ts': 4, 'b.spec.ts': 6 } }),
      ...run({ files: { 'a.spec.ts': 2, 'b.spec.ts': 3 } })
    ];
    expect(suiteTimes(lines, {})).toEqual({
      suites: [{ suite: 'test:app', seconds: 5, runs: 3, was: null, grown: false }],
      slowest: [
        { file: 'b.spec.ts', seconds: 3 },
        { file: 'a.spec.ts', seconds: 2 }
      ],
      unread: 0,
      newest: START
    });
  });

  it('counts only runs of this repository that signoff started and that passed', () => {
    const lines = [
      ...run({}),
      ...run({ state: 'failed', files: { 'a.spec.ts': 100 } }),
      ...run({ origin: 'run', files: { 'a.spec.ts': 100 } }),
      ...run({ repo: 'someone/other', files: { 'a.spec.ts': 100 } })
    ];
    const { suites, unread } = suiteTimes(lines, {});
    expect(suites).toMatchObject([{ seconds: 1, runs: 1 }]);
    expect(unread).toBe(0);
  });

  it('takes the last ten of twelve runs, by when they ended', () => {
    const runs = Array.from({ length: 12 }, (_, day) =>
      run({ day, files: { 'a.spec.ts': day < 2 ? 1000 : day } })
    );
    const { suites, newest } = suiteTimes(runs.reverse().flat(), {});
    expect(suites).toMatchObject([{ seconds: 6.5, runs: 10 }]);
    expect(newest).toBe(START + 11 * DAY);
  });

  it('leaves out a run with no test files and a suite that is not a step', () => {
    const lines = [...run({ label: 'lint', files: {} }), ...run({ label: 'old' }), ...run({})];
    const names = (steps?: Set<string>) =>
      suiteTimes(lines, {}, 10, steps).suites.map((s) => s.suite);
    expect(names().sort()).toEqual(['old', 'test:app']);
    expect(names(new Set(['lint', 'test:app']))).toEqual(['test:app']);
  });

  it('leaves out of the slowest files one that the newest run no longer has', () => {
    const lines = [
      ...run({ day: 0, files: { 'gone.spec.ts': 9, 'a.spec.ts': 1 } }),
      ...run({ day: 1, files: { 'a.spec.ts': 1 } })
    ];
    expect(suiteTimes(lines, {}).slowest).toEqual([{ file: 'a.spec.ts', seconds: 1 }]);
  });

  it.each([
    { seconds: 12.1, was: 10, grown: true },
    { seconds: 12, was: 10, grown: false },
    // 1.2 × 3 is a little under 3.6 in floating point.
    { seconds: 3.6, was: 3, grown: false },
    { seconds: 1000, was: null, grown: false }
  ])('$seconds s beside $was: grown $grown', ({ seconds, was, grown }) => {
    const lines = run({ files: { 'a.spec.ts': seconds } });
    expect(suiteTimes(lines, was === null ? {} : { 'test:app': was }).suites).toEqual([
      { suite: 'test:app', seconds, runs: 1, was, grown }
    ]);
  });

  it('counts the lines it cannot read and passes over the other records', () => {
    const lines = [
      '{"v":1,"at":17',
      'null',
      JSON.stringify({ type: 'grant', grantId: 'no-unit' }),
      JSON.stringify({ type: 'sample', trees: [] }),
      '',
      ...run({})
    ];
    const { suites, unread } = suiteTimes(lines, {});
    expect(unread).toBe(3);
    expect(suites).toMatchObject([{ seconds: 1 }]);
  });
});

describe('main', () => {
  let folders = 0;
  function call(argv: string[], runs: string[][], figures: object) {
    const folder = join(dir, String(folders++));
    const log = join(folder, 'log');
    const record = join(folder, 'times.json');
    mkdirSync(log, { recursive: true });
    runs.forEach((lines, i) => writeFileSync(join(log, `${i}.jsonl`), lines.join('\n') + '\n'));
    writeFileSync(record, JSON.stringify(figures));
    const out: string[] = [];
    const code = main(argv, { log, record, out: (l) => out.push(l), err: (l) => out.push(l) });
    return { code, text: out.join('\n'), record: JSON.parse(readFileSync(record, 'utf8')) };
  }
  const figures = { date: '2025-12-01', seconds: { 'test:app': 1, 'test:client': 7, gone: 3 } };

  it('prints the suites, names those that have grown and exits 0', () => {
    const { code, text, record } = call([], [run({ files: { 'a.spec.ts': 2 } })], figures);
    expect(code).toBe(0);
    expect(text).toMatch(/test:app +2\.0 +1 +1\.0 +grown/);
    expect(text).toContain('Grown by more than a fifth: test:app');
    expect(record).toEqual(figures);
  });

  it('writes the figures and the day of the newest run, and keeps a step that did not run', () => {
    const { code, record } = call(
      ['--write'],
      [run({ day: 3, files: { 'a.spec.ts': 2 } })],
      figures
    );
    expect(code).toBe(0);
    expect(record).toEqual({ date: '2026-01-04', seconds: { 'test:app': 2, 'test:client': 7 } });
  });

  it('takes only so many runs with --runs', () => {
    const runs = [run({ day: 0, files: { 'a.spec.ts': 50 } }), run({ day: 1 })];
    const { record } = call(['--write', '--runs', '1'], runs, figures);
    expect(record.seconds['test:app']).toBe(1);
  });

  it('writes nothing when there is no run, and exits 0', () => {
    const { code, text, record } = call(['--write'], [], figures);
    expect(code).toBe(0);
    expect(text).toContain('No passing signoff run');
    expect(record).toEqual(figures);
  });

  it('refuses an option it does not know', () => {
    expect(call(['--wat'], [], figures).code).toBe(2);
    expect(call(['--runs', '0'], [], figures).code).toBe(2);
  });
});
