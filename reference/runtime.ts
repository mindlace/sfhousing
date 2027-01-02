/**
 * What a check by key cannot see. The keys of the committed data cover their inputs and the code
 * that makes them, not the packages that code imports nor Node. Where those are as on
 * `origin/main`, the keys tell all; where one differs, what was made is made again and compared.
 */
import { spawnSync } from 'node:child_process';
import { importClosure, importedPackages, treeReader } from '../pipeline/lib/import-closure';

const LOCK = 'package-lock.json';

interface Installed {
  version?: string;
  integrity?: string;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}
type Packages = Record<string, Installed>;

/** Where `name` is found from the package at `from`, as Node looks for it; null for none. */
function pathOf(packages: Packages, from: string, name: string): string | null {
  for (let at = from; ; at = at.slice(0, Math.max(0, at.lastIndexOf('/node_modules/')))) {
    const path = `${at === '' ? '' : `${at}/`}node_modules/${name}`;
    if (packages[path]) return path;
    if (at === '') return null;
  }
}

/** Each of `names` and all it depends on, as the lock has them: a line each, sorted. */
export function installed(lock: string, names: readonly string[]): string[] {
  const { packages } = JSON.parse(lock) as { packages: Packages };
  const found = names.map((name) => pathOf(packages, '', name));
  const reached = new Set(found.filter((path) => path !== null));
  // A set gives what is added to it while it is walked.
  for (const path of reached) {
    const { dependencies, optionalDependencies, peerDependencies } = packages[path];
    for (const name of Object.keys({
      ...dependencies,
      ...optionalDependencies,
      ...peerDependencies
    })) {
      const next = pathOf(packages, path, name);
      if (next !== null) reached.add(next);
    }
  }
  const line = (path: string): string =>
    `${path} ${packages[path].version} ${packages[path].integrity ?? ''}`;
  return [...reached].map(line).sort();
}

/** The files of the repository that `entries` run. */
export const codeOf = (repoRoot: string, entries: readonly string[]): string[] =>
  importClosure(repoRoot, entries);

/**
 * Whether Node (`.nvmrc`) and every package that `entries` import are as `ref` has them. Nothing is
 * fetched. False where that cannot be told.
 */
export function isRuntimeAsOn(
  repoRoot: string,
  entries: readonly string[],
  ref = 'origin/main'
): boolean {
  const read = treeReader(repoRoot);
  const there = (file: string): string => {
    const shown = spawnSync('git', ['show', `${ref}:${file}`], {
      cwd: repoRoot,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024
    });
    if (shown.status !== 0) throw new Error(`no ${file} on ${ref}`);
    return shown.stdout;
  };
  const here = (file: string): string => {
    const bytes = read(file);
    if (bytes === null) throw new Error(`no ${file}`);
    return bytes.toString();
  };
  try {
    if (here('.nvmrc').trim() !== there('.nvmrc').trim()) return false;
    const names = importedPackages(codeOf(repoRoot, entries), read);
    const [now, was] = [here(LOCK), there(LOCK)].map((lock) => installed(lock, names).join('\n'));
    return now === was;
  } catch {
    return false;
  }
}
