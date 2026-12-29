import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { writeFileAtomic } from '../../pipeline/lib/atomic';
import { canonicalJson } from '../../pipeline/lib/lock';
import { CannotRun } from '../../reference/lib/cannot-run';
import { keyOf } from '../../reference/lib/key';
import { pack, readJson, unpack, writeJson, type FileEntry } from '../../reference/lib/store';
import { refuseDuringRun } from './during-run';
import { cmp } from './order';

/**
 * The replay's data folders: one brotli file of canonical JSON lines a name, the lines sorted, so
 * the same rows give the same bytes, and a manifest with the key of the inputs.
 */
export interface DataManifest {
  schema: 1;
  key: string;
  inputs: unknown;
  files: FileEntry[];
}

const MANIFEST = 'manifest.json';
const SUFFIX = '.ndjson.br';
/** Brotli's quality, the history's: 11 takes minutes on a file of a hundred megabytes. */
const QUALITY = 5;

const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');
const fileOf = (dir: string, name: string): string => join(dir, name + SUFFIX);

export function writeData(
  dir: string,
  rows: Record<string, unknown[]>,
  inputs: unknown
): DataManifest {
  mkdirSync(dir, { recursive: true });
  const files = Object.keys(rows)
    .sort(cmp)
    .map((bucket) => {
      const lines = Buffer.from(
        rows[bucket]
          .map((row) => canonicalJson(row) + '\n')
          .sort(cmp)
          .join(''),
        'utf8'
      );
      writeFileAtomic(fileOf(dir, bucket), pack(lines, QUALITY));
      return { bucket, items: rows[bucket].length, sha256: sha(lines) };
    });
  for (const name of readdirSync(dir)) {
    if (name.endsWith(SUFFIX) && !(name.slice(0, -SUFFIX.length) in rows)) rmSync(join(dir, name));
  }
  const manifest: DataManifest = { schema: 1, key: keyOf(inputs), inputs, files };
  writeJson(join(dir, MANIFEST), manifest);
  return manifest;
}

/** The lines of one file, checked against its hash. */
function linesOf(dir: string, entry: FileEntry): string {
  const file = fileOf(dir, entry.bucket);
  if (!existsSync(file)) throw new CannotRun(`${file}: missing`);
  const lines = unpack(readFileSync(file), file);
  if (sha(lines) !== entry.sha256) throw new CannotRun(`${file}: does not hash to ${entry.sha256}`);
  return lines.toString('utf8');
}

export function readData<T>(dir: string, name: string): T[] {
  refuseDuringRun(`${dir}, ${name}`);
  const entry = readJson<DataManifest>(join(dir, MANIFEST))?.files.find((f) => f.bucket === name);
  if (!entry) throw new CannotRun(`${dir}: holds no ${name}`);
  return linesOf(dir, entry)
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as T);
}

/** [] when the folder was written from these inputs and every file is as written. */
export function dataProblems(dir: string, inputs: unknown): string[] {
  const manifest = readJson<DataManifest>(join(dir, MANIFEST));
  if (!manifest) return [`${dir}: nothing written`];
  const problems = manifest.key === keyOf(inputs) ? [] : [`${dir}: its inputs changed`];
  for (const entry of manifest.files) {
    try {
      linesOf(dir, entry);
    } catch (e) {
      if (!(e instanceof CannotRun)) throw e;
      problems.push(e.message);
    }
  }
  return problems;
}
