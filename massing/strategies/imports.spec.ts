import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { importsOf as importsOfIn } from '../../reference/lib/imports';
import { repoRoot, sameFile, tsFilesUnder, under } from '../test/walk';

const GUARDED_DIRS = ['massing/strategies', 'massing/sides', 'massing/layout', 'massing/pieces'];
const ALLOWED_DIRS = [
  'massing/geom',
  'massing/parts',
  'massing/mesh',
  'massing/strategies',
  'massing/sides',
  'massing/layout',
  'massing/pieces',
  'src/lib/generator',
  'src/lib/sim/choice'
];
const ALLOWED_FILES = [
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
    expect(from('../geom/rings')).toEqual([]);
    expect(from('../judge/fitted')).toEqual([]);
  });
});
