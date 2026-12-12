import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PATHS } from '../pipeline/lib/version';
import { CannotRun } from './lib/cannot-run';
import { PLUMBING } from './lib/plumbing';

const repoRoot = resolve(__dirname, '..');

const posix = (p: string): string => p.split(sep).join('/');

/** Every .ts file under the roots; the walks of pipeline/ skip its cache and output. */
function filesUnder(roots: string[]): string[] {
  const found: string[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      const rel = posix(relative(repoRoot, full));
      if (name === 'node_modules') continue;
      if (rel === 'pipeline/.cache' || rel === 'pipeline/out') continue;
      if (statSync(full).isDirectory()) walk(full);
      else if (name.endsWith('.ts')) found.push(rel);
    }
  };
  for (const r of roots) walk(join(repoRoot, r));
  return found;
}

const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)(['"])([^'"\n]+)\1/g;

/** Repo-relative targets of a file's relative import and export specifiers, static and dynamic. */
function importsOf(rel: string, text?: string): string[] {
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

const sameFile = (target: string, file: string): boolean =>
  target === file || target === file.replace(/\.ts$/, '');

function allowedFromPipeline(target: string, isSpec: boolean): boolean {
  if (PLUMBING.some((f) => sameFile(target, f))) return true;
  return isSpec && sameFile(target, 'pipeline/lib/version.ts');
}

function offending(files: string[], text?: string): string[] {
  const bad: string[] = [];
  for (const f of files) {
    const isSpec = f.endsWith('.spec.ts');
    for (const t of importsOf(f, text)) {
      if (t === 'src/lib/sim' || t.startsWith('src/lib/sim/')) bad.push(`${f} -> ${t}`);
      else if ((t === 'pipeline' || t.startsWith('pipeline/')) && !allowedFromPipeline(t, isSpec))
        bad.push(`${f} -> ${t}`);
    }
  }
  return bad;
}

const importsReference = (f: string): boolean =>
  importsOf(f).some((t) => t === 'reference' || t.startsWith('reference/'));

describe("the record's boundaries", () => {
  it('imports nothing from src/lib/sim/ and from pipeline/ only the plumbing', () => {
    const files = filesUnder(['reference']);
    expect(files.length).toBeGreaterThan(0);
    expect(offending(files)).toEqual([]);
  });

  it('lists seven plumbing files that exist', () => {
    expect(PLUMBING).toHaveLength(7);
    expect(PLUMBING).toContain('pipeline/lib/build-error.ts');
    for (const f of PLUMBING) expect(statSync(join(repoRoot, f)).isFile()).toBe(true);
  });

  it('reads import and export specifiers, static and dynamic', () => {
    // Built from parts so this file's own text holds no specifier the scan would refuse.
    const f = 'reference/x.ts';
    const q = (spec: string) => `'${spec}'`;
    expect(importsOf(f, 'import { a } from ' + q('../src/lib/sim/world/step'))).toEqual([
      'src/lib/sim/world/step'
    ]);
    expect(importsOf(f, 'export * from ' + q('../pipeline/cli'))).toEqual(['pipeline/cli']);
    expect(importsOf(f, 'const m = await import(' + q('../pipeline/lib/raw') + ')')).toEqual([
      'pipeline/lib/raw'
    ]);
    expect(importsOf(f, 'import { z } from ' + q('zod'))).toEqual([]);
    expect(importsOf(f, 'import { a } from ' + q('$lib/sim/world/step'))).toEqual([
      'src/lib/sim/world/step'
    ]);
    expect(offending(['reference/x.ts'], 'import { a } from ' + q('$lib/sim/world/step'))).toEqual([
      'reference/x.ts -> src/lib/sim/world/step'
    ]);
    expect(allowedFromPipeline('pipeline/lib/version', false)).toBe(false);
    expect(allowedFromPipeline('pipeline/lib/version', true)).toBe(true);
    expect(allowedFromPipeline('pipeline/lib/raw', false)).toBe(true);
    expect(allowedFromPipeline('pipeline/cli', true)).toBe(false);
  });

  it('stays outside the dataset version', () => {
    expect(PATHS.filter((p) => p === 'reference' || p.startsWith('reference/'))).toEqual([]);
    const walked = filesUnder(['pipeline', 'src']);
    expect(walked.length).toBeGreaterThan(100);
    expect(walked.filter(importsReference)).toEqual([]);
  });

  it('has a CannotRun that is an Error', () => {
    expect(new CannotRun('x')).toBeInstanceOf(Error);
  });
});
