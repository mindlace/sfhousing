import { describe, expect, it } from 'vitest';
import type { Pt, Ring } from '../geom/frame';
import { floorAreaM2, type Massing } from '../geom/massing';
import { area, difference, intersect, region, ringArea, union } from '../geom/rings';
import { lotOf, rect, rowLot } from '../test/fixtures';
import { fillSmallHoles, smoothForDrawing, withCores } from './smooth';

const NEAR_M = 0.002;

/** The ring's points, each to the nearest 2 mm, sorted: the same corners whatever the start. */
const cornersOf = (ring: Ring): string[] =>
  ring
    .map(
      ([x, y]) =>
        `${(Math.round(x / NEAR_M) * NEAR_M).toFixed(3)},${(Math.round(y / NEAR_M) * NEAR_M).toFixed(3)}`
    )
    .sort();
const columnAt = (m: Massing, topM: number) => m.columns.filter((c) => c.topM === topM);
const areaAt = (m: Massing, topM: number): number =>
  columnAt(m, topM).reduce((s, c) => s + area(c.rings), 0);
const allPoints = (m: Massing, topM: number): Pt[] =>
  columnAt(m, topM).flatMap((c) => c.rings.flat());

/** A 20 × 10 m block with 0.4 m notches in its front and 0.4 m teeth on its back, 2 m apart. */
function toothedBlock(): Massing {
  const front: Pt[] = [[0, 0]];
  for (let x = 1; x < 20; x += 2) front.push([x, 0], [x, 0.4], [x + 0.4, 0.4], [x + 0.4, 0]);
  front.push([20, 0], [20, 10]);
  const back: Pt[] = [];
  for (let x = 18; x > 0; x -= 2) back.push([x + 0.4, 10], [x + 0.4, 10.4], [x, 10.4], [x, 10]);
  return { columns: [{ rings: [[...front, ...back, [0, 10]]], topM: 9.3 }] };
}

