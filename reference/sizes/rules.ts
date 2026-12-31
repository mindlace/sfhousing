/** The questions of the sizes and their bars: reference/rules/sizes-<name>.json. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { Question } from '../group/questions';
import { CannotRun } from '../lib/cannot-run';

/** A question as the rule files write it: a yes-or-no one may say what yes and no mean. */
export type TableQuestion =
  | Exclude<Question, { type: 'noul' }>
  | { type: 'noul'; instructions: string; criteria?: { true?: string; false: string } };

export interface SizesTable {
  version: number;
  model: 'jev-1.14.0';
  guide: string;
  questions: Record<string, TableQuestion>;
  bars: Record<string, number | null>;
}

const text = z.string().min(1);
const questionSchema: z.ZodType<TableQuestion> = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('noul'),
    instructions: text,
    /** What no means, and yes where the question alone does not say. */
    criteria: z.strictObject({ true: text.optional(), false: text }).optional()
  }),
  z.strictObject({
    type: z.literal('choice'),
    instructions: text,
    criteria: z.record(text, text).refine((c) => {
      const n = Object.keys(c).length;
      return n >= 1 && n <= 255;
    }, 'a choice has 1 to 255 options')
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
const tableSchema: z.ZodType<SizesTable> = z.strictObject({
  version: z.number().int().positive(),
  model: z.literal('jev-1.14.0'),
  guide: text,
  questions: z.record(text, questionSchema),
  bars: z.record(text, z.number().min(0).max(1).nullable())
});

export function readSizesTable(
  repoRoot: string,
  name: 'case-of-work' | 'same-floor' | 'figures' | 'rooms' | 'whole-building'
): SizesTable {
  const path = `reference/rules/sizes-${name}.json`;
  let raw: string;
  try {
    raw = readFileSync(join(repoRoot, path), 'utf8');
  } catch (e) {
    throw new CannotRun(`${path}: cannot read (${(e as Error).message})`);
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (e) {
    throw new CannotRun(`${path}: not JSON (${(e as Error).message})`);
  }
  const parsed = tableSchema.safeParse(json);
  if (!parsed.success) {
    const problems = parsed.error.issues.map(
      (i) => `${i.path.join('.') || '(file)'}: ${i.message}`
    );
    throw new CannotRun(`${path}: ${problems.join('; ')}`);
  }
  return parsed.data;
}
