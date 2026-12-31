// The installed versions of the packages a group's code imports, which its key does not cover.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { importedPackages, type ReadFile } from './import-closure';

/** The version of the package `name` that a module in `root` gets, or null when there is none. */
export function versionIn(root: string, name: string): string | null {
  for (let dir = root; ; dir = dirname(dir)) {
    try {
      const text = readFileSync(join(dir, 'node_modules', name, 'package.json'), 'utf8');
      return (JSON.parse(text) as { version: string }).version;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
    if (dirname(dir) === dir) return null;
  }
}

/** Each package `files` import that is installed for `repoRoot`, with its version. */
export function installedPackages(
  repoRoot: string,
  files: readonly string[],
  read: ReadFile
): Record<string, string> {
  const versions: Record<string, string> = {};
  for (const name of importedPackages(files, read)) {
    const version = versionIn(repoRoot, name);
    if (version !== null) versions[name] = version;
  }
  return versions;
}

/** Each package that is `was` in one list and another version, or absent, in the other. */
export function otherVersions(was: Record<string, string>, now: Record<string, string>): string[] {
  return [...new Set([...Object.keys(was), ...Object.keys(now)])]
    .sort()
    .filter((name) => was[name] !== now[name])
    .map((name) => `${name} ${was[name] ?? 'none'} (here ${now[name] ?? 'none'})`);
}
