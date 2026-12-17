import { describe, expect, it } from 'vitest';
import { staircaseRuns } from '../geom/clean';
import type { Pt, Ring } from '../geom/frame';
import { boxesToMassing, STORY_M, type Massing } from '../geom/massing';
import { area, difference, region, union } from '../geom/rings';
import type { RealBuilding } from '../population/types';
import {
  buildingOn,
  cornerLot,
  courtBuilding,
  lotOf,
  rect,
  type FixtureLot
} from '../test/fixtures';
import {
  arrangementOf,
  mirrored,
  placePart,
  shapeAt,
  type Arrangement,
  type SourcePart
} from './part-shapes';
import { extentsOf } from './shared';

/** A lot `width` by `depth`, the street on the front. */
const plainFixture = (id: string, width: number, depth: number): FixtureLot => ({
  id,
  outer: rect(0, 0, width, depth),
  rings: [rect(0, 0, width, depth)],
  areaM2: width * depth,
  streetSides: [true, false, false, false]
});

/** One column of `stories` over the outline. */
const building = (fixture: FixtureLot, outline: Ring, stories: number): RealBuilding => {
  const massing: Massing = { columns: [{ rings: [outline], topM: stories * STORY_M }] };
  return buildingOn(lotOf(fixture), massing);
};

const partOf = (a: Arrangement, kind: SourcePart['kind']): SourcePart => {
  const found = a.parts.filter((p) => p.kind === kind);
  expect(found.length, `${kind} in ${a.words}`).toBeGreaterThan(0);
  return found.sort((p, q) => area(q.shape) - area(p.shape) || p.index - q.index)[0];
};

const hasVertex = (rings: Ring[], [x, y]: Pt): boolean =>
  rings.some((r) => r.some((p) => Math.abs(p[0] - x) < 1e-6 && Math.abs(p[1] - y) < 1e-6));

