import { z } from 'zod';
import { CannotRun } from '../lib/cannot-run';
import type { DerivedItem } from '../lib/claim';
import { AREA_SIDE_TEXT, USES } from '../lib/uses';
import type { Ask, JevAnswer } from '../group/jev';
import { readAnswers } from '../group/judgments';
import {
  addressesOf,
  downtownPlanCheck,
  largestJobs,
  missingCompletions,
  type LargeJob,
  type MissingCompletion,
  type PlanCheckRow,
  type PlanPart
} from './area-check';
import {
  AREA_MEANINGS,
  areaWordsItems,
  areaWordsWanted,
  byNumber,
  keptChance,
  readAreaWords,
  writeAreaWords,
  type AreaMeaning,
  type AreaNumber,
  type AreaWordsReply,
  type AreaWordsWanted
} from './area-words';
import { askWanted, mustBeAnswered, parseAskArgs, parseKnownArgs } from './ask';
import { sweepBars, type BarCase } from './bars';
import { atOrAbove } from './new-structure';
import { readHandFile } from './hand-file';
import { loadAllThings } from './load';
import { readHistoryRules, type AreaWordsTable } from './rules';
import { sampleKeys } from './show';

const ASK = 'history area words ask';
const KNOWN = 'history area words known';
const NO_KEY = `no key: run jev with-key -- npx tsx reference/cli.ts ${ASK}`;
const ASK_USAGE = `usage: npx tsx reference/cli.ts ${ASK} [--dry-run] [--concurrency <n>]`;
const KNOWN_USAGE = `usage: npx tsx reference/cli.ts ${KNOWN} [--sample [--seed <n>]]`;

export const HAND_READ_AREA_PATH = 'reference/known/area-words.json';
/** The seed `history area words known --sample` draws with when none is given. */
const AREA_SEED = 1;
/** Eight bands of the chance of counting, as [low, high), the last closed. */
const BANDS = Array.from({ length: 8 }, (_, i) => ({
  name: `[${i / 8},${(i + 1) / 8}${i === 7 ? ']' : ')'}`,
  low: i / 8,
  high: i === 7 ? 1.000001 : (i + 1) / 8
}));
const PER_BAND = 25;

/** The table and every request, asked of all the evidence. */
function load(
  repoRoot: string,
  dataDir: string
): { table: AreaWordsTable; wanted: AreaWordsWanted[] } {
  const table = readHistoryRules(repoRoot).areaWords;
  const { index, things } = loadAllThings(dataDir);
  return { table, wanted: areaWordsWanted(index, things, table) };
}

/** Each number's three answers, in the numbers' order. */
function repliesOf(w: AreaWordsWanted, answers: Record<string, JevAnswer>): AreaWordsReply[] {
  return w.numbers.map((n) => {
    const counts = answers[`counts_${n.index}`];
    const side = answers[`side_${n.index}`];
    const use = answers[`use_${n.index}`];
    // `readAnswers` has checked each answer's type against its question's.
    if (counts.type !== 'noul' || side.type !== 'choice' || use.type !== 'choice')
      throw new Error(`repliesOf: ${w.thing} ${n.index} is not answered`);
    return {
      counts: counts.noul,
      side: side.choice as AreaMeaning,
      sideChance: side.probabilities[side.choice],
      use: use.choice,
      useChance: use.probabilities[use.choice]
    };
  });
}

/**
 * `history area words ask`: asks, of every thing whose descriptions state square feet, what each
 * number measures, for each request with no stored answer (`reference/data/area-words/`), as
 * `history ask` does. 0 ran, 1 the service failed or a request was refused, 2 could not run.
 */
