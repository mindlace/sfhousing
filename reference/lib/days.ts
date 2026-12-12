import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { Implausible, When } from './claim';
import { CannotRun } from './cannot-run';

/** A day a source is known to use for "no date", kept and marked, never moved. */
export interface Placeholder {
  source: string;
  field: string;
  day: string;
  match: Record<string, string>;
  reason: string;
  evidence: string;
}
export interface DayRules {
  version: number;
  earliest: string;
  placeholders: Placeholder[];
}

export const DAY_RULES_PATH = 'reference/rules/days.json';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

const dayRulesSchema = z.strictObject({
  version: z.number().int().positive(),
  earliest: z.string().regex(DAY),
  placeholders: z.array(
    z.strictObject({
      source: z.string().min(1),
      field: z.string().min(1),
      day: z.string().regex(DAY),
      match: z.record(z.string(), z.string()),
      reason: z.string().min(1),
      evidence: z.string().min(1)
    })
  )
});

/** Read the committed day rules; any problem throws `CannotRun` naming the file. */
export function readDayRules(repoRoot: string): DayRules {
  const path = join(repoRoot, DAY_RULES_PATH);
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (e) {
    throw new CannotRun(`${DAY_RULES_PATH}: cannot read (${(e as Error).message})`);
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    throw new CannotRun(`${DAY_RULES_PATH}: not JSON (${(e as Error).message})`);
  }
  const parsed = dayRulesSchema.safeParse(json);
  if (!parsed.success) throw new CannotRun(`${DAY_RULES_PATH}: ${parsed.error.message}`);
  return parsed.data;
}

export interface DayRead {
  when: When | null;
  rawWhen: string;
  implausible: Implausible | null;
}
export interface DayContext {
  source: string;
  field: string;
  row: Record<string, unknown>;
  /** null: the source has no retrieval day (a hand source), so no day is after it. */
  retrievedDay: string | null;
}

const DAY_TEXT = /^(\d{4})-(\d{2})-(\d{2})(T[\d:.]+Z?)?$/;

function isRealDay(y: number, m: number, d: number): boolean {
  const t = new Date(0);
  // setUTCFullYear keeps years 0..99 as written; Date.UTC would map them to 1900..1999.
  t.setUTCFullYear(y, m - 1, d);
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

const cell = (v: unknown): string =>
  typeof v === 'string' ? v.trim() : v == null ? '' : String(v);

/**
 * Read one date column. `null` when the column is absent, not text or empty: no claim is made.
 * A day that cannot be read has `when: null`; one that cannot be right is kept and marked.
 */
export function readDay(raw: unknown, ctx: DayContext, rules: DayRules): DayRead | null {
  if (typeof raw !== 'string' || raw.trim() === '') return null;
  const text = raw.trim();
  const rule = (name: string) => `days/v${rules.version}/${name}`;
  const m = DAY_TEXT.exec(text);
  if (!m || !isRealDay(Number(m[1]), Number(m[2]), Number(m[3]))) {
    return {
      when: null,
      rawWhen: raw,
      implausible: { rule: rule('unparseable'), reason: `not a calendar day: ${text}` }
    };
  }
  const day = `${m[1]}-${m[2]}-${m[3]}`;
  let implausible: Implausible | null = null;
  const placeholder = rules.placeholders.find(
    (p) =>
      p.source === ctx.source &&
      p.field === ctx.field &&
      p.day === day &&
      Object.entries(p.match).every(([col, want]) => cell(ctx.row[col]) === want)
  );
  if (placeholder) implausible = { rule: rule('placeholder'), reason: placeholder.reason };
  else if (day < rules.earliest)
    implausible = { rule: rule('before-earliest'), reason: `before ${rules.earliest}` };
  else if (ctx.retrievedDay !== null && day > ctx.retrievedDay)
    implausible = { rule: rule('after-retrieved'), reason: `after ${ctx.retrievedDay}` };
  return { when: { day }, rawWhen: raw, implausible };
}
