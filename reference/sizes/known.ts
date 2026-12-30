/** The hand-read sets of the sizes' questions: drawing them, and setting the bars by them. */
import { z } from 'zod';
import { CannotRun } from '../lib/cannot-run';
import { sweepBars, type BarCase } from '../history/bars';
import { readHandFile } from '../history/hand-file';
import { sampleKeys } from '../history/show';
import {
  answerOf,
  questionOf,
  readSizesAnswers,
  type BarRule,
  type SizesJob,
  type SizesQuestion
} from './question';
import { readSizesTable, type SizesTable } from './rules';

type At = { repoRoot: string; dataDir: string };

const text = z.string().min(1);
/** Where a case was drawn: so many `taken` of a list's `of`. */
const drawnSchema = z.strictObject({
  from: text,
  of: z.number().int().positive(),
  taken: z.number().int().positive()
});
export type Drawn = z.infer<typeof drawnSchema>;
const readingSchema = z.strictObject({
  /** A request's `thing`; with `#<question>` after it where the request has several. */
  id: text,
  /** `yes`, `no` or the option of a choice, by the question; or `unsure`. */
  right: text,
  why: text,
  documents: z.array(z.strictObject({ title: text, url: z.url() })),
  /** Empty for a case picked by hand: it moves no bar. */
  drawn: z.array(drawnSchema)
});
export type HandReading = z.infer<typeof readingSchema>;

export const handReadPath = (q: Pick<SizesQuestion, 'table'>): string =>
  `reference/known/sizes-${q.table}.json`;

/** The set of a question; none while its file is absent. */
export function readHandSet(repoRoot: string, q: Pick<SizesQuestion, 'table'>): HandReading[] {
  return readHandFile(repoRoot, handReadPath(q), 'readings', readingSchema, (r) => r.id);
}

/** One question of one request, and its answer when there is one. */
interface Reading<J> {
  id: string;
  job: J;
  asked: string;
  /** The first list that draws it. */
  draw: string;
  answer: { chance: number; option: string | null } | null;
}

function readingsOf<J extends SizesJob>(
  q: SizesQuestion<J>,
  wanted: J[],
  dataDir: string
): Map<string, Reading<J>> {
  const stored = readSizesAnswers(dataDir, q.name);
  const lists = q.draws.map((d) => ({ name: d.name, ids: new Set(d.ids(wanted)) }));
  const out = new Map<string, Reading<J>>();
  for (const job of wanted) {
    const item = stored.get(job.hash);
    const questions = Object.keys(job.request.questions);
    for (const asked of questions) {
      const id = questions.length === 1 ? job.thing : `${job.thing}#${asked}`;
      const draw = lists.find((l) => l.ids.has(id) || l.ids.has(job.thing))?.name ?? '';
      out.set(id, { id, job, asked, draw, answer: item ? answerOf(item, asked) : null });
    }
  }
  return out;
}

/** How near a bar a case must lie to test it, and how many more are drawn there. */
const NEAR = 0.2;
const TAKE_NEAR = 40;
export const isNear = (chance: number, bar: number): boolean =>
  Math.round(Math.abs(chance - bar) * 1e6) <= NEAR * 1e6;

/** The name of a draw near a bar, as `drawn` holds it, and what it says. */
const nearName = (bar: string, chosen: number): string => `near ${bar} ${chosen}`;
function nearOf(from: string): { bar: string; chosen: number } | null {
  const said = /^near (.+) ([\d.]+)$/.exec(from);
  return said ? { bar: said[1], chosen: Number(said[2]) } : null;
}

/**
 * The part of the answered readings that a case stands for: of its question and list, those of its
 * fifth of chance, or, where more were drawn near a bar, those near that bar.
 */
function partsOf<J extends SizesJob>(
  q: SizesQuestion<J>,
  hand: HandReading[]
): (r: Reading<J>) => string {
  const names = new Set(hand.flatMap((r) => r.drawn.map((d) => d.from)));
  const near = [...names].flatMap((name) => {
    const said = nearOf(name);
    const rule = q.bars.find((b) => b.name === said?.bar);
    return said && rule ? [{ name, rule, chosen: said.chosen }] : [];
  });
  return (r) => {
    const { chance } = r.answer!;
    const at = near.find((n) => decidedBy(n.rule, r) && isNear(chance, n.chosen));
    const fifth = Math.min(4, Math.floor(chance * 5));
    // An answer a bar leaves alone is apart, so that no case of the bar stands for it.
    const left = q.bars.some((b) => b.leaves?.(r.answer!.option));
    return JSON.stringify([questionOf(r.asked), r.draw, at?.name ?? fifth, left]);
  };
}

/** A bar as the hand-read cases set it. */
export interface MeasuredBar {
  name: string;
  /** The cases it rests on, `unsure` left out. */
  cases: BarCase[];
  rows: string[];
  chosen: number | null;
  /** The answered readings it decides that no case stands for. */
  unread: number;
}
export interface Known<J extends SizesJob> {
  table: SizesTable;
  wanted: J[];
  readings: Map<string, Reading<J>>;
  hand: HandReading[];
  /** The hand-read ids with no answer; they move no bar. */
  unmatched: string[];
  bars: MeasuredBar[];
}

/** Whether the reader's word is one the question can have; CannotRun when not. */
function checkRight(path: string, r: HandReading, question: SizesTable['questions'][string]): void {
  const may = question.type === 'choice' ? Object.keys(question.criteria) : ['yes', 'no'];
  if (r.right !== 'unsure' && !may.includes(r.right))
    throw new CannotRun(`${path}: ${r.id}: right is ${r.right}, not ${may.join(', ')} or unsure`);
}

