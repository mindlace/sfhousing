import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { canonicalJson } from '../../pipeline/lib/lock';
import type { DerivedItem } from '../lib/claim';
import type { Question } from '../group/questions';
import {
  readBuckets,
  readJson,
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

/** Every answer item in the folder; none while its manifest is absent. */
export function readAnswerFolder(dir: string): DerivedItem[] {
  const m = readJson<Manifest>(join(dir, MANIFEST));
  return m ? ([...readBuckets(dir, m.files)] as DerivedItem[]) : [];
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
