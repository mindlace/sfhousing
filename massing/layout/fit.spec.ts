import { beforeAll, describe, expect, it } from 'vitest';
import type { Ring } from '../geom/frame';
import { storiesOf } from '../geom/grid';
import { STORY_M } from '../geom/massing';
import { area } from '../geom/rings';
import { foldsOf, type Fold } from '../judge/folds';
import { PART_KINDS } from '../parts/ranges';
import { labelSides } from '../sides/label';
import { partRangesFor, rearYardLow, type KindRange } from '../strategies/parts-growth';
import { extentsOf } from '../strategies/shared';
import {
  buildingOn,
  lotOf,
  rect,
  rowLot,
  SAMPLE_IDS,
  sampleWithCopies,
  wideRowLot
} from '../test/fixtures';
import {
  FIT_CLOSE,
  FIT_ORDER,
  fitHomes,
  fitLimitsFor,
  kindsSeenTogether,
  type FitLimits,
  type Fitted
} from './fit';
import { layoutOf } from './read';
import type { BandPart } from './types';

const range = (w: [number, number], d: [number, number], s: [number, number]): KindRange => ({
  widthM: w,
  depthM: d,
  stories: s
});
const limits = (over: Partial<FitLimits> = {}): FitLimits => ({
  ranges: Object.fromEntries(
    PART_KINDS.map((k) => [k, range([3, 30], [8, 22.5], [1, 8])])
  ) as FitLimits['ranges'],
  peakStories: 5,
  rearYardLowM: 8,
  seenTogether: new Set(),
  ...over
});
const row = labelSides(lotOf(rowLot())); // 7.6 by 30.5 m
const wide = labelSides(lotOf(wideRowLot())); // 11 by 30 m
const rowHouse = layoutOf(
  buildingOn(lotOf(rowLot()), { columns: [{ rings: [rect(0, 0, 7.6, 14)], topM: 3 * STORY_M }] })
); // 319.2 m²
const barOf = (f: Fitted) => f.layout.parts[0] as BandPart;
const close = (f: Fitted) => Math.abs(f.floorM2 / f.wantedM2 - 1) <= FIT_CLOSE;
/** Floor in whole stories, as the builder's result and the judge count it. */
const storied = (columns: readonly { rings: Ring[]; topM: number }[]): number =>
  columns.reduce((sum, c) => sum + area(c.rings) * storiesOf(c.topM), 0);

