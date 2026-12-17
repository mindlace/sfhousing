import { describe, expect, it } from 'vitest';
import { LOOK_FLAT_Z, lookGeometry, stipple, tapeDashes } from './lot-looks';
import { MARK_ZOOM } from './look-state';
import { LOT_LOOK, validateLotLooks } from '../types';
import { lotLooksOf, ringMean, squareLot } from '../test/lot-looks';
import { M_PER_DEG_LAT, M_PER_DEG_LNG } from '$lib/plan/geometry';

const O: [number, number] = [-122.42, 37.77];
const metres = (a: readonly number[], b: readonly number[]) =>
  Math.hypot((b[0] - a[0]) * M_PER_DEG_LNG, (b[1] - a[1]) * M_PER_DEG_LAT);

function inside(ring: [number, number][], x: number, y: number): boolean {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}

describe('tapeDashes', () => {
  it('tapeDashes alternates 2 m on and off along a 40 m ring', () => {
    const ring = squareLot(O, 10);
    const dashes = tapeDashes(ring);
    expect(dashes).toHaveLength(10);
    for (const d of dashes) {
      let len = 0;
      for (let i = 1; i < d.length; i++) len += metres(d[i - 1], d[i]);
      expect(len).toBeCloseTo(2, 6);
    }
    // Each dash starts 4 m along the ring after the last one: 2 m on, 2 m off.
    for (let i = 1; i < dashes.length; i++) {
      const gap = metres(dashes[i - 1].at(-1)!, dashes[i][0]);
      expect(gap).toBeCloseTo(2, 6);
    }
  });
});

describe('stipple', () => {
  it('stipple keeps every dot inside the ring, 2.2 m apart', () => {
    const ring = squareLot(O, 20);
    const dots = stipple(ring, 2.2);
    // About one dot per 2.2 by 2.2 m: 400 / 4.84 ≈ 83.
    expect(dots.length).toBeGreaterThan(70);
    expect(dots.length).toBeLessThan(95);
    for (const [x, y] of dots) expect(inside(ring, x, y)).toBe(true);
    let nearest = Infinity;
    for (let i = 0; i < dots.length; i++) {
      let own = Infinity;
      for (let j = 0; j < dots.length; j++)
        if (i !== j) own = Math.min(own, metres(dots[i], dots[j]));
      nearest = Math.min(nearest, own);
      // Every dot has a neighbour within a diagonal step.
      expect(own).toBeLessThan(2.5);
    }
    expect(nearest).toBeCloseTo(2.2, 6);
  });

  it('keeps an L-shaped lot’s dots off its notch', () => {
    const dx = 20 / M_PER_DEG_LNG;
    const dy = 20 / M_PER_DEG_LAT;
    const [x0, y0] = O;
    const ring: [number, number][] = [
      [x0, y0],
      [x0, y0 + dy],
      [x0 + dx / 2, y0 + dy],
      [x0 + dx / 2, y0 + dy / 2],
      [x0 + dx, y0 + dy / 2],
      [x0 + dx, y0],
      [x0, y0]
    ];
    const dots = stipple(ring, 2.2);
    expect(dots.length).toBeGreaterThan(50);
    for (const [x, y] of dots) expect(x > x0 + dx / 2 && y > y0 + dy / 2).toBe(false);
  });
});

describe('lookGeometry', () => {
  it('lookGeometry gives each flat record its sublayer and its mark', () => {
    const rings = [0, 1, 2, 3, 4, 5].map((i) => squareLot(O, 10, 30 * i));
    const looks = lotLooksOf([
      { kind: LOT_LOOK.before, ring: rings[0], from: 10, to: 20 },
      { kind: LOT_LOOK.demolition, ring: rings[1], from: 20, to: 30 },
      { kind: LOT_LOOK.cleared, ring: rings[2], from: 30, to: 40 },
      { kind: LOT_LOOK.slab, ring: rings[3], from: 40, to: 50 },
      {
        kind: LOT_LOOK.mark,
        ring: rings[1],
        from: 20,
        to: 30,
        markOf: LOT_LOOK.demolition,
        anchor: ringMean(rings[1])
      },
      // Task 3's kinds are valid and drawn by none of these sublayers.
      { kind: LOT_LOOK.stalledFloors, ring: rings[5], from: 0, to: 99, floors: 3, topM: 10 }
    ]);
    const g = lookGeometry(looks);
    expect(g.records).toBe(6);
    expect([...g.outlines.record]).toEqual([0]);
    expect([...g.tapeBase.record]).toEqual([1]);
    expect(g.tapeDashes.length).toBe(tapeDashes(rings[1]).length);
    expect(new Set(g.tapeDashes.record)).toEqual(new Set([1]));
    expect([...g.sand.record]).toEqual([2]);
    expect(g.sandDots.length).toBe(stipple(rings[2], 2.2).length);
    expect(new Set(g.sandDots.record)).toEqual(new Set([2]));
    expect([...g.slabs.record]).toEqual([3]);
    expect([...g.marks.record]).toEqual([4]);
    expect([...g.marks.markOf]).toEqual([LOT_LOOK.demolition]);
    const a = ringMean(rings[1]);
    expect(g.marks.positions[0]).toBeCloseTo(a[0], 5);
    expect(g.marks.positions[1]).toBeCloseTo(a[1], 5);

    // Rings carry their vertices, flat at LOOK_FLAT_Z.
    expect(g.outlines.startIndices[1]).toBe(rings[0].length);
    expect(g.outlines.positions[0]).toBe(rings[0][0][0]);
    expect(g.outlines.positions[1]).toBe(rings[0][0][1]);
    expect(g.outlines.positions[2]).toBe(LOOK_FLAT_Z);
    expect(g.sand.positions.length).toBe(3 * rings[2].length);

    // Window and gate per record: flat looks from MARK_ZOOM, the mark below it.
    expect([...g.window.subarray(0, 2)]).toEqual([10, 20]);
    expect([...g.window.subarray(8, 10)]).toEqual([20, 30]);
    expect(g.gate[2]).toBe(MARK_ZOOM);
    expect(g.gate[3]).toBeGreaterThan(30);
    expect(g.gate[4 * 4 + 2]).toBeLessThan(-30);
    expect(g.gate[4 * 4 + 3]).toBe(MARK_ZOOM);
  });

  it('validateLotLooks throws RangeError on a short from array and on from after to', () => {
    const ring = squareLot(O, 10);
    const ok = () => lotLooksOf([{ kind: LOT_LOOK.before, ring, from: 1, to: 2 }]);
    expect(() => validateLotLooks(ok())).not.toThrow();
    const short = { ...ok(), from: new Float32Array(0) };
    expect(() => validateLotLooks(short)).toThrow(RangeError);
    expect(() => validateLotLooks(short)).toThrow(/from/);
    const after = lotLooksOf([{ kind: LOT_LOOK.before, ring, from: 3, to: 2 }]);
    expect(() => validateLotLooks(after)).toThrow(RangeError);
    const bad = { ...ok(), kind: new Uint8Array([8]) };
    expect(() => validateLotLooks(bad)).toThrow(RangeError);
    const vertices = { ...ok(), positions: new Float64Array(4) };
    expect(() => validateLotLooks(vertices)).toThrow(RangeError);
    const ids = { ...ok(), projectId: [] };
    expect(() => validateLotLooks(ids)).toThrow(RangeError);
  });
});
