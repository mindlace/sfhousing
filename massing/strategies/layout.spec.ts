import { beforeAll, describe, expect, it } from 'vitest';
import { fnv1a32 } from '../../src/lib/generator/seed';
import { storiesOf } from '../geom/grid';
import { solidsToMassing } from '../geom/massing';
import { area } from '../geom/rings';
import { homesWanted } from '../judge/fitted';
import { foldsOf, type Fold } from '../judge/folds';
import { meshSolids } from '../mesh/flatten';
import type { RealBuilding } from '../population/types';
import { lotOf, rowLot, SAMPLE_IDS, sampleWithCopies } from '../test/fixtures';
import { layoutVolume, volumeOrFallback, type LayoutDescription } from './layout';
import { streetBar } from './refit';
import type { StrategyInput } from './types';

let folds: Fold[];
beforeAll(() => {
  folds = foldsOf(sampleWithCopies());
});

const inputOf = (fold: Fold, b: RealBuilding): StrategyInput => ({
  lot: b.lot,
  homes: homesWanted(b, fold.library.floorPerHome),
  seed: (fnv1a32(b.id) ^ 0) >>> 0,
  library: fold.library
});
const eachSample = (fn: (fold: Fold, b: RealBuilding) => void) => {
  for (const id of SAMPLE_IDS) {
    const fold = folds.find((f) => f.hidden.some((x) => x.id === id))!;
    fn(
      fold,
      fold.hidden.find((x) => x.id === id)!
    );
  }
};

describe('the layout-volume strategy', () => {
  it('gives every sample lot a mesh and a volume description', () => {
    eachSample((fold, b) => {
      const out = layoutVolume.run(inputOf(fold, b))!;
      expect(out.solids).toEqual([]);
      expect(out.mesh!.indices.length).toBeGreaterThan(0);
      const d = out.description as LayoutDescription;
      expect(d.stage).toBe('volume');
      expect(d.pieces).toEqual([]);
      expect(out.sources[0]).toBe(d.source);
      expect(d.tried).toBeGreaterThanOrEqual(1);
      expect(d.tried).toBeLessThanOrEqual(5);
    });
  }, 30_000);

  it('gives the same mesh for the same input', () => {
    eachSample((fold, b) => {
      const a = layoutVolume.run(inputOf(fold, b))!.mesh!;
      const c = layoutVolume.run(inputOf(fold, b))!.mesh!;
      expect(Array.from(c.positions)).toEqual(Array.from(a.positions));
    });
  }, 30_000);

  it('fits the floor wanted unless every step is spent, and the mesh keeps it', () => {
    eachSample((fold, b) => {
      const out = layoutVolume.run(inputOf(fold, b))!;
      const { fitted } = out.description as LayoutDescription;
      expect(fitted.spent || Math.abs(fitted.floorM2 / fitted.wantedM2 - 1) <= 0.05).toBe(true);
      // whole stories over the ground, as the fit and the judge count (floorAreaM2 is continuous)
      const flat = solidsToMassing(meshSolids(out.mesh!, b.lot)).columns.reduce(
        (sum, c) => sum + area(c.rings) * storiesOf(c.topM),
        0
      );
      expect(Math.abs(flat / fitted.floorM2 - 1)).toBeLessThan(0.02);
    });
  }, 30_000);

  it('names a borrowed building only when it is a source', () => {
    eachSample((fold, b) => {
      const out = layoutVolume.run(inputOf(fold, b))!;
      const d = out.description as LayoutDescription;
      expect(out.sources).toEqual([d.source, ...d.borrowed]);
      expect(out.sources.every((id) => fold.library.ids.has(id))).toBe(true);
    });
  }, 30_000);

  it('falls back to the street bar when no layout part has ground', () => {
    const lot = lotOf(rowLot());
    const { prisms, fallback } = volumeOrFallback(
      { prisms: [], dropped: [0], floorM2: 0 } as never,
      lot
    );
    expect(fallback).toBe(true);
    expect(prisms.map((p) => p.rings)).toEqual(streetBar(lot).map((c) => c.rings));
  }, 30_000);
});
