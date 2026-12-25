// Which files of the repository a module runs, read from the text of its imports: Node built-ins
// only, since the app's build loads this to compute the dataset version.
import fs from 'node:fs';
import path from 'node:path';

/** The bytes or text of a repo-relative file, or null when there is none. */
export type ReadFile = (file: string) => Buffer | string | null;

/** Reads each file under `repoRoot` once, so that what is walked is what is hashed. */
export function treeReader(repoRoot: string): ReadFile {
  const seen = new Map<string, Buffer | null>();
  return (file) => {
    const known = seen.get(file);
    if (known !== undefined) return known;
    let bytes: Buffer | null = null;
    try {
      bytes = fs.readFileSync(path.join(repoRoot, file));
    } catch (e) {
      const { code } = e as NodeJS.ErrnoException;
      if (code !== 'ENOENT' && code !== 'ENOTDIR' && code !== 'EISDIR') throw e;
    }
    seen.set(file, bytes);
    return bytes;
  };
}

/** `import type … from '…'` and `export type … from '…'`: nothing of them runs. */
const TYPES_ONLY =
  /\b(?:import|export)\s+type\s+(?:\{[^{}]*\}|\*(?:\s+as\s+[\w$]+)?|[\w$]+)\s+from\s*(['"]).+?\1/g;
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s*|\brequire\s*\(\s*)(['"])([^'"\n]+)\1/g;

/** The repo-relative path a relative or `$lib` specifier stands for, or null for a package. */
function targetOf(file: string, specifier: string): string | null {
  if (/^\$lib(\/|$)/.test(specifier)) return specifier.replace('$lib', 'src/lib');
  if (!specifier.startsWith('.')) return null;
  return path.posix.join(path.posix.dirname(file), specifier);
}

/**
 * Every file `entries` reach by import, themselves included: sorted, repo-relative. Packages are
 * left out, and what is not a `.ts` file (JSON) is listed but not read. The text is searched, not
 * parsed: an import that names only types among its braces is counted, and so is one in a comment.
 * Throws on a specifier that names no file.
 */
export function importClosure(
  repoRoot: string,
  entries: readonly string[],
  read: ReadFile = treeReader(repoRoot)
): string[] {
  const reached = new Set<string>(entries);
  // A set gives what is added to it while it is walked.
  for (const file of reached) {
    const source = read(file);
    if (source === null) throw new Error(`no ${file} under ${repoRoot}`);
    if (!file.endsWith('.ts')) continue;
    const text = source.toString().replace(TYPES_ONLY, '');
    for (const [, , specifier] of text.matchAll(SPECIFIER)) {
      const target = targetOf(file, specifier);
      if (target === null) continue;
      const found = [
        target,
        target.replace(/\.js$/, '.ts'),
        `${target}.ts`,
        `${target}/index.ts`
      ].find((f) => read(f) !== null);
      if (found === undefined) throw new Error(`unresolved import ${specifier} in ${file}`);
      reached.add(found);
    }
  }
  return [...reached].sort();
}
