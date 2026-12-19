import { describe, expect, it } from 'vitest';
import type { Ring } from '../geom/frame';
import type { Prism } from '../layout/build';
import rings from '../test/mesh-rings.json';
import { courtPrisms, coplanarOverlaps, openEdges, unmatchedEdges } from '../test/mesh-checks';
import { lotOf, rect, rowLot } from '../test/fixtures';
import { rngFor } from '../lib/rng';
import {
  earcutTriangles,
  meshOfPrisms,
  meshOfPrismsChecked,
  meshOfPrismsUsing,
  MeshWeldError,
  MESH_TOLERANCE_M,
  toLotFrame,
  toModelSpace,
  triangleCount
} from './make';

/** Fixture outlines whose meshes keep a gap; the maker reports it, and the list may only shrink. */
const KNOWN_OPEN = ['8711013 real'];

/** Building 1113014's flattened form: corners 1 to 2 cm apart in a ring that hung the maker. */
const HANGING_RING: Ring = [
  [19.259, 1.197],
  [19.234, 6.025],
  [21.017, 6.032],
  [20.989, 11.858],
  [19.202, 11.851],
  [19.2, 12.274],
  [13, 12.315],
  [10.015, 12.333],
  [2.016, 12.388],
  [1.591, 12.378],
  [1.712, 7.639],
  [2.303, 6.006],
  [2.303, 5.998],
  [2.311, 3.065],
  [2.327, 3.049],
  [3.624, 1.855],
  [3.652, 1.831],
  [3.674, 1.831],
  [3.697, 1.829],
  [11.853, 1.723],
  [11.853, 1.172]
];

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

  it('returns for a ring with corners a centimetre apart, closed', () => {
    // the weld's own bound (MeshWeldError) holds the work, not a wall-clock budget
    const mesh = meshOfPrisms([{ rings: [HANGING_RING], bottomM: 0, topM: 7.4, partIndex: 0 }]);
    expect(openEdges(mesh)).toBe(0);
    expect(coplanarOverlaps(mesh)).toBe(0);
  });

  it('closes prisms whose edges run a few millimetres apart', () => {
    const rng = rngFor('mesh', 'jitter');
    for (let k = 0; k < 40; k++) {
      const jitter = (): number => (rng() - 0.5) * 2 * 0.009;
      const base: Prism = { rings: [rect(0, 0, 20, 12)], bottomM: 0, topM: 9.3, partIndex: 0 };
      const next: Prism = {
        rings: [rect(jitter(), 0, 10 + jitter(), 12 + jitter())],
        bottomM: 0,
        topM: 15.5,
        partIndex: 1
      };
      const tower: Prism = {
        rings: [rect(2 + jitter(), 2 + jitter(), 8 + jitter(), 10 + jitter())],
        bottomM: 15.5,
        topM: 22.1,
        partIndex: 2
      };
      const mesh = meshOfPrisms([base, next, tower]);
      expect(openEdges(mesh), `case ${k}`).toBe(0);
      expect(coplanarOverlaps(mesh), `case ${k}`).toBe(0);
    }
  });

  it('closes a mesh triangulated by the fallback', () => {
    const mesh = meshOfPrismsUsing(courtPrisms(), { triangulator: earcutTriangles });
    expect(openEdges(mesh)).toBe(0);
    expect(coplanarOverlaps(mesh)).toBe(0);
    expect(mesh.indices.length).toBeGreaterThan(0);
  });

  it('triangulates a polygon with a hole by the fallback to its own area', () => {
    const triangles = earcutTriangles([rect(0, 0, 10, 10), rect(3, 3, 6, 6).reverse()]);
    const total = triangles.reduce(
      (sum, [a, b, c]) =>
        sum + Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2,
      0
    );
    expect(total).toBeCloseTo(91, 6);
  });

  it('names the failure when welding runs past its bound', () => {
    const box: Prism = { rings: [rect(0, 1, 10, 12)], bottomM: 0, topM: 9.3, partIndex: 0 };
    const bay: Prism = { rings: [rect(3, 0, 5, 1)], bottomM: 3.1, topM: 9.3, partIndex: 1 };
    expect(() => meshOfPrismsUsing([box, bay], { maxSplits: 1 })).toThrow(MeshWeldError);
  });

  it('keeps one tolerance for corners, edges and the soundness check', () => {
    expect(MESH_TOLERANCE_M).toBe(0.005);
  });

  it('reports the edges it leaves open as the soundness check counts them', () => {
    const court = meshOfPrismsChecked(courtPrisms());
    expect(court.open).toBe(0);
    expect(court.pinched).toBe(0);
    const touching = meshOfPrismsChecked([
      { rings: [rect(0, 0, 5, 5)], bottomM: 0, topM: 9.3, partIndex: 0 },
      { rings: [rect(5, 5, 10, 10)], bottomM: 0, topM: 9.3, partIndex: 1 }
    ]);
    expect(touching.open).toBe(0);
    expect(touching.pinched).toBeGreaterThan(0);
    expect(unmatchedEdges(touching.mesh)).toBe(0);
  });

  it('holds the 30 real outlines and names each known open one', () => {
    const names = rings.map((entry) => `${entry.id} ${entry.kind}`);
    expect(names).toHaveLength(30);
    expect(KNOWN_OPEN.filter((name) => !names.includes(name))).toEqual([]);
  });

  // the maker closes every real outline but the known open ones, and says so for those
  it.each(rings.map((entry) => [`${entry.id} ${entry.kind}`, entry] as const))(
    'closes the real outline %s, or counts what it leaves open',
    (name, entry) => {
      const made = meshOfPrismsChecked(entry.prisms as Prism[]);
      expect(unmatchedEdges(made.mesh)).toBe(made.open);
      if (!KNOWN_OPEN.includes(name)) expect(made.open).toBe(0);
    }
  );

  it('keeps the corners of a closed mesh that only pinches', () => {
    // lot 1116001's cleaned ground: a spike of a few millimetres at (6.7, 1.55) pinches the mesh
    const ring: Ring = [
      [8.548, 1.332],
      [30.024, 2.432],
      [30.125, 2.439],
      [29.894, 6.843],
      [29.186, 10.104],
      [28.483, 10.068],
      [28.263, 14.357],
      [28.251, 14.412],
      [6.089, 13.301],
      [6.647, 2.438],
      [6.692, 1.553],
      [6.697, 1.55],
      [6.705, 1.545],
      [6.694, 1.553],
      [6.714, 1.54],
      [7.081, 1.307],
      [7.157, 1.261]
    ];
    const made = meshOfPrismsChecked([{ rings: [ring], bottomM: 0, topM: 7.3, partIndex: 0 }]);
    expect(made.open).toBe(0);
    const corners: [number, number][] = [];
    for (let k = 0; k < made.mesh.positions.length; k += 3)
      corners.push([made.mesh.positions[k], made.mesh.positions[k + 1]]);
    // the corner is where the ring has it, not on the 5 mm grid (8.55, 1.33)
    expect(corners.some(([x, y]) => Math.abs(x - 8.548) < 1e-4 && Math.abs(y - 1.332) < 1e-4)).toBe(
      true
    );
  });

  it('counts a wall lying inside the wall of another part, facing the other way', () => {
    // two parts each closed on their own, the second's wall on x = 10 inside the first's
    const first = meshOfPrisms([
      { rings: [rect(0, 0, 10, 10)], bottomM: 0, topM: 6, partIndex: 0 }
    ]);
    const second = meshOfPrisms([
      { rings: [rect(10, 2, 14, 8)], bottomM: 0, topM: 3, partIndex: 0 }
    ]);
    const together = {
      positions: new Float32Array([...first.positions, ...second.positions]),
      normals: new Float32Array([...first.normals, ...second.normals]),
      indices: new Uint32Array([
        ...first.indices,
        ...Array.from(second.indices, (i) => i + first.positions.length / 3)
      ])
    };
    expect(openEdges(together)).toBe(0);
    expect(unmatchedEdges(together)).toBe(0);
    expect(coplanarOverlaps(together)).toBeGreaterThan(0);
    expect(coplanarOverlaps(together, { oppositeFacing: false })).toBe(0);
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
