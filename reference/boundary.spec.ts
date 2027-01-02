import { execFileSync } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { keyFiles } from '../pipeline/lib/version';
import { CannotRun } from './lib/cannot-run';
import { GROUP_ENTRIES } from './group/key';
import { HISTORY_PROJECTS_ENTRIES, HISTORY_THINGS_ENTRIES } from './history/key';
import { closure, importsOf as importsOfIn } from './lib/imports';
import { EVIDENCE_ENTRIES } from './lib/key';
import { PLUMBING } from './lib/plumbing';
import { LOTS_ENTRIES } from './lots/key';
import { SIZES_ENTRIES } from './sizes/key';

const repoRoot = resolve(__dirname, '..');

/**
 * The one file beside the plumbing's users that may reach R2: it moves the record's files to and
 * from the private archive, and no step that makes committed data imports it.
 */
const ARCHIVE = { file: 'reference/archive.ts', may: 'pipeline/lib/r2.ts' };

/**
 * The one file that may hash its code as the pipeline does: `sizes lots` keeps what was read and
 * measured while the code that did it is the same. What the import brings in is in no made row.
 */
const KEPT_CODE = { file: 'reference/sizes/extract.ts', may: 'pipeline/lib/kept-code.ts' };

/** The one file that may follow imports as the pipeline does, past reference/; no key covers it. */
const UNCHANGED = { file: 'reference/unchanged.ts', may: 'pipeline/lib/import-closure.ts' };
const EXCEPTIONS = [ARCHIVE, KEPT_CODE, UNCHANGED];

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

const importsOf = (rel: string, text?: string): string[] => importsOfIn(repoRoot, rel, text);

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
      else if ((t === 'pipeline' || t.startsWith('pipeline/')) && !allowedFromPipeline(t, isSpec)) {
        if (EXCEPTIONS.some((e) => f === e.file && sameFile(t, e.may))) continue;
        bad.push(`${f} -> ${t}`);
      }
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

  it('lets the archive alone reach R2, and no key covers it or the comparison with main', () => {
    const r2 = "import { a } from '../pipeline/" + "lib/r2'";
    expect(offending([ARCHIVE.file], r2)).toEqual([]);
    expect(offending(['reference/x.ts'], r2)).toEqual([`reference/x.ts -> ${'pipeline/lib/r2'}`]);
    const keyed = [
      ...EVIDENCE_ENTRIES,
      ...LOTS_ENTRIES,
      ...GROUP_ENTRIES,
      ...HISTORY_THINGS_ENTRIES,
      ...HISTORY_PROJECTS_ENTRIES,
      ...SIZES_ENTRIES
    ];
    expect(closure(repoRoot, keyed)).not.toContain(ARCHIVE.file);
    expect(closure(repoRoot, keyed)).not.toContain(UNCHANGED.file);
  });

  it('lets the extract of the sizes alone hash its code as the pipeline does', () => {
    const keptCode = "import { a } from '../../pipeline/" + "lib/kept-code'";
    expect(offending([KEPT_CODE.file], keptCode)).toEqual([]);
    for (const other of ['reference/sizes/step.ts', 'reference/sizes/pieces.ts'])
      expect(offending([other], keptCode)).toEqual([`${other} -> ${'pipeline/lib/kept-code'}`]);
    const r2 = "import { a } from '../../pipeline/" + "lib/r2'";
    expect(offending([KEPT_CODE.file], r2)).toEqual([`${KEPT_CODE.file} -> ${'pipeline/lib/r2'}`]);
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
    expect(keyFiles(repoRoot).filter((f) => f.startsWith('reference/'))).toEqual([]);
    const walked = filesUnder(['pipeline', 'src']);
    expect(walked.length).toBeGreaterThan(100);
    expect(walked.filter(importsReference)).toEqual([]);
  });

  it('holds no image under reference/', () => {
    const tracked = execFileSync('git', ['ls-files', '-z', 'reference'], {
      cwd: repoRoot,
      encoding: 'utf8'
    })
      .split('\0')
      .filter(Boolean);
    expect(tracked.length).toBeGreaterThan(0);
    expect(tracked.filter((f) => /\.(png|jpe?g|tiff?|webp)$/i.test(f))).toEqual([]);
  });

  it('has a CannotRun that is an Error', () => {
    expect(new CannotRun('x')).toBeInstanceOf(Error);
  });
});
