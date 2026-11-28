import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../../../..');
const SKIP_DIRS = new Set(['node_modules', 'test', 'fixtures', 'out', '.svelte-kit']);

function tsFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.isDirectory()) return SKIP_DIRS.has(e.name) ? [] : tsFiles(join(dir, e.name));
    const ok = /\.(ts|js|svelte)$/.test(e.name) && !/\.(spec|test)\.(ts|js)$/.test(e.name);
    return ok ? [join(dir, e.name)] : [];
  });
}

describe('the per-step choice columns', () => {
  it('no code but precomputeOf reads byStep', () => {
    const files = ['src/lib', 'src/routes', 'scripts', 'pipeline'].flatMap((d) =>
      tsFiles(join(ROOT, d))
    );
    expect(files.length).toBeGreaterThan(100);
    const hits = files
      .filter((f) => /\bbyStep\b/.test(readFileSync(f, 'utf8')))
      .map((f) => relative(ROOT, f));
    expect(hits).toEqual(['src/lib/sim/world/input/build.ts']);
  });
});
