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
/** A three-corner ring. */
const tri = (a: Pt, b: Pt, c: Pt): Pt[] => [a, b, c];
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

/** Triangles whose three normals are level: walls. */
const wallTriangles = (m: LevelledMesh): number[][] =>
  trianglesOf(m).filter((t) => t.every((v) => Math.abs(normalZ(m, v)) < 1e-6));

/** The wall triangles each box's prism draws on its own: two an edge. */
const prismWallTriangles = (prisms: { rings: Pt[][] }[]): number =>
  prisms.reduce((sum, p) => sum + p.rings.reduce((s, ring) => s + 2 * ring.length, 0), 0);

/** Wall triangles whose centroid is on the line y = `y`, between x0 and x1. */
const wallTrianglesOnY = (m: LevelledMesh, y: number, x0: number, x1: number): number =>
  wallTriangles(m).filter((t) => {
    const [cx, cy] = centroid(m, t);
    return Math.abs(cy - y) < 1e-6 && cx > x0 && cx < x1;
  }).length;

/**
 * A block, an 8-corner penthouse on it and two small rooftop boxes elsewhere on the roof that stop
 * part way up the penthouse (decimetres up).
 */
const PENTHOUSE: Pt[] = [
  [100, 100],
  [200, 100],
  [200, 120],
  [220, 120],
  [220, 200],
  [120, 200],
  [120, 180],
  [100, 180]
];
const blockWithPenthouse = [
  { rings: square(0, 0, 400, 300), bottomM: 0, topM: 302 },
  { rings: [PENTHOUSE], bottomM: 302, topM: 352 },
  { rings: square(20, 20, 50, 50), bottomM: 302, topM: 315 },
  { rings: square(300, 220, 330, 250), bottomM: 302, topM: 315 }
];

describe('unionMesh on grid units, walls', () => {
  it('cuts no wall where a box elsewhere on the roof stops', () => {
    const m = unionMesh(blockWithPenthouse, GRID_UNITS);
    expect(m.open).toBe(0);
    expect(wallTriangles(m).length).toBeLessThanOrEqual(prismWallTriangles(blockWithPenthouse));
  });

  it('draws a tower on a podium with no more walls than their prisms', () => {
    const m = unionMesh(podiumAndTower, GRID_UNITS);
    expect(m.open).toBe(0);
    expect(wallTriangles(m).length).toBeLessThanOrEqual(prismWallTriangles(podiumAndTower));
  });

  it('closes a tower standing on the edge of its podium from the ground', () => {
    const m = unionMesh(
      [
        { rings: square(0, 0, 100, 100), bottomM: 0, topM: 100 },
        { rings: square(0, 0, 40, 40), bottomM: 0, topM: 400 }
      ],
      GRID_UNITS
    );
    expect(m.open).toBe(0);
    expect(rangesAtWallCorner(m, [40, 40])).toEqual([[100, 400]]);
  });

  it('draws one quad a wall up slabs whose outline there does not change', () => {
    // the block stands across three slabs, cut by two boxes beside it that stop lower
    const m = unionMesh(
      [
        { rings: square(0, 0, 100, 100), bottomM: 0, topM: 300 },
        { rings: square(200, 0, 250, 50), bottomM: 0, topM: 100 },
        { rings: square(300, 0, 350, 50), bottomM: 0, topM: 200 }
      ],
      GRID_UNITS
    );
    expect(m.open).toBe(0);
    expect(wallTrianglesOnY(m, 0, 0, 100)).toBe(2);
    expect(wallTrianglesOnY(m, 100, 0, 100)).toBe(2);
  });

  it('gives a merged wall the height range of its run', () => {
    const m = unionMesh(blockWithPenthouse, GRID_UNITS);
    expect(rangesAtWallCorner(m, [220, 200])).toEqual([[302, 352]]);
    expect(rangesAtWallCorner(m, [400, 300])).toEqual([[0, 302]]);
  });

  it('draws a straight wall through a collinear corner as one quad', () => {
    const m = unionMesh(
      [
        {
          rings: [
            [
              [0, 0],
              [50, 0],
              [100, 0],
              [100, 100],
              [0, 100]
            ]
          ],
          bottomM: 0,
          topM: 100
        }
      ],
      GRID_UNITS
    );
    expect(m.open).toBe(0);
    expect(wallTrianglesOnY(m, 0, 0, 100)).toBe(2);
  });

  it('keeps the pass-through corners of a piece that dropping them leaves open', () => {
    // from building 5fa4db51 on lot 5409031: two rings of one slab touch at a point that rounds
    // off the straight edge above, through which a corner is dropped
    const m = unionMesh(
      [
        {
          rings: [
            [
              [37, 122],
              [15, 126],
              [14, 122],
              [29, 119],
              [29, 124]
            ]
          ],
          bottomM: 57,
          topM: 77
        },
        {
          rings: [
            [
              [6, 48],
              [19, 121],
              [14, 122],
              [15, 126],
              [15, 123],
              [2, 49],
              [0, 38],
              [4, 37]
            ]
          ],
          bottomM: 57,
          topM: 76
        },
        {
          rings: [
            [
              [34, 106],
              [37, 122],
              [29, 124],
              [29, 119],
              [34, 118],
              [34, 116],
              [34, 109],
              [32, 109],
              [32, 107],
              [34, 107]
            ]
          ],
          bottomM: 57,
          topM: 89
        }
      ],
      GRID_UNITS
    );
    expect(m.open).toBe(0);
  });

  it('closes a sliver', () => {
    // from building 18756213 on no lot: the upper box hangs a fraction of a step over the lower
    // one's edge, an underside under a square step whose walls are made
    const prisms = [
      { rings: [tri([4, 0], [0, 27], [3, 1])], bottomM: 0, topM: 122 },
      { rings: [tri([4, 1], [0, 27], [3, 1])], bottomM: 122, topM: 133 }
    ];
    expect(unionMesh(prisms, GRID_UNITS).open).toBe(0);
  });

  it('closes a face gap', () => {
    // from building 13983b1e on lot 0460A018: a thin box on another; rounding to whole steps puts
    // a corner of the lower one's roof a hair from an edge the face beyond does not split
    const prisms = [
      { rings: [tri([186, 29], [0, 0], [206, 32])], bottomM: 0, topM: 93 },
      { rings: [tri([13, 0], [165, 25], [13, 2])], bottomM: 93, topM: 124 }
    ];
    expect(unionMesh(prisms, GRID_UNITS).open).toBe(0);
  });

  it('closes a seam', () => {
    // from building 158d0f00 on lot 6758023: a corner rounds onto an edge the face beyond it does
    // not split
    const prisms = [
      { rings: [tri([0, 25], [17, 20], [99, 0])], bottomM: 0, topM: 53 },
      { rings: [tri([47, 14], [20, 20], [47, 13])], bottomM: 53, topM: 82 }
    ];
    expect(unionMesh(prisms, GRID_UNITS).open).toBe(0);
  });

  it.each(ANGLES)('closes the block, penthouse and rooftop boxes at %i degrees', (degrees) => {
    const m = unionMesh(
      blockWithPenthouse.map((p) => ({ ...p, rings: turned(degrees, p.rings) })),
      GRID_UNITS
    );
    expect(m.open).toBe(0);
    expect([...m.positions].every(Number.isInteger)).toBe(true);
  });
});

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
