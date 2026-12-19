import { beforeAll, describe, expect, it } from 'vitest';
import type { Ring } from '../geom/frame';
import { storiesOf } from '../geom/grid';
import { STORY_M } from '../geom/massing';
import { area, inflate, intersect, union } from '../geom/rings';
import { foldsOf, type Fold } from '../judge/folds';
import { PART_KINDS } from '../parts/ranges';
import { labelSides } from '../sides/label';
import { partRangesFor, type KindRange } from '../strategies/parts-growth';
import { peakOf } from '../strategies/refit';
import { extentsOf } from '../strategies/shared';
import {
  buildingOn,
  lotOf,
  rect,
  rowLot,
  SAMPLE_IDS,
  throughLot,
  sampleWithCopies,
  wideRowLot
} from '../test/fixtures';
import type { Library } from '../judge/library';
import type { RealBuilding } from '../population/types';
import {
  FIT_BUILDS,
  FIT_CLOSE,
  FIT_ORDER,
  fitHomes,
  fitLimitsFor,
  kindsSeenTogether,
  rearBarInMFor,
  rearYardLowFor,
  type FitLimits,
  type Fitted
} from './fit';
import { buildLayout, volumeColumns } from './build';
import { band } from './operators';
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
  rearBarInM: null,
  seenTogether: new Set(),
  ...over
});
const row = labelSides(lotOf(rowLot())); // 7.6 by 30.5 m
const wide = labelSides(lotOf(wideRowLot())); // 11 by 30 m
const rowHouse = layoutOf(
  buildingOn(lotOf(rowLot()), { columns: [{ rings: [rect(0, 0, 7.6, 14)], topM: 3 * STORY_M }] })
); // 319.2 m²
const square = (from: number, to: number, inFrom: number, inTo: number) => [
  { alongShare: from, inM: inFrom },
  { alongShare: to, inM: inFrom },
  { alongShare: to, inM: inTo },
  { alongShare: from, inM: inTo }
];
const barOf = (f: Fitted) => f.layout.parts[0] as BandPart;
const close = (f: Fitted) => Math.abs(f.floorM2 / f.wantedM2 - 1) <= FIT_CLOSE;
/** Floor in whole stories, as the builder's result and the judge count it. */
const storied = (columns: readonly { rings: Ring[]; topM: number }[]): number =>
  columns.reduce((sum, c) => sum + area(c.rings) * storiesOf(c.topM), 0);

