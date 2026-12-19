import { beforeAll, describe, expect, it } from 'vitest';
import type { Ring } from '../geom/frame';
import { ROOF_ALLOWANCE_M, storiesOf } from '../geom/grid';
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
  seatLayout,
  STORY_SCALE_MOST,
  type FitLimits,
  type Fitted,
  type FloorRange
} from './fit';
import { buildLayout, volumeColumns } from './build';
import { layoutOf } from './read';
import type { BandPart, LayoutPart, PlatePart } from './types';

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
/** The range FIT_CLOSE either side of a floor. */
const around = (wantedM2: number): FloorRange => ({
  lowM2: wantedM2 * (1 - FIT_CLOSE),
  highM2: wantedM2 * (1 + FIT_CLOSE)
});
const inside = (f: Fitted) => f.floorM2 >= f.range.lowM2 && f.floorM2 <= f.range.highM2;
/** Floor as the guard counts it: each column's area times its top over STORY_M. */
const continuous = (columns: readonly { rings: Ring[]; topM: number }[]): number =>
  columns.reduce((sum, c) => sum + (area(c.rings) * c.topM) / STORY_M, 0);
/** Floor of ground `areaM2` built `stories` high, as the guard counts it (the roof allowance in). */
const floorOf = (areaM2: number, stories: number): number =>
  (areaM2 * (stories * STORY_M + ROOF_ALLOWANCE_M)) / STORY_M;
/** A real building's floor as the builder puts it back: whole stories and the roof allowance. */
const asBuilt = (columns: readonly { rings: Ring[]; topM: number }[]): number =>
  columns.reduce((sum, c) => {
    const stories = storiesOf(c.topM);
    return sum + (stories ? floorOf(area(c.rings), stories) : 0);
  }, 0);

