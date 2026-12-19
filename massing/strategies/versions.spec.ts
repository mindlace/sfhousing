import { beforeAll, describe, expect, it } from 'vitest';
import { foldsOf, type Fold } from '../judge/folds';
import { runFileName, runsDirName, sampleDigest } from '../judge/run-files';
import { SAMPLE_IDS, sampleWithCopies } from '../test/fixtures';
import { STRATEGIES } from './registry';

/** Every version each strategy has had; append a new entry when output changes, never edit one. */
const PINNED: Record<string, { version: number; digest: string }[]> = {
  today: [
    { version: 1, digest: '78ef9b36abc534fe292bb1ff0a91eb14cdadd1b033a84775e3bfd6703403ef1d' }
  ],
  refit: [
    { version: 1, digest: '559889a368b94dfe6ef58fa97312aa116a136816e2028c96ce088d7b163c6277' }
  ],
  pieces: [
    { version: 1, digest: 'c902ef73e15c8f4fa4c74aded1d21b22d81e018a39c753c41165313d4fd248e4' }
  ],
  parts: [
    { version: 1, digest: '558b1ec321c851de254e2de4163c058108c19f930fdcdab8471f1ac1dd9a23f9' }
  ],
  'layout-volume': [
    { version: 1, digest: '83688aaad69016cffd0cbdad63c3b340a709d5ce65ba02495dd2828c34d7b2f1' }
  ]
};

let folds: Fold[];
beforeAll(() => {
  folds = foldsOf(sampleWithCopies());
});

describe('strategy versions', () => {
  it('lists the strategies in the report order', () => {
    expect(STRATEGIES.map((s) => s.id)).toEqual([
      'today',
      'refit',
      'pieces',
      'parts',
      'layout-volume'
    ]);
  });

  it('keeps each history in order with no digest twice', () => {
    for (const history of Object.values(PINNED)) {
      const versions = history.map((h) => h.version);
      expect(versions).toEqual([...versions].sort((a, b) => a - b));
      expect(new Set(versions).size).toBe(history.length);
      expect(new Set(history.map((h) => h.digest)).size).toBe(history.length);
    }
  });

  it.each(STRATEGIES.map((s) => [s.id, s] as const))(
    'pins %s at its version',
    (id, s) => {
      const last = PINNED[id].at(-1)!;
      expect(s.version).toBe(last.version);
      expect(sampleDigest(s, folds, SAMPLE_IDS)).toBe(last.digest);
    },
    30_000
  );

  it('names run files by version, and one-group runs by group', () => {
    expect(runFileName({ id: 'refit', version: 3 })).toBe('refit.v3.json.gz');
    expect(runsDirName('abc', 'def', 0)).toBe('abc-def-0');
    expect(runsDirName('abc', 'def', 0, 0)).toBe('abc-def-0-g0');
  });
});
