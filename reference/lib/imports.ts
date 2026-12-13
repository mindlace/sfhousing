import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { CannotRun } from './cannot-run';
import { PLUMBING } from './plumbing';

const posix = (p: string): string => p.split(sep).join('/');

const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)(['"])([^'"\n]+)\1/g;

interface Specifier {
  spec: string;
  target: string;
  relative: boolean;
}

function specifiersOf(repoRoot: string, rel: string, text?: string): Specifier[] {
  const source = text ?? readFileSync(join(repoRoot, rel), 'utf8');
  const out: Specifier[] = [];
  for (const m of source.matchAll(SPECIFIER)) {
    const spec = m[2];
    if (spec === '$lib' || spec.startsWith('$lib/')) {
      out.push({ spec, target: 'src/lib' + spec.slice('$lib'.length), relative: false });
      continue;
    }
    if (!spec.startsWith('.')) continue;
    const target = posix(relative(repoRoot, resolve(dirname(join(repoRoot, rel)), spec)));
    out.push({ spec, target, relative: true });
  }
  return out;
}

/** Repo-relative targets of a file's relative import and export specifiers ($lib too). */
export function importsOf(repoRoot: string, rel: string, text?: string): string[] {
  return specifiersOf(repoRoot, rel, text).map((s) => s.target);
}

const isFile = (repoRoot: string, p: string): boolean =>
  existsSync(join(repoRoot, p)) && statSync(join(repoRoot, p)).isFile();

/**
 * The file an import target names: itself when it is a file (a .ts file, or a .json rule file),
 * else `<target>.ts`, else `<target>/index.ts`; null when there is none.
 */
function fileOf(repoRoot: string, target: string): string | null {
  for (const p of [target, `${target}.ts`, `${target}/index.ts`]) {
    if (isFile(repoRoot, p)) return p;
  }
  return null;
}

/**
 * The files the entries reach by relative import: files under reference/ are followed, a
 * PLUMBING file is listed and not followed, a *.spec.ts is never listed. Sorted, entries included.
 * A target outside reference/ that is not plumbing is listed and not followed (the boundary test
 * refuses one anyway). A relative import that resolves to a file that is not .ts is listed as that
 * file and not followed. A relative import from a file under reference/ that resolves to no file
 * is CannotRun: the key must not miss a file silently.
 */
export function closure(repoRoot: string, entries: string[]): string[] {
  const seen = new Set<string>();
  const queue = [...entries];
  while (queue.length > 0) {
    const file = queue.shift() as string;
    if (seen.has(file) || file.endsWith('.spec.ts')) continue;
    seen.add(file);
    if (!file.startsWith('reference/') || PLUMBING.includes(file) || !file.endsWith('.ts')) {
      continue;
    }
    for (const s of specifiersOf(repoRoot, file)) {
      const found = fileOf(repoRoot, s.target);
      if (!found) {
        if (s.relative) {
          throw new CannotRun(`${file}: the import '${s.spec}' resolves to no file`);
        }
        continue;
      }
      if (!seen.has(found)) queue.push(found);
    }
  }
  return [...seen].sort();
}
