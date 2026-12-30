import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { z } from 'zod';
import { canonicalJson } from '../../pipeline/lib/lock';
import { CannotRun } from '../lib/cannot-run';
import { unpack, writePrepared, yearOf, type FileEntry, type Prepared } from '../lib/store';

const QUALITY = 5;
const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');
const order = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The year of a `type:id` or an id, else a lot's first digit. */
function bucketOf(id: string): string {
  const year = yearOf(id.replace(/^[a-z-]+:/, ''));
  if (year !== 'other') return year;
  return /^\d/.test(id) ? id[0] : 'other';
}

/** One canonical JSON line a row, sorted by id; a bucket that did not change is left alone. */
export function writeRows<T>(
  dir: string,
  rows: T[],
  idOf: (r: T) => string,
  before: FileEntry[]
): FileEntry[] {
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
  const prepared: Prepared[] = [...buckets]
    .sort(([a], [b]) => order(a, b))
    .map(([bucket, held]) => {
      held.sort((a, b) => order(a.id, b.id));
      const lines = Buffer.from(held.map((h) => canonicalJson(h.row) + '\n').join(''), 'utf8');
      return { bucket, items: held.length, sha256: sha(lines), lines };
    });
  return writePrepared(dir, prepared, before, QUALITY).files;
}

/** The rows of the named buckets, each checked against its hash and the form. */
export function readRows<T>(dir: string, files: FileEntry[], schema: z.ZodType<T>): T[] {
  const out: T[] = [];
  for (const entry of files) {
    const file = join(dir, `${entry.bucket}.ndjson.br`);
    if (!existsSync(file)) throw new CannotRun(`${file}: missing`);
    const lines = unpack(readFileSync(file), file);
    if (sha(lines) !== entry.sha256)
      throw new CannotRun(`${file}: does not hash to ${entry.sha256}`);
    for (const line of lines.toString('utf8').split('\n')) {
      if (line === '') continue;
      let row: unknown;
      try {
        row = JSON.parse(line);
      } catch {
        throw new CannotRun(`${file}: holds a line that is not JSON`);
      }
      const parsed = schema.safeParse(row);
      if (!parsed.success) {
        throw new CannotRun(`${file}: a row is not in the form: ${parsed.error.message}`);
      }
      out.push(parsed.data);
    }
  }
  return out;
}
