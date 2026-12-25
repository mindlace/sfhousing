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

/** Whether `file` is one of `folders` or in one. */
export function inFolders(file: string, folders: readonly string[] = []): boolean {
  return folders.some((folder) => within(path.resolve(file), path.resolve(folder)));
}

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
  if (inFolders(full, allowed)) return null;
  return inside === '' ? '.' : inside;
}

/** The longest text taken for a path. */
const PATH_MAX = 4096;
const GLOB = /[*?[{]/;
/** A pattern of file names with an extension, not a regular expression. */
const GLOB_OF_FILES = /^[\w*?./[\]{},-]*\.\w+$/;

/** A pattern for one name, of the characters GLOB_OF_FILES lets through, as a regular expression. */
function globSource(pattern: string): string {
  return pattern.replace(/\*+|\?|\[[^\]]+\]|\{[^{}]*\}|[.[\]{}]/g, (part) => {
    if (part.startsWith('*')) return '.*';
    if (part === '?') return '.';
    // a character by itself, or a bracket that is not closed
    if (part.length === 1) return `\\${part}`;
    if (part.startsWith('[')) return part;
    return `(?:${part.slice(1, -1).split(',').map(globSource).join('|')})`;
  });
}

/** Whether a pattern of files finds a name in `folder` to start from. */
function globStarts(pattern: string, folder: string): boolean {
  if (!GLOB_OF_FILES.test(pattern)) return false;
  // `{a/b,c}/d.json`: the first name is not all before the first slash.
  if (/\{[^}]*\//.test(pattern)) return true;
  let first: RegExp;
  try {
    first = new RegExp(`^${globSource(pattern.split('/')[0])}$`);
  } catch {
    return true;
  }
  return [...namesIn(folder)].some((name) => first.test(name));
}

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
      ? globStarts(file, cwd)
      : (slash >= 0 || file.includes('.')) && namesIn(cwd).has(first);
    if (!names) return null;
  }
  return path.resolve(cwd, file);
}

/** Where a comment of SQL or a quoted text starts, in every form DuckDB takes. */
const OPENS = /--|\/\*|['"]|\$\w*\$/g;

/** Where a text in the quote `q` ends that starts at `from`, or -1; two quotes are one inside it. */
function quoteEnd(text: string, q: string, from: number): number {
  let end = text.indexOf(q, from);
  while (end >= 0 && text[end + 1] === q) end = text.indexOf(q, end + 2);
  return end;
}

/** `text`, then every text it quotes outside its comments. One may be many megabytes long. */
function* textsIn(text: string): Generator<string> {
  yield text;
  const opens = new RegExp(OPENS);
  for (let found = opens.exec(text); found; found = opens.exec(text)) {
    const [open] = found;
    const from = opens.lastIndex;
    const quote = open === "'" || open === '"';
    const close = open === '--' ? '\n' : open === '/*' ? '*/' : open;
    const end = quote ? quoteEnd(text, open, from) : text.indexOf(close, from);
    if (end < 0) {
      // A comment on the last line runs to the end; what is not closed otherwise opens nothing.
      if (open === '--') return;
      opens.lastIndex = found.index + 1;
      continue;
    }
    if (quote) yield text.slice(from, end).replaceAll(open + open, open);
    else if (open.startsWith('$')) yield text.slice(from, end);
    opens.lastIndex = end + close.length;
  }
}

/**
 * Throws a `BuildError` when `text`, a query or an argument of a program, is or quotes a path of
 * the repository's own (`repositoryPath`), relative to `cwd` or absolute: what DuckDB or a program
 * opens does not pass through `fs`, so no recording would show it. It sees no path that the query
 * puts together from parts. A file in one of the folders `others`, wherever they are, is refused
 * too: they hold what another part of the build writes.
 */
export function refuseRepositoryPath(
  text: string,
  root: string,
  opts: { allowed?: readonly string[]; others?: readonly string[]; cwd?: string } = {}
): void {
  const cwd = path.resolve(opts.cwd ?? '.');
  for (const quoted of textsIn(text)) {
    const file = asPath(quoted, cwd);
    if (file === null) continue;
    if (inFolders(file, opts.others)) {
      throw new BuildError(
        `a query or program names ${file}, which another part of the build writes`
      );
    }
    const named = repositoryPath(file, root, opts.allowed);
    if (named !== null) {
      throw new BuildError(
        `a query or program names ${named}, which a build cannot see it read: ` +
          'read the file in the step, and pass on its text or a copy in the scratch folder'
      );
    }
  }
}
