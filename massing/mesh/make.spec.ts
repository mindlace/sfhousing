import { describe, expect, it } from 'vitest';
import type { Prism } from '../layout/build';
import { courtPrisms, coplanarOverlaps, openEdges } from '../test/mesh-checks';
import { lotOf, rect, rowLot } from '../test/fixtures';
import { meshOfPrisms, toLotFrame, toModelSpace, triangleCount } from './make';

describe('meshOfPrisms', () => {
  it('makes a closed mesh of a court building with no face on another', () => {
    const mesh = meshOfPrisms(courtPrisms());
    expect(openEdges(mesh)).toBe(0);
    expect(coplanarOverlaps(mesh)).toBe(0);
  });

  it('shares no face between prisms of different heights that touch', () => {
    const prisms: Prism[] = [
      { rings: [rect(0, 0, 10, 10)], bottomM: 0, topM: 9.3, partIndex: 0 },
      { rings: [rect(10, 0, 20, 10)], bottomM: 0, topM: 15.5, partIndex: 1 },
      { rings: [rect(3, 3, 6, 6)], bottomM: 9.3, topM: 18.6, partIndex: 2 },
      { rings: [rect(3, -2, 5, 0)], bottomM: 3.1, topM: 9.3, partIndex: 3 }
    ];
    const mesh = meshOfPrisms(prisms);
    expect(openEdges(mesh)).toBe(0);
    expect(coplanarOverlaps(mesh)).toBe(0);
  });

  it('closes a prism with a hole and one with an overhang', () => {
    const ring = rect(0, 0, 20, 20);
    const hole = rect(5, 5, 15, 15).reverse();
    const mesh = meshOfPrisms([
      { rings: [ring, hole], bottomM: 0, topM: 9.3, partIndex: 0 },
      { rings: [rect(8, 20, 12, 22)], bottomM: 3.1, topM: 9.3, partIndex: 1 }
    ]);
    expect(openEdges(mesh)).toBe(0);
    expect(coplanarOverlaps(mesh)).toBe(0);
  });

  it('gives unit normals and a vertex count the index type holds', () => {
    const mesh = meshOfPrisms(courtPrisms());
    for (let k = 0; k < mesh.normals.length; k += 3)
      expect(Math.hypot(mesh.normals[k], mesh.normals[k + 1], mesh.normals[k + 2])).toBeCloseTo(
        1,
        5
      );
    expect(mesh.indices instanceof Uint16Array).toBe(mesh.positions.length / 3 < 65536);
  });

  it('winds triangles outward: each normal agrees with its triangle', () => {
    const mesh = meshOfPrisms(courtPrisms());
    let volume = 0;
    for (let t = 0; t < mesh.indices.length; t += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => mesh.indices[t + k] * 3);
      const p = mesh.positions;
      const e1 = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]];
      const e2 = [p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]];
      const cross = [
        e1[1] * e2[2] - e1[2] * e2[1],
        e1[2] * e2[0] - e1[0] * e2[2],
        e1[0] * e2[1] - e1[1] * e2[0]
      ];
      const n = mesh.normals;
      expect(cross[0] * n[a] + cross[1] * n[a + 1] + cross[2] * n[a + 2]).toBeGreaterThan(0);
      volume += (p[a] * cross[0] + p[a + 1] * cross[1] + p[a + 2] * cross[2]) / 6;
    }
    // the court building: 50 x 60 less the 26 x 36 court, 15.5 m high
    expect(volume).toBeCloseTo((50 * 60 - 26 * 36) * 15.5, 0);
  });

  it('is empty for no prisms', () => {
    const mesh = meshOfPrisms([]);
    expect(triangleCount(mesh)).toBe(0);
  });
});

describe('model space', () => {
  it('round-trips model space to the lot frame', () => {
    const lot = lotOf(rowLot(), 30);
    const mesh = meshOfPrisms(courtPrisms());
    const back = toLotFrame(toModelSpace(mesh, lot), lot);
    for (let k = 0; k < mesh.positions.length; k++)
      expect(Math.abs(back.positions[k] - mesh.positions[k])).toBeLessThan(0.001);
    for (let k = 0; k < mesh.normals.length; k++)
      expect(Math.abs(back.normals[k] - mesh.normals[k])).toBeLessThan(0.001);
  });

  it('puts the label point at the origin, east on x and north on y', () => {
    const lot = lotOf(rowLot(), 0);
    const prism: Prism = { rings: [rect(0, 0, 7.6, 30.5)], bottomM: 0, topM: 9.3, partIndex: 0 };
    const model = toModelSpace(meshOfPrisms([prism]), lot);
    const xs = [...model.positions].filter((_, k) => k % 3 === 0);
    const ys = [...model.positions].filter((_, k) => k % 3 === 1);
    expect(Math.min(...xs)).toBeCloseTo(-3.8, 3);
    expect(Math.max(...xs)).toBeCloseTo(3.8, 3);
    expect(Math.min(...ys)).toBeCloseTo(-15.25, 3);
    expect(Math.max(...ys)).toBeCloseTo(15.25, 3);
    expect(Math.max(...[...model.positions].filter((_, k) => k % 3 === 2))).toBeCloseTo(9.3, 5);
  });

  it('counts triangles', () => {
    const mesh = meshOfPrisms(courtPrisms());
    expect(triangleCount(mesh)).toBe(mesh.indices.length / 3);
  });
});