/** Whether the answer is right: of a choice, whether the reader made the same one. */
function judged(right: string, option: string | null): BarCase['right'] {
  if (option === null || right === 'unsure') return right as BarCase['right'];
  return right === option ? 'yes' : 'no';
}

/** A question's hand-read set against its answers, and the bars it gives. */
export function readKnown<J extends SizesJob>(q: SizesQuestion<J>, at: At): Known<J> {
  const table = readSizesTable(at.repoRoot, q.table);
  const wanted = q.wanted(at.dataDir, table);
  const readings = readingsOf(q, wanted, at.dataDir);
  const hand = readHandSet(at.repoRoot, q);
  return { table, wanted, readings, hand, ...barsOfSet(q, { table, readings }, hand) };
}

/**
 * The bars that hand-read cases give. The set is drawn list by list, and again near a bar, so each
 * case stands for the answered ones of its part (`partsOf`) over those read there.
 */
export function barsOfSet<J extends SizesJob>(
  q: SizesQuestion<J>,
  { table, readings }: Pick<Known<J>, 'table' | 'readings'>,
  hand: HandReading[]
): Pick<Known<J>, 'unmatched' | 'bars'> {
  const unmatched: string[] = [];
  const drawn: { right: BarCase['right']; reading: Reading<J> }[] = [];
  for (const r of hand) {
    const reading = readings.get(r.id);
    if (reading) checkRight(handReadPath(q), r, table.questions[questionOf(reading.asked)]);
    if (!reading?.answer) unmatched.push(r.id);
    else if (r.drawn.length > 0) {
      drawn.push({ right: judged(r.right, reading.answer.option), reading });
    }
  }
  const partOf = partsOf(q, hand);
  const answered = [...readings.values()].filter((r) => r.answer);
  const told = drawn.filter((c) => c.right !== 'unsure');
  const holds = countBy(answered.map(partOf));
  const read = countBy(told.map((c) => partOf(c.reading)));
  const bars = q.bars.map((rule): MeasuredBar => {
    const cases = told
      .filter((c) => decidedBy(rule, c.reading))
      .map(({ right, reading }) => {
        const part = partOf(reading);
        const weight = q.weight?.(reading.job, reading.asked) ?? 1;
        const squareFeet = (weight * holds.get(part)!) / read.get(part)!;
        return { chance: reading.answer!.chance, right, squareFeet };
      });
    const unread = answered.filter((r) => decidedBy(rule, r) && !read.has(partOf(r))).length;
    return { name: rule.name, cases, ...rule.choose(cases), unread };
  });
  return { unmatched, bars };
}

function countBy(names: string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const n of names) counts.set(n, (counts.get(n) ?? 0) + 1);
  return counts;
}

const decidedBy = <J>(rule: BarRule<J>, r: Reading<J>): boolean =>
  questionOf(r.asked) === rule.question &&
  (rule.over?.(r.job, r.asked) ?? true) &&
  !rule.leaves?.(r.answer?.option ?? null);

/** For a `BarRule`: the bar `sweepBars` chooses, a line for each bar swept. */
export const swept =
  (choose: 'nearest' | 'least-wrong'): BarRule<never>['choose'] =>
  (cases) => {
    const { rows, chosen } = sweepBars(cases, choose);
    return {
      rows: rows.map(
        (r) => `bar ${r.bar} let in ${Math.round(r.letIn)} left out ${Math.round(r.leftOut)}`
      ),
      chosen
    };
  };

/** A line a list, and by id, sorted, what its reading is to hold as `drawn`. */
export interface DrawnSet {
  lines: string[];
  drawn: Map<string, Drawn[]>;
}

function drawFrom(lists: { name: string; take: number; ids: string[] }[], seed: string): DrawnSet {
  const lines: string[] = [];
  const drawn = new Map<string, Drawn[]>();
  for (const { name, take, ids } of lists) {
    const picked = sampleKeys(ids, take, `${seed} ${name}`);
    lines.push(`list ${name}: holds ${ids.length} drawn ${picked.length}`);
    for (const id of picked)
      drawn.set(id, [
        ...(drawn.get(id) ?? []),
        { from: name, of: ids.length, taken: picked.length }
      ]);
  }
  return { lines, drawn: new Map([...drawn].sort(([a], [b]) => (a < b ? -1 : 1))) };
}

/** The cases to read, before any answer: a line a list, then a line an id. */
export function drawSet<J extends SizesJob>(q: SizesQuestion<J>, at: At, seed: string): DrawnSet {
  const wanted = q.wanted(at.dataDir, readSizesTable(at.repoRoot, q.table));
  return drawFrom(
    q.draws.map((d) => ({ name: d.name, take: d.take, ids: d.ids(wanted) })),
    seed
  );
}

/** Forty more near the bar the set gives, of those answered and not yet read. */
export function drawNear<J extends SizesJob>(
  q: SizesQuestion<J>,
  known: Known<J>,
  bar: string,
  seed: string
): DrawnSet {
  const rule = q.bars.find((b) => b.name === bar);
  if (!rule) throw new CannotRun(`no bar ${bar}: ${q.bars.map((b) => b.name).join(', ')}`);
  const chosen = known.bars.find((b) => b.name === bar)!.chosen;
  if (chosen === null) throw new CannotRun(`the set gives no bar ${bar} to draw near`);
  const read = new Set(known.hand.map((r) => r.id));
  const ids = [...known.readings.values()]
    .filter((r) => r.answer && decidedBy(rule, r) && isNear(r.answer.chance, chosen))
    .map((r) => r.id)
    .filter((id) => !read.has(id));
  return drawFrom([{ name: nearName(bar, chosen), take: TAKE_NEAR, ids }], seed);
}
