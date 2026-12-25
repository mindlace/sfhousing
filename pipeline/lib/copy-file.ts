import { spawnSync } from 'node:child_process';
import { constants, copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** Paths in one call of `cp`, well under what a command line holds. */
const FILES_AT_ONCE = 200;

/** Copies `files` into the folder `to` with macOS's own `cp`, which can clone; false when it fails. */
function cloned(files: readonly string[], to: string): boolean {
  if (process.platform !== 'darwin') return false;
  return spawnSync('/bin/cp', ['-c', ...files, `${to}/`], { stdio: 'ignore' }).status === 0;
}

/**
 * Copies the files `names` from the folder `from` to the folder `to`, making the folders they are
 * in. Where the file system can, a copy shares its room on the disk with the file it was made
 * from: by `clone` on macOS, where Node's own copy writes every byte again.
 */
export function copyFiles(
  from: string,
  to: string,
  names: readonly string[],
  clone: (files: readonly string[], to: string) => boolean = cloned
): void {
  const byFolder = new Map<string, string[]>();
  for (const name of names)
    byFolder.set(dirname(name), [...(byFolder.get(dirname(name)) ?? []), name]);
  for (const [folder, all] of byFolder) {
    mkdirSync(join(to, folder), { recursive: true });
    for (let i = 0; i < all.length; i += FILES_AT_ONCE) {
      const some = all.slice(i, i + FILES_AT_ONCE);
      const paths = some.map((name) => join(from, name));
      if (clone(paths, join(to, folder))) continue;
      // It names the file it cannot copy, as `cp` does not here.
      for (const name of some)
        copyFileSync(join(from, name), join(to, name), constants.COPYFILE_FICLONE);
    }
  }
}
