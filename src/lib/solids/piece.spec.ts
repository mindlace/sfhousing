import { describe, expect, it } from 'vitest';
import { extrudePolygon, type VertexSink } from '../map/mesh/build';
import {
  pieceSolid,
  prismsSolid,
  solidEdgeUse,
  solidTriangles,
  uncutWallGradient,
  wallGradient,
  type GridBox,
  type SolidMesh
} from './piece';
import { WALL_LIGHT_FLOOR } from './wall-light';

type Pt = [number, number];

const rect = (x0: number, y0: number, x1: number, y1: number): Pt[][] => [
  [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1]
  ]
];

const lone: GridBox = { rings: rect(0, 0, 80, 50), baseM: 0, heightM: 12.34 };

/** A base box with a step on its back half and a strip along its front (south) edge. */
const stepped: GridBox[] = [
  { rings: rect(1000, 2000, 1100, 2060), baseM: 0, heightM: 10 },
  { rings: rect(1000, 2000, 1060, 2030), baseM: 10, heightM: 21.5 },
  { rings: rect(1000, 2054, 1100, 2060), baseM: 10, heightM: 12 }
];

/** One vertex as the 12-byte layout stores it: x, y, z dm, normal × 127, gradient. */
type VertexKey = string;
const keyOf = (v: number[]): VertexKey => v.join(',');

function vertexRows(m: SolidMesh): number[][] {
  const rows: number[][] = [];
  for (let v = 0; v < m.x.length; v++)
    rows.push([
      m.x[v],
      m.y[v],
      m.zDm[v],
      m.normals[3 * v],
      m.normals[3 * v + 1],
      m.normals[3 * v + 2],
      m.gradient[v]
    ]);
  return rows;
}

/** The rows of a mesh without its ground floor (the down faces at its lowest height). */
function withoutGroundFloor(m: SolidMesh): number[][] {
  const low = Math.min(...m.zDm);
  return vertexRows(m).filter((r) => !(r[5] < 0 && r[2] === low));
}

const vertexSet = (rows: number[][]): VertexKey[] => [...new Set(rows.map(keyOf))].sort();

/** What extrudePolygon writes for the box, captured as the tile Writer rounds it. */
function extrudedVertexSet(box: GridBox): VertexKey[] {
  const rows: number[][] = [];
  const sink: VertexSink = {
    idx: [],
    get n() {
      return rows.length;
    },
    v(x, y, zM, nx, ny, nz, _lot, g) {
      rows.push([
        Math.round(x),
        Math.round(y),
        Math.max(0, Math.min(65535, Math.round(zM * 10))),
        Math.round(nx * 127),
        Math.round(ny * 127),
        Math.round(nz * 127),
        Math.round(Math.max(0, Math.min(1, g)) * 255)
      ]);
      return rows.length - 1;
    }
  };
  const rings = box.rings.map((ring) => ring.map(([x, y]) => ({ x, y })));
  extrudePolygon(sink, rings, box.baseM, box.heightM, 0);
  // Int8Array stores −0 as 0
  return vertexSet(rows.map((r) => r.map((c) => c + 0)));
}

const corner = (m: SolidMesh, v: number): number[] => [m.x[v], m.y[v], m.zDm[v]];

/** Triangles whose cross(b − a, c − a), in the tile frame, points against their normal. */
function trianglesAgainstNormal(m: SolidMesh): number {
  let against = 0;
  for (let t = 0; t < m.indices.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => corner(m, m.indices[t + k]));
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const cross = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    const v = m.indices[t];
    const n = [m.normals[3 * v], m.normals[3 * v + 1], m.normals[3 * v + 2]];
    if (cross[0] * n[0] + cross[1] * n[1] + cross[2] * n[2] <= 0) against++;
  }
  return against;
}

/** Six times the signed volume: positive when the faces point out of the solid. */
function signedVolume6(m: SolidMesh): number {
  let sum = 0;
  for (let t = 0; t < m.indices.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => corner(m, m.indices[t + k]));
    sum +=
      a[0] * (b[1] * c[2] - b[2] * c[1]) -
      a[1] * (b[0] * c[2] - b[2] * c[0]) +
      a[2] * (b[0] * c[1] - b[1] * c[0]);
  }
  return sum;
}

const upFacingGradients = (m: SolidMesh): number[] =>
  vertexRows(m)
    .filter((r) => r[5] === 127)
    .map((r) => r[6]);

