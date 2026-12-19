import { beforeAll, describe, expect, it } from 'vitest';
import { fnv1a32 } from '../../src/lib/generator/seed';
import { floorAreaM2, solidsToMassing } from '../geom/massing';
import { homesWanted, outsideFloorPerHomeRange } from '../judge/fitted';
import { makeLibrary } from '../judge/library';
import { SLIVER_OPENING_M } from '../layout/fit';
import { foldsOf, type Fold } from '../judge/folds';
import { buildLayout, volumeColumns, type Built } from '../layout/build';
import { layoutOf } from '../layout/read';
import type { BandPart, Layout, LayoutPart } from '../layout/types';
import { storiesOf } from '../geom/grid';
import { area, inflate, polygons } from '../geom/rings';
import { meshSolids } from '../mesh/flatten';
import { meshOfPrisms, toModelSpace } from '../mesh/make';
import { bandOf, type RealBuilding } from '../population/types';
import { labelSides } from '../sides/label';
import {
  cornerLot,
  corneredTriangleLot,
  diagonalBackLot,
  holedFrontLot,
  lotOf,
  lShapeLot,
  rowLot,
  SAMPLE_IDS,
  sampleWithCopies,
  syntheticPopulation,
  type FixtureLot
} from '../test/fixtures';
import {
  candidateOrder,
  copyOfSource,
  EXTRA_TRIES,
  floorRangeFor,
  FOOTPRINT_KEPT_MAX_SHARE,
  FOOTPRINT_KEPT_SHARE,
  insideRange,
  keepsFootprint,
  keptAfterFootprint,
  layoutVolume,
  placeCandidate,
  survivingBorrowed,
  volumeOrFallback,
  type LayoutDescription
} from './layout';
import { peakOf, streetBar } from './refit';
import { floorWanted } from './shared';
import type { StrategyInput, StrategyOutput } from './types';

interface Run {
  input: StrategyInput;
  fold: Fold;
  b: RealBuilding;
  out: StrategyOutput;
  d: LayoutDescription;
}
let runs: Run[];
let folds: Fold[];
/** A hidden lot of the sample's folds run as the judge's run gives it to the strategy. */
const runOf = (id: string): Run => {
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
};
beforeAll(() => {
  folds = foldsOf(sampleWithCopies());
  runs = SAMPLE_IDS.map(runOf);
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
      const at = seats.findIndex((x) => x.candidate.source.id === d.source);
      expect(at).toBeGreaterThanOrEqual(0);
      const { seated, inside } = seats[at];
      expect(inside).toBe(true);
      // only the first rule stops the seating early
      if (d.kept !== 'footprint') expect(d.tried).toBe(candidateOrder(input)!.order.length);
      expect(seated.steps).toEqual([]);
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
    const input = inputFor('Z210001');
    const { order, kept } = candidateOrder(input)!;
    const lot = labelSides(input.lot);
    const bands = input.library.floorPerHomeBands;
    const seated = order.slice(0, 2).map((c) => placeCandidate(c, kept, input, lot, null));
    const whole = (f: (typeof seated)[0]) =>
      volumeColumns(f.built.prisms).reduce((t, c) => t + area(c.rings) * storiesOf(c.topM), 0);
    // the first is inside by whole stories, outside by the continuous floor; the second inside
    expect(seated.map((f) => insideRange(whole(f), input.homes, bands))).toEqual([true, true]);
    expect(seated.map((f) => insideRange(f.floorM2, input.homes, bands))).toEqual([false, true]);
    const d = layoutVolume.run(input)!.description as LayoutDescription;
    expect(d.tried).toBe(2);
    expect(d.fitted).toBe(false);
    expect(d.source).toBe(order[1].source.id);
  });

  it("names the peak when the fit's own peak alone lowers the start inside the range", () => {
    const input = inputFor('Z186001');
    const d = layoutVolume.run(input)!.description as LayoutDescription;
    expect(d.fitted).toEqual(expect.objectContaining({ steps: ['peak'], spent: false }));
    if (d.fitted === false) return;
    const seats = seatsOf(input);
    expect(seats.some((x) => x.inside)).toBe(false);
    expect(d.fitted.startM2).not.toBe(seats[0].seated.floorM2);
    expect(d.floor.builtM2).toBe(d.fitted.startM2);
  });
});

