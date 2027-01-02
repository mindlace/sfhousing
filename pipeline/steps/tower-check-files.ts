// What the tests of the hand-made towers read: what a pass of them is recorded under, and what draws
// signoff's sample of them (pipeline/test/tower-sample.ts).
import { globSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { TOWER_TESTS } from '../../vite.config.tower-tests';
import { importClosure, treeReader, type ReadFile } from '../lib/import-closure';
import { CITY_CODE_PATHS } from './towers-building';

/** What vite.config.ts runs before each of the tests. */
const SETUP = 'pipeline/test/setup-cache-root.ts';

/** What the tower tests read without importing it, beside the code of the city's tables: globs. */
export const TOWER_DATA = [
  'pipeline/outlines/answers.tsv',
  'pipeline/outlines/moves.tsv',
  'pipeline/sources.lock.json',
  'pipeline/towers/*.json'
];

/** The files `globs` name in the tree at `repoRoot`. */
const filesOf = (repoRoot: string, globs: readonly string[]): string[] =>
  globSync(globs, { cwd: repoRoot }).filter((f) => statSync(join(repoRoot, f)).isFile());

/**
 * What the tower tests read, sorted: the tests and all they import, `CITY_CODE_PATHS` and the files
 * of `TOWER_DATA`. Throws for a tree with no tower tests. pipeline/test/version-paths.test.ts holds
 * chreode's rules to it.
 */
export function towerCheckFiles(repoRoot: string, read: ReadFile = treeReader(repoRoot)): string[] {
  const tests = filesOf(repoRoot, TOWER_TESTS);
  if (tests.length === 0) throw new Error(`no tower tests under ${repoRoot}`);
  const cityCode = CITY_CODE_PATHS.flatMap((path) => [path, `${path}/**`]);
  return [
    ...new Set([
      ...importClosure(repoRoot, [...tests, SETUP], read),
      ...filesOf(repoRoot, [...cityCode, ...TOWER_DATA])
    ])
  ].sort();
}
