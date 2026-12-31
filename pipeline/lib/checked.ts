// Which raw files were read in full and found to have their sha256: a small file for each at
// `<rawDir>/.checked/<sha256>` with the size and the time the raw file had. `verifyRaw` reads such
// a file again only when one of the two changed.
import { mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { writeFileAtomic } from './atomic.js';

/** The folder of the marks, in the raw folder. */
export const CHECKED_DIR = '.checked';

/** What `statSync(file, { bigint: true })` says of a file. */
interface FileState {
  size: bigint;
  mtimeNs: bigint;
}

const markOf = (rawDir: string, sha256: string): string => join(rawDir, CHECKED_DIR, sha256);

/** `mtimeNs` is a string: a number cannot hold it. */
const markText = ({ size, mtimeNs }: FileState): string =>
  JSON.stringify({ size: Number(size), mtimeNs: String(mtimeNs) });

/** Whether `file` was found right and has the size and the time it had then. */
export function wasChecked(rawDir: string, sha256: string, file: string): boolean {
  let mark: string;
  try {
    mark = readFileSync(markOf(rawDir, sha256), 'utf8');
  } catch {
    return false;
  }
  return mark === markText(statSync(file, { bigint: true }));
}

/**
 * Marks a file found right; `before` is its state from before it was read. A mark only saves a
 * reading: where none can be written (a full disk, a cache that cannot be written to), there is none.
 */
export function markChecked(rawDir: string, sha256: string, before: FileState): void {
  try {
    mkdirSync(join(rawDir, CHECKED_DIR), { recursive: true });
    writeFileAtomic(markOf(rawDir, sha256), markText(before));
  } catch {
    // the file is read again next time
  }
}

/** Takes the mark of a file found damaged away. */
export function dropChecked(rawDir: string, sha256: string): void {
  rmSync(markOf(rawDir, sha256), { force: true });
}
