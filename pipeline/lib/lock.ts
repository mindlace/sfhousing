import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { dropChecked, markChecked, wasChecked } from './checked.js';

export interface LockFile {
  url: string;
  sha256: string;
  bytes: number;
  archiveKey: string;
  /** Local filename under the raw dir (e.g. "page-000.geojson"). */
  name: string;
}

export interface LockEntry {
  id: string;
  files: LockFile[];
  retrievedAt: string;
  upstreamVersion: string;
  rowCount: number;
  license: string;
  label?: string;
  homepage: string;
}

/** Sorted by id. */
export interface Lock {
  sources: LockEntry[];
}

/** Recursively sorted object keys (undefined values dropped); arrays keep their order. */
export function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v as Record<string, unknown>).sort()) {
      const val = (v as Record<string, unknown>)[k];
      if (val !== undefined) out[k] = sortKeys(val);
    }
    return out;
  }
  return v;
}

/** JSON with keys sorted recursively and no whitespace. */
export function canonicalJson(v: unknown): string {
  return JSON.stringify(sortKeys(v));
}

/** sha256 of the entry's file sha256s joined by ','; '' when absent. */
export function entryHash(e: LockEntry | undefined): string {
  if (!e) return '';
  const files = e.files.map((f) => f.sha256).join(',');
  return createHash('sha256').update(files).digest('hex');
}

/** sha256 of canonicalJson(lock): recorded in report.json, re-checked by `upload`. */
export function lockSha256(lock: Lock): string {
  return createHash('sha256').update(canonicalJson(lock)).digest('hex');
}

export function readLock(p: string): Lock {
  return JSON.parse(fs.readFileSync(p, 'utf8')) as Lock;
}

/** A path by its real path where it exists (symlinks followed), else resolved. */
function realPathOf(p: string): string {
  return fs.existsSync(p) ? fs.realpathSync(p) : path.resolve(p);
}

/**
 * Whether `lockPath` is the repository's committed lock, `<repoRoot>/pipeline/sources.lock.json`,
 * by real path: a symlink or another spelling of it is the committed lock too.
 */
export function isCommittedLock(lockPath: string, repoRoot: string): boolean {
  return realPathOf(lockPath) === realPathOf(path.join(repoRoot, 'pipeline', 'sources.lock.json'));
}

/** Canonical JSON, 2-space indent, trailing newline; sources sorted by id. */
export function writeLock(p: string, lock: Lock): void {
  const sorted: Lock = {
    sources: [...lock.sources].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  };
  fs.writeFileSync(p, JSON.stringify(sortKeys(sorted), null, 2) + '\n');
}

export function sha256File(p: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256');
    const s = fs.createReadStream(p);
    s.on('error', reject);
    s.on('data', (c) => h.update(c));
    s.on('end', () => resolve(h.digest('hex')));
  });
}

/** Where a lock file's raw bytes live: `${rawDir}/${sha256}`, or `${rawDir}/${name}` when byName. */
export function rawPath(rawDir: string, f: LockFile, byName = false): string {
  return path.join(rawDir, byName ? f.name : f.sha256);
}

/**
 * Verify every raw file against the lock (see rawPath). Returns mismatch messages; [] = ok. A file
 * found right is read again only when its size or time changed (`checked.ts`), or with `full`. A
 * file kept by name is read each time: its name does not say what it should hold.
 */
export async function verifyRaw(
  lock: Lock,
  rawDir: string,
  opts: { byName?: boolean; full?: boolean } = {}
): Promise<string[]> {
  const msgs: string[] = [];
  for (const entry of lock.sources) {
    for (const f of entry.files) {
      const p = rawPath(rawDir, f, opts.byName);
      if (!fs.existsSync(p)) {
        msgs.push(`${entry.id}: missing raw file ${f.name} (${f.sha256})`);
        continue;
      }
      if (!opts.byName && !opts.full && wasChecked(rawDir, f.sha256, p)) continue;
      // from before the reading, so that a file changed meanwhile is read again
      const before = fs.statSync(p, { bigint: true });
      const actual = await sha256File(p);
      if (actual === f.sha256) {
        if (!opts.byName) markChecked(rawDir, f.sha256, before);
      } else {
        if (!opts.byName) dropChecked(rawDir, f.sha256);
        msgs.push(
          `${entry.id}: sha256 mismatch for ${f.name} (expected ${f.sha256}, got ${actual})`
        );
      }
    }
  }
  return msgs;
}

export function archiveKeyFor(sha256: string, name: string): string {
  return `sources/${sha256}${path.extname(name)}`;
}
