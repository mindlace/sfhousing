// The code that a kept result depends on (kept.ts), found by its imports, so that no list of files
// can go out of date.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { importClosure, importedPackages, treeReader } from './import-closure';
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
 * of each package from package-lock.json, and Node's major version. A file that the code opens by
 * its path is not seen: what it says belongs in the work's input.
 */
export function keptCodeHash(repoRoot: string, entries: readonly string[]): string {
  const read = treeReader(repoRoot);
  const files: Record<string, string> = {};
  for (const file of importClosure(repoRoot, entries, read)) {
    files[file] = asItRuns(file, read(file)!.toString());
  }
  const locked = (
    JSON.parse(readFileSync(join(repoRoot, 'package-lock.json'), 'utf8')) as {
      packages: Record<string, { version?: string }>;
    }
  ).packages;
  const packages: Record<string, string | null> = {};
  for (const name of importedPackages(Object.keys(files), (file) => files[file])) {
    packages[name] = locked[`node_modules/${name}`]?.version ?? null;
  }
  const node = process.versions.node.split('.')[0];
  return createHash('sha256').update(canonicalJson({ files, packages, node })).digest('hex');
}