describe('version 3: which seated candidate is kept', () => {
  /** A hand-built lot on a fold's library, the near-copy distance set when asked. */
  const handInput = (
    fixture: FixtureLot,
    homes: number,
    seed: number,
    group: number,
    nearCopyM?: number
  ): StrategyInput => {
    const library = folds.find((f) => f.group === group)!.library;
    return {
      lot: lotOf(fixture),
      homes,
      seed,
      library:
        nearCopyM === undefined
          ? library
          : { ...library, nearCopy: { ...library.nearCopy, distance: nearCopyM } }
    };
  };
  const describedRun = (input: StrategyInput) =>
    layoutVolume.run(input)!.description as LayoutDescription;

  it("keeps a seated build taller than the peak at its source's own stories", () => {
    const { input, d } = runOf('Z31001');
    expect(d.fitted).toBe(false);
    const source = input.library.buildings.find((b) => b.id === d.source)!;
    const tallest = Math.max(...source.massing.columns.map((c) => storiesOf(c.topM)));
    expect(peakOf(source, floorWanted(input))).toBeLessThan(tallest);
    // seated with no part lowered: the parts are the source's own
    expect(d.parts).toEqual(layoutOf(source).parts);
  });

  it('still lowers parts to the peak inside a fit', () => {
    // Z186001: none of the four inside as seated; the pick's fit lowers it to the peak at the aim
    const { input, d } = runOf('Z186001');
    expect(d.kept).toBe('fitted');
    expect(d.fitted).not.toBe(false);
    if (d.fitted === false) return;
    expect(d.fitted.steps[0]).toBe('peak');
    const source = input.library.buildings.find((b) => b.id === d.source)!;
    const peak = peakOf(source, d.floor.perHomeHighM2 * input.homes);
    const top = (parts: LayoutPart[]) =>
      Math.max(
        ...parts.map((p) => (p.kind === 'base' ? 0 : Math.max(0, p.fromStory - 1)) + p.stories)
      );
    expect(top(layoutOf(source).parts)).toBeGreaterThan(peak);
    expect(top(d.parts)).toBeLessThanOrEqual(peak);
  });

  it('keeps a later candidate that keeps 90% of its footprint over an earlier one inside', () => {
    expect(FOOTPRINT_KEPT_SHARE).toBe(0.9);
    // diagonalBackLot, 45 homes, seed 1, group 2: Z47001 inside keeping 70%, Z186001 inside 105%
    const d = describedRun(handInput(diagonalBackLot(), 45, 1, 2));
    expect(d.kept).toBe('footprint');
    expect(d.source).toBe('Z186001');
    expect(d.tried).toBe(2);
    expect(d.footprintShare).toBeGreaterThanOrEqual(FOOTPRINT_KEPT_SHARE);
    expect(d.fitted).toBe(false);
  });

  it('passes over a candidate that is a copy of its source for the next not a copy', () => {
    // holedFrontLot, 8 homes, seed 1, group 2: Z181001 (keeps 130%), Z13001 (79%), Z21001 and
    // Z211001 (130%), the first, third and fourth nearer their sources than Z13001
    const seated = describedRun(handInput(holedFrontLot(), 8, 1, 2));
    expect([seated.kept, seated.source, seated.tried]).toEqual(['footprint', 'Z181001', 1]);
    // copies by a near-copy distance between them: the one not a copy is kept, footprint or not
    const skipped = describedRun(handInput(holedFrontLot(), 8, 1, 2, 6));
    expect([skipped.kept, skipped.source, skipped.tried]).toEqual(['range', 'Z13001', 4]);
    expect(skipped.footprintShare).toBeLessThan(FOOTPRINT_KEPT_SHARE);
  });

  it('keeps the first inside when every candidate inside is a copy', () => {
    const all = describedRun(handInput(holedFrontLot(), 8, 1, 2, 1000));
    expect([all.kept, all.source, all.tried]).toEqual(['copy-fallback', 'Z181001', 4]);
    // 4715013: only its pick is inside the range, and kept though a copy
    const { input } = runs.find((r) => r.b.id === '4715013')!;
    const only = describedRun({
      ...input,
      library: { ...input.library, nearCopy: { ...input.library.nearCopy, distance: 1000 } }
    });
    expect([only.kept, only.source, only.fitted]).toEqual(['copy-fallback', 'Z108001', false]);
  });

  it('prefers inside, not a copy and 90% of footprint, then not a copy, then inside', () => {
    // diagonalBackLot as above: Z47001 at 3.78 from its source, Z186001 to Z26001 at 6.49
    const at = (nearCopyM: number | undefined) => {
      const d = describedRun(handInput(diagonalBackLot(), 45, 1, 2, nearCopyM));
      return [d.kept, d.source];
    };
    expect(at(undefined)).toEqual(['footprint', 'Z186001']);
    // the first a copy: the next is not, and keeps its footprint
    expect(at(5)).toEqual(['footprint', 'Z186001']);
    // every one a copy: the first inside
    expect(at(7)).toEqual(['copy-fallback', 'Z47001']);
  });

  it("names the rule that kept each sample lot's build, and the footprint share kept", () => {
    for (const { d } of runs) {
      expect(['footprint', 'range', 'copy-fallback', 'fitted']).toContain(d.kept);
      expect(d.kept === 'fitted').toBe(d.fitted !== false);
      expect(d.footprintShare).toBeGreaterThan(0);
      if (d.kept === 'footprint') expect(d.footprintShare).toBeGreaterThanOrEqual(0.9);
    }
  });
});