export async function areaWordsAskCommand(o: {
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
    return await askWanted({
      args,
      wanted,
      have: readAreaWords(o.dataDir),
      read: (w, reply, long) =>
        areaWordsItems(w, repliesOf(w, readAnswers(reply, w.request)), table, o.today, long),
      write: (items) => writeAreaWords(o.dataDir, items),
      tail: ` numbers ${wanted.reduce((sum, w) => sum + w.numbers.length, 0)}`,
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

const answer = z.enum(['yes', 'no', 'unsure']);
const judged = <T extends z.ZodType>(answered: T) => z.strictObject({ answered, right: answer });
const handReadSchema = z.strictObject({
  thing: z.string().min(1),
  number: z.string().min(1),
  /** Which place of the number's text, where the sample gives one. */
  place: z.number().int().positive().optional(),
  counts: answer,
  /** The side and use the reader was shown, and whether each is right. */
  side: judged(z.enum(AREA_MEANINGS)),
  use: judged(z.enum([...USES, 'parking'])),
  why: z.string().min(1),
  /** Given, and false, for a number the sample did not draw: it moves no bar. */
  drawn: z.literal(false).optional()
});
type HandReadArea = z.infer<typeof handReadSchema>;

/** A number's name among all: its thing, its text and, where the text repeats, its place. */
const nameOf = (thing: string, text: string, place: number | undefined): string =>
  `${thing} "${text}"${place === undefined ? '' : ` place ${place}`}`;

/** The hand-read numbers (`reference/known/area-words.json`); none while it is absent. */
function readHandReadArea(repoRoot: string): HandReadArea[] {
  return readHandFile(repoRoot, HAND_READ_AREA_PATH, 'numbers', handReadSchema, (c) =>
    nameOf(c.thing, c.number, c.place)
  );
}

interface Answered {
  thing: string;
  number: AreaNumber;
  item: DerivedItem;
}

/** Every number with a stored answer, by its name (`nameOf`). */
function answeredNumbers(
  wanted: AreaWordsWanted[],
  stored: Map<string, DerivedItem[]>
): Map<string, Answered> {
  const out = new Map<string, Answered>();
  for (const w of wanted) {
    const items = byNumber(stored.get(w.hash));
    for (const n of w.numbers) {
      const item = items.get(n.index);
      if (item) out.set(nameOf(w.thing, n.text, n.place), { thing: w.thing, number: n, item });
    }
  }
  return out;
}

/** The band of the chance of counting: what the sample is drawn from and a case weighed by. */
const bandOf = (a: Answered): number =>
  BANDS.findIndex((b) => a.item.figures.counts >= b.low && a.item.figures.counts < b.high);

function printSample(answered: Map<string, Answered>, seed: number, out: (l: string) => void) {
  BANDS.forEach((band, i) => {
    const keys = [...answered].filter(([, a]) => bandOf(a) === i).map(([k]) => k);
    for (const k of sampleKeys(keys, PER_BAND, String(seed)).sort()) {
      const { thing, number, item } = answered.get(k)!;
      out(
        `${band.name} ${thing} chance ${item.figures.counts.toFixed(3)}` +
          ` side ${item.values.side} use ${item.values.use} number ${JSON.stringify(number.text)}` +
          (number.place === undefined
            ? ''
            : ` place ${number.place} words ${JSON.stringify(number.words)}`)
      );
    }
  });
}

/**
 * `history area words known`: the square feet the hand-read numbers show wrongly let in and left
 * out at each bar, and the chosen bars, each case weighed by its band of the chance of counting.
 * `kept` is the bar of a number: one kept is wrong when it does not count or its side is wrong.
 * `use` is swept over the numbers kept at that bar. A number the sample did not draw (`drawn:
 * false`) moves no bar. A case matches when its number is answered with the side and use it was
 * read against; exit 1 when one does not. `--sample [--seed <n>]` prints 25 answered numbers from
 * each of eight bands of the chance of counting.
 */
export function areaWordsKnownCommand(o: {
  repoRoot: string;
  dataDir: string;
  args: string[];
  out: (l: string) => void;
  err: (l: string) => void;
}): number {
  try {
    const { sample, seed } = parseKnownArgs(o.args, KNOWN, KNOWN_USAGE, AREA_SEED);
    const { wanted } = load(o.repoRoot, o.dataDir);
    const stored = readAreaWords(o.dataDir);
    const answered = answeredNumbers(wanted, stored);
    if (sample) {
      mustBeAnswered(wanted, stored, ASK);
      printSample(answered, seed, o.out);
      return 0;
    }
    const cases = readHandReadArea(o.repoRoot);
    const count = (r: string): number => cases.filter((c) => c.counts === r).length;
    o.out(
      `hand-read ${cases.length} counts yes ${count('yes')} no ${count('no')}` +
        ` unsure ${count('unsure')}`
    );
    const total = wanted.reduce((sum, w) => sum + w.numbers.length, 0);
    o.out(`numbers answered ${answered.size} of ${total}`);
    const unmatched: string[] = [];
    const matched: { c: HandReadArea; found: Answered }[] = [];
    for (const c of cases) {
      const key = nameOf(c.thing, c.number, c.place);
      const found = answered.get(key);
      if (
        !found ||
        found.item.values.side !== c.side.answered ||
        found.item.values.use !== c.use.answered
      )
        unmatched.push(key);
      else matched.push({ c, found });
    }
    // The sample draws as many from a thin band as from a full one: each case read stands for its
    // band's answered numbers over its band's cases. One picked by hand stands for no other.
    const drawn = matched.filter(({ c }) => c.drawn !== false);
    const of = BANDS.map(() => 0);
    const taken = BANDS.map(() => 0);
    for (const a of answered.values()) of[bandOf(a)]++;
    for (const { found } of drawn) taken[bandOf(found)]++;
    const weighed = drawn.map(({ c, found }) => {
      const band = bandOf(found);
      const squareFeet = (found.number.squareFeet * of[band]) / taken[band];
      return { c, figures: found.item.figures, kept: keptChance(found.item), squareFeet };
    });
    const sweep = (name: string, cases: BarCase[], choose?: 'least-wrong') => {
      const told = cases.filter((c) => c.right !== 'unsure');
      const largest = told.reduce((most, c) => Math.max(most, c.squareFeet), 0);
      o.out(`weighed ${name} ${told.length} largest ${Math.round(largest)}`);
      const { rows, chosen } = sweepBars(told, choose);
      for (const r of rows)
        o.out(
          `${name} bar ${r.bar} let in ${Math.round(r.letIn)} left out ${Math.round(r.leftOut)}`
        );
      o.out(`chosen ${name} bar ${chosen ?? 'none'}`);
      return chosen;
    };
    const keptBar = sweep(
      'kept',
      weighed.map(({ c, kept, squareFeet }) => ({
        chance: kept,
        right: c.counts === 'yes' ? c.side.right : c.counts,
        squareFeet
      }))
    );
    const usesOf = weighed.filter(
      ({ c, kept }) => c.counts === 'yes' && keptBar !== null && atOrAbove(kept, keptBar)
    );
    sweep(
      'use',
      usesOf.map(({ c, figures, squareFeet }) => ({
        chance: figures.use,
        right: c.use.right,
        squareFeet
      })),
      'least-wrong'
    );
    for (const key of unmatched) o.out(`unmatched ${key}`);
    o.out(`unmatched ${unmatched.length}`);
    return unmatched.length > 0 ? 1 : 0;
  } catch (e) {
    if (!(e instanceof CannotRun)) throw e;
    o.err(e.message);
    return 2;
  }
}

const CHECK_USAGE = 'usage: npx tsx reference/cli.ts history area check';
const JOBS_USAGE = 'usage: npx tsx reference/cli.ts history area jobs [--top <n>]';
const MISSING_USAGE = 'usage: npx tsx reference/cli.ts history area missing';
/** The jobs `history area jobs` prints when no `--top` is given. */
const TOP_JOBS = 100;

interface ReportOptions {
  dataDir: string;
  args: string[];
  out: (l: string) => void;
  err: (l: string) => void;
}

function cannot(e: unknown, err: (l: string) => void): number {
  if (!(e instanceof CannotRun)) throw e;
  err(e.message);
  return 2;
}

const partText = (p: PlanPart): string =>
  `${p.thing} ` + (!p.held ? 'not held' : p.stated === null ? 'no size' : `${p.stated} ${p.basis}`);

/** A size read from the row's case: approved, and shown built by no record. */
const approvedText = (a: PlanCheckRow['approved']): string =>
  a === null ? '' : `; approved, not built: ${a.record} of ${a.case}`;

const planLine = (r: PlanCheckRow): string =>
  `${r.year} ${r.name}: report ${r.squareFeet} history ${r.stated ?? '-'}` +
  ` (${r.things.map(partText).join('; ') || '-'}${approvedText(r.approved)}) ` +
  (r.within ? 'within' : r.why === null ? 'off' : 'has a reason') +
  // Also on a row that is within, so that a reason that no longer holds is seen.
  (r.why === null ? '' : `; why: ${r.why}`);

/**
 * `history area check`: the Downtown Plan's office buildings against the history, one line each.
 * Exit 1 while one is neither within a quarter nor has its reason written.
 */
export function areaCheckCommand(o: ReportOptions & { repoRoot: string }): number {
  try {
    if (o.args.length > 0) throw new CannotRun(CHECK_USAGE);
    const rows = downtownPlanCheck(o.repoRoot, o.dataDir);
    for (const r of rows) o.out(planLine(r));
    const within = rows.filter((r) => r.within).length;
    const explained = rows.filter((r) => !r.within && r.why !== null).length;
    const off = rows.length - within - explained;
    // Said in the summary too: it is what is quoted, and an approved size is not one built.
    const approved = rows.filter((r) => r.within && r.approved !== null).length;
    o.out(
      `office buildings ${rows.length} within ${within} (${approved} on an approved size)` +
        ` with a reason ${explained} off ${off}`
    );
    return off > 0 ? 1 : 0;
  } catch (e) {
    return cannot(e, o.err);
  }
}

const feetText = (n: number): string => n.toLocaleString('en-US');

function jobLines(job: LargeJob, place: number, address: string, out: (l: string) => void) {
  out(
    `${place}. ${address || '-'}: changes ` +
      `${job.squareFeet === null ? '-' : `${feetText(job.squareFeet)} sq ft`}, cost ` +
      `${job.cost === null ? '-' : feetText(job.cost)}, ${job.state}, projects ` +
      `${job.projects.join(' ')}, permits ${job.permits.join(' ')}, counted ${job.counted}`
  );
  for (const { permit, changed, stated } of job.areas)
    out(
      `  permit ${permit} changes ${feetText(changed)}: ` +
        stated.map((a) => `${AREA_SIDE_TEXT[a.side]} ${a.use} ${feetText(a.squareFeet)}`).join('; ')
    );
}

/** The jobs of one list, those over several projects first. */
function jobList(jobs: LargeJob[], addresses: Map<string, string>, out: (l: string) => void): void {
  const over = (j: LargeJob): number => Number(j.projects.length > 1);
  [...jobs]
    .sort((a, b) => over(b) - over(a))
    .forEach((j, i) => jobLines(j, i + 1, addresses.get(`permit:${j.counted}`)!, out));
}

/**
 * `history area jobs [--top <n>]`: the largest jobs of floor area and use since 2005, then the
 * costliest that state no size, in each those over several projects first, each with the square
 * feet each of its permits states. The figures of one permit are not to be added up.
 */
export function areaJobsCommand(o: ReportOptions): number {
  try {
    const [flag, value, ...more] = o.args;
    const top = flag === undefined ? TOP_JOBS : Number(value);
    if (
      (flag !== undefined && flag !== '--top') ||
      more.length > 0 ||
      !Number.isInteger(top) ||
      top < 1
    )
      throw new CannotRun(JOBS_USAGE);
    const { largest, unsized, neither, undated } = largestJobs(o.dataDir, top);
    const shown = [...largest, ...unsized];
    const addresses = addressesOf(o.dataDir, new Set(shown.map((j) => `permit:${j.counted}`)));
    o.out('the largest by stated change');
    jobList(largest, addresses, o.out);
    o.out('the costliest that state no size');
    jobList(unsized, addresses, o.out);
    const several = shown.filter((j) => j.projects.length > 1).length;
    o.out(
      `jobs since 2005: ${shown.length + neither}; printed ${largest.length} by stated change` +
        ` and ${unsized.length} that state no size, ${several} of them over several projects;` +
        ` in neither list ${neither}; with no dated event ${undated}`
    );
    return 0;
  } catch (e) {
    return cannot(e, o.err);
  }
}

/** The records listed, those that share a lot together, in the order of the first of each. */
function onOneLot(missing: MissingCompletion[]): MissingCompletion[][] {
  let groups: MissingCompletion[][] = [];
  for (const m of missing) {
    const shares = groups.filter((g) =>
      g.some((other) => other.lots.some((l) => m.lots.includes(l)))
    );
    if (shares.length === 0) groups.push([m]);
    else {
      shares[0].push(...shares.slice(1).flat(), m);
      groups = groups.filter((g) => !shares.slice(1).includes(g));
    }
  }
  return groups.map((g) => [...g].sort((a, b) => (a.thing < b.thing ? -1 : 1)));
}

/** What a line says it rests on, the strongest first. */
const RESTS_ON: [MissingCompletion['why'], string][] = [
  ['office-list-complete', 'office-list-complete'],
  ['on-the-roll', 'on-the-roll'],
  ['office-list-by-case', "on the office list by its project's case alone"]
];

/** A line of records on one lot, or one record alone, and the square feet of its lots. */
function missingLine(line: MissingCompletion[]): {
  text: string;
  feet: number;
  why: MissingCompletion['why'];
} {
  const standing = line.filter((m) => !m.replaced);
  const [why, restsOn, by] = RESTS_ON.flatMap(([w, text]) => {
    const one = (standing.length > 0 ? standing : line).find((m) => m.why === w);
    return one ? [[w, text, one] as const] : [];
  })[0];
  const floors = new Map(line.flatMap((m) => Object.entries(m.floors)));
  const feet = [...floors.values()].reduce((sum, n) => sum + n, 0);
  const names = line.map((m) => `${m.thing} ${m.address || '-'}${m.replaced ? ' (replaced)' : ''}`);
  const open = line.length > 1 && standing.length === line.length;
  const beside = [
    ...new Map(line.flatMap((m) => m.delivered).map((d) => [d.thing, d])).values()
  ].map((d) => `${d.thing}, completed ${d.completed ?? '-'}`);
  return {
    text:
      `${names.join(', ')}: ${restsOn} since ${by.since}, roll ` +
      (feet === 0 ? '-' : `${feet} sq ft`) +
      (open ? `, ${line.length === 2 ? 'both' : 'all'} open` : '') +
      (beside.length > 0 ? `, lot also holds ${beside.join('; ')}` : ''),
    feet,
    why
  };
}

/** How many records and lines, their square feet and the lines with none. */
function missingTotal(lines: MissingCompletion[][]): string {
  const feet = lines.map((line) => missingLine(line).feet);
  return (
    `${lines.flat().length} records on ${lines.length} lines, on the roll ` +
    `${feet.reduce((sum, n) => sum + n, 0)} sq ft, with no roll figure ` +
    `${feet.filter((n) => n === 0).length}`
  );
}

/**
 * `history area missing`: the buildings with work space that stand with no completed day, one
 * line each, and their square feet on the roll, each lot's once. Records listed on one lot share
 * a line, the replaced one marked where the history tells which. Two kinds of line are totalled
 * apart: one that rests on the office list by a case alone, which may be of another building of
 * its project, and one whose lot also holds a delivered building, which it names; a line that is
 * both goes with the first. What could not be judged is counted. Nothing is filled in.
 */
export async function areaMissingCommand(
  o: ReportOptions & { repoRoot: string; rawDir: string }
): Promise<number> {
  try {
    if (o.args.length > 0) throw new CannotRun(MISSING_USAGE);
    const { missing, unjudged } = await missingCompletions(o);
    const lines = onOneLot(missing);
    for (const line of lines) o.out(missingLine(line).text);
    const byCase = lines.filter((line) => missingLine(line).why === 'office-list-by-case');
    const others = lines.filter((line) => !byCase.includes(line));
    const beside = others.filter((line) => line.some((m) => m.delivered.length > 0));
    o.out(`missing ${missingTotal(others.filter((line) => !beside.includes(line)))}`);
    o.out(`apart, on lots with a delivered building: ${missingTotal(beside)}`);
    o.out(`apart, on the office list by a project's case alone: ${missingTotal(byCase)}`);
    o.out(
      `not judged: no dated event ${unjudged.noDay}, no matched lot ${unjudged.noLot},` +
        ` no roll row ${unjudged.noRollRow}, floor with no year built ${unjudged.noYearBuilt};` +
        ` complete office rows that reach no record ${unjudged.rowsWithNoRecord}`
    );
    return 0;
  } catch (e) {
    return cannot(e, o.err);
  }
}
