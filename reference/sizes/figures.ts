/** Which figures of a permit, or of the permits of a job, measure one floor, and what each is of. */
import { parseAreaFigure, type AreaSide, type FloorUse } from '../lib/uses';
import type { Question } from '../group/questions';
import { thingKey } from '../group/things';
import { areaNumbers } from '../history/area-words';
import { atOrAbove } from '../history/new-structure';
import type { ThingSummary } from '../history/summary';
import { wholeJobs } from '../history/whole-jobs';
import { readHistory, readRecords } from './inputs';
import { swept } from './known';
import { permitView, type Records } from './permit-view';
import {
  answerOf,
  readSizesAnswers,
  sizesJob,
  type SizesJob,
  type SizesQuestion
} from './question';
import type { SizesTable } from './rules';

/** One figure of the history; `permit` is the key of the thing that states it. */
export interface Stated {
  id: string;
  permit: string;
  side: AreaSide;
  use: FloorUse;
  squareFeet: number;
  origin: 'planning' | 'words' | 'list';
}
/** `part-of`: one of the two is a part of the other, the smaller of the larger. */
export type Relation = 'same' | 'part-of' | 'apart';
export interface Role {
  side: AreaSide;
  /** Of converted floor, what it was used for before; null where that is not known. */
  before: FloorUse | 'parking' | null;
}

const PLANNING_COLUMNS = 'datasf-planning-floor-area#';
const claimedOf = (f: ThingSummary['figures'][number]): { claim: string; answer?: string }[] =>
  JSON.parse(f.values.claimed ?? '[]');

/** The figures of area a thing states, its parking among them. */
export function areaFigures(
  s: ThingSummary
): (Omit<Stated, 'use'> & { use: FloorUse | 'parking' })[] {
  return s.figures.flatMap((f) => {
    const area = parseAreaFigure(f.values.figure);
    if (!area) return [];
    const claimed = claimedOf(f);
    const origin = claimed.some((c) => c.claim.startsWith(PLANNING_COLUMNS))
      ? 'planning'
      : claimed.every((c) => c.answer !== undefined)
        ? 'words'
        : 'list';
    const permit = thingKey(s.thing.about);
    const { value: squareFeet } = f.figures;
    return [{ id: f.id, permit, side: area.side, use: area.use, squareFeet, origin }];
  });
}

/** The figures of floor area a thing states, parking left out. */
export const statedFigures = (s: ThingSummary): Stated[] =>
  areaFigures(s).filter((f): f is Stated => f.use !== 'parking');

export interface FiguresJob extends SizesJob {
  /** In the order the questions number them, from 1. */
  figures: Stated[];
}

/** A figure as a request shows it: how the history read it is not shown. */
interface Shown {
  written: string;
  permit: string;
  /** The words around a number that its description writes more than once. */
  in_words?: string;
  /** The list that gives it. */
  source?: string;
}

/** The number a figure was read from, as its description writes it; else as its list gives it. */
function shownOf(f: Stated, s: ThingSummary, { things }: Records): Shown {
  const claimed = claimedOf(s.figures.find((x) => x.id === f.id)!);
  const permit = s.thing.about.id;
  const answer = f.origin === 'words' ? claimed[0]?.answer : undefined;
  if (answer === undefined) {
    const written = `${f.squareFeet.toLocaleString('en-US')} square feet`;
    const listed = claimed.find((c) => c.answer === undefined) ?? claimed[0];
    return { written, permit, source: listed.claim.split('#')[0] };
  }
  const index = Number(answer.slice(answer.lastIndexOf('#') + 1));
  const number = areaNumbers(things.get(f.permit)!).find((n) => n.index === index);
  if (!number) throw new Error(`${f.id}: no number ${index} in its descriptions`);
  return { written: number.text, permit, ...(number.words ? { in_words: number.words } : {}) };
}

/** The question with each `{name}` of `names` filled, in its options too. */
function filled(
  question: SizesTable['questions'][string],
  names: Record<string, string>
): Question {
  const fill = (text: string): string =>
    text.replace(/\{(\w+)\}/g, (whole, name: string) => names[name] ?? whole);
  if (question.type !== 'choice') throw new Error('the questions about figures are choices');
  const criteria = Object.entries(question.criteria).map(([option, text]) => [option, fill(text)]);
  return {
    type: 'choice',
    instructions: fill(question.instructions),
    criteria: Object.fromEntries(criteria)
  };
}

