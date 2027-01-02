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

/** The record, the sizes, the plumbing and the market terms: what all of replay/ may read. */
const ANYWHERE_DIRS = ['replay', 'reference/lib', 'reference/history'];
const ANYWHERE_FILES = [
  ...PLUMBING,
  'pipeline/enrichment/market.json',
  // The sizes as they are committed, their form and what several add up to.
  'reference/sizes/read.ts',
  'reference/sizes/form.ts',
  'reference/sizes/range.ts',
  // The code a command runs, and whether Node and its packages are as on main.
  'reference/runtime.ts'
];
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

/** The folders that hold engines. A new one goes here, so that what it imports is checked. */
const ENGINE_FOLDERS = ['replay/engines', 'replay/today'];
/** Those that hold none. The guesses are no engines: they are fitted from the record by design. */
const OTHER_FOLDERS = [
  'commands',
  'data',
  'guesses',
  'hand',
  'law',
  'lib',
  'lots',
  'market',
  'measures',
  'record',
  'run',
  'sales',
  'score',
  'start',
  'test'
].map((name) => `replay/${name}`);
/** It hands the record to the engines that test the score, on purpose, and no other answer. */
const GIVES_THE_RECORD = 'replay/engines/index.ts';
/**
 * The one file of an engine that may read committed data, and its one use: how lots were redrawn,
 * to put the start's lots on the lots of today's dataset, as its notes say.
 */
const READS_LOT_CHANGES = 'replay/today/engine.ts';
const LOT_CHANGES = "readData<LotChange>(join(REPO_ROOT, 'replay/data/lots'), 'changes')";

