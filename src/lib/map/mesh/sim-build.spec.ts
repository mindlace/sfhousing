import { describe, expect, it } from 'vitest';
import { groundAt } from '$lib/data/ground-codec';
import { M_PER_DEG_LAT, M_PER_DEG_LNG } from '$lib/plan/geometry';
import { hillGrid } from '../test/hill-grid';
import { TYPOLOGY_ORDER } from '../types';
import { LOT_LOOK } from '../types';
import { LOOK_FLAT_Z } from '../timelapse/lot-looks';
import { CELL_M } from '$lib/history/feed';
import { tileToLngLat } from './ground-bits';
import { meshLooks, meshSimCell, SIM_CELL_M } from './sim-build';
import {
  MAPLIBRE_EXTENT,
  SIM_STRIDE,
  type LooksInput,
  type LooksPart,
  type SimCellInput,
  type SimCellMesh
} from './types';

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
  partStand: null,
  ...over
});
const dv = (b: ArrayBuffer) => new DataView(b);

interface Vertex {
  lngLat: [number, number];
  /** Metres above the base. */
  z: number;
  baseM: number;
  sinkM: number;
  normal: number[];
}
const vertices = ({ frame, vertices: bytes }: SimCellMesh | LooksPart): Vertex[] => {
  const v = dv(bytes);
  return Array.from({ length: bytes.byteLength / SIM_STRIDE }, (_, i) => {
    const o = i * SIM_STRIDE;
    const [x, y] = [0, 2].map((at) => v.getInt16(o + at, true) * frame.scale);
    return {
      lngLat: tileToLngLat(frame.tile, MAPLIBRE_EXTENT, frame.ox + x, frame.oy + y),
      z: v.getUint16(o + 4, true) / 10,
      baseM: v.getInt16(o + 16, true) / 10,
      sinkM: v.getUint16(o + 18, true) / 10,
      normal: [8, 9, 10].map((at) => v.getInt8(o + at))
    };
  });
};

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

