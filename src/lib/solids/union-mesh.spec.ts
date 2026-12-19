import { describe, expect, it } from 'vitest';
import { GRID_UNITS, unionMesh, type LevelledMesh } from './union-mesh';

type Pt = [number, number];

const square = (x0: number, y0: number, x1: number, y1: number) => [
  [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1]
  ] as Pt[]
];
const podiumAndTower = [
  { rings: square(0, 0, 100, 100), bottomM: 0, topM: 100 },
  { rings: square(20, 20, 60, 60), bottomM: 100, topM: 400 }
];
/** A block 0..100 with a court 30..70 through it, the hole wound clockwise. */
const courtyard: Pt[][] = [
  square(0, 0, 100, 100)[0],
  [
    [30, 30],
    [30, 70],
    [70, 70],
    [70, 30]
  ]
];

/** Each triangle's three corners, in index order. */
function trianglesOf(m: LevelledMesh): number[][] {
  const out: number[][] = [];
  for (let t = 0; t < m.indices.length; t += 3) out.push([0, 1, 2].map((c) => m.indices[t + c]));
  return out;
}
const position = (m: LevelledMesh, v: number): number[] => [...m.positions.slice(3 * v, 3 * v + 3)];
const normalZ = (m: LevelledMesh, v: number): number => m.normals[3 * v + 2];
const centroid = (m: LevelledMesh, corners: number[]): number[] =>
  [0, 1, 2].map((axis) => corners.reduce((sum, v) => sum + position(m, v)[axis], 0) / 3);

/** The x, y centroids of the up-facing triangles lying at height z. */
const upFacingCentroidsAt = (m: LevelledMesh, z: number): number[][] =>
  trianglesOf(m)
    .filter((t) => t.every((v) => normalZ(m, v) > 0.5 && position(m, v)[2] === z))
    .map((t) => centroid(m, t).slice(0, 2));

/** Wall triangles (level normal) whose centroid is strictly inside the box of the region's ring. */
function wallTrianglesInside(m: LevelledMesh, region: Pt[][]): number {
  const xs = region[0].map(([x]) => x);
  const ys = region[0].map(([, y]) => y);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  return trianglesOf(m).filter((t) => {
    if (!t.every((v) => Math.abs(normalZ(m, v)) < 1e-6)) return false;
    const [x, y] = centroid(m, t);
    return x > x0 && x < x1 && y > y0 && y < y1;
  }).length;
}

/** The distinct wall ranges of the wall vertices standing at x, y. */
function rangesAtWallCorner(m: LevelledMesh, [x, y]: Pt): number[][] {
  const seen = new Map<string, number[]>();
  for (let v = 0; v < m.positions.length / 3; v++) {
    const [px, py] = position(m, v);
    if (px !== x || py !== y || Math.abs(normalZ(m, v)) > 1e-6) continue;
    const range = [m.wallRange[2 * v], m.wallRange[2 * v + 1]];
    seen.set(range.join(','), range);
  }
  return [...seen.values()];
}

/** The wall range of every vertex on a flat (up or down facing) face. */
function flatFaceRanges(m: LevelledMesh): number[][] {
  const out: number[][] = [];
  for (let v = 0; v < m.positions.length / 3; v++)
    if (Math.abs(normalZ(m, v)) > 0.5) out.push([m.wallRange[2 * v], m.wallRange[2 * v + 1]]);
  return out;
}

