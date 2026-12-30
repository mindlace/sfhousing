import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type { z } from 'zod';
import { canonicalJson } from '../../pipeline/lib/lock';
import { CannotRun } from '../lib/cannot-run';
import { readBucket, writePrepared, yearOf, type FileEntry, type Prepared } from '../lib/store';

const QUALITY = 5;
const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');
/** The hash of a JSON file by what it says, however it is laid out. */
export const hashOf = (json: unknown): string => sha(Buffer.from(canonicalJson(json), 'utf8'));
const order = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The year of a `type:id` or an id, else a lot's first digit. */
function bucketOf(id: string): string {
  const year = yearOf(id.replace(/^[a-z-]+:/, ''));
  if (year !== 'other') return year;
  return /^\d/.test(id) ? id[0] : 'other';
}

/** The buckets of the rows as they are written: one canonical JSON line a row, sorted by id. */
export function prepareRows<T>(dir: string, rows: T[], idOf: (r: T) => string): Prepared[] {
  const buckets = new Map<string, { id: string; row: T }[]>();
  const ids = new Set<string>();
  for (const row of rows) {
    const id = idOf(row);
    if (ids.has(id)) throw new Error(`${dir}: id ${id} appears twice`);
    ids.add(id);
    const bucket = bucketOf(id);
    let held = buckets.get(bucket);
    if (!held) buckets.set(bucket, (held = []));
    held.push({ id, row });
  }
  return [...buckets]
    .sort(([a], [b]) => order(a, b))
    .map(([bucket, held]) => {
      held.sort((a, b) => order(a.id, b.id));
      const lines = Buffer.from(held.map((h) => canonicalJson(h.row) + '\n').join(''), 'utf8');
      return { bucket, items: held.length, sha256: sha(lines), lines };
    });
}

/** Writes them; a bucket that did not change is left alone. */
export const writeBucketsOf = (
  dir: string,
  prepared: Prepared[],
  before: FileEntry[]
): FileEntry[] => writePrepared(dir, prepared, before, QUALITY).files;

export const writeRows = <T>(
  dir: string,
  rows: T[],
  idOf: (r: T) => string,
  before: FileEntry[]
): FileEntry[] => writeBucketsOf(dir, prepareRows(dir, rows, idOf), before);

/** The rows of the named buckets, each checked against its hash and the form. */
export function readRows<T>(dir: string, files: FileEntry[], schema: z.ZodType<T>): T[] {
  const out: T[] = [];
  for (const entry of files) {
    // readBucket types its lines as evidence; here they are rows of whatever `schema` says.
    const rows: unknown[] = readBucket(dir, entry);
    for (const row of rows) {
      const parsed = schema.safeParse(row);
      if (!parsed.success) {
        const file = join(dir, `${entry.bucket}.ndjson.br`);
        throw new CannotRun(`${file}: a row is not in the form: ${parsed.error.message}`);
      }
      out.push(parsed.data);
    }
  }
  return out;
}
