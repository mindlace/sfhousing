import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sharedCache } from '../../pipeline/lib/cache-root';
import {
  rawPath,
  readLock,
  writeLock,
  type Lock,
  type LockEntry,
  type LockFile
} from '../../pipeline/lib/lock';
import { CannotRun } from '../../reference/lib/cannot-run';
import { REFERENCE_LOCK_PATH, type SourceSpec } from '../../reference/lib/catalogue';
import { fetchFiles, fetchSocrata } from '../../reference/lib/fetch';
import type { Fetcher } from '../../reference/lib/http';
import type { Io } from '../cli';
import { refuseDuringRun } from './during-run';

/**
 * The files the replay fetches itself, listed in replay/sources.json and locked in
 * replay/sources.lock.json. Their bytes are in the shared raw cache, with the pipeline's.
 */

export interface ReplaySource {
  id: string;
  label: string;
  license: string;
  homepage: string;
  fetch: SourceSpec['fetch'];
  /** Text every file must hold, or nothing is locked. */
  mustHold?: string;
}

export const SOURCES_PATH = 'replay/sources.json';
export const LOCK_PATH = 'replay/sources.lock.json';
const PIPELINE_LOCK_PATH = 'pipeline/sources.lock.json';
/** Every lock a file may be read through, ours first: each source is kept once. */
const LOCK_PATHS = [LOCK_PATH, PIPELINE_LOCK_PATH, REFERENCE_LOCK_PATH];

export function readSources(repoRoot: string): ReplaySource[] {
  const { sources } = JSON.parse(readFileSync(join(repoRoot, SOURCES_PATH), 'utf8')) as {
    sources: ReplaySource[];
  };
  for (const source of sources) {
    for (const key of ['label', 'license', 'homepage', 'fetch'] as const) {
      if (!source[key]) throw new CannotRun(`${SOURCES_PATH}: ${source.id}: needs a ${key}`);
    }
    if (source.fetch?.type !== 'socrata' && source.fetch?.type !== 'files') {
      throw new CannotRun(`${SOURCES_PATH}: ${source.id}: fetch.type must be socrata or files`);
    }
  }
  return sources;
}

function lockAt(repoRoot: string, path: string): Lock {
  const full = join(repoRoot, path);
  return existsSync(full) ? readLock(full) : { sources: [] };
}

const cached = (entry: LockEntry, rawDir: string): boolean =>
  entry.files.every((file) => existsSync(rawPath(rawDir, file)));

const sameBytes = (a: LockEntry, b: LockEntry): boolean =>
  a.files.length === b.files.length &&
  a.files.every((file, i) => file.sha256 === b.files[i].sha256);

const holds = (rawDir: string, file: LockFile, text: string): boolean =>
  readFileSync(rawPath(rawDir, file)).includes(text);

/** Fetches and locks each source not already locked and cached; 1 when one fails. */
export async function fetchSources(o: {
  repoRoot: string;
  ids: string[];
  rawDir: string;
  http: Fetcher;
  io: Io;
}): Promise<number> {
  const sources = readSources(o.repoRoot);
  const targets = o.ids.map((id) => {
    const source = sources.find((s) => s.id === id);
    if (!source) throw new CannotRun(`${id}: unknown source; see ${SOURCES_PATH}`);
    return source;
  });
  let lock = lockAt(o.repoRoot, LOCK_PATH);
  let failed = false;
  for (const source of targets) {
    const old = lock.sources.find((s) => s.id === source.id);
    if (old && cached(old, o.rawDir)) {
      o.io.out(`${source.id}: cached`);
      continue;
    }
    try {
      const fetcher = source.fetch!.type === 'socrata' ? fetchSocrata : fetchFiles;
      const entry = await fetcher(source as unknown as SourceSpec, o.rawDir, o.http);
      const { mustHold } = source;
      const lacking = mustHold && entry.files.find((f) => !holds(o.rawDir, f, mustHold));
      if (lacking) throw new Error(`${lacking.name} does not hold ${mustHold}; nothing locked`);
      lock = { sources: [...lock.sources.filter((s) => s.id !== source.id), entry] };
      writeLock(join(o.repoRoot, LOCK_PATH), lock);
      const how = old && !sameBytes(old, entry) ? 'changed upstream' : 'fetched';
      o.io.out(`${source.id}: ${how}, ${entry.files.length} files, ${entry.rowCount} rows`);
    } catch (e) {
      failed = true;
      o.io.err(`${source.id}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return failed ? 1 : 0;
}

/** The lock that holds a source. */
function lockHolding(repoRoot: string, id: string): { path: string; entry: LockEntry } {
  for (const path of LOCK_PATHS) {
    const entry = lockAt(repoRoot, path).sources.find((s) => s.id === id);
    if (entry) return { path, entry };
  }
  throw new CannotRun(`${id}: not locked; run npx tsx replay/cli.ts fetch ${id}`);
}

/** A source's lock entry, from replay's lock, the pipeline's or the record's. */
export function lockedEntry(repoRoot: string, id: string): LockEntry {
  return lockHolding(repoRoot, id).entry;
}

/** The bytes of a locked file. */
export function lockedFile(repoRoot: string, id: string, name: string): Buffer {
  refuseDuringRun(`${id}, ${name}`);
  const { path: lock, entry } = lockHolding(repoRoot, id);
  const file = entry.files.find((f) => f.name === name);
  if (!file) throw new CannotRun(`${id}: locks no file ${name}`);
  const path = rawPath(sharedCache().raw, file);
  const again = {
    [LOCK_PATH]: `run npx tsx replay/cli.ts fetch ${id}`,
    [PIPELINE_LOCK_PATH]: 'run npm run pipeline -- fetch --restore',
    [REFERENCE_LOCK_PATH]: `run npx tsx reference/cli.ts fetch ${id}`
  }[lock];
  if (!existsSync(path)) throw new CannotRun(`${id}: ${name} is not in the raw cache; ${again}`);
  const bytes = readFileSync(path);
  if (createHash('sha256').update(bytes).digest('hex') !== file.sha256) {
    throw new CannotRun(`${id}: ${name} in the raw cache is not the locked file; ${again}`);
  }
  return bytes;
}
