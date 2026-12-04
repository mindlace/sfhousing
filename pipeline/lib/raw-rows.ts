/** The pages of a locked JSON row source, read from the raw cache. */
import { readFileSync } from 'node:fs';
import type { RawRow } from '../project-records/types';
import type { DatasfId } from '../sources/datasf';
import { BuildError } from './build-error';
import { rawPath, type Lock } from './lock';

/** Every page of a project source, concatenated in lock order; each page is a JSON row array. */
export function readRows(lock: Lock, rawDir: string, byName: boolean, id: DatasfId): RawRow[] {
  const entry = lock.sources.find((s) => s.id === id);
  if (!entry) throw new BuildError(`lock has no entry for ${id}`);
  const rows: RawRow[] = [];
  for (const f of entry.files) {
    const p = rawPath(rawDir, f, byName);
    let page: unknown;
    try {
      page = JSON.parse(readFileSync(p, 'utf8'));
    } catch (e) {
      throw new BuildError(`${id}: ${f.name} is not readable JSON: ${(e as Error).message}`);
    }
    if (!Array.isArray(page)) throw new BuildError(`${id}: ${f.name} is not a JSON array`);
    rows.push(...(page as RawRow[]));
  }
  return rows;
}
