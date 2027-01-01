import { globSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import chreode from '../../chreode.config';
import viteConfig from '../../vite.config';
import { TOWER_TESTS } from '../../vite.config.tower-tests';
import { importClosure } from '../lib/import-closure';
import { keyFiles } from '../lib/version';
import { checksFiles } from '../steps/checks';
import { CITY_CODE_PATHS } from '../steps/towers-building';
import { runtimeModules } from './helpers/import-walk';

const REPO_ROOT = resolve(import.meta.dirname, '../..');

/** The steps signoff runs for a change of `file`: the first rule that matches it says. */
function triggersOf(file: string): readonly string[] | null {
  const matches = (glob: unknown): boolean => {
    if (typeof glob !== 'string') throw new Error('a rule matches by something but a glob');
    const pattern = glob
      .replace(/[.+^${}()|[\]\\?]/g, '\\$&')
      .replace(/\*\*\/|\*\*|\*/g, (m) => ({ '**/': '(?:.*/)?', '**': '.*', '*': '[^/]*' })[m] ?? m);
    return new RegExp(`^${pattern}$`).test(file);
  };
  const rule = (chreode.rules ?? []).find((r) => [r.match].flat().some(matches));
  return rule ? rule.triggers : null;
}

describe('the files the dataset version covers', () => {
  it('every file in a key matches a chreode rule with the dataset step', () => {
    const files = keyFiles(REPO_ROOT);
    expect(files.length).toBeGreaterThan(200);
    expect(files.filter((f) => !triggersOf(f)?.includes('dataset'))).toEqual([]);
    expect(triggersOf('pipeline/sources.lock.json')).toContain('dataset');
  });

  it('code that only checks or moves files, and tests, run no dataset step', () => {
    const covered = keyFiles(REPO_ROOT);
    for (const file of [
      'pipeline/groups/list-problems.ts',
      'pipeline/groups/published.ts',
      'pipeline/groups/saved.ts',
      'pipeline/lib/content-upload.ts',
      'pipeline/lib/copy-file.ts',
      'pipeline/lib/r2.ts',
      'pipeline/steps/checks.ts',
      'pipeline/steps/compare.ts',
      'pipeline/steps/upload.ts',
      'pipeline/steps/verify.ts',
      'pipeline/test/version.test.ts'
    ]) {
      expect(triggersOf(file), file).toEqual(['lint', 'check', 'unit', 'pipeline']);
      expect(covered).not.toContain(file);
    }
  });

  it("the checks' own scripts run test:pipeline, which holds what their key covers", () => {
    const scripts = checksFiles(REPO_ROOT).filter((f) => f.startsWith('scripts/'));
    expect(scripts).toContain('scripts/effect-audit-verdicts.ts');
    expect(scripts.filter((f) => !triggersOf(f)?.includes('pipeline'))).toEqual([]);
  });

  it("the assayer's program runs test:pipeline, whose assayer-commands runs it with its worker", () => {
    const program = [...filesOf(['rust/*/src/**/*.rs', 'rust/Cargo.lock']), 'scripts/assay'];
    expect(program).toContain('rust/assay/src/client.rs');
    expect(program.filter((f) => !triggersOf(f)?.includes('pipeline'))).toEqual([]);
  });

  it('the version chain imports node built-ins only, with .js extensions', () => {
    const chain = [...runtimeModules(REPO_ROOT, ['pipeline/lib/version.ts'], () => true)];
    expect(chain).toContain('pipeline/lib/group-key.ts');
    expect(chain).toContain('pipeline/groups/declare/map.ts');
    const odd = chain.flatMap((file) =>
      ts
        .preProcessFile(readFileSync(join(REPO_ROOT, file), 'utf8'), true, true)
        .importedFiles.map((i) => i.fileName)
        .filter((name) => !/^node:|^\.{1,2}\/.*\.js$/.test(name))
        .map((name) => `${name} in ${file}`)
    );
    expect(odd).toEqual([]);
  });
});

/** The files `globs` name, from the repository's root. */
const filesOf = (globs: readonly string[]): string[] =>
  globSync(globs, { cwd: REPO_ROOT }).filter((f) => statSync(join(REPO_ROOT, f)).isFile());

/** What the tower tests read without importing it. */
const TOWER_DATA = [
  'pipeline/outlines/answers.tsv',
  'pipeline/outlines/moves.tsv',
  'pipeline/sources.lock.json',
  'pipeline/towers/*.json'
];

describe('the tower tests, a project and a signoff step of their own', () => {
  it('every file the tower tests read runs test:towers', () => {
    const tests = filesOf(TOWER_TESTS);
    expect(tests).toHaveLength(10);
    const setup = 'pipeline/test/setup-cache-root.ts';
    const modules = importClosure(REPO_ROOT, [...tests, setup]);
    expect(modules).toContain('src/lib/solids/piece.ts');
    const cityCode = CITY_CODE_PATHS.flatMap((path) => filesOf([path, `${path}/**`]));
    const data = TOWER_DATA.flatMap((glob) => {
      const files = filesOf([glob]);
      expect(files, glob).not.toEqual([]);
      return files;
    });
    const read = [...new Set([...modules, ...cityCode, ...data])];
    const config = ['vite.config.ts', 'vite.config.tower-tests.ts'];
    expect([...read, ...config].filter((f) => !triggersOf(f)?.includes('towers'))).toEqual([]);
  });

  it('a change the towers cannot see leaves them out', () => {
    for (const file of [
      'src/lib/sim/world/world.ts',
      'pipeline/steps/check.ts',
      'pipeline/steps/build.ts',
      'pipeline/cli.ts'
    ]) {
      expect(filesOf([file]), file).toEqual([file]);
      expect(triggersOf(file), file).toContain('pipeline');
      expect(triggersOf(file), file).not.toContain('towers');
    }
  });

  it('a change of the rules runs this file', () => {
    expect(triggersOf('chreode.config.ts')).toContain('pipeline');
  });

  it('every pipeline test is in exactly one of the two projects', () => {
    const projects = (viteConfig.test?.projects ?? []).flatMap((p) =>
      typeof p === 'object' && 'test' in p && p.test ? [p.test] : []
    );
    const testsOf = (name: string): string[] => {
      const project = projects.find((p) => p.name === name);
      if (!project) throw new Error(`no project ${name}`);
      const { include = [], exclude = [] } = project;
      const left = new Set(filesOf(exclude));
      return filesOf(include).filter((f) => !left.has(f));
    };
    expect(testsOf('towers').sort()).toEqual(filesOf(TOWER_TESTS).sort());
    const all = filesOf(['pipeline/test/**/*.test.ts']);
    expect([...testsOf('pipeline'), ...testsOf('towers')].sort()).toEqual(all.sort());
  });
});
