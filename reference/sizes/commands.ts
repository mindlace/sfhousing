/** `sizes <question> ask` and `sizes <question> known`, the same for each of the questions. */
import { CannotRun } from '../lib/cannot-run';
import type { DerivedItem } from '../lib/claim';
import type { Ask } from '../group/jev';
import { readAnswers } from '../group/judgments';
import { askWanted, mustBeAnswered, parseAskArgs, parseKnownArgs } from '../history/ask';
import { drawNear, drawSet, isNear, readKnown, type DrawnSet, type Near } from './known';
import {
  readSizesAnswers,
  sizesItem,
  writeSizesAnswers,
  type SizesJob,
  type SizesQuestion
} from './question';
import { readSizesTable } from './rules';

export interface QuestionAt {
  repoRoot: string;
  dataDir: string;
  args: string[];
  env: Record<string, string | undefined>;
  today: string;
  ask?: Ask;
  out: (l: string) => void;
  err: (l: string) => void;
}

const CLI = 'npx tsx reference/cli.ts';
const SEED = 1;

/** Asks each request with no stored answer, as `history ask` does. */
async function askQuestion<J extends SizesJob>(
  q: SizesQuestion<J>,
  o: QuestionAt
): Promise<number> {
  const command = `sizes ${q.name} ask`;
  const usage = `usage: ${CLI} ${command} [--dry-run] [--concurrency <n>]`;
  const args = parseAskArgs(o.args, command, usage);
  const table = readSizesTable(o.repoRoot, q.table);
  const wanted = q.wanted(o.dataDir, table);
  const have = new Map<string, DerivedItem[]>();
  for (const [hash, item] of readSizesAnswers(o.dataDir, q.name)) have.set(hash, [item]);
  return askWanted({
    args,
    wanted,
    have,
    read: (w, reply, long) => [
      sizesItem(q.name, w, readAnswers(reply, w.request), table, o.today, long)
    ],
    write: (items) => writeSizesAnswers(o.dataDir, q.name, items),
    tail: ` ${q.counts(wanted)}`,
    noKey: `no key: run jev with-key -- ${CLI} ${command}`,
    env: o.env,
    ask: o.ask,
    out: o.out,
    err: o.err
  });
}

/**
 * The ids alone, as a reader gets them: a list's name says what the grouping made of a pair. With
 * `lists`, for the controller, the lists and what each reading is to hold as `drawn`.
 */
function printDrawn({ lines, drawn }: DrawnSet, lists: boolean, out: (l: string) => void): void {
  if (!lists) {
    for (const id of drawn.keys()) out(id);
    return;
  }
  for (const l of lines) out(l);
  for (const [id, list] of drawn) out(`${id} drawn ${JSON.stringify(list)}`);
}

/**
 * What is shown of the requests named, a line of JSON each: what a reader of the set reads. An id
 * may name one question of a request, `<thing>#<question>`, which is then printed with it.
 */
function printStates<J extends SizesJob>(q: SizesQuestion<J>, o: QuestionAt, usage: string): void {
  const ids = o.args.slice(1);
  if (ids.length === 0) throw new CannotRun(`--state takes ids\n${usage}`);
  const table = readSizesTable(o.repoRoot, q.table);
  const byThing = new Map(q.wanted(o.dataDir, table).map((w) => [w.thing, w]));
  const found = ids.map((id) => {
    const whole = byThing.get(id);
    if (whole) return { id, job: whole, question: undefined };
    const at = id.lastIndexOf('#');
    const job = at < 0 ? undefined : byThing.get(id.slice(0, at));
    return { id, job, question: job?.request.questions[id.slice(at + 1)] };
  });
  const missing = found.filter((f) => !f.job || (!f.question && f.job.thing !== f.id));
  if (missing.length > 0)
    throw new CannotRun(`not asked about: ${missing.map((f) => f.id).join(' ')}`);
  for (const { id, job, question } of found) {
    const { guide: _guide, ...state } = job!.request.state as { guide: string };
    void _guide;
    o.out(JSON.stringify({ id, question, ...state }));
  }
}

