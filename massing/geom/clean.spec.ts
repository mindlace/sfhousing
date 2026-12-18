import { describe, expect, it } from 'vitest';
import { cellUnionAlong, intersectRect, rect, skewLot } from '../test/fixtures';
import type { Ring } from './frame';
import { checkSolids, cleanSolids, corners, splitHoles, staircaseRuns } from './clean';
import type { Solid } from './massing';
import { area, difference, intersect, polygons, region, ringArea } from './rings';

const solid = (ring: Ring, bottomM: number, topM: number, stories: number): Solid => ({
  ring,
  bottomM,
  topM,
  stories
});

/** A ring from (x, y) climbing up-left in square steps of `stepM`, `count` steps. */
const stairFrom = (x: number, y: number, stepM: number, count: number): Ring => {
  const pts: Ring = [];
  for (let k = 0; k < count; k++) {
    pts.push([x - k * stepM, y + k * stepM]);
    pts.push([x - (k + 1) * stepM, y + k * stepM]);
  }
  pts.push([x - count * stepM, y + count * stepM]);
  return pts;
};

describe('checking solids', () => {
  const lot = rect(0, 0, 20, 30);

  it('finds a solid outside the lot, two overlapping and one unsupported', () => {
    const bad = [
      solid(rect(15, 0, 25, 10), 0, 9.3, 3), // 5 × 10 = 50 m² past x = 20
      solid(rect(0, 0, 10, 10), 0, 9.3, 3),
      solid(rect(5, 0, 12, 10), 0, 9.3, 3), // overlaps the one before over 5 × 10 = 50 m²
      solid(rect(0, 20, 10, 30), 9.3, 15.5, 2), // nothing under it
      solid(rect(2, 2, 8, 8), 9.3, 12.4, 1), // on the second, whose top is its bottom
      solid(rect(15, 12, 20.2, 14), 0, 6.2, 2) // 0.2 × 2 = 0.4 m² out: within the tolerance
    ];
    expect(checkSolids(bad, [lot])).toEqual({ outsideLot: 1, overlapping: 1, unsupported: 1 });
  });

  it('holds a solid up on the union of two below and lets stacked ranges touch', () => {
    const good = [
      solid(rect(0, 0, 10, 10), 0, 9.3, 3),
      solid(rect(10, 0, 20, 10), 0, 9.32, 3), // its top within 0.05 m of the upper bottom
      solid(rect(5, 2, 15, 8), 9.3, 15.5, 2)
    ];
    expect(checkSolids(good, [lot])).toEqual({ outsideLot: 0, overlapping: 0, unsupported: 0 });
  });
});

