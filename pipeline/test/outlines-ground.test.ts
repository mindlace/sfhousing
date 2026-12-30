import { describe, expect, it } from 'vitest';
import type { MultiPoly, Ring } from '../geom';
import type { RasterWindow } from '../lib/lidar/mosaic';
import { builtShare, groundOfGroup, medianHeight } from '../lib/outlines/ground';
import { rect, synthWindow, type SynthScene } from './lidar-synth';

const view = { x0: -10, y0: -10, x1: 30, y1: 30 };
const windowOf = (scene: Partial<SynthScene>): RasterWindow =>
  synthWindow({ ground: () => 5, boxes: [], ...scene }, view);
const houseAt = (x: number, y: number, w: number, d: number, top = 8): RasterWindow =>
  windowOf({ boxes: [{ ring: rect(x, y, x + w, y + d), top }] });
const poly = (...rings: Ring[]): MultiPoly => [rings];
/** 10 x 10 m, its south-west corner at (x, y). */
const sq = (x: number, y: number): MultiPoly => poly(rect(x, y, x + 10, y + 10));
const none = { city: [], overture: [] };

describe('groundOfGroup', () => {
  it('counts the built cells missed and the open cells covered', () => {
    // 10 x 10 m house; City 10 x 10 right; Overture 10 x 10, 2 m too far east.
    const g = groundOfGroup(
      houseAt(0, 0, 10, 10),
      { city: [sq(0, 0)], overture: [sq(2, 0)] },
      none
    );
    expect(g).toMatchObject({ cityWrongM2: 0, overtureWrongM2: 40, differsM2: 40 });
    expect([g.cityM2, g.overtureM2]).toEqual([100, 100]);
  });

  it('is the reverse for the City', () => {
    const g = groundOfGroup(
      houseAt(0, 0, 10, 10),
      { city: [sq(2, 0)], overture: [sq(0, 0)] },
      none
    );
    expect(g).toMatchObject({ cityWrongM2: 40, overtureWrongM2: 0, differsM2: 40 });
  });

  it('does not count open ground that both cover: it parts neither from the other', () => {
    const g = groundOfGroup(houseAt(0, 0, 10, 5), { city: [sq(0, 0)], overture: [sq(0, 0)] }, none);
    expect(g).toMatchObject({ cityWrongM2: 0, overtureWrongM2: 0, differsM2: 0 });
  });

  it('takes ground over 2.5 m for built, not ground at 2.5 m', () => {
    const wrongAt = (top: number): number =>
      groundOfGroup(houseAt(0, 0, 10, 10, top), { city: [sq(0, 0)], overture: [sq(20, 0)] }, none)
        .cityWrongM2;
    expect([wrongAt(2.5), wrongAt(2.51)]).toEqual([100, 0]);
  });

  it('counts ground that cannot be read as a difference, wrong for neither', () => {
    // the strip only the City has: half under a tree, half with no height
    const w = windowOf({
      boxes: [{ ring: rect(2, 0, 12, 10), top: 8 }],
      veg: [{ ring: rect(0, 0, 2, 5), top: 6 }],
      nodata: [rect(0, 5, 2, 10)]
    });
    const g = groundOfGroup(w, { city: [sq(0, 0)], overture: [poly(rect(2, 0, 10, 10))] }, none);
    expect(g).toEqual({
      cityM2: 100,
      overtureM2: 80,
      cityWrongM2: 0,
      overtureWrongM2: 0,
      differsM2: 20
    });
  });

  it('counts ground that one side gives to another group as a difference, wrong for neither', () => {
    const w = windowOf({ boxes: [{ ring: rect(0, 0, 20, 10), top: 8 }] });
    const wide = poly(rect(0, 0, 12, 10));
    const next = sq(10, 0);
    const placed = { city: [wide], overture: [sq(0, 0)] };
    expect(groundOfGroup(w, placed, { city: [], overture: [next] })).toMatchObject({
      cityWrongM2: 0,
      overtureWrongM2: 0,
      differsM2: 20
    });
    // another City outline there does not say whose Overture takes it for
    expect(groundOfGroup(w, placed, { city: [next], overture: [] })).toMatchObject({
      overtureWrongM2: 20,
      differsM2: 20
    });
    expect(
      groundOfGroup(w, { city: [sq(0, 0)], overture: [wide] }, { city: [next], overture: [] })
    ).toMatchObject({ cityWrongM2: 0, overtureWrongM2: 0, differsM2: 20 });
  });

  it('counts ground once that two outlines of a side cover, and leaves a courtyard out', () => {
    const w = houseAt(0, 0, 10, 10);
    const yard = poly(rect(0, 0, 10, 10), rect(4, 4, 6, 6));
    const g = groundOfGroup(w, { city: [yard], overture: [sq(0, 0), sq(5, 0)] }, none);
    expect(g).toEqual({
      cityM2: 96,
      overtureM2: 150,
      cityWrongM2: 4,
      overtureWrongM2: 50,
      differsM2: 54
    });
  });

  it('gives the sizes and no wrong ground where there is no survey', () => {
    const g = groundOfGroup(null, { city: [sq(0, 0)], overture: [sq(0, 0), sq(5, 0)] }, none);
    expect(g).toEqual({
      cityM2: 100,
      overtureM2: 150,
      cityWrongM2: 0,
      overtureWrongM2: 0,
      differsM2: 0
    });
  });
});

describe('builtShare', () => {
  it('is the built cells over the cells that can be read', () => {
    const w = windowOf({
      boxes: [{ ring: rect(0, 0, 4, 10), top: 8 }],
      veg: [{ ring: rect(8, 0, 10, 10), top: 9 }]
    });
    expect(builtShare(w, sq(0, 0))).toBe(0.5);
  });

  it('is null where nothing can be read', () => {
    expect(builtShare(null, sq(0, 0))).toBeNull();
    expect(builtShare(windowOf({ nodata: [rect(-10, -10, 30, 30)] }), sq(0, 0))).toBeNull();
    expect(builtShare(houseAt(0, 0, 10, 10), sq(500, 0))).toBeNull();
  });
});

describe('medianHeight', () => {
  it('is of the cells 0.6 m or more inside, those with no height left out', () => {
    // 3 x 10 m: under 0.6 m from the long walls it is 20 m high, 1.8 m between them 6 m or none
    const w = windowOf({
      boxes: [
        { ring: rect(0, 0, 0.6, 10), top: 20 },
        { ring: rect(2.4, 0, 3, 10), top: 20 },
        { ring: rect(0.6, 0, 2.4, 10), top: 6 }
      ],
      nodata: [rect(0, 0, 3, 7)]
    });
    expect(medianHeight(w, poly(rect(0, 0, 3, 10)))).toBe(6);
  });

  it('is the mean of the middle two of an even number', () => {
    const w = windowOf({
      boxes: [
        { ring: rect(0, 0, 5, 10), top: 6 },
        { ring: rect(5, 0, 10, 10), top: 9 }
      ]
    });
    expect(medianHeight(w, sq(0, 0))).toBe(7.5);
  });

  it('is null where no cell has a height or none is so far inside', () => {
    expect(medianHeight(null, sq(0, 0))).toBeNull();
    expect(medianHeight(windowOf({ nodata: [rect(-10, -10, 30, 30)] }), sq(0, 0))).toBeNull();
    expect(medianHeight(houseAt(0, 0, 10, 10), poly(rect(0, 0, 1.1, 10)))).toBeNull();
  });
});
