import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readGlb } from './glb';
import { buildGlb } from './fixtures/build-glb';

function fixture(name: string): ArrayBuffer {
  const b = readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

const range = (a: Float32Array, axis: number, from: number, to: number) => {
  const v: number[] = [];
  for (let i = from; i < to; i++) v.push(a[i * 3 + axis]);
  return [Math.min(...v), Math.max(...v)];
};

describe('readGlb', () => {
  it('reads both primitives, merged, with offset indices', () => {
    const m = readGlb(fixture('two-boxes.glb'));
    expect(m.positions.length / 3).toBe(48);
    expect(m.normals.length).toBe(m.positions.length);
    expect(m.indices.length).toBe(72);
    expect(m.indices).toBeInstanceOf(Uint16Array);
    expect(Math.max(...m.indices)).toBe(47);
    expect(Math.min(...m.indices.slice(36))).toBe(24);
  });

  it('converts glTF y-up to z-up: (x, y, z) to (x, -z, y)', () => {
    const m = readGlb(fixture('two-boxes.glb'));
    expect(range(m.positions, 0, 0, 24)).toEqual([0, 1]);
    expect(range(m.positions, 2, 0, 24)).toEqual([0, 1]);
    expect(range(m.positions, 1, 0, 24)).toEqual([-1, 0]);
  });

  it('applies node transforms', () => {
    const m = readGlb(fixture('two-boxes.glb'));
    expect(range(m.positions, 0, 24, 48)).toEqual([10, 11]);
    expect(range(m.positions, 1, 24, 48)).toEqual([-1, 0]);
  });

  it('normals are unit length and rotated with the axes', () => {
    const m = readGlb(fixture('two-boxes.glb'));
    for (let i = 0; i < 48; i++) {
      const l = Math.hypot(m.normals[i * 3], m.normals[i * 3 + 1], m.normals[i * 3 + 2]);
      expect(l).toBeCloseTo(1, 5);
    }
    // glTF +Y face (box A face 2, vertices 8..11) points up: (0, 0, 1).
    expect(Array.from(m.normals.slice(8 * 3, 8 * 3 + 3))).toEqual([0, 0, 1]);
    // glTF +Z face (vertices 16..19, the front) points south: (0, -1, 0).
    expect(Array.from(m.normals.slice(16 * 3 + 0, 16 * 3 + 3)).map((v) => v + 0)).toEqual([
      0, -1, 0
    ]);
  });

  it('keeps triangles counter-clockwise from outside', () => {
    const m = readGlb(fixture('two-boxes.glb'));
    for (let t = 0; t < m.indices.length; t += 3) {
      const p = [0, 1, 2].map((k) =>
        Array.from(m.positions.slice(m.indices[t + k] * 3, m.indices[t + k] * 3 + 3))
      );
      const e1 = p[1].map((v, i) => v - p[0][i]);
      const e2 = p[2].map((v, i) => v - p[0][i]);
      const c = [
        e1[1] * e2[2] - e1[2] * e2[1],
        e1[2] * e2[0] - e1[0] * e2[2],
        e1[0] * e2[1] - e1[1] * e2[0]
      ];
      const n = Array.from(m.normals.slice(m.indices[t] * 3, m.indices[t] * 3 + 3));
      expect(c[0] * n[0] + c[1] * n[1] + c[2] * n[2]).toBeGreaterThan(0);
    }
  });

  it('rejects what it cannot read, by name', () => {
    expect(() => readGlb(new ArrayBuffer(12))).toThrow('readGlb: not a glb');
    expect(() => readGlb(buildGlb({ normals: false }))).toThrow(
      'readGlb: primitive without NORMAL'
    );
    expect(() => readGlb(buildGlb({ mode: 1 }))).toThrow('readGlb: primitive mode 1');
    expect(() => readGlb(buildGlb({ sparse: true }))).toThrow('readGlb: sparse accessors');
    expect(() => readGlb(buildGlb({ extensionsRequired: ['KHR_draco_mesh_compression'] }))).toThrow(
      'readGlb: KHR_draco_mesh_compression'
    );
    const v1 = new Uint8Array(buildGlb());
    new DataView(v1.buffer).setUint32(4, 1, true);
    expect(() => readGlb(v1.buffer)).toThrow('readGlb: version 1');
    const noBin = buildGlb().slice(0, 20 + new DataView(buildGlb()).getUint32(12, true));
    expect(() => readGlb(noBin)).toThrow('readGlb: no BIN chunk');
  });
});
