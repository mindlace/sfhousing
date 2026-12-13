import { CannotRun } from './cannot-run';
import type { LockEntry } from '../../pipeline/lib/lock';
import type { MeasureSpec, SourceSpec } from './catalogue';
import type { SourceClaim } from './claim';
import type { DayRules } from './days';

export interface ReadContext {
  source: string;
  /** The lock entry's retrieval day; null for a hand source, which has none. */
  retrievedDay: string | null;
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
  /**
   * How the build files the reader's claims: by the year of the row's key (the default), by the
   * year of the claim's subject, or all in one file.
   */
  split?: 'key-year' | 'about-year' | 'none';
  read(input: ReadInput): Promise<ReadResult>;
}

/** The input's lock entry; a locked source's reader cannot run without one (exit 2). */
export function entryOf(input: ReadInput): LockEntry {
  if (!input.entry) throw new CannotRun(`${input.spec.id}: no lock entry`);
  return input.entry;
}
