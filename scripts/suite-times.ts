// `npm run suite-times [-- --write] [--runs <n>]`: how long each test suite takes in signoff, from
// the log chreode's test queue keeps on this machine, beside the figures in
// `scripts/suite-times.json`. A suite over 1.2 times its figure is named as grown. `--write` puts
// today's figures in that file. A time is the test seconds of the suite's files added up, over every
// worker, so it does not move with the number of workers. A report, never a gate: exits 0 whatever
// it finds, 2 on an option it does not know.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import chreode from '../chreode.config';

const REPO = 'mindlace/sfhousing';
/** How many of a suite's last runs count. */
const RUNS = 10;
const SLOWEST = 10;

/** The signoff steps whose times can be compared. `burn-in` runs the tests a branch changed. */
const STEPS: ReadonlySet<string> = new Set(
  (chreode.steps ?? []).map((s) => s.label).filter((label) => label !== 'burn-in')
);

export interface SuiteTime {
  suite: string;
  seconds: number;
  runs: number;
  was: number | null;
  grown: boolean;
}

interface Run {
  suite: string;
  /** When it ended. */
  at: number;
  /** Milliseconds by file. */
  files: Map<string, number>;
}

/** The fields read of the log's lines; the rest is chreode's own. */
type Line =
  | {
      type: 'grant';
      grantId: string;
      origin: string;
      unit: { key: { repo: string; label: string } };
    }
  | {
      type: 'telemetry';
      grantId: string;
      records: ({ type: 'file'; file: string; durationMs: number } | { type: 'failure' })[];
    }
  | { type: 'release'; grantId: string; at: number; outcome: { state: string } };

const tenths = (ms: number): number => Math.round(ms / 100) / 10;

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const half = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
}

/** The passing signoff runs of this repository that ran test files, newest first. */
function signoffRuns(lines: Iterable<string>): { runs: Run[]; unread: number } {
  const suites = new Map<string, string>();
  const files = new Map<string, Map<string, number>>();
  const passed = new Map<string, number>();
  let unread = 0;
  for (const text of lines) {
    if (text === '') continue;
    try {
      const line = JSON.parse(text) as Line;
      if (line.type === 'grant') {
        const { repo, label } = line.unit.key;
        if (repo === REPO && line.origin === 'signoff') suites.set(line.grantId, label);
      } else if (line.type === 'telemetry') {
        const own = files.get(line.grantId) ?? new Map<string, number>();
        files.set(line.grantId, own);
        // A file that runs in two projects has a record for each.
        for (const r of line.records)
          if (r.type === 'file') own.set(r.file, (own.get(r.file) ?? 0) + r.durationMs);
      } else if (line.type === 'release' && line.outcome.state === 'passed')
        passed.set(line.grantId, line.at);
    } catch {
      unread++;
    }
  }
  const runs: Run[] = [];
  for (const [grantId, suite] of suites) {
    const at = passed.get(grantId);
    const own = files.get(grantId);
    if (at !== undefined && own !== undefined && own.size > 0) runs.push({ suite, at, files: own });
  }
  return { runs: runs.sort((a, b) => b.at - a.at), unread };
}

/**
 * Each suite's median test seconds over its last `runs` passing signoff runs, the longest first,
 * and the slowest files. `was` holds the figures to compare with, `steps` the suites to keep (all
 * when not given); `newest` is when the last counted run ended.
 */
export function suiteTimes(
  lines: Iterable<string>,
  was: Record<string, number>,
  runs = RUNS,
  steps?: ReadonlySet<string>
): {
  suites: SuiteTime[];
  slowest: { file: string; seconds: number }[];
  unread: number;
  newest: number | null;
} {
  const read = signoffRuns(lines);
  const bySuite = new Map<string, Run[]>();
  for (const run of read.runs) {
    if (steps && !steps.has(run.suite)) continue;
    const counted = bySuite.get(run.suite) ?? [];
    bySuite.set(run.suite, counted);
    if (counted.length < runs) counted.push(run);
  }

  const suites: SuiteTime[] = [];
  const byFile = new Map<string, number>();
  let newest: number | null = null;
  for (const [suite, counted] of bySuite) {
    const seconds = tenths(
      median(counted.map((r) => [...r.files.values()].reduce((sum, ms) => sum + ms, 0)))
    );
    const figure = was[suite] ?? null;
    // In whole tenths, so that 3.6 is not over 1.2 times 3.
    const grown = figure !== null && Math.round(seconds * 10) * 10 > Math.round(figure * 10) * 12;
    suites.push({ suite, seconds, runs: counted.length, was: figure, grown });
    newest = Math.max(newest ?? 0, counted[0].at);
    // Only the newest run's files: one since moved or deleted is no longer slow.
    for (const file of counted[0].files.keys()) {
      const ms = median(counted.flatMap((r) => r.files.get(file) ?? []));
      byFile.set(file, Math.max(byFile.get(file) ?? 0, tenths(ms)));
    }
  }
  return {
    suites: suites.sort((a, b) => b.seconds - a.seconds),
    slowest: [...byFile]
      .map(([file, seconds]) => ({ file, seconds }))
      .sort((a, b) => b.seconds - a.seconds)
      .slice(0, SLOWEST),
    unread: read.unread,
    newest
  };
}

