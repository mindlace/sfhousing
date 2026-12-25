import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { GROUPS, SHARED } from '../groups/declare';
import { importClosure, importedPackages } from '../lib/import-closure';
import { runtimeModules } from './helpers/import-walk';

const REPO_ROOT = resolve(import.meta.dirname, '../..');

/** The closure of `a.ts` in a tree that holds only `files`. */
const closureOf = (files: Record<string, string>): string[] =>
  importClosure('/nowhere', ['a.ts'], (path) => files[path] ?? null);

/** The first argument, as written, of each call in `file` that starts a program: sorted, once. */
function programsOf(file: string): string[] {
  const source = ts.createSourceFile(
    file,
    readFileSync(join(REPO_ROOT, file), 'utf8'),
    ts.ScriptTarget.Latest,
    true
  );
  const programs = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression.getText();
      if (/^(exec|(\w+\.)?(run|execSync|execFile|execFileSync|spawn|spawnSync|fork))$/.test(callee))
        programs.add(node.arguments[0].getText());
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return [...programs].sort();
}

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

  it('takes the .ts beside a .js of the same name, as tsx does', () => {
    expect(
      closureOf({
        'a.ts': "import './m.js';\nimport './n';\nimport './p.js';\nimport './d/';\n",
        'm.js': '',
        'm.ts': "import './deep';\n",
        'n.js': '',
        'n.ts': '',
        'p.js': '',
        'p.tsx': "import './deep';\n",
        'd/index.js': '',
        'd/index.ts': '',
        'deep.ts': ''
      })
    ).toEqual(['a.ts', 'd/index.ts', 'deep.ts', 'm.ts', 'n.ts', 'p.tsx']);
  });

  it('follows the imports of a .js that has no .ts', () => {
    expect(
      closureOf({ 'a.ts': "import './m.js';\n", 'm.js': "import './deep.js';\n", 'deep.js': '' })
    ).toEqual(['a.ts', 'deep.js', 'm.js']);
  });

  it('stops at an import that names no file, and at an entry that is not there', () => {
    expect(() => closureOf({ 'a.ts': "import './gone.js';\n" })).toThrow(
      'unresolved import ./gone.js in a.ts'
    );
    expect(() => closureOf({})).toThrow('no a.ts');
  });
});

describe('importedPackages', () => {
  it('names each package once, by scope and name, and no built-in, type or own module', () => {
    const files: Record<string, string> = {
      'a.ts': [
        "import { DuckDBInstance } from '@duckdb/node-api';",
        "import { z } from 'zod/v4';",
        "import type { T } from 'typescript';",
        "import fs from 'node:fs';",
        "import { join } from 'path';",
        "import { b } from './b';",
        "import { c } from '$lib/c';"
      ].join('\n'),
      'b.ts': "import { z } from 'zod';\n",
      'rows.json': '"import x from \'sharp\'"'
    };
    expect(importedPackages(Object.keys(files), (file) => files[file])).toEqual([
      '@duckdb/node-api',
      'zod'
    ]);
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

  it('starts only the programs listed here', () => {
    const texts = closure
      .filter((f) => f.endsWith('.ts'))
      .map((f) => [f, readFileSync(join(REPO_ROOT, f), 'utf8')] as const);
    const importers = (from: RegExp) => texts.filter(([, t]) => from.test(t)).map(([f]) => f);
    expect(importers(/child_process/)).toEqual(['pipeline/lib/exec.ts', 'pipeline/steps/tiles.ts']);
    expect(importers(/from '[^']*\/exec(\.js)?'/)).toEqual(['pipeline/steps/tiles.ts']);
    // tile-join comes with tippecanoe, the pinned tool the map declares; tar unpacks the locked
    // fonts; pmtiles is started by z12TileBytes, which only the invariants call.
    expect(programsOf('pipeline/steps/tiles.ts')).toEqual([
      "'pmtiles'",
      "'tar'",
      "'tile-join'",
      "'tippecanoe'"
    ]);
    // exec.ts starts what it is given, and `which`.
    expect(programsOf('pipeline/lib/exec.ts')).toEqual(["'which'", 'cmd']);
    expect(texts.filter(([, t]) => /\bz12TileBytes\b/.test(t)).map(([f]) => f)).toEqual([
      'pipeline/steps/tiles.ts'
    ]);
    expect(GROUPS.map.tools).toEqual(['tippecanoe']);
  });
});
