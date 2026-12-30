import { CannotRun } from '../lib/cannot-run';
import type { DerivedItem } from '../lib/claim';
import type { Ask } from '../group/jev';
import { readAnswers } from '../group/judgments';
import { askWanted, mustBeAnswered, parseAskArgs, parseKnownArgs } from './ask';
import { loadAllThings } from './load';
import { readHistoryRules, type SpaceTable } from './rules';
import { sampleKeys } from './show';
import {
  heldBefore,
  readHandReadSpace,
  readSpace,
  SPACE_QUESTIONS,
  spaceBars,
  spaceItem,
  spaceWanted,
  USES_QUESTION,
  writeSpace,
  type HandReadSpace,
  type SpaceAsks,
  type SpaceQuestion,
  type SpaceState,
  type SpaceWanted
} from './space';

const ASK = 'history area ask';
const KNOWN = 'history area known';
const NO_KEY = `no key: run jev with-key -- npx tsx reference/cli.ts ${ASK}`;
const ASK_USAGE = `usage: npx tsx reference/cli.ts ${ASK} [--dry-run] [--concurrency <n>]`;
const KNOWN_USAGE = `usage: npx tsx reference/cli.ts ${KNOWN} [--sample [--seed <n>]] | [--state <permit>...]`;

/** The seed `history area known --sample` draws with when none is given. */
const SPACE_SEED = 1;
/** The bands of chance the sample draws from, as [low, high), the last closed. */
const BANDS = [0, 0.1, 0.3, 0.5, 0.7, 0.9].map((low, i, all) => ({ low, high: all[i + 1] ?? 1 }));
const PER_BAND = {
  adds_floor_area: 40,
  removes_floor_area: 20,
  changes_use: 30,
  homes_from_garage: 20
};
/** New buildings and demolitions drawn for their uses, by whether their form has several codes. */
const USES_SEVERAL_CODES = 40;
const USES_OTHERS = 60;

/** The table and every request, asked of all the evidence. */
function load(repoRoot: string, dataDir: string): { table: SpaceTable; wanted: SpaceWanted[] } {
  const table = readHistoryRules(repoRoot).space;
  const all = loadAllThings(dataDir);
  return { table, wanted: spaceWanted(all, heldBefore(all.things), table) };
}

const countOf = (wanted: SpaceWanted[], asks: SpaceAsks): number =>
  wanted.filter((w) => w.asks === asks).length;

/**
 * `history area ask`: asks, of every alteration permit the extract holds, what its work does to
 * floor area and use, and of it and every new building's and demolition's permit the uses, for each
 * request with no stored answer (`reference/data/space/`), as `history ask` does. 0 ran, 1 the
 * service failed or a request was refused, 2 could not run.
 */
