import { CannotRun } from './cannot-run';
import type { LockEntry } from '../../pipeline/lib/lock';
import type { MeasureSpec, SourceSpec } from './catalogue';
import type { SourceClaim } from './claim';
import type { DayRules } from './days';

export interface ReadContext {
  source: string;
  retrievedDay: string;
  days: DayRules;
  measure: MeasureSpec;
}
export interface Scope {
  permits: ReadonlySet<string>;
}
export interface ReadInput {
  spec: SourceSpec;
  entry: LockEntry | null;
  rawDir: string;
  repoRoot: string;
  ctx: ReadContext;
  scope: Scope;
}
/** rows: every row read; skipped: rows that made no claim, by reason. */
export interface ReadResult {
  claims: SourceClaim[];
  rows: number;
  skipped: Record<string, number>;
}
export interface ReaderEntry {
  id: string;
  read(input: ReadInput): Promise<ReadResult>;
}

/** The input's lock entry; a locked source's reader cannot run without one (exit 2). */
export function entryOf(input: ReadInput): LockEntry {
  if (!input.entry) throw new CannotRun(`${input.spec.id}: no lock entry`);
  return input.entry;
}
