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

/** Bands of chance, a fifth each, that a case stands for its part of. */
const bandOf = (chance: number): number => Math.min(4, Math.floor(chance * 5));
const cellOf = <J>(r: Reading<J>): string =>
  JSON.stringify([questionOf(r.asked), r.draw, bandOf(r.answer!.chance)]);

/** A bar as the hand-read cases set it. */
export interface MeasuredBar {
  name: string;
  /** The cases it rests on, `unsure` left out. */
  cases: BarCase[];
  rows: string[];
  chosen: number | null;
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

/**
 * The bars a question's hand-read set gives. The set is drawn list by list, and again near a bar,
 * so each case stands for the answered ones of its list and band of chance over those read there.
 */
export function readKnown<J extends SizesJob>(q: SizesQuestion<J>, at: At): Known<J> {
  const table = readSizesTable(at.repoRoot, q.table);
  const wanted = q.wanted(at.dataDir, table);
  const readings = readingsOf(q, wanted, at.dataDir);
  const hand = readHandSet(at.repoRoot, q);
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
  const holds = new Map<string, number>();
  for (const r of readings.values())
    if (r.answer) holds.set(cellOf(r), (holds.get(cellOf(r)) ?? 0) + 1);
  const told = drawn.filter((c) => c.right !== 'unsure');
  const read = new Map<string, number>();
  for (const c of told) read.set(cellOf(c.reading), (read.get(cellOf(c.reading)) ?? 0) + 1);
  const bars = q.bars.map((rule): MeasuredBar => {
    const cases = told
      .filter((c) => decidedBy(rule, c.reading))
      .map(({ right, reading }) => {
        const cell = cellOf(reading);
        const weight = q.weight?.(reading.job) ?? 1;
        const squareFeet = (weight * holds.get(cell)!) / read.get(cell)!;
        return { chance: reading.answer!.chance, right, squareFeet };
      });
    return { name: rule.name, cases, ...rule.choose(cases) };
  });
  return { table, wanted, readings, hand, unmatched, bars };
}

const decidedBy = <J>(rule: BarRule<J>, r: Reading<J>): boolean =>
  questionOf(r.asked) === rule.question && (rule.over?.(r.job) ?? true);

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

/** How near a bar a case must lie to test it, and how many more are drawn there. */
const NEAR = 0.2;
const TAKE_NEAR = 40;
export const isNear = (chance: number, bar: number): boolean =>
  Math.round(Math.abs(chance - bar) * 1e6) <= NEAR * 1e6;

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
  return drawFrom([{ name: `near ${bar} ${chosen}`, take: TAKE_NEAR, ids }], seed);
}
