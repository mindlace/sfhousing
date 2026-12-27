// Many modeling agents at one assayer at once, simulated: the mode `agents` of assay-load.ts.
//
// Every agent runs the real `scripts/assay`, one call after another, in a pictures' folder of its
// own, and only reads the shape files. In a round it draws one of all the files, runs `try` on it,
// mostly asks one thing more about it (`ALSO`), and pauses. What it draws hangs on the seed alone,
// never on how fast the answers come.
//
// This process takes no part in the work, and what it takes is told apart: its own processor time
// and that of the two shells which ask `ps`, `sysctl`, `footprint` and `vmmap`.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { cpus, loadavg, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { sharedCache } from '../pipeline/lib/cache-root.js';
import { TOWERS_DIR } from '../pipeline/lib/towers/shape.js';

const ROOT = resolve(import.meta.dirname, '..');

const MOST_MEDIAN_S = 3;
const MOST_P95_S = 10;
const LEAST_FREE = 0.5;
const MOST_TREE_BYTES = 4.5e9;
/** The last fifth of the minutes over the second: more is growth. */
const MOST_GROWTH = 1.1;
/** A round slower than this is told, with where its time went. */
const SLOW_S = 10;
/** A call with no answer for this long is stopped, and has failed. */
const CALL_LIMIT_S = 300;
/** How long the server is left alone after the load, to see what memory it gives back. */
const IDLE_S = 120;

/** What a round does after its `try`, and in what share of the rounds. The rest do no more. */
const ALSO = [
  ['look', 0.4],
  ['ask', 0.25],
  ['profile', 0.1]
] as const;
/** Slices are what an agent looks at most. */
const VIEWS = ['slices', 'slices', 'sides', 'roof', '3d'];
const QUESTIONS = [
  'near -10 -10 -10 10 --z 3 12',
  'height 0 0',
  'box -5 -5 0 5 5 30',
  'section 5'
].map((question) => question.split(' '));

export interface Round {
  building: string;
  /** The words of its second call. */
  also?: string[];
  /** How long the agent thinks after it. */
  pauseS: number;
}

