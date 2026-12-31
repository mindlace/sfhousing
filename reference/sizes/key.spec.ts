import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { keyOf } from '../lib/key';
import { writeJson } from '../lib/store';
import { repoRoot } from '../test/fixture';
import { QUESTIONS } from './all-questions';
import { sizesInputs, sizesKeyCommand } from './key';

const temps: string[] = [];
const newDir = (): string => {
  temps.push(mkdtempSync(join(tmpdir(), 'sizes-key-')));
  return temps.at(-1)!;
};
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});
/** A copy of the code and of what is read by hand, to change. */
function copyOfRepo(): string {
  const root = newDir();
  for (const dir of ['reference', 'pipeline'])
    cpSync(join(repoRoot, dir), join(root, dir), {
      recursive: true,
      filter: (path) => !/\/(data|\.cache|out|towers|test|evidence)(\/|$)/.test(path)
    });
  return root;
}
const files = [{ bucket: '2010', items: 1, sha256: 'a' }];

describe('the key of the sizes', () => {
  it('names the five questions, and moves with the answers of each', () => {
    expect(QUESTIONS.map((q) => q.name).sort()).toEqual([
      'case',
      'figures',
      'floor',
      'rooms',
      'whole'
    ]);
    const dataDir = newDir();
    const keys = [keyOf(sizesInputs(repoRoot, dataDir))];
    for (const { name } of QUESTIONS) {
      writeJson(join(dataDir, 'sizes-answers', name, 'manifest.json'), { files });
      keys.push(keyOf(sizesInputs(repoRoot, dataDir)));
    }
    expect(new Set(keys).size).toBe(6);
  });

  it('moves with the keys of the evidence, the lots and the history, and with the extracts', () => {
    const dataDir = newDir();
    const keys = [keyOf(sizesInputs(repoRoot, dataDir))];
    const put = (path: string, json: object): void => {
      writeJson(join(dataDir, path), json);
      keys.push(keyOf(sizesInputs(repoRoot, dataDir)));
    };
    put('evidence/manifest.json', { key: 'c' });
    put('lots/manifest.json', { key: 'd' });
    put('history/things/manifest.json', { key: 'a' });
    put('history/projects/manifest.json', { key: 'b' });
    put('sizes/extract.json', { rolls: { files }, shapes: { files: [] } });
    put('sizes/energy.json', { floors: [] });
    expect(new Set(keys).size).toBe(7);
  });

  it('moves with the rules, the hand-read sets and the hand sizes', () => {
    const [root, dataDir] = [copyOfRepo(), newDir()];
    const keyNow = (): string => keyOf(sizesInputs(root, dataDir));
    const first = keyNow();
    const paths = [
      ...QUESTIONS.flatMap(({ table }) => [
        `reference/rules/sizes-${table}.json`,
        `reference/known/sizes-${table}.json`
      ]),
      ...['reference/hand/sizes.json', 'reference/hand/same-floor.json'],
      ...['reference/known/space.json', 'reference/sizes/planning.ts']
    ].filter((path) => existsSync(join(root, path)));
    expect(paths.length).toBeGreaterThan(12);
    for (const path of paths) {
      const own = readFileSync(join(root, path), 'utf8');
      writeFileSync(join(root, path), `${own}\n`);
      expect(keyNow(), path).not.toBe(first);
      writeFileSync(join(root, path), own);
    }
    expect(keyNow()).toBe(first);
  });

  it('says whether the committed sizes are of it', () => {
    const dataDir = newDir();
    const line = (): string => {
      const out: string[] = [];
      const o = { repoRoot, dataDir, files: false, err: () => {} };
      expect(sizesKeyCommand({ ...o, out: (l) => void out.push(l) })).toBe(0);
      return out.join();
    };
    const key = keyOf(sizesInputs(repoRoot, dataDir));
    expect(line()).toBe(`sizes ${key} absent`);
    mkdirSync(join(dataDir, 'sizes'));
    writeJson(join(dataDir, 'sizes/manifest.json'), { key });
    expect(line()).toBe(`sizes ${key} current`);
    writeJson(join(dataDir, 'sizes/manifest.json'), { key: 'older' });
    expect(line()).toBe(`sizes ${key} stale`);
  });
});