describe('staircases', () => {
  it('counts the staircase of a cell union along a diagonal and none on a clipped rectangle', () => {
    expect(staircaseRuns(cellUnionAlong(skewLot()))).toBeGreaterThan(0);
    expect(staircaseRuns(intersectRect(skewLot()))).toBe(0);
  });

  it('counts one run of four steps cut into a corner, with a repeated point inside it', () => {
    // (10, 6) climbs to (6, 10) in four 1 m steps: eight 1 m edges turning left, right, ...
    const ring: Ring = [[0, 0], [10, 0], ...stairFrom(10, 6, 1, 4), [0, 10]];
    expect(staircaseRuns(ring)).toBe(1);
    const repeated = [...ring.slice(0, 5), ring[4], ...ring.slice(5)];
    expect(staircaseRuns(repeated)).toBe(1);
    // with 1 m counted long there is no run
    expect(staircaseRuns(ring, 0.9)).toBe(0);
  });

  it('needs four edges in a run', () => {
    // one step: up 8, left 1, up 4, then left 9 and down: the alternating edges number four,
    // but the long left 9 leaves only three (8, 1, 4) with every horizontal short
    const ring: Ring = [
      [0, 0],
      [10, 0],
      [10, 8],
      [9, 8],
      [9, 12],
      [0, 12]
    ];
    expect(staircaseRuns(ring)).toBe(0);
    expect(staircaseRuns(rect(0, 0, 1, 1))).toBe(0); // short, but turning the same way
  });

  it('counts the stair of a cell union along a shallow diagonal', () => {
    // sides 10° off square: 1 m treads, risers about 1 / tan 10° = 5.7 m long
    const shift = 35 * Math.tan((10 * Math.PI) / 180);
    const outer: Ring = [
      [0, 0],
      [40, 0],
      [40 + shift, 35],
      [shift, 35]
    ];
    const shallow = { id: 'shallow', outer, rings: [outer], areaM2: 1400, streetSides: [] };
    expect(staircaseRuns(cellUnionAlong(shallow))).toBe(2); // one up each side
  });

  it('counts no stair in bay windows on a straight front', () => {
    // three 3 m bays 1 m deep: the turns go right, left, left, right, two and two
    const ring: Ring = [
      [0, 0],
      [2, 0],
      [2, -1],
      [5, -1],
      [5, 0],
      [8, 0],
      [8, -1],
      [11, -1],
      [11, 0],
      [14, 0],
      [14, -1],
      [17, -1],
      [17, 0],
      [20, 0],
      [20, 10],
      [0, 10]
    ];
    expect(staircaseRuns(ring)).toBe(0);
  });

  it('counts no stair in a front stepped 3 m both ways', () => {
    const ring: Ring = [[0, 0], [20, 0], [20, 20], ...stairFrom(20, 20, 3, 4).slice(1), [0, 32]];
    // (20, 20) back to (8, 32) in four 3 m steps, then down the left side
    expect(ring[ring.length - 2]).toEqual([8, 32]);
    expect(staircaseRuns(ring)).toBe(0);
    expect(staircaseRuns(ring, 3.5)).toBe(1); // the same stair, counted once it is short
  });

  it('counts one run wherever the ring starts, across its start too', () => {
    const ring: Ring = [[0, 0], [10, 0], ...stairFrom(10, 6, 1, 4), [0, 10]];
    for (let start = 0; start < ring.length; start++) {
      const turned = [...ring.slice(start), ...ring.slice(0, start)];
      expect(staircaseRuns(turned)).toBe(1);
    }
    // two stairs on opposite corners, the second the first turned 180° about (10, 9): two runs
    const upper = stairFrom(20, 14, 1, 4); // (20, 14) to (16, 18)
    const lower = upper.map(([x, y]): [number, number] => [20 - x, 18 - y]); // (0, 4) to (4, 0)
    const two: Ring = [[20, 0], ...upper, [0, 18], ...lower];
    expect(staircaseRuns(two)).toBe(2);
    expect(staircaseRuns([...two.slice(5), ...two.slice(0, 5)])).toBe(2);
  });
});

describe('splitting holes', () => {
  it('splits a ring with a hole into hole-free pieces of the same area', () => {
    const pieces = splitHoles([rect(0, 0, 20, 20), [...rect(8, 8, 12, 12)].reverse()]);
    expect(pieces.length).toBeGreaterThanOrEqual(2);
    // 400 − 16 = 384
    expect(pieces.reduce((s, r) => s + ringArea(r), 0)).toBeCloseTo(384, 6);
    for (const piece of pieces) {
      expect(ringArea(piece)).toBeGreaterThan(0);
      expect(polygons(region([piece]))).toHaveLength(1);
      expect(polygons(region([piece]))[0]).toHaveLength(1);
    }
    // the pieces fill the ring and nothing else
    expect(area(region(pieces))).toBeCloseTo(384, 6);
  });

  it('splits two holes and an L-shaped one', () => {
    const lShaped = region([rect(12, 2, 18, 4), rect(12, 2, 14, 10)]); // 12 + 12 − 4 = 20
    const rings = [rect(0, 0, 20, 12), ...region([rect(2, 2, 6, 6)]).map((r) => [...r].reverse())];
    const holes = lShaped.map((r) => [...r].reverse());
    const pieces = splitHoles([...rings, ...holes]);
    // 240 − 16 − 20 = 204
    expect(pieces.reduce((s, r) => s + ringArea(r), 0)).toBeCloseTo(204, 6);
    for (const piece of pieces) expect(polygons(region([piece]))[0]).toHaveLength(1);
  });

  it('leaves a ring with no hole as it is', () => {
    const pieces = splitHoles([rect(0, 0, 5, 5)]);
    expect(pieces).toHaveLength(1);
    expect(ringArea(pieces[0])).toBeCloseTo(25, 6);
  });
});

