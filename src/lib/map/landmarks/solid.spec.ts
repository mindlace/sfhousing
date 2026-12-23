import { describe, expect, it } from 'vitest';
import { meshExtent } from '../ground/stand';
import type { ModelMesh } from '../mesh/lot-control';
import { SolidBuilder } from './solid';
import { salesforceModel } from './salesforce';
import { sutroModel } from './sutro';
import { transamericaModel } from './transamerica';

type P = [number, number, number];
const point = (m: ModelMesh, i: number): P => [
  m.positions[i * 3],
  m.positions[i * 3 + 1],
  m.positions[i * 3 + 2]
];
const key = (p: P) => p.map((v) => v.toFixed(3)).join();

/** Directed edges with no partner the other way: 0 for closed, consistently wound solids. */
function openEdges(m: ModelMesh): number {
  const use = new Map<string, number>();
  for (let t = 0; t < m.indices.length; t += 3) {
    const k = [0, 1, 2].map((c) => key(point(m, m.indices[t + c])));
    for (let c = 0; c < 3; c++) {
      const [a, b] = [k[c], k[(c + 1) % 3]];
      use.set(`${a}|${b}`, (use.get(`${a}|${b}`) ?? 0) + 1);
      use.set(`${b}|${a}`, (use.get(`${b}|${a}`) ?? 0) - 1);
    }
  }
  return [...use.values()].filter((n) => n !== 0).length;
}

function volume(m: ModelMesh): number {
  let v = 0;
  for (let t = 0; t < m.indices.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => point(m, m.indices[t + k]));
    v +=
      a[0] * (b[1] * c[2] - b[2] * c[1]) -
      a[1] * (b[0] * c[2] - b[2] * c[0]) +
      a[2] * (b[0] * c[1] - b[1] * c[0]);
  }
  return v / 6;
}

const topOf = (m: ModelMesh) =>
  m.positions.reduce((t, v, i) => (i % 3 === 2 ? Math.max(t, v) : t), 0);

describe('SolidBuilder', () => {
  it('winds a box outward', () => {
    const s = new SolidBuilder();
    s.box(0, 0, 2, 3, 0, 4);
    expect(openEdges(s.build())).toBe(0);
    expect(volume(s.build())).toBeCloseTo(24);
  });

  it.each([
    [
      [0, 0, 0],
      [0, 0, 5]
    ],
    [
      [0, 0, 0],
      [3, 4, 0]
    ],
    [
      [1, 2, 0],
      [-3, 4, 9]
    ]
  ] as [P, P][])('winds a bar outward, %j to %j', (a, b) => {
    const s = new SolidBuilder();
    s.bar(a, b, 2);
    expect(openEdges(s.build())).toBe(0);
    const length = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    expect(volume(s.build())).toBeCloseTo(4 * length, 3);
  });
});

describe.each([
  ['Sutro Tower', sutroModel, 297.8],
  ['Salesforce Tower', salesforceModel, 326.1],
  ['Transamerica Pyramid', transamericaModel, 260.4]
] as const)('%s', (_, make, top) => {
  const m = make();
  it('is made of closed solids wound outward, with unit normals', () => {
    expect(openEdges(m)).toBe(0);
    expect(volume(m)).toBeGreaterThan(0);
    for (let i = 0; i < m.normals.length; i += 3) {
      expect(Math.hypot(m.normals[i], m.normals[i + 1], m.normals[i + 2])).toBeCloseTo(1, 3);
    }
  });
  it('stands on the ground and reaches its measured top', () => {
    expect(m.positions.reduce((t, v, i) => (i % 3 === 2 ? Math.min(t, v) : t), 0)).toBeCloseTo(0);
    expect(topOf(m)).toBeCloseTo(top, 1);
  });
  it('stays light', () => {
    expect(m.indices.length / 3).toBeLessThan(5000);
  });
});

describe('Sutro Tower on the ground', () => {
  it('has a leg ring just over its foot, so the legs lean until they are in the ground', () => {
    const m = sutroModel();
    const { footTopM } = meshExtent(m);
    const above = Array.from({ length: m.positions.length / 3 }, (_, i) => point(m, i)).filter(
      ([, , z]) => z > footTopM
    );
    const lowest = Math.min(...above.map(([, , z]) => z));
    expect(lowest - footTopM).toBeLessThan(0.02);
    // three triangular sections, 26.4 m from the centre
    const ring = above.filter(([, , z]) => z === lowest);
    expect(new Set(ring.map(key)).size).toBe(9);
    const radii = ring.map(([x, y]) => Math.hypot(x, y));
    expect(radii.reduce((a, r) => a + r, 0) / radii.length).toBeCloseTo(26.4, 1);
  });
});