/** Takes `--near <bar> [<chance>...]` out of the arguments; null when it is not there. */
function takeNear(args: string[], usage: string): Near | null {
  const at = args.indexOf('--near');
  if (at < 0) return null;
  const next = args.findIndex((a, i) => i > at && a.startsWith('--'));
  const [, bar = '', ...said] = args.splice(at, (next < 0 ? args.length : next) - at);
  const chances = said.map(Number);
  if (!chances.every((c) => c > 0 && c <= 1))
    throw new CannotRun(`--near takes a bar, then chances up to 1: ${said.join(' ')}\n${usage}`);
  return { bar, chances };
}

/**
 * The hand-read set against the answers: each bar swept, the bar chosen and how many cases lie
 * within 0.2 of it. Exit 1 when a hand-read case has no answer. `--sample [--seed <n>]` draws the
 * set, before any answer; `--sample --near <bar> [<chance>...]` draws forty more near a bar, or
 * near each chance named, of what the bar decides, once every request is answered. Both print the
 * ids alone, for the reader; `--drawn` prints what the controller puts in the set. `--state
 * <id>...` prints what is shown of each.
 */
function knownQuestion<J extends SizesJob>(q: SizesQuestion<J>, o: QuestionAt): number {
  const command = `sizes ${q.name} known`;
  const usage =
    `usage: ${CLI} ${command} [--sample [--seed <n>] [--near <bar> [<chance>...]] [--drawn]]` +
    ' | [--state <id>...]; --sample prints the ids a reader gets, --drawn is not for the reader';
  if (o.args[0] === '--state') {
    printStates(q, o, usage);
    return 0;
  }
  const lists = o.args.includes('--drawn');
  const args = o.args.filter((a) => a !== '--drawn');
  const near = takeNear(args, usage);
  const { sample, seed } = parseKnownArgs(args, command, usage, SEED);
  if (near !== null && !sample) throw new CannotRun(`--near goes with --sample\n${usage}`);
  if (lists && !sample) throw new CannotRun(`--drawn goes with --sample\n${usage}`);
  if (sample && near === null) {
    printDrawn(drawSet(q, o, String(seed)), lists, o.out);
    return 0;
  }
  const known = readKnown(q, o);
  if (near !== null) {
    mustBeAnswered(known.wanted, readSizesAnswers(o.dataDir, q.name), `sizes ${q.name} ask`);
    printDrawn(drawNear(q, known, near, String(seed)), lists, o.out);
    return 0;
  }
  const { hand, readings, unmatched, table } = known;
  const answered = [...readings.values()].filter((r) => r.answer).length;
  const unsure = hand.filter((r) => r.right === 'unsure').length;
  const picked = hand.filter((r) => r.drawn.length === 0).length;
  o.out(`hand-read ${hand.length} unsure ${unsure} picked by hand ${picked}`);
  o.out(`answered ${answered} of ${readings.size}`);
  for (const { name, cases, rows, chosen, unread } of known.bars) {
    for (const row of rows) o.out(`${name} ${row}`);
    const close = chosen === null ? 0 : cases.filter((c) => isNear(c.chance, chosen)).length;
    o.out(
      `chosen ${name} ${chosen ?? 'none'} on ${cases.length} cases, ${close} near it;` +
        ` the rules have ${table.bars[name] ?? 'none'}`
    );
    o.out(`${name} answered with no reading to stand for them ${unread}`);
  }
  for (const id of unmatched) o.out(`unmatched ${id}`);
  o.out(`unmatched ${unmatched.length}`);
  return unmatched.length > 0 ? 1 : 0;
}

/** Runs `ask ...` or `known ...` of a question; a `CannotRun` is the caller's to print. */
export async function runQuestion<J extends SizesJob>(
  q: SizesQuestion<J>,
  o: QuestionAt
): Promise<number> {
  const [what, ...args] = o.args;
  if (what === 'ask') return askQuestion(q, { ...o, args });
  if (what === 'known') return knownQuestion(q, { ...o, args });
  throw new CannotRun(`sizes ${q.name} takes ask or known`);
}

/** A question as a line of the table of `sizes` commands. */
export const questionCommand =
  <J extends SizesJob>(q: SizesQuestion<J>) =>
  (args: string[], at: { repoRoot: string; dataDir: string }): Promise<number> =>
    runQuestion(q, {
      ...at,
      args,
      env: process.env,
      // The one clock read of the step, taken once: the day asked, in UTC.
      today: new Date().toISOString().slice(0, 10),
      out: (l) => console.log(l),
      err: (l) => console.error(l)
    });
