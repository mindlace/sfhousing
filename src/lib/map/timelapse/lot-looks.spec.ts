import { describe, expect, it } from 'vitest';
import {
  LOOK_FLAT_Z,
  UNBUILT_DASH_M,
  UNBUILT_GAP_M,
  corners,
  floorRings,
  lookGeometry,
  lookStands,
  tagText,
  tapeDashes,
  unbuiltWire
} from './lot-looks';
import { FTF_M, GROUND_FTF_M } from '$lib/generator/constants';
import { MARK_ZOOM } from './look-state';
import {
  LOT_LOOK,
  SHARED_BUILDING_MARK,
  floorsTopM,
  validateLotLooks,
  type LotLookKind
} from '../types';
import { groundAt, groundUnder } from '$lib/data/ground-codec';
import { WALL_FOOT_M } from '../ground/stand';
import { hillGrid, offset } from '../test/hill-grid';
import { lotLooksOf, ringMean, squareLot, type LookRecord } from '../test/lot-looks';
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
    for (const k of [0, 1, 2, 3, 4]) expect(() => validateLotLooks(mark(k))).not.toThrow();
    // The unbuilt outline has no mark: the stalled mark stands for the site.
    expect(() => validateLotLooks(mark(5))).toThrow(/markOf/);
    expect(() => validateLotLooks(mark(6))).toThrow(/markOf/);
    // markOf is read only on mark records.
    const flat = lotLooksOf([
      { kind: LOT_LOOK.before, ring, from: 1, to: 2, markOf: 7 as LotLookKind }
    ]);
    expect(() => validateLotLooks(flat)).not.toThrow();
  });
});

/** A closed ring through `pts` given in metres east and north of O. */
const ringM = (pts: [number, number][]): [number, number][] => {
  const r = pts.map(([x, y]): [number, number] => [
    O[0] + x / M_PER_DEG_LNG,
    O[1] + y / M_PER_DEG_LAT
  ]);
  r.push([r[0][0], r[0][1]]);
  return r;
};
const toM = (p: readonly number[]): [number, number] => [
  (p[0] - O[0]) * M_PER_DEG_LNG,
  (p[1] - O[1]) * M_PER_DEG_LAT
];
const pathLengthM = (path: readonly (readonly number[])[]) => {
  let len = 0;
  for (let i = 1; i < path.length; i++) len += metres(path[i - 1], path[i]);
  return len;
};

/** A 12 m by 30 m rectangle, clockwise, drawn with 10 vertices along each side (40 in all). */
function rectangle40(): [number, number][] {
  const pts: [number, number][] = [];
  const side = (a: [number, number], b: [number, number]) => {
    for (let k = 0; k < 10; k++)
      pts.push([a[0] + ((b[0] - a[0]) * k) / 10, a[1] + ((b[1] - a[1]) * k) / 10]);
  };
  side([0, 0], [0, 30]);
  side([0, 30], [12, 30]);
  side([12, 30], [12, 0]);
  side([12, 0], [0, 0]);
  return ringM(pts);
}

/**
 * A 10 m wide lot, 30 m long, whose north end is a half circle of 30 short segments (as a curved
 * La Salle lot is drawn): square corners at the south end only.
 */
function roundedEnd(): [number, number][] {
  const pts: [number, number][] = [
    [0, 0],
    [0, 30]
  ];
  for (let k = 1; k < 30; k++) {
    const a = Math.PI - (Math.PI * k) / 30;
    pts.push([5 + 5 * Math.cos(a), 30 + 5 * Math.sin(a)]);
  }
  pts.push([10, 30], [10, 0]);
  return ringM(pts);
}

