import { CannotRun } from '../lib/cannot-run';
import type { DerivedItem, Subject } from '../lib/claim';
import { allClaims, readEvidenceManifest } from '../lib/evidence';
import { readLots } from '../lots/run';
import { candidates, readCandidateRules, type Pair } from './candidates';
import {
  planChecks,
  rawBytes,
  readChecks,
  readFindings,
  runChecks,
  supportRequest,
  writeChecks
} from './findings';
import {
  askWithLong,
  isRefusal,
  JevError,
  jevAsk,
  MAX_REFUSED,
  MAX_REQUEST_CHARS,
  type Ask
} from './jev';
import {
  BadReply,
  judgmentItem,
  readAnswers,
  readJudgments,
  readRepeats,
  writeJudgments,
  writeRepeats
} from './judgments';
import { handReadPairs, knownWanted, refilePairs, statedHidden } from './known';
import { pairRequest, readQuestions, type JevRequest, type Questions } from './questions';
import { pairState, stateHash } from './state';
import { stated, type Stated } from './stated';
import { buildIndex, thingKey, type Index } from './things';
import { readWorked, workedPairs } from './worked';

export interface Wanted {
  hash: string;
  a: Subject;
  b: Subject;
  rules: string[];
  request: JevRequest;
  from: string[];
}

/** Each candidate pair's state, hash and request, in the pairs' order. */
export function wantedPairs(index: Index, s: Stated, pairs: Pair[], q: Questions): Wanted[] {
  return pairs.map((p) => {
    const ta = index.things.get(p.a);
    const tb = index.things.get(p.b);
    if (!ta || !tb) throw new Error(`wantedPairs: no such thing ${ta ? p.b : p.a}`);
    const state = pairState(index, s, p.a, p.b);
    return {
      hash: stateHash(state, q),
      a: ta.subject,
      b: tb.subject,
      rules: [...p.rules],
      request: pairRequest(state, q),
      from: [ta.firstClaim, tb.firstClaim]
    };
  });
}

export interface JudgeResult {
  items: DerivedItem[];
  asked: number;
  had: number;
  removed: number;
  /** Replies that could not be read. */
  unread: number;
  /** Pairs with no judgment whose request is over `MAX_REQUEST_CHARS`: never sent. Thing keys. */
  tooLarge: { a: string; b: string; chars: number }[];
  /** Pairs the service refused with a 4xx (`isRefusal`): nothing written, asked again next run. */
  refused: { a: string; b: string; chars: number; message: string }[];
  /** More than `MAX_REFUSED` were refused, and no more was asked. */
  stopped: boolean;
  /** Pairs refused as too long and answered in long context: written with `values.long`. */
  long: { a: string; b: string; chars: number }[];
  tokens: number;
  failed: string | null;
}

export { MAX_REQUEST_CHARS };
const byId = (x: DerivedItem, y: DerivedItem): number => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0);
const sizeOf = (w: Wanted): number => JSON.stringify(w.request).length;

/** The wanted pairs with no judgment, split into those that can be sent and those too large. */
function splitBySize(missing: Wanted[]): { fit: Wanted[]; tooLarge: JudgeResult['tooLarge'] } {
  const fit: Wanted[] = [];
  const tooLarge: JudgeResult['tooLarge'] = [];
  for (const w of missing) {
    const chars = sizeOf(w);
    if (chars > MAX_REQUEST_CHARS) tooLarge.push({ a: thingKey(w.a), b: thingKey(w.b), chars });
    else fit.push(w);
  }
  return { fit, tooLarge };
}

/**
 * Asks Jev about each wanted pair it holds no judgment for, `concurrency` at once, at most `limit`.
 * A pair whose request is over `MAX_REQUEST_CHARS` is set apart in `tooLarge` before asking and
 * takes no place under `limit`. A reply it cannot read is counted in `unread`; a pair the service
 * refuses as too long is sent once more in long context (`askWithLong`) and, answered, goes in
 * `long`; one refused otherwise, or refused again in long context, goes in `refused` and the rest
 * are asked, until more than
 * `MAX_REFUSED` are refused, which sets `stopped` and asks no more; any other `JevError` stops
 * new requests, waits for those in flight and sets `failed`. `items` is every judgment to keep,
 * sorted by id.
 */