describe('cleaning solids', () => {
  const lot = rect(0, 0, 40, 30);
  // 20 × 20 with its corner cut from (20, 14) to (14, 20) in twenty 0.3 m steps
  const stepped: Ring = [[0, 0], [20, 0], ...stairFrom(20, 14, 0.3, 20), [0, 20]];
  const input: Solid[] = [
    solid(stepped, 0, 9.3, 3),
    solid(rect(2, 2, 12, 12), 9.3, 12.4, 1), // on the stepped one
    // four bars of one height round a 10 × 12 court: a ring with a hole once unioned
    solid(rect(22, 0, 40, 4), 0, 6.2, 2),
    solid(rect(22, 16, 40, 20), 0, 6.2, 2),
    solid(rect(22, 4, 26, 16), 0, 6.2, 2),
    solid(rect(36, 4, 40, 16), 0, 6.2, 2),
    solid(rect(30, 20, 30.5, 25), 0, 6.2, 2), // a 0.5 m fin off the rear bar
    solid(rect(38, 22, 45, 29), 0, 6.2, 2), // runs 5 m past the lot
    solid(rect(0, 22, 20, 22.6), 0, 3.1, 1), // a 0.6 m sliver
    solid(rect(30, 25, 31.8, 27), 0, 3.1, 1) // 1.8 × 2 = 3.6 m²
  ];

  it('cleans to simple rings with no sliver under 4 m2 and no staircase', () => {
    expect(staircaseRuns(stepped)).toBeGreaterThan(0);
    const out = cleanSolids(input, [lot]);
    for (const s of out) {
      expect(ringArea(s.ring)).toBeGreaterThanOrEqual(4);
      expect(staircaseRuns(s.ring)).toBe(0);
      const polys = polygons(region([s.ring]));
      expect(polys).toHaveLength(1);
      expect(polys[0]).toHaveLength(1); // no hole, no self-crossing
      expect(area(polys[0])).toBeCloseTo(ringArea(s.ring), 3);
    }
    expect(checkSolids(out, [lot])).toEqual({ outsideLot: 0, overlapping: 0, unsupported: 0 });
    expect(out.filter((s) => s.topM === 3.1)).toEqual([]); // sliver and small piece gone
    const areaAt = (top: number) =>
      out.filter((s) => s.topM === top).reduce((sum, s) => sum + ringArea(s.ring), 0);
    // bars 18 × 20 − 10 × 12 = 240, the fin opened away, plus 2 × 7 = 14 inside the lot
    expect(areaAt(6.2)).toBeCloseTo(254, 0);
    expect(out.filter((s) => s.topM === 6.2).length).toBeGreaterThanOrEqual(3); // court split
    // 400 less the cut corner, a triangle of about 6 × 6 / 2 = 18
    expect(Math.abs(areaAt(9.3) - 382)).toBeLessThan(2);
    expect(areaAt(12.4)).toBeCloseTo(100, 1);
  });

  it('cuts a solid down to what holds it up', () => {
    const out = cleanSolids(
      [solid(rect(0, 0, 10, 10), 0, 9.3, 3), solid(rect(5, 0, 15, 10), 9.3, 12.4, 1)],
      [lot]
    );
    expect(checkSolids(out, [lot])).toEqual({ outsideLot: 0, overlapping: 0, unsupported: 0 });
    expect(out.find((s) => s.topM === 12.4)!.ring).toBeDefined();
    expect(ringArea(out.find((s) => s.topM === 12.4)!.ring)).toBeCloseTo(50, 3);
  });

  it('gives the same solids for the same input', () => {
    expect(cleanSolids(input, [lot])).toEqual(cleanSolids(input, [lot]));
  });

  // a 70° tip, 20 m tall, cut off by a 0.7 m edge: opening with miters would rebuild the point
  const halfAngle = (35 * Math.PI) / 180;
  const halfBase = 20 * Math.tan(halfAngle);
  const tipY = 20 - 0.35 / Math.tan(halfAngle);
  const blunted: Ring = [
    [0, 0],
    [2 * halfBase, 0],
    [halfBase + 0.35, tipY],
    [halfBase - 0.35, tipY]
  ];
  const outsideOf = (solids: Solid[], limit: Ring[]): number =>
    area(difference(region(solids.map((s) => s.ring)), region(limit)));

  it('keeps a blunted acute tip inside the lot', () => {
    const out = cleanSolids([solid(blunted, 0, 9.3, 3)], [blunted]);
    expect(out.length).toBeGreaterThan(0);
    expect(outsideOf(out, [blunted])).toBeLessThan(1e-4);
  });

  it('keeps a raised solid on a blunted support and off a blunted neighbour', () => {
    const lot = rect(0, 0, 40, 30);
    const out = cleanSolids(
      [solid(blunted, 0, 9.3, 3), solid(rect(0, 0, 40, 30), 9.3, 12.4, 1)],
      [lot]
    );
    const upper = out.filter((s) => s.bottomM === 9.3);
    expect(upper.length).toBeGreaterThan(0);
    expect(outsideOf(upper, [blunted])).toBeLessThan(1e-4);

    const around = cleanSolids(
      [solid(blunted, 0, 20, 6), solid(rect(0, 0, 40, 30), 0, 9.3, 3)],
      [lot]
    );
    const tall = region(around.filter((s) => s.topM === 20).map((s) => s.ring));
    const low = region(around.filter((s) => s.topM === 9.3).map((s) => s.ring));
    expect(area(low)).toBeGreaterThan(0);
    expect(area(intersect(tall, low))).toBeLessThan(1e-4);
  });

  it('returns nothing for nothing', () => {
    expect(cleanSolids([], [lot])).toEqual([]);
  });
});