describe('pieceSolid', () => {
  it('draws a lone box as extrudePolygon draws it, plus its floor', () => {
    expect(vertexSet(withoutGroundFloor(pieceSolid([lone])))).toEqual(extrudedVertexSet(lone));
  });

  it('draws a lone box away from the origin on its own grid steps', () => {
    const moved: GridBox = { ...lone, rings: rect(5000, 7000, 5080, 7050) };
    const m = pieceSolid([moved]);
    expect([Math.min(...m.x), Math.max(...m.x), Math.min(...m.y), Math.max(...m.y)]).toEqual([
      5000, 5080, 7000, 7050
    ]);
  });

  it('winds every triangle outward in the tile frame', () => {
    for (const m of [pieceSolid([lone]), pieceSolid(stepped), prismsSolid(stepped)]) {
      expect(trianglesAgainstNormal(m)).toBe(0);
      expect(signedVolume6(m)).toBeGreaterThan(0);
    }
  });

  it('closes pieces and prisms', () => {
    expect(solidEdgeUse(pieceSolid(stepped)).open).toBe(0);
    expect(solidEdgeUse(prismsSolid(stepped)).open).toBe(0);
  });

  it('keeps each fallback box whole', () => {
    expect(solidTriangles(prismsSolid(stepped))).toBe(
      stepped.map((b) => solidTriangles(prismsSolid([b]))).reduce((s, n) => s + n, 0)
    );
  });

  it('draws a fallback lone box as extrudePolygon draws it, plus its floor', () => {
    expect(vertexSet(withoutGroundFloor(prismsSolid([lone])))).toEqual(extrudedVertexSet(lone));
  });

  it('rounds heights to decimetres', () => {
    expect(Math.max(...pieceSolid([lone]).zDm)).toBe(123);
  });

  it('grades walls as fill-extrusion does', () => {
    expect(wallGradient(0, 0, 150)).toBe(0);
    expect(wallGradient(150, 0, 150)).toBe(255);
    expect(wallGradient(15, 10, 20)).toBe(255);
    expect(wallGradient(6, 0, 12)).toBe(Math.round(0.5 * Math.sqrt(12 / 150) * 255));
  });

  it("grades a wall in rows on the line between an uncut wall's lit ends", () => {
    const lowest = Math.round(WALL_LIGHT_FLOOR * 255);
    const [bottom, middle, top] = [0, 150, 300].map((z) => uncutWallGradient(z, 0, 300));
    expect([bottom, top]).toEqual([lowest, 255]);
    expect(middle).toBe(Math.round(((WALL_LIGHT_FLOOR + 1) / 2) * 255));
    // a top between the floor and full light, and one under the floor
    expect(uncutWallGradient(120, 0, 120)).toBe(wallGradient(120, 0, 120));
    expect([0, 30, 60].map((z) => uncutWallGradient(z, 0, 60))).toEqual([lowest, lowest, lowest]);
    expect(uncutWallGradient(5, 5, 5)).toBe(wallGradient(5, 5, 5));
  });

  it('gives roofs a full gradient', () => {
    expect(upFacingGradients(pieceSolid(stepped)).every((g) => g === 255)).toBe(true);
  });

  it('skips a box with no height or under three corners, as the fallback does', () => {
    const flat: GridBox = { rings: rect(1200, 2000, 1240, 2020), baseM: 10, heightM: 10.02 };
    const sliver: GridBox = {
      rings: [
        [
          [1000, 2000],
          [1100, 2060]
        ]
      ],
      baseM: 0,
      heightM: 30
    };
    for (const solid of [pieceSolid, prismsSolid]) {
      const m = solid([...stepped, flat, sliver]);
      expect(solidEdgeUse(m).open).toBe(0);
      expect(signedVolume6(m)).toBe(signedVolume6(solid(stepped)));
      expect(solidTriangles(m)).toBe(solidTriangles(solid(stepped)));
    }
  });

  it('leaves a courtyard open, closed and wound outward', () => {
    const courtyard: GridBox = {
      rings: [rect(0, 0, 100, 100)[0], rect(30, 30, 70, 70)[0]],
      baseM: 0,
      heightM: 9
    };
    for (const m of [pieceSolid([courtyard]), prismsSolid([courtyard])]) {
      expect(solidEdgeUse(m).open).toBe(0);
      expect(trianglesAgainstNormal(m)).toBe(0);
      expect(signedVolume6(m)).toBeGreaterThan(0);
      for (let t = 0; t < m.indices.length; t += 3) {
        const v = [0, 1, 2].map((k) => m.indices[t + k]);
        if (m.normals[3 * v[0] + 2] === 0) continue;
        const cx = v.reduce((s, i) => s + m.x[i], 0) / 3;
        const cy = v.reduce((s, i) => s + m.y[i], 0) / 3;
        expect(cx > 30 && cx < 70 && cy > 30 && cy < 70).toBe(false);
      }
    }
  });
});
