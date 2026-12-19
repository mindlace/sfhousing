import { createHash } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { foldsOf, type Fold } from '../judge/folds';
import { runFileName, runsDirName, sampleDigest } from '../judge/run-files';
import { homesWanted } from '../judge/fitted';
import { fnv1a32 } from '../../src/lib/generator/seed';
import { lotOf, SAMPLE_IDS, sampleWithCopies, sCurveLot, smallCornerLot } from '../test/fixtures';
import type { LayoutDescription } from './layout';
import { STRATEGIES } from './registry';

/**
 * Every version each strategy has had; append a new entry when output changes, never edit one; no
 * digest twice. An entry marked `withCases` is the digest over the sample lots and then the extra
 * cases below (`casesDigest`): a change that no sample lot reaches still moves it.
 */
const PINNED: Record<string, { version: number; digest: string; withCases?: true }[]> = {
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
    { version: 1, digest: '83688aaad69016cffd0cbdad63c3b340a709d5ce65ba02495dd2828c34d7b2f1' },
    { version: 2, digest: '55c793ae9892465ed9a9997e4354e92d3a38053669a90427fc719dfa82417a56' },
    { version: 3, digest: 'c5598b8f4be253f4aee18d87c200ce057dd54843ec3cc53e99137e6dd2fb0075' },
    {
      version: 4,
      digest: '548d126293472e68dae092d2ce2abcd05c71448e61a962ed3b9cad90aee92116',
      withCases: true
    }
  ]
};

let folds: Fold[];
beforeAll(() => {
  folds = foldsOf(sampleWithCopies());
});

// each strategy's digest over the sample lots is made in a hook of its own, then read by its pin
const digests = new Map<string, string>();
for (const s of STRATEGIES)
  beforeAll(() => void digests.set(s.id, sampleDigest(s, folds, SAMPLE_IDS)));

const layoutVolume = STRATEGIES.find((s) => s.id === 'layout-volume')!;
/** The bytes a typed array views, not the whole buffer behind it. */
const bytesOf = (a: ArrayBufferView): Buffer => Buffer.from(a.buffer, a.byteOffset, a.byteLength);
const meshHash = (mesh: { positions: Float32Array; indices: Uint16Array | Uint32Array }) =>
  createHash('sha256')
    .update(bytesOf(mesh.positions))
    .update(bytesOf(mesh.indices))
    .digest('hex')
    .slice(0, 16);
/** What a pinned case reads of a layout-volume output. */
const seen = (out: ReturnType<typeof layoutVolume.run>) => {
  const d = out!.description as LayoutDescription;
  return {
    source: d.source,
    mirror: d.mirror,
    tried: d.tried,
    kept: d.kept,
    borrowed: d.borrowed,
    fitted: d.fitted && { steps: d.fitted.steps, spent: d.fitted.spent },
    sources: out!.sources,
    mesh: meshHash(out!.mesh!)
  };
};
/** The extra cases A, B and C (described at their test), as layout-volume gives them. */
let cases: ReturnType<typeof seen>[];
beforeAll(() => {
  const fold0 = folds.find((f) => f.group === 0)!;
  const fold = folds.find((f) => f.hidden.some((b) => b.id === 'Z214001'))!;
  const b = fold.hidden.find((x) => x.id === 'Z214001')!;
  cases = [
    { lot: lotOf(smallCornerLot()), homes: 40, seed: 1, library: fold0.library },
    {
      lot: b.lot,
      homes: homesWanted(b, fold.library.floorPerHome),
      seed: (fnv1a32(b.id) ^ 0) >>> 0,
      library: fold.library
    },
    { lot: lotOf(sCurveLot()), homes: 60, seed: 1, library: fold0.library }
  ].map((input) => seen(layoutVolume.run(input)));
});
/** The sample digest, then the extra cases, as one sha256 hex. */
const casesDigest = (sample: string): string =>
  createHash('sha256').update(sample).update(JSON.stringify(cases)).digest('hex');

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

  it.each(STRATEGIES.map((s) => [s.id, s] as const))('pins %s at its version', (id, s) => {
    const last = PINNED[id].at(-1)!;
    expect(s.version).toBe(last.version);
    const sample = digests.get(id)!;
    expect(last.withCases ? casesDigest(sample) : sample).toBe(last.digest);
  });

  it('names run files by version, and one-group runs by group', () => {
    expect(runFileName({ id: 'refit', version: 3 })).toBe('refit.v3.json.gz');
    expect(runsDirName('abc', 'def', 0)).toBe('abc-def-0');
    expect(runsDirName('abc', 'def', 0, 0)).toBe('abc-def-0-g0');
  });

  // None of the 12 sample lots borrows a part or keeps a second source: A and B do, so a change
  // to either moves a pin. B is the same at version 4 as at version 3; A keeps its rule, source
  // and floor, but its mesh moves, its source's base outline being brought onto the side at
  // version 4. A is hand-built (the small corner fixture, fold 0, 40 homes, seed 1: it borrows a
  // part from Z183001 and seats all four sources; the pick as seated, its own stories kept, is
  // inside the range and not a copy of its source but keeps 63% of its footprint, and none after
  // it keeps 90% inside the range, so the range rule keeps it); B is the fold's hidden copy lot
  // Z214001, whose pick as seated is outside the range and whose second source as seated is
  // inside and keeps its footprint. C is version 4's upper bound (sCurveLot, fold 0, 60 homes,
  // seed 1): the pick Z106001 as seated is inside the range and not a copy but keeps 1.70 of its
  // source's footprint, which version 3 kept; version 4 passes over it for Z47001, inside and
  // keeping 1.33.
  it('pins layout-volume where it borrows, keeps a second source, passes over a spread one', () => {
    expect(cases).toEqual([
      {
        source: 'Z216001',
        mirror: false,
        tried: 4,
        kept: 'range',
        borrowed: ['Z183001'],
        fitted: false,
        sources: ['Z216001', 'Z183001'],
        mesh: 'ea50b8862091d1da'
      },
      {
        source: 'Z54001',
        mirror: true,
        tried: 2,
        kept: 'footprint',
        borrowed: [],
        fitted: false,
        sources: ['Z54001'],
        mesh: '4cbdced100bd9c32'
      },
      {
        source: 'Z47001',
        mirror: true,
        tried: 2,
        kept: 'footprint',
        borrowed: [],
        fitted: false,
        sources: ['Z47001'],
        mesh: 'd7c20ec363db3ece'
      }
    ]);
  });
});
