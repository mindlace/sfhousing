import { CannotRun } from '../lib/cannot-run';
import type { DerivedItem } from '../lib/claim';
import { askPool } from '../group/ask-pool';
import {
  jevAsk,
  JevError,
  MAX_REFUSED,
  MAX_REQUEST_CHARS,
  type Ask,
  type JevReply
} from '../group/jev';
import { readAnswers } from '../group/judgments';
import type { Index } from '../group/things';
import type { AskJob } from './answer-folder';
import type { ThingClaims } from './gather';
import { loadThings } from './load';
import {
  chosenBar,
  notHomesBars,
  notHomesItems,
  notHomesState,
  notHomesWanted,
  unmatchedHandRead,
  readHandReadNotHomes,
  readNotHomes,
  writeNotHomes,
  type NotHomesWanted
} from './not-homes';
import { readHistoryRules, type NotHomesTable } from './rules';

const NO_KEY = 'no key: run jev with-key -- npx tsx reference/cli.ts history ask';
const STOPPED = `stopped: more than ${MAX_REFUSED} refused`;
const ASK_USAGE = 'usage: npx tsx reference/cli.ts history ask [--dry-run] [--concurrency <n>]';
const KNOWN_USAGE = 'usage: npx tsx reference/cli.ts history known [--sample [--seed <n>]]';

const sizeOf = (w: AskJob): number => JSON.stringify(w.request).length;
/** Whether a request may be sent at all. */
const fits = (w: AskJob): boolean => sizeOf(w) <= MAX_REQUEST_CHARS;
const questionsOf = (w: AskJob): number => Object.keys(w.request.questions).length;

/** The table, the index, the held claims and every request: the evidence is read once. */
function load(
  repoRoot: string,
  dataDir: string
): {
  table: NotHomesTable;
  index: Index;
  things: Map<string, ThingClaims>;
  wanted: NotHomesWanted[];
  zero: number;
} {
  const table = readHistoryRules(repoRoot).notHomes;
  const { index, things } = loadThings(dataDir);
  const zeroCount = { n: 0 };
  const wanted = notHomesWanted(index, things, table, zeroCount);
  return { table, index, things, wanted, zero: zeroCount.n };
}

export interface AskArgs {
  dryRun: boolean;
  concurrency?: number;
}
/** `[--dry-run] [--concurrency <n>]`; `name` is the command as its usage names it. */
export function parseAskArgs(args: string[], name: string, usage: string): AskArgs {
  const out: AskArgs = { dryRun: false };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--dry-run') out.dryRun = true;
    else if (a === '--concurrency') {
      const v = args[++i];
      if (v === undefined || !/^[1-9]\d*$/.test(v))
        throw new CannotRun(`--concurrency takes a whole number\n${usage}`);
      out.concurrency = Number(v);
    } else throw new CannotRun(`${name} does not take ${a}\n${usage}`);
  }
  return out;
}

/** `[--sample [--seed <n>]]`; `name` is the command as its usage names it. */
export function parseKnownArgs(
  args: string[],
  name: string,
  usage: string,
  seed: number
): { sample: boolean; seed: number } {
  const out = { sample: false, seed };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--sample') out.sample = true;
    else if (a === '--seed') {
      const v = args[++i];
      if (v === undefined || !/^\d+$/.test(v))
        throw new CannotRun(`--seed takes a whole number\n${usage}`);
      out.seed = Number(v);
    } else throw new CannotRun(`${name} does not take ${a}\n${usage}`);
  }
  if (!out.sample && args.includes('--seed'))
    throw new CannotRun(`--seed goes with --sample\n${usage}`);
  return out;
}

/**
 * A sample is weighed by what its bands hold, so it is drawn from a finished run alone: CannotRun
 * while a request that can be sent has no answer. `ask` is the command that asks.
 */
export function mustBeAnswered(
  wanted: AskJob[],
  have: ReadonlyMap<string, unknown>,
  ask: string
): void {
  const missing = wanted.filter((w) => !have.has(w.hash) && fits(w)).length;
  if (missing > 0)
    throw new CannotRun(`${missing} of ${wanted.length} requests have no answer: run ${ask} first`);
}

/**
 * Asks each wanted request with no stored answer, as `history ask` and `history structure ask`
 * both do. Nothing is capped or sampled: a request over `MAX_REQUEST_CHARS` is named and never
 * sent; one refused as too long is sent once more in long context; one refused otherwise is named
 * and the run goes on (exit 1), until more than `MAX_REFUSED`. `have` holds the stored items by
 * hash: one that no request wants is dropped when something is answered or nothing is missing, and
 * kept while the asking gives nothing. `tail` ends both count lines. 0 ran, 1 the service failed
 * or a request was refused, 2 no key though there is something to ask.
 */
