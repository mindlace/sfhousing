import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { canonicalJson, type LockEntry } from '../../pipeline/lib/lock';
import type { Inputs } from './build';
import { CannotRun } from './cannot-run';
import { CATALOGUE_PATH, type Catalogue, type SourceSpec } from './catalogue';
import { DAY_RULES_PATH } from './days';
import { closure } from './imports';
import { PRIVATE_NAMES_PATH } from './redact-names';

export interface FileHash {
  path: string;
  sha256: string;
}

const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Each path once, sorted, with the sha256 of its bytes; CannotRun on a missing file. */
export function hashFiles(repoRoot: string, paths: string[]): FileHash[] {
  return [...new Set(paths)].sort(cmp).map((path) => {
    const full = join(repoRoot, path);
    if (!existsSync(full)) throw new CannotRun(`${path}: missing (a file a key covers)`);
    return { path, sha256: sha256(readFileSync(full)) };
  });
}

/** First 16 hex of sha256(canonicalJson(inputs)). */
export function keyOf(inputs: unknown): string {
  return sha256(Buffer.from(canonicalJson(inputs))).slice(0, 16);
}

/** The day a source was retrieved, as a reader is given it; null for a source with no entry. */
export function retrievedDayOf(entry: LockEntry | null): string | null {
  return entry ? entry.retrievedAt.slice(0, 10) : null;
}

/** The files whose imports make up the evidence step: the build and its readers. */
export const EVIDENCE_ENTRIES = ['reference/lib/build.ts', 'reference/lib/registry.ts'];

export interface EvidenceInputs {
  step: 'evidence';
  form: 2;
  /**
   * Each source's locked sha256s and the day it was retrieved (a reader marks a day after it),
   * sorted by id; a source with no lock entry (a hand source) has no files and no day.
   */
  sources: { id: string; files: string[]; retrievedDay: string | null }[];
  files: FileHash[];
}

/**
 * A hand source's files, repo-relative: [path] for a file; for a path ending in '/', every *.json
 * directly under it, sorted; [] when that directory is absent. CannotRun for a missing file.
 */
export function handFiles(repoRoot: string, spec: SourceSpec): string[] {
  const path = spec.path;
  if (!path) return [];
  const full = join(repoRoot, path);
  if (path.endsWith('/')) {
    if (!existsSync(full) || !statSync(full).isDirectory()) return [];
    return readdirSync(full)
      .filter((n) => n.endsWith('.json'))
      .sort(cmp)
      .map((n) => `${path}${n}`);
  }
  if (!existsSync(full)) throw new CannotRun(`${path}: missing`);
  return [path];
}

/** closure(EVIDENCE_ENTRIES), reference/sources.json, reference/rules/days.json, each hand source's
 *  files and the list of private names. */
export function evidenceFiles(repoRoot: string, catalogue: Catalogue): string[] {
  const hand = catalogue.sources.flatMap((s) => (s.held === 'hand' ? handFiles(repoRoot, s) : []));
  const names = existsSync(join(repoRoot, PRIVATE_NAMES_PATH)) ? [PRIVATE_NAMES_PATH] : [];
  return [
    ...new Set([
      ...closure(repoRoot, EVIDENCE_ENTRIES),
      CATALOGUE_PATH,
      DAY_RULES_PATH,
      ...hand,
      ...names
    ])
  ].sort(cmp);
}

/** Every catalogue source but those with `feeds` set. */
export function evidenceInputs(repoRoot: string, inputs: Inputs): EvidenceInputs {
  const sources = inputs.catalogue.sources
    .filter((s) => s.feeds === undefined)
    .map((spec) => {
      const lock = spec.held === 'build' ? inputs.buildLock : inputs.refLock;
      const entry =
        spec.held === 'hand' ? null : (lock.sources.find((s) => s.id === spec.id) ?? null);
      return {
        id: spec.id,
        files: entry ? entry.files.map((f) => f.sha256) : [],
        retrievedDay: retrievedDayOf(entry)
      };
    })
    .sort((a, b) => cmp(a.id, b.id));
  return {
    step: 'evidence',
    form: 2,
    sources,
    files: hashFiles(repoRoot, evidenceFiles(repoRoot, inputs.catalogue))
  };
}
