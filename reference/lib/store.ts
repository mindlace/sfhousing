import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync
} from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  brotliCompressSync,
  brotliDecompressSync,
  constants,
  createGunzip,
  createGzip
} from 'node:zlib';
import { tempSibling, writeFileAtomic } from '../../pipeline/lib/atomic';
import { cacheRoot } from '../../pipeline/lib/cache-root';
import { canonicalJson, sortKeys } from '../../pipeline/lib/lock';
import { CannotRun } from './cannot-run';
import { evidenceSchema, type Evidence } from './claim';
import type { KeyInputs } from './key';

export function evidenceRoot(root?: string): string {
  return join(root ?? cacheRoot(), 'reference', 'evidence');
}
export function evidenceDir(key: string, root?: string): string {
  return join(evidenceRoot(root), key);
}

export interface SourceCount {
  id: string;
  rows: number;
  claims: number;
  skipped: Record<string, number>;
}
export interface EvidenceManifest {
  key: string;
  inputs: KeyInputs;
  sources: SourceCount[];
  builtAt: string;
}

const fileOf = (dir: string, source: string): string => join(dir, `${source}.ndjson.gz`);

/** One JSON line per item, gzipped; every item is checked against the form first. */
export async function writeEvidence(dir: string, source: string, items: Evidence[]): Promise<void> {
  for (const item of items) {
    const parsed = evidenceSchema.safeParse(item);
    if (!parsed.success) {
      throw new Error(`${source}: item ${item.id} is not valid evidence: ${parsed.error.message}`);
    }
  }
  const dest = fileOf(dir, source);
  const tmp = tempSibling(dest);
  try {
    await pipeline(
      Readable.from(items.map((i) => JSON.stringify(i) + '\n')),
      createGzip(),
      createWriteStream(tmp)
    );
    renameSync(tmp, dest);
  } finally {
    rmSync(tmp, { force: true });
  }
}

export async function* readEvidence(dir: string, source: string): AsyncIterable<Evidence> {
  const file = createReadStream(fileOf(dir, source));
  const gunzip = createGunzip();
  file.on('error', (e) => gunzip.destroy(e));
  const lines = createInterface({ input: file.pipe(gunzip), crlfDelay: Infinity });
  for await (const line of lines) {
    if (line !== '') yield JSON.parse(line) as Evidence;
  }
}

export function writeManifest(dir: string, m: EvidenceManifest): void {
  writeFileAtomic(join(dir, 'manifest.json'), JSON.stringify(m, null, 2) + '\n');
}

export function readManifest(dir: string): EvidenceManifest | null {
  const p = join(dir, 'manifest.json');
  return existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as EvidenceManifest) : null;
}

export const DATA_DIR = 'reference/data';
export function dataDir(repoRoot: string): string {
  return join(repoRoot, DATA_DIR);
}

/** sha256: of the uncompressed lines. */
export interface FileEntry {
  bucket: string;
  items: number;
  sha256: string;
}
export interface Prepared extends FileEntry {
  lines: Buffer;
}

const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');
const SUFFIX = '.ndjson.br';
const bucketFile = (dir: string, bucket: string): string => join(dir, bucket + SUFFIX);

export function yearOf(id: string): string {
  const m = /^((?:19|20)\d{2})(?:\d{7,8}$|[-.:])/.exec(id);
  return m ? m[1] : 'other';
}

