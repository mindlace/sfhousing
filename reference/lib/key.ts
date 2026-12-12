import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { canonicalJson, type LockEntry } from '../../pipeline/lib/lock';
import { REFERENCE_LOCK_PATH } from './catalogue';
import { PLUMBING } from './plumbing';

export interface KeyInputs {
  /**
   * Each source's locked sha256s and the day it was retrieved (a reader marks a day after it),
   * sorted by id; a source with no lock entry has no files and no day.
   */
  sources: { id: string; files: string[]; retrievedDay: string | null }[];
  /** Sorted by path. */
  files: { path: string; sha256: string }[];
}

const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
const posix = (p: string): string => p.split(sep).join('/');

function filesBelow(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) filesBelow(full, out);
    else out.push(full);
  }
  return out;
}

/** Every *.ts and *.json file under reference/ but *.spec.ts, reference/test/** and the lock; then PLUMBING. */
export function codeFiles(repoRoot: string): { path: string; sha256: string }[] {
  const own = filesBelow(join(repoRoot, 'reference'))
    .map((f) => posix(relative(repoRoot, f)))
    .filter(
      (p) =>
        (p.endsWith('.ts') || p.endsWith('.json')) &&
        !p.endsWith('.spec.ts') &&
        !p.startsWith('reference/test/') &&
        p !== REFERENCE_LOCK_PATH
    );
  const paths = [...new Set([...own, ...PLUMBING])].sort();
  return paths.map((path) => ({ path, sha256: sha256(readFileSync(join(repoRoot, path))) }));
}

/** The day a source was retrieved, as a reader is given it; null for a source with no entry. */
export function retrievedDayOf(entry: LockEntry | null): string | null {
  return entry ? entry.retrievedAt.slice(0, 10) : null;
}

export function keyInputs(
  repoRoot: string,
  sources: { id: string; entry: LockEntry | null }[]
): KeyInputs {
  return {
    sources: sources
      .map((s) => ({
        id: s.id,
        files: s.entry ? s.entry.files.map((f) => f.sha256) : [],
        retrievedDay: retrievedDayOf(s.entry)
      }))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    files: codeFiles(repoRoot)
  };
}

/** First 16 hex of sha256(canonicalJson(inputs)). */
export function referenceKey(inputs: KeyInputs): string {
  return sha256(Buffer.from(canonicalJson(inputs))).slice(0, 16);
}
