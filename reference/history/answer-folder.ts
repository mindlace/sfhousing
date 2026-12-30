import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { canonicalJson } from '../../pipeline/lib/lock';
import { CannotRun } from '../lib/cannot-run';
import type { DerivedItem } from '../lib/claim';
import type { JevRequest, Question } from '../group/questions';
import {
  readBuckets,
  readJson,
  unpack,
  writeBuckets,
  writeJson,
  yearOf,
  type FileEntry
} from '../lib/store';

/**
 * What the history's questions to Jev share: the hash a request is filed by, and a folder of
 * answers under `reference/data/` (`not-homes/`, `new-structure/`), a bucket a year of the thing's
 * id and a manifest written last.
 */

/** What every history question to Jev asks with: the thing, its filing hash and the request. */
export interface AskJob {
  thing: string;
  hash: string;
  request: JevRequest;
}

/** sha256 hex of canonicalJson({ model, version, state, questions }). */
export function judgmentHash(
  table: { model: string; version: number },
  state: unknown,
  questions: Record<string, Question>
): string {
  return createHash('sha256')
    .update(canonicalJson({ model: table.model, version: table.version, state, questions }))
    .digest('hex');
}

interface Manifest {
  form: 1;
  files: FileEntry[];
}
const MANIFEST = 'manifest.json';

const SUFFIX = '.ndjson.br';

/** The manifest's entries of the buckets that are not as `files` says; CannotRun on a broken one. */
function behind(dir: string, files: FileEntry[]): FileEntry[] {
  const said = new Map(files.map((f) => [f.bucket, f.sha256]));
  return readdirSync(dir)
    .filter((name) => name.endsWith(SUFFIX))
    .sort()
    .map((name) => {
      const lines = unpack(readFileSync(join(dir, name)), join(dir, name));
      return {
        bucket: name.slice(0, -SUFFIX.length),
        items: lines.toString('utf8').split('\n').length - 1,
        sha256: createHash('sha256').update(lines).digest('hex')
      };
    })
    .filter((f) => said.get(f.bucket) !== f.sha256);
}

/**
 * Every answer item in the folder; none while its manifest is absent. A run stopped between a
 * bucket and the manifest leaves the manifest behind: the refusal says how to mend it, since the
 * answers are paid for.
 */
export function readAnswerFolder(dir: string): DerivedItem[] {
  const path = join(dir, MANIFEST);
  const m = readJson<Manifest>(path);
  if (!m) return [];
  try {
    return [...readBuckets(dir, m.files)] as DerivedItem[];
  } catch (e) {
    const entries = e instanceof CannotRun ? behind(dir, m.files) : [];
    if (entries.length === 0) throw e;
    throw new CannotRun(
      `${(e as Error).message}\nA run was stopped before it wrote ${path}. To keep its answers, ` +
        "put these entries in the `files` there, each in place of its bucket's:\n" +
        entries.map((f) => JSON.stringify(f)).join('\n')
    );
  }
}

/** Writes the folder: a bucket a year of the thing's id, then the manifest. */
export function writeAnswerFolder(dir: string, items: DerivedItem[]): void {
  const buckets = new Map<string, DerivedItem[]>();
  for (const i of items) {
    const b = yearOf(i.about.id);
    const list = buckets.get(b);
    if (list) list.push(i);
    else buckets.set(b, [i]);
  }
  const before = readJson<Manifest>(join(dir, MANIFEST))?.files ?? [];
  const files = writeBuckets(dir, buckets, before);
  writeJson(join(dir, MANIFEST), { form: 1, files } satisfies Manifest);
}
