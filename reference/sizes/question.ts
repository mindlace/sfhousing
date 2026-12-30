/**
 * What the questions of the sizes share: a request, its answer in the committed form, and where
 * the answers are kept, reference/data/sizes-answers/<name>/.
 */
import { join } from 'node:path';
import type { DerivedItem, Subject } from '../lib/claim';
import type { JevAnswer } from '../group/jev';
import type { Question } from '../group/questions';
import {
  judgmentHash,
  readAnswerFolder,
  writeAnswerFolder,
  type AskJob
} from '../history/answer-folder';
import type { BarCase } from '../history/bars';
import { readSizesTable, type SizesTable } from './rules';

export type QuestionName = 'case' | 'floor' | 'figures' | 'rooms' | 'whole';

/** One request, of a thing or of a pair of them; `thing` names it in the hand-read set too. */
export interface SizesJob extends AskJob {
  /** What the answer is filed under, and the second of a pair. */
  about: Subject;
  with: Subject | null;
  /** The claims the answer rests on: one of each record is enough to find it. */
  from: string[];
}

/** A list to draw hand readings from, before there is any answer. */
export interface Draw<J> {
  name: string;
  take: number;
  /** What it draws from: requests by `thing`, or one question of one, `<thing>#<question>`. */
  ids: (wanted: J[]) => string[];
}

/** How one bar of the rule file is set from the hand-read cases. */
export interface BarRule<J> {
  /** Its name among the table's `bars`. */
  name: string;
  /** The question of the table it is a bar of. */
  question: string;
  /** The requests it decides for, or of each the questions by name; all when absent. */
  over?: (job: J, asked: string) => boolean;
  /** Answers it does not decide, by the option answered: no case of it, and no part of one. */
  leaves?: (option: string | null) => boolean;
  /** `squareFeet` of a case is its weight. `rows` are printed as they are. */
  choose: (cases: BarCase[]) => { rows: string[]; chosen: number | null };
}

/** One of the questions, as the commands `sizes <name> ask` and `known` run it. */
export interface SizesQuestion<J extends SizesJob = SizesJob> {
  name: QuestionName;
  table: Parameters<typeof readSizesTable>[1];
  wanted: (dataDir: string, table: SizesTable) => J[];
  /** What a dry run says of the requests, beside their count. */
  counts: (wanted: J[]) => string;
  draws: Draw<J>[];
  bars: BarRule<J>[];
  /** The square feet a request stands for, or one question of it by name; 1 when absent. */
  weight?: (job: J, asked: string) => number;
}

/** A request of `state` under the table's guide, with the hash its answer is filed by. */
export function sizesJob(o: {
  thing: string;
  about: Subject;
  with?: Subject;
  from: string[];
  state: object;
  /** The table's questions, or one for each part of the state, `<question>_<number>`. */
  questions: Record<string, Question>;
  table: SizesTable;
}): SizesJob {
  const state = { guide: o.table.guide, ...o.state };
  return {
    thing: o.thing,
    about: o.about,
    with: o.with ?? null,
    from: o.from,
    hash: judgmentHash(o.table, state, o.questions),
    request: { model: o.table.model, state, questions: o.questions }
  };
}

/** The table's question behind a request's: `relation` of `relation_1_2`. */
export const questionOf = (asked: string): string => asked.replace(/(?:_\d+)+$/, '');

/**
 * One item a request. A yes or no is `figures.<question>`, its chance. Of a choice
 * `figures['<question>.<option>']` is each option's chance and `values.<question>` the likeliest.
 */
export function sizesItem(
  name: QuestionName,
  job: SizesJob,
  answers: Record<string, JevAnswer>,
  table: SizesTable,
  today: string,
  long: boolean
): DerivedItem {
  const figures: Record<string, number> = {};
  const values: Record<string, string> = {};
  for (const [asked, a] of Object.entries(answers)) {
    if (a.type === 'noul') figures[asked] = a.noul;
    else if (a.type === 'choice') {
      values[asked] = a.choice;
      for (const [option, chance] of Object.entries(a.probabilities))
        figures[`${asked}.${option}`] = chance;
    } else throw new Error(`sizesItem: ${asked} is a ${a.type}, which no question here is`);
  }
  return {
    id: `sizes-${name}#${job.thing}`,
    origin: 'derived',
    about: job.about,
    event: 'judgment',
    when: { day: today },
    rawWhen: null,
    implausible: null,
    figures,
    values: {
      ...values,
      state: job.hash,
      model: table.model,
      version: String(table.version),
      ...(long ? { long: 'true' } : {})
    },
    link: job.with,
    rule: { id: `sizes/${name}`, version: table.version },
    from: job.from
  };
}

/** What a request's question was answered: the option of a choice, and its chance. */
export function answerOf(
  item: DerivedItem,
  asked: string
): { chance: number; option: string | null } {
  const option = item.values[asked] ?? null;
  return { chance: item.figures[option === null ? asked : `${asked}.${option}`], option };
}

const dirOf = (dataDir: string, name: QuestionName): string => join(dataDir, 'sizes-answers', name);

/** The stored answers by a request's hash; empty while there are none. */
export function readSizesAnswers(dataDir: string, name: QuestionName): Map<string, DerivedItem> {
  return new Map(readAnswerFolder(dirOf(dataDir, name)).map((i) => [i.values.state, i]));
}
/**
 * How many requests have no current answer: never asked, or asked when the records or the question
 * were other than they are. A step that reads the answers takes such a request as not answered.
 */
export function unanswered<J extends SizesJob>(
  q: SizesQuestion<J>,
  at: { repoRoot: string; dataDir: string }
): number {
  const answers = readSizesAnswers(at.dataDir, q.name);
  const wanted = q.wanted(at.dataDir, readSizesTable(at.repoRoot, q.table));
  return wanted.filter((w) => !answers.has(w.hash)).length;
}
export function writeSizesAnswers(dataDir: string, name: QuestionName, items: DerivedItem[]): void {
  writeAnswerFolder(dirOf(dataDir, name), items);
}