describe('unionMesh on grid units', () => {
  it('closes a podium and tower on whole grid steps', () => {
    const m = unionMesh(podiumAndTower, GRID_UNITS);
    expect(m.open).toBe(0);
    expect([...m.positions].every(Number.isInteger)).toBe(true);
  });

  it('buries no face under the tower', () => {
    // no up-facing triangle at z 100 has its centroid inside x, y 20..60
    const m = unionMesh(podiumAndTower, GRID_UNITS);
    expect(upFacingCentroidsAt(m, 100).length).toBeGreaterThan(0);
    expect(
      upFacingCentroidsAt(m, 100).filter(([x, y]) => x > 20 && x < 60 && y > 20 && y < 60)
    ).toEqual([]);
  });

  it('unions overlapping boxes from the ground into one surface', () => {
    const m = unionMesh(
      [
        { rings: square(0, 0, 100, 40), bottomM: 0, topM: 120 },
        { rings: square(0, 0, 100, 5), bottomM: 0, topM: 130 }
      ],
      GRID_UNITS
    );
    expect(m.open).toBe(0);
    expect(wallTrianglesInside(m, square(0, 0, 100, 5))).toBe(0);
  });

  it('gives each wall vertex its slab and flat faces none', () => {
    const m = unionMesh(podiumAndTower, GRID_UNITS);
    expect(rangesAtWallCorner(m, [60, 60])).toEqual([[100, 400]]);
    expect(rangesAtWallCorner(m, [100, 100])).toEqual([[0, 100]]);
    expect(flatFaceRanges(m).length).toBeGreaterThan(0);
    expect(flatFaceRanges(m).every(([b, t]) => Number.isNaN(b) && Number.isNaN(t))).toBe(true);
  });

  it('keeps a courtyard hole closed', () => {
    const m = unionMesh([{ rings: courtyard, bottomM: 0, topM: 90 }], GRID_UNITS);
    expect(m.open).toBe(0);
    expect(rangesAtWallCorner(m, [30, 30])).toEqual([[0, 90]]);
  });
});

/** The ring turned `degrees` about the origin, its corners rounded to whole grid steps. */
const turned = (degrees: number, rings: Pt[][]): Pt[][] => {
  const [c, s] = [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];
  return rings.map((ring) =>
    ring.map(([x, y]): Pt => [Math.round(x * c - y * s), Math.round(x * s + y * c)])
  );
};

/**
 * Wall triangles whose centroid is below `belowZ` and more than `margin` inside the convex,
 * counter-clockwise ring.
 */
function wallTrianglesInsideRing(m: LevelledMesh, ring: Pt[], belowZ: number, margin = 0.75) {
  const inside = ([x, y]: number[]) =>
    ring.every(([ax, ay], i) => {
      const [bx, by] = ring[(i + 1) % ring.length];
      return ((bx - ax) * (y - ay) - (by - ay) * (x - ax)) / Math.hypot(bx - ax, by - ay) > margin;
    });
  return trianglesOf(m).filter((t) => {
    if (!t.every((v) => Math.abs(normalZ(m, v)) < 1e-6)) return false;
    const at = centroid(m, t);
    return at[2] < belowZ && inside(at);
  }).length;
}

const ANGLES = [0, 3, 7, 13, 22, 30, 37, 45, 52, 60, 67, 75, 83, 90, 120, 200, 315];

describe('unionMesh on grid units, plans turned off the grid', () => {
  it.each(ANGLES)('unions overlapping boxes from the ground at %i degrees', (degrees) => {
    const buried = turned(degrees, square(0, 0, 100, 5));
    const m = unionMesh(
      [
        { rings: turned(degrees, square(0, 0, 100, 40)), bottomM: 0, topM: 120 },
        { rings: buried, bottomM: 0, topM: 130 }
      ],
      GRID_UNITS
    );
    expect(m.open).toBe(0);
    expect([...m.positions].every(Number.isInteger)).toBe(true);
    expect(wallTrianglesInsideRing(m, buried[0], Infinity)).toBe(0);
  });

  it.each(ANGLES)('closes a podium, tower and ground box at %i degrees', (degrees) => {
    const box = turned(degrees, square(0, 0, 100, 37));
    const m = unionMesh(
      [
        { rings: turned(degrees, square(0, 0, 100, 100)), bottomM: 0, topM: 100 },
        { rings: turned(degrees, square(20, 20, 60, 60)), bottomM: 100, topM: 400 },
        { rings: box, bottomM: 0, topM: 120 }
      ],
      GRID_UNITS
    );
    expect(m.open).toBe(0);
    expect([...m.positions].every(Number.isInteger)).toBe(true);
    expect(wallTrianglesInsideRing(m, box[0], 120)).toBe(0);
  });
});
