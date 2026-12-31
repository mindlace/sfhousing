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

/** A draw of more cases of a bar: near each of `chances`, or near the bar itself with none. */
export interface Near {
  bar: string;
  chances: number[];
}
/** How near a bar a case must lie to test it, and how many more are drawn there. */
const NEAR = 0.2;
const TAKE_NEAR = 40;
export const isNear = (chance: number, bar: number): boolean =>
  Math.round(Math.abs(chance - bar) * 1e6) <= NEAR * 1e6;

/** The name of a draw near a chance, of what a bar decides, as `drawn` holds it; what it says. */
const nearName = (bar: string, chance: number): string => `near ${bar} ${chance}`;
function nearOf(from: string): { bar: string; chance: number } | null {
  const said = /^near (.+) ([\d.]+)$/.exec(from);
  return said ? { bar: said[1], chance: Number(said[2]) } : null;
}

/**
 * The part of the answered readings that a case stands for: of its list, those the same bars decide
 * and of its fifth of chance. Where more were drawn near a chance, those that the same of these
 * draws could take, since where two of them meet more was read than where one is alone.
 */
function partsOf<J extends SizesJob>(
  q: SizesQuestion<J>,
  hand: HandReading[]
): (r: Reading<J>) => string {
  const names = new Set(hand.flatMap((r) => r.drawn.map((d) => d.from)));
  const near = [...names].flatMap((name) => {
    const said = nearOf(name);
    const rule = q.bars.find((b) => b.name === said?.bar);
    return said && rule ? [{ name, rule, at: said.chance }] : [];
  });
  return (r) => {
    const { chance } = r.answer!;
    const bars = q.bars.filter((b) => decidedBy(b, r)).map((b) => b.name);
    const draws = near.filter((n) => decidedBy(n.rule, r) && isNear(chance, n.at));
    const fifth = Math.min(4, Math.floor(chance * 5));
    return JSON.stringify([bars, r.draw, draws.length > 0 ? draws.map((n) => n.name) : fifth]);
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

const byId = (drawn: Map<string, Drawn[]>): Map<string, Drawn[]> =>
  new Map([...drawn].sort(([a], [b]) => (a < b ? -1 : 1)));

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
  return { lines, drawn: byId(drawn) };
}

/** The cases to read, before any answer: a line a list, then a line an id. */
export function drawSet<J extends SizesJob>(q: SizesQuestion<J>, at: At, seed: string): DrawnSet {
  const wanted = q.wanted(at.dataDir, readSizesTable(at.repoRoot, q.table));
  return drawFrom(
    q.draws.map((d) => ({ name: d.name, take: d.take, ids: d.ids(wanted) })),
    seed
  );
}

/**
 * Forty more near each chance, or near the bar the set gives when none is named: of what the bar
 * decides, answered and not yet read, and none twice.
 */
export function drawNear<J extends SizesJob>(
  q: SizesQuestion<J>,
  known: Known<J>,
  { bar, chances }: Near,
  seed: string
): DrawnSet {
  const rule = q.bars.find((b) => b.name === bar);
  if (!rule) throw new CannotRun(`no bar ${bar}: ${q.bars.map((b) => b.name).join(', ')}`);
  const { chosen } = known.bars.find((b) => b.name === bar)!;
  if (chances.length === 0 && chosen === null)
    throw new CannotRun(`the set gives no bar ${bar} to draw near`);
  const taken = new Set(known.hand.map((r) => r.id));
  const decided = [...known.readings.values()].filter((r) => r.answer && decidedBy(rule, r));
  const out: DrawnSet = { lines: [], drawn: new Map() };
  for (const chance of chances.length > 0 ? chances : [chosen!]) {
    const ids = decided
      .filter((r) => isNear(r.answer!.chance, chance) && !taken.has(r.id))
      .map((r) => r.id);
    const more = drawFrom([{ name: nearName(bar, chance), take: TAKE_NEAR, ids }], seed);
    out.lines.push(...more.lines);
    for (const [id, drawn] of more.drawn) {
      out.drawn.set(id, drawn);
      taken.add(id);
    }
  }
  return { ...out, drawn: byId(out.drawn) };
}