describe('stalled floors, the unbuilt outline and tags', () => {
  it('corners finds the four corners of a rectangle drawn with 40 vertices', () => {
    const ring = rectangle40();
    expect(ring).toHaveLength(41);
    const got = corners(ring).map(toM);
    expect(got).toHaveLength(4);
    const want: [number, number][] = [
      [0, 0],
      [0, 30],
      [12, 30],
      [12, 0]
    ];
    for (const w of want)
      expect(
        got.some((g) => Math.hypot(g[0] - w[0], g[1] - w[1]) < 1e-6),
        `corner ${w}`
      ).toBe(true);
  });

  it('corners puts no corner on a rounded end of 30 short segments', () => {
    const got = corners(roundedEnd()).map(toM);
    // The two square corners of the south end; nothing on the half circle.
    expect(got).toHaveLength(2);
    for (const g of got) expect(g[1]).toBeLessThan(1e-6);
  });

  it('corners keeps at most 8, the sharpest', () => {
    // A 12-pointed star: every vertex turns well over 50 degrees.
    const pts: [number, number][] = [];
    for (let k = 0; k < 24; k++) {
      const r = k % 2 === 0 ? 20 : 8;
      const a = -(Math.PI * 2 * k) / 24;
      pts.push([r * Math.cos(a), r * Math.sin(a)]);
    }
    expect(corners(ringM(pts)).length).toBe(8);
  });

  it('unbuiltWire dashes 2.5 m on, 2 m off from base to top', () => {
    expect([UNBUILT_DASH_M, UNBUILT_GAP_M]).toEqual([2.5, 2]);
    const ring = ringM([
      [0, 0],
      [0, 18],
      [18, 18],
      [18, 0]
    ]);
    const base = 4.5;
    const top = 20;
    const wire = unbuiltWire(ring, base, top);
    const flat = wire.filter((d) => d.every((v) => v[2] === d[0][2]));
    const vertical = wire.filter(
      (d) => d.length === 2 && d[0][0] === d[1][0] && d[0][1] === d[1][1]
    );
    expect(flat.length + vertical.length).toBe(wire.length);
    // Rings at base and top: 72 m each, 16 dashes of 2.5 m (the last cut at 72 m: 72 = 16 · 4.5).
    for (const z of [base, top]) {
      const ring = flat.filter((d) => d[0][2] === z);
      expect(ring, `ring at ${z}`).toHaveLength(16);
      for (const d of ring) expect(pathLengthM(d)).toBeCloseTo(2.5, 6);
      for (let i = 1; i < ring.length; i++)
        expect(metres(ring[i - 1].at(-1)!, ring[i][0])).toBeCloseTo(2, 6);
    }
    // At each of the four corners, dashes from base to top: 2.5 on, 2 off, the last cut at top.
    const at = new Map<string, number[][]>();
    for (const d of vertical) {
      const key = `${d[0][0]},${d[0][1]}`;
      at.set(key, [...(at.get(key) ?? []), [d[0][2], d[1][2]]]);
    }
    expect(at.size).toBe(4);
    const want: number[][] = [];
    for (let z = base; z < top; z += 4.5) want.push([z, Math.min(z + 2.5, top)]);
    for (const [key, spans] of at) {
      expect(spans.length, key).toBe(want.length);
      spans.forEach(([a, b], i) => {
        expect(a, key).toBeCloseTo(want[i][0], 6);
        expect(b, key).toBeCloseTo(want[i][1], 6);
      });
    }
  });

  it('unbuiltWire follows a curved ring by distance, with no verticals on its rounded end', () => {
    const ring = roundedEnd();
    const wire = unbuiltWire(ring, 0, 9);
    const rings = wire.filter((d) => d.every((v) => v[2] === d[0][2]) && d.length >= 2);
    const verticals = wire.filter(
      (d) => d.length === 2 && d[0][0] === d[1][0] && d[0][1] === d[1][1]
    );
    // Every dash but each ring's last is 2.5 m along the ring, however many vertices it crosses.
    const perimeter = pathLengthM(ring);
    const full = Math.floor(perimeter / 4.5);
    for (const z of [0, 9]) {
      const r = rings.filter((d) => d[0][2] === Math.max(z, LOOK_FLAT_Z));
      expect(r.length).toBe(Math.ceil(perimeter / 4.5));
      for (const d of r.slice(0, full)) expect(pathLengthM(d)).toBeCloseTo(2.5, 6);
    }
    // Verticals stand only at the two square corners.
    const feet = new Set(
      verticals.map((d) =>
        toM(d[0])
          .map((v) => v.toFixed(3))
          .join(',')
      )
    );
    expect([...feet].sort()).toEqual(['0.000,0.000', '10.000,0.000']);
  });

  it('unbuiltWire lifts a base on the ground to the flat looks, over a slab', () => {
    const wire = unbuiltWire(
      ringM([
        [0, 0],
        [0, 10],
        [10, 10],
        [10, 0]
      ]),
      0,
      12
    );
    const lows = wire.flatMap((d) => d.map((v) => v[2]));
    expect(Math.min(...lows)).toBe(LOOK_FLAT_Z);
  });

  it("floorRings puts a ring at each of five floors' tops", () => {
    expect([GROUND_FTF_M, FTF_M]).toEqual([4.5, 3.1]);
    const ring = ringM([
      [0, 0],
      [0, 10],
      [10, 10],
      [10, 0]
    ]);
    const rings = floorRings(ring, 0, 5);
    expect(rings).toHaveLength(5);
    const want = [0, 1, 2, 3, 4].map((k) => GROUND_FTF_M + k * FTF_M);
    rings.forEach((r, k) => {
      expect(r).toHaveLength(ring.length);
      for (let v = 0; v < r.length; v++) {
        expect(r[v][0]).toBe(ring[v][0]);
        expect(r[v][1]).toBe(ring[v][1]);
        expect(r[v][2]).toBeCloseTo(want[k], 6);
      }
    });
    // From a base above the ground, the floors stand on it.
    expect(floorRings(ring, 2, 1)[0][0][2]).toBeCloseTo(2 + GROUND_FTF_M, 6);
    expect(floorRings(ring, 0, 0)).toEqual([]);
  });

  it('tagText writes +4 and −1 with a true minus', () => {
    expect(tagText(4)).toBe('+4');
    expect(tagText(-1)).toBe('−1');
    expect(tagText(-1)).not.toContain('-');
    expect(tagText(1200)).toBe('+1,200');
    expect(tagText(-52)).toBe('−52');
  });

  it('lookGeometry draws stalled floors, their lines, the wire, tags and their stems', () => {
    const ring = ringM([
      [0, 0],
      [0, 10],
      [10, 10],
      [10, 0]
    ]);
    const top5 = GROUND_FTF_M + 4 * FTF_M;
    const looks = lotLooksOf([
      { kind: LOT_LOOK.stalledFloors, ring, from: 0, to: 50, baseM: 0, topM: top5, floors: 5 },
      { kind: LOT_LOOK.unbuilt, ring, from: 0, to: 50, baseM: top5, topM: 40 },
      { kind: LOT_LOOK.tag, ring, from: 10, to: 20, topM: 12, homes: -1 },
      { kind: LOT_LOOK.tag, ring, from: 10, to: 20, topM: 30, homes: 4 }
    ]);
    const g = lookGeometry(looks);
    // The floors: one solid from the base to the top.
    expect([...g.floors.record]).toEqual([0]);
    expect(g.floors.positions[2]).toBe(0);
    expect([...g.floorHeight]).toEqual([Math.fround(top5)]);
    // Their lines: five rings and a solid edge at each corner, base to top.
    const lines = paths(g.floorLines);
    expect(lines.filter((p) => p.length === ring.length)).toHaveLength(5);
    const edges = lines.filter((p) => p.length === 2);
    expect(edges).toHaveLength(4);
    for (const e of edges) expect([e[0][2], e[1][2]]).toEqual([0, Math.fround(top5)]);
    expect(new Set(g.floorLines.record)).toEqual(new Set([0]));
    // The wire is unbuiltWire's.
    const want = unbuiltWire(ring, Math.fround(top5), 40);
    const wire = paths(g.wire);
    expect(wire.length).toBe(want.length);
    wire.forEach((p, i) =>
      p.forEach((v, k) => {
        expect(v[0]).toBeCloseTo(want[i][k][0], 10);
        expect(v[1]).toBeCloseTo(want[i][k][1], 10);
        expect(v[2]).toBeCloseTo(want[i][k][2], 5);
      })
    );
    expect(new Set(g.wire.record)).toEqual(new Set([1]));
    // Tags: text and a point at the anchor at their height; each with a stem there.
    const a = ringMean(ring);
    expect(g.tags.text).toEqual(['−1', '+4']);
    expect([...g.tags.record]).toEqual([2, 3]);
    expect(g.tags.positions[0]).toBeCloseTo(a[0], 5);
    expect(g.tags.positions[1]).toBeCloseTo(a[1], 5);
    expect([g.tags.positions[2], g.tags.positions[5]]).toEqual([12, 30]);
    expect([...g.tagStems.record]).toEqual([2, 3]);
    expect([...g.tagStems.positions]).toEqual([...g.tags.positions]);
    // Neither draws in the flat looks' sublayers.
    for (const part of [g.outlines, g.tapeBase, g.sand, g.slabs, g.marks])
      expect(part.length).toBe(0);
  });

  it("validateLotLooks requires stalled floors' top at their floors' top, to 0.1 m", () => {
    const ring = squareLot(O, 10);
    const floors = (baseM: number, topM: number, n: number) =>
      lotLooksOf([{ kind: LOT_LOOK.stalledFloors, ring, from: 1, to: 2, baseM, topM, floors: n }]);
    const top5 = GROUND_FTF_M + 4 * FTF_M;
    expect(floorsTopM(5)).toBeCloseTo(top5, 6);
    expect(floorsTopM(0)).toBe(0);
    expect(() => validateLotLooks(floors(0, top5, 5))).not.toThrow();
    expect(() => validateLotLooks(floors(0, top5 + 0.09, 5))).not.toThrow();
    expect(() => validateLotLooks(floors(0, top5 + 0.2, 5))).toThrow(/topM/);
    expect(() => validateLotLooks(floors(0, top5 - 0.2, 5))).toThrow(/topM/);
    // From a base above the ground, the top is the base plus the floors.
    expect(() => validateLotLooks(floors(3, 3 + top5, 5))).not.toThrow();
    expect(() => validateLotLooks(floors(3, top5, 5))).toThrow(RangeError);
    // Read on stalled floors only.
    expect(() =>
      validateLotLooks(
        lotLooksOf([{ kind: LOT_LOOK.unbuilt, ring, from: 1, to: 2, baseM: 4, topM: 9, floors: 2 }])
      )
    ).not.toThrow();
  });

  it('validateLotLooks rejects a tag of 0 homes', () => {
    const ring = squareLot(O, 10);
    const tag = (homes: number) =>
      lotLooksOf([{ kind: LOT_LOOK.tag, ring, from: 1, to: 2, topM: 10, homes }]);
    expect(() => validateLotLooks(tag(4))).not.toThrow();
    expect(() => validateLotLooks(tag(-1))).not.toThrow();
    expect(() => validateLotLooks(tag(0))).toThrow(/homes/);
    // homes is read on tags only.
    expect(() =>
      validateLotLooks(lotLooksOf([{ kind: LOT_LOOK.before, ring, from: 1, to: 2 }]))
    ).not.toThrow();
  });

  it("takes a shared lot's building mark and gates it at every zoom", () => {
    const ring = squareLot(O, 10);
    const looks = lotLooksOf([
      { kind: LOT_LOOK.mark, ring, from: 1, to: 9, markOf: SHARED_BUILDING_MARK },
      { kind: LOT_LOOK.mark, ring, from: 1, to: 9, markOf: LOT_LOOK.before }
    ]);
    expect(() => validateLotLooks(looks)).not.toThrow();
    // Beside it, still no mark for the unbuilt outline, a tag, a mark or the stem's slot, nor any
    // value past the shared mark's.
    for (const k of [5, 6, 7, 8, 10, 255])
      expect(() =>
        validateLotLooks(
          lotLooksOf([{ kind: LOT_LOOK.mark, ring, from: 1, to: 2, markOf: k as LotLookKind }])
        )
      ).toThrow(/markOf/);
    const g = lookGeometry(looks);
    expect([...g.marks.markOf]).toEqual([SHARED_BUILDING_MARK, LOT_LOOK.before]);
    expect(g.gate[2]).toBeLessThan(-30);
    expect(g.gate[3]).toBeGreaterThan(30);
    expect(g.gate[4 + 3]).toBe(MARK_ZOOM);
  });
});

