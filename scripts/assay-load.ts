// What the assayer's parts take under load, measured on the live shape files (pipeline/towers).
//
//   npx tsx scripts/assay-load.ts worker [--checks 1000] [--golden <checks.json>]
//   npx tsx scripts/assay-load.ts overhead [--calls 50]
//   npx tsx scripts/assay-load.ts agents [--count 200] [--minutes 10] [--pause 48] [--seed 1]
//     [--out scratch/assay-load/agents.json]
//
// `worker` drives one real Node worker, a check after another, and prints its resident memory and
// the time a check takes. Exit 1 when memory passes 1 GB, when the last fifth's mean is over 1.1
// times the second fifth's, or when a check is refused. With `--golden` it goes through every file
// once and holds each answer to the golden's lines and exit code instead of the growth, the
// boundary's notes left out, which the golden is older than; exit 1 on a difference.
//
// `overhead` starts this worktree's server, unless it runs, and times `scripts/assay status` from
// spawn to exit: a call with no work. Exit 1 when the median is 50 ms or more.
//
// `agents` simulates so many modeling agents at once (assay-agents.ts): it needs macOS, a machine
// with nothing else to do and no server of this worktree. It prints a line a minute, then the times,
// the free cores and the memory of the server and its workers, also after two minutes without
// load, and writes every round to `--out`. Exit 1 when `try` takes 3 s or more at the median or 10 s
// at the 95th percentile, under half the cores are free, swap grows, the server and its workers
// reach 7 GB, or a round has no answer.
//
// Exit 2 when it is asked wrongly or cannot run.
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { loadavg } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import type { Ask, Checked, WorkerOptions } from '../pipeline/assayer/asks.js';
import { readFrames, writeFrame } from '../pipeline/assayer/worker.js';
import { sharedCache } from '../pipeline/lib/cache-root.js';
import { TOWERS_DIR } from '../pipeline/lib/towers/shape.js';
import { simulateAgents } from './assay-agents.js';

const ROOT = resolve(import.meta.dirname, '..');
const MOST_BYTES = 1e9;
const MOST_GROWTH = 1.1;
const CHECKS_PER_LINE = 50;

export interface Reply {
  id: number;
  answer?: unknown;
  refused?: { message: string; code: 1 | 2 };
  rssBytes: number;
  data: Buffer;
}

export interface Worker {
  child: ChildProcess;
  /** Several may be asked at once; each answer finds its own ask. Rejects when the worker ends. */
  ask(ask: Ask): Promise<Reply>;
  /** Closes its input and gives its exit code. */
  end(): Promise<number | null>;
  exited: Promise<number | null>;
  /** What it has printed. */
  said(): string;
}

/** As the server starts a worker: its heap stays small, so that the rest fits in the limit. */
const HEAP = '--max-old-space-size=400';

/** The arguments that run one of the assayer's modules in this Node, with no process between. */
const moduleArgs = (name: string, o: WorkerOptions): string[] => [
  ...['--import', 'tsx', join(ROOT, 'pipeline/assayer', name)],
  ...['--options', JSON.stringify(o)]
];

/** What this Node is given to run the worker. */
export const workerArgs = (o: WorkerOptions, nodeArgs: readonly string[] = []): string[] => [
  HEAP,
  ...nodeArgs,
  ...moduleArgs('worker.ts', o)
];

export function startWorker(o: WorkerOptions, { nodeArgs = [] }: { nodeArgs?: string[] } = {}) {
  const child = spawn(process.execPath, workerArgs(o, nodeArgs), {
    cwd: ROOT,
    stdio: 'pipe'
  });
  let said = '';
  child.stderr.setEncoding('utf8').on('data', (text: string) => (said += text));
  const exited = new Promise<number | null>((done) => child.on('close', done));
  const waiting = new Map<number, { done: (reply: Reply) => void; fail: (error: Error) => void }>();
  const reading = (async () => {
    for await (const { message, data } of readFrames(child.stdout)) {
      const reply = { ...(message as Omit<Reply, 'data'>), data };
      waiting.get(reply.id)?.done(reply);
      waiting.delete(reply.id);
    }
  })();
  void Promise.allSettled([reading, exited]).then(([, code]) => {
    const why = `the worker ended with ${code.status === 'fulfilled' ? code.value : '?'}: ${said}`;
    for (const { fail } of waiting.values()) fail(new Error(why));
  });
  let asked = 0;
  const worker: Worker = {
    child,
    exited,
    said: () => said,
    ask(ask) {
      const id = ++asked;
      return new Promise((done, fail) => {
        waiting.set(id, { done, fail });
        writeFrame(child.stdin, { id, ask }).catch(fail);
      });
    },
    end() {
      child.stdin.end();
      return exited;
    }
  };
  return worker;
}