describe('version 4: the footprint kept within bounds', () => {
  it('refuses the footprint preference to a candidate under 0.9 or over 1.5 of its source', () => {
    expect(FOOTPRINT_KEPT_SHARE).toBe(0.9);
    expect(FOOTPRINT_KEPT_MAX_SHARE).toBe(1.5);
    expect(keepsFootprint(0.89)).toBe(false);
    expect(keepsFootprint(0.9)).toBe(true);
    expect(keepsFootprint(1.3)).toBe(true);
    expect(keepsFootprint(1.5)).toBe(true);
    // the slab of 7546102 kept 2.94 of its source's footprint
    expect(keepsFootprint(1.51)).toBe(false);
    expect(keepsFootprint(2.94)).toBe(false);
  });

  it('keeps by the footprint rule only a build within the bounds on the sample lots', () => {
    for (const { d } of runs)
      if (d.kept === 'footprint') expect(keepsFootprint(d.footprintShare), d.source).toBe(true);
  });
});

describe('version 3, fix round 1', () => {
  /** Column polygons an opening by SLIVER_OPENING_M erases. */
  const sliversOf = (columns: readonly { rings: [number, number][][] }[]): number =>
    columns.reduce(
      (n, c) =>
        n + polygons(c.rings).filter((p) => area(inflate(p, -SLIVER_OPENING_M)) < 1e-6).length,
      0
    );

  it("cleans a seated build of slivers off its source's own lot", () => {
    // 0617005: its candidates as built hold a sliver polygon (the copies' own buildings do)
    const { input, d } = runs.find((r) => r.b.id === '0617005')!;
    expect(d.fitted).toBe(false);
    const { order, kept } = candidateOrder(input)!;
    const seated = placeCandidate(order[0], kept, input, labelSides(input.lot), null);
    const raw = buildLayout(layoutOf(order[0].source), labelSides(input.lot), {
      mirror: order[0].mirror,
      borrow: () => null
    });
    expect(sliversOf(volumeColumns(raw.prisms))).toBeGreaterThan(0);
    expect(sliversOf(volumeColumns(seated.built.prisms))).toBe(0);
    // and every sample lot's kept seat, the columns its mesh is made of
    for (const { input, d, b } of runs) {
      if (d.fitted !== false) continue;
      const { order: all, kept: rest } = candidateOrder(input)!;
      const keptOne = all.find((c) => c.source.id === d.source)!;
      const seat = placeCandidate(keptOne, rest, input, labelSides(input.lot), null);
      expect(sliversOf(seat.columns), b.id).toBe(0);
      expect(seat.columns).toEqual(volumeColumns(seat.built.prisms));
    }
  });

  /**
   * A library of the 12 sample buildings and 40 synthetic ones, without the 240 copies: no two
   * of its buildings are alike, so its near-copy distance is a real one (0.11), over 0.
   */
  let ownLibrary: ReturnType<typeof makeLibrary>;
  beforeAll(() => {
    ownLibrary = makeLibrary([
      ...syntheticPopulation(40).buildings,
      ...sampleWithCopies().buildings.filter((b) => SAMPLE_IDS.includes(b.id))
    ]);
  });
  const ownSeat = (id: string) => {
    const b = ownLibrary.buildings.find((x) => x.id === id)!;
    const input: StrategyInput = { lot: b.lot, homes: 10, seed: 1, library: ownLibrary };
    const candidate = { source: b, rank: 0, mirror: false, keptShare: 1 };
    const seated = placeCandidate(candidate, [], input, labelSides(b.lot), null);
    return { b, input, seated };
  };

  it("keeps a build on its source's own lot as the builder makes it", () => {
    const { b, seated } = ownSeat('0617005');
    const raw = buildLayout(layoutOf(b), labelSides(b.lot), { mirror: false, borrow: () => null });
    expect(seated.built.prisms).toEqual(raw.prisms);
  });

  it("calls a source seated on its own lot a copy at the library's own near-copy distance", () => {
    expect(ownLibrary.nearCopy.distance).toBeGreaterThan(0);
    const { b, input, seated } = ownSeat('1843035');
    const mesh = toModelSpace(meshOfPrisms(volumeColumns(seated.built.prisms)), b.lot);
    expect(copyOfSource(mesh, b, input)).toBe('copy');
  });

  it('reads a build on a lot outside its frame as unmeasured, and keeps it only after the rest', () => {
    const library = folds.find((f) => f.group === 0)!.library;
    // lShapeLot reaches x = -30: the measures cannot read a build on it
    const input: StrategyInput = { lot: lotOf(lShapeLot()), homes: 4, seed: 1, library };
    const d = layoutVolume.run(input)!.description as LayoutDescription;
    expect([d.kept, d.source, d.tried, d.fitted]).toEqual(['unmeasured', 'Z186001', 4, false]);
    const { order, kept } = candidateOrder(input)!;
    const seated = placeCandidate(order[0], kept, input, labelSides(input.lot), null);
    const mesh = toModelSpace(meshOfPrisms(volumeColumns(seated.built.prisms)), input.lot);
    expect(copyOfSource(mesh, order[0].source, input)).toBe('unmeasured');
    // the order after the first rule: measured not a copy, measured a copy, unmeasured
    const pick = (readings: ('copy' | 'not-copy' | 'unmeasured')[]) => {
      const r = keptAfterFootprint(
        readings.map((reading, at) => ({ reading, at, share: 1 })),
        (x) => x.reading
      )!;
      return [r.keptBy, r.seat.at];
    };
    expect(pick(['unmeasured', 'copy', 'not-copy'])).toEqual(['range', 2]);
    expect(pick(['unmeasured', 'copy', 'copy'])).toEqual(['copy-fallback', 1]);
    expect(pick(['unmeasured', 'unmeasured'])).toEqual(['unmeasured', 0]);
    expect(keptAfterFootprint([], () => 'copy')).toBeNull();
  });
});

