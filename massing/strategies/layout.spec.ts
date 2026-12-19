import { beforeAll, describe, expect, it } from 'vitest';
import { fnv1a32 } from '../../src/lib/generator/seed';
import { storiesOf } from '../geom/grid';
import { solidsToMassing } from '../geom/massing';
import { area } from '../geom/rings';
import { homesWanted } from '../judge/fitted';
import { foldsOf, type Fold } from '../judge/folds';
import type { Built, Prism } from '../layout/build';
import { meshSolids } from '../mesh/flatten';
import type { RealBuilding } from '../population/types';
import type { Side } from '../sides/types';
import { lotOf, rowLot, SAMPLE_IDS, sampleWithCopies } from '../test/fixtures';
import {
  EXTRA_TRIES,
  layoutVolume,
  survivingBorrowed,
  volumeOrFallback,
  type LayoutDescription
} from './layout';
import { streetBar } from './refit';
import type { StrategyInput, StrategyOutput } from './types';

interface Run {
  fold: Fold;
  b: RealBuilding;
  out: StrategyOutput;
  d: LayoutDescription;
}
let runs: Run[];
beforeAll(() => {
  const folds = foldsOf(sampleWithCopies());
  runs = SAMPLE_IDS.map((id) => {
    const fold = folds.find((f) => f.hidden.some((x) => x.id === id))!;
    const b = fold.hidden.find((x) => x.id === id)!;
    const input: StrategyInput = {
      lot: b.lot,
      homes: homesWanted(b, fold.library.floorPerHome),
      seed: (fnv1a32(b.id) ^ 0) >>> 0,
      library: fold.library
    };
    const out = layoutVolume.run(input)!;
    return { fold, b, out, d: out.description as LayoutDescription };
  });
});

const sideAt = (index: number, y: number): Side => ({
  index,
  label: 'street',
  role: 'front',
  edges: [index],
  path: [
    [0, y],
    [10, y]
  ],
  lengthM: 10,
  normal: [0, -1]
});
const prismAt = (y: number, partIndex: number): Prism => ({
  rings: [
    [
      [2, y],
      [8, y],
      [8, y + 4],
      [2, y + 4]
    ]
  ],
  bottomM: 0,
  topM: 9,
  partIndex
});

describe('the layout-volume strategy', () => {
  it('gives every sample lot a mesh and a volume description', () => {
    for (const { out, d } of runs) {
      expect(out.solids).toEqual([]);
      expect(out.mesh!.indices.length).toBeGreaterThan(0);
      expect(d.stage).toBe('volume');
      expect(d.pieces).toEqual([]);
      expect(out.sources[0]).toBe(d.source);
      expect(d.tried).toBeGreaterThanOrEqual(1);
      expect(d.tried).toBeLessThanOrEqual(1 + EXTRA_TRIES);
    }
  });

  it('tries at most three more sources after the pick', () => {
    expect(EXTRA_TRIES).toBe(3);
  });

  it('gives the same mesh for the same input', () => {
    const { fold, b, out } = runs[0];
    const again = layoutVolume.run({
      lot: b.lot,
      homes: homesWanted(b, fold.library.floorPerHome),
      seed: (fnv1a32(b.id) ^ 0) >>> 0,
      library: fold.library
    })!.mesh!;
    expect(Array.from(again.positions)).toEqual(Array.from(out.mesh!.positions));
  });

  it('fits the floor wanted unless every step is spent, and the mesh keeps it', () => {
    for (const { b, out, d } of runs) {
      const { fitted } = d;
      expect(fitted.spent || Math.abs(fitted.floorM2 / fitted.wantedM2 - 1) <= 0.05).toBe(true);
      // whole stories over the ground, as the fit and the judge count (floorAreaM2 is continuous)
      const flat = solidsToMassing(meshSolids(out.mesh!, b.lot)).columns.reduce(
        (sum, c) => sum + area(c.rings) * storiesOf(c.topM),
        0
      );
      expect(Math.abs(flat / fitted.floorM2 - 1)).toBeLessThan(0.02);
    }
  });

  it('names a borrowed building only when it is a source', () => {
    for (const { fold, out, d } of runs) {
      expect(out.sources).toEqual([d.source, ...d.borrowed]);
      expect(out.sources.every((id) => fold.library.ids.has(id))).toBe(true);
    }
  });

  it('credits a borrowed building only when its part has a prism in the build', () => {
    const near = sideAt(0, 0);
    const far = sideAt(1, 40);
    const handed = new Map<Side, { id: string }>([
      [near, { id: 'NEAR001' }],
      [far, { id: 'FAR002' }]
    ]);
    // parts.length is 2: indices 2 and 3 are borrowed; index 3 stands by the far side, and is
    // gone from the columns, index 2 stands by the near side
    expect(survivingBorrowed([prismAt(0, 0), prismAt(1, 2)], 2, handed)).toEqual(['NEAR001']);
    expect(survivingBorrowed([prismAt(39, 3)], 2, handed)).toEqual(['FAR002']);
    expect(survivingBorrowed([prismAt(0, 0), prismAt(30, 1)], 2, handed)).toEqual([]);
  });

  it('falls back to the street bar when no layout part has ground', () => {
    const lot = lotOf(rowLot());
    const empty: Built = {
      prisms: [],
      dropped: [0],
      floorM2: 0,
      open: { rearYard: null, rearYardSkipped: false, courts: [], skippedCuts: 0 },
      emptyOutlines: 0,
      outlineFallbacks: 0
    };
    const { prisms, fallback } = volumeOrFallback(empty, lot);
    expect(fallback).toBe(true);
    expect(prisms.map((p) => p.rings)).toEqual(streetBar(lot).map((c) => c.rings));
  });
});
