// Which of the repository's files a part of the build reads, seen by standing in for the reading
// functions of `fs` while it runs. Node built-ins only, as exec.ts is on the app build's path.
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BuildMode } from './build-mode.js';
import { inFolders, refuseRepositoryPath, repositoryPath } from './repository-paths.js';

/** The mini fixture, whose files only a fixture build reads. */
const MINI = 'pipeline/test/fixtures/mini';

/** Which files count while a part runs. */
export interface ReadFolders {
  /** Folders of the repository whose files do not count: raw files, the part's own output. */
  ignore: readonly string[];
  /** Folders whose files count wherever they are: what other parts and earlier builds wrote. */
  others?: readonly string[];
}

interface Recording extends ReadFolders {
  root: string;
  /** Repo-relative, or absolute for a file of `others`. */
  read: Set<string>;
}
let recording: Recording | null = null;

/** A path as `fs` takes one; null for a file that is already open. */
function pathOf(v: unknown): string | null {
  if (typeof v === 'string') return v;
  if (v instanceof URL) return v.protocol === 'file:' ? fileURLToPath(v) : null;
  return v instanceof Uint8Array ? Buffer.from(v).toString() : null;
}

type PathsOf = (args: unknown[]) => (string | null)[];
const first: PathsOf = ([file]) => [pathOf(file)];
/** A link is read by its own name later, so what it points at counts as read here. */
const target: PathsOf = ([to, link]) => {
  const [file, at] = [pathOf(to), pathOf(link)];
  return [file === null || at === null ? null : path.resolve(path.dirname(at), file)];
};
const patterns: PathsOf = ([pattern, options]) => {
  const cwd = pathOf((options as { cwd?: unknown } | undefined)?.cwd) ?? '.';
  return [pattern].flat().map((p) => path.resolve(cwd, String(p)));
};

/** The functions of `fs` that read, list or look for a file by its path. */
const READERS: Record<string, PathsOf> = {
  access: first,
  copyFile: first,
  cp: first,
  createReadStream: first,
  exists: first,
  glob: patterns,
  link: first,
  lstat: first,
  open: first,
  openAsBlob: first,
  opendir: first,
  readFile: first,
  readdir: first,
  readlink: first,
  realpath: first,
  rename: first,
  stat: first,
  symlink: target
};

type Functions = Record<string, unknown>;

/** Puts recording stand-ins into `fs` and `fs.promises`; returns what puts the originals back. */
function standIn(note: (file: string) => void): () => void {
  const originals: [Functions, string, unknown][] = [];
  const replace = (on: Functions, name: string, pathsOf: PathsOf) => {
    const original = on[name];
    if (typeof original !== 'function') return;
    const recorded = function (this: unknown, ...args: unknown[]): unknown {
      for (const file of pathsOf(args)) if (file !== null) note(file);
      return Reflect.apply(original, this, args);
    };
    // `realpath.native`, the promise form of `exists`.
    Object.defineProperties(recorded, Object.getOwnPropertyDescriptors(original));
    originals.push([on, name, original]);
    on[name] = recorded;
  };
  for (const [name, pathsOf] of Object.entries(READERS)) {
    for (const form of [name, `${name}Sync`]) replace(fs as unknown as Functions, form, pathsOf);
    replace(fs.promises as unknown as Functions, name, pathsOf);
  }
  // The names other modules import from `node:fs` and `node:fs/promises`.
  syncBuiltinESMExports();
  return () => {
    for (const [on, name, original] of originals) on[name] = original;
    syncBuiltinESMExports();
  };
}

function add(to: Recording, file: string): void {
  if (inFolders(file, to.others)) {
    to.read.add(path.resolve(file));
    return;
  }
  const inside = repositoryPath(file, to.root, to.ignore);
  if (inside !== null) to.read.add(inside);
}

/**
 * Runs `run` and lists, sorted and repo-relative, every file and folder of the repository it read,
 * listed or looked for through `fs`, there or not. Packages, `pipeline/out/`, `pipeline/.cache/`
 * and the `ignore` folders are left out; a file of the `others` folders is listed by its absolute
 * path, wherever it is. `fs` is as it was once this settles, also when `run`
 * throws. One recording at a time: a second one throws.
 */
export async function recordReads<T>(
  a: { root: string } & ReadFolders,
  run: () => Promise<T>
): Promise<{ value: T; read: string[] }> {
  if (recording) throw new Error('file reads are already being recorded');
  const mine: Recording = { ...a, read: new Set() };
  recording = mine;
  const putBack = standIn((file) => add(mine, file));
  try {
    const value = await run();
    return { value, read: [...mine.read].sort() };
  } finally {
    putBack();
    recording = null;
  }
}

/** The folders of the recording that runs now, for a worker to record its own thread by. */
export function recordedFolders(): ReadFolders {
  return { ignore: recording?.ignore ?? [], others: recording?.others ?? [] };
}

/** Adds what a worker's own recording listed; a thread's `fs` is its own. */
export function noteReads(paths: readonly string[]): void {
  const to = recording;
  if (to) for (const file of paths) add(to, path.resolve(to.root, file));
}

/** The files of `read` that are not `declared`; a fixture build may read the mini fixture. */
export function undeclaredReads(
  read: string[],
  declared: readonly string[],
  mode: BuildMode
): string[] {
  const known = new Set(declared);
  const free = (file: string) => mode === 'fixture' && file.startsWith(`${MINI}/`);
  return read.filter((file) => !known.has(file) && !free(file));
}

/** While reads are recorded, refuses a query that names a file of the repository. */
export function refuseUnseenQuery(sql: string): void {
  if (!recording) return;
  const { root, ignore: allowed, others } = recording;
  refuseRepositoryPath(sql, root, { allowed, others });
}

/** The same for a program, its arguments and the folder it runs in. */
export function refuseUnseenProgram(cmd: string, args: readonly string[], cwd?: string): void {
  if (!recording) return;
  const { root, ignore: allowed, others } = recording;
  if (cwd !== undefined) refuseRepositoryPath(path.resolve(cwd), root, { allowed, others });
  for (const arg of [cmd, ...args]) {
    // `--name=path`, `-ipath`, `a:b`
    for (const part of [arg, arg.replace(/^-\w/, ''), ...arg.split(/[=:,\s]+/)])
      refuseRepositoryPath(part, root, { allowed, others, cwd });
  }
}
