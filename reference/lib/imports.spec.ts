import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { repoRoot } from '../test/fixture';
import { CannotRun } from './cannot-run';
import { closure, importsOf } from './imports';
import { PLUMBING } from './plumbing';

const temps: string[] = [];
afterEach(() => {
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});

/** A temp repo holding the given files (path: text). */
function tree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'imports-'));
  temps.push(root);
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), text);
  }
  return root;
}

const q = (spec: string) => `'${spec}'`;

describe('importsOf', () => {
  it('reads relative and $lib specifiers, static and dynamic, and skips packages', () => {
    const f = 'reference/x.ts';
    expect(importsOf(repoRoot, f, 'import { a } from ' + q('./lib/claim'))).toEqual([
      'reference/lib/claim'
    ]);
    expect(importsOf(repoRoot, f, 'export * from ' + q('../pipeline/cli'))).toEqual([
      'pipeline/cli'
    ]);
    expect(importsOf(repoRoot, f, 'await import(' + q('../pipeline/lib/raw') + ')')).toEqual([
      'pipeline/lib/raw'
    ]);
    expect(importsOf(repoRoot, f, 'import { z } from ' + q('zod'))).toEqual([]);
    expect(importsOf(repoRoot, f, 'import { a } from ' + q('$lib/x/y'))).toEqual(['src/lib/x/y']);
  });
});

describe('closure', () => {
  it('follows relative imports inside reference/ and stops at the plumbing', () => {
    const files = closure(repoRoot, ['reference/lib/build.ts']);
    expect(files).toEqual(
      expect.arrayContaining([
        'reference/lib/build.ts',
        'reference/lib/claim.ts',
        'reference/lib/store.ts',
        'pipeline/lib/lock.ts'
      ])
    );
    expect(files.filter((f) => f.startsWith('pipeline/') && !PLUMBING.includes(f))).toEqual([]);
    expect(files.filter((f) => f.endsWith('.spec.ts'))).toEqual([]);
    expect([...files].sort()).toEqual(files);
  });

  it('lists a plumbing file without following it, and never a spec', () => {
    const root = tree({
      'reference/a.ts': 'import { b } from ' + q('./b') + ';\nimport ' + q('./a.spec'),
      'reference/b.ts': 'import { c } from ' + q('../pipeline/lib/lock'),
      'reference/a.spec.ts': 'import { d } from ' + q('./d'),
      'reference/d.ts': '',
      'pipeline/lib/lock.ts': 'import { e } from ' + q('./not-followed'),
      'pipeline/lib/not-followed.ts': ''
    });
    expect(closure(root, ['reference/a.ts'])).toEqual([
      'pipeline/lib/lock.ts',
      'reference/a.ts',
      'reference/b.ts'
    ]);
  });

  it('cannot run when a relative import under reference/ resolves to no file', () => {
    const root = tree({
      'reference/a.ts': 'import { b } from ' + q('./b'),
      'reference/b.ts': 'import { gone } from ' + q('./gone')
    });
    expect(() => closure(root, ['reference/a.ts'])).toThrow(CannotRun);
    expect(() => closure(root, ['reference/a.ts'])).toThrow(/reference\/b\.ts.*\.\/gone/);
  });

  it('lists a relative import that resolves to a file that is not .ts, as that file', () => {
    const root = tree({
      'reference/a.ts': 'import rules from ' + q('./rules/r.json'),
      'reference/rules/r.json': '{}'
    });
    expect(closure(root, ['reference/a.ts'])).toEqual(['reference/a.ts', 'reference/rules/r.json']);
  });
});
