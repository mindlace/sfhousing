// Copies the assayer's code out of a worktree into a version's folder, with the packages it needs,
// so that a server goes on when its worktree is changed or removed. The client starts this, and
// then hashes the copy, so a file that changes meanwhile is found out.
//
//   tsx pipeline/assayer/prepare.ts <worktree> <folder> <version>
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join, posix } from 'node:path';
import { pathToFileURL } from 'node:url';
import { copyFiles } from '../lib/copy-file.js';
import { importClosure, importedPackages, treeReader } from '../lib/import-closure.js';
import { ASSAYER_MODULES, assayerInputs, filesUnder, INPUTS_FILE } from './inputs.js';

/** What package-lock.json says of a package's folder. */
interface LockedPackage {
  version: string;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  /** The platforms it is made for; each may say `!name` for all but that one. */
  os?: string[];
  cpu?: string[];
}

/** Whether npm's list of platforms names this one; a package with no list is for all. */
const names = (list: string[] | undefined, own: string): boolean =>
  !list || list.includes(own) || (list[0].startsWith('!') && !list.includes(`!${own}`));

/** Whether the package is made for some platforms, and this is one of them. */
const isForThisPlatform = ({ os, cpu }: LockedPackage): boolean =>
  Boolean(os ?? cpu) && names(os, process.platform) && names(cpu, process.arch);

/** The folder a module in `from` gets the package `name` from, by Node's rule, or undefined. */
function folderOf(
  locked: Record<string, LockedPackage>,
  from: string,
  name: string
): string | undefined {
  for (let dir = from; ; dir = posix.dirname(dir)) {
    const folder = posix.join(dir, 'node_modules', name);
    if (locked[folder]) return folder;
    if (dir === '.') return undefined;
  }
}

/** The version of the package installed in `folder`, or null when there is none. */
function installedVersion(folder: string): string | null {
  const file = join(folder, 'package.json');
  if (!existsSync(file)) return null;
  return (JSON.parse(readFileSync(file, 'utf8')) as { version: string }).version;
}

/**
 * The folders of the packages the assayer's modules run on, sorted. The version follows
 * package-lock.json and not node_modules, so throws when what is installed is not what it names.
 */
function packageFolders(worktree: string): string[] {
  const lock = JSON.parse(readFileSync(join(worktree, 'package-lock.json'), 'utf8')) as {
    packages: Record<string, LockedPackage>;
  };
  const read = treeReader(worktree);
  const imported = importedPackages(importClosure(worktree, ASSAYER_MODULES, read), read);
  const folders = new Set<string>();
  const add = (from: string, name: string, isOptional = false): void => {
    const folder = folderOf(lock.packages, from, name);
    if (folder === undefined || folders.has(folder)) return;
    const { version, dependencies, optionalDependencies } = lock.packages[folder];
    const installed = installedVersion(join(worktree, folder));
    // npm leaves out an optional package made for another platform
    if (installed === null && isOptional) return;
    if (installed === null) throw new Error(`no ${folder} in ${worktree}: run npm ci there`);
    if (installed !== version)
      throw new Error(
        `${folder} is ${installed} in ${worktree}, and package-lock.json has ${version}: ` +
          'run npm ci there'
      );
    folders.add(folder);
    for (const needed of Object.keys(dependencies ?? {})) add(folder, needed);
    const optional = Object.keys(optionalDependencies ?? {});
    for (const needed of optional) add(folder, needed, true);
    // The part of a package that is made for this platform. There can be one for each C library,
    // and which of them npm takes is not told by every package: one of them has to be there.
    const parts = optional
      .map((needed) => folderOf(lock.packages, folder, needed))
      .filter((part): part is string => !!part && isForThisPlatform(lock.packages[part]));
    if (parts.length && !parts.some((part) => folders.has(part)))
      throw new Error(`no ${parts.join(' or ')} in ${worktree}: run npm ci there`);
  };
  for (const name of [...imported, 'tsx']) add('.', name);
  return [...folders].sort();
}

/** npm writes this file when an install is done, and `npm ci` removes it before anything else. */
const INSTALLED = 'node_modules/.package-lock.json';

/** Which install the worktree has: throws when there is none, or one that is not done. */
function installOf(worktree: string): string {
  const found = statSync(join(worktree, INSTALLED), { throwIfNoEntry: false });
  if (!found) throw new Error(`no ${INSTALLED} in ${worktree}: run npm ci there`);
  return `${found.ino} ${found.mtimeMs}`;
}

/**
 * Makes `<folder>/code`: the paths of the worktree's inputs.txt, and the packages. The client
 * checks the listed files by their hash; the packages are not in the version, so they are checked
 * here.
 */
export function prepare(worktree: string, folder: string, copy = copyFiles): void {
  const listed = readFileSync(join(worktree, INPUTS_FILE), 'utf8').split('\n').filter(Boolean);
  if (listed.join('\n') !== assayerInputs(worktree).join('\n'))
    throw new Error(
      `${INPUTS_FILE} is not what the code runs: run npx tsx pipeline/assayer/inputs.ts --write`
    );
  const install = installOf(worktree);
  const files = filesUnder(worktree, [INPUTS_FILE, ...listed, ...packageFolders(worktree)]);
  const code = join(folder, 'code');
  copy(worktree, code, [...new Set(files)]);
  const problem = packageProblem(worktree, install, code);
  if (problem)
    throw new Error(
      `the packages in ${worktree} changed while they were copied: run it again (${problem})`
    );
}

/** What shows that the packages in `code` are not whole, or null. */
function packageProblem(worktree: string, install: string, code: string): string | null {
  try {
    packageFolders(code);
    return installOf(worktree) === install ? null : 'npm has installed there';
  } catch (error) {
    return (error as Error).message;
  }
}

const [, startedBy, ...words] = process.argv;
if (startedBy && import.meta.url === pathToFileURL(realpathSync(startedBy)).href) {
  const [worktree, folder, version] = words;
  if (words.length !== 3) throw new Error('usage: prepare.ts <worktree> <folder> <version>');
  console.error(`copying the assayer's code, once for version ${version}`);
  try {
    prepare(worktree, folder);
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}
