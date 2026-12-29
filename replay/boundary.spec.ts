import { readdirSync, readFileSync, statSync } from 'node:fs';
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

/** The text without the imports and exports of types, which bring no data. */
const valueImports = (text: string): string =>
  text.replace(
    /^(?:import|export)\s+type\s+(?:\{[^}]*\}|\*(?:\s+as\s+\w+)?|\w+)\s+from\s+(['"])[^'"\n]+\1;?/gm,
    ''
  );

/** The text without its block comments and the lines that are a comment. */
const codeOf = (text: string): string => text.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');

const read = (file: string): string => readFileSync(join(repoRoot, file), 'utf8');
const isFile = (path: string): boolean =>
  statSync(join(repoRoot, path), { throwIfNoEntry: false })?.isFile() ?? false;
const isCode = (file: string): boolean => file.endsWith('.ts') && !file.endsWith('.spec.ts');

/** The files under the folders and all they import of replay/, followed to the end. */
function reachedBy(folders: string[]): string[] {
  const reached = new Set(folders.flatMap(tsFilesUnder).filter(isCode));
  // A set gives what is added to it as it is walked.
  for (const file of reached) {
    if (!isCode(file)) continue;
    for (const target of importsOf(repoRoot, file, valueImports(read(file)))) {
      if (!under(target, 'replay')) continue;
      const found = [target, `${target}.ts`, `${target}/index.ts`].find(isFile);
      if (!found) throw new Error(`${file}: an import of ${target} resolves to no file`);
      reached.add(found);
    }
  }
  return [...reached].sort();
}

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

describe('what an engine cannot reach', () => {
  // Followed through imports of values; a type brings no data.
  const reached = reachedBy([
    'replay/engines',
    'replay/today',
    'replay/guesses',
    'replay/law',
    'replay/run'
  ]);

  it('is followed far enough to matter', () => {
    expect(reached).toContain('replay/market/recorded.ts');
    expect(reached).toContain('replay/lots/facts.ts');
  });

  it('has no sale by lot in it, nor the code that gathers the market', () => {
    const kept = (f: string) => under(f, 'replay/sales') || f === 'replay/market/gather.ts';
    expect(reached.filter(kept)).toEqual([]);
  });

  // What an engine's own text may not name: each is a way to a file of the record or of the sales.
  const opens = /node:fs|data\/sales|history\/store|reference\/lib\/store|office-allocations/;

  it('opens no file by its own hand', () => {
    const own = ['replay/engines', 'replay/today', 'replay/law']
      .flatMap(tsFilesUnder)
      .filter(isCode);
    expect(own.length).toBeGreaterThan(10);
    expect(own.filter((f) => opens.test(codeOf(read(f))))).toEqual([]);
  });

  it("would see the record's own reader named", () => {
    const brought = 'import { readJson } from ' + "'../../reference/lib/store'";
    expect(opens.test(codeOf(brought))).toBe(true);
  });

  it('would see a sale by lot brought in', () => {
    const brought = 'import { readSales } from ' + "'../sales/by-lot'";
    expect(importsOf(repoRoot, 'replay/engines/x.ts', valueImports(brought))).toEqual([
      'replay/sales/by-lot'
    ]);
    expect(valueImports('import type { Sale } from ' + "'../sales/by-lot';")).not.toContain(
      'by-lot'
    );
    // Only the import of a type goes, not a value's on the next line.
    expect(valueImports('import type {\n  Sale\n} from ' + `'./x';\n${brought}`)).toBe(
      `\n${brought}`
    );
  });
});