export async function judge(o: {
  wanted: Wanted[];
  have: ReadonlyMap<string, DerivedItem>;
  ask: Ask;
  q: Questions;
  today: string;
  concurrency?: number;
  limit?: number;
  save?: (items: DerivedItem[]) => void;
  saveEvery?: number;
}): Promise<JudgeResult> {
  const concurrency = Math.max(1, o.concurrency ?? 8);
  const saveEvery = Math.max(1, o.saveEvery ?? 2000);
  const wantedHashes = new Set(o.wanted.map((w) => w.hash));
  const kept: DerivedItem[] = [];
  const seen = new Set<string>();
  const queue: Wanted[] = [];
  for (const w of o.wanted) {
    if (seen.has(w.hash)) continue;
    seen.add(w.hash);
    const held = o.have.get(w.hash);
    if (held) kept.push(held);
    else queue.push(w);
  }
  let removed = 0;
  for (const hash of o.have.keys()) if (!wantedHashes.has(hash)) removed++;
  const { fit, tooLarge } = splitBySize(queue);
  const toAsk = o.limit === undefined ? fit : fit.slice(0, Math.max(0, o.limit));

  const fresh: DerivedItem[] = [];
  let unread = 0;
  let tokens = 0;
  let failed: string | null = null;
  let unexpected: unknown = null;
  const refused: JudgeResult['refused'] = [];
  const long: JudgeResult['long'] = [];
  let stopped = false;
  let next = 0;
  const current = (): DerivedItem[] => [...kept, ...fresh].sort(byId);

  const one = async (w: Wanted): Promise<void> => {
    try {
      const { reply, long: wasLong } = await askWithLong(o.ask, w.request);
      const used = reply?.usage?.input_tokens;
      if (typeof used === 'number' && Number.isFinite(used)) tokens += used;
      const answers = readAnswers(reply, w.request);
      fresh.push(
        judgmentItem({
          a: w.a,
          b: w.b,
          rules: w.rules,
          hash: w.hash,
          answers,
          q: o.q,
          day: o.today,
          from: w.from,
          long: wasLong
        })
      );
      if (wasLong) long.push({ a: thingKey(w.a), b: thingKey(w.b), chars: sizeOf(w) });
      if (fresh.length % saveEvery === 0) o.save?.(current());
    } catch (e) {
      if (e instanceof BadReply) unread++;
      else if (isRefusal(e)) {
        refused.push({ a: thingKey(w.a), b: thingKey(w.b), chars: sizeOf(w), message: e.message });
        if (refused.length > MAX_REFUSED) stopped = true;
      } else if (e instanceof JevError) failed ??= e.message;
      else unexpected ??= e;
    }
  };
  const worker = async (): Promise<void> => {
    while (failed === null && unexpected === null && !stopped && next < toAsk.length)
      await one(toAsk[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, toAsk.length) }, worker));
  const items = current();
  // What was answered is paid for: it is saved before an unexpected error leaves.
  o.save?.(items);
  if (unexpected !== null) throw unexpected;
  return {
    items,
    asked: fresh.length,
    had: kept.length,
    removed,
    unread,
    tooLarge,
    refused,
    stopped,
    long,
    tokens,
    failed
  };
}

const NO_KEY = 'no key: run jev with-key -- npx tsx reference/cli.ts judge';
const STOPPED = `stopped: more than ${MAX_REFUSED} refused`;
const USAGE =
  'usage: npx tsx reference/cli.ts judge [--dry-run] [--repeat] [--limit <n>] [--concurrency <n>]';

interface Args {
  dryRun: boolean;
  repeat: boolean;
  limit?: number;
  concurrency?: number;
}