describe('meshSimCell on the ground', () => {
  const AT: [number, number] = [LNG0, LAT0];
  const metres = ([lng, lat]: [number, number]) => [
    (lng - LNG0) * M_PER_DEG_LNG,
    (lat - LAT0) * M_PER_DEG_LAT
  ];

  it('writes one base a building and sinks only its feet', () => {
    const verts = vertices(meshSimCell(cell({ partStand: Float32Array.from([80, 64.5]) })));
    expect(verts).toHaveLength(20);
    expect(verts.map((v) => v.baseM)).toEqual(verts.map(() => 80));
    expect(verts.filter((v) => v.z === 0).every((v) => v.sinkM === 15.5)).toBe(true);
    expect(verts.filter((v) => v.z > 0).every((v) => v.sinkM === 0)).toBe(true);
  });

  it('stands a building below sea level', () => {
    const verts = vertices(meshSimCell(cell({ partStand: Float32Array.from([-1.2, -13]) })));
    expect(new Set(verts.map((v) => v.baseM))).toEqual(new Set([-1.2]));
    expect(new Set(verts.map((v) => v.sinkM))).toEqual(new Set([0, 11.8]));
  });

  it('lays a flat footprint on the ground point by point', () => {
    const grid = hillGrid((e, n) => 60 + 12 * Math.sin(e / 15) + n / 3, { at: AT, spanM: 400 });
    const mesh = meshSimCell(
      cell({
        positions: Float64Array.from(ring(0, 0, 60)),
        partTopM: Float32Array.from([1]),
        partStand: Float32Array.from([70, NaN])
      }),
      grid
    );
    const verts = vertices(mesh);
    expect(verts.length).toBeGreaterThan(20);
    for (const v of verts) {
      expect(v.sinkM).toBe(0);
      expect(Math.abs(v.baseM - groundAt(grid, ...v.lngLat))).toBeLessThanOrEqual(0.11);
    }
    let areaM2 = 0;
    for (let t = 0; t < mesh.indices.length; t += 3) {
      const three = [0, 1, 2].map((k) => verts[mesh.indices[t + k]]);
      if (three[0].normal[2] === 0) continue;
      for (const v of three) expect(v).toMatchObject({ z: 1, normal: [0, 0, 127] });
      const [a, b, c] = three.map((v) => metres(v.lngLat));
      // the frame's y runs south, so a face that looks up is clockwise in lng/lat
      const twice = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
      expect(twice).toBeLessThanOrEqual(0.01);
      areaM2 -= twice / 2;
      const middle = [0, 1].map((i) => three.reduce((sum, v) => sum + v.lngLat[i] / 3, 0));
      const levelM = three.reduce((sum, v) => sum + v.baseM / 3, 0);
      expect(Math.abs(levelM - groundAt(grid, middle[0], middle[1]))).toBeLessThanOrEqual(1);
    }
    expect(areaM2).toBeGreaterThan(3590);
    expect(areaM2).toBeLessThan(3610);
    const bases = verts.map((v) => v.baseM);
    expect(mesh.frame.lowM).toBeCloseTo(Math.min(...bases), 0);
    expect(mesh.frame.topM).toBeCloseTo(Math.max(...bases) + 1, 0);
  });

  it('frames the cell from its lowest foot to its highest roof', () => {
    const two = {
      positions: Float64Array.from([...ring(), ...ring(60, 0)]),
      startIndices: Uint32Array.from([0, 5, 10]),
      partTopM: Float32Array.from([20, 25]),
      partSlot: Uint32Array.from([0, 1]),
      partAppearance: Uint8Array.from([0, 0]),
      partTypology: Uint8Array.from([0, 0]),
      partRevision: Uint16Array.from([0, 0])
    };
    const lifted = cell({ ...two, partStand: Float32Array.from([80, 64.5, 70, 65]) });
    expect(meshSimCell(lifted).frame).toMatchObject({ lowM: 64.5, topM: 80 + 20 });
    expect(meshSimCell(cell(two)).frame).toMatchObject({ lowM: 0, topM: 25 });
  });

  it('writes zeros with no ground', () => {
    const bytes = new Uint8Array(meshSimCell(cell()).vertices);
    expect(bytes.filter((b, i) => i % SIM_STRIDE >= 16 && b !== 0)).toHaveLength(0);
  });

  it('closes a flat footprint’s sides down to the ground', () => {
    const grid = hillGrid((e, n) => 60 + 12 * Math.sin(e / 15) + n / 3, { at: AT, spanM: 400 });
    const mesh = meshSimCell(
      cell({
        positions: Float64Array.from(ring(0, 0, 60)),
        partTopM: Float32Array.from([1]),
        partStand: Float32Array.from([70, NaN])
      }),
      grid
    );
    const verts = vertices(mesh);
    const name = (i: number) => `${verts[i].lngLat} ${verts[i].baseM} ${verts[i].z}`;
    const edges = new Set<string>();
    const onGround: string[] = [];
    for (let t = 0; t < mesh.indices.length; t += 3)
      for (const [k, next] of [
        [0, 1],
        [1, 2],
        [2, 0]
      ]) {
        const [a, b] = [mesh.indices[t + k], mesh.indices[t + next]];
        edges.add(`${name(a)} > ${name(b)}`);
        if (verts[a].z === 0 && verts[b].z === 0) onGround.push(`${name(a)} > ${name(b)}`);
      }
    // every face meets another along each edge, the other way round, but where it is on the ground
    const open = [...edges].filter((e) => !edges.has(e.split(' > ').reverse().join(' > ')));
    expect(open.sort()).toEqual(onGround.sort());
    expect(onGround.length).toBeGreaterThan(4);
    for (const v of verts.filter((v) => v.z === 0)) expect(v.normal[2]).toBe(0);
  });

  it('puts the flat footprints first, their sides before their tops', () => {
    const grid = hillGrid((_, n) => 70 + n / 4, { at: AT, spanM: 400 });
    const mesh = meshSimCell(
      cell({
        positions: Float64Array.from([...ring(), ...ring(40), ...ring(80)]),
        startIndices: Uint32Array.from([0, 5, 10, 15]),
        partTopM: Float32Array.from([1, 12, 1]),
        partSlot: Uint32Array.from([0, 1, 2]),
        partAppearance: new Uint8Array(3),
        partTypology: new Uint8Array(3),
        partRevision: new Uint16Array(3),
        partStand: Float32Array.from([70, NaN, 70, 55, 70, NaN])
      }),
      grid
    );
    const verts = vertices(mesh);
    const tallest = Array.from({ length: mesh.indices.length / 3 }, (_, t) =>
      Math.max(...[0, 1, 2].map((k) => verts[mesh.indices[3 * t + k]].z))
    );
    const sheets = mesh.sheetIndices / 3;
    expect(sheets).toBeGreaterThan(16);
    expect(tallest.slice(0, sheets).every((z) => z === 1)).toBe(true);
    expect(tallest.slice(sheets)).toEqual(new Array(10).fill(12));
    const facesUp = Array.from(
      { length: sheets },
      (_, t) => verts[mesh.indices[3 * t]].normal[2] > 0
    );
    expect(facesUp).toEqual([...facesUp].sort());
    expect(mesh.triangles).toBe(tallest.length);
    // the feet of the building between them are 15 m down, and theirs are not
    const sinks = [...mesh.indices].map((v) => verts[v].sinkM);
    expect(new Set(sinks.slice(0, mesh.sheetIndices))).toEqual(new Set([0]));
    expect(new Set(sinks.slice(mesh.sheetIndices))).toEqual(new Set([0, 15]));
  });

  it('has no sheets on a flat map', () => {
    const mesh = meshSimCell(cell({ partTopM: Float32Array.from([1]) }));
    expect(mesh.sheetIndices).toBe(0);
  });

  it('draws a flat footprint as its box when there is no grid to lay it on', () => {
    const flat = { partTopM: Float32Array.from([1]) };
    const lifted = meshSimCell(cell({ ...flat, partStand: Float32Array.from([70, NaN]) }));
    expect(lifted.triangles).toBe(meshSimCell(cell(flat)).triangles);
    expect(vertices(lifted).every((v) => v.baseM === 70 && v.sinkM === 0)).toBe(true);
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
    stand: null,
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

  describe('on the ground', () => {
    const grid = hillGrid((e, n) => 60 + 12 * Math.sin(e / 15) + n / 3, {
      at: [LNG0, LAT0],
      spanM: 400
    });
    const lifted = looks({
      positions: Float64Array.from([...ring(), ...ring(30, 0, 60), ...ring(30, 0, 60)]),
      startIndices: Uint32Array.from([0, 5, 10, 15]),
      record: Uint32Array.from([40, 41, 42]),
      kind: Uint8Array.from([LOT_LOOK.stalledFloors, LOT_LOOK.cleared, LOT_LOOK.slab]),
      baseM: new Float32Array(3),
      topM: Float32Array.from([9, 0, 0]),
      stand: Float32Array.from([80, 64.5, 70, NaN, 70, NaN])
    });

    it('stands the stalled floors on their base, their feet sunk', () => {
      const verts = vertices(meshLooks(lifted, grid).parts[0]).slice(0, 20);
      expect(verts.every((v) => v.baseM === 80)).toBe(true);
      expect(new Set(verts.map((v) => `${v.z} ${v.sinkM}`))).toEqual(new Set(['0 15.5', '9 0']));
    });

    it('lays sand and slab on the ground point by point, facing up', () => {
      const [part] = meshLooks(lifted, grid).parts;
      const verts = vertices(part);
      const sheets = part.indices.subarray(0, part.sheetIndices);
      expect(sheets.length).toBeGreaterThan(2 * 6);
      let twiceM2 = 0;
      for (let t = 0; t < sheets.length; t += 3) {
        const three = [0, 1, 2].map((k) => verts[sheets[t + k]]);
        for (const v of three) {
          expect(v).toMatchObject({ z: 0.3, sinkM: 0, normal: [0, 0, 127] });
          expect(Math.abs(v.baseM - groundAt(grid, ...v.lngLat))).toBeLessThanOrEqual(0.11);
        }
        const middle = [0, 1].map((i) => three.reduce((sum, v) => sum + v.lngLat[i] / 3, 0));
        const levelM = three.reduce((sum, v) => sum + v.baseM / 3, 0);
        expect(Math.abs(levelM - groundAt(grid, middle[0], middle[1]))).toBeLessThanOrEqual(1);
        const [a, b, c] = three.map(({ lngLat: [x, y] }) => [
          (x - LNG0) * M_PER_DEG_LNG,
          (y - LAT0) * M_PER_DEG_LAT
        ]);
        // the frame's y runs south, so a face that looks up is clockwise in lng/lat
        const twice = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
        expect(twice).toBeLessThanOrEqual(0.01);
        twiceM2 -= twice;
      }
      // the lot twice: its sand and its slab
      expect(Math.abs(twiceM2 / 4 - 3600)).toBeLessThan(15);
    });

    it('puts the sheets first and frames its lowest foot to its highest roof', () => {
      const [part] = meshLooks(lifted, grid).parts;
      const verts = vertices(part);
      const rest = [...part.indices.subarray(part.sheetIndices)];
      expect(rest).toHaveLength(3 * 10);
      expect(rest.every((i) => i < 20)).toBe(true);
      expect(part.frame.lowM).toBeCloseTo(Math.min(...verts.map((v) => v.baseM - v.sinkM)), 1);
      expect(part.frame.topM).toBeCloseTo(Math.max(...verts.map((v) => v.baseM + v.z)), 0);
    });

    it('draws sand level at its stand when there is no grid to lay it on', () => {
      const [part] = meshLooks(lifted).parts;
      const verts = vertices(part);
      expect(part.sheetIndices).toBe(2 * 6);
      expect(verts.slice(20).every((v) => v.baseM === 70 && v.sinkM === 0)).toBe(true);
    });

    it('writes zeros on a flat map', () => {
      const bytes = new Uint8Array(meshLooks(looks()).parts[0].vertices);
      expect(bytes.filter((b, i) => i % SIM_STRIDE >= 16 && b !== 0)).toHaveLength(0);
      expect(meshLooks(looks()).parts[0].frame).toMatchObject({ lowM: 0, topM: 9 });
    });
  });

  it('keeps the 3 km square in step with the history feed', () => {
    expect(SIM_CELL_M).toBe(CELL_M);
  });
});