/** Checks every item against the form, sorts by id in code-unit order, one canonicalJson line each. */
export function prepare(buckets: ReadonlyMap<string, Evidence[]>): Prepared[] {
  const out: Prepared[] = [];
  for (const [bucket, items] of buckets) {
    if (!/^[A-Za-z0-9-]+$/.test(bucket)) throw new Error(`bucket name ${bucket} is not allowed`);
    if (items.length === 0) continue;
    const ids = new Set<string>();
    for (const item of items) {
      const parsed = evidenceSchema.safeParse(item);
      if (!parsed.success) {
        throw new Error(
          `${bucket}: item ${item.id} is not valid evidence: ${parsed.error.message}`
        );
      }
      if (ids.has(item.id)) throw new Error(`${bucket}: id ${item.id} appears twice`);
      ids.add(item.id);
    }
    const sorted = [...items].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const lines = Buffer.from(sorted.map((i) => canonicalJson(i) + '\n').join(''), 'utf8');
    out.push({ bucket, items: items.length, sha256: sha(lines), lines });
  }
  return out.sort((a, b) => (a.bucket < b.bucket ? -1 : a.bucket > b.bucket ? 1 : 0));
}

export function pack(bytes: Buffer): Buffer {
  return brotliCompressSync(bytes, {
    params: {
      [constants.BROTLI_PARAM_QUALITY]: 11,
      [constants.BROTLI_PARAM_LGWIN]: 24,
      [constants.BROTLI_PARAM_SIZE_HINT]: bytes.length
    }
  });
}

export function unpack(bytes: Buffer, file: string): Buffer {
  try {
    return brotliDecompressSync(bytes);
  } catch (e) {
    throw new CannotRun(`${file}: does not decode (${(e as Error).message})`);
  }
}

/** Writes <dir>/<bucket>.ndjson.br; a bucket whose sha256 is in `before` and whose file exists is
 *  left alone; a *.ndjson.br not in `prepared` is removed. */
export function writePrepared(
  dir: string,
  prepared: readonly Prepared[],
  before: readonly FileEntry[]
): { files: FileEntry[]; written: string[]; removed: string[] } {
  mkdirSync(dir, { recursive: true });
  const known = new Map(before.map((e) => [e.bucket, e.sha256]));
  const written: string[] = [];
  for (const p of prepared) {
    const file = bucketFile(dir, p.bucket);
    if (known.get(p.bucket) === p.sha256 && existsSync(file)) continue;
    writeFileAtomic(file, pack(p.lines));
    written.push(p.bucket);
  }
  const keep = new Set(prepared.map((p) => p.bucket));
  const removed: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    if (!name.endsWith(SUFFIX)) continue;
    const bucket = name.slice(0, -SUFFIX.length);
    if (keep.has(bucket)) continue;
    rmSync(join(dir, name), { force: true });
    removed.push(bucket);
  }
  const files = prepared.map(({ bucket, items, sha256 }) => ({ bucket, items, sha256 }));
  return { files, written, removed };
}

export function writeBuckets(
  dir: string,
  buckets: ReadonlyMap<string, Evidence[]>,
  before: readonly FileEntry[]
): FileEntry[] {
  return writePrepared(dir, prepare(buckets), before).files;
}

export function readBucket(dir: string, entry: FileEntry): Evidence[] {
  const file = bucketFile(dir, entry.bucket);
  if (!existsSync(file)) throw new CannotRun(`${file}: missing`);
  const lines = unpack(readFileSync(file), file);
  if (sha(lines) !== entry.sha256) {
    throw new CannotRun(`${file}: does not hash to ${entry.sha256}`);
  }
  const out: Evidence[] = [];
  for (const line of lines.toString('utf8').split('\n')) {
    if (line === '') continue;
    try {
      out.push(JSON.parse(line) as Evidence);
    } catch {
      throw new CannotRun(`${file}: holds a line that is not JSON`);
    }
  }
  return out;
}

export function* readBuckets(dir: string, files: readonly FileEntry[]): Generator<Evidence> {
  for (const f of files) yield* readBucket(dir, f);
}

/** sortKeys, 2-space indent, trailing newline, written atomically. */
export function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileAtomic(path, JSON.stringify(sortKeys(value), null, 2) + '\n');
}

/** null when absent; CannotRun naming the file when it is not JSON. */
export function readJson<T>(path: string): T | null {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T;
  } catch (e) {
    throw new CannotRun(`${path}: not JSON (${(e as Error).message})`);
  }
}