function parseArgs(args: string[]): Args {
  const out: Args = { dryRun: false, repeat: false };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--dry-run') out.dryRun = true;
    else if (a === '--repeat') out.repeat = true;
    else if (a === '--limit' || a === '--concurrency') {
      const v = args[++i];
      if (v === undefined || !/^[1-9]\d*$/.test(v))
        throw new CannotRun(`${a} takes a whole number\n${USAGE}`);
      if (a === '--limit') out.limit = Number(v);
      else out.concurrency = Number(v);
    } else throw new CannotRun(`judge does not take ${a}\n${USAGE}`);
  }
  return out;
}

/**
 * `judge`: asks about every candidate pair and every known pair (stated-hidden, the copied
 * reviews, the worked cases) it holds no judgment for. A known pair that is also a candidate has
 * the same hash and is asked once, unless its statement is hidden. `--repeat` asks again the first
 * `repeatSample` candidate pairs by hash that have a judgment and writes them apart, to
 * `reference/data/repeats/`. A pair whose request is over `MAX_REQUEST_CHARS` is never sent: the
 * dry run counts it under `too large`, apart from `to ask`, and a run names it on a line of its
 * own. After the pairs, a plain run checks each finding with no check of
 * its current hash and questions version (the text check, then `supports` unless the line is not
 * found) and writes `reference/data/checks/`. A finding's request over `MAX_REQUEST_CHARS` is
 * never sent either: the dry run counts it under `too large` on the findings line, apart from
 * `to check`, and a run names it on a line of its own. A pair or finding the service refuses with
 * a 4xx is named on a `refused` line with its size and the service's message, nothing is written
 * for it, the run goes on, and it exits 1; more than 100 refused in one run stop it. A request
 * refused as too long (`max_tokens_exceeded`) is sent once more in long context; its answer is
 * written with `values.long` and named on a `long` line, and it is not counted refused unless the
 * long send is refused too. 0 ran, 1 the service failed (after writing what it
 * has), 2 could not run.
 */
