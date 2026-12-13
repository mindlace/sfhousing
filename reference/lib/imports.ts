import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { PLUMBING } from './plumbing';

const posix = (p: string): string => p.split(sep).join('/');

const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)(['"])([^'"\n]+)\1/g;

/** Repo-relative targets of a file's relative import and export specifiers ($lib too). */
export function importsOf(repoRoot: string, rel: string, text?: string): string[] {
  const source = text ?? readFileSync(join(repoRoot, rel), 'utf8');
  const out: string[] = [];
  for (const m of source.matchAll(SPECIFIER)) {
    const spec = m[2];
    if (spec === '$lib' || spec.startsWith('$lib/')) {
      out.push('src/lib' + spec.slice('$lib'.length));
      continue;
    }
    if (!spec.startsWith('.')) continue;
    out.push(posix(relative(repoRoot, resolve(dirname(join(repoRoot, rel)), spec))));
  }
  return out;
}

/** The .ts file an import target names, or null when there is none. */
function tsFile(repoRoot: string, target: string): string | null {
  for (const p of [target, `${target}.ts`, `${target}/index.ts`]) {
    if (p.endsWith('.ts') && existsSync(join(repoRoot, p))) return p;
  }
  return null;
}

/**
 * The .ts files the entries reach by relative import: files under reference/ are followed, a
 * PLUMBING file is listed and not followed, a *.spec.ts is never listed. Sorted, entries included.
 * A target outside reference/ that is not plumbing is listed and not followed (the boundary test
 * refuses one anyway).
 */
export function closure(repoRoot: string, entries: string[]): string[] {
  const seen = new Set<string>();
  const queue = [...entries];
  while (queue.length > 0) {
    const file = queue.shift() as string;
    if (seen.has(file) || file.endsWith('.spec.ts')) continue;
    seen.add(file);
    if (!file.startsWith('reference/') || PLUMBING.includes(file)) continue;
    for (const target of importsOf(repoRoot, file)) {
      const ts = tsFile(repoRoot, target);
      if (ts && !seen.has(ts)) queue.push(ts);
    }
  }
  return [...seen].sort();
}
