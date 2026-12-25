// The build records what a part reads while the part runs. A file read while a module loads, or
// kept in memory from an earlier part, is read outside that, so the groups' code must do neither.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GROUPS, SHARED } from '../groups/declare';
import { recordReads, undeclaredReads } from '../lib/file-reads';
import { groupFiles } from '../lib/group-key';
import { importClosure, treeReader } from '../lib/import-closure';

const REPO_ROOT = resolve(import.meta.dirname, '../..');
const FIXTURES = 'pipeline/test/fixtures/reads';

/** The files read through `fs` while the module `load` imports and all it imports are loaded. */
async function readWhileLoading(load: () => Promise<unknown>): Promise<string[]> {
  return (await recordReads({ root: REPO_ROOT, ignore: [] }, load)).read;
}

const READER =
  /^(access|copyFile|cp|createReadStream|exists|glob|lstat|open|opendir|openAsBlob|readFile|readdir|readlink|realpath|stat)(Sync)?$/;
/** Methods that put something into a variable that holds a Map, a Set or a list. */
const PUTS = /^(set|add|push|unshift|splice|fill)$/;
const KEEPER = /memo|once|cache|lazy/i;

/** The variable `node` is or is a member of, however deep. */
function variableOf(node: ts.Expression): string | null {
  let at = node;
  while (
    ts.isPropertyAccessExpression(at) ||
    ts.isElementAccessExpression(at) ||
    ts.isNonNullExpression(at) ||
    ts.isParenthesizedExpression(at) ||
    ts.isAsExpression(at)
  )
    at = at.expression;
  return ts.isIdentifier(at) ? at.text : null;
}

/**
 * What of `file` outlives a call: `reads` are the reading functions of `fs` called outside every
 * function, and `keeps` the module's own variables that a function puts something into, or that
 * hold what a helper named for keeping gives.
 */
function outlives(file: string): { reads: string[]; keeps: string[] } {
  const text = readFileSync(join(REPO_ROOT, file), 'utf8');
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
  const own = new Set<string>();
  const reads = new Set<string>();
  const keeps = new Set<string>();
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const { name, initializer } of statement.declarationList.declarations) {
      if (!ts.isIdentifier(name)) continue;
      // It gives back only what belongs to an object the caller already has.
      if (initializer && ts.isNewExpression(initializer)) {
        if (variableOf(initializer.expression) === 'WeakMap') continue;
      }
      own.add(name.text);
      if (initializer && ts.isCallExpression(initializer)) {
        const called = initializer.expression;
        const helper = ts.isPropertyAccessExpression(called) ? called.name.text : called;
        const helperName = typeof helper === 'string' ? helper : variableOf(helper);
        if (helperName !== null && KEEPER.test(helperName)) keeps.add(name.text);
      }
    }
  }
  const keep = (target: ts.Expression) => {
    const name = variableOf(target);
    if (name !== null && own.has(name)) keeps.add(name);
  };
  const visit = (node: ts.Node, inFunction: boolean): void => {
    if (ts.isCallExpression(node)) {
      const called = node.expression;
      const name = ts.isPropertyAccessExpression(called) ? called.name.text : variableOf(called);
      if (!inFunction && name !== null && READER.test(name)) reads.add(name);
      if (inFunction && ts.isPropertyAccessExpression(called) && PUTS.test(called.name.text))
        keep(called.expression);
    }
    if (
      inFunction &&
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    )
      keep(node.left);
    ts.forEachChild(node, (child) => visit(child, inFunction || ts.isFunctionLike(node)));
  };
  visit(source, false);
  return { reads: [...reads], keeps: [...keeps].sort() };
}

const closure = importClosure(
  REPO_ROOT,
  [SHARED, GROUPS.simulation, GROUPS.map].flatMap((d) => d.entries)
).filter((file) => file.endsWith('.ts'));

beforeEach(() => {
  vi.resetModules();
});

describe('a file read while a module loads', () => {
  it('is seen when the module is loaded under a recording', async () => {
    expect(await readWhileLoading(() => import('./fixtures/reads/at-load'))).toEqual([
      'pipeline/enrichment/market.json'
    ]);
  });

  const read = treeReader(REPO_ROOT);
  const files = {
    simulation: groupFiles(REPO_ROOT, 'simulation', read),
    map: groupFiles(REPO_ROOT, 'map', read)
  };
  it.each([
    [
      'the shared part',
      () => import('../groups/shared'),
      files.simulation.filter((f) => files.map.includes(f))
    ],
    ['the simulation', () => import('../groups/simulation'), files.simulation],
    ['the map', () => import('../groups/map'), files.map]
  ])('is declared by %s', async (_, load, declared) => {
    expect(undeclaredReads(await readWhileLoading(load), declared, 'live')).toEqual([]);
  });

  it('stands outside every function of no module, an options worker included', () => {
    expect(outlives(`${FIXTURES}/at-top.ts`).reads).toEqual(['readFileSync']);
    expect(closure).toContain('pipeline/steps/options-worker.ts');
    expect(closure.filter((file) => outlives(file).reads.length > 0)).toEqual([]);
  });
});

describe('a file kept from an earlier part', () => {
  it('is found by the variable it is kept in', () => {
    expect(outlives(`${FIXTURES}/kept.ts`).keeps).toEqual(['byName', 'funding']);
  });

  // None of these keeps what a file says. Add a variable only when that is true of it: a table that
  // must be kept is read by each part, and handed on as an argument.
  it('is in none of the variables the groups keep', () => {
    const kept = closure.flatMap((file) => outlives(file).keeps.map((name) => `${file} ${name}`));
    expect(kept).toEqual([
      // the guard's own state, and the names in the repository's folders
      'pipeline/lib/file-reads.ts recording',
      'pipeline/lib/repository-paths.ts listed',
      // a function; a local variable of another function has its name
      'src/lib/generator/district-layout.ts out',
      // room that a call fills before it reads it
      'src/lib/sim/cars/dynamics.ts arrivals',
      'src/lib/sim/cars/dynamics.ts byType',
      'src/lib/sim/cars/dynamics.ts cells',
      'src/lib/sim/cars/dynamics.ts levels',
      'src/lib/sim/cars/dynamics.ts refill',
      'src/lib/sim/choice/choose.ts clipped',
      'src/lib/sim/choice/choose.ts rlv',
      'src/lib/timelapse/time.ts BITS',
      'src/lib/timelapse/time.ts WORDS'
    ]);
  });
});
