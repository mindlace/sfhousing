import { constants, copyFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

/**
 * Copies a file, making the folders above `to`. The two share their room on the disk where the
 * file system and Node can; Node 24 on macOS writes a whole second copy.
 */
export function copyFile(from: string, to: string): void {
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(from, to, constants.COPYFILE_FICLONE);
}