describe('fitHomes', () => {
  it('fixes the order', () => {
    expect(FIT_ORDER).toEqual(['stories', 'lengths', 'repeats', 'rear-yard', 'add-part']);
  });

  it('grows stories first, then the yard, each only as far as needed', () => {
    const f = fitHomes(rowHouse, row, 1.5 * 319.2, limits(), { mirror: false });
    expect(f.steps).toEqual(['stories', 'rear-yard']);
    expect(barOf(f).stories).toBe(4);
    expect(close(f)).toBe(true);
  });

  it('goes higher on a small lot than on a large one for the same floor', () => {
    const small = fitHomes(rowHouse, row, 600, limits(), { mirror: false });
    const large = fitHomes(rowHouse, wide, 600, limits(), { mirror: false });
    expect(barOf(small).stories).toBeGreaterThan(barOf(large).stories);
  });

  it('cuts back in reverse order, inside the ranges', () => {
    const f = fitHomes(rowHouse, row, 0.5 * 319.2, limits(), { mirror: false });
    expect(f.steps).toEqual(['rear-yard', 'lengths']);
    expect(barOf(f).depthM).toBeCloseTo(8, 1);
    expect(close(f)).toBe(true);
  });

  it('never makes the rear yard shallower than the low', () => {
    const f = fitHomes(rowHouse, row, 5000, limits({ rearYardLowM: 12 }), { mirror: false });
    expect(barOf(f).inM + barOf(f).depthM).toBeLessThanOrEqual(30.5 - 12 + 0.01);
    expect(f.spent).toBe(true);
  });

  it('adds a part only of a kind seen with the kinds there', () => {
    const none = fitHomes(rowHouse, row, 5000, limits(), { mirror: false });
    const seen = fitHomes(
      rowHouse,
      row,
      5000,
      limits({ seenTogether: new Set(['rear-bar|street-bar']) }),
      { mirror: false }
    );
    expect(none.steps).not.toContain('add-part');
    expect(seen.steps).toContain('add-part');
    expect(seen.layout.parts.map((p) => p.kind)).toContain('rear-bar');
  });

  it('adds copies of a repeat one gap along while they fit, and takes them off again', () => {
    const wing: BandPart = {
      ...(rowHouse.parts[0] as BandPart),
      kind: 'side-wing',
      side: { label: 'side', role: 'left', nth: 0 },
      fromShare: 0.1,
      toShare: 0.2,
      fromEndM: 0,
      toEndM: 0,
      inM: 0,
      depthM: 3,
      outline: undefined,
      steps: undefined,
      repeat: { count: 2, gapM: 3 }
    };
    const layout = { ...rowHouse, parts: [wing], source: undefined };
    const ranges = limits().ranges;
    const fixed = limits({
      ranges: { ...ranges, 'side-wing': range([3, 3.05], [3, 3], [3, 3]) }
    });
    const grown = fitHomes(layout, row, 3 * 3 * 3.05 * 5, fixed, { mirror: false });
    expect(grown.steps).toEqual(['repeats']);
    expect(barOf(grown).repeat!.copies).toHaveLength(5);
    const cut = fitHomes(grown.layout, row, 3 * 3 * 3.05 * 3, fixed, { mirror: false });
    expect(cut.steps).toEqual(['repeats']);
    expect(barOf(cut).repeat!.copies).toHaveLength(3);
  });
});

describe('the library limits', () => {
  it('pairs kinds one library building shows together, sorted', () => {
    const library = {
      parts: [
        { buildingId: 'a', band: 1, kind: 'street-bar' },
        { buildingId: 'a', band: 1, kind: 'rear-bar' },
        { buildingId: 'b', band: 1, kind: 'tower' },
        { buildingId: 'c', band: 2, kind: 'side-wing' },
        { buildingId: 'c', band: 2, kind: 'street-bar' }
      ]
    } as unknown as Parameters<typeof kindsSeenTogether>[0];
    expect([...kindsSeenTogether(library, 1)]).toEqual(['rear-bar|street-bar']);
    expect([...kindsSeenTogether(library, 2)]).toEqual(['side-wing|street-bar']);
  });
});

describe('on the sample, with a fold library', () => {
  let folds: Fold[];
  beforeAll(() => {
    folds = foldsOf(sampleWithCopies());
  }, 60_000);

  /**
   * The floor wanted is the building's own in whole stories (ruling C: the builder's measure).
   * 4715012 misses the builder's 5% on its own lot (build.spec.ts, -5.6%): fitting takes it to
   * within FIT_CLOSE.
   */
  it('takes no step for a building at its own floor on its own lot', () => {
    for (const id of SAMPLE_IDS) {
      const fold = folds.find((f) => f.hidden.some((b) => b.id === id))!;
      const b = fold.hidden.find((x) => x.id === id)!;
      const lot = labelSides(b.lot);
      const lim = fitLimitsFor(fold.library, b.band, lot, 99);
      const f = fitHomes(layoutOf(b), lot, storied(b.massing.columns), lim, { mirror: false });
      if (id !== '4715012') expect(f.steps, id).toEqual([]);
      expect(close(f), id).toBe(true);
    }
  }, 30_000);

  it('reads limits from the library', () => {
    const fold = folds[0];
    const lot = labelSides(fold.hidden[0].lot);
    const lim = fitLimitsFor(fold.library, 1, lot, 6);
    expect(lim.ranges).toEqual(partRangesFor(fold.library, 1));
    expect(lim.peakStories).toBe(6);
    expect(lim.rearYardLowM).toBe(rearYardLow(fold.library, extentsOf(lot.lot).depth));
    expect([...lim.seenTogether].every((k) => k === k.split('|').sort().join('|'))).toBe(true);
  });
});
