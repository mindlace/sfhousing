import { CannotRun } from './cannot-run';
import type { LockEntry } from '../../pipeline/lib/lock';
import type { MeasureSpec, SourceSpec } from './catalogue';
import type { SourceClaim } from './claim';
import type { DayRules } from './days';
import type { NAMES_RULE } from './redact-names';
import type { PROSE_CONTACT_RULE } from './redact-prose';

export interface ReadContext {
  source: string;
  /** The lock entry's retrieval day; null for a hand source, which has none. */
  retrievedDay: string | null;
  days: DayRules;
  measure: MeasureSpec;
}
/** What the readers before this one hold, filled by the build as it reads. */
export interface Scope {
  /** Every permit some claim is about, from every reader before whose `scopes` is not false. */
  permits: ReadonlySet<string>;
  /** Every permit some claim of the two permit extracts (EXTRACT_SOURCES) is about. */
  extractPermits: ReadonlySet<string>;
  /** The thing key of every permit, case and building a claim of every reader before is about
   *  (its `scopes` aside). */
  held: ReadonlySet<string>;
  /** citedPermitNumbers of the claims of every reader before (its `scopes` aside). */
  named: ReadonlySet<string>;
}

/** The build's two permit extracts. Here, not in registry.ts, so build.ts reads it without
 *  importing the readers. */
export const EXTRACT_SOURCES = ['datasf-permits-newcon', 'datasf-permits-named'] as const;
export interface ReadInput {
  spec: SourceSpec;
  entry: LockEntry | null;
  rawDir: string;
  repoRoot: string;
  ctx: ReadContext;
  scope: Scope;
}
/** rows: every row read; skipped: rows that made no claim, by reason; notes: other counts the
 *  build prints on the source's line and keeps in the manifest, never an error. */
export interface ReadResult {
  claims: SourceClaim[];
  rows: number;
  skipped: Record<string, number>;
  notes?: Record<string, number>;
}
export interface ReaderEntry {
  id: string;
  /**
   * How the build files the reader's claims: by the year of the row's key (the default), by the
   * year of the claim's subject, or all in one file.
   */
  split?: 'key-year' | 'about-year' | 'none';
  /** false: the reader's claims do not widen Scope.permits (so not the inspections kept). */
  scopes?: boolean;
  /** The reader's descriptions go through this rule too, after `contact/v1`. Every reader that
   *  keeps a description sets it, and `names`. */
  contacts?: typeof PROSE_CONTACT_RULE;
  /** The reader's descriptions then lose the listed names of private persons. */
  names?: typeof NAMES_RULE;
  read(input: ReadInput): Promise<ReadResult>;
}

/** The input's lock entry; a locked source's reader cannot run without one (exit 2). */
export function entryOf(input: ReadInput): LockEntry {
  if (!input.entry) throw new CannotRun(`${input.spec.id}: no lock entry`);
  return input.entry;
}
