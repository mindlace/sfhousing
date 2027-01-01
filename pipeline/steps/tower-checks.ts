// `npm run pipeline -- towers`: the tests of every hand-made tower, once for the towers, the code
// that checks them and the lock. `upload` refuses a live version without the recorded pass.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, globSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { TOWER_TESTS } from '../../vite.config.tower-tests';
import { productsDir } from '../groups/saved';
import { writeFileAtomic } from '../lib/atomic';
import type { run } from '../lib/exec';
import { fileHashes } from '../lib/group-key';
import { importClosure, treeReader, type ReadFile } from '../lib/import-closure';
import { installedPackages } from '../lib/installed-packages';
import { liveCache } from '../lib/live-cache';
import { canonicalJson } from '../lib/lock';
import { dirtyLines } from '../lib/version';
import { CITY_CODE_PATHS } from './towers-building';

const REPO_ROOT = resolve(import.meta.dirname, '../..');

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

/**
 * What a pass of the towers is recorded under: 16 hex over the bytes of `towerCheckFiles`, the
 * installed versions of the packages they import, and Node's.
 */
export function towerChecksKey(repoRoot: string, read: ReadFile = treeReader(repoRoot)): string {
  const files = towerCheckFiles(repoRoot, read);
  const body = {
    form: 1,
    files: fileHashes(files, read),
    packages: installedPackages(repoRoot, files, read),
    node: process.versions.node
  };
  return createHash('sha256').update(canonicalJson(body)).digest('hex').slice(0, 16);
}

/** Git's status lines of `towerCheckFiles`, a deleted one's too; empty: all are committed. */
export const towerFilesDirty = (repoRoot: string): Promise<string[]> =>
  dirtyLines(
    repoRoot,
    [...towerCheckFiles(repoRoot), ...CITY_CODE_PATHS, ...TOWER_TESTS, ...TOWER_DATA],
    []
  );

/** Where a pass under `key` is recorded: on this machine, for every worktree. */
export const towersPassFile = (key: string): string =>
  join(productsDir(), 'checks', `towers-${key}.json`);

/** Whether a pass of every tower is recorded under `key`; a damaged record is none. */
export function towersPassed(key: string): boolean {
  try {
    const pass: unknown = JSON.parse(readFileSync(towersPassFile(key), 'utf8'));
    return (pass as { key?: unknown } | null)?.key === key;
  } catch {
    return false;
  }
}

/** Records under `key` that every tower passed. */
export function recordTowersPass(key: string): void {
  const file = towersPassFile(key);
  mkdirSync(dirname(file), { recursive: true });
  writeFileAtomic(file, JSON.stringify({ schema: 1, key, passedAt: new Date().toISOString() }));
}

/** As `run`, but the output goes straight to this process's own, and none is given back. */
export const runShown: typeof run = (cmd, args, opts = {}) =>
  new Promise((done) => {
    const env = opts.env && { ...process.env, ...opts.env };
    const child = spawn(cmd, args, { cwd: opts.cwd, env, stdio: ['ignore', 'inherit', 'inherit'] });
    child.once('error', (e: NodeJS.ErrnoException) =>
      done({ stdout: '', stderr: e.message, code: e.code === 'ENOENT' ? 127 : 2 })
    );
    child.once('exit', (code, signal) =>
      done({
        stdout: '',
        stderr: code === null ? `${cmd}: ended by ${signal}` : '',
        code: code ?? 2
      })
    );
  });

/**
 * Runs the tests of every tower (`npm run test:towers`) and records the pass; with one recorded for
 * this tree it runs nothing. Without the raw files the tests leave out the checks on the lots, so
 * a pass is not recorded.
 * 0: passed, or a pass is recorded; 1: a tower did not pass; 2: the tests could not run, or what
 * they read changed meanwhile.
 */
export async function runTowerChecks(a: {
  run: typeof run;
  /** The tree whose towers are checked (default: this one). */
  repoRoot?: string;
  /** Whether the raw files are there (default: whether the tests will find their folder). */
  hasRaw?: boolean;
  log?: (line: string) => void;
}): Promise<0 | 1 | 2> {
  const log = a.log ?? ((line: string) => console.log(line));
  const repoRoot = a.repoRoot ?? REPO_ROOT;
  const { raw } = liveCache();
  const hasRaw = a.hasRaw ?? existsSync(raw);
  try {
    const key = towerChecksKey(repoRoot);
    const file = towersPassFile(key);
    if (towersPassed(key)) {
      log(`every tower passed with this code, nothing to run (delete ${file} to run them again)`);
      return 0;
    }
    const { code, stdout, stderr } = await a.run('npm', ['run', 'test:towers'], { cwd: repoRoot });
    for (const text of [stdout, stderr]) if (text !== '') log(text.replace(/\n$/, ''));
    if (code !== 0) {
      const what = code === 1 ? 'did not pass' : `could not run (exit ${code})`;
      log(`the towers ${what}: nothing is recorded`);
      return code === 1 ? 1 : 2;
    }
    if (!hasRaw) {
      log(
        `the towers passed, but the checks on the lots were left out, as there is no ${raw}: ` +
          'nothing is recorded, and upload asks for a run with the raw files'
      );
      return 0;
    }
    if (towerChecksKey(repoRoot) !== key) {
      log('the towers passed, but what they read changed while they ran: nothing is recorded');
      return 2;
    }
    recordTowersPass(key);
    log(`every tower passed: recorded in ${file}`);
    return 0;
  } catch (e) {
    log(`the towers could not run: ${(e as Error).message}: nothing is recorded`);
    return 2;
  }
}
