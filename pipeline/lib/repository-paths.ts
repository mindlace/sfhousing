// Which paths are inputs a group must declare: the repository's own files, less what a build or a
// command writes there. Node built-ins only, as exec.ts is on the app build's path.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BuildError } from './build-error.js';

// Kept from before a group runs, so that listing a folder here is not taken for a read of the group.
const listFolder = fs.readdirSync;

/** Folders of the repository that hold no input: output and caches. */
const WRITTEN = ['pipeline/out', 'pipeline/.cache'];

const within = (file: string, folder: string): boolean =>
  file === folder || file.startsWith(folder + path.sep);

/**
 * The repo-relative path of `file` (absolute, or relative to the working folder) when it is one of
 * the repository's own; null when it is outside `root`, in a package, in the build's output or
 * caches, or in one of the `allowed` folders.
 */
export function repositoryPath(
  file: string,
  root: string,
  allowed: readonly string[] = []
): string | null {
  const full = path.resolve(file);
  if (!within(full, root)) return null;
  const inside = path.relative(root, full).split(path.sep).join('/');
  if (WRITTEN.some((folder) => inside === folder || inside.startsWith(`${folder}/`))) return null;
  if (/(^|\/)node_modules(\/|$)/.test(inside)) return null;
  if (allowed.some((folder) => within(full, path.resolve(folder)))) return null;
  return inside === '' ? '.' : inside;
}

/** The longest text taken for a path. */
const PATH_MAX = 4096;
const GLOB = /[*?[{]/;
/** A pattern of file names with an extension, not a regular expression. */
const GLOB_OF_FILES = /^[\w*?./[\]{},-]*\.\w+$/;

const listed = new Map<string, ReadonlySet<string>>();
/** The names in a folder, listed once; none when it is not there. */
function namesIn(folder: string): ReadonlySet<string> {
  let names = listed.get(folder);
  if (!names) {
    try {
      names = new Set(listFolder(folder));
    } catch {
      names = new Set();
    }
    listed.set(folder, names);
  }
  return names;
}

/** `text` as an absolute path when it can name a file from `cwd`; null when it is only data. */
function asPath(text: string, cwd: string): string | null {
  if (text === '' || text.length > PATH_MAX) return null;
  let file = text;
  if (/^file:/i.test(file)) file = file.replace(/^file:(\/\/(localhost)?(?=\/))?/i, '');
  if (file.startsWith('~/')) file = path.join(os.homedir(), file.slice(2));
  if (path.isAbsolute(file)) return file;
  if (!/^\.\.?\//.test(file)) {
    // Data has slashes and points too: it names a file only from a name that is there.
    const slash = file.indexOf('/');
    const first = slash < 0 ? file : file.slice(0, slash);
    const names = GLOB.test(first)
      ? GLOB_OF_FILES.test(file)
      : (slash >= 0 || file.includes('.')) && namesIn(cwd).has(first);
    if (!names) return null;
  }
  return path.resolve(cwd, file);
}

/** SQL's comments, which are skipped, then its quoted texts in every form DuckDB takes. */
const QUOTED =
  /--[^\n]*|\/\*[\s\S]*?\*\/|'((?:[^']|'')*)'|"((?:[^"]|"")*)"|\$(\w*)\$([\s\S]*?)\$\3\$/g;

function* textsIn(text: string): Generator<string> {
  yield text;
  for (const [, single, double, , dollar] of text.matchAll(QUOTED)) {
    if (single !== undefined) yield single.replaceAll("''", "'");
    else if (double !== undefined) yield double.replaceAll('""', '"');
    else if (dollar !== undefined) yield dollar;
  }
}

/**
 * Throws a `BuildError` when `text`, a query or an argument of a program, is or quotes a path of
 * the repository's own (`repositoryPath`), relative to `cwd` or absolute: what DuckDB or a program
 * opens does not pass through `fs`, so no recording would show it. It sees no path that the query
 * puts together from parts.
 */
export function refuseRepositoryPath(
  text: string,
  root: string,
  opts: { allowed?: readonly string[]; cwd?: string } = {}
): void {
  const cwd = path.resolve(opts.cwd ?? '.');
  for (const quoted of textsIn(text)) {
    const file = asPath(quoted, cwd);
    const named = file === null ? null : repositoryPath(file, root, opts.allowed);
    if (named !== null) {
      throw new BuildError(
        `a query or program names ${named}, which a build cannot see it read: ` +
          'read the file in the step, and pass on its text or a copy in the scratch folder'
      );
    }
  }
}