describe('lookGeometry on the ground', () => {
  /** Rises north, 1 in 3, over bumps the outline's own corners would miss. */
  const grid = hillGrid((e, n) => 90 + n / 3 + 3 * Math.sin(e / 12), { at: O, spanM: 600 });
  /** The paths' points. */
  const points = (p: Parameters<typeof paths>[0]) => paths(p).flat();
  const lot = squareLot(O, 40.5, -100, 0);
  const TOP5 = floorsTopM(5);
  const TOP2 = floorsTopM(2);
  /** Two parts of a stalled building side by side: the west one 30 m deep, its top never built. */
  const west = squareLot(O, 30, 0, 0);
  const east = squareLot(O, 12, 30, 0);
  const days = { from: 100, to: 200, projectId: 'stall', parcelId: 'site', anchor: O };
  const stalled: LookRecord[] = [
    { ...days, kind: LOT_LOOK.stalledFloors, ring: west, topM: TOP5, floors: 5 },
    { ...days, kind: LOT_LOOK.unbuilt, ring: west, baseM: TOP5, topM: 40 },
    { ...days, kind: LOT_LOOK.stalledFloors, ring: east, topM: TOP2, floors: 2 },
    { ...days, kind: LOT_LOOK.mark, ring: west, markOf: LOT_LOOK.stalledFloors }
  ];
  const looks = lotLooksOf([
    { kind: LOT_LOOK.before, ring: lot },
    { kind: LOT_LOOK.demolition, ring: lot },
    { kind: LOT_LOOK.slab, ring: lot },
    ...stalled
  ]);
  const under = groundUnder(grid, [west]);
  const footM = Math.min(under.minM, groundUnder(grid, [east]).minM) - WALL_FOOT_M;

  it('lays the outline and the tape on the slope', () => {
    const g = lookGeometry(looks, grid);
    const flat = lookGeometry(looks);
    for (const line of ['outlines', 'tapeBase', 'tapeDashes', 'slabs'] as const) {
      const laid = points(g[line]);
      expect(laid.length, line).toBeGreaterThan(points(flat[line]).length);
      for (const [x, y, z] of laid) expect(z - groundAt(grid, x, y)).toBeCloseTo(LOOK_FLAT_Z, 0);
      // and half-way between two points
      for (const path of paths(g[line]))
        for (let i = 1; i < path.length; i++) {
          const [x, y, z] = [0, 1, 2].map((k) => (path[i - 1][k] + path[i][k]) / 2);
          expect(Math.abs(z - groundAt(grid, x, y) - LOOK_FLAT_Z)).toBeLessThan(0.5);
        }
    }
  });

  it('keeps the tape’s dashes 2 m on and 2 m off, and a stalled building’s floors level', () => {
    const g = lookGeometry(looks, grid);
    const dashes = paths(g.tapeDashes);
    expect(dashes).toHaveLength(tapeDashes(lot).length);
    for (const d of dashes) expect(pathLengthM(d)).toBeCloseTo(2, 5);
    for (let i = 1; i < dashes.length; i++)
      expect(metres(dashes[i - 1].at(-1)!, dashes[i][0])).toBeCloseTo(2, 5);

    const rings = paths(g.floorLines).filter((p) => p.length === west.length);
    expect(rings).toHaveLength(5 + 2);
    const tops = rings.map((r) => new Set(r.map((v) => v[2])));
    expect(tops.every((t) => t.size === 1)).toBe(true);
    [1, 2, 3, 4, 5, 1, 2].forEach((n, i) =>
      expect([...tops[i]][0]).toBeCloseTo(under.medianM + floorsTopM(n), 3)
    );
  });

  it('stands a stalled building, its lines, its wire and its mark on one base', () => {
    const stands = lookStands(looks, grid);
    for (const i of [3, 4, 5]) {
      expect(stands[2 * i]).toBeCloseTo(under.medianM, 4);
      expect(stands[2 * i + 1]).toBeCloseTo(footM, 4);
    }
    expect(stands[12]).toBeCloseTo(under.medianM, 4);
    // what lies on the ground has no foot
    expect([0, 1, 2].map((i) => stands[2 * i + 1])).toEqual([NaN, NaN, NaN]);

    const g = lookGeometry(looks, grid);
    const base = stands[6];
    expect(points(g.floors).every((v) => v[2] === base)).toBe(true);
    expect(g.marks.positions[2]).toBeCloseTo(base + LOOK_FLAT_Z, 4);
    const wire = points(g.wire).map((v) => v[2]);
    expect(Math.min(...wire)).toBeCloseTo(base + TOP5, 3);
    expect(Math.max(...wire)).toBeCloseTo(base + 40, 3);
    const lines = points(g.floorLines).map((v) => v[2]);
    expect(Math.max(...lines)).toBeCloseTo(base + TOP5, 3);
  });

  it('starts an outline with nothing built on the ground, its top level', () => {
    const wire = { ...days, kind: LOT_LOOK.unbuilt, ring: west, topM: 40 };
    const l = lotLooksOf([{ ...days, kind: LOT_LOOK.slab, ring: west }, wire]);
    const g = lookGeometry(l, grid);
    const dashes = paths(g.wire);
    const isTop = (z: number) => Math.abs(z - under.medianM - 40) < 1e-3;
    const upright = dashes.filter((d) => metres(d[0], d.at(-1)!) < 1e-6);
    const top = dashes.filter((d) => !upright.includes(d));
    expect(top.length).toBeGreaterThan(20);
    expect(top.flat().every((v) => isTop(v[2]))).toBe(true);
    // the ring on the ground is a line of its own, with as many dashes as the one above it
    const feet = paths(g.wireFeet);
    expect(feet).toHaveLength(top.length);
    for (const [x, y, z] of feet.flat())
      expect(z - groundAt(grid, x, y)).toBeCloseTo(LOOK_FLAT_Z, 0);
    // a dashed line up each corner, from the ground there
    for (const [x, y] of corners(west)) {
      const up = upright.filter((d) => metres(d[0], [x, y]) < 1e-6).flat();
      expect(Math.min(...up.map((v) => v[2]))).toBeCloseTo(groundAt(grid, x, y) + LOOK_FLAT_Z, 3);
      expect(Math.max(...up.map((v) => v[2]))).toBeGreaterThan(under.medianM + 40 - 2.5);
    }
    // every place counted is written
    for (const part of [g.wire, g.wireFeet]) {
      expect(new Set(part.record)).toEqual(new Set([1]));
      expect(part.startIndices.at(-1)! * 3).toBe(part.positions.length);
    }
    // on a flat map the outline is one line, and over floors it has no foot on the ground
    const flat = lookGeometry(l);
    expect(flat.wireFeet.length).toBe(0);
    expect(paths(flat.wire)).toEqual(unbuiltWire(west, 0, 40));
    const over = lotLooksOf([{ ...wire, baseM: TOP5 }]);
    expect(lookGeometry(over, grid).wireFeet.length).toBe(0);
  });

  it('gives a mark its own building, and the ground where its lot has none', () => {
    const [atX, atY] = offset(10, 90, O);
    const other = squareLot(O, 12, 0, 90);
    const mark = { ...days, kind: LOT_LOOK.mark, ring: west, markOf: LOT_LOOK.stalledFloors };
    const l = lotLooksOf([
      { ...days, kind: LOT_LOOK.stalledFloors, ring: other, topM: TOP2, floors: 2, projectId: 'b' },
      ...stalled,
      { ...mark, projectId: 'b' },
      // before the building stands, and on another lot
      { ...mark, from: 0, to: 100, markOf: LOT_LOOK.before },
      { ...mark, parcelId: 'next', anchor: [atX, atY] }
    ]);
    const stands = lookStands(l, grid);
    expect(stands[2 * 4]).toBeCloseTo(under.medianM, 4);
    expect(stands[2 * 5]).toBeCloseTo(groundUnder(grid, [other]).medianM, 4);
    expect(stands[2 * 6]).toBeCloseTo(groundAt(grid, l.anchor[12], l.anchor[13]), 4);
    expect(stands[2 * 7]).toBeCloseTo(groundAt(grid, l.anchor[14], l.anchor[15]), 4);
  });

  it('puts a tag above the roof', () => {
    const at = offset(0, 60, O);
    const tag = { kind: LOT_LOOK.tag, ring: lot, homes: 4, anchor: at };
    const l = lotLooksOf([
      { ...tag, topM: 12 },
      ...stalled,
      { ...tag, topM: TOP5, parcelId: 'site', from: 150, to: 300 }
    ]);
    const g = lookGeometry(l, grid);
    expect(g.tags.positions[2]).toBeCloseTo(groundAt(grid, l.anchor[0], l.anchor[1]) + 12, 3);
    expect(g.tags.positions[5]).toBeCloseTo(under.medianM + TOP5, 3);
    expect([...g.tagStems.positions]).toEqual([...g.tags.positions]);
  });

  it('takes a record’s stored ground over the grid’s', () => {
    const groundM = new Float32Array(2 * looks.kind.length).fill(NaN);
    for (const i of [3, 4, 5]) groundM.set([70, 66], 2 * i);
    const stands = lookStands({ ...looks, groundM }, grid);
    for (const i of [3, 4, 5]) expect([...stands.subarray(2 * i, 2 * i + 2)]).toEqual([70, 56]);
    // its mark goes with it
    expect(stands[12]).toBe(70);
  });

  it('gives each record the ground at its gate point', () => {
    const g = lookGeometry(looks, grid);
    expect(g.gateGroundM).toHaveLength(looks.kind.length);
    for (let i = 0; i < g.records; i++)
      expect(g.gateGroundM[i]).toBeCloseTo(groundAt(grid, g.point[2 * i], g.point[2 * i + 1]), 4);
    expect([...lookGeometry(looks).gateGroundM]).toEqual(new Array(g.records).fill(0));
  });

  it('is today’s geometry with no ground', () => {
    const flat = lookGeometry(looks);
    expect(lookGeometry(looks, null)).toMatchObject(flat);
    expect(points(flat.outlines).every((v) => v[2] === LOOK_FLAT_Z)).toBe(true);
    expect(flat.marks.positions[2]).toBe(LOOK_FLAT_Z);
    expect(flat.floors.positions[2]).toBe(0);
  });

  it('checks the stored ground’s length', () => {
    const groundM = new Float32Array(2 * looks.kind.length);
    expect(() => validateLotLooks({ ...looks, groundM })).not.toThrow();
    expect(() => validateLotLooks({ ...looks, groundM: groundM.subarray(1) })).toThrow(/groundM/);
  });
});

/** A sublayer's paths as xyz arrays. */
function paths(p: {
  length: number;
  startIndices: Uint32Array;
  positions: Float64Array;
}): number[][][] {
  const out: number[][][] = [];
  for (let d = 0; d < p.length; d++) {
    const path: number[][] = [];
    for (let v = p.startIndices[d]; v < p.startIndices[d + 1]; v++)
      path.push([p.positions[3 * v], p.positions[3 * v + 1], p.positions[3 * v + 2]]);
    out.push(path);
  }
  return out;
}