/** Even draws from 0 up to 1, the same for the same seed (mulberry32). */
function draws(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** The rounds of one agent, without an end, and when in the first pause it starts. */
export function roundsOf(
  buildings: readonly string[],
  { seed, agent, pauseS }: { seed: number; agent: number; pauseS: number }
): { startS: number; next(): Round } {
  const draw = draws(Math.imul(seed, 0x9e3779b1) ^ Math.imul(agent + 1, 0x85ebca6b));
  const one = <T>(from: readonly T[]): T => from[Math.floor(draw() * from.length)];
  return {
    startS: draw() * pauseS,
    next() {
      const building = one(buildings);
      let share = draw();
      const command = ALSO.find(([, of]) => (share -= of) < 0)?.[0];
      const more = { look: () => [one(VIEWS)], ask: () => one(QUESTIONS), profile: () => [] };
      return {
        building,
        also: command && [command, building, ...more[command]()],
        pauseS: -pauseS * Math.log(1 - draw())
      };
    }
  };
}

/** The smallest value that this share of them is at or under. */
export function percentile(values: readonly number[], share: number): number | undefined {
  return [...values].sort((a, b) => a - b)[Math.ceil(share * values.length) - 1];
}

const mean = (values: readonly number[]): number =>
  values.reduce((sum, v) => sum + v, 0) / values.length;

/** Whether what was read each minute still grows late in the run; none when it was too short. */
export function growth(
  minutes: readonly number[]
): { from: number; to: number; grows: boolean } | undefined {
  if (minutes.length < 5) return undefined;
  const fifth = (n: number) =>
    mean(
      minutes.slice(Math.floor((n * minutes.length) / 5), Math.ceil(((n + 1) * minutes.length) / 5))
    );
  const [from, to] = [fifth(1), fifth(4)];
  return { from, to, grows: to > from * MOST_GROWTH };
}

export interface Process {
  pid: number;
  parent: number;
  /** Bytes in the machine's memory. */
  rss: number;
  cpuS: number;
  command: string;
}

/** `ps -axo pid=,ppid=,rss=,time=,comm=` */
export function readProcesses(said: string): Process[] {
  return [...said.matchAll(/^ *(\d+) +(\d+) +(\d+) +(\d+):([\d.]+) +(.+)$/gm)].map(
    ([, pid, parent, kib, minutes, seconds, command]) => ({
      pid: Number(pid),
      parent: Number(parent),
      rss: Number(kib) * 1024,
      cpuS: Number(minutes) * 60 + Number(seconds),
      command
    })
  );
}

const UNITS: Record<string, number> = { K: 2 ** 10, M: 2 ** 20, G: 2 ** 30, T: 2 ** 40 };
const sized = (size: string): number => parseFloat(size) * (UNITS[size.at(-1)!] ?? 1);

/** `sysctl vm.swapusage`: the bytes that are used. */
export function readSwap(said: string): number {
  const used = /\bused = ([\d.]+[KMGT])/.exec(said);
  if (!used) throw new Error(`the swap cannot be read: ${said}`);
  return sized(used[1]);
}

/** `footprint -f bytes <pid>...`: what each process has now and had at most, by its id. */
export function readFootprints(said: string): Map<number, { now: number; peak: number }> {
  const found = new Map<number, { now: number; peak: number }>();
  const each = /\[(\d+)\]: .*Footprint: (\d+) B[^]*?phys_footprint_peak: (\d+) B/g;
  for (const [, pid, now, peak] of said.matchAll(each))
    found.set(Number(pid), { now: Number(now), peak: Number(peak) });
  return found;
}

/** `vmmap -summary <pid>`: the heap's bytes in memory or swapped. `held` are the blocks in use, with
 * the gaps between small ones; `kept` are those that the program has let go and the system's
 * allocator keeps for the next. */
export function readHeap(said: string): { held: number; kept: number } | undefined {
  const rows = [
    ...said.matchAll(
      /^Malloc [A-Z][a-z]+( \(empty\))? +\S+ +\S+ +([\d.]+[KMGT]) +([\d.]+[KMGT]) /gm
    )
  ];
  if (!rows.length) return undefined;
  const sum = (isEmpty: boolean) =>
    rows
      .filter((row) => (row[1] !== undefined) === isEmpty)
      .reduce((bytes, [, , dirty, swapped]) => bytes + sized(dirty) + sized(swapped), 0);
  return { held: sum(false), kept: sum(true) };
}

/** `times`: the processor seconds of a shell and of all that it ran. */
export const readShellTime = (said: string): number =>
  [...said.matchAll(/(\d+)m([\d.]+)s/g)].reduce((sum, [, m, s]) => sum + 60 * +m + +s, 0);

export interface Status {
  version: string;
  pid: number;
  running: number;
  waiting: number;
  done: number;
  longestWaitS: number;
  buildings: number;
  evidenceBytes: number;
}

/** `scripts/assay status`: this worktree's server, when it runs. */
export function readStatus(said: string): Status | undefined {
  const line = said.split('\n').find((one) => one.includes("(this worktree's)"));
  if (!line) return undefined;
  const read =
    /^(\w+) {2}pid (\d+) .* (\d+) running {2}(\d+) waiting {2}(\d+) done {2}longest wait (\d+) s {2}(\d+) buildings' evidence, (\d+) MB/.exec(
      line
    );
  if (!read) throw new Error(`the server's status cannot be read: ${line}`);
  const [pid, running, waiting, done, longestWaitS, buildings, megabytes] = read
    .slice(2)
    .map(Number);
  const evidenceBytes = megabytes * 1e6;
  return { version: read[1], pid, running, waiting, done, longestWaitS, buildings, evidenceBytes };
}

export interface LoggedJob {
  command: string;
  building: string;
  code: number;
  seconds: number;
  /** Seconds by stage (rust/assay/src/commands/times.rs). */
  stages: Record<string, number>;
}

/** The jobs in the server's log. */
export function readJobs(log: string): LoggedJob[] {
  const each = /^job (\S+)(?: (\S+))?: code (-?\d+), ([\d.]+) s: (.+)$/gm;
  return [...log.matchAll(each)].map(([, command, building = '', code, seconds, stages]) => ({
    command,
    building,
    code: Number(code),
    seconds: Number(seconds),
    stages: Object.fromEntries(
      [...stages.matchAll(/([a-z ]+) ([\d.]+)(?:, |$)/g)].map(([, name, s]) => [name, Number(s)])
    )
  }));
}

