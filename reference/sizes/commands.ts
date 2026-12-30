/** `sizes <question> ask` and `sizes <question> known`, the same for each of the questions. */
import { CannotRun } from '../lib/cannot-run';
import type { DerivedItem } from '../lib/claim';
import type { Ask } from '../group/jev';
import { readAnswers } from '../group/judgments';
import { askWanted, mustBeAnswered, parseAskArgs, parseKnownArgs } from '../history/ask';
import { drawNear, drawSet, isNear, readKnown, type DrawnSet } from './known';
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

function printDrawn({ lines, drawn }: DrawnSet, out: (l: string) => void): void {
  for (const l of lines) out(l);
  for (const [id, list] of drawn) out(`${id} drawn ${JSON.stringify(list)}`);
}

/** What is shown of the requests named, a line of JSON each: what a reader of the set reads. */
function printStates<J extends SizesJob>(q: SizesQuestion<J>, o: QuestionAt, usage: string): void {
  const things = o.args.slice(1);
  if (things.length === 0) throw new CannotRun(`--state takes ids\n${usage}`);
  const table = readSizesTable(o.repoRoot, q.table);
  const byThing = new Map(q.wanted(o.dataDir, table).map((w) => [w.thing, w]));
  const missing = things.filter((t) => !byThing.has(t));
  if (missing.length > 0) throw new CannotRun(`not asked about: ${missing.join(' ')}`);
  for (const thing of things) {
    const { guide: _guide, ...state } = byThing.get(thing)!.request.state as { guide: string };
    void _guide;
    o.out(JSON.stringify({ id: thing, ...state }));
  }
}

/**
 * The hand-read set against the answers: each bar swept, the bar chosen and how many cases lie
 * within 0.2 of it. Exit 1 when a hand-read case has no answer. `--sample [--seed <n>]` draws the
 * set, before any answer; `--sample --near <bar>` draws forty more near a bar, once every request
 * is answered; `--state <id>...` prints what is shown of each.
 */
function knownQuestion<J extends SizesJob>(q: SizesQuestion<J>, o: QuestionAt): number {
  const command = `sizes ${q.name} known`;
  const usage = `usage: ${CLI} ${command} [--sample [--seed <n>] [--near <bar>]] | [--state <id>...]`;
  if (o.args[0] === '--state') {
    printStates(q, o, usage);
    return 0;
  }
  const at = o.args.indexOf('--near');
  const near = at < 0 ? null : (o.args[at + 1] ?? '');
  const rest = at < 0 ? o.args : [...o.args.slice(0, at), ...o.args.slice(at + 2)];
  const { sample, seed } = parseKnownArgs(rest, command, usage, SEED);
  if (near !== null && !sample) throw new CannotRun(`--near goes with --sample\n${usage}`);
  if (sample && near === null) {
    printDrawn(drawSet(q, o, String(seed)), o.out);
    return 0;
  }
  const known = readKnown(q, o);
  if (near !== null) {
    mustBeAnswered(known.wanted, readSizesAnswers(o.dataDir, q.name), `sizes ${q.name} ask`);
    printDrawn(drawNear(q, known, near, String(seed)), o.out);
    return 0;
  }
  const { hand, readings, unmatched, table } = known;
  const answered = [...readings.values()].filter((r) => r.answer).length;
  const unsure = hand.filter((r) => r.right === 'unsure').length;
  const picked = hand.filter((r) => r.drawn.length === 0).length;
  o.out(`hand-read ${hand.length} unsure ${unsure} picked by hand ${picked}`);
  o.out(`answered ${answered} of ${readings.size}`);
  for (const { name, cases, rows, chosen } of known.bars) {
    for (const row of rows) o.out(`${name} ${row}`);
    const close = chosen === null ? 0 : cases.filter((c) => isNear(c.chance, chosen)).length;
    o.out(
      `chosen ${name} ${chosen ?? 'none'} on ${cases.length} cases, ${close} near it;` +
        ` the rules have ${table.bars[name] ?? 'none'}`
    );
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