const nameOf = (n: number): string => `figure_${n}`;

/**
 * `relation_<n>_<m>` of each two, `role_<n>` and `use_before_<n>` of each: what is asked of a figure
 * does not say how the history read it. `quoted` names the figures.
 */
function questionsOf(quoted: string[], table: SizesTable): Record<string, Question> {
  const { relation, role, use_before } = table.questions;
  const out: Record<string, Question> = {};
  quoted.forEach((first, i) => {
    for (let j = i + 1; j < quoted.length; j++)
      out[`relation_${i + 1}_${j + 1}`] = filled(relation, { first, second: quoted[j] });
  });
  quoted.forEach((figure, i) => (out[`role_${i + 1}`] = filled(role, { figure })));
  quoted.forEach((figure, i) => (out[`use_before_${i + 1}`] = filled(use_before, { figure })));
  return out;
}

/** Every set of figures is tried, two to the power of their number; a request has had 5 at most. */
const MOST_ADDED = 12;
/**
 * Each set of two figures or more that adds up to another, as a sum: code adds, Jev does not. None
 * over `MOST_ADDED` figures.
 */
export function sumsAmong(figures: Stated[], quoted: string[]): string[] {
  const out: string[] = [];
  if (figures.length > MOST_ADDED) return out;
  figures.forEach((whole, w) => {
    const others = figures.flatMap((f, i) =>
      i !== w && f.squareFeet < whole.squareFeet ? [{ size: f.squareFeet, name: quoted[i] }] : []
    );
    for (let set = 1; set < 2 ** others.length; set++) {
      const parts = others.filter((_, i) => (set >> i) & 1);
      const sum = parts.reduce((n, p) => n + p.size, 0);
      if (parts.length > 1 && Math.abs(sum - whole.squareFeet) < 0.01)
        out.push(`${parts.map((p) => p.name).join(' + ')} = ${quoted[w]}`);
    }
  });
  return out;
}

/** Whether a figure is asked about where it stands alone. */
const isAsked = (f: Stated): boolean => f.side === 'added' || f.side === 'converted';
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * One request a job of floor area and use, and one a permit that is in no job, where it states two
 * figures or more, or one alone of added or converted floor: a finished size read as either shows
 * nowhere else. A job is named by its counted permit.
 */
function wantedOf(dataDir: string, table: SizesTable): FiguresJob[] {
  const { things, projects } = readHistory(dataDir);
  const groups = wholeJobs(projects, things).map(({ counted, permits }) => ({
    thing: `permit:${counted}`,
    members: permits.map((id) => `permit:${id}`)
  }));
  const inJob = new Set(groups.flatMap((g) => g.members));
  for (const [key, s] of things)
    if (!inJob.has(key) && s.thing.values.kind !== 'planning-case')
      groups.push({ thing: key, members: [key] });

  const asked = groups
    .map((g) => ({ ...g, figures: g.members.flatMap((key) => statedFigures(things.get(key)!)) }))
    .filter(({ figures: f }) => f.length > 1 || f.some(isAsked))
    .sort((a, b) => cmp(a.thing, b.thing));
  const records = readRecords(dataDir);
  return asked.map(({ thing, figures }) => {
    const shown = figures.map((f) => shownOf(f, things.get(f.permit)!, records));
    const quoted = shown.map((s, i) => `\`${s.written}\` (\`figures.${nameOf(i + 1)}\`)`);
    const sums = sumsAmong(figures, quoted);
    const permits = [...new Set(figures.map((f) => f.permit))];
    const job = sizesJob({
      thing,
      about: things.get(thing)!.thing.about,
      from: permits.map((key) => records.index.things.get(key)!.firstClaim),
      state: {
        permits: permits.map((key) => permitView(records, key)),
        figures: Object.fromEntries(shown.map((s, i) => [nameOf(i + 1), s])),
        ...(sums.length > 0 ? { adds_up: sums } : {})
      },
      questions: questionsOf(quoted, table),
      table
    });
    return { ...job, figures };
  });
}

