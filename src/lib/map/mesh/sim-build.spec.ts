import { describe, expect, it } from 'vitest';
import { TYPOLOGY_ORDER } from '../types';
import { LOT_LOOK } from '../types';
import { LOOK_FLAT_Z } from '../timelapse/lot-looks';
import { CELL_M } from '$lib/history/feed';
import { meshLooks, meshSimCell, SIM_CELL_M } from './sim-build';
import { SIM_STRIDE, type LooksInput, type SimCellInput } from './types';

const LNG0 = -122.45;
const LAT0 = 37.75;
const M_LNG = 87913.4;
const M_LAT = 111195;
/** A closed ring, 20 m square, at an offset in metres, as lng/lat pairs. */
const ring = (dx = 0, dy = 0, m = 20): number[] => {
  const x = LNG0 + dx / M_LNG;
  const y = LAT0 + dy / M_LAT;
  const e = m / M_LNG;
  const n = m / M_LAT;
  return [x, y, x, y + n, x + e, y + n, x + e, y, x, y]; // CW (north up)
};
const cell = (over: Partial<SimCellInput> = {}): SimCellInput => ({
  key: 'c',
  seq: 7,
  positions: Float64Array.from(ring()),
  startIndices: Uint32Array.from([0, 5]),
  partTopM: Float32Array.from([12]),
  partSlot: Uint32Array.from([3]),
  partAppearance: Uint8Array.from([4]),
  partTypology: Uint8Array.from([TYPOLOGY_ORDER.indexOf('midrise')]),
  partRevision: Uint16Array.from([1]),
  ...over
});
const dv = (b: ArrayBuffer) => new DataView(b);

describe('meshSimCell', () => {
  it('a square part: 4 walls and a 2-triangle roof, 20-byte vertices', () => {
    const m = meshSimCell(cell());
    expect(m.vertices.byteLength % SIM_STRIDE).toBe(0);
    expect(m.vertices.byteLength / SIM_STRIDE).toBe(20);
    expect(m.indices.length / 3).toBe(10);
    expect(m.triangles).toBe(10);
    expect(m.key).toBe('c');
    expect(m.seq).toBe(7);
  });

  it('writes slot, revision, appearance and tall ground on every vertex of the part', () => {
    const m = meshSimCell(cell());
    const v = dv(m.vertices);
    for (let i = 0; i < m.vertices.byteLength / SIM_STRIDE; i++) {
      const o = i * SIM_STRIDE;
      expect(v.getUint16(o + 6, true)).toBe(3);
      expect(v.getUint16(o + 12, true)).toBe(1);
      expect(v.getUint8(o + 14)).toBe(TYPOLOGY_ORDER.indexOf('midrise') * 8 + 4);
      expect(v.getUint8(o + 15)).toBe(1);
    }
  });

  it('tall ground is 0 for a typology that is not podium, midrise or tower', () => {
    const m = meshSimCell(cell({ partTypology: Uint8Array.from([TYPOLOGY_ORDER.indexOf('adu')]) }));
    expect(dv(m.vertices).getUint8(15)).toBe(0);
  });

  it('z in decimetres from 0 to partTopM; a footprint-only part stays a 1 m part', () => {
    const zs = (top: number) => {
      const m = meshSimCell(cell({ partTopM: Float32Array.from([top]) }));
      const v = dv(m.vertices);
      const out = new Set<number>();
      for (let i = 0; i < m.vertices.byteLength / SIM_STRIDE; i++)
        out.add(v.getUint16(i * SIM_STRIDE + 4, true));
      return [...out].sort((a, b) => a - b);
    };
    expect(zs(12)).toEqual([0, 120]);
    expect(zs(0)).toEqual([0, 10]);
  });

  it('walls face out and roofs up, as tile meshes do (y south)', () => {
    const m = meshSimCell(cell());
    const v = dv(m.vertices);
    const at = (i: number) => {
      const o = i * SIM_STRIDE;
      return {
        p: [v.getInt16(o, true), v.getInt16(o + 2, true), v.getUint16(o + 4, true)],
        n: [v.getInt8(o + 8), v.getInt8(o + 9), v.getInt8(o + 10)]
      };
    };
    let up = 0;
    let out = 0;
    for (let t = 0; t < m.indices.length; t += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => at(m.indices[t + k]));
      const u = [b.p[0] - a.p[0], b.p[1] - a.p[1], b.p[2] - a.p[2]];
      const w = [c.p[0] - a.p[0], c.p[1] - a.p[1], c.p[2] - a.p[2]];
      const cr = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
      const dot = cr[0] * a.n[0] + cr[1] * a.n[1] + cr[2] * a.n[2];
      expect(dot).toBeGreaterThan(0);
      if (a.n[2] > 100) up++;
      else out++;
    }
    expect(up).toBe(2);
    expect(out).toBe(8);
  });
});

