// The code that a kept result depends on (kept.ts), found by its imports, so that no list of files
// can go out of date.
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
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
 * sha256 of the code that `entries` run: every module reached by import, as it runs, the version
 * of each package that is installed for the file that imports it, and Node's major version. A file
 * that the code opens by its path is not seen: what it says belongs in the work's input.
 *
 * Call it first thing in a command, before any long read. It reads the files as they are now, and
 * the process runs them as they were when it started: after an edit in between, the old code's
 * results would be kept under the new code's hash.
 */
export function keptCodeHash(repoRoot: string, entries: readonly string[]): string {
  const read = treeReader(repoRoot);
  const files: Record<string, string> = {};
  for (const file of importClosure(repoRoot, entries, read)) {
    files[file] = asItRuns(file, read(file)!.toString());
  }
  const packages: Record<string, Record<string, string>> = {};
  for (const [file, text] of Object.entries(files)) {
    for (const name of importedPackages([file], () => text)) {
      const version = versionIn(dirname(join(repoRoot, file)), name);
      if (version === null) {
        throw new Error(`${name}, which ${file} imports, is not installed: run npm install`);
      }
      (packages[file] ??= {})[name] = version;
    }
  }
  const node = process.versions.node.split('.')[0];
  return createHash('sha256').update(canonicalJson({ files, packages, node })).digest('hex');
}
