import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { CannotRun } from '../lib/cannot-run';
import type { PairState } from './state';

export const QUESTIONS_PATH = 'reference/rules/questions.json';

export type Question =
  | { type: 'noul'; instructions: string }
  | { type: 'choice'; instructions: string; criteria: Record<string, string> }
  | { type: 'score'; instructions: string; criteria: string[] };
export interface Questions {
  /** The pair questions' version: a pair judgment's hash takes it. */
  version: number;
  model: string;
  /** The `supports` question's own version: a finding's check takes it. */
  supportsVersion: number;
  questions: Record<string, Question>;
}

export const RELATIONS = ['same', 'part', 'resumed', 'replaced', 'unrelated'] as const;
export type Relation = (typeof RELATIONS)[number];
/** The pair questions the policy reads, and the one a finding's check asks. */
export const PAIR_QUESTIONS = [
  'relation',
  'records_say',
  'same_work',
  'takes_place',
  'same_building',
  'earlier_built',
  'earlier_stopped'
] as const;
export const SUPPORT_QUESTION = 'supports';

const TYPES: Record<string, Question['type']> = {
  relation: 'choice',
  records_say: 'noul',
  same_work: 'noul',
  takes_place: 'noul',
  same_building: 'score',
  earlier_built: 'noul',
  earlier_stopped: 'noul',
  [SUPPORT_QUESTION]: 'noul'
};

const text = z.string().min(1);
const questionSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('noul'), instructions: text }),
  z.strictObject({
    type: z.literal('choice'),
    instructions: text,
    criteria: z
      .record(z.string().min(1), text)
      .refine((c) => Object.keys(c).length >= 1 && Object.keys(c).length <= 255, {
        message: 'a choice has 1 to 255 options'
      })
  }),
  z.strictObject({
    type: z.literal('score'),
    instructions: text,
    criteria: z
      .array(text)
      .min(2, 'a score has 2 to 10 levels')
      .max(10, 'a score has 2 to 10 levels')
  })
]);
const fileSchema = z.strictObject({
  version: z.number().int().positive(),
  model: z.string().regex(/^jev-\d+\.\d+\.\d+$/, 'must be a pinned model such as jev-1.14.0'),
  supportsVersion: z.number().int().positive(),
  questions: z.record(z.string().min(1), questionSchema)
});

function fail(problems: string[]): never {
  throw new CannotRun(`${QUESTIONS_PATH}: ${problems.join('; ')}`);
}

/** Read the committed questions; any problem throws `CannotRun` naming file and field. */
export function readQuestions(repoRoot: string): Questions {
  const path = join(repoRoot, QUESTIONS_PATH);
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (e) {
    throw new CannotRun(`${QUESTIONS_PATH}: cannot read (${(e as Error).message})`);
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (e) {
    throw new CannotRun(`${QUESTIONS_PATH}: not JSON (${(e as Error).message})`);
  }
  const parsed = fileSchema.safeParse(json);
  if (!parsed.success)
    fail(parsed.error.issues.map((i) => `${i.path.join('.') || '(file)'}: ${i.message}`));
  const q = parsed.data as Questions;
  const problems: string[] = [];
  for (const [name, type] of Object.entries(TYPES)) {
    const got = q.questions[name];
    if (!got) problems.push(`questions.${name}: missing`);
    else if (got.type !== type) problems.push(`questions.${name}: must be a ${type}`);
  }
  const relation = q.questions.relation;
  if (relation?.type === 'choice') {
    const names = Object.keys(relation.criteria).sort().join(',');
    if (names !== [...RELATIONS].sort().join(','))
      problems.push(`questions.relation.criteria: must be exactly ${RELATIONS.join(', ')}`);
  }
  const building = q.questions.same_building;
  if (building?.type === 'score' && building.criteria.length !== 3)
    problems.push('questions.same_building.criteria: must have exactly three levels');
  if (problems.length > 0) fail(problems);
  return q;
}

export interface JevRequest {
  model: string;
  state: unknown;
  questions: Record<string, Question>;
}

/** The request for a pair: the pair questions only, in the file's wording. */
export function pairRequest(state: PairState, q: Questions): JevRequest {
  const questions: Record<string, Question> = {};
  for (const name of PAIR_QUESTIONS) questions[name] = q.questions[name];
  return { model: q.model, state, questions };
}
