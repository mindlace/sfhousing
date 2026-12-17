import { describe, expect, it } from 'vitest';
import { rect } from '../test/fixtures';
import type { Ring } from './frame';
import {
  area,
  difference,
  inflate,
  intersect,
  pointInPolygon,
  pointInRing,
  polygons,
  region,
  ringArea,
  simplify,
  union
} from './rings';

describe('ring operations', () => {
  it('normalises any winding to CCW outers and CW holes', () => {
    const outerCw = [...rect(0, 0, 10, 10)].reverse();
    const holeCcw = rect(4, 4, 6, 6);
    const out = region([outerCw, holeCcw]);
    // 10 × 10 − 2 × 2 = 96
    expect(area(out)).toBeCloseTo(96, 6);
    const polys = polygons(out);
    expect(polys).toHaveLength(1);
    expect(ringArea(polys[0][0])).toBeCloseTo(100, 6);
    expect(ringArea(polys[0][1])).toBeCloseTo(-4, 6);
  });

  it('drops repeated points', () => {
    const repeated: Ring = [
      [0, 0],
      [0, 0],
      [5, 0],
      [5, 4],
      [5, 4],
      [0, 4],
      [0, 0]
    ];
    const out = region([repeated]);
    expect(out).toHaveLength(1);
    expect(out[0]).toHaveLength(4);
    expect(area(out)).toBeCloseTo(20, 6);
  });

  it('unions, subtracts and intersects by area', () => {
    const a = region([rect(0, 0, 10, 10)]);
    const b = region([rect(5, 0, 15, 10)]);
    // overlap 5 × 10 = 50
    expect(area(union(a, b))).toBeCloseTo(150, 6);
    expect(area(difference(a, b))).toBeCloseTo(50, 6);
    expect(area(intersect(a, b))).toBeCloseTo(50, 6);
    // a hole in one region is filled by the other: 100 − 4 + 4
    const holed = region([rect(0, 0, 10, 10), rect(4, 4, 6, 6)]);
    expect(area(union(holed, region([rect(3, 3, 7, 7)])))).toBeCloseTo(100, 6);
  });

  it('keeps an island inside a hole as its own polygon', () => {
    const out = region([rect(0, 0, 10, 10), rect(2, 2, 8, 8), rect(4, 4, 6, 6)]);
    const polys = polygons(out);
    expect(polys).toHaveLength(2);
    // 100 − 36 = 64 with one hole; the island 4
    const areas = polys.map((p) => area(p)).sort((x, y) => x - y);
    expect(areas[0]).toBeCloseTo(4, 6);
    expect(areas[1]).toBeCloseTo(64, 6);
  });

  it('opens a square cornered shape back to itself', () => {
    const square = region([rect(0, 0, 10, 10)]);
    expect(area(inflate(inflate(square, -0.75), 0.75))).toBeCloseTo(100, 6);
    // a 0.5 m strip vanishes under the same opening
    expect(area(inflate(inflate(region([rect(0, 0, 10, 0.5)]), -0.75), 0.75))).toBe(0);
  });

  it('simplifies a 0.1 m jog away', () => {
    const jog: Ring = [
      [0, 0],
      [5, 0],
      [5, 0.1],
      [10, 0.1],
      [10, 10],
      [0, 10]
    ];
    const out = simplify(region([jog]), 0.25);
    expect(out).toHaveLength(1);
    expect(out[0].length).toBeLessThanOrEqual(5);
  });

  it('finds points in rings and in polygons with holes', () => {
    const outer = rect(0, 0, 10, 10);
    const hole = [...rect(4, 4, 6, 6)].reverse();
    expect(pointInRing([5, 5], outer)).toBe(true);
    expect(pointInRing([11, 5], outer)).toBe(false);
    expect(pointInPolygon([5, 5], [outer, hole])).toBe(false);
    expect(pointInPolygon([2, 5], [outer, hole])).toBe(true);
  });

  it('keeps a hole that touches its outer at a point with the polygon around it', () => {
    // A box with a notch cut from it and a crumb's hole whose corner lies on the notch's edge:
    // clipper hands the hole back at the top level, and a column made of the outer alone covered
    // the crumb's ground (from a random column set of massing.spec.ts).
    const outer: Ring = [
      [-27.679, -2.42],
      [-45.483, 11.23],
      [-55.293, -1.565],
      [-48.478, -6.79],
      [-44.39, -1.458],
      [-36.602, -7.429],
      [-40.69, -12.761],
      [-37.49, -15.216]
    ];
    const hole: Ring = [
      [-42.898, -2.602],
      [-42.776, -2.443],
      [-42.3, -2.808],
      [-42.422, -2.967]
    ];
    const polys = polygons([outer, hole]);
    expect(polys).toHaveLength(1);
    expect(polys[0]).toHaveLength(2);
    expect(area(polys[0])).toBeCloseTo(ringArea(outer) - Math.abs(ringArea(hole)), 6);
    expect(area(polys[0])).toBeCloseTo(295.656, 3);
  });
});
