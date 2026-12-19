import { beforeAll, describe, expect, it } from 'vitest';
import { fnv1a32 } from '../../src/lib/generator/seed';
import { floorAreaM2, solidsToMassing } from '../geom/massing';
import { homesWanted, outsideFloorPerHomeRange } from '../judge/fitted';
import { foldsOf, type Fold } from '../judge/folds';
import { buildLayout, volumeColumns, type Built } from '../layout/build';
import type { BandPart, Layout, LayoutPart } from '../layout/types';
import { storiesOf } from '../geom/grid';
import { area } from '../geom/rings';
import { meshSolids } from '../mesh/flatten';
import { bandOf, type RealBuilding } from '../population/types';
import { labelSides } from '../sides/label';
import { cornerLot, lotOf, rowLot, SAMPLE_IDS, sampleWithCopies } from '../test/fixtures';
import {
  candidateOrder,
  EXTRA_TRIES,
  floorRangeFor,
  insideRange,
  layoutVolume,
  placeCandidate,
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

  it('builds a floor per home inside the range unless the fit is spent, and the mesh keeps it', () => {
    for (const { b, input, out, d } of runs) {
      const { floor } = d;
      const inside =
        floor.perHomeM2 >= floor.perHomeLowM2 && floor.perHomeM2 <= floor.perHomeHighM2;
      expect(inside || (d.fitted !== false && d.fitted.spent)).toBe(true);
      expect(floor.perHomeM2).toBeCloseTo(floor.builtM2 / input.homes, 9);
      // the floor the guard reads: floorAreaM2 of the flattened mesh, within the flattening's error
      const flat = floorAreaM2(solidsToMassing(meshSolids(out.mesh!, b.lot)));
      expect(Math.abs(flat / floor.builtM2 - 1)).toBeLessThan(0.02);
      // and the guard's own test on it agrees with the strategy's choice
      const outside = outsideFloorPerHomeRange(
        flat / input.homes,
        bandOf(flat),
        input.library.floorPerHomeBands
      );
      if (d.fitted === false) expect(outside).toBe(false);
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

describe('the range fit', () => {
  /** A hidden lot of the sample's folds as the run gives it to the strategy. */
  const inputFor = (id: string): StrategyInput => {
    const fold = runsFolds.find((f) => f.hidden.some((x) => x.id === id))!;
    const b = fold.hidden.find((x) => x.id === id)!;
    return {
      lot: b.lot,
      homes: homesWanted(b, fold.library.floorPerHome),
      seed: (fnv1a32(b.id) ^ 0) >>> 0,
      library: fold.library
    };
  };
  /** Each candidate as seated, in the order the run seats them. */
  const seatsOf = (input: StrategyInput) => {
    const { order, kept } = candidateOrder(input)!;
    const lot = labelSides(input.lot);
    return order
      .map((candidate) => ({
        candidate,
        seated: placeCandidate(candidate, kept, input, lot, null),
        inside: false
      }))
      .map((x) => ({
        ...x,
        inside: insideRange(x.seated.floorM2, input.homes, input.library.floorPerHomeBands)
      }));
  };
  let runsFolds: Fold[];
  beforeAll(() => {
    runsFolds = [...new Set(runs.map((r) => r.fold))];
  });

  it('keeps a seated build inside the range as it is: no step, fitted false', () => {
    let kept = 0;
    for (const { input, d } of runs) {
      if (d.fitted !== false) continue;
      kept++;
      const seats = seatsOf(input).slice(0, d.tried);
      expect(seats.slice(0, -1).every((x) => !x.inside)).toBe(true);
      const { candidate, seated, inside } = seats.at(-1)!;
      expect(inside).toBe(true);
      expect(seated.steps).toEqual([]);
      expect(d.source).toBe(candidate.source.id);
      expect(d.parts).toEqual(seated.layout.parts);
      expect(d.floor.builtM2).toBe(seated.floorM2);
    }
    expect(kept).toBeGreaterThan(0);
  });

  it('keeps the second candidate when the first is outside the range and the second inside', () => {
    const input = inputFor('Z220001');
    const seats = seatsOf(input);
    expect(seats.map((x) => x.inside).slice(0, 2)).toEqual([false, true]);
    const d = layoutVolume.run(input)!.description as LayoutDescription;
    expect(d.tried).toBe(2);
    expect(d.fitted).toBe(false);
    expect(d.source).toBe(seats[1].candidate.source.id);
    expect(d.floor.builtM2).toBe(seats[1].seated.floorM2);
  });

  it('fits the pick to the nearest bound when none of the first four is inside, and stops inside', () => {
    const input = inputFor('Z92001');
    const seats = seatsOf(input);
    expect(seats).toHaveLength(1 + EXTRA_TRIES);
    expect(seats.some((x) => x.inside)).toBe(false);
    const d = layoutVolume.run(input)!.description as LayoutDescription;
    expect(d.tried).toBe(1 + EXTRA_TRIES);
    expect(d.source).toBe(seats[0].candidate.source.id);
    expect(d.fitted).not.toBe(false);
    if (d.fitted === false) return;
    expect(d.fitted.steps.length).toBeGreaterThan(0);
    expect(d.fitted.spent).toBe(false);
    const range = floorRangeFor(
      seats[0].seated.floorM2,
      input.homes,
      input.library.floorPerHomeBands
    );
    expect(d.floor.perHomeLowM2).toBeCloseTo(range.lowM2 / input.homes, 9);
    expect(d.floor.perHomeHighM2).toBeCloseTo(range.highM2 / input.homes, 9);
    // seated under the range: fitted up to just inside its low, well short of the floor wanted
    expect(seats[0].seated.floorM2).toBeLessThan(range.lowM2);
    expect(d.floor.builtM2).toBeGreaterThanOrEqual(range.lowM2);
    expect(d.floor.builtM2).toBeLessThanOrEqual(range.highM2);
    expect(d.floor.wantedM2).toBeGreaterThan(range.lowM2 * 1.3);
    expect(d.floor.builtM2 - range.lowM2).toBeLessThan(d.floor.wantedM2 - d.floor.builtM2);
  });

  it('names at least one step for every fit, the peak when it alone lifted the start', () => {
    let fits = 0;
    for (const { input, d } of runs) {
      if (d.fitted === false) continue;
      fits++;
      expect(d.fitted.steps.length).toBeGreaterThan(0);
      if (d.fitted.steps[0] === 'peak') {
        const seats = seatsOf(input);
        expect(d.fitted.startM2).not.toBe(seats[0].seated.floorM2);
      }
      if (d.fitted.steps.includes('none')) {
        expect(d.fitted.steps).toEqual(['none']);
        expect(d.fitted.spent).toBe(true);
      }
    }
    expect(fits).toBeGreaterThan(0);
  });

  it('keeps no seated build inside by whole stories but outside by the floor the guard reads', () => {
    const input = inputFor('4715012');
    const { order, kept } = candidateOrder(input)!;
    const lot = labelSides(input.lot);
    const bands = input.library.floorPerHomeBands;
    const seated = order.map((c) => placeCandidate(c, kept, input, lot, null));
    const whole = (f: (typeof seated)[0]) =>
      volumeColumns(f.built.prisms).reduce((t, c) => t + area(c.rings) * storiesOf(c.topM), 0);
    // the first two are inside by whole stories, outside by the continuous floor; the third inside
    expect(seated.slice(0, 2).map((f) => insideRange(whole(f), input.homes, bands))).toEqual([
      true,
      true
    ]);
    expect(seated.slice(0, 3).map((f) => insideRange(f.floorM2, input.homes, bands))).toEqual([
      false,
      false,
      true
    ]);
    const d = layoutVolume.run(input)!.description as LayoutDescription;
    expect(d.tried).toBe(3);
    expect(d.fitted).toBe(false);
    expect(d.source).toBe(order[2].source.id);
  });

  it("names the peak when the fit's own peak alone lifts the start inside the range", () => {
    const input = inputFor('6582031');
    const d = layoutVolume.run(input)!.description as LayoutDescription;
    expect(d.fitted).toEqual(expect.objectContaining({ steps: ['peak'], spent: false }));
    if (d.fitted === false) return;
    const seats = seatsOf(input);
    expect(seats.some((x) => x.inside)).toBe(false);
    expect(d.fitted.startM2).not.toBe(seats[0].seated.floorM2);
    expect(d.floor.builtM2).toBe(d.fitted.startM2);
  });
});