describe('smoothing a building for drawing', () => {
  it('draws a wall with 0.4 m teeth as one straight wall', () => {
    const smooth = smoothForDrawing(toothedBlock());
    expect(smooth.columns).toHaveLength(1);
    expect(smooth.columns[0].topM).toBe(9.3);
    expect(smooth.columns[0].rings).toHaveLength(1);
    expect(cornersOf(smooth.columns[0].rings[0])).toEqual(cornersOf(rect(0, 0, 20, 10)));
  });

  it('keeps the corners of an L', () => {
    const l: Ring = [
      [0, 0],
      [12, 0],
      [12, 5],
      [5, 5],
      [5, 14],
      [0, 14]
    ];
    const smooth = smoothForDrawing({ columns: [{ rings: [l], topM: 12.4 }] });
    expect(smooth.columns).toHaveLength(1);
    expect(cornersOf(smooth.columns[0].rings[0])).toEqual(cornersOf(l));
  });

  it('keeps a 3 m court whole', () => {
    const hole: Ring = [...rect(6, 6, 9, 9)].reverse();
    const smooth = smoothForDrawing({
      columns: [{ rings: [rect(0, 0, 15, 15), hole], topM: 9.3 }]
    });
    expect(smooth.columns).toHaveLength(1);
    const rings = smooth.columns[0].rings;
    expect(rings).toHaveLength(2);
    // 15 × 15 less the 3 × 3 court
    expect(area(rings)).toBeCloseTo(216, 2);
    const court = rings.find((r) => ringArea(r) < 0)!;
    expect(cornersOf(court)).toEqual(cornersOf(rect(6, 6, 9, 9)));
  });

  it('keeps a stepped roof, its floor unchanged', () => {
    const lower = {
      rings: [
        [
          [10, 0],
          [20, 0],
          [20, 20],
          [0, 20],
          [0, 10],
          [10, 10]
        ] as Ring
      ],
      topM: 6.2
    };
    const upper = { rings: [rect(0, 0, 10, 10)], topM: 15.5 };
    const m: Massing = { columns: [upper, lower] };
    const smooth = smoothForDrawing(m);
    expect(smooth.columns.map((c) => c.topM).sort((a, b) => a - b)).toEqual([6.2, 15.5]);
    expect(areaAt(smooth, 15.5)).toBeCloseTo(100, 2);
    expect(areaAt(smooth, 6.2)).toBeCloseTo(300, 2);
    // (300 × 6.2 + 100 × 15.5) / 3.1
    expect(floorAreaM2(smooth)).toBeCloseTo(1100, 1);
    expect(cornersOf(columnAt(smooth, 15.5)[0].rings[0])).toEqual(cornersOf(rect(0, 0, 10, 10)));
  });

  it('never lets a roof stick out past the one below it, nor leaves a gap between them', () => {
    // the upper roof has 0.3 m teeth past the building's side and a toothed seam with the lower
    const upper: Ring = [
      [0, 0],
      [10, 0],
      [10, 1],
      [10.3, 1],
      [10.3, 1.4],
      [10, 1.4],
      [10, 3],
      [10.3, 3],
      [10.3, 3.4],
      [10, 3.4],
      [10, 5],
      [7, 5],
      [7, 5.4],
      [6.6, 5.4],
      [6.6, 5],
      [3, 5],
      [3, 5.4],
      [2.6, 5.4],
      [2.6, 5],
      [0, 5]
    ];
    const lower = difference(region([rect(0, 5, 10, 10)]), region([upper]));
    const m: Massing = {
      columns: [
        { rings: [upper], topM: 15.5 },
        { rings: lower, topM: 6.2 }
      ]
    };
    const smooth = smoothForDrawing(m);
    for (const [x] of allPoints(smooth, 15.5)) expect(x).toBeLessThanOrEqual(10 + NEAR_M);
    expect(cornersOf(columnAt(smooth, 15.5)[0].rings[0])).toEqual(cornersOf(rect(0, 0, 10, 5)));
    expect(areaAt(smooth, 6.2)).toBeCloseTo(50, 2);
    // the two roofs share the seam: together they are the building's ground, no more, no less
    const all = smooth.columns.map((c) => region(c.rings));
    expect(area(union(...all))).toBeCloseTo(100, 2);
    expect(area(intersect(all[0], all[1]))).toBeCloseTo(0, 3);
  });

  it('leaves no ledge under a metre between two roofs', () => {
    // a 0.3 m strip of the lower roof beside the upper one goes up with it
    const m: Massing = {
      columns: [
        { rings: [rect(0, 0, 9.7, 10)], topM: 15.5 },
        { rings: [rect(9.7, 0, 10, 10)], topM: 6.2 }
      ]
    };
    const smooth = smoothForDrawing(m);
    expect(smooth.columns).toHaveLength(1);
    expect(smooth.columns[0].topM).toBe(15.5);
    expect(cornersOf(smooth.columns[0].rings[0])).toEqual(cornersOf(rect(0, 0, 10, 10)));
  });

  it('takes off a piece of a roof with no metre-wide core, so no fin stands alone', () => {
    // a 10 x 10 roof and, 2 m off, a strip 0.6 m wide: the strip has no 1 m core and goes; the
    // roof keeps its 100 m2
    const kept = withCores([rect(0, 0, 10, 10), rect(12, 0, 12.6, 10)]);
    expect(area(kept)).toBeCloseTo(100, 6);
    expect(kept).toHaveLength(1);
    // a strip on the roof's own edge is part of the roof and stays
    expect(area(withCores(union([rect(0, 0, 10, 10)], [rect(10, 0, 10.6, 10)])))).toBeCloseTo(
      106,
      6
    );
  });

  it('fills a hole under a square metre and leaves a court of 4 m2 open', () => {
    // a 15 x 15 roof with a hole 0.4 x 0.5 = 0.2 m2 and a court 2 x 2 = 4 m2
    const pin: Ring = [...rect(3, 3, 3.4, 3.5)].reverse();
    const court: Ring = [...rect(8, 8, 10, 10)].reverse();
    const filled = fillSmallHoles([rect(0, 0, 15, 15), pin, court]);
    expect(area(filled)).toBeCloseTo(225 - 4, 6);
    expect(filled).toHaveLength(2);
  });

  it('draws nothing outside the lot, and no neighbour on it', () => {
    // the row lot is 7.6 x 30.5; a building 4 cm past each side and a neighbour 0.5 m onto it
    const lot = lotOf(rowLot());
    const building: Massing = { columns: [{ rings: [rect(-0.04, 0, 7.64, 12)], topM: 9.3 }] };
    const neighbour: Massing = { columns: [{ rings: [rect(-8, 1, 0.5, 20)], topM: 15.5 }] };
    const drawn = smoothForDrawing(building, { inside: lot.rings });
    const outside = drawn.columns.flatMap((c) => difference(c.rings, lot.rings));
    expect(area(outside)).toBeLessThan(1e-4);
    expect(drawn.columns.reduce((s, c) => s + area(c.rings), 0)).toBeCloseTo(7.6 * 12, 3);
    const beside = smoothForDrawing(neighbour, { outside: lot.rings });
    const onLot = beside.columns.flatMap((c) => intersect(c.rings, lot.rings));
    expect(area(onLot)).toBeLessThan(1e-4);
    expect(beside.columns.reduce((s, c) => s + area(c.rings), 0)).toBeCloseTo(8 * 19, 3);
  });

  it('gives nothing for nothing and the same form for the same massing', () => {
    expect(smoothForDrawing({ columns: [] })).toEqual({ columns: [] });
    expect(smoothForDrawing(toothedBlock())).toEqual(smoothForDrawing(toothedBlock()));
  });
});