describe('part shapes', () => {
  it("keeps its building's outline when stretched: the bay stays, the ends true, the middle longer", () => {
    // a bar 30 x 12 m with a bay 2 m wide and 1 m deep at its back, from x 8 to 10
    const bay: Ring = [
      [0, 0],
      [30, 0],
      [30, 12],
      [10, 12],
      [10, 13],
      [8, 13],
      [8, 12],
      [0, 12]
    ];
    const arrangement = arrangementOf(building(plainFixture('bay', 30, 40), bay, 3));
    const bar = partOf(arrangement, 'street-bar');
    expect(bar.axis).toBe('x');
    expect(area(bar.shape)).toBeCloseTo(30 * 12 + 2, 6);
    // stretched to 40 m: 13.5 m kept true at each end (45% of 30), the middle 3 m made 13
    const shape = shapeAt(bar, { x0: 0, y0: 0, w: 40, d: 13 });
    expect(area(shape)).toBeCloseTo(40 * 12 + 2, 6);
    expect(hasVertex(shape, [8, 13])).toBe(true);
    expect(hasVertex(shape, [10, 13])).toBe(true);
    expect(hasVertex(shape, [40, 12])).toBe(true);
    expect(hasVertex(shape, [40, 0])).toBe(true);
  });

  it('draws no edge from raster cells', () => {
    // an L whose sides fall between the 1 m cells: x 0.4 to 29.7, y 0.3 to 31.3
    const ell: Ring = [
      [0.4, 0.3],
      [29.7, 0.3],
      [29.7, 11.6],
      [6.2, 11.6],
      [6.2, 31.3],
      [0.4, 31.3]
    ];
    const arrangement = arrangementOf(building(plainFixture('ell', 30.5, 40), ell, 3));
    const built = arrangement.parts.filter((p) => p.shape.length && p.fromStory === 1);
    expect(built.length).toBeGreaterThan(1);
    // the parts on the ground cover the footprint, nothing lost to or added from cells
    const whole = union(...built.map((p) => region(p.shape)));
    expect(area(difference(whole, region([ell])))).toBeLessThan(0.01);
    expect(area(difference(region([ell]), whole))).toBeLessThan(0.01);
    for (const p of built) for (const ring of p.shape) expect(staircaseRuns(ring)).toBe(0);
    // the building's own sides, between the cells, are kept
    const all = built.flatMap((p) => p.shape);
    expect(hasVertex(all, [29.7, 0.3])).toBe(true);
    expect(hasVertex(all, [0.4, 31.3])).toBe(true);
  });

  it("places a source over 70% of its street side on about 70% of the target's", () => {
    const source = arrangementOf(building(plainFixture('seventy', 30, 40), rect(0, 0, 21, 12), 3));
    const bar = partOf(source, 'street-bar');
    const target = extentsOf(lotOf(plainFixture('wide', 60, 40)));
    const at = placePart(bar, source.extents, target);
    expect(at.x0).toBeCloseTo(0, 6);
    expect(at.w).toBeCloseTo(42, 6);
    // across the street side, its own depth from the street
    expect(at.y0).toBeCloseTo(0, 6);
    expect(at.d).toBeCloseTo(12, 6);
  });

  it('keeps a part its setback from its own street side', () => {
    // a lot 30 x 30 m on a back street only: a bar 20 m deep, 7 m in from the back line (3 m
    // from the front line, which is no street); onto a lot 60 m deep it stays 7 m from the back
    const backStreet: FixtureLot = {
      ...plainFixture('back-street', 30, 30),
      streetSides: [false, false, true, false]
    };
    const source = arrangementOf(
      buildingOn(lotOf(backStreet), {
        columns: [{ rings: [rect(0, 3, 30, 23)], topM: 3 * STORY_M }]
      })
    );
    const bar = partOf(source, 'street-bar');
    expect(bar.facing).toBe('back');
    const deeper = extentsOf(
      lotOf({ ...backStreet, id: 'deeper', outer: rect(0, 0, 30, 60), rings: [rect(0, 0, 30, 60)] })
    );
    const at = placePart(bar, source.extents, deeper);
    expect(at.y0 + at.d).toBeCloseTo(53, 6);
    expect(at.d).toBeCloseTo(20, 6);
  });

  it('keeps a court its size when the lot is longer', () => {
    const corner = lotOf(cornerLot());
    const source = arrangementOf(
      buildingOn(corner, boxesToMassing([], courtBuilding(), corner.rings))
    );
    const court = partOf(source, 'court');
    const longer = lotOf({
      ...cornerLot(),
      id: 'longer',
      outer: rect(0, 0, 50, 90),
      rings: [rect(0, 0, 50, 90)]
    });
    const at = placePart(court, source.extents, extentsOf(longer));
    expect(at.w).toBeCloseTo(court.box.x1 - court.box.x0, 6);
    expect(at.d).toBeCloseTo(court.box.y1 - court.box.y0, 6);
    // still between the bars: the front 20 m and the rear 20 m are kept true
    expect(at.y0).toBeGreaterThanOrEqual(12 - 1e-6);
    expect(at.y0 + at.d).toBeLessThanOrEqual(90 - 12 + 1e-6);
  });

  it('moves a tower, never resizes it, and stands it on its base', () => {
    const fixture = plainFixture('podium', 40, 40);
    const lot = lotOf(fixture);
    // two stories over the lot, a 20 x 20 m tower to 15 stories
    const boxes = [
      { ring: null, baseM: 0, topM: 2 * STORY_M },
      { ring: rect(10, 10, 30, 30), baseM: 2 * STORY_M, topM: 15 * STORY_M }
    ];
    const source = arrangementOf(
      buildingOn(lot, boxesToMassing([rect(0, 0, 40, 40)], boxes, lot.rings))
    );
    const tower = partOf(source, 'tower');
    const base = partOf(source, 'base');
    expect(tower.on).toBe(base.index);
    expect(tower.axis).toBeNull();
    const target = extentsOf(lotOf(plainFixture('big', 80, 60)));
    expect(tower.stories).toBe(13);
    const at = placePart(tower, source.extents, target);
    expect(at.w).toBeCloseTo(tower.box.x1 - tower.box.x0, 6);
    expect(at.d).toBeCloseTo(tower.box.y1 - tower.box.y0, 6);
    // its middle at the same share of the lot across: x 20 of 40 is 40 of 80
    expect(at.x0 + at.w / 2).toBeCloseTo(40, 6);
  });

  it('mirrors an arrangement across its lot', () => {
    const source = arrangementOf(building(plainFixture('left', 30, 40), rect(0, 0, 21, 12), 3));
    const flipped = mirrored(source);
    const bar = partOf(flipped, 'street-bar');
    expect(bar.box.x0).toBeCloseTo(9, 6);
    expect(bar.box.x1).toBeCloseTo(30, 6);
    expect(area(bar.shape)).toBeCloseTo(21 * 12, 6);
    expect(mirrored(flipped)).toBe(source);
  });
});