describe('fitHomes', () => {
  it('fixes the order: stories scaled first, then the ground, no rear-yard step', () => {
    expect(FIT_ORDER).toEqual(['stories', 'lengths', 'repeats', 'add-part']);
  });

  it('scales stories first and stops as soon as the floor is inside the range', () => {
    // 106.4 m² a story: 6 stories (638.4) is the first count inside 600 to 700
    const f = fitHomes(rowHouse, row, { lowM2: 600, highM2: 700 }, limits({ peakStories: 10 }), {
      mirror: false
    });
    expect(f.steps).toEqual(['stories']);
    expect(barOf(f).stories).toBe(6);
    expect(barOf(f).depthM).toBe(14);
    expect(inside(f)).toBe(true);
    expect(f.aimM2).toBe(600);
  });

  it('goes higher on a small lot than on a large one for the same floor', () => {
    const small = fitHomes(rowHouse, row, around(600), limits({ peakStories: 10 }), {
      mirror: false
    });
    const large = fitHomes(rowHouse, wide, around(600), limits({ peakStories: 10 }), {
      mirror: false
    });
    expect(barOf(small).stories).toBeGreaterThan(barOf(large).stories);
  });

  it('cuts stories first, then the ground in reverse order', () => {
    // one story is 106.4 m², still over: the bar is then cut shorter
    const f = fitHomes(rowHouse, row, { lowM2: 60, highM2: 80 }, limits(), { mirror: false });
    expect(f.steps).toEqual(['stories', 'lengths']);
    expect(barOf(f).stories).toBe(1);
    expect(f.aimM2).toBe(80);
    expect(inside(f)).toBe(true);
  });

  it('never deepens a part toward the rear yard', () => {
    const f = fitHomes(rowHouse, row, { lowM2: 5000, highM2: 6000 }, limits(), { mirror: false });
    expect(f.steps).toEqual(['stories']);
    expect(barOf(f).depthM).toBe(14);
    expect(barOf(f).inM).toBe(0);
    expect(f.spent).toBe(true);
  });

  it('keeps the ratio between a tower and the part under it when scaling stories', () => {
    const tower: LayoutPart = {
      kind: 'tower',
      widthM: 4,
      depthM: 4,
      side: { label: 'street', role: 'front', nth: 0 },
      centre: { alongShare: 0.5, inM: 7 },
      on: 0,
      fromStory: 4,
      stories: 6,
      unplaced: 0
    };
    const layout = { ...rowHouse, parts: [rowHouse.parts[0], tower], source: undefined };
    // (106.4 - 16) * 3 + 16 * 9 = 415.2 m²: about twice that is wanted
    const f = fitHomes(layout, row, { lowM2: 800, highM2: 900 }, limits({ peakStories: 30 }), {
      mirror: false
    });
    expect(f.steps).toEqual(['stories']);
    const [base, top] = f.layout.parts as [BandPart, PlatePart];
    expect(base.stories).toBeGreaterThan(3);
    expect(Math.abs(top.stories - 2 * base.stories)).toBeLessThanOrEqual(1);
    expect(top.fromStory).toBe(base.stories + 1);
    expect(inside(f)).toBe(true);
  });

  it('scales a lower step with its part, never under one story', () => {
    const stepped: BandPart = {
      ...(rowHouse.parts[0] as BandPart),
      steps: [{ stories: 1, outline: [[square(0, 1, 10, 14)]] }]
    };
    const layout = { ...rowHouse, parts: [stepped], source: undefined };
    // 76 m² at 3 stories and 30.4 at 1: wanted, 6 and 2
    const doubled = floorOf(76, 6) + floorOf(30.4, 2);
    const f = fitHomes(layout, row, around(doubled), limits({ peakStories: 10 }), {
      mirror: false
    });
    expect(f.steps).toEqual(['stories']);
    expect(barOf(f).stories).toBe(6);
    expect(barOf(f).steps![0].stories).toBe(2);
    const low = fitHomes(layout, row, around(floorOf(106.4, 1)), limits(), { mirror: false });
    expect(barOf(low).stories).toBe(1);
    expect(barOf(low).steps![0].stories).toBe(1);
  });

  it("never stretches a part past the share of its side its source's part covered", () => {
    // read on a 10 m side with 1 m end gaps kept: on the 7.6 m street side it covers 0.737,
    // its source part 0.8; the wing covers 0.2 of its side as read and as built
    const bar: BandPart = {
      ...(rowHouse.parts[0] as BandPart),
      fromShare: 0.1,
      toShare: 0.9,
      fromEndM: 1,
      toEndM: 1,
      outline: undefined,
      steps: undefined
    };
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
    const layout = { ...rowHouse, parts: [bar, wing], source: undefined };
    const f = fitHomes(layout, row, { lowM2: 5000, highM2: 6000 }, limits({ peakStories: 3 }), {
      mirror: false
    });
    expect(f.steps).toEqual(['lengths']);
    const cover = (part: LayoutPart): number => {
      const copies = (part as BandPart).repeat?.copies ?? [part as BandPart];
      return (
        Math.max(...copies.map((c) => c.toShare)) - Math.min(...copies.map((c) => c.fromShare))
      );
    };
    expect(cover(f.layout.parts[0])).toBeGreaterThan(0.74);
    expect(cover(f.layout.parts[0])).toBeLessThanOrEqual(0.8 + 1e-9);
    expect(cover(f.layout.parts[1])).toBeLessThanOrEqual(0.2 + 1e-9);
  });

  const roomForRearBar = (over: Partial<FitLimits> = {}): FitLimits =>
    limits({
      rearYardLowM: 12,
      rearBarInM: 1,
      seenTogether: new Set(['rear-bar|street-bar']),
      ranges: { ...limits().ranges, 'rear-bar': range([3, 30], [4, 6], [1, 8]) },
      ...over
    });
  const big = { lowM2: 5000, highM2: 6000 };

  it('adds a part only of a kind seen with the kinds there', () => {
    const none = fitHomes(rowHouse, row, big, limits(), { mirror: false });
    const seen = fitHomes(rowHouse, row, big, roomForRearBar(), { mirror: false });
    expect(none.steps).not.toContain('add-part');
    expect(seen.steps).toContain('add-part');
    expect(seen.layout.parts.map((p) => p.kind)).toContain('rear-bar');
  });

  it('adds a rear bar against the rear line, clear of the parts and a yard from them', () => {
    const f = fitHomes(rowHouse, row, big, roomForRearBar(), { mirror: false });
    const index = f.layout.parts.findIndex((p) => p.kind === 'rear-bar');
    const bar = f.layout.parts[index] as BandPart;
    expect([bar.side.label, bar.side.role]).toEqual(['rear', 'back']);
    expect(bar.inM).toBe(1);
    expect(bar.depthM).toBeCloseTo(5, 6);
    const ground = (mine: boolean) =>
      union(...f.built.prisms.filter((p) => (p.partIndex === index) === mine).map((p) => p.rings));
    expect(area(intersect(ground(true), ground(false)))).toBeLessThan(1e-6);
    // the street bar reaches 14 m back: 10.5 m clear of the bar at 1 to 6 m from the rear
    expect(area(intersect(inflate(ground(true), 4 - 0.01), ground(false)))).toBeLessThan(1e-6);
  });

  it('skips a rear bar that would stand on the parts or too near them, or on no rear side', () => {
    // with the default ranges the bar would be 15.25 m deep, over the street bar
    const crowded = fitHomes(
      rowHouse,
      row,
      big,
      limits({ seenTogether: new Set(['rear-bar|street-bar']) }),
      { mirror: false }
    );
    expect(crowded.layout.parts.map((p) => p.kind)).not.toContain('rear-bar');
    // too near: 10 m in from the rear line leaves 1.5 m between the bar and the street bar
    const near = fitHomes(rowHouse, row, big, roomForRearBar({ rearBarInM: 10 }), {
      mirror: false
    });
    expect(near.layout.parts.map((p) => p.kind)).not.toContain('rear-bar');
    // a through lot has streets at both ends and no rear side
    const through = labelSides(lotOf(throughLot()));
    const onThrough = fitHomes(rowHouse, through, big, roomForRearBar(), { mirror: false });
    expect(onThrough.layout.parts.map((p) => p.kind)).not.toContain('rear-bar');
  });

  it('tries the next kind when a rear bar does not fit, and stands a tower only on a part', () => {
    // one story scaled at most STORY_SCALE_MOST times leaves room under the peak for a tower
    const low = (depthM: number) => ({
      ...rowHouse,
      parts: [{ ...(rowHouse.parts[0] as BandPart), depthM, stories: 1 }],
      source: undefined
    });
    const towerRoom = limits({
      seenTogether: new Set(['rear-bar|street-bar', 'street-bar|tower']),
      ranges: { ...limits().ranges, tower: range([4, 5], [4, 5], [1, 8]) },
      peakStories: 100,
      rearYardLowM: 12
    });
    const f = fitHomes(low(16), row, { lowM2: 50000, highM2: 60000 }, towerRoom, {
      mirror: false
    });
    expect(f.steps).toEqual(['stories', 'add-part']);
    expect(barOf(f).stories).toBe(STORY_SCALE_MOST);
    const kinds = f.layout.parts.map((p) => p.kind);
    expect(kinds).not.toContain('rear-bar');
    expect(kinds).toContain('tower');
    const tower = f.layout.parts[kinds.indexOf('tower')];
    expect('on' in tower && tower.on).toBe(0);
    // a tower at the lot's middle, 15.25 m in, where no part stands, is not added
    const short = fitHomes(low(14), row, { lowM2: 50000, highM2: 60000 }, towerRoom, {
      mirror: false
    });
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
    const f = fitHomes(both, row, around(150), limits(), { mirror: false });
    expect(f.layout.parts.map((p) => p.kind)).toEqual(['street-bar', 'rear-bar']);
    expect(f.steps).not.toContain('add-part');
  });

  it('lowers parts above the peak before the first step', () => {
    const tall = { ...rowHouse, parts: [{ ...(rowHouse.parts[0] as BandPart), stories: 8 }] };
    const f = fitHomes(tall, row, around(floorOf(7.6 * 14, 5)), limits(), { mirror: false });
    expect(barOf(f).stories).toBe(5);
    expect(f.clampedParts).toBe(1);
    expect(f.steps).toEqual([]);
  });

  it('takes no step when the floor starts inside the range, and seats a layout as built', () => {
    const asIs = buildLayout(rowHouse, row, { mirror: false });
    const f = fitHomes(rowHouse, row, { lowM2: 350, highM2: 370 }, limits(), { mirror: false });
    expect(f.steps).toEqual([]);
    expect(f.builds).toBe(1);
    expect(f.layout).toBe(rowHouse);
    expect(f.built.prisms).toEqual(asIs.prisms);
    const seated = seatLayout(rowHouse, row, limits(), { mirror: false });
    expect(seated.steps).toEqual([]);
    // as the guard counts it: each column's area times its top over STORY_M (the roof allowance in)
    expect(seated.floorM2).toBeCloseTo((7.6 * 14 * (3 * STORY_M + ROOF_ALLOWANCE_M)) / STORY_M, 6);
    expect(seated.floorM2).toBeCloseTo(continuous(volumeColumns(asIs.prisms)), 9);
    expect(seated.spent).toBe(false);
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
    const kept = fitHomes(layout, row, around(continuous(volumeColumns(asIs.prisms))), fixed, {
      mirror: false
    });
    expect(kept.steps).toEqual([]);
    expect(kept.slivers).toBe(0);
    expect(kept.built.prisms).toEqual(asIs.prisms);
    // a story more on both: the strip is dropped
    const f = fitHomes(layout, row, around(floorOf(7.6 * 13, 6)), fixed, { mirror: false });
    expect(f.steps).toEqual(['stories']);
    expect(f.slivers).toBe(1);
    expect(f.floorM2).toBeCloseTo(floorOf(7.6 * 13, 6), 0);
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
    // a story more on the bar: the 1 m strip at 7 stories goes, the bar under it stays whole
    const f = fitHomes(layout, row, around(floorOf(7.6 * 14, 4)), fixed, { mirror: false });
    expect(f.steps).toEqual(['stories']);
    expect(f.slivers).toBe(1);
    expect(area(union(...f.built.prisms.map((p) => p.rings)))).toBeCloseTo(7.6 * 14, 0);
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
      stories: 1,
      repeat: { count: 2, gapM: 3 }
    };
    const layout = { ...rowHouse, parts: [wing], source: undefined };
    const ranges = limits().ranges;
    // one story at a peak of one: the stories can move neither way
    const fixed = limits({
      peakStories: 1,
      ranges: { ...ranges, 'side-wing': range([3, 3.05], [3, 3], [1, 1]) }
    });
    const copy = floorOf(3 * 3.05, 1);
    const grown = fitHomes(layout, row, around(copy * 5), fixed, { mirror: false });
    expect(grown.steps).toEqual(['repeats']);
    expect(barOf(grown).repeat!.copies).toHaveLength(5);
    const cut = fitHomes(grown.layout, row, around(copy * 4), fixed, { mirror: false });
    expect(cut.steps).toEqual(['repeats']);
    expect(barOf(cut).repeat!.copies).toHaveLength(4);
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
    const perStory = floorOf(30.5 * 0.05 * 3, 1);
    // twelve copies at one story are still over: then six copies are kept
    const f = fitHomes(layout, row, around(perStory * 6), fixed, { mirror: false });
    expect(f.steps).toEqual(['stories', 'repeats']);
    expect((f.layout.parts[0] as BandPart).repeat!.copies).toHaveLength(6);
    expect(f.builds).toBeLessThanOrEqual(12);
  });

  it('stops at the build budget with the closest result so far, spent', () => {
    expect(FIT_BUILDS).toBe(16);
    const wanted = around(2 * 319.2);
    const f = fitHomes(rowHouse, row, wanted, limits(), { mirror: false, builds: 2 });
    expect(f.builds).toBe(2);
    expect(f.outOfBuilds).toBe(true);
    expect(f.spent).toBe(true);
    const free = fitHomes(rowHouse, row, wanted, limits(), { mirror: false });
    expect(free.outOfBuilds).toBe(false);
    expect(free.builds).toBeLessThanOrEqual(FIT_BUILDS);
    expect(Math.abs(f.floorM2 - wanted.lowM2)).toBeGreaterThanOrEqual(
      Math.abs(free.floorM2 - wanted.lowM2)
    );
  });
});

