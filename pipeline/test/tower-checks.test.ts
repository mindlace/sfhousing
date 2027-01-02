import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunResult } from '../lib/exec';
import { treeReader, type ReadFile } from '../lib/import-closure';
import {
  runShown,
  runTowerChecks,
  towerChecksKey,
  towersPassed,
  towersPassFile
} from '../steps/tower-checks';
import { towerCheckFiles } from '../steps/tower-check-files';
import { newCache, tmp } from './helpers/fake-groups';
import { TOWER_TREE, writeTowerTree } from './helpers/tower-tree';

const REPO_ROOT = resolve(import.meta.dirname, '../..');
const PASS: RunResult = { stdout: 'all passed\n', stderr: '', code: 0 };

const ownCache = process.env.SFH_CACHE_DIR;
let root = '';
beforeEach(() => {
  newCache();
  root = tmp('tower-tree');
  writeTowerTree(root);
});
afterEach(() => {
  process.env.SFH_CACHE_DIR = ownCache;
  vi.unstubAllEnvs();
});

/** Runs the command on the small tree, its tests ending as `end` says. */
async function checked(
  a: { end?: RunResult | Error; hasRaw?: boolean; meanwhile?: () => void } = {}
) {
  const ran: { cmd: string; args: string[]; cwd?: string }[] = [];
  const lines: string[] = [];
  const code = await runTowerChecks({
    repoRoot: root,
    hasRaw: a.hasRaw ?? true,
    log: (line) => void lines.push(line),
    run: async (cmd, args, opts) => {
      ran.push({ cmd, args, cwd: opts?.cwd });
      a.meanwhile?.();
      const end = a.end ?? PASS;
      if (end instanceof Error) throw end;
      return end;
    }
  });
  return { code, ran, said: lines.join('\n') };
}

describe('runTowerChecks', () => {
  it('records a pass, and then runs nothing', async () => {
    const key = towerChecksKey(root);
    expect(towersPassed(key)).toBe(false);
    const first = await checked();
    expect(first.code).toBe(0);
    expect(first.ran).toEqual([{ cmd: 'npm', args: ['run', 'test:towers'], cwd: root }]);
    expect(first.said).toContain('all passed');
    expect(first.said).toContain(towersPassFile(key));
    expect(towersPassed(key)).toBe(true);
    const second = await checked();
    expect(second).toMatchObject({ code: 0, ran: [] });
    expect(second.said).toContain(towersPassFile(key));
  });

  it.each([
    ['a tower did not pass', { stdout: 'FAIL', stderr: 'why', code: 1 }, 1, 'why'],
    ['the tests could not run', { stdout: '', stderr: 'no npm', code: 127 }, 2, 'no npm'],
    ['they cannot be started', new Error('refused'), 2, 'refused']
  ])('records nothing when %s', async (_, end, code, why) => {
    const did = await checked({ end });
    expect(did.code).toBe(code);
    expect(did.said).toContain(why);
    expect(did.said).toMatch(/nothing is recorded/);
    expect(towersPassed(towerChecksKey(root))).toBe(false);
  });

  it('records nothing without the raw files, and says what was left out', async () => {
    const did = await checked({ hasRaw: false });
    expect(did.code).toBe(0);
    expect(did.said).toMatch(/checks on the lots were left out.*nothing is recorded/i);
    expect(towersPassed(towerChecksKey(root))).toBe(false);
  });

  it('records nothing when a file changed while it ran', async () => {
    const meanwhile = () => writeFileSync(join(root, TOWER_TREE.shape), '{"other":1}');
    const before = towerChecksKey(root);
    const did = await checked({ meanwhile });
    expect(did.code).toBe(2);
    expect(did.said).toMatch(/changed while they ran.*nothing is recorded/);
    expect([before, towerChecksKey(root)].map(towersPassed)).toEqual([false, false]);
  });

  it.each(['HEAD', ''])('refuses a sample, which is no full pass: %j', async (from) => {
    vi.stubEnv('SFH_TOWERS_SAMPLE_FROM', from);
    const did = await checked();
    expect(did).toMatchObject({ code: 2, ran: [] });
    expect(did.said).toContain('SFH_TOWERS_SAMPLE_FROM');
    expect(towersPassed(towerChecksKey(root))).toBe(false);
  });

  it('cannot run on a tree with no tower tests', async () => {
    rmSync(join(root, TOWER_TREE.test));
    const did = await checked();
    expect(did).toMatchObject({ code: 2, ran: [] });
    expect(did.said).toMatch(/no tower tests/);
  });

  it.each(['{"schema":1', JSON.stringify({ key: 'f'.repeat(16) })])(
    'a record that is not whole or of another key does not count: %s',
    (text) => {
      const file = towersPassFile(towerChecksKey(root));
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
      expect(towersPassed(towerChecksKey(root))).toBe(false);
    }
  );
});

describe('towerChecksKey', () => {
  const tree = treeReader(REPO_ROOT);
  const edited = (file: string): ReadFile => {
    const text = readFileSync(join(REPO_ROOT, file), 'utf8');
    return (path) => (path === file ? `${text}\n` : tree(path));
  };
  const shape = towerCheckFiles(REPO_ROOT, tree).find((f) => f.startsWith('pipeline/towers/'))!;
  const today = towerChecksKey(REPO_ROOT, tree);

  it('is 16 hex', () => {
    expect(today).toMatch(/^[0-9a-f]{16}$/);
  });

  it.each([
    shape,
    'pipeline/lib/towers/surface.ts',
    'pipeline/sources.lock.json',
    'pipeline/test/tower-files.ts',
    'pipeline/sql/10_parcels.sql',
    'pipeline/outlines/answers.tsv'
  ])('an edit of %s gives another', (file) => {
    expect(towerChecksKey(REPO_ROOT, edited(file))).not.toBe(today);
  });

  it('a shape more or less gives another, and a file the tests do not read does not', () => {
    const before = towerChecksKey(root);
    writeFileSync(join(root, 'pipeline/towers/README.md'), 'text');
    expect(towerChecksKey(root)).toBe(before);
    writeFileSync(join(root, 'pipeline/towers/0001002_b.json'), '{}');
    expect(towerChecksKey(root)).not.toBe(before);
    rmSync(join(root, 'pipeline/towers/0001002_b.json'));
    expect(towerChecksKey(root)).toBe(before);
  });
});

it('a pass lies beside those of the other checks', () => {
  const file = towersPassFile('0123456789abcdef');
  const dir = join(process.env.SFH_CACHE_DIR!, 'products/checks');
  expect(file).toBe(join(dir, 'towers-0123456789abcdef.json'));
  expect(existsSync(file)).toBe(false);
});

it.each([
  ['its own exit code', process.execPath, ['-e', 'process.exit(3)'], 3],
  ['not 1 when it is killed', process.execPath, ['-e', "process.kill(process.pid, 'SIGKILL')"], 2],
  ['127 when there is no such program', 'sfh-no-such-program', [], 127]
])('runShown gives %s', async (_, cmd, args, code) => {
  expect((await runShown(cmd, args)).code).toBe(code);
});