export async function judgeCommand(o: {
  repoRoot: string;
  dataDir: string;
  /** The shared raw cache, where a finding's document bytes are looked for. */
  rawDir: string;
  args: string[];
  env: Record<string, string | undefined>;
  today: string;
  ask?: Ask;
  out: (l: string) => void;
  err: (l: string) => void;
}): Promise<number> {
  try {
    const args = parseArgs(o.args);
    const q = readQuestions(o.repoRoot);
    const rules = readCandidateRules(o.repoRoot);
    readEvidenceManifest(o.dataDir);
    const index = buildIndex(allClaims(o.dataDir), readLots(o.dataDir));
    const s = stated(index);
    const { pairs } = candidates(index, s, rules);
    const candidatesWanted = wantedPairs(index, s, pairs, q);
    const judged = readJudgments(o.dataDir);
    let wanted: Wanted[];
    let have: ReadonlyMap<string, DerivedItem>;
    if (args.repeat) {
      const seen = new Set<string>();
      wanted = candidatesWanted
        .filter((w) => judged.has(w.hash) && !seen.has(w.hash) && seen.add(w.hash))
        .sort((x, y) => (x.hash < y.hash ? -1 : x.hash > y.hash ? 1 : 0))
        .slice(0, rules.repeatSample);
      have = readRepeats(o.dataDir);
    } else {
      const known = [
        ...statedHidden(index, s, rules.statedHiddenSample),
        ...refilePairs(o.repoRoot),
        ...workedPairs(readWorked(o.repoRoot)),
        ...handReadPairs(o.repoRoot)
      ];
      wanted = [...candidatesWanted, ...knownWanted(index, s, known, q)];
      have = judged;
    }
    const distinct = new Map(wanted.map((w) => [w.hash, w]));
    const missing = [...distinct.values()].filter((w) => !have.has(w.hash));
    const { fit, tooLarge } = splitBySize(missing);
    const open = args.limit === undefined ? fit : fit.slice(0, args.limit);
    const had = distinct.size - missing.length;
    const prefix = args.repeat ? 'repeat ' : '';

    // Findings are checked on a plain run only; with none and no checks, nothing is said or written.
    const { findings } = args.repeat ? { findings: [] } : readFindings(o.repoRoot);
    const checks = args.repeat ? new Map<string, DerivedItem>() : readChecks(o.dataDir);
    const withFindings = findings.length > 0 || checks.size > 0;
    const plan = planChecks({
      findings,
      checks,
      index,
      q,
      bytesOf: rawBytes(o.rawDir)
    });
    const toAskFindings = plan.todo.filter((t) => t.text !== 'not-found').length;

    if (args.dryRun) {
      const chars = open.reduce((n, w) => n + JSON.stringify(w.request).length, 0);
      o.out(
        `${prefix}wanted ${distinct.size} had ${had} to ask ${open.length} too large ${tooLarge.length} about ${Math.round(chars / 4)} tokens`
      );
      if (withFindings) {
        // The requests a real run would send, passage and all: those whose line was not found
        // send none.
        const fchars = plan.todo
          .filter((t) => t.text !== 'not-found')
          .reduce(
            (n, t) => n + JSON.stringify(supportRequest(t.finding, index, q, t.passage)).length,
            0
          );
        o.out(
          `findings ${findings.length} had ${plan.had} to check ${plan.todo.length} too large ${plan.tooLarge.length} about ${Math.round(fchars / 4)} tokens`
        );
      }
      return 0;
    }
    const key = o.env.TYPESAFE_API_KEY;
    if (!key && (open.length > 0 || toAskFindings > 0)) {
      o.err(NO_KEY);
      return 2;
    }
    const ask: Ask =
      o.ask ??
      (key
        ? jevAsk({ key })
        : async () => {
            throw new JevError(null, NO_KEY);
          });
    const r = await judge({
      wanted,
      have,
      ask,
      q,
      today: o.today,
      concurrency: args.concurrency,
      limit: args.limit,
      save: (items) =>
        args.repeat ? writeRepeats(o.dataDir, items) : writeJudgments(o.dataDir, items)
    });
    o.out(
      `${prefix}asked ${r.asked} had ${r.had} removed ${r.removed} unread ${r.unread} too large ${r.tooLarge.length} refused ${r.refused.length} long ${r.long.length} tokens ${r.tokens}`
    );
    for (const t of r.tooLarge) o.out(`too large ${t.a} ${t.b} ${t.chars}`);
    for (const t of r.refused) o.out(`refused ${t.a} ${t.b} ${t.chars} ${t.message}`);
    for (const t of r.long) o.out(`long ${t.a} ${t.b} ${t.chars}`);
    if (r.failed !== null) {
      o.err(r.failed);
      return 1;
    }
    if (r.stopped) {
      o.err(STOPPED);
      return 1;
    }
    if (!withFindings) return r.refused.length > 0 ? 1 : 0;
    const c = await runChecks({
      plan,
      index,
      ask,
      q,
      today: o.today,
      refusedBefore: r.refused.length
    });
    writeChecks(o.dataDir, c.items);
    o.out(
      `findings ${findings.length} checked ${c.checked} had ${plan.had} refused ${c.refused.length} long ${c.long.length} tokens ${c.tokens}`
    );
    for (const t of plan.tooLarge) o.out(`too large ${t.finding} ${t.chars}`);
    for (const t of c.refused) o.out(`refused ${t.finding} ${t.chars} ${t.message}`);
    for (const t of c.long) o.out(`long ${t.finding} ${t.chars}`);
    for (const u of c.unread) o.err(`unread ${u}`);
    if (c.failed !== null) {
      o.err(c.failed);
      return 1;
    }
    if (c.stopped) {
      o.err(STOPPED);
      return 1;
    }
    return r.refused.length > 0 || c.refused.length > 0 ? 1 : 0;
  } catch (e) {
    if (!(e instanceof CannotRun)) throw e;
    o.err(e.message);
    return 2;
  }
}