describe('on the sample, with a fold library', () => {
  let folds: Fold[];
  /** Each sample building fitted at its own floor on its own lot, with its fold's limits. */
  let ownFits: { id: string; b: RealBuilding; f: Fitted }[];
  // the folds, then the fits, each in a hook of its own
  beforeAll(() => {
    folds = foldsOf(sampleWithCopies());
  });
  beforeAll(() => {
    ownFits = SAMPLE_IDS.map((id) => {
      const fold = folds.find((x) => x.hidden.some((b) => b.id === id))!;
      const b = fold.hidden.find((x) => x.id === id)!;
      const lot = labelSides(b.lot);
      const wanted = asBuilt(b.massing.columns);
      // the peak refit gives at the building's own floor: no part is above it
      const lim = fitLimitsFor(fold.library, b.band, lot, peakOf(b, wanted));
      return { id, b, f: fitHomes(layoutOf(b), lot, around(wanted), lim, { mirror: false }) };
    });
  });

  /**
   * The floor wanted is the building's own in whole stories (ruling C: the builder's measure).
   * 4715012 misses the builder's 5% on its own lot (build.spec.ts, -5.6%): fitting takes it to
   * within 5% again.
   */
  it('takes no step for a building at its own floor on its own lot', () => {
    expect(ownFits).toHaveLength(SAMPLE_IDS.length);
    for (const { id, b, f } of ownFits) {
      expect(f.clampedParts, id).toBe(0);
      if (id !== '4715012') {
        expect(f.steps, id).toEqual([]);
        expect(f.layout, id).toBe(layoutOf(b));
        expect(f.slivers, id).toBe(0);
      }
      expect(inside(f), id).toBe(true);
    }
  });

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