export async function askWanted<W extends AskJob>(o: {
  args: AskArgs;
  wanted: W[];
  have: Map<string, DerivedItem[]>;
  read: (w: W, reply: JevReply, long: boolean) => DerivedItem[];
  write: (items: DerivedItem[]) => void;
  tail: string;
  noKey: string;
  env: Record<string, string | undefined>;
  ask?: Ask;
  out: (l: string) => void;
  err: (l: string) => void;
}): Promise<number> {
  const { wanted, have, tail } = o;
  const wantedHashes = new Set(wanted.map((w) => w.hash));
  const kept = wanted.filter((w) => have.has(w.hash));
  const missing = wanted.filter((w) => !have.has(w.hash));
  const fit = missing.filter(fits);
  const tooLarge = missing.filter((w) => !fits(w));
  if (o.args.dryRun) {
    const chars = fit.reduce((n, w) => n + sizeOf(w), 0);
    const questions = fit.reduce((n, w) => n + questionsOf(w), 0);
    o.out(
      `wanted ${wanted.length} had ${kept.length} to ask ${fit.length}` +
        ` too large ${tooLarge.length} questions ${questions}` +
        ` about ${Math.round(chars / 4)} tokens${tail}`
    );
    return 0;
  }
  const key = o.env.TYPESAFE_API_KEY;
  if (!key && fit.length > 0) {
    o.err(o.noKey);
    return 2;
  }
  const ask: Ask =
    o.ask ??
    (key
      ? jevAsk({ key })
      : async () => {
          throw new JevError(null, o.noKey);
        });
  const removed = [...have.keys()].filter((h) => !wantedHashes.has(h)).length;
  const keptItems = kept.flatMap((w) => have.get(w.hash)!);
  const current = (done: DerivedItem[][]): DerivedItem[] => [...keptItems, ...done.flat()];
  if (fit.length === 0) {
    // Nothing to ask: the stored answers are rewritten only to drop those no request wants.
    if (removed > 0) o.write(keptItems);
    o.out(
      `asked 0 had ${kept.length} removed ${removed} unread 0 too large ${tooLarge.length}` +
        ` refused 0 long 0 tokens 0 questions 0${tail}`
    );
    for (const w of tooLarge) o.out(`too large ${w.thing} ${sizeOf(w)}`);
    return 0;
  }
  const pool = await askPool({
    jobs: fit.map((w) => ({ ...w, label: w.thing, chars: sizeOf(w) })),
    ask,
    concurrency: Math.max(1, o.args.concurrency ?? 8),
    read: (w, reply, long) => o.read(w, reply, long),
    save: (done) => {
      if (done.length > 0) o.write(current(done));
    },
    saveEvery: 2000
  });
  const questions = pool.done.reduce((n, items) => n + items.length, 0);
  o.out(
    `asked ${pool.done.length} had ${kept.length}` +
      ` removed ${pool.done.length > 0 ? removed : 0} unread ${pool.unread}` +
      ` too large ${tooLarge.length} refused ${pool.refused.length} long ${pool.long.length}` +
      ` tokens ${pool.tokens} questions ${questions}${tail}`
  );
  for (const w of tooLarge) o.out(`too large ${w.thing} ${sizeOf(w)}`);
  for (const r of pool.refused) o.out(`refused ${r.label} ${r.chars} ${r.message}`);
  for (const l of pool.long) o.out(`long ${l.label} ${l.chars}`);
  if (pool.failed !== null) {
    o.err(pool.failed);
    return 1;
  }
  if (pool.stopped) {
    o.err(STOPPED);
    return 1;
  }
  return pool.refused.length > 0 ? 1 : 0;
}

/**
 * `history ask`: asks, of every thing with a homes figure, whether each figure counts dwellings,
 * for each request with no stored answer (`reference/data/not-homes/`), by `askWanted`. 0 ran, 1
 * the service failed or a request was refused, 2 could not run.
 */
export async function askCommand(o: {
  repoRoot: string;
  dataDir: string;
  args: string[];
  env: Record<string, string | undefined>;
  today: string;
  ask?: Ask;
  out: (l: string) => void;
  err: (l: string) => void;
}): Promise<number> {
  try {
    const args = parseAskArgs(o.args, 'history ask', ASK_USAGE);
    const { table, wanted, zero } = load(o.repoRoot, o.dataDir);
    return await askWanted({
      args,
      wanted,
      have: readNotHomes(o.dataDir),
      read: (w, reply, long) =>
        notHomesItems(w, readAnswers(reply, w.request), table, o.today, long),
      write: (items) => writeNotHomes(o.dataDir, items),
      tail: ` zero figures not asked ${zero}`,
      noKey: NO_KEY,
      env: o.env,
      ask: o.ask,
      out: o.out,
      err: o.err
    });
  } catch (e) {
    if (!(e instanceof CannotRun)) throw e;
    o.err(e.message);
    return 2;
  }
}

