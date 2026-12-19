import { beforeAll, describe, expect, it } from 'vitest';
import { fnv1a32 } from '../../src/lib/generator/seed';
import { storiesOf } from '../geom/grid';
import { solidsToMassing } from '../geom/massing';
import { area } from '../geom/rings';
import { homesWanted } from '../judge/fitted';
import { foldsOf, type Fold } from '../judge/folds';
import { buildLayout, volumeColumns, type Built } from '../layout/build';
import type { BandPart, Layout, LayoutPart } from '../layout/types';
import { meshSolids } from '../mesh/flatten';
import type { RealBuilding } from '../population/types';
import { labelSides } from '../sides/label';
import { cornerLot, lotOf, rowLot, SAMPLE_IDS, sampleWithCopies } from '../test/fixtures';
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
  input: StrategyInput;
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
    return { input, fold, b, out, d: out.description as LayoutDescription };
  });
});

const bar = (over: Partial<BandPart> = {}): BandPart => ({
  kind: 'street-bar',
  side: { label: 'street', role: 'front', nth: 0 },
  fromShare: 0,
  toShare: 1,
  fromEndM: 0,
  toEndM: 0,
  inM: 0,
  depthM: 6,
  fromStory: 0,
  stories: 3,
  on: null,
  repeat: null,
  piece: 0,
  unplaced: 0,
  ...over
});
const layoutWith = (parts: LayoutPart[]): Layout => ({
  sourceId: 'x',
  parts,
  open: { rearYardM: null, courts: [] },
  flair: [],
  roofParts: [],
  floorM2: 0,
  peakStories: 3,
  unplaced: 0
});
/** The corner lot, an own shallow front bar, and what `borrow` hands the left street side. */
const builtWithBorrowed = (borrowed: BandPart | null, own = bar()): Built =>
  buildLayout(layoutWith([own]), labelSides(lotOf(cornerLot())), {
    mirror: false,
    borrow: (side) =>
      borrowed && side.role === 'left' ? { ...borrowed, borrowedFrom: 'LEFT001' } : null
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
    for (const { input, out } of runs) {
      const again = layoutVolume.run(input)!;
      expect(Array.from(again.mesh!.positions)).toEqual(Array.from(out.mesh!.positions));
      expect(Array.from(again.mesh!.indices)).toEqual(Array.from(out.mesh!.indices));
      expect(again.description).toEqual(out.description);
    }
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

  it('credits the building a borrowed part came from, by the id on its prisms', () => {
    // a deep part borrowed for the left side reaches nearer the front side than the left one
    const deep = bar({ side: { label: 'street', role: 'left', nth: 0 }, depthM: 30, stories: 6 });
    const built = builtWithBorrowed(deep);
    const borrowedPrisms = built.prisms.filter((p) => p.partIndex >= 1);
    expect(borrowedPrisms.length).toBeGreaterThan(0);
    expect(borrowedPrisms.every((p) => p.borrowedFrom === 'LEFT001')).toBe(true);
    expect(built.prisms.filter((p) => p.partIndex === 0).some((p) => p.borrowedFrom)).toBe(false);
    expect(survivingBorrowed(volumeColumns(built.prisms))).toEqual(['LEFT001']);
  });

  it('credits no one for a borrowed part that builds nothing or stands under another', () => {
    const none = bar({ side: { label: 'street', role: 'left', nth: 0 }, depthM: 0.001 });
    expect(survivingBorrowed(volumeColumns(builtWithBorrowed(none).prisms))).toEqual([]);
    expect(survivingBorrowed(volumeColumns(builtWithBorrowed(null).prisms))).toEqual([]);
    // a low borrowed part wholly under a taller own bar loses its ground to it
    const under = bar({ side: { label: 'street', role: 'left', nth: 0 }, depthM: 4, stories: 1 });
    const tall = bar({ depthM: 300, stories: 8 });
    expect(survivingBorrowed(volumeColumns(builtWithBorrowed(under, tall).prisms))).toEqual([]);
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
