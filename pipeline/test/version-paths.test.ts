import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import chreode from '../../chreode.config';
import { keyFiles } from '../lib/version';
import { checksFiles } from '../steps/checks';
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