const mean = (values: readonly number[]): number =>
  values.reduce((sum, v) => sum + v, 0) / values.length;
const megabytes = (bytes: number): string => `${(bytes / 1e6).toFixed(0)} MB`;

interface Golden {
  code: number;
  lines: string[];
}

/** Makes the city's tables when they are not there, and gives what a worker is told. */
function withCity(): WorkerOptions {
  const cache = sharedCache();
  const o: WorkerOptions = {
    lockPath: join(ROOT, 'pipeline/sources.lock.json'),
    rawDir: cache.raw,
    byName: false,
    cityDir: join(cache.root, 'assayer/city'),
    repoRoot: ROOT,
    keptDir: cache.kept
  };
  const city = execFileSync(process.execPath, moduleArgs('city.ts', o), {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit']
  });
  console.log(`the city: ${city.trim()}`);
  return o;
}

/** One worker over the files in turn; whether it kept to its limits. */
async function measureWorker(checks: number, goldenPath: string | undefined): Promise<boolean> {
  const o = withCity();
  const files = readdirSync(TOWERS_DIR)
    .filter((name) => name.endsWith('.json'))
    .sort();
  const golden = goldenPath
    ? (JSON.parse(readFileSync(goldenPath, 'utf8')) as Record<string, Golden>)
    : undefined;
  const names = golden
    ? files
    : Array.from({ length: checks }, (_, i) => files[(i * 137 + 11) % files.length]);
  const problems = Object.keys(golden ?? {})
    .filter((name) => !files.includes(name))
    .map((name) => `${name}: only the golden has it`);

  const load = () => `load ${loadavg()[0].toFixed(1)}`;
  console.log(`${names.length} checks, ${load()}`);
  const worker = startWorker(o);
  const [bytes, seconds]: number[][] = [[], []];
  for (const [i, name] of names.entries()) {
    const text = readFileSync(join(TOWERS_DIR, name), 'utf8');
    const started = performance.now();
    const reply = await worker.ask({ kind: 'check', towersDir: TOWERS_DIR, name, text });
    seconds.push((performance.now() - started) / 1000);
    bytes.push(reply.rssBytes);
    const { ok, lines } = (reply.answer as Checked | undefined) ?? {
      ok: false,
      lines: [reply.refused!.message]
    };
    if (reply.refused && !golden) problems.push(`${name}: refused: ${lines[0]}`);
    if (golden) {
      const [now, then] = [
        { code: ok ? 0 : 1, lines: lines.filter((line) => !line.includes("the building's space")) },
        golden[name]
      ];
      if (JSON.stringify([now.code, now.lines]) !== JSON.stringify([then?.code, then?.lines]))
        problems.push(`${name}: ${JSON.stringify(now)}, and the golden ${JSON.stringify(then)}`);
    }
    if ((i + 1) % CHECKS_PER_LINE === 0 || i + 1 === names.length)
      console.log(`${i + 1}: ${megabytes(reply.rssBytes)}, ${load()}`);
  }
  const code = await worker.end();
  if (code !== 0) problems.push(`the worker ended with ${code}: ${worker.said()}`);

  const byTime = names
    .map((name, i) => ({ name, took: seconds[i] }))
    .sort((a, b) => a.took - b.took);
  const at = (share: number) => byTime[Math.ceil(share * byTime.length) - 1];
  console.log(
    `a check: median ${at(0.5).took.toFixed(3)} s, 95th percentile ${at(0.95).took.toFixed(2)} s, ` +
      `longest ${at(1).took.toFixed(2)} s (${at(1).name}), mean ${mean(seconds).toFixed(3)} s`
  );
  const highest = bytes.reduce((most, v) => Math.max(most, v), 0);
  const fifth = (n: number) =>
    mean(bytes.slice(Math.floor((n * bytes.length) / 5), Math.ceil(((n + 1) * bytes.length) / 5)));
  const growth = fifth(4) / fifth(1);
  console.log(
    `memory: highest ${megabytes(highest)}, second fifth ${megabytes(fifth(1))}, ` +
      `last fifth ${megabytes(fifth(4))}, ${growth.toFixed(3)} times`
  );
  if (highest > MOST_BYTES) problems.push(`memory passed ${megabytes(MOST_BYTES)}`);
  if (!golden && growth > MOST_GROWTH) problems.push(`memory grew ${growth.toFixed(3)} times`);
  for (const problem of problems) console.error(problem);
  if (golden)
    console.log(`${names.length} answers held to the golden, ${problems.length} problems`);
  return !problems.length;
}

