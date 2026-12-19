import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { importsOf as importsOfIn } from '../../reference/lib/imports';
import { repoRoot, sameFile, tsFilesUnder, under } from '../test/walk';

const GUARDED_DIRS = ['massing/strategies', 'massing/sides', 'massing/layout', 'massing/pieces'];
const ALLOWED_DIRS = [
  'massing/geom',
  'massing/parts',
  'massing/strategies',
  'massing/sides',
  'massing/layout',
  'massing/pieces',
  'src/lib/generator',
  'src/lib/sim/choice'
];
const ALLOWED_FILES = [
  'massing/mesh/make.ts',
  'massing/mesh/types.ts',
  'massing/mesh/flatten.ts',
  'massing/mesh/open.ts',
  'massing/mesh/glb.ts',
  'massing/lib/rng.ts',
  'massing/population/types.ts',
  'massing/judge/fitted.ts',
  'src/lib/data/parcel.ts',
  'src/lib/plan/types.ts'
];
const TYPE_ONLY = ['massing/judge/library.ts'];

const TYPE_STATEMENT = /\b(?:import|export)\s+type\b[^;]*?\bfrom\s*(['"])[^'"\n]+\1/g;

const importsOf = (rel: string, text: string): string[] => importsOfIn(repoRoot, rel, text);

const listed = (target: string): boolean =>
  ALLOWED_DIRS.some((dir) => under(target, dir)) ||
  ALLOWED_FILES.some((file) => sameFile(target, file));

/** `file -> target` for each import the list refuses; a type-only import may name TYPE_ONLY files. */
function offending(files: string[], text?: (file: string) => string): string[] {
  const bad: string[] = [];
  for (const file of files) {
    const source = text ? text(file) : readSource(file);
    const typeStatements = source.match(TYPE_STATEMENT) ?? [];
    const valueTargets = importsOf(file, source.replace(TYPE_STATEMENT, ''));
    const typeTargets = importsOf(file, typeStatements.join('\n'));
    for (const target of valueTargets) {
      if (!listed(target)) bad.push(`${file} -> ${target}`);
    }
    for (const target of typeTargets) {
      if (!listed(target) && !TYPE_ONLY.some((only) => sameFile(target, only))) {
        bad.push(`${file} -> ${target}`);
      }
    }
  }
  return bad;
}

const readSource = (file: string): string => readFileSync(join(repoRoot, file), 'utf8');

const guardedFiles = (): string[] =>
  GUARDED_DIRS.flatMap(tsFilesUnder).filter((file) => !file.endsWith('.spec.ts'));

describe('what strategy code may import', () => {
  it('imports only geometry, parts, the library and each other', () => {
    expect(guardedFiles().length).toBeGreaterThan(0);
    expect(offending(guardedFiles())).toEqual([]);
  });

  it('allows no lab file that reaches a refused one itself', () => {
    // The copy test measures the strategy's own output through fitted.ts (a ruling); src/ files
    // import other src/ files, none of them the lab's inputs.
    const ruled = ['massing/judge/fitted.ts -> massing/measures'];
    const allowed = [
      ...ALLOWED_DIRS.flatMap(tsFilesUnder),
      ...ALLOWED_FILES.filter((file) => file.endsWith('.ts'))
    ].filter((file) => file.startsWith('massing/') && !file.endsWith('.spec.ts'));
    expect(allowed.length).toBeGreaterThan(guardedFiles().length);
    expect(offending(allowed).filter((line) => line.includes(' -> massing/'))).toEqual(ruled);
  });

  it('refuses the population, the folds, the measures, the forest and the sample', () => {
    // Specifiers built from parts, so this file's own text holds none the scan would refuse.
    const q = (s: string) => `'${s}'`;
    const from = (s: string, kw = 'import { a } from ') =>
      offending(['massing/strategies/x.ts'], () => kw + q(s));
    expect(from('../population/build')).toEqual([
      'massing/strategies/x.ts -> massing/population/build'
    ]);
    expect(from('../judge/folds')).toHaveLength(1);
    expect(from('../measures')).toHaveLength(1);
    expect(from('../judge/forest')).toHaveLength(1);
    expect(from('../test/sample.json')).toHaveLength(1);
    expect(from('../judge/library')).toHaveLength(1);
    expect(from('../judge/library', 'import type { a } from ')).toEqual([]);
    expect(from('../judge/folds', 'import type { a } from ')).toHaveLength(1);
    expect(from('../judge/library', 'import { type a } from ')).toHaveLength(1);
    expect(from('../mesh/models')).toEqual(['massing/strategies/x.ts -> massing/mesh/models']);
    expect(from('../mesh/make')).toEqual([]);
    expect(from('../geom/rings')).toEqual([]);
    expect(from('../judge/fitted')).toEqual([]);
  });
});