describe('corners', () => {
  it('counts the corners of every solid', () => {
    const triangle: Ring = [
      [0, 0],
      [4, 0],
      [0, 4]
    ];
    expect(corners([solid(rect(0, 0, 5, 5), 0, 3, 1), solid(triangle, 0, 3, 1)])).toBe(7);
  });
});

describe('the tidy on a whole building', () => {
  const lot = rect(0, 0, 40, 30);
  // a tall 10 x 20 m column with a 0.8 m tongue reaching 6 m into the lower 20 x 20 m one
  const tall: Ring = [
    [0, 0],
    [10, 0],
    [10, 8],
    [16, 8],
    [16, 8.8],
    [10, 8.8],
    [10, 20],
    [0, 20]
  ];
  const lowNotched: Ring = [
    [10, 0],
    [30, 0],
    [30, 20],
    [10, 20],
    [10, 8.8],
    [16, 8.8],
    [16, 8],
    [10, 8]
  ];
  const areaAt = (out: Solid[], top: number) =>
    out.filter((s) => s.topM === top).reduce((sum, s) => sum + ringArea(s.ring), 0);
  const groundOf = (out: Solid[]) => area(region(out.map((s) => s.ring)));

  it('keeps a tongue inside the building with the column it belongs to', () => {
    const out = cleanSolids([solid(tall, 0, 15.5, 5), solid(lowNotched, 0, 9.3, 3)], [lot]);
    expect(checkSolids(out, [lot])).toEqual({ outsideLot: 0, overlapping: 0, unsupported: 0 });
    // the tongue's own column is the touching one whose top is nearest: no gap, nothing raised
    expect(groundOf(out)).toBeCloseTo(600, 1);
    expect(areaAt(out, 15.5)).toBeCloseTo(204.8, 1);
    expect(areaAt(out, 9.3)).toBeCloseTo(395.2, 1);
  });

  it('opens no seam inside a building, however narrow', () => {
    // a 0.3 m column at 12.4 m between a 15.5 m and a 6.2 m one, across the whole building
    const out = cleanSolids(
      [
        solid(rect(0, 0, 20, 30), 0, 15.5, 5),
        solid(rect(20, 0, 20.3, 30), 0, 12.4, 4),
        solid(rect(20.3, 0, 40, 30), 0, 6.2, 2)
      ],
      [rect(-5, -5, 45, 35)]
    );
    const ground = region(out.map((s) => s.ring));
    expect(area(ground)).toBeCloseTo(1200, 1);
    expect(polygons(ground)).toHaveLength(1);
    expect(polygons(ground)[0]).toHaveLength(1);
    // the seam goes to the touching column whose top is nearest 12.4 m
    expect(areaAt(out, 15.5)).toBeCloseTo(609, 1);
    expect(areaAt(out, 6.2)).toBeCloseTo(591, 1);
  });

  it('gives a thin column to the touching one whose top is nearest, not the longest edge', () => {
    // a 1 m strip at 3.1 m shares 30 m with a 12.4 m column and 20 m with a 6.2 m one
    const out = cleanSolids(
      [
        solid(rect(0, 0, 20, 30), 0, 12.4, 4),
        solid(rect(20, 0, 21, 30), 0, 3.1, 1),
        solid(rect(21, 5, 40, 25), 0, 6.2, 2)
      ],
      [rect(-5, -5, 45, 35)]
    );
    expect(checkSolids(out, [rect(-5, -5, 45, 35)])).toEqual({
      outsideLot: 0,
      overlapping: 0,
      unsupported: 0
    });
    expect(areaAt(out, 12.4)).toBeCloseTo(600, 1);
    expect(areaAt(out, 6.2)).toBeCloseTo(410, 1);
  });

  it('keeps a thin wall that closes a court, and never fills the court', () => {
    // four bars round a 30 x 28.8 m court; the north bar is 1.2 m thick
    const bars = [
      rect(5, 5, 45, 10),
      rect(5, 10, 10, 38.8),
      rect(40, 10, 45, 38.8),
      rect(5, 38.8, 45, 40)
    ];
    const big = rect(0, 0, 50, 45);
    const out = cleanSolids(
      bars.map((r) => solid(r, 0, 12.4, 4)),
      [big]
    );
    const ground = region(out.map((s) => s.ring));
    expect(area(ground)).toBeCloseTo(40 * 35 - 30 * 28.8, 1);
    const [polygon] = polygons(ground);
    expect(polygons(ground)).toHaveLength(1);
    expect(polygon).toHaveLength(2);
    expect(Math.abs(ringArea(polygon[1]))).toBeCloseTo(30 * 28.8, 1);
  });

  it('still loses a thin tongue on the outside of the building', () => {
    const low: Ring = [
      [10, 0],
      [30, 0],
      [30, 8],
      [36, 8],
      [36, 8.8],
      [30, 8.8],
      [30, 20],
      [10, 20]
    ];
    const out = cleanSolids([solid(rect(0, 0, 10, 20), 0, 15.5, 5), solid(low, 0, 9.3, 3)], [lot]);
    expect(groundOf(out)).toBeCloseTo(600, 1);
    expect(area(intersect(region(out.map((s) => s.ring)), [rect(30, 7, 37, 10)]))).toBeLessThan(
      0.01
    );
  });

  it('gives a piece under 4 m² inside the building to its neighbour', () => {
    // a 1.8 x 2 m roof part at 12.4 m sits in the low column's corner against the tall one
    const out = cleanSolids(
      [
        solid(rect(0, 0, 10, 20), 0, 15.5, 5),
        solid(
          [
            [10, 0],
            [30, 0],
            [30, 20],
            [10, 20],
            [10, 2],
            [11.8, 2],
            [11.8, 0]
          ],
          0,
          9.3,
          3
        ),
        solid(rect(10, 0, 11.8, 2), 0, 12.4, 4)
      ],
      [lot]
    );
    expect(groundOf(out)).toBeCloseTo(600, 1);
    expect(out.filter((s) => s.topM === 12.4)).toEqual([]);
  });
});

describe('splitting holes', () => {
  it('fills a hole too small to cut around instead of failing', () => {
    // a 1 mm square hole: cuts at millimetre precision cannot pass through it
    const hole: Ring = [
      [5, 5],
      [5, 5.001],
      [5.001, 5.001],
      [5.001, 5]
    ];
    const pieces = splitHoles([rect(0, 0, 10, 10), hole]);
    expect(pieces.reduce((s, r) => s + ringArea(r), 0)).toBeCloseTo(100, 3);
  });
});