/** What was answered of a figure's request, by the figure's id: `null` where under the bar. */
function answersOf(dataDir: string, table: SizesTable) {
  const answers = readSizesAnswers(dataDir, 'figures');
  // With no answer there is nothing to look up, and the evidence is slow to read.
  const wanted = answers.size > 0 ? wantedOf(dataDir, table) : [];
  const places = new Map<string, { hash: string; n: number }>();
  for (const { hash, figures } of wanted)
    if (answers.has(hash)) figures.forEach((f, i) => places.set(f.id, { hash, n: i + 1 }));
  /** The option chosen, where its chance passes the question's bar. */
  const said = (hash: string, question: string, numbers: string): string | null => {
    const { chance, option } = answerOf(answers.get(hash)!, `${question}_${numbers}`);
    const bar = table.bars[question];
    return bar !== null && atOrAbove(chance, bar) ? option : null;
  };
  return { places, said };
}

/**
 * How two figures stand to each other; null under the bar, with no answer, for two that no request
 * holds, and where the larger is called a part of the smaller.
 */
export function relationOf(
  dataDir: string,
  table: SizesTable
): (a: Stated, b: Stated) => Relation | null {
  const { places, said } = answersOf(dataDir, table);
  return (a, b) => {
    const [x, y] = [places.get(a.id), places.get(b.id)];
    if (!x || !y || x.hash !== y.hash || x.n === y.n) return null;
    const [first, second] = x.n < y.n ? [a, b] : [b, a];
    const option = said(x.hash, 'relation', `${Math.min(x.n, y.n)}_${Math.max(x.n, y.n)}`);
    if (option === 'same' || option === 'apart') return option;
    const [part, whole] = option === 'first_in_second' ? [first, second] : [second, first];
    return option !== null && part.squareFeet <= whole.squareFeet ? 'part-of' : null;
  };
}

const SIDE_OF: Record<string, AreaSide> = {
  added: 'added',
  removed: 'removed',
  converted: 'converted',
  whole_after: 'after',
  whole_before: 'before'
};

/** What a figure is of, where the question finds it differs from its side in the history. */
export function roleOf(dataDir: string, table: SizesTable): (f: Stated) => Role {
  const { places, said } = answersOf(dataDir, table);
  return (f) => {
    const place = places.get(f.id);
    const role = place ? said(place.hash, 'role', String(place.n)) : null;
    let side = role === null ? f.side : SIDE_OF[role];
    // A list says which use the floor left; the question has one name for both sides of a change.
    if (side === 'converted' && f.side === 'converted-from') side = f.side;
    if (side === 'converted-from') return { side, before: f.use };
    if (!place || side !== 'converted') return { side, before: null };
    const use = said(place.hash, 'use_before', String(place.n));
    const isUse = use !== null && use !== 'not_said' && use !== 'new';
    return { side, before: isUse ? (use as FloorUse | 'parking') : null };
  };
}

const ORIGINS: Stated['origin'][] = ['planning', 'list', 'words'];
const NEAR = 0.02;
const isEqual = (a: Stated, b: Stated): boolean =>
  Math.abs(a.squareFeet - b.squareFeet) <= NEAR * Math.max(a.squareFeet, b.squareFeet);

/** Two uses of one side in Planning's columns, or in one list: each is floor of its own. */
const isByUse = (a: Stated, b: Stated): boolean =>
  a.origin === b.origin && a.origin !== 'words' && a.side === b.side && a.use !== b.use;

/**
 * Two known uses of one side in words: apart where no answer says how they stand. A size of unknown
 * use may be the whole of the other.
 */
const isTwoUses = (a: Stated, b: Stated): boolean =>
  [a, b].every((f) => f.origin === 'words' && f.use !== 'unknown') &&
  a.side === b.side &&
  a.use !== b.use;

/** Every figure of one floor. */
type Floor = Stated[];
const byStanding = (a: Stated, b: Stated): number =>
  ORIGINS.indexOf(a.origin) - ORIGINS.indexOf(b.origin) || b.squareFeet - a.squareFeet;
