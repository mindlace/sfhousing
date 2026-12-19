import { readdirSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

export const repoRoot = resolve(__dirname, '..', '..');

const posix = (p: string): string => p.split(sep).join('/');

/** Repository-relative paths of the .ts files under `dir`, recursively; [] when it is missing. */
export function tsFilesUnder(dir: string): string[] {
  const found: string[] = [];
  const walk = (current: string): void => {
    for (const name of readdirSync(current)) {
      const full = join(current, name);
      const rel = posix(relative(repoRoot, full));
      if (name === 'node_modules') continue;
      if (rel === 'pipeline/.cache' || rel === 'pipeline/out') continue;
      if (statSync(full).isDirectory()) walk(full);
      else if (name.endsWith('.ts')) found.push(rel);
    }
  };
  try {
    if (!statSync(join(repoRoot, dir)).isDirectory()) return [];
  } catch {
    return [];
  }
  walk(join(repoRoot, dir));
  return found;
}

export const under = (target: string, dir: string): boolean =>
  target === dir || target.startsWith(dir + '/');

export const sameFile = (target: string, file: string): boolean =>
  target === file || target === file.replace(/\.ts$/, '');