export async function spaceAskCommand(o: {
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
    const args = parseAskArgs(o.args, ASK, ASK_USAGE);
    const { table, wanted } = load(o.repoRoot, o.dataDir);
    const have = new Map<string, DerivedItem[]>();
    for (const [hash, item] of readSpace(o.dataDir)) have.set(hash, [item]);
    return await askWanted({
      args,
      wanted,
      have,
      read: (w, reply, long) => [spaceItem(w, readAnswers(reply, w.request), table, o.today, long)],
      write: (items) => writeSpace(o.dataDir, items),
      tail:
        ` alterations ${countOf(wanted, 'change')} new buildings ${countOf(wanted, 'building')}` +
        ` demolitions ${countOf(wanted, 'demolition')}`,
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

/** Whether the form gives more than one occupancy code on the side asked. */
function severalCodes(w: SpaceWanted): boolean {
  const side = w.asks === 'demolition' ? 0 : 1;
  const codes = (w.request.state as SpaceState).form.flatMap((f) =>
    (f.occupancy[side] ?? '').split(',').map((c) => c.trim())
  );
  return new Set(codes.filter((c) => c !== '')).size > 1;
}

/** Whether a reading answers what the permit is drawn for. */
function settles(c: HandReadSpace, question: string, asks: SpaceAsks): boolean {
  if (question !== USES_QUESTION) return c[question as SpaceQuestion] !== 'unsure';
  return (asks === 'demolition' ? c.usesBefore : c.usesAfter) !== null;
}

/**
 * The permits to read by hand: so many from each band of each question's chances, then new
 * buildings and demolitions for their uses. A line for each band, what it holds and gives, then one
 * for each permit with what its reading is to hold as `drawn`; a permit may be drawn for several
 * questions, and `of` counts a band whole. What is read already does not move the draw: such a
 * permit is named, to have its `drawn` filled in, and is read anew only where its reading leaves
 * open what it is drawn for.
 */
function printSample(
  wanted: SpaceWanted[],
  answers: Map<string, DerivedItem>,
  seed: number,
  hand: HandReadSpace[],
  out: (l: string) => void
): void {
  const answered = wanted.flatMap((w) => {
    const item = answers.get(w.hash);
    return item ? [{ w, item }] : [];
  });
  const drawn = new Map<string, HandReadSpace['drawn']>();
  const draw = (
    question: string,
    { low, high }: { low: number; high: number },
    from: typeof answered,
    most: number,
    which = ''
  ): void => {
    const keys = sampleKeys(
      from.map((a) => a.w.thing),
      most,
      `${seed} ${question}`
    );
    out(`band ${question} ${low} to ${high} holds ${from.length} drawn ${keys.length}${which}`);
    for (const k of keys) {
      const list = drawn.get(k) ?? [];
      drawn.set(k, [...list, { question, low, high, of: from.length, taken: keys.length }]);
    }
  };
  for (const question of SPACE_QUESTIONS)
    for (const band of BANDS)
      draw(
        question,
        band,
        answered.filter(({ item }) => {
          const chance = item.figures[question];
          return chance >= band.low && (chance < band.high || band.high === 1);
        }),
        PER_BAND[question]
      );
  const whole = answered.filter(({ w }) => w.asks !== 'change');
  const all = { low: 0, high: 1 };
  const several = whole.filter(({ w }) => severalCodes(w));
  draw(USES_QUESTION, all, several, USES_SEVERAL_CODES, ' with several codes');
  const others = whole.filter(({ w }) => !severalCodes(w));
  draw(USES_QUESTION, all, others, USES_OTHERS, ' with one code or none');
  const byThing = new Map(hand.map((c) => [c.thing, c]));
  const asksOf = new Map(wanted.map((w) => [w.thing, w.asks]));
  let read = 0;
  for (const k of [...drawn.keys()].sort()) {
    const list = drawn.get(k)!;
    const c = byThing.get(k);
    const done = c !== undefined && list.every((d) => settles(c, d.question, asksOf.get(k)!));
    if (done) read++;
    out(`${k} drawn ${JSON.stringify(list)}${done ? ' already read' : ''}`);
  }
  out(`drawn ${drawn.size} already read ${read}`);
}

const readingsOf = (hand: HandReadSpace[]): string =>
  SPACE_QUESTIONS.map((q) => {
    const count = (r: string): number => hand.filter((c) => c[q] === r).length;
    return `${q} yes ${count('yes')} no ${count('no')} unsure ${count('unsure')}`;
  }).join(' ');

/**
 * `history area known`: the square feet the hand-read permits show wrongly let in and left out of
 * each question, and of the uses, at each bar, how many cases are weighed and the largest weight,
 * the chosen bars and where a permit is unsure from. Exit 1 when a hand-read permit has no answer.
 * `--sample [--seed <n>]` prints the permits to read (`reference/briefs/space.md`), once every
 * request is answered; `--state <permit>...` prints what is shown of each, one JSON line a permit
 * and no chance.
 */
export function spaceKnownCommand(o: {
  repoRoot: string;
  dataDir: string;
  args: string[];
  out: (l: string) => void;
  err: (l: string) => void;
}): number {
  try {
    if (o.args[0] === '--state') {
      const asked = o.args.slice(1);
      if (asked.length === 0) throw new CannotRun(`--state takes permits\n${KNOWN_USAGE}`);
      const byThing = new Map(load(o.repoRoot, o.dataDir).wanted.map((w) => [w.thing, w]));
      const missing = asked.filter((k) => !byThing.has(k));
      if (missing.length > 0) throw new CannotRun(`not asked about: ${missing.join(' ')}`);
      for (const k of asked) {
        const { guide: _guide, ...state } = byThing.get(k)!.request.state as SpaceState;
        void _guide;
        o.out(JSON.stringify({ thing: k, asks: byThing.get(k)!.asks, ...state }));
      }
      return 0;
    }
    const { sample, seed } = parseKnownArgs(o.args, KNOWN, KNOWN_USAGE, SPACE_SEED);
    const { table, wanted } = load(o.repoRoot, o.dataDir);
    const stored = readSpace(o.dataDir);
    if (sample) {
      mustBeAnswered(wanted, stored, ASK);
      printSample(wanted, stored, seed, readHandReadSpace(o.repoRoot), o.out);
      return 0;
    }
    const answers = new Map<string, DerivedItem>();
    for (const w of wanted) {
      const item = stored.get(w.hash);
      if (item) answers.set(w.thing, item);
    }
    const hand = readHandReadSpace(o.repoRoot);
    o.out(`hand-read ${hand.length} ${readingsOf(hand)}`);
    o.out(`permits answered ${answers.size} of ${wanted.length}`);
    for (const question of [...SPACE_QUESTIONS, USES_QUESTION]) {
      const bars = spaceBars(question, hand, answers, table);
      o.out(`weighed ${question} ${bars.weighed} largest ${Math.round(bars.largest)}`);
      for (const r of bars.rows)
        o.out(
          `${question} bar ${r.bar} let in ${Math.round(r.letIn)}` +
            ` left out ${Math.round(r.leftOut)}`
        );
      const from = question === USES_QUESTION ? '' : ` unsure from ${bars.unsureFrom ?? 'none'}`;
      o.out(`chosen ${question} bar ${bars.chosen ?? 'none'}${from}`);
    }
    const unmatched = hand.filter((c) => !answers.has(c.thing));
    for (const c of unmatched) o.out(`unmatched ${c.thing}`);
    o.out(`unmatched ${unmatched.length}`);
    return unmatched.length > 0 ? 1 : 0;
  } catch (e) {
    if (!(e instanceof CannotRun)) throw e;
    o.err(e.message);
    return 2;
  }
}