const START = 'the start its run is given';
const MARKET = 'market.month(at, city)';
const GIVEN = `${START}, ${MARKET} and laws`;
/** What no engine may import a value from, and what its run is given in its place. */
const ANSWERS: [target: RegExp, instead: string][] = [
  [/^replay\/record\//, START],
  [/^reference\/(history\/|sizes\/|lib\/(store|evidence|build)$)/, START],
  [/^replay\/lots\/(roll|parcels)$/, START],
  [/^replay\/start\/(office|standing|state)$/, START],
  [/^replay\/(commands|guesses)\//, GIVEN],
  [/^replay\/sales\//, `${START}, with each lot's lastSale`],
  [/^replay\/market\/(series|gather|office|hotels-and-shops)$/, MARKET],
  [/^replay\/law\/office-rules$/, 'laws.officeLaw(at)'],
  [/^replay\/lib\/(files|sources)$/, GIVEN],
  [/^(replay\/(hand|data)|pipeline\/enrichment)\/.*\.json$/, GIVEN]
];

/**
 * What an engine's file imports of the answers, a line each. A read as its module loads, or as the
 * engine is made, comes before the run, where during-run.ts refuses nothing.
 */
function answersIn(file: string, text = read(file)): string[] {
  return importsOf(repoRoot, file, valueImports(text)).flatMap((imported) => {
    const target = imported.replace(/\.ts$/, '');
    if (file === GIVES_THE_RECORD && target === 'replay/record/sites') return [];
    if (file === READS_LOT_CHANGES && target === 'replay/lib/files') return [];
    const found = ANSWERS.find(([answer]) => answer.test(target));
    return found ? [`${file} imports ${target}: use ${found[1]}`] : [];
  });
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

  it('lets the replay import read.ts, and no engine', () => {
    for (const name of ['read', 'form', 'range']) {
      const file = `reference/sizes/${name}`;
      expect(from('replay/x.ts', `../${file}`)).toEqual([]);
      const text = 'import { a } from ' + `'../../${file}';`;
      for (const engine of ['replay/engines/x.ts', 'replay/today/x.ts'])
        expect(answersIn(engine, text)).toEqual([`${engine} imports ${file}: use ${START}`]);
    }
    expect(from('replay/x.ts', '../reference/sizes/step')).toEqual([
      'replay/x.ts -> reference/sizes/step'
    ]);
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
  const opens =
    /['"](node:)?fs['"/]|data\/sales|history\/store|reference\/lib\/store|office-allocations/;

  const opensIn = (file: string, text = read(file)): string[] =>
    opens.test(codeOf(text)) ? [`${file} opens a file or names a way to one: use ${GIVEN}`] : [];

  it('opens no file by its own hand', () => {
    const own = [...ENGINE_FOLDERS, 'replay/law'].flatMap(tsFilesUnder).filter(isCode);
    expect(own.length).toBeGreaterThan(10);
    expect(own.flatMap((file) => opensIn(file))).toEqual([]);
  });

  it('says what an engine that opens a file is to use instead', () => {
    const opening = 'import { readFileSync } from ' + "'node:fs';";
    expect(opensIn('replay/engines/x.ts', opening)).toEqual([
      `replay/engines/x.ts opens a file or names a way to one: use ${GIVEN}`
    ]);
    expect(opensIn('replay/engines/x.ts', 'export const a = 1;')).toEqual([]);
  });

  it('would see a file opened, with node: and without', () => {
    for (const module of ['fs', 'node:fs', 'fs/promises', 'node:fs/promises'])
      expect(opens.test('import { readFileSync } from ' + `'${module}';`)).toBe(true);
    expect(opens.test("const offs = 'offs';")).toBe(false);
  });

  it('knows every folder of the replay, so that a new one of engines is checked', () => {
    const folders = readdirSync(join(repoRoot, 'replay'), { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => `replay/${e.name}`);
    const unknown = folders.filter((f) => ![...ENGINE_FOLDERS, ...OTHER_FOLDERS].includes(f));
    expect(unknown, 'add it to ENGINE_FOLDERS if it holds an engine').toEqual([]);
  });

  it('imports none of the answers, which it could read before its run', () => {
    const files = ENGINE_FOLDERS.flatMap(tsFilesUnder).filter(isCode);
    expect(files).toContain(GIVES_THE_RECORD);
    expect(files.flatMap((file) => answersIn(file))).toEqual([]);
  });

  it("reads committed data in one place, today's engine, the changes of lots alone", () => {
    const code = codeOf(read(READS_LOT_CHANGES));
    // The import and the use.
    expect(code.match(/\breadData\b/g)).toHaveLength(2);
    expect(code).toContain(LOT_CHANGES);
  });

  // Each gave its answer without a word before this was tested.
  it.each([
    ['the whole market', '../market/series', MARKET],
    ['what the market is gathered from', '../market/gather', MARKET],
    ['the offices read by hand', '../market/office', MARKET],
    ['the hotels and shops read by hand', '../market/hotels-and-shops', MARKET],
    ['every sale, from the roll', '../lots/roll', START],
    ['the parcel file', '../lots/parcels', START],
    ['the sales by lot', '../sales/by-lot', `${START}, with each lot's lastSale`],
    ['the record', '../record/read', START],
    ['the record with its sites', '../record/sites', START],
    ['the floor of the record', '../record/floor', START],
    ['the office approvals', '../record/office', START],
    ['what was held under the office limit', '../start/office', START],
    ['what stood on the day by later sources', '../start/standing', START],
    ['the start with what is held back', '../start/state', START],
    ['what the start is built from', '../commands/start', GIVEN],
    ['the record by a command', '../commands/homes-lines', GIVEN],
    ['the guesses, made from the record', '../guesses/readings', GIVEN],
    ['terms fitted to the record', '../guesses/work-model', GIVEN],
    ["the record's own files", '../../reference/lib/store', START],
    ["the history's manifests", '../../reference/history/store', START],
    ['the history of a project or a thing', '../../reference/history/read', START],
    ['the sizes', '../../reference/sizes/read', START],
    ['the claims of the record', '../../reference/lib/evidence', START],
    ['the sources read into claims', '../../reference/lib/build', START],
    ['a later law', '../law/office-rules', 'laws.officeLaw(at)'],
    ['any committed data', '../lib/files', GIVEN],
    ['any locked file', '../lib/sources', GIVEN],
    ['a hand file', '../hand/office-market.json', GIVEN],
    ['a data file', '../data/lots/manifest.json', GIVEN],
    ['the cost index', '../../pipeline/enrichment/market.json', GIVEN]
  ])('would see an engine import %s', (_what, spec, instead) => {
    const target = importsOf(repoRoot, 'replay/engines/x.ts', 'import a from ' + `'${spec}'`)[0];
    for (const file of ['replay/engines/x.ts', 'replay/today/x.ts']) {
      const said = [`${file} imports ${target}: use ${instead}`];
      expect(answersIn(file, 'import { a } from ' + `'${spec}';`)).toEqual(said);
      expect(answersIn(file, 'const a = await import(' + `'${spec}');`)).toEqual(said);
      expect(answersIn(file, 'import type { A } from ' + `'${spec}';`)).toEqual([]);
    }
  });

  it("lets today's engine import the reader of data, and nothing else of the answers", () => {
    expect(answersIn(READS_LOT_CHANGES, 'import { a } from ' + "'../lib/files';")).toEqual([]);
    expect(answersIn(READS_LOT_CHANGES, 'import { a } from ' + "'../market/series';")).toHaveLength(
      1
    );
  });

  it('lets the list of engines import the record, and nothing else of the answers', () => {
    const bring = (spec: string) => 'import { a } from ' + `'${spec}';`;
    expect(answersIn(GIVES_THE_RECORD, bring('../record/sites'))).toEqual([]);
    expect(answersIn(GIVES_THE_RECORD, bring('../market/series'))).toEqual([
      `${GIVES_THE_RECORD} imports replay/market/series: use ${MARKET}`
    ]);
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