describe('version 4, fix round 1: the range rules keep no spread build beside another', () => {
  const pick = (seats: { share: number; reading: 'copy' | 'not-copy' | 'unmeasured' }[]) => {
    const r = keptAfterFootprint(
      seats.map((seat, at) => ({ ...seat, at })),
      (x) => x.reading
    );
    return r && [r.keptBy, r.seat.at];
  };

  it('passes over a seat over 1.5 of its footprint for one under it, by either rule', () => {
    expect(
      pick([
        { share: 2.9, reading: 'not-copy' },
        { share: 0.7, reading: 'not-copy' }
      ])
    ).toEqual(['range', 1]);
    expect(
      pick([
        { share: 2.9, reading: 'copy' },
        { share: 0.7, reading: 'copy' }
      ])
    ).toEqual(['copy-fallback', 1]);
    expect(
      pick([
        { share: 2.9, reading: 'not-copy' },
        { share: 1.5, reading: 'copy' }
      ])
    ).toEqual(['copy-fallback', 1]);
  });

  it('keeps none when every seat inside is over 1.5: the pick goes to the fit', () => {
    expect(
      pick([
        { share: 2.9, reading: 'not-copy' },
        { share: 1.6, reading: 'copy' }
      ])
    ).toBeNull();
  });

  it('says a fit over 1.5 was kept for want of any other when every seat inside was over', () => {
    // corneredTriangleLot, fold 0, 4 homes: every candidate inside the range keeps over 1.5 of
    // its source's footprint, and the fit of the pick does too
    const library = folds.find((f) => f.group === 0)!.library;
    const out = layoutVolume.run({ lot: lotOf(corneredTriangleLot()), homes: 4, seed: 1, library });
    const d = out!.description as LayoutDescription;
    expect(d.kept).toBe('spread-fallback');
    expect(d.footprintShare).toBeGreaterThan(1.5);
    expect(d.fitted).not.toBe(false);
  });
});
