import { readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { keyFiles } from '../pipeline/lib/version';
import { importsOf } from '../reference/lib/imports';
import { PLUMBING } from '../reference/lib/plumbing';

const repoRoot = resolve(import.meta.dirname, '..');

/** Every .ts file under a root; pipeline's cache and output are left out. */
const tsFilesUnder = (root: string): string[] =>
  readdirSync(join(repoRoot, root), { withFileTypes: true }).flatMap((e) => {
    const path = `${root}/${e.name}`;
    if (e.isDirectory()) {
      return e.name === '.cache' || e.name === 'out' ? [] : tsFilesUnder(path);
    }
    return path.endsWith('.ts') ? [path] : [];
  });

const under = (target: string, dir: string): boolean => target.startsWith(`${dir}/`);

/** The record, the plumbing and the market terms: what all of replay/ may read. */
const ANYWHERE_DIRS = ['replay', 'reference/lib', 'reference/history'];
const ANYWHERE_FILES = [...PLUMBING, 'pipeline/enrichment/market.json'];
/** Today's engine, which only replay/today/ may import. */
const ENGINE_DIRS = ['src', 'scripts'];
/** What a spec also reads, to hold these boundaries. */
const SPEC_FILES = ['pipeline/lib/version'];

function allowed(file: string, target: string): boolean {
  const names = (f: string) => f === target || f === `${target}.ts`;
  if (ANYWHERE_DIRS.some((d) => under(target, d)) || ANYWHERE_FILES.some(names)) return true;
  if (under(file, 'replay/today') && ENGINE_DIRS.some((d) => under(target, d))) return true;
  return file.endsWith('.spec.ts') && SPEC_FILES.includes(target);
}

const offending = (files: string[], text?: string): string[] =>
  files.flatMap((f) =>
    importsOf(repoRoot, f, text)
      .filter((t) => !allowed(f, t))
      .map((t) => `${f} -> ${t}`)
  );

// Specifiers built from parts, so this file's own text holds none the scan would refuse.
const from = (file: string, spec: string): string[] =>
  offending([file], 'import { a } from ' + `'${spec}'`);

describe("the replay's boundaries", () => {
  it('stays outside the dataset version', () => {
    expect(keyFiles(repoRoot).filter((f) => f.startsWith('replay/'))).toEqual([]);
  });

  it('is imported by nothing in src, pipeline, reference or massing', () => {
    const walked = ['src', 'pipeline', 'reference', 'massing'].flatMap(tsFilesUnder);
    expect(walked.length).toBeGreaterThan(100);
    const importsReplay = (f: string) => importsOf(repoRoot, f).some((t) => under(t, 'replay'));
    expect(walked.filter(importsReplay)).toEqual([]);
  });

  it('imports only the record, plumbing and, in replay/today, the engine', () => {
    const files = tsFilesUnder('replay');
    expect(files.length).toBeGreaterThan(0);
    expect(offending(files)).toEqual([]);
  });

  it('refuses an import outside the lists', () => {
    expect(from('replay/x.ts', '../src/lib/sim/world/world')).toEqual([
      'replay/x.ts -> src/lib/sim/world/world'
    ]);
    expect(from('replay/x.ts', '../scripts/record-check')).toEqual([
      'replay/x.ts -> scripts/record-check'
    ]);
    expect(from('replay/today/x.ts', '../../src/lib/sim/world/world')).toEqual([]);
    expect(from('replay/x.ts', '../reference/lib/store')).toEqual([]);
    expect(from('replay/x.ts', '../pipeline/lib/version')).toEqual([
      'replay/x.ts -> pipeline/lib/version'
    ]);
    expect(from('replay/x.ts', '../pipeline/enrichment/market.json')).toEqual([]);
  });
});
