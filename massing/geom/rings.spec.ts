import { describe, expect, it } from 'vitest';
import { rect } from '../test/fixtures';
import type { Pt, Ring } from './frame';
import {
  area,
  difference,
  inflate,
  inflateOpen,
  intersect,
  pointInPolygon,
  pointInRing,
  polygons,
  polygonsOfTree,
  region,
  ringArea,
  simplify,
  sweepBoundary,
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

  it('places a C-shaped stray hole by a point inside it, not by its centre', () => {
    // a big box with a hole holding an island; a C-shaped hole, handed back at the top level,
    // wraps round the hole and its centre falls on the island
    const box = rect(0, 0, 40, 40);
    const hole = [...rect(17, 17, 23, 23)].reverse();
    const island = rect(18, 18, 22, 22);
    const c: Ring = (
      [
        [12, 12],
        [28, 12],
        [28, 14],
        [14, 14],
        [14, 26],
        [28, 26],
        [28, 28],
        [12, 28]
      ] as Pt[]
    ).reverse();
    const polys = polygonsOfTree([
      { ring: box, children: [{ ring: hole, children: [{ ring: island, children: [] }] }] },
      { ring: c, children: [] }
    ]);
    // an island comes before the polygon round its hole, as clipper's tree is walked
    expect(polys).toEqual([[island], [box, hole, c]]);
  });

  it('keeps an island inside a stray hole and throws when no polygon holds the hole', () => {
    const box = rect(0, 0, 20, 20);
    const stray = [...rect(5, 5, 15, 15)].reverse();
    const island = rect(8, 8, 12, 12);
    expect(
      polygonsOfTree([
        { ring: box, children: [] },
        { ring: stray, children: [{ ring: island, children: [] }] }
      ])
    ).toEqual([[box, stray], [island]]);
    expect(() => polygonsOfTree([{ ring: stray, children: [] }])).toThrow(/hole/);
    // a sliver under 0.01 m² that clipper's millimetres leave on an edge is no hole: dropped
    // (one of three such in the whole population build, 0.0004 m²)
    const sliver: Ring = [
      [7.624, 9.712],
      [7.624, 12.33],
      [7.625, 12.329],
      [7.625, 10.004],
      [7.581, 9.978],
      [7.625, 9.903],
      [7.625, 9.713]
    ];
    expect(ringArea(sliver)).toBeCloseTo(-0.000395, 6);
    expect(
      polygonsOfTree([
        { ring: box, children: [] },
        { ring: sliver.map(([x, y]): Pt => [x + 30, y]), children: [] }
      ])
    ).toEqual([[box]]);
  });
});

describe('dust', () => {
  it('drops a hole of collinear points that would keep clipper running', () => {
    // a hole clipper left of a real building, all its points on one line to the millimetre
    const hole: Ring = [
      [4.195, 0.125],
      [4.195, 0.126],
      [4.215, 0.126],
      [4.231, 0.125],
      [4.264, 0.125],
      [4.28, 0.125]
    ];
    const outer: Ring = [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10]
    ];
    expect(area(region([outer, hole]))).toBeCloseTo(100, 6);
  }, 5000);

  it('grows an open path either side with square ends', () => {
    const grown = inflateOpen(
      [
        [0, 0],
        [10, 0]
      ],
      2
    );
    expect(grown).toHaveLength(1);
    expect(area(grown)).toBeCloseTo(40, 6);
    const xs = grown[0].map((p) => p[0]);
    const ys = grown[0].map((p) => p[1]);
    expect([Math.min(...xs), Math.max(...xs)]).toEqual([0, 10]);
    expect([Math.min(...ys), Math.max(...ys)]).toEqual([-2, 2]);
  });

  it('sweeps a rectangle along the boundary of a ring', () => {
    const swept = sweepBoundary([rect(0, 0, 10, 10)], rect(-1, -1, 1, 1));
    // the 10 by 10 square's edge grown by 1 each side: 12 by 12 less the 8 by 8 inside
    expect(area(union(swept))).toBeCloseTo(144 - 64, 3);
  });
});
