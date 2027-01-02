import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readShapeFiles, shapeFileName, TOWERS_DIR } from '../lib/towers/shape';
import { changedTowers, sampleOf, sampleSeed, towersToCheck } from './tower-sample';
import { tempRepo } from './helpers/temp-repo';
import { TOWER_TREE, writeTowerTree } from './helpers/tower-tree';

const NAMES = Array.from({ length: 1000 }, (_, i) => `${String(i).padStart(7, '0')}_a.json`);
const none = new Set<string>();

describe('sampleOf', () => {
  const first = sampleOf(NAMES, none, 'seed');

  it('takes 200, the same for a seed whatever the order of the names', () => {
    expect(first.size).toBe(200);
    expect([...sampleOf(NAMES.toReversed(), none, 'seed')].sort()).toEqual([...first].sort());
  });

  it('takes others for another seed', () => {
    expect([...sampleOf(NAMES, none, 'other')].sort()).not.toEqual([...first].sort());
  });

  it('takes each changed name beside the 200', () => {
    const out = NAMES.filter((name) => !first.has(name)).slice(0, 2);
    const changed = new Set([...out, [...first][0]]);
    const sample = sampleOf(NAMES, changed, 'seed');
    expect(sample.size).toBe(203);
    expect([...changed].filter((name) => !sample.has(name))).toEqual([]);
  });

  it('takes them all when there are fewer than 200', () => {
    expect([...sampleOf(NAMES.slice(0, 150), new Set([NAMES[3]]), 'seed')].sort()).toEqual(
      NAMES.slice(0, 150)
    );
  });

  it('leaves out a changed name that is no longer there', () => {
    const sample = sampleOf(NAMES, new Set(['gone.json', NAMES[0]]), 'seed');
    expect(sample.has('gone.json')).toBe(false);
    expect(sample.size).toBe(201);
  });
});

describe('changedTowers', () => {
  const towers = 'pipeline/towers';
  it('names a file that was edited, added, committed or not, or renamed, since the commit', () => {
    const { dir, git } = tempRepo();
    writeTowerTree(dir);
    const at = (name: string) => join(dir, towers, name);
    for (const name of ['edited', 'old', 'same']) writeFileSync(at(`${name}.json`), `"${name}"`);
    git('add', '.');
    git('commit', '-q', '-m', 'towers');
    git('tag', 'base');
    writeFileSync(at('edited.json'), '{"other":1}');
    renameSync(at('old.json'), at('renamed.json'));
    writeFileSync(at('added.json'), '{}');
    writeFileSync(at('README.md'), 'text');
    git('add', '.');
    git('commit', '-q', '-m', 'more');
    writeFileSync(at('untracked.json'), '{}');
    const changed = changedTowers('base', dir);
    // The old name of the renamed one is gone, which `sampleOf` leaves out.
    expect([...changed].filter((name) => name.endsWith('.json')).sort()).toEqual([
      'added.json',
      'edited.json',
      'old.json',
      'renamed.json',
      'untracked.json'
    ]);
  });

  it.each(['0123456789012345678901234567890123456789', ''])(
    'throws for the commit %j',
    (commit) => {
      expect(() => changedTowers(commit, tempRepo().dir)).toThrow(/git/);
    }
  );
});

it('the seed moves with the code that checks, and not with a tower', () => {
  const { dir } = tempRepo();
  writeTowerTree(dir);
  mkdirSync(join(dir, 'pipeline/outlines'));
  const before = sampleSeed(dir);
  writeFileSync(join(dir, TOWER_TREE.shape), '{"other":1}');
  writeFileSync(join(dir, 'pipeline/towers/0001002_b.json'), '{}');
  expect(sampleSeed(dir)).toBe(before);
  writeFileSync(join(dir, TOWER_TREE.test), 'export const edited = 1;\n');
  expect(sampleSeed(dir)).not.toBe(before);
  rmSync(dir, { recursive: true });
});

describe('towersToCheck', () => {
  afterEach(() => void vi.unstubAllEnvs());
  const all = readShapeFiles(TOWERS_DIR);

  it('gives every tower with no commit named', () => {
    vi.stubEnv('SFH_TOWERS_SAMPLE_FROM', undefined);
    const { files, said } = towersToCheck();
    expect([...files.keys()]).toEqual([...all.keys()]);
    expect(said).toBe(`towers: all ${all.size.toLocaleString('en-US')} checked`);
  });

  it('gives those changed since the commit and 200 others', () => {
    vi.stubEnv('SFH_TOWERS_SAMPLE_FROM', 'HEAD');
    const root = resolve(import.meta.dirname, '../..');
    const names = [...all.values()].map(shapeFileName);
    const changed = [...changedTowers('HEAD', root)].filter((name) => names.includes(name)).length;
    const { files, said } = towersToCheck();
    expect(files.size).toBe(200 + changed);
    expect([...files].every(([bid, file]) => file.bid === bid)).toBe(true);
    expect(said).toBe(
      `towers: ${files.size} of ${all.size.toLocaleString('en-US')} checked, ` +
        `${changed} of them changed`
    );
  });

  it('throws for a commit git does not know', () => {
    vi.stubEnv('SFH_TOWERS_SAMPLE_FROM', 'no-such-commit');
    expect(() => towersToCheck()).toThrow(/git/);
  });
});