describe('fitHomes', () => {
  it('fixes the order: ground before height', () => {
    expect(FIT_ORDER).toEqual(['lengths', 'rear-yard', 'repeats', 'stories', 'add-part']);
  });

  it('grows the ground first, then stories, each only as far as needed', () => {
    const yard = fitHomes(rowHouse, row, 1.5 * 319.2, limits(), { mirror: false });
    expect(yard.steps).toEqual(['rear-yard']);
    expect(barOf(yard).stories).toBe(3);
    expect(close(yard)).toBe(true);
    // the yard at its low is not enough: a story more, then the ground back as far as needed
    const f = fitHomes(rowHouse, row, 2 * 319.2, limits(), { mirror: false });
    expect(f.steps).toEqual(['rear-yard', 'stories', 'rear-yard']);
    expect(barOf(f).stories).toBe(4);
    expect(barOf(f).depthM).toBeCloseTo((2 * 319.2) / (7.6 * 4), 0);
    expect(close(f)).toBe(true);
  });

  it('goes higher on a small lot than on a large one for the same floor', () => {
    const small = fitHomes(rowHouse, row, 600, limits(), { mirror: false });
    const large = fitHomes(rowHouse, wide, 600, limits(), { mirror: false });
    expect(barOf(small).stories).toBeGreaterThan(barOf(large).stories);
  });

  it('cuts back in reverse order, inside the ranges', () => {
    const f = fitHomes(rowHouse, row, 0.5 * 319.2, limits(), { mirror: false });
    expect(f.steps).toEqual(['stories', 'rear-yard']);
    expect(barOf(f).stories).toBe(2);
    // shallower only until the floor is within FIT_CLOSE: 10.5 m gives the floor wanted
    expect(barOf(f).depthM).toBeGreaterThan(10);
    expect(barOf(f).depthM).toBeLessThan(11.1);
    expect(close(f)).toBe(true);
  });

  it('never makes the rear yard shallower than the low', () => {
    const f = fitHomes(rowHouse, row, 5000, limits({ rearYardLowM: 12 }), { mirror: false });
    expect(barOf(f).inM + barOf(f).depthM).toBeLessThanOrEqual(30.5 - 12 + 0.01);
    expect(f.spent).toBe(true);
  });

  const roomForRearBar = (over: Partial<FitLimits> = {}): FitLimits =>
    limits({
      rearYardLowM: 12,
      rearBarInM: 1,
      seenTogether: new Set(['rear-bar|street-bar']),
      ranges: { ...limits().ranges, 'rear-bar': range([3, 30], [4, 6], [1, 8]) },
      ...over
    });

  it('adds a part only of a kind seen with the kinds there', () => {
    const none = fitHomes(rowHouse, row, 5000, limits(), { mirror: false });
    const seen = fitHomes(rowHouse, row, 5000, roomForRearBar(), { mirror: false });
    expect(none.steps).not.toContain('add-part');
    expect(seen.steps).toContain('add-part');
    expect(seen.layout.parts.map((p) => p.kind)).toContain('rear-bar');
  });

  it('adds a rear bar against the rear line, clear of the parts and a yard from them', () => {
    const f = fitHomes(rowHouse, row, 5000, roomForRearBar(), { mirror: false });
    const index = f.layout.parts.findIndex((p) => p.kind === 'rear-bar');
    const bar = f.layout.parts[index] as BandPart;
    expect([bar.side.label, bar.side.role]).toEqual(['rear', 'back']);
    expect(bar.inM).toBe(1);
    expect(bar.depthM).toBeCloseTo(5, 6);
    const ground = (mine: boolean) =>
      union(...f.built.prisms.filter((p) => (p.partIndex === index) === mine).map((p) => p.rings));
    expect(area(intersect(ground(true), ground(false)))).toBeLessThan(1e-6);
    // the street bar reaches 18.5 m back: 12 m from the rear, 6 m clear of the bar at 1 to 6 m
    expect(area(intersect(inflate(ground(true), 4 - 0.01), ground(false)))).toBeLessThan(1e-6);
  });

  it('skips a rear bar that would stand on the parts or too near them, or on no rear side', () => {
    // with the default ranges the bar would be 15.25 m deep, over the street bar
    const crowded = fitHomes(
      rowHouse,
      row,
      5000,
      limits({ seenTogether: new Set(['rear-bar|street-bar']) }),
      { mirror: false }
    );
    expect(crowded.layout.parts.map((p) => p.kind)).not.toContain('rear-bar');
    // too near: a yard of 8 m leaves 2 m between the bar and the street bar
    const near = fitHomes(rowHouse, row, 5000, roomForRearBar({ rearYardLowM: 8 }), {
      mirror: false
    });
    expect(near.layout.parts.map((p) => p.kind)).not.toContain('rear-bar');
    // a through lot has streets at both ends and no rear side
    const through = labelSides(lotOf(throughLot()));
    const onThrough = fitHomes(rowHouse, through, 5000, roomForRearBar(), { mirror: false });
    expect(onThrough.layout.parts.map((p) => p.kind)).not.toContain('rear-bar');
  });

  it('tries the next kind when a rear bar does not fit, and stands a tower only on a part', () => {
    const f = fitHomes(
      rowHouse,
      row,
      5000,
      limits({
        seenTogether: new Set(['rear-bar|street-bar', 'street-bar|tower']),
        ranges: {
          ...limits().ranges,
          'street-bar': range([3, 30], [8, 22.5], [1, 4]),
          tower: range([4, 5], [4, 5], [1, 8])
        },
        peakStories: 8,
        rearYardLowM: 12
      }),
      { mirror: false }
    );
    const kinds = f.layout.parts.map((p) => p.kind);
    expect(kinds).not.toContain('rear-bar');
    expect(kinds).toContain('tower');
    const tower = f.layout.parts[kinds.indexOf('tower')];
    expect('on' in tower && tower.on).toBe(0);
    // a tower at the lot's middle, 15.25 m in, where no part stands, is not added
    const short = fitHomes(
      rowHouse,
      row,
      5000,
      limits({
        seenTogether: new Set(['street-bar|tower']),
        ranges: {
          ...limits().ranges,
          'street-bar': range([3, 30], [14, 14], [1, 8]),
          tower: range([4, 5], [4, 5], [1, 8])
        }
      }),
      { mirror: false }
    );
    expect(short.layout.parts.map((p) => p.kind)).not.toContain('tower');
  });

  it('never takes off a part the source had', () => {
    const rear: BandPart = {
      ...(rowHouse.parts[0] as BandPart),
      kind: 'rear-bar',
      side: { label: 'rear', role: 'back', nth: 0 },
      depthM: 6
    };
    const both = { ...rowHouse, parts: [rowHouse.parts[0], rear], source: undefined };
    const f = fitHomes(both, row, 150, limits(), { mirror: false });
    expect(f.layout.parts.map((p) => p.kind)).toEqual(['street-bar', 'rear-bar']);
    expect(f.steps).not.toContain('add-part');
  });

  it('lowers parts above the peak before the first step', () => {
    const tall = { ...rowHouse, parts: [{ ...(rowHouse.parts[0] as BandPart), stories: 8 }] };
    const f = fitHomes(tall, row, 7.6 * 14 * 5, limits(), { mirror: false });
    expect(barOf(f).stories).toBe(5);
    expect(f.clampedParts).toBe(1);
    expect(f.steps).toEqual([]);
  });

  it('takes a step cut to no stories away with its ground: a cut never adds floor', () => {
    const stepped: BandPart = {
      ...(rowHouse.parts[0] as BandPart),
      steps: [{ stories: 1, outline: [[square(0, 1, 10, 14)]] }]
    };
    const layout = { ...rowHouse, parts: [stepped], source: undefined };
    const fixed = limits({
      ranges: { ...limits().ranges, 'street-bar': range([7.6, 7.6], [14, 14], [1, 8]) }
    });
    const before = buildLayout(layout, row, { mirror: false });
    const f = fitHomes(layout, row, 7.6 * 10 * 2, fixed, { mirror: false });
    expect(f.steps).toEqual(['stories']);
    expect(f.floorM2).toBeLessThanOrEqual(storied(volumeColumns(before.prisms)));
    expect(area(union(...f.built.prisms.map((p) => p.rings)))).toBeCloseTo(76, 0);
    expect(f.floorM2).toBeCloseTo(152, 0);
  });

  it('drops a column an opening of 0.75 m erases, once the build has changed, and counts it', () => {
    const block: BandPart = {
      ...(rowHouse.parts[0] as BandPart),
      kind: 'deep-block',
      depthM: 13,
      stories: 5
    };
    const layout = { ...rowHouse, parts: [rowHouse.parts[0], block], source: undefined };
    const fixed = limits({
      peakStories: 8,
      ranges: { ...limits().ranges, 'street-bar': range([7.6, 7.6], [14, 14], [1, 8]) }
    });
    // as it is: a 1 m strip of the bar stands behind the block, and nothing is dropped
    const asIs = buildLayout(layout, row, { mirror: false });
    const kept = fitHomes(layout, row, storied(volumeColumns(asIs.prisms)), fixed, {
      mirror: false
    });
    expect(kept.steps).toEqual([]);
    expect(kept.slivers).toBe(0);
    expect(kept.built.prisms).toEqual(asIs.prisms);
    // a story more on both: the strip is dropped
    const f = fitHomes(layout, row, 610, fixed, { mirror: false });
    expect(f.steps).toEqual(['stories']);
    expect(f.slivers).toBe(1);
    expect(f.floorM2).toBeCloseTo(7.6 * 13 * 6, 0);
  });

  it('drops a sliver only from the parts at least as tall as its column', () => {
    const strip: BandPart = {
      ...(rowHouse.parts[0] as BandPart),
      kind: 'deep-block',
      inM: 13,
      depthM: 1,
      stories: 6
    };
    const layout = { ...rowHouse, parts: [rowHouse.parts[0], strip], source: undefined };
    const fixed = limits({
      peakStories: 8,
      ranges: {
        ...limits().ranges,
        'street-bar': range([7.6, 7.6], [14, 14], [1, 8]),
        'deep-block': range([7.6, 7.6], [1, 1], [1, 8])
      }
    });
    // a story more on both: the 1 m strip at 7 stories goes, the bar under it stays whole
    const f = fitHomes(layout, row, 7.6 * 14 * 4, fixed, { mirror: false });
    expect(f.steps).toEqual(['stories']);
    expect(f.slivers).toBe(1);
    expect(area(union(...f.built.prisms.map((p) => p.rings)))).toBeCloseTo(7.6 * 14, 0);
  });

  it('never stretches a part into the rear yard strip', () => {
    const wing: BandPart = {
      ...(rowHouse.parts[0] as BandPart),
      kind: 'side-wing',
      side: { label: 'side', role: 'left', nth: 0 },
      fromShare: 0.3,
      toShare: 0.5,
      fromEndM: 0,
      toEndM: 0,
      inM: 0,
      depthM: 3,
      outline: undefined,
      steps: undefined
    };
    const layout = { ...rowHouse, parts: [wing], source: undefined };
    const fixed = limits({
      rearYardLowM: 8,
      ranges: { ...limits().ranges, 'side-wing': range([3, 30], [3, 3], [3, 3]) }
    });
    const f = fitHomes(layout, row, 5000, fixed, { mirror: false });
    expect(f.steps).toEqual(['lengths']);
    const rear = row.sides.find((s) => s.label === 'rear')!;
    const strip = band(row, rear, { fromM: 0, toM: rear.lengthM, inM: 0, depthM: 8 });
    expect(area(intersect(union(...f.built.prisms.map((p) => p.rings)), strip))).toBeLessThan(0.5);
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

/** Four row houses of band 0 leaving yards of 0, 2, 6 and 10 m; the last two have rear bars. */
const yardLibrary = (): Library => {
  const buildings = [30.5, 28.5, 24.5, 20.5].map((depthM, k): RealBuilding => {
    const b = buildingOn(lotOf(rowLot()), {
      columns: [{ rings: [rect(0, 0, 7.6, depthM)], topM: STORY_M }]
    });
    return { ...b, id: `y${k}` };
  });
  return {
    buildings,
    parts: [
      { buildingId: 'y2', band: 0, kind: 'rear-bar' },
      { buildingId: 'y3', band: 0, kind: 'rear-bar' },
      { buildingId: 'y0', band: 0, kind: 'street-bar' }
    ]
  } as unknown as Library;
};

describe('the yard and rear bar figures', () => {
  it("takes the yard low as the 25th percentile (the lower) of the band's yards, none counted as 0", () => {
    const library = yardLibrary();
    expect(rearYardLowFor(library, 0, 30.5)).toBeCloseTo(2, 6);
    expect(rearYardLowFor(library, 2, 30.5)).toBeNull();
  });

  it("puts an added rear bar at the median yard behind the band's buildings with rear bars", () => {
    expect(rearBarInMFor(yardLibrary(), 0)).toBeCloseTo(8, 6);
    expect(rearBarInMFor(yardLibrary(), 3)).toBeNull();
  });

  it('reads nothing from the library until a figure is asked for', () => {
    const touched: string[] = [];
    const library = new Proxy(yardLibrary(), {
      get(target, key, receiver) {
        touched.push(String(key));
        return Reflect.get(target, key, receiver);
      }
    });
    const lim = fitLimitsFor(library, 0, row, 5);
    expect(touched).toEqual([]);
    expect(lim.peakStories).toBe(5);
    expect(touched).toEqual([]);
    expect(lim.rearYardLowM).toBeCloseTo(2, 6);
    expect(touched).toContain('buildings');
  });

  it('has no yard low on a lot with no rear side', () => {
    const through = labelSides(lotOf(throughLot()));
    expect(fitLimitsFor(yardLibrary(), 0, through, 5).rearYardLowM).toBeNull();
  });
});

describe('the cost of a fit', () => {
  const copies = (count: number): BandPart => ({
    ...(rowHouse.parts[0] as BandPart),
    kind: 'side-wing',
    side: { label: 'side', role: 'left', nth: 0 },
    fromShare: 0,
    toShare: 0.05,
    fromEndM: 0,
    toEndM: 0,
    inM: 0,
    depthM: 3,
    outline: undefined,
    steps: undefined,
    repeat: { count, gapM: 1 }
  });
  const fixed = limits({
    ranges: { ...limits().ranges, 'side-wing': range([1.5, 1.6], [3, 3], [3, 3]) }
  });

  it('takes copies off by halving', () => {
    const layout = { ...rowHouse, parts: [copies(12)], source: undefined };
    const perCopy = 30.5 * 0.05 * 3 * 3;
    const f = fitHomes(layout, row, perCopy * 2, fixed, { mirror: false });
    expect(f.steps).toEqual(['repeats']);
    expect((f.layout.parts[0] as BandPart).repeat!.copies).toHaveLength(2);
    // the first build, then halving over 11 counts of copies
    expect(f.builds).toBeLessThanOrEqual(1 + 5);
  });

  it('stops at the build budget with the closest result so far, spent', () => {
    expect(FIT_BUILDS).toBe(16);
    const f = fitHomes(rowHouse, row, 2 * 319.2, limits(), { mirror: false, builds: 3 });
    expect(f.builds).toBe(3);
    expect(f.outOfBuilds).toBe(true);
    expect(f.spent).toBe(true);
    const free = fitHomes(rowHouse, row, 2 * 319.2, limits(), { mirror: false });
    expect(free.outOfBuilds).toBe(false);
    expect(free.builds).toBeLessThanOrEqual(FIT_BUILDS);
    expect(Math.abs(f.floorM2 - 2 * 319.2)).toBeGreaterThanOrEqual(
      Math.abs(free.floorM2 - 2 * 319.2)
    );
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
      const wanted = storied(b.massing.columns);
      // the peak refit gives at the building's own floor: no part is above it
      const lim = fitLimitsFor(fold.library, b.band, lot, peakOf(b, wanted));
      const f = fitHomes(layoutOf(b), lot, wanted, lim, { mirror: false });
      expect(f.clampedParts, id).toBe(0);
      if (id !== '4715012') {
        expect(f.steps, id).toEqual([]);
        expect(f.layout, id).toBe(layoutOf(b));
        expect(f.slivers, id).toBe(0);
      }
      expect(close(f), id).toBe(true);
    }
  }, 30_000);

  it('reads limits from the library', () => {
    const fold = folds[0];
    const lot = labelSides(fold.hidden[0].lot);
    const lim = fitLimitsFor(fold.library, 1, lot, 6);
    expect(lim.ranges).toEqual(partRangesFor(fold.library, 1));
    expect(lim.peakStories).toBe(6);
    expect(lim.rearYardLowM).toBe(rearYardLowFor(fold.library, 1, extentsOf(lot.lot).depth));
    expect(lim.rearBarInM).toBe(rearBarInMFor(fold.library, 1));
    expect([...lim.seenTogether].every((k) => k === k.split('|').sort().join('|'))).toBe(true);
  });
});