describe('meshLooks', () => {
  const looks = (over: Partial<LooksInput> = {}): LooksInput => ({
    seq: 2,
    positions: Float64Array.from([...ring(), ...ring(0, 0, 20)]),
    startIndices: Uint32Array.from([0, 5, 10]),
    record: Uint32Array.from([40, 41]),
    kind: Uint8Array.from([LOT_LOOK.cleared, LOT_LOOK.stalledFloors]),
    baseM: Float32Array.from([0, 3]),
    topM: Float32Array.from([0, 9]),
    ...over
  });

  it('a cleared ring is roof-only at LOOK_FLAT_Z; stalled floors run baseM to topM', () => {
    const { parts } = meshLooks(looks());
    expect(parts).toHaveLength(1);
    const v = dv(parts[0].vertices);
    const n = parts[0].vertices.byteLength / SIM_STRIDE;
    // 4 roof vertices (cleared) then 16 wall + 4 roof (floors)
    expect(n).toBe(4 + 20);
    const zOf = (i: number) => v.getUint16(i * SIM_STRIDE + 4, true);
    for (let i = 0; i < 4; i++) {
      expect(zOf(i)).toBe(Math.round(LOOK_FLAT_Z * 10));
      expect(v.getUint16(i * SIM_STRIDE + 6, true)).toBe(0);
      expect(v.getUint8(i * SIM_STRIDE + 14)).toBe(LOT_LOOK.cleared);
      expect(v.getUint16(i * SIM_STRIDE + 12, true)).toBe(0);
      expect(v.getUint8(i * SIM_STRIDE + 15)).toBe(0);
    }
    const zs = new Set<number>();
    for (let i = 4; i < n; i++) {
      zs.add(zOf(i));
      expect(v.getUint16(i * SIM_STRIDE + 6, true)).toBe(1);
      expect(v.getUint8(i * SIM_STRIDE + 14)).toBe(LOT_LOOK.stalledFloors);
    }
    expect([...zs].sort((a, b) => a - b)).toEqual([30, 90]);
    expect(parts[0].indices.length / 3).toBe(2 + 10);
  });

  it('splits records by 3 km square and maps part-local records to global', () => {
    const far = ring(CELL_M + 500, 0);
    const { parts } = meshLooks(
      looks({
        positions: Float64Array.from([...ring(), ...far, ...ring(10, 10)]),
        startIndices: Uint32Array.from([0, 5, 10, 15]),
        record: Uint32Array.from([5, 6, 7]),
        kind: Uint8Array.from([LOT_LOOK.cleared, LOT_LOOK.cleared, LOT_LOOK.slab]),
        baseM: new Float32Array(3),
        topM: new Float32Array(3)
      })
    );
    expect(parts).toHaveLength(2);
    expect(parts.map((p) => [...p.records]).sort((a, b) => a[0] - b[0])).toEqual([[5, 7], [6]]);
    const two = parts.find((p) => p.records.length === 2)!;
    const v = dv(two.vertices);
    expect(v.getUint16(4 * SIM_STRIDE + 6, true)).toBe(1);
  });

  it('keeps the 3 km square in step with the history feed', () => {
    expect(SIM_CELL_M).toBe(CELL_M);
  });
});