const MOST_CALL_MS = 50;

/** Runs `scripts/assay <word>` and gives what it printed; throws when it fails. */
function assay(word: string): string {
  const { status, stdout, stderr } = spawnSync(join(ROOT, 'scripts/assay'), [word], {
    encoding: 'utf8'
  });
  if (status !== 0) throw new Error(`scripts/assay ${word} ended with ${status}: ${stderr}`);
  return stdout;
}

/** What a call costs besides its work; whether each median is under `MOST_CALL_MS`. */
function measureOverhead(calls: number): boolean {
  const ran = assay('status').includes("(this worktree's)");
  if (!ran) assay('list'); // `status` starts no server
  let ok: boolean;
  try {
    const took = Array.from({ length: calls }, () => {
      const started = performance.now();
      assay('status');
      return performance.now() - started;
    }).sort((a, b) => a - b);
    const at = (share: number) => took[Math.ceil(share * calls) - 1];
    console.log(
      `${calls} calls of status: median ${at(0.5).toFixed(1)} ms, ` +
        `95th percentile ${at(0.95).toFixed(1)} ms, longest ${at(1).toFixed(1)} ms, ` +
        `load ${loadavg()[0].toFixed(1)}`
    );
    ok = at(0.5) < MOST_CALL_MS;
  } finally {
    if (!ran) assay('stop');
  }
  if (!ok) console.error(`a call takes ${MOST_CALL_MS} ms or more`);
  return ok;
}

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      checks: { type: 'string', default: '1000' },
      golden: { type: 'string' },
      calls: { type: 'string', default: '50' },
      count: { type: 'string', default: '200' },
      minutes: { type: 'string', default: '10' },
      pause: { type: 'string', default: '48' },
      seed: { type: 'string', default: '1' },
      out: { type: 'string', default: join(ROOT, 'scratch/assay-load/agents.json') }
    }
  });
  const [checks, calls] = [Number(values.checks), Number(values.calls)];
  const mode = positionals.join();
  if (mode === 'worker' && Number.isInteger(checks) && checks >= 5)
    return (await measureWorker(checks, values.golden)) ? 0 : 1;
  if (mode === 'overhead' && Number.isInteger(calls) && calls >= 1)
    return measureOverhead(calls) ? 0 : 1;
  const [count, minutes, pauseS, seed] = [
    values.count,
    values.minutes,
    values.pause,
    values.seed
  ].map(Number);
  const isAsked = Number.isInteger(count) && count >= 1 && minutes > 0 && pauseS > 0;
  if (mode === 'agents' && isAsked && Number.isInteger(seed)) {
    if (process.platform !== 'darwin') {
      console.error('agents reads the memory with the tools of macOS');
      return 2;
    }
    withCity();
    try {
      return (await simulateAgents({ count, minutes, pauseS, seed, out: values.out })) ? 0 : 1;
    } catch (why) {
      console.error(why instanceof Error ? why.message : why);
      return 2;
    }
  }
  console.error(
    'usage: assay-load.ts worker [--checks <n, at least 5>] [--golden <checks.json>]\n' +
      '       assay-load.ts overhead [--calls <n>]\n' +
      '       assay-load.ts agents [--count <n>] [--minutes <n>] [--pause <seconds>] [--seed <n>]\n' +
      '         [--out <file.json>]'
  );
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  process.exitCode = await main();
