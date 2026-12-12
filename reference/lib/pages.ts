import type { LockEntry } from '../../pipeline/lib/lock';
import { readRows } from '../../pipeline/lib/raw-rows';

export type RawRow = Record<string, unknown>;
/** `file` is the page's sha256. */
export interface Page {
  file: string;
  rows: RawRow[];
}

/** One readRows call per locked file (a one-file copy of the entry), so each row keeps its file. */
export function pagesOf(entry: LockEntry, rawDir: string): Page[] {
  const id = entry.id as Parameters<typeof readRows>[3];
  return entry.files.map((f) => ({
    file: f.sha256,
    rows: readRows({ sources: [{ ...entry, files: [f] }] }, rawDir, false, id) as RawRow[]
  }));
}
