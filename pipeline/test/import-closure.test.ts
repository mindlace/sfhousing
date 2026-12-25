import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { GROUPS, SHARED } from '../groups/declare';
import { importClosure } from '../lib/import-closure';
import { runtimeModules } from './helpers/import-walk';

const REPO_ROOT = resolve(import.meta.dirname, '../..');

/** The closure of `a.ts` in a tree that holds only `files`. */
const closureOf = (files: Record<string, string>): string[] =>
  importClosure('/nowhere', ['a.ts'], (path) => files[path] ?? null);

describe('importClosure', () => {
  it('lists the entries and what they reach, sorted', () => {
    expect(
      closureOf({
        'a.ts': "import { z } from './lib/z.js';\nimport './b';\nimport fs from 'node:fs';\n",
        'b.ts': "export { a } from './a';\nimport { x } from 'zod';\n",
        'lib/z.ts': 'export const z = 1;\n',
        'lib/unused.ts': 'export const u = 1;\n'
      })
    ).toEqual(['a.ts', 'b.ts', 'lib/z.ts']);
  });

  it('resolves $lib, a folder and import(), and stops at JSON', () => {
    expect(
      closureOf({
        'a.ts': "import { g } from '$lib/geo';\nconst later = () => import('./rows.json');\n",
        'src/lib/geo/index.ts': 'export * from "./area.js";\n',
        'src/lib/geo/area.ts': 'export const g = 1;\n',
        'rows.json': '{ "text": "import x from \'./missing\'" }'
      })
    ).toEqual(['a.ts', 'rows.json', 'src/lib/geo/area.ts', 'src/lib/geo/index.ts']);
  });

  it('skips imports and exports of types only, on one line or several', () => {
    expect(
      closureOf({
        'a.ts': [
          "import type { T } from './t';",
          "import type D from './t';",
          "import type * as All from './t';",
          'import type {',
          '  One,',
          '  Two',
          "} from './t';",
          "export type { T } from './t';",
          "export type * from './t';",
          'export type Local = { from: string };',
          "import { b } from './b';"
        ].join('\n'),
        'b.ts': ''
      })
    ).toEqual(['a.ts', 'b.ts']);
  });

  it('counts an import that names types among braces, and one of a value named type', () => {
    const files = { 'b.ts': '', 'c.ts': '' };
    const text = "import { type B } from './b';\nimport type from './c';\n";
    expect(closureOf({ 'a.ts': text, ...files })).toEqual(['a.ts', 'b.ts', 'c.ts']);
  });

  it('stops at an import that names no file, and at an entry that is not there', () => {
    expect(() => closureOf({ 'a.ts': "import './gone.js';\n" })).toThrow(
      'unresolved import ./gone.js in a.ts'
    );
    expect(() => closureOf({})).toThrow('no a.ts');
  });
});

describe('what the parts of the build run', () => {
  const entries = [
    ...SHARED.entries,
    ...GROUPS.simulation.entries,
    ...GROUPS.map.entries,
    'pipeline/steps/manifest.ts'
  ];
  const closure = importClosure(REPO_ROOT, entries);

  it('covers every module the TypeScript compiler says the groups run', () => {
    const run = runtimeModules(REPO_ROOT, entries, () => true);
    expect(run.size).toBeGreaterThan(200);
    for (const m of run) expect(closure).toContain(m);
  });

  it('only the options step loads code the walk cannot see, and its worker is an entry', () => {
    const hidden = closure.filter(
      (f) =>
        f.endsWith('.ts') &&
        /\bnew Worker\(|\bimport\((?!['"])|\bcreateRequire\(|\bfork\(/.test(
          readFileSync(join(REPO_ROOT, f), 'utf8')
        )
    );
    expect(hidden).toEqual(['pipeline/steps/options.ts']);
    expect(GROUPS.simulation.entries).toContain('pipeline/steps/options-worker.ts');
  });

  it('starts no program but tippecanoe and tar', () => {
    const starters = closure.filter(
      (f) => f.endsWith('.ts') && readFileSync(join(REPO_ROOT, f), 'utf8').includes('child_process')
    );
    // tiles.ts runs tippecanoe, a pinned tool of the map, and tar on the locked fonts.
    expect(starters).toEqual(['pipeline/lib/exec.ts', 'pipeline/steps/tiles.ts']);
    const runners = closure.filter(
      (f) =>
        f.endsWith('.ts') &&
        /from '[^']*\/exec(\.js)?'/.test(readFileSync(join(REPO_ROOT, f), 'utf8'))
    );
    expect(runners).toEqual(['pipeline/steps/tiles.ts']);
  });
});