export interface Call {
  code: number | null;
  signal: string | null;
  err: string;
  timedOut: boolean;
}

/** Why the call has no answer, when it has none. A fault of the model is an answer, and so is that
 * the survey has no point of the building. */
export function failureOf({ code, signal, err, timedOut }: Call): string | undefined {
  if (timedOut) return `no answer in ${CALL_LIMIT_S} s`;
  if (code === null) return `ended by ${signal}`;
  const last = err.trimEnd().split('\n').at(-1)!;
  const isAnswered =
    code === 0 ||
    (code === 1 && !/^not measured:/m.test(err)) ||
    (code === 2 && last.endsWith('no survey evidence (LiDAR)'));
  return isAnswered ? undefined : `exit ${code}: ${last}`;
}

/** What the pass rule looks at. */
export interface Result {
  trySeconds: number[];
  /** The mean share of all cores that nothing used during the load. */
  freeShare: number;
  swapStart: number;
  swapMost: number;
  /** The most memory that the server and its workers had together. */
  treeMost: number;
  /** Rounds with a call that had no answer. */
  failed: number;
  /** How often another server had to be started. */
  serversLost: number;
}

const s = (seconds: number | undefined): string =>
  seconds === undefined ? '-' : `${seconds.toFixed(2)} s`;
const mb = (bytes: number): string => `${Math.round(bytes / 1e6)} MB`;
const percent = (share: number): string => `${(share * 100).toFixed(0)}%`;

/** The limits that a run passed. */
export function misses(r: Result): string[] {
  const [median, p95] = [0.5, 0.95].map((share) => percentile(r.trySeconds, share));
  const found: [boolean, string][] = [
    [median === undefined, 'no try had an answer'],
    [median! >= MOST_MEDIAN_S, `the median of try is ${s(median)}, not under ${MOST_MEDIAN_S} s`],
    [p95! >= MOST_P95_S, `the 95th percentile of try is ${s(p95)}, not under ${MOST_P95_S} s`],
    [!(r.freeShare >= LEAST_FREE), `only ${percent(r.freeShare)} of the cores were free`],
    [r.swapMost > r.swapStart, `swap grew from ${mb(r.swapStart)} to ${mb(r.swapMost)}`],
    [
      r.treeMost >= MOST_TREE_BYTES,
      `the server and its workers had ${mb(r.treeMost)}, not under ${MOST_TREE_BYTES / 1e9} GB`
    ],
    [r.failed > 0, `${r.failed} rounds had no answer`],
    [r.serversLost > 0, `a server was lost ${r.serversLost} times`]
  ];
  return found.filter(([isMissed]) => isMissed).map(([, why]) => why);
}

/** One shell that runs the same commands for each line it is given, `$line` in them. */
class Shell {
  /** Its processor time and that of what it ran. */
  cpuS = 0;
  readonly #child: ChildProcess;
  #said = '';
  #done: ((said: string) => void) | undefined;

  constructor(commands: string) {
    const script = `while read -r line; do ${commands}; echo =times=; times; echo =end=; done`;
    this.#child = spawn('/bin/sh', ['-c', script], { stdio: ['pipe', 'pipe', 'ignore'] });
    this.#child.stdout!.setEncoding('utf8').on('data', (part: string) => {
      this.#said += part;
      if (!this.#said.endsWith('=end=\n')) return;
      const [said, times] = this.#said.split('=times=\n');
      this.#said = '';
      this.cpuS = readShellTime(times);
      this.#done?.(said);
    });
  }

  /** One at a time. */
  ask(line = ''): Promise<string> {
    return new Promise((done) => {
      this.#done = done;
      this.#child.stdin!.write(`${line}\n`);
    });
  }

  end(): void {
    this.#child.stdin!.end();
  }
}

const running = new Set<ChildProcess>();

