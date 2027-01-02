/**
 * Whether a check has anything to check. What the record's `--check` steps and `replay check` give
 * depends on nothing but files of the repository, the installed packages and Node, so where none of
 * them differs from `origin/main` the answer is the one main's own signoff had.
 */
import { spawnSync } from 'node:child_process';
import { importClosure } from '../pipeline/lib/import-closure';

const MAIN = 'origin/main';

/** What every command runs on: the packages, Node, and how tsx reads and resolves the code. */
const ALWAYS = ['package-lock.json', 'package.json', '.nvmrc', 'tsconfig.json', 'svelte.config.js'];
const SPEC = '.spec.ts';

/**
 * Whether none of `paths` (files or folders, repo-relative) and no installed package differs from
 * `ref`, in a commit or in the working tree; specs in the folders are passed over. Nothing is
 * fetched. Any failure of git gives false, as does a spec named among the paths.
 */
export function sameAs(repoRoot: string, paths: readonly string[], ref = MAIN): boolean {
  if (paths.some((path) => path.endsWith(SPEC))) return false;
  const read = [
    ...[...ALWAYS, ...paths].map((path) => `:(literal)${path}`),
    `:(exclude,glob)**/*${SPEC}`
  ];
  const git = (...args: string[]) =>
    spawnSync('git', [...args, '--', ...read], { cwd: repoRoot, encoding: 'utf8' });
  if (git('diff', '--quiet', '--no-ext-diff', ref).status !== 0) return false;
  // Ignored files are listed too, since a command that reads a folder reads them.
  const untracked = git('ls-files', '--others', '--exclude=.DS_Store');
  return untracked.status === 0 && untracked.stdout === '';
}

/** The code a command runs and the files it opens, by the folders or files they are in. */
export interface Reads {
  entry: string;
  folders: readonly string[];
}

/**
 * All that a command reads: every file `entry` reaches by import, and `folders` as they are, so
 * that a file deleted from one counts.
 */
export const readBy = (repoRoot: string, entry: string, folders: readonly string[]): string[] => [
  ...importClosure(repoRoot, [entry]),
  ...folders
];

/** Whether nothing that `reads` names differs from main; false when its code cannot be followed. */
export function isAsOnMain(repoRoot: string, { entry, folders }: Reads): boolean {
  let paths: string[];
  try {
    paths = readBy(repoRoot, entry, folders);
  } catch {
    return false;
  }
  return sameAs(repoRoot, paths);
}