/** `scripts/suite-times.json`: the day of the newest run behind the figures, and the seconds by suite. */
interface Figures {
  date: string | null;
  seconds: Record<string, number>;
}

function* linesOf(folder: string): Generator<string> {
  if (!existsSync(folder)) return;
  for (const name of readdirSync(folder).sort())
    if (name.endsWith('.jsonl')) yield* readFileSync(join(folder, name), 'utf8').split('\n');
}

function table(suites: readonly SuiteTime[]): string[] {
  const row = (suite: string, seconds: string, runs: string, was: string, grown: string) =>
    `${suite.padEnd(24)}${seconds.padStart(9)}${runs.padStart(6)}${was.padStart(9)}  ${grown}`.trimEnd();
  return [
    row('suite', 'seconds', 'runs', 'was', ''),
    ...suites.map((s) =>
      row(
        s.suite,
        s.seconds.toFixed(1),
        String(s.runs),
        s.was?.toFixed(1) ?? '-',
        s.grown ? 'grown' : ''
      )
    )
  ];
}

function parseArgs(argv: readonly string[]): { write: boolean; runs: number } {
  let write = false;
  let runs = RUNS;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--write') write = true;
    else if (argv[i] === '--runs') {
      runs = Number(argv[++i]);
      if (!Number.isInteger(runs) || runs < 1)
        throw new Error('--runs takes a whole number over 0');
    } else throw new Error(`unknown argument ${argv[i]}`);
  }
  return { write, runs };
}

export function main(
  argv: readonly string[],
  {
    log = join(process.env.CHREODE_SCHEDULER_DIR ?? join(homedir(), '.chreode/scheduler'), 'log'),
    record = fileURLToPath(new URL('./suite-times.json', import.meta.url)),
    out = (line: string): void => console.log(line),
    err = (line: string): void => console.error(line)
  } = {}
): number {
  let args: ReturnType<typeof parseArgs>;
  try {
    args = parseArgs(argv);
  } catch (e) {
    err(`suite-times: ${(e as Error).message}`);
    return 2;
  }
  const figures = JSON.parse(readFileSync(record, 'utf8')) as Figures;
  const times = suiteTimes(linesOf(log), figures.seconds, args.runs, STEPS);
  if (times.unread > 0) out(`Lines of the log not read: ${times.unread}`);
  if (times.newest === null) {
    out("No passing signoff run in this machine's log.");
    return 0;
  }
  out(`Test seconds added up over all workers, the median of the last ${args.runs} signoff runs`);
  for (const line of table(times.suites)) out(line);
  out('');
  out('The slowest files');
  for (const { file, seconds } of times.slowest) out(`${seconds.toFixed(1).padStart(9)}  ${file}`);
  out('');
  const grown = times.suites.filter((s) => s.grown).map((s) => s.suite);
  out(
    figures.date === null
      ? 'No figures to compare with yet: --write writes them.'
      : `Grown by more than a fifth: ${grown.join(', ') || 'none'} (figures of ${figures.date})`
  );
  if (args.write) {
    // A step with no run in this log keeps its figure; one that is no longer a step loses it.
    const kept = Object.entries(figures.seconds).filter(([suite]) => STEPS.has(suite));
    const seconds = Object.fromEntries(
      [...kept, ...times.suites.map((s): [string, number] => [s.suite, s.seconds])].sort(
        ([a], [b]) => (a < b ? -1 : 1)
      )
    );
    const date = new Date(times.newest).toISOString().slice(0, 10);
    writeFileSync(record, JSON.stringify({ date, seconds } satisfies Figures, null, 2) + '\n');
    out(`Written to scripts/suite-times.json, dated ${date}`);
  }
  return 0;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href)
  process.exitCode = main(process.argv.slice(2));
