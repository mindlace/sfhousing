import { describe, expect, it } from 'vitest';
import { LOOK_FLAT_Z, lookGeometry, tapeDashes } from './lot-looks';
import { MARK_ZOOM } from './look-state';
import { LOT_LOOK, validateLotLooks, type LotLookKind } from '../types';
import { lotLooksOf, ringMean, squareLot } from '../test/lot-looks';
import { M_PER_DEG_LAT, M_PER_DEG_LNG } from '$lib/plan/geometry';

const O: [number, number] = [-122.42, 37.77];
const metres = (a: readonly number[], b: readonly number[]) =>
  Math.hypot((b[0] - a[0]) * M_PER_DEG_LNG, (b[1] - a[1]) * M_PER_DEG_LAT);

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

describe('lookGeometry', () => {
  it('writes the tape dashes tapeDashes gives, on an open and a closed ring', () => {
    const dx = 23 / M_PER_DEG_LNG;
    const dy = 17 / M_PER_DEG_LAT;
    const [x0, y0] = O;
    const closed: [number, number][] = [
      [x0, y0],
      [x0, y0 + dy],
      [x0 + dx / 2, y0 + dy],
      [x0 + dx / 2, y0 + dy / 3],
      [x0 + dx, y0 + dy / 3],
      [x0 + dx, y0],
      [x0, y0]
    ];
    for (const ring of [closed, closed.slice(0, -1)]) {
      const g = lookGeometry(lotLooksOf([{ kind: LOT_LOOK.demolition, ring, from: 0, to: 1 }]));
      const want = tapeDashes(ring);
      expect(g.tapeDashes.length).toBe(want.length);
      const got: number[][][] = [];
      for (let d = 0; d < g.tapeDashes.length; d++) {
        const path: number[][] = [];
        for (let v = g.tapeDashes.startIndices[d]; v < g.tapeDashes.startIndices[d + 1]; v++) {
          path.push([g.tapeDashes.positions[3 * v], g.tapeDashes.positions[3 * v + 1]]);
          expect(g.tapeDashes.positions[3 * v + 2]).toBe(LOOK_FLAT_Z);
        }
        got.push(path);
      }
      expect(got.map((p) => p.length)).toEqual(want.map((p) => p.length));
      for (let d = 0; d < want.length; d++)
        for (let v = 0; v < want[d].length; v++) {
          expect(got[d][v][0]).toBeCloseTo(want[d][v][0], 10);
          expect(got[d][v][1]).toBeCloseTo(want[d][v][1], 10);
        }
    }
  });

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

  it('validateLotLooks rejects NaN days and a mark standing for no flat look', () => {
    const ring = squareLot(O, 10);
    const nanFrom = lotLooksOf([{ kind: LOT_LOOK.before, ring, from: NaN, to: 2 }]);
    expect(() => validateLotLooks(nanFrom)).toThrow(/from/);
    const nanTo = lotLooksOf([{ kind: LOT_LOOK.before, ring, from: 1, to: NaN }]);
    expect(() => validateLotLooks(nanTo)).toThrow(/to/);
    const mark = (markOf: number) =>
      lotLooksOf([{ kind: LOT_LOOK.mark, ring, from: 1, to: 2, markOf: markOf as LotLookKind }]);
    for (const k of [0, 1, 2, 3, 4, 5]) expect(() => validateLotLooks(mark(k))).not.toThrow();
    expect(() => validateLotLooks(mark(6))).toThrow(/markOf/);
    // markOf is read only on mark records.
    const flat = lotLooksOf([
      { kind: LOT_LOOK.before, ring, from: 1, to: 2, markOf: 7 as LotLookKind }
    ]);
    expect(() => validateLotLooks(flat)).not.toThrow();
  });
});
