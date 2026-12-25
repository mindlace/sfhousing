import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RunResult } from '../lib/exec';
import { groupKey } from '../lib/group-key';
import { treeReader, type ReadFile } from '../lib/import-closure';
import { readLock } from '../lib/lock';
import { checksFiles, checksKey, checksPassed, passFile, runChecks } from '../steps/checks';
import { newCache } from './helpers/fake-groups';

const REPO_ROOT = resolve(import.meta.dirname, '../..');
const VERSION = '2026-12-24-0123abcd';
const SIMULATION = '0123456789abcdef';
const KEY = checksKey(REPO_ROOT, SIMULATION);
const SCRIPTS = ['scripts/record-check.ts', 'scripts/effect-audit.ts', 'scripts/reach-check.ts'];

const ownCache = process.env.SFH_CACHE_DIR;
let outRoot = '';
beforeEach(() => {
  newCache();
  outRoot = mkdtempSync(join(tmpdir(), 'sfh-checks-'));
});
afterEach(() => {
  process.env.SFH_CACHE_DIR = ownCache;
});

/** Puts a dataset's manifest under the test's `out/`, which is all the command itself reads. */
function built(over: object = { groups: { simulation: SIMULATION, map: 'fedcba9876543210' } }) {
  const golden = join(import.meta.dirname, 'fixtures/mini/golden/manifest.json');
  const text = readFileSync(golden, 'utf8').replaceAll('/data/fixture-0/', `/data/${VERSION}/`);
  mkdirSync(join(outRoot, VERSION), { recursive: true });
  const manifest = { ...JSON.parse(text), datasetVersion: VERSION, ...over };
  writeFileSync(join(outRoot, VERSION, 'manifest.json'), JSON.stringify(manifest));
}

const PASS: RunResult = { stdout: 'fine\n', stderr: '', code: 0 };
/** Runs the command on the built dataset, each script ending as `ends` says, else with a pass. */
async function checked(ends: Partial<Record<string, RunResult | Error>> = {}) {
  const ran: { cmd: string; args: string[]; cwd?: string }[] = [];
  const lines: string[] = [];
  const code = await runChecks({
    version: VERSION,
    outRoot,
    log: (line) => void lines.push(line),
    run: async (cmd, args, opts) => {
      ran.push({ cmd, args, cwd: opts?.cwd });
      const end = ends[SCRIPTS.find((s) => args.includes(s))!] ?? PASS;
      if (end instanceof Error) throw end;
      return end;
    }
  });
  return { code, ran, lines, said: lines.join('\n') };
}