/** The bands of 1 - dwellings that `history known --sample` draws from, as [low, high). */
export const SAMPLE_BANDS: { name: string; low: number; high: number }[] = [
  { name: '[0.5,0.8)', low: 0.5, high: 0.8 },
  { name: '[0.8,0.85)', low: 0.8, high: 0.85 },
  { name: '[0.85,0.9)', low: 0.85, high: 0.9 },
  { name: '[0.9,0.95)', low: 0.9, high: 0.95 },
  { name: '[0.95,1]', low: 0.95, high: 1.000001 }
];
export const SAMPLE_PER_BAND = 20;

/** A seeded generator of numbers in [0, 1): no clock, the same seed the same draw. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface SampleFigure {
  band: string;
  thing: string;
  source: string;
  figure: string;
  value: number;
  dwellings: number;
}

/** Up to `SAMPLE_PER_BAND` asked figures per band of 1 - dwellings, by a seeded draw. */
export function sampleFigures(
  wanted: NotHomesWanted[],
  answers: Map<string, DerivedItem[]>,
  seed: number
): SampleFigure[] {
  const rand = seeded(seed);
  const pools = SAMPLE_BANDS.map(() => [] as SampleFigure[]);
  for (const w of wanted)
    for (const item of answers.get(w.hash) ?? []) {
      const no = Math.round((1 - item.figures.dwellings) * 1e6) / 1e6;
      const b = SAMPLE_BANDS.findIndex((x) => no >= x.low && no < x.high);
      if (b >= 0)
        pools[b].push({
          band: SAMPLE_BANDS[b].name,
          thing: w.thing,
          source: item.values.source,
          figure: item.values.figure,
          value: item.figures.value,
          dwellings: item.figures.dwellings
        });
    }
  const out: SampleFigure[] = [];
  for (const pool of pools) {
    const n = Math.min(SAMPLE_PER_BAND, pool.length);
    for (let i = 0; i < n; i++) {
      const j = i + Math.floor(rand() * (pool.length - i));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    out.push(...pool.slice(0, n));
  }
  return out;
}

/**
 * `history known`: the hand-read figures against the answers at each bar, and the chosen bar.
 * `--sample [--seed <n>]` prints the drawn figures of each band with the record each is asked of.
 */
export function knownHomesCommand(o: {
  repoRoot: string;
  dataDir: string;
  args: string[];
  out: (l: string) => void;
  err: (l: string) => void;
}): number {
  try {
    const { sample, seed } = parseKnownArgs(o.args, 'history known', KNOWN_USAGE, 1);
    const { table, index, things, wanted } = load(o.repoRoot, o.dataDir);
    const answers = readNotHomes(o.dataDir);
    if (sample) {
      for (const s of sampleFigures(wanted, answers, seed)) {
        o.out(
          `${s.band} ${s.thing} ${s.figure} ${s.value} ${s.source} dwellings ${s.dwellings.toFixed(3)}`
        );
        o.out(JSON.stringify(notHomesState(index, things.get(s.thing)!, table).record));
      }
      return 0;
    }
    const cases = readHandReadNotHomes(o.repoRoot);
    const count = (r: string): number => cases.filter((c) => c.reading === r).length;
    o.out(
      `hand-read ${cases.length} homes ${count('homes')} not-homes ${count('not-homes')} unsure ${count('unsure')}`
    );
    const asked = wanted.filter((w) => answers.has(w.hash)).length;
    o.out(`things asked ${asked} of ${wanted.length}`);
    const rows = notHomesBars(cases, answers, wanted);
    for (const r of rows)
      o.out(
        `bar ${r.bar} left out ${r.leftOut} hand homes left out ${r.handHomesLeftOut} hand not-homes left out ${r.handNotHomesLeftOut} hand not-homes kept ${r.handNotHomesKept}`
      );
    const unmatched = unmatchedHandRead(cases, answers, wanted);
    const matchedHomes =
      cases.filter((c) => c.reading === 'homes').length -
      unmatched.filter((c) => c.reading === 'homes').length;
    o.out(`unmatched ${unmatched.length}`);
    for (const c of unmatched)
      o.out(`unmatched ${c.thing} ${c.figure} ${c.value} ${c.source} (${c.reading})`);
    // A bar needs hand-read homes figures that were asked and answered to stand on.
    o.out(`chosen bar ${matchedHomes > 0 ? (chosenBar(rows) ?? 'none') : 'none'}`);
    if (unmatched.length > 0) return 1;
    return 0;
  } catch (e) {
    if (!(e instanceof CannotRun)) throw e;
    o.err(e.message);
    return 2;
  }
}
