import { constants, copyFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

/** Copies a file, making the folders above `to`. Where the disk can, the two share their room. */
export function copyFile(from: string, to: string): void {
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(from, to, constants.COPYFILE_FICLONE);
}
