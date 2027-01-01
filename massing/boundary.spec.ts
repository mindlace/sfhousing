import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { keyFiles } from '../pipeline/lib/version';
import { importsOf as importsOfIn } from '../reference/lib/imports';
import { repoRoot, sameFile, tsFilesUnder, under } from './test/walk';

/** Every .ts file under the roots; the walks of pipeline/ skip its cache and output. */
const filesUnder = (roots: string[]): string[] => roots.flatMap(tsFilesUnder);

const importsOf = (rel: string, text?: string): string[] => importsOfIn(repoRoot, rel, text);

const FROM_SRC_DIRS = ['src/lib/generator', 'src/lib/sim/choice', 'src/lib/solids'];
const FROM_SRC_FILES = ['src/lib/data/parcel.ts', 'src/lib/plan/types.ts'];
const FROM_PIPELINE_FILES = [
  'pipeline/lib/duck.ts',
  'pipeline/lib/lock.ts',
  'pipeline/lib/cache-root.ts',
  'pipeline/lib/raw-rows.ts',
  'pipeline/lib/build-error.ts',
  'pipeline/lib/road-lots.ts',
  // the chosen outlines the boxes stand on, and their gate
  'pipeline/lib/outlines/artifact.ts',
  'pipeline/lib/outlines/gate.ts',
  'pipeline/sources/normalise.ts'
];

function allowed(target: string, isSpec: boolean): boolean {
  if (FROM_SRC_DIRS.some((d) => under(target, d))) return true;
  if (FROM_SRC_FILES.concat(FROM_PIPELINE_FILES).some((f) => sameFile(target, f))) return true;
  return (
    isSpec &&
    (sameFile(target, 'pipeline/lib/version.ts') ||
      sameFile(target, 'reference/lib/imports.ts') ||
      sameFile(target, 'src/lib/map/mesh/glb.ts'))
  );
}

function offending(files: string[], text?: string): string[] {
  const bad: string[] = [];
  for (const f of files) {
    const isSpec = f.endsWith('.spec.ts');
    for (const t of importsOf(f, text)) {
      const guarded = !under(t, 'massing');
      if (guarded && !allowed(t, isSpec)) bad.push(`${f} -> ${t}`);
    }
  }
  return bad;
}

const importsMassing = (f: string): boolean => importsOf(f).some((t) => under(t, 'massing'));

describe("the massing judge's boundaries", () => {
  it('stays outside the dataset version', () => {
    expect(keyFiles(repoRoot).filter((f) => f.startsWith('massing/'))).toEqual([]);
    const walked = filesUnder(['src', 'pipeline']);
    expect(walked.length).toBeGreaterThan(100);
    expect(walked.filter(importsMassing)).toEqual([]);
  });

  it('imports only the generator, building choice and pipeline readers', () => {
    const files = filesUnder(['massing']).filter((f) => !f.endsWith('.spec.ts'));
    expect(files.length).toBeGreaterThan(0);
    expect(offending(files)).toEqual([]);
  });

  it('refuses an import outside the lists', () => {
    // Specifiers built from parts, so this file's own text holds none the scan would refuse.
    const q = (spec: string) => `'${spec}'`;
    const from = (spec: string) => offending(['massing/x.ts'], 'import { a } from ' + q(spec));
    expect(from('../src/lib/map/layers')).toEqual(['massing/x.ts -> src/lib/map/layers']);
    expect(from('../pipeline/steps/build')).toEqual(['massing/x.ts -> pipeline/steps/build']);
    expect(from('../reference/lib/store')).toEqual(['massing/x.ts -> reference/lib/store']);
    expect(from('../scripts/reach-check')).toEqual(['massing/x.ts -> scripts/reach-check']);
    expect(from('../src/lib/generator/forms')).toEqual([]);
    expect(from('../src/lib/sim/choice/options')).toEqual([]);
    expect(from('../pipeline/lib/duck')).toEqual([]);
  });

  it("lets a spec, never other code, read the map's glb reader", () => {
    const q = (spec: string) => `'${spec}'`;
    const text = 'import { a } from ' + q('../../src/lib/map/mesh/glb');
    expect(offending(['massing/mesh/x.spec.ts'], text)).toEqual([]);
    expect(offending(['massing/mesh/x.ts'], text)).toEqual([
      'massing/mesh/x.ts -> src/lib/map/mesh/glb'
    ]);
    const other = 'import { a } from ' + q('../../src/lib/map/mesh/lot-control');
    expect(offending(['massing/mesh/x.spec.ts'], other)).toEqual([
      'massing/mesh/x.spec.ts -> src/lib/map/mesh/lot-control'
    ]);
  });

  it('holds no image under massing/', () => {
    const tracked = execFileSync(
      'git',
      ['ls-files', '-z', '--cached', '--others', '--exclude-standard', 'massing'],
      {
        cwd: repoRoot,
        encoding: 'utf8'
      }
    )
      .split('\0')
      .filter(Boolean);
    expect(tracked.length).toBeGreaterThan(0);
    expect(tracked.filter((f) => /\.(png|jpe?g|tiff?|webp)$/i.test(f))).toEqual([]);
  });
});