const largestOf = (floor: Floor): number => Math.max(...floor.map((f) => f.squareFeet));

/**
 * The figures of one floor, once, of figures of one side of the work; `converted` and
 * `converted-from`, one floor by its two uses, go in together. The caller first sets each `side` to
 * what `roleOf` gives, since two uses are told apart on one side alone. Of those that are the same
 * floor the first by origin (planning, list, words) stands for it, of one origin the largest, and
 * no part whose whole is there counts, even where the whole is itself left out.
 *
 * Two that no answer settles are the same floor when equal within 2%. Else two known uses in words
 * are apart, and of any other two the larger alone counts; that doubt is held only against a figure
 * that counts.
 */
export function onceEach(
  figures: Stated[],
  relation: (a: Stated, b: Stated) => Relation | null
): Stated[] {
  const settled = (a: Stated, b: Stated): Relation | null =>
    isByUse(a, b) ? 'apart' : relation(a, b);
  const are = (said: Relation, a: Floor, b: Floor): boolean =>
    a.some((x) => b.some((y) => settled(x, y) === said));

  const floors: Floor[] = [];
  for (const f of figures) {
    const same = floors.filter((floor) => are('same', floor, [f]));
    for (const floor of same) floors.splice(floors.indexOf(floor), 1);
    floors.push([...same.flat(), f]);
  }
  // From the largest down: a floor is left out only for a larger one, so one always stays.
  floors.sort((a, b) => largestOf(b) - largestOf(a));
  const wholes = floors.filter((f, i) => !floors.slice(0, i).some((w) => are('part-of', w, f)));

  const counted: Floor[] = [];
  for (const floor of wholes) {
    const open = counted.filter((c) => !are('apart', c, floor));
    const equal = open.find((c) => c.some((x) => floor.some((y) => isEqual(x, y))));
    if (equal) equal.push(...floor);
    else if (open.every((c) => c.every((x) => floor.every((y) => isTwoUses(x, y)))))
      counted.push([...floor]);
  }
  const stand = new Set(counted.map((floor) => [...floor].sort(byStanding)[0]));
  return figures.filter((f) => stand.has(f));
}

/** The requests of one kind; each is of one. */
const ofKind =
  (kind: 'several' | 'added' | 'converted') =>
  (wanted: FiguresJob[]): string[] =>
    wanted
      .filter(({ figures: f }) => (f.length > 1 ? 'several' : f[0].side) === kind)
      .map((w) => w.thing);

/** The figures a question asks of: two of `relation_<n>_<m>`, else one. */
const askedOf = ({ figures }: FiguresJob, asked: string): Stated[] =>
  /(?:_\d+)+$/
    .exec(asked)![0]
    .slice(1)
    .split('_')
    .map((n) => figures[Number(n) - 1]);

export const FIGURES: SizesQuestion<FiguresJob> = {
  name: 'figures',
  table: 'figures',
  wanted: wantedOf,
  counts: (wanted) =>
    `with two or more figures ${ofKind('several')(wanted).length}` +
    ` one converted ${ofKind('converted')(wanted).length}` +
    ` one added ${ofKind('added')(wanted).length}` +
    ` figures ${wanted.reduce((n, w) => n + w.figures.length, 0)}`,
  draws: [
    { name: 'two or more figures', take: 100, ids: ofKind('several') },
    { name: 'one converted figure', take: 50, ids: ofKind('converted') },
    { name: 'one added figure', take: 50, ids: ofKind('added') }
  ],
  bars: [
    { name: 'relation', question: 'relation', choose: swept('least-wrong') },
    { name: 'role', question: 'role', choose: swept('least-wrong') },
    {
      name: 'use_before',
      question: 'use_before',
      // Read of converted floor alone; of what is added the answer is `new` and decides nothing.
      over: (job, asked) => askedOf(job, asked)[0].side === 'converted',
      // Neither names a use, so the use before is not known at any bar.
      leaves: (option) => option === 'not_said' || option === 'new',
      choose: swept('least-wrong')
    }
  ],
  weight: (job, asked) => Math.min(...askedOf(job, asked).map((f) => f.squareFeet))
};