describe('runChecks', () => {
  it('runs the three at once', async () => {
    built();
    const releases = new Map<string, () => void>();
    const started = Promise.withResolvers<void>();
    const ended: string[] = [];
    const done = runChecks({
      version: VERSION,
      outRoot,
      log: () => {},
      run: async (_, args) => {
        const script = SCRIPTS.find((s) => args.includes(s))!;
        const release = Promise.withResolvers<void>();
        releases.set(script, release.resolve);
        if (releases.size === SCRIPTS.length) started.resolve();
        await release.promise;
        ended.push(script);
        return PASS;
      }
    });
    await started.promise;
    expect([...releases.keys()].sort()).toEqual([...SCRIPTS].sort());
    expect(ended).toEqual([]);
    for (const release of releases.values()) release();
    expect(await done).toBe(0);
  });

  it('runs each script on the built dataset, from the root of the repository', async () => {
    built();
    const { ran } = await checked();
    expect(ran).toEqual(
      SCRIPTS.map((script) => ({
        cmd: 'npx',
        args: ['tsx', script, join(outRoot, VERSION)],
        cwd: REPO_ROOT
      }))
    );
  });

  it('records a pass only when all three exit 0', async () => {
    built();
    for (const script of SCRIPTS) {
      const { code, said } = await checked({ [script]: { stdout: 'a miss', stderr: '', code: 1 } });
      expect(code, script).toBe(1);
      expect(said).toContain('nothing is recorded');
      expect(checksPassed(KEY)).toBe(false);
    }
    const { code, said } = await checked();
    expect(code).toBe(0);
    expect(checksPassed(KEY)).toBe(true);
    expect(said).toContain(passFile(KEY));
  });

  it("prints each check's output whole, in the fixed order", async () => {
    built();
    const long = Array.from({ length: 5000 }, (_, i) => `line ${i}`).join('\n');
    const { lines, code } = await checked({
      [SCRIPTS[2]]: { stdout: 'reached\n', stderr: 'a warning\n', code: 0 },
      [SCRIPTS[1]]: { stdout: `${long}\n`, stderr: '', code: 1 },
      [SCRIPTS[0]]: { stdout: '', stderr: 'record-check: no dataset', code: 2 }
    });
    expect(lines.slice(1, -1)).toEqual([
      'record check: could not run',
      'record-check: no dataset',
      'effect audit: did not pass',
      long,
      'reach check: passed',
      'reached',
      'a warning'
    ]);
    expect(code).toBe(2);
  });

  it.each([
    ['exits 2', { stdout: '', stderr: 'no dataset', code: 2 }],
    ['exits with another code', { stdout: '', stderr: 'npx: not found', code: 127 }],
    // Node ends with 1 too for an error nobody caught, and so reads a check that was killed.
    ['stops with 1 before it prints its report', { stdout: '', stderr: 'SyntaxError', code: 1 }],
    ['cannot be started', new Error('refused')]
  ])('gives 2, not a miss, when a check %s', async (_, end) => {
    built();
    const { code, said } = await checked({ [SCRIPTS[1]]: end });
    expect(code).toBe(2);
    expect(said).toContain('effect audit: could not run');
    expect(said).toContain(end instanceof Error ? end.message : end.stderr);
    expect(said).toContain('reach check: passed');
    expect(checksPassed(KEY)).toBe(false);
  });

  it('runs nothing when the pass is recorded', async () => {
    built();
    await checked();
    const { code, ran, lines } = await checked();
    expect(code).toBe(0);
    expect(ran).toEqual([]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(`simulation ${SIMULATION}`);
    expect(lines[0]).toContain(passFile(KEY));
  });

  it.each([
    ['is not whole', '{"schema":1'],
    ['is of another key', JSON.stringify({ schema: 1, key: 'f'.repeat(16) })]
  ])('runs them again when the record %s', async (_, text) => {
    built();
    await checked();
    writeFileSync(passFile(KEY), text);
    expect(checksPassed(KEY)).toBe(false);
    expect((await checked()).ran).toHaveLength(3);
    expect(checksPassed(KEY)).toBe(true);
  });

  it('records nothing when their code changed while they ran', async () => {
    built();
    const root = mkdtempSync(join(tmpdir(), 'sfh-checks-tree-'));
    mkdirSync(join(root, 'scripts'));
    for (const script of SCRIPTS) writeFileSync(join(root, script), 'export {};\n');
    const lines: string[] = [];
    const code = await runChecks({
      version: VERSION,
      outRoot,
      repoRoot: root,
      log: (line) => void lines.push(line),
      run: async () => {
        writeFileSync(join(root, SCRIPTS[0]), 'export const edited = 1;\n');
        return PASS;
      }
    });
    expect(code).toBe(2);
    expect(lines.at(-1)).toMatch(/changed while they ran/);
    expect(checksPassed(checksKey(root, SIMULATION))).toBe(false);
  });

  it('runs nothing for a dataset that is not built or names no groups', async () => {
    const none = await checked();
    expect(none.code).toBe(2);
    expect(none.said).toContain(`no built dataset ${VERSION}`);
    built({});
    const older = await checked();
    expect(older.code).toBe(2);
    expect(older.said).toMatch(/names no groups/);
    expect([...none.ran, ...older.ran]).toEqual([]);
  });
});

describe('checksKey', () => {
  const tree = treeReader(REPO_ROOT);
  const lock = readLock(join(REPO_ROOT, 'pipeline/sources.lock.json'));
  /** The tree with a line more in `file`, which has to be there. */
  const edited = (file: string): ReadFile => {
    const text = readFileSync(join(REPO_ROOT, file), 'utf8');
    return (path) => (path === file ? `${text}\n// edited\n` : tree(path));
  };
  /** The key of a tree as the command and the upload find it: its own simulation, then the code. */
  const keyOf = (read: ReadFile = tree) =>
    checksKey(REPO_ROOT, groupKey(REPO_ROOT, 'simulation', lock, read).key, read);
  const today = keyOf();

  it('is 16 hex, and another for another simulation', () => {
    expect(today).toMatch(/^[0-9a-f]{16}$/);
    expect(checksKey(REPO_ROOT, SIMULATION)).toBe(KEY);
    expect(checksKey(REPO_ROOT, 'f'.repeat(16))).not.toBe(KEY);
  });

  it.each([
    'src/lib/sim/world/stage.ts',
    'src/lib/game/catalogue/rounds.ts',
    'scripts/reach-check.ts',
    'scripts/money-monotone.ts',
    'scripts/effect-audit-verdicts.ts',
    'scripts/record-check-accepted.ts'
  ])('an engine edit asks for the checks again: %s', (file) => {
    // None of them is in the simulation's own key.
    expect(groupKey(REPO_ROOT, 'simulation', lock, edited(file)).key).toBe(
      groupKey(REPO_ROOT, 'simulation', lock).key
    );
    expect(keyOf(edited(file))).not.toBe(today);
  });

  it('an edit of the data does too', () => {
    expect(keyOf(edited('pipeline/enrichment/funding.json'))).not.toBe(today);
  });

  it.each([
    'pipeline/config/map.ts',
    'pipeline/groups/map.ts',
    'pipeline/steps/mesh-tiles.ts',
    'pipeline/sql/77_low_export.sql',
    'src/lib/data/mesh-tile.ts',
    'pipeline/steps/upload.ts'
  ])('a map edit does not: %s', (file) => {
    expect(keyOf(edited(file))).toBe(today);
  });

  it('covers no file of the map but those the simulation has too', () => {
    const map = groupKey(REPO_ROOT, 'map', lock).files;
    const simulation = groupKey(REPO_ROOT, 'simulation', lock).files;
    const both = checksFiles(REPO_ROOT).filter((f) => map.includes(f) && !simulation.includes(f));
    expect(both).toEqual([]);
  });
});

it('a record lies beside the finished groups', () => {
  built();
  expect(passFile(KEY)).toBe(join(process.env.SFH_CACHE_DIR!, 'products/checks', `${KEY}.json`));
  expect(existsSync(passFile(KEY))).toBe(false);
  rmSync(outRoot, { recursive: true });
});
