// The code that a kept result depends on (kept.ts), found by its imports, so that no list of files
// can go out of date.
import { createHash } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import ts from 'typescript';
import { importClosure, importedPackages, treeReader } from './import-closure';
import { versionIn } from './installed-packages';
import { canonicalJson } from './lock';

/** The file's code without its types and comments; a file that is not TypeScript as it is. */
function asItRuns(file: string, source: string): string {
  if (!/\.[cm]?tsx?$/.test(file)) return source;
  return ts.transpileModule(source, {
    fileName: file,
    compilerOptions: {
      removeComments: true,
      target: ts.ScriptTarget.ESNext,
      module: ts.ModuleKind.ESNext
    }
  }).outputText;
}

/**
 * Throws when `file` changed after `started`. By its ctime: a file moved into place keeps its old
 * mtime. The error has no stack, since a command prints one where there is one
 * (exit-when-written.ts), and this is for whoever ran it.
 */
function refuseIfChanged(repoRoot: string, file: string, started: number): void {
  if (statSync(join(repoRoot, file)).ctimeMs <= started) return;
  const refusal = new Error(`${file} changed since this command started: run it again`);
  refusal.stack = refusal.message;
  throw refusal;
}

/** The package.json that `versionIn` reads for a package that is installed. */
function manifestOf(from: string, name: string): string {
  const file = join(from, 'node_modules', name, 'package.json');
  return existsSync(file) ? file : manifestOf(dirname(from), name);
}

/**
 * sha256 of the code that `entries` run: every module reached by import, as it runs, the version
 * of each package that is installed for the file that imports it, and Node's major version. A file
 * that the code opens by its path is not seen: what it says belongs in the work's input.
 *
 * The process runs the code as it was when it started, and a command may wait for its turn before
 * it calls this. So it refuses a file or an installed package that changed after `started`: the old
 * code's results would be kept under the new code's hash.
 */
export function keptCodeHash(
  repoRoot: string,
  entries: readonly string[],
  started: number = performance.timeOrigin
): string {
  const read = treeReader(repoRoot);
  const files: Record<string, string> = {};
  for (const file of importClosure(repoRoot, entries, read)) {
    files[file] = asItRuns(file, read(file)!.toString());
    refuseIfChanged(repoRoot, file, started);
  }
  const packages: Record<string, Record<string, string>> = {};
  for (const [file, text] of Object.entries(files)) {
    for (const name of importedPackages([file], () => text)) {
      const from = dirname(join(repoRoot, file));
      const version = versionIn(from, name);
      if (version === null) {
        throw new Error(`${name}, which ${file} imports, is not installed: run npm install`);
      }
      refuseIfChanged(repoRoot, relative(repoRoot, manifestOf(from, name)), started);
      (packages[file] ??= {})[name] = version;
    }
  }
  const node = process.versions.node.split('.')[0];
  return createHash('sha256').update(canonicalJson({ files, packages, node })).digest('hex');
}