/** Runs `scripts/assay` and waits for it, without a hold on this process's own thread. */
function assay(words: string[]): Promise<Call & { out: string; seconds: number }> {
  return new Promise((done, failed) => {
    const started = performance.now();
    const child = spawn(join(ROOT, 'scripts/assay'), words, {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    running.add(child);
    let [out, err, timedOut] = ['', '', false];
    child.stdout.setEncoding('utf8').on('data', (part: string) => (out += part));
    child.stderr.setEncoding('utf8').on('data', (part: string) => (err += part));
    const limit = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, CALL_LIMIT_S * 1000);
    child.on('error', failed);
    child.on('close', (code, signal) => {
      clearTimeout(limit);
      running.delete(child);
      const seconds = (performance.now() - started) / 1000;
      done({ code, signal, out, err, timedOut, seconds });
    });
  });
}

/** None too when a busy server does not answer in time: a run goes on without that reading. */
async function statusNow(): Promise<Status | undefined> {
  const { out } = await assay(['status']);
  try {
    return readStatus(out);
  } catch (why) {
    console.error((why as Error).message);
    return undefined;
  }
}

interface Told {
  agent: number;
  /** Seconds after the start of the load. */
  atS: number;
  command: string;
  words: string[];
  building: string;
  seconds: number;
  code: number | null;
  failure?: string;
}

interface Sample {
  atS: number;
  freeShare: number;
  swap: number;
  /** Bytes in memory. */
  server: number;
  workers: number[];
  fseventsd: { rss: number; cpuS: number };
}

/** What memory there is and who has it, once a minute. */
interface Memory {
  atS: number;
  done: number;
  waiting: number;
  evidence: number;
  buildings: number;
  server: { rss: number; footprint: number; peak: number };
  heap?: { held: number; kept: number };
  workers: { pid: number; rss: number; footprint: number; peak: number }[];
  /** How long `footprint` and `vmmap` took, which hold the server up a little. */
  lookS: number;
}

export interface AgentsOptions {
  count: number;
  minutes: number;
  pauseS: number;
  seed: number;
  /** Where every round is written. */
  out: string;
}

interface Run {
  options: AgentsOptions;
  shares: Record<string, number>;
  cores: number;
  loadS: number;
  rounds: number;
  result: Result;
  missed: string[];
  simulator: { cpuS: number; rss: number };
  assayerCpuS: number;
  minutes: Memory[];
  atEnd?: Memory;
  afterIdle?: Memory;
  calls: Told[];
  jobs: LoggedJob[];
  samples: Sample[];
}

/** The seconds of the answered calls of one command that ended at this second or later. */
const secondsOf = (calls: readonly Told[], command: string, fromS = 0): number[] =>
  calls
    .filter((c) => c.command === command && !c.failure && c.atS + c.seconds >= fromS)
    .map((c) => c.seconds);

const memoryLine = (m: Memory): string =>
  `${m.done} jobs done; server ${mb(m.server.rss)} (footprint ${mb(m.server.footprint)}: in use ` +
  `${m.heap ? mb(m.heap.held) : '?'}, of it evidence ${mb(m.evidence)} of ${m.buildings} ` +
  `buildings; let go but kept ${m.heap ? mb(m.heap.kept) : '?'}), workers ` +
  `${m.workers.map((w) => mb(w.rss)).join(' + ') || 'none'} (footprint ` +
  `${m.workers.map((w) => mb(w.footprint)).join(' + ') || 'none'})`;

/** The server's log from where the first server of this run began. */
function logOf(version: string, firstPid: number): string {
  const log = readFileSync(join(sharedCache().root, 'assayer', version, 'server.log'), 'utf8');
  return log.slice(Math.max(0, log.lastIndexOf(`${version} listens, pid ${firstPid}\n`)));
}

function tellRounds({ rounds, calls, jobs, result }: Run): void {
  console.log(`\n${rounds} rounds, ${calls.length} calls, ${result.failed} rounds failed`);
  for (const command of ['try', ...ALSO.map(([name]) => name)]) {
    const took = secondsOf(calls, command);
    const of = jobs.filter((job) => job.command === command);
    const spent = Object.keys(of[0]?.stages ?? {}).map(
      (stage) => `${stage} ${s(mean(of.map((job) => job.stages[stage])))}`
    );
    console.log(
      `${command}: ${took.length}, median ${s(percentile(took, 0.5))}, 95th percentile ` +
        `${s(percentile(took, 0.95))}, longest ${s(percentile(took, 1))}` +
        (spent.length ? `; the mean job: ${spent.join(', ')}` : '')
    );
  }
  const slow = calls.filter(({ seconds }) => seconds > SLOW_S);
  console.log(`${slow.length} calls over ${SLOW_S} s`);
  for (const { command, building, seconds } of slow.sort((a, b) => b.seconds - a.seconds)) {
    // the job whose time is nearest: several may have asked the same
    const [job] = jobs
      .filter((one) => one.command === command && one.building === building)
      .sort((a, b) => Math.abs(a.seconds - seconds) - Math.abs(b.seconds - seconds));
    const stages = Object.entries(job?.stages ?? {}).map(([stage, took]) => `${stage} ${s(took)}`);
    console.log(`  ${command} ${building}: ${s(seconds)}: ${stages.join(', ') || 'not logged'}`);
  }
}

function tellMachine({ loadS, cores, result, assayerCpuS, simulator, samples }: Run): void {
  const perCore = (cpuS: number) => (cpuS / loadS).toFixed(2);
  console.log(
    `${percent(result.freeShare)} of ${cores} cores free on average; the server and its ` +
      `workers used ${perCore(assayerCpuS)} cores, this simulator ${perCore(simulator.cpuS)} and ` +
      `${mb(simulator.rss)}. The clients and all other programs had the rest`
  );
  console.log(`swap ${mb(result.swapStart)} at the start, ${mb(result.swapMost)} at most`);
  const [events, eventsEnd] = [samples[0].fseventsd, samples.at(-1)!.fseventsd];
  console.log(
    `fseventsd: ${s(eventsEnd.cpuS - events.cpuS)} of processor time, ` +
      `${mb(events.rss)} at the start, ${mb(eventsEnd.rss)} at the end`
  );
}

function tellMemory({ result, samples, minutes, atEnd, afterIdle }: Run): void {
  console.log(`\nmemory, the server with its workers: ${mb(result.treeMost)} at most`);
  const most = (of: (one: Sample) => number) => mb(Math.max(...samples.map(of)));
  console.log(
    `at most: server ${most((one) => one.server)}, one worker ` +
      `${most((one) => Math.max(0, ...one.workers))}`
  );
  const told: [string, Memory | undefined][] = [
    ...minutes.map((m, i): [string, Memory] => [`minute ${i + 1}`, m]),
    ['at the end of the load', atEnd],
    [`after ${IDLE_S} s alone`, afterIdle]
  ];
  for (const [when, m] of told) console.log(`  ${when}: ${m ? memoryLine(m) : 'not read'}`);
  const grown: [string, (m: Memory) => number][] = [
    ['server', (m) => m.server.footprint],
    ['server, in use', (m) => m.heap?.held ?? 0],
    ['server, let go but kept', (m) => m.heap?.kept ?? 0],
    ['evidence', (m) => m.evidence],
    ['workers', (m) => m.workers.reduce((sum, w) => sum + w.footprint, 0)]
  ];
  for (const [who, of] of grown) {
    const g = growth(minutes.map(of));
    console.log(
      `  ${who}: ` +
        (g
          ? `${mb(g.from)} in the second fifth of the minutes, ${mb(g.to)} in the last: ` +
            (g.grows ? 'STILL GROWING' : 'steady')
          : 'too few minutes to tell whether it grows')
    );
  }
}

/** The load, its figures and the result; whether it kept to its limits. */
export async function simulateAgents(o: AgentsOptions): Promise<boolean> {
  const buildings = readdirSync(TOWERS_DIR)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => name.slice(name.indexOf('_') + 1, -'.json'.length));
  // builds the program when it is not there, so that no agent waits for that
  if (readStatus((await assay(['status'])).out))
    throw new Error("this worktree's server runs already: end it first (scripts/assay stop)");

  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'assay-agents-')));
  const second = new Shell('ps -axo pid=,ppid=,rss=,time=,comm=; echo =swap=; sysctl vm.swapusage');
  const look = new Shell(
    'footprint -f bytes --noCategories $line; echo =heap=; vmmap -summary ${line%% *}'
  );
  const cleanUp = () => {
    for (const child of running) child.kill();
    // its jobs end first, and nothing else is stopped by it
    spawnSync(join(ROOT, 'scripts/assay'), ['stop']);
    rmSync(folder, { recursive: true, force: true });
  };
  const interrupted = () => {
    cleanUp();
    process.exit(2);
  };
  process.once('SIGINT', interrupted).once('SIGTERM', interrupted);

  const [calls, samples, minutes]: [Told[], Sample[], Memory[]] = [[], [], []];
  let [rounds, failedRounds, serversLost] = [0, 0, 0];
  let server: Status | undefined;
  let firstPid: number | undefined;
  let workerPids: number[] = [];
  /** Processor seconds of the server and every worker it had, by process. */
  const cpuOf = new Map<number, number>();
  const ownStart = process.cpuUsage();
  const started = performance.now();
  const elapsed = () => (performance.now() - started) / 1000;
  const until = o.minutes * 60;

  let cores = cpus();
  async function sample(): Promise<Sample> {
    const [ps, swap] = (await second.ask()).split('=swap=\n');
    const all = readProcesses(ps);
    let own = all.find(({ pid }) => pid === server?.pid);
    if (!own) {
      const before = server?.pid;
      server = (await statusNow()) ?? server;
      if (before !== undefined && server?.pid !== before) serversLost += 1;
      firstPid ??= server?.pid;
      own = all.find(({ pid }) => pid === server?.pid);
    }
    const workers = all.filter(
      ({ parent, command }) => own && parent === own.pid && /(^|\/)node$/.test(command)
    );
    for (const { pid, cpuS } of own ? [own, ...workers] : []) cpuOf.set(pid, cpuS);
    const events = all.find(({ command }) => command.endsWith('/fseventsd'));
    const now = cpus();
    const spent = now.map(({ times }, i) => {
      const parts = Object.entries(times).map(
        ([kind, ms]) => ms - cores[i].times[kind as keyof typeof times]
      );
      return { idle: times.idle - cores[i].times.idle, all: parts.reduce((sum, v) => sum + v, 0) };
    });
    cores = now;
    const sum = (key: 'idle' | 'all') => spent.reduce((total, one) => total + one[key], 0);
    const found: Sample = {
      atS: elapsed(),
      freeShare: sum('idle') / sum('all'),
      swap: readSwap(swap),
      server: own?.rss ?? 0,
      workers: workers.map(({ rss }) => rss),
      fseventsd: { rss: events?.rss ?? 0, cpuS: events?.cpuS ?? 0 }
    };
    workerPids = workers.map(({ pid }) => pid);
    samples.push(found);
    return found;
  }
  /** Reads the memory whole, and keeps what `vmmap` said last. */
  let vmmap = '';
  async function memory(): Promise<Memory | undefined> {
    const status = await statusNow();
    if (!status) return undefined;
    const from = performance.now();
    const pids = [...workerPids];
    const last = samples.at(-1)!;
    const [prints, heap] = (await look.ask([status.pid, ...pids].join(' '))).split('=heap=\n');
    vmmap = heap;
    const found = readFootprints(prints);
    const of = (pid: number, rss: number) => {
      const print = found.get(pid);
      return { pid, rss, footprint: print?.now ?? 0, peak: print?.peak ?? 0 };
    };
    return {
      atS: elapsed(),
      done: status.done,
      waiting: status.waiting,
      evidence: status.evidenceBytes,
      buildings: status.buildings,
      server: of(status.pid, last.server),
      heap: readHeap(heap),
      // one that ended since is left out
      workers: pids.map((pid, i) => of(pid, last.workers[i])).filter((w) => w.footprint > 0),
      lookS: (performance.now() - from) / 1000
    };
  }
  async function agent(number: number): Promise<void> {
    const work = join(folder, String(number));
    const drawn = roundsOf(buildings, { seed: o.seed, agent: number, pauseS: o.pauseS });
    await sleep(drawn.startS * 1000);
    while (elapsed() < until) {
      const { building, also, pauseS } = drawn.next();
      let hasFailed = false;
      for (const words of [['try', building], ...(also ? [also] : [])]) {
        const atS = elapsed();
        const call = await assay([...words, '--work', work]);
        const failure = failureOf(call);
        hasFailed ||= failure !== undefined;
        const { seconds, code } = call;
        calls.push({
          agent: number,
          atS,
          command: words[0],
          words,
          building,
          seconds,
          code,
          failure
        });
        if (failure) console.error(`${words.join(' ')}: ${failure}`);
      }
      rounds += 1;
      if (hasFailed) failedRounds += 1;
      await sleep(Math.min(pauseS, Math.max(0, until - elapsed())) * 1000);
    }
  }
  try {
    console.log(
      `${o.count} agents for ${o.minutes} min, a pause of ${o.pauseS} s on average, seed ${o.seed}, ` +
        `${buildings.length} files; a round is a try` +
        ALSO.map(([command, share]) => `, in ${percent(share)} also ${command}`).join('') +
        `; load ${loadavg()[0].toFixed(1)}`
    );
    const first = await sample();
    const agents = Promise.all(Array.from({ length: o.count }, (_, i) => agent(i)));
    let isOver = false;
    const over = agents.finally(() => (isOver = true));
    // it is waited for below, and a failure before that is no surprise to Node
    over.catch(() => {});
    const readsMinutes = (async () => {
      for (let minute = 1; ; minute++) {
        while (!isOver && elapsed() < minute * 60) await sleep(100);
        if (elapsed() < minute * 60) return;
        const m = await memory();
        const [fromS, tries] = [(minute - 1) * 60, secondsOf(calls, 'try', (minute - 1) * 60)];
        const lately = samples.filter(({ atS }) => atS >= fromS);
        if (m) minutes.push(m);
        console.log(
          `minute ${minute}: ${rounds} rounds, ${failedRounds} failed; try median ` +
            `${s(percentile(tries, 0.5))}, 95th percentile ${s(percentile(tries, 0.95))}; ` +
            `${percent(mean(lately.map((one) => one.freeShare)))} of the cores free; ` +
            `swap ${mb(lately.at(-1)?.swap ?? 0)}; ${m ? memoryLine(m) : 'not read'}`
        );
      }
    })();
    while (!isOver) {
      const next = sleep(1000);
      await sample();
      await next;
    }
    await over;
    await readsMinutes;
    const loadS = elapsed();
    const load = samples.slice(1);
    const atEnd = await memory();
    const vmmapAtEnd = vmmap;
    const own = process.cpuUsage(ownStart);
    const simulator = {
      cpuS: (own.user + own.system) / 1e6 + second.cpuS + look.cpuS,
      rss: process.memoryUsage().rss
    };
    const assayerCpuS = [...cpuOf.values()].reduce((sum, v) => sum + v, 0);
    console.log(
      `the load ended after ${loadS.toFixed(0)} s; the server is left alone for ${IDLE_S} s`
    );

    const idleUntil = elapsed() + IDLE_S;
    while (elapsed() < idleUntil) {
      const next = sleep(1000);
      await sample();
      await next;
    }
    const afterIdle = await memory();

    const jobs = server ? readJobs(logOf(server.version, firstPid!)) : [];
    const result: Result = {
      trySeconds: secondsOf(calls, 'try'),
      freeShare: mean(load.map(({ freeShare }) => freeShare)),
      swapStart: first.swap,
      swapMost: Math.max(...load.map(({ swap }) => swap)),
      treeMost: Math.max(...load.map((one) => one.server + one.workers.reduce((a, b) => a + b, 0))),
      failed: failedRounds,
      serversLost
    };
    const missed = misses(result);
    const run: Run = {
      ...{ options: o, shares: Object.fromEntries(ALSO), cores: cpus().length, loadS, rounds },
      ...{ result, missed, simulator, assayerCpuS, minutes, atEnd, afterIdle, calls, jobs },
      samples
    };
    tellRounds(run);
    tellMachine(run);
    tellMemory(run);
    mkdirSync(dirname(resolve(o.out)), { recursive: true });
    writeFileSync(o.out, JSON.stringify({ ...run, vmmapAtEnd, vmmapAfterIdle: vmmap }));
    console.log(`\nevery round: ${resolve(o.out)}`);
    for (const why of missed) console.error(`MISSED: ${why}`);
    console.log(missed.length ? 'it did not pass' : 'it passed');
    return !missed.length;
  } finally {
    process.off('SIGINT', interrupted).off('SIGTERM', interrupted);
    second.end();
    look.end();
    cleanUp();
  }
}
