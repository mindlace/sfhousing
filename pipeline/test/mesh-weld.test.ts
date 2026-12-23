import { describe, expect, it } from 'vitest';
import {
  GRID_EXTENT,
  MAX_PART_VERTICES,
  MESH_VERTEX_BYTES,
  decodeMeshTile,
  encodeMeshTile,
  type MeshTilePart,
  type MeshTilePiece
} from '../../src/lib/data/mesh-tile';
import { pieceSolid, prismsSolid, type GridBox, type SolidMesh } from '../../src/lib/solids/piece';
import { isWallTriangle, weldPiece, type WeldedPiece } from '../lib/mesh-weld';
import { pieceRoundTrip } from '../lib/mesh-weld-check';
import { tiltedFace } from './solid-meshes';

type Pt = [number, number];

const rect = (x0: number, y0: number, x1: number, y1: number): Pt[][] => [
  [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1]
  ]
];

// lone, stepped and courtyard as in src/lib/solids/piece.spec.ts
const lone: GridBox = { rings: rect(0, 0, 80, 50), baseM: 0, heightM: 12.34 };
const stepped: GridBox[] = [
  { rings: rect(1000, 2000, 1100, 2060), baseM: 0, heightM: 10 },
  { rings: rect(1000, 2000, 1060, 2030), baseM: 10, heightM: 21.5 },
  { rings: rect(1000, 2054, 1100, 2060), baseM: 10, heightM: 12 }
];
const courtyard: GridBox = {
  rings: [rect(0, 0, 100, 100)[0], rect(30, 30, 70, 70)[0]],
  baseM: 0,
  heightM: 9
};

const UNIT_M = 0.118;

/** A corner: x, y in grid steps, z in decimetres, gradient. */
type Corner = [number, number, number, number];

/**
 * A mesh from corners and triangles; each corner's normal is its first triangle's, from
 * positions in metres (x, y times UNIT_M), unless `normals` gives them (three a corner, × 127).
 */
function meshOf(corners: Corner[], triangles: number[][], normals?: number[]): SolidMesh {
  const n = new Int8Array(corners.length * 3);
  if (normals) n.set(normals);
  else {
    const done = new Set<number>();
    for (const [a, b, c] of triangles) {
      const p = [a, b, c].map((v) => [
        corners[v][0] * UNIT_M,
        corners[v][1] * UNIT_M,
        corners[v][2] / 10
      ]);
      const u = [0, 1, 2].map((k) => p[1][k] - p[0][k]);
      const w = [0, 1, 2].map((k) => p[2][k] - p[0][k]);
      const cross = [
        u[1] * w[2] - u[2] * w[1],
        u[2] * w[0] - u[0] * w[2],
        u[0] * w[1] - u[1] * w[0]
      ];
      const length = Math.hypot(...cross) || 1;
      for (const v of [a, b, c]) {
        if (done.has(v)) continue;
        done.add(v);
        for (let k = 0; k < 3; k++) n[3 * v + k] = Math.round((cross[k] / length) * 127);
      }
    }
  }
  return {
    x: Int32Array.from(corners, (c) => c[0]),
    y: Int32Array.from(corners, (c) => c[1]),
    zDm: Uint16Array.from(corners, (c) => c[2]),
    normals: n,
    gradient: Uint8Array.from(corners, (c) => c[3]),
    indices: Uint32Array.from(triangles.flat())
  };
}

/** Two walls meeting at the vertical edge x 10, y 0, graded differently at its top. */
const twoGradientsAtOneCorner = meshOf(
  [
    [0, 0, 0, 0],
    [10, 0, 0, 0],
    [10, 0, 30, 100],
    [0, 0, 30, 100],
    [10, 0, 0, 0],
    [10, 10, 0, 0],
    [10, 10, 30, 150],
    [10, 0, 30, 150]
  ],
  [
    [0, 1, 2],
    [0, 2, 3],
    [4, 5, 6],
    [4, 6, 7]
  ]
);

/** A wall along y 0 under a roof triangle whose third corner (0, 10, 30) no wall meets. */
const roofOnlyCornerPosition: [number, number, number] = [0, 10, 30];
const roofOnlyCorner = meshOf(
  [
    [0, 0, 0, 0],
    [10, 0, 0, 0],
    [10, 0, 30, 90],
    [0, 0, 30, 90],
    [0, 0, 30, 255],
    [10, 0, 30, 255],
    [0, 10, 30, 0]
  ],
  [
    [0, 1, 2],
    [0, 2, 3],
    [4, 5, 6]
  ]
);

/** The z15 tile (5240, 12662)'s origin in grid steps. */
const [X0, Y0] = [5240 * GRID_EXTENT, 12662 * GRID_EXTENT];
/** A box whose centre is in the tile at (X0, Y0), reaching 100 steps past its west edge. */
const pastEdge = prismsSolid([
  { rings: rect(X0 - 100, Y0 + 1000, X0 + 300, Y0 + 1200), baseM: 0, heightM: 10 }
]);

/** A lone box with a zero-area triangle (three corners on a line) and a repeated roof triangle. */
const withDegenerateAndRepeat = ((): SolidMesh => {
  const m = prismsSolid([lone]);
  const [a, b] = [m.indices[0], m.indices[1]];
  const mid = m.x.length;
  const grow = <T extends Int32Array | Uint16Array | Uint8Array>(arr: T, extra: number[]): T => {
    const out = new (arr.constructor as new (n: number) => T)(arr.length + extra.length);
    out.set(arr);
    out.set(extra, arr.length);
    return out;
  };
  const roof = Array.from(m.indices.subarray(24, 27));
  return {
    x: grow(m.x, [(m.x[a] + m.x[b]) / 2]),
    y: grow(m.y, [(m.y[a] + m.y[b]) / 2]),
    zDm: grow(m.zDm, [m.zDm[a]]),
    normals: Int8Array.from([...m.normals, ...m.normals.subarray(3 * a, 3 * a + 3)]),
    gradient: grow(m.gradient, [m.gradient[a]]),
    indices: Uint32Array.from([...m.indices, a, mid, b, ...roof])
  };
})();

/**
 * A wall triangle whose top corner was rounded one step off its plane (x 0), 2 m high: its own
 * plane is about 3.4° from the wall's normal; beside it a wall triangle on the plane.
 */
const offPlaneWall = meshOf(
  [
    [0, 0, 0, 0],
    [0, 10, 0, 0],
    [1, 10, 20, 60],
    [0, 10, 20, 60],
    [0, 0, 20, 60]
  ],
  [
    [0, 1, 2],
    [0, 3, 4]
  ],
  [127, 0, 0, 127, 0, 0, 127, 0, 0, 127, 0, 0, 127, 0, 0]
);

/**
 * A face just past the wall test (|n.z| 0.104 in metres at UNIT_M): the shader's float32
 * derivatives could class it either way, so it keeps the artifact's gradients.
 */
const nearWall = meshOf(
  [
    [0, 0, 0, 0],
    [0, 10, 0, 0],
    [4, 10, 45, 77]
  ],
  [[0, 1, 2]]
);

/**
 * One triangle 4.5 m high whose top corner stands `out` steps off the upright, lit by `normals`:
 * 0 steps is upright, 6 are past the wall test's line and its margin (|n.z| 0.155).
 */
const litBy = (out: number, ...normals: [number[], number[], number[]]): SolidMesh =>
  meshOf(
    [
      [0, 0, 0, 0],
      [0, 10, 0, 0],
      [out, 10, 45, 77]
    ],
    [[0, 1, 2]],
    normals.flat()
  );
const [LEVEL, UP, DOWN] = [
  [-127, 0, 0],
  [-120, 0, 41],
  [-120, 0, -41]
];
/** A wall the grid tipped past the line: its corners say roof, its normals wall. */
const tippedWall = litBy(6, LEVEL, LEVEL, LEVEL);
/** A slope the grid stood upright: its corners say wall, its normals roof. */
const uprightSlope = litBy(0, UP, UP, UP);

const triangleList = (w: WeldedPiece): number[][] =>
  Array.from({ length: w.indices.length / 3 }, (_, t) => [
    w.indices[3 * t],
    w.indices[3 * t + 1],
    w.indices[3 * t + 2]
  ]);

/** Vertices that only flat (non-wall) triangles use. */
function cornersUsedOnlyByFlatFaces(w: WeldedPiece): number {
  const byWall = new Uint8Array(w.x.length);
  const used = new Uint8Array(w.x.length);
  for (const [a, b, c] of triangleList(w)) {
    const plan = (w.x[b] - w.x[a]) * (w.y[c] - w.y[a]) - (w.y[b] - w.y[a]) * (w.x[c] - w.x[a]);
    for (const v of [a, b, c]) {
      used[v] = 1;
      if (plan === 0) byWall[v] = 1;
    }
  }
  let n = 0;
  for (let v = 0; v < w.x.length; v++) if (used[v] && !byWall[v]) n++;
  return n;
}

/** The positions held by more than one vertex. */
function positionsWithTwoVertices(w: WeldedPiece): string[] {
  const count = new Map<string, number>();
  for (let v = 0; v < w.x.length; v++) {
    const key = `${w.x[v]},${w.y[v]},${w.zDm[v]}`;
    count.set(key, (count.get(key) ?? 0) + 1);
  }
  return [...count].filter(([, n]) => n > 1).map(([key]) => key);
}

function gradientAt(w: WeldedPiece, [x, y, z]: [number, number, number]): number {
  for (let v = 0; v < w.x.length; v++)
    if (w.x[v] === x && w.y[v] === y && w.zDm[v] === z) return w.gradient[v];
  throw new Error(`no vertex at ${x}, ${y}, ${z}`);
}

/**
 * Whether the vertices are numbered by first use: each triangle's new vertices, in any turn, are
 * the next numbers in a row.
 */
function numberedByFirstUse(w: WeldedPiece): boolean {
  let next = 0;
  for (const corners of triangleList(w)) {
    const fresh = [...new Set(corners.filter((v) => v >= next))].sort((a, b) => a - b);
    if (fresh.some((v, k) => v !== next + k)) return false;
    next += fresh.length;
  }
  return next === w.x.length;
}

/** A triangle's corner cycle of positions from its smallest corner. */
function cycle(p: number[][]): string {
  const keys = p.map((c) => c.join(','));
  const less = (a: number[], b: number[]): boolean =>
    (a[0] - b[0] || a[1] - b[1] || a[2] - b[2]) < 0;
  let start = 0;
  for (let k = 1; k < 3; k++) if (less(p[k], p[start])) start = k;
  return [0, 1, 2].map((k) => keys[(start + k) % 3]).join('|');
}

/** Whether the welded triangles are the source's (ground floors dropped) as cycles of positions. */
function sameCycles(w: WeldedPiece, m: SolidMesh): boolean {
  const ours = triangleList(w)
    .map((t) => cycle(t.map((v) => [w.x[v], w.y[v], w.zDm[v]])))
    .sort();
  const theirs: string[] = [];
  for (let t = 0; t < m.indices.length; t += 3) {
    const corners = [0, 1, 2].map((k) => m.indices[t + k]);
    const p = corners.map((v) => [m.x[v], m.y[v], m.zDm[v]]);
    const groundFloor =
      p.every((c) => c[2] === 0) &&
      (p[1][0] - p[0][0]) * (p[2][1] - p[0][1]) - (p[1][1] - p[0][1]) * (p[2][0] - p[0][0]) < 0;
    if (!groundFloor) theirs.push(cycle(p));
  }
  theirs.sort();
  return ours.length === theirs.length && ours.every((c, k) => c === theirs[k]);
}

/**
 * The meshes welded, written as the pieces of one lot in one part of the z15 tile holding the
 * first mesh's bounding box centre, encoded and decoded: the decoded part, its pieces and the
 * tile's origin in grid steps. `withNormals` makes it a tower's part.
 */
function encodeAndDecode(
  meshes: SolidMesh[],
  withNormals = false
): {
  part: MeshTilePart;
  pieces: MeshTilePiece[];
  origin: [number, number];
} {
  const welds = meshes.map((m) => weldPiece(m, UNIT_M, withNormals));
  const centre = (a: Int32Array): number => (Math.min(...a) + Math.max(...a)) / 2;
  const [tileX, tileY] = [welds[0].x, welds[0].y].map((a) => Math.floor(centre(a) / GRID_EXTENT));
  const origin: [number, number] = [tileX * GRID_EXTENT, tileY * GRID_EXTENT];
  const vertexCount = welds.reduce((n, w) => n + w.x.length, 0);
  const vertices = new Uint8Array(vertexCount * MESH_VERTEX_BYTES);
  const view = new DataView(vertices.buffer);
  const indices: number[] = [];
  const normals: number[] = [];
  const pieces: MeshTilePiece[] = [];
  let first = 0;
  for (const w of welds) {
    for (let v = 0; v < w.x.length; v++) {
      const at = (first + v) * MESH_VERTEX_BYTES;
      view.setInt16(at, w.x[v] - origin[0], true);
      view.setInt16(at + 2, w.y[v] - origin[1], true);
      view.setUint16(at + 4, w.zDm[v], true);
      vertices[at + 11] = w.gradient[v];
      if (w.normals) normals.push(...w.normals.subarray(3 * v, 3 * v + 3), 0);
    }
    for (const v of w.indices) indices.push(first + v);
    pieces.push({ firstVertex: first, vertexCount: w.x.length, groundM: null, groundMinM: null });
    first += w.x.length;
  }
  const bytes = encodeMeshTile({
    z: 15,
    x: tileX,
    y: tileY,
    extent: GRID_EXTENT,
    parts: [
      {
        vertices,
        ...(withNormals ? { kind: 'plain' as const, normals: Int8Array.from(normals) } : {}),
        indices:
          vertexCount <= MAX_PART_VERTICES ? Uint16Array.from(indices) : Uint32Array.from(indices),
        lots: [
          {
            key: 'L1',
            parcelId: 'L1',
            cx: 0,
            cy: 0,
            heightM: 10,
            hs: null,
            boxes: [[10, 0]],
            pieces
          }
        ]
      }
    ]
  });
  const part = decodeMeshTile(bytes).parts[0];
  return { part, pieces: part.lots[0].pieces, origin };
}

/** One mesh as `encodeAndDecode` writes it, alone in its part. */
function encodeAndDecodeOne(
  m: SolidMesh,
  withNormals = false
): {
  part: MeshTilePart;
  piece: MeshTilePiece;
  origin: [number, number];
} {
  const { part, pieces, origin } = encodeAndDecode([m], withNormals);
  return { part, piece: pieces[0], origin };
}

/** The part with its indices replaced (the pieces and vertices kept). */
const withIndices = (part: MeshTilePart, indices: number[]): MeshTilePart => ({
  ...part,
  indices: Uint16Array.from(indices)
});

describe('weldPiece', () => {
  it('packs a lone box into its 8 corners', () => {
    const w = weldPiece(prismsSolid([lone]), UNIT_M);
    expect([w.x.length, w.indices.length / 3]).toEqual([8, 10]);
  });

  it('shares every roof corner with the wall below it', () => {
    const w = weldPiece(pieceSolid([lone]), UNIT_M);
    expect(w.x.length).toBeGreaterThan(0);
    expect(cornersUsedOnlyByFlatFaces(w)).toBe(0);
  });

  it('keeps a corner apart where two walls grade it differently', () => {
    expect(positionsWithTwoVertices(weldPiece(twoGradientsAtOneCorner, UNIT_M))).toEqual([
      '10,0,30'
    ]);
  });

  it('gives a corner no wall meets gradient 255', () => {
    const w = weldPiece(roofOnlyCorner, UNIT_M);
    expect(gradientAt(w, roofOnlyCornerPosition)).toBe(255);
    // the roof's other corners take the wall's gradient there
    expect(gradientAt(w, [0, 0, 30])).toBe(90);
  });

  it('keeps the gradients of a wall triangle rounded off its plane', () => {
    const w = weldPiece(offPlaneWall, UNIT_M);
    expect([
      gradientAt(w, [0, 0, 0]),
      gradientAt(w, [0, 10, 0]),
      gradientAt(w, [1, 10, 20])
    ]).toEqual([0, 0, 60]);
  });

  it('keeps the gradients of a face within the margin of the wall test', () => {
    expect(isWallTriangle(nearWall, 0, UNIT_M)).toBe(false);
    const w = weldPiece(nearWall, UNIT_M);
    expect(Array.from(w.gradient)).toEqual([0, 0, 77]);
    const { part, piece, origin } = encodeAndDecodeOne(nearWall);
    expect(pieceRoundTrip(nearWall, part, piece, origin, UNIT_M).problem).toBeNull();
  });

  it('numbers corners by first use and keeps every winding', () => {
    const w = weldPiece(pieceSolid(stepped), UNIT_M);
    expect(numberedByFirstUse(w)).toBe(true);
    expect(sameCycles(w, pieceSolid(stepped))).toBe(true);
  });

  it('turns a triangle to the start whose deltas cost least', () => {
    // the second triangle (0, 2, 3) after (0, 1, 2) starts best at 2: deltas 0, 1, -3
    const w = weldPiece(twoGradientsAtOneCorner, UNIT_M);
    expect(triangleList(w).slice(0, 2)).toEqual([
      [0, 1, 2],
      [2, 3, 0]
    ]);
  });

  it('drops a zero-area triangle and counts it', () => {
    const w = weldPiece(withDegenerateAndRepeat, UNIT_M);
    expect([w.indices.length / 3, w.degenerate]).toEqual([11, 1]);
  });
});

/**
 * Two walls, x 0 to 10 along y 0 and y 0 to 10 along x 10, meeting at (10, 0), graded alike: with
 * `curved` both have one normal along the edge they share, else each its own.
 */
function twoWalls(curved: boolean): SolidMesh {
  const [first, second, shared] = [
    [0, -127, 0],
    [127, 0, 0],
    [90, -90, 0]
  ];
  const corners: [Corner, number[]][] = [
    [[0, 0, 0, 0], first],
    [[10, 0, 0, 0], curved ? shared : first],
    [[10, 0, 30, 100], curved ? shared : first],
    [[0, 0, 30, 100], first],
    [[10, 0, 0, 0], curved ? shared : second],
    [[10, 10, 0, 0], second],
    [[10, 10, 30, 100], second],
    [[10, 0, 30, 100], curved ? shared : second]
  ];
  return meshOf(
    corners.map(([corner]) => corner),
    [
      [0, 1, 2],
      [0, 2, 3],
      [4, 5, 6],
      [4, 6, 7]
    ],
    corners.flatMap(([, normal]) => normal)
  );
}

describe('weldPiece with normals', () => {
  const at = (w: WeldedPiece, x: number, y: number, z: number): number[] =>
    [...w.x.keys()].filter((v) => w.x[v] === x && w.y[v] === y && w.zDm[v] === z);

  it('welds two curved walls at a corner and not two sharp ones', () => {
    const [curved, sharp] = [true, false].map(
      (isCurved) => at(weldPiece(twoWalls(isCurved), UNIT_M, true), 10, 0, 30).length
    );
    expect([curved, sharp]).toEqual([1, 2]);
    expect(at(weldPiece(twoWalls(false), UNIT_M), 10, 0, 30)).toHaveLength(1);
  });

  it("gives each corner its source's normal, and none unless asked", () => {
    const w = weldPiece(twoWalls(false), UNIT_M, true);
    const normals = at(w, 10, 0, 30).map((v) => [...w.normals!.subarray(3 * v, 3 * v + 3)]);
    expect(normals).toEqual([
      [0, -127, 0],
      [127, 0, 0]
    ]);
    expect(w.normals).toHaveLength(3 * w.x.length);
    expect(weldPiece(twoWalls(false), UNIT_M).normals).toBeUndefined();
  });

  const gradients = (m: SolidMesh, withNormals: boolean) => [
    ...weldPiece(m, UNIT_M, withNormals).gradient
  ];

  it('finds a wall by its stored normals, whatever way its corners stand', () => {
    expect(gradients(tippedWall, true)).toEqual([0, 0, 77]);
    expect(gradients(tippedWall, false)).toEqual([255, 255, 255]);
    expect(gradients(uprightSlope, true)).toEqual([255, 255, 255]);
    expect(gradients(uprightSlope, false)).toEqual([0, 0, 77]);
  });

  it('keeps the gradients of a face whose blended normals are a wall anywhere on it', () => {
    for (const corner of [0, 1, 2]) {
      const at = (own: number[], rest: number[]) =>
        [0, 1, 2].map((k) => (k === corner ? own : rest)) as [number[], number[], number[]];
      expect(gradients(litBy(6, ...at(LEVEL, UP)), true)).toEqual([0, 0, 77]);
      // up at one corner and down at another: level between them
      expect(gradients(litBy(6, ...at(DOWN, UP)), true)).toEqual([0, 0, 77]);
    }
    expect(gradients(litBy(0, DOWN, DOWN, DOWN), true)).toEqual([255, 255, 255]);
  });
});

describe('isWallTriangle', () => {
  it("is the shader's wall: |n.z| of the metre normal below WALL_NORMAL_Z", () => {
    const m = prismsSolid([lone]);
    const walls = Array.from({ length: m.indices.length / 3 }, (_, t) =>
      isWallTriangle(m, 3 * t, UNIT_M)
    );
    expect(walls.filter(Boolean)).toHaveLength(8);
    expect(
      isWallTriangle(withDegenerateAndRepeat, withDegenerateAndRepeat.indices.length - 6, UNIT_M)
    ).toBe(false);
    // the rounded triangle has plan area, but |n.z| 0.059: a wall to the shader and to the weld
    expect([
      isWallTriangle(offPlaneWall, 0, UNIT_M),
      isWallTriangle(offPlaneWall, 3, UNIT_M)
    ]).toEqual([true, true]);
    // at 1 m a step the same triangle is 26.6° off vertical: flat
    expect(isWallTriangle(offPlaneWall, 0, 1)).toBe(false);
  });

  it('classes roof slopes up to about 84° as roofs', () => {
    expect(isWallTriangle(tiltedFace(45), 0, 0.12)).toBe(false);
    expect(isWallTriangle(tiltedFace(80), 0, 0.12)).toBe(false);
    expect(isWallTriangle(tiltedFace(85), 0, 0.12)).toBe(true); // |n.z| = cos 85° ≈ 0.087 < 0.1
  });
});

describe('pieceRoundTrip', () => {
  it('round-trips stepped, holed and overhanging pieces through the codec', () => {
    for (const m of [
      pieceSolid(stepped),
      pieceSolid([courtyard]),
      prismsSolid(stepped),
      pastEdge
    ]) {
      const { part, piece, origin } = encodeAndDecodeOne(m);
      expect(pieceRoundTrip(m, part, piece, origin, UNIT_M)).toEqual({
        problem: null,
        normalDiffers: 0,
        normalsDiffer: 0
      });
    }
  });

  it('keeps a repeated triangle and drops a zero-area one on both sides', () => {
    const { part, piece, origin } = encodeAndDecodeOne(withDegenerateAndRepeat);
    expect(pieceRoundTrip(withDegenerateAndRepeat, part, piece, origin, UNIT_M).problem).toBeNull();
  });

  it('classes walls at the unit the piece was welded at, when the tile has another', () => {
    // at 0.126 m a step nearWall is past the margin (flat); welded at UNIT_M it kept its gradients
    const { part, piece, origin } = encodeAndDecodeOne(nearWall);
    expect(pieceRoundTrip(nearWall, part, piece, origin, 0.126).problem).toMatch(
      /triangles differ/
    );
    expect(
      pieceRoundTrip(nearWall, part, piece, origin, 0.126, { wallUnitMetres: UNIT_M }).problem
    ).toBeNull();
  });

  it('names a piece whose decoded triangles differ', () => {
    const { part, piece, origin } = encodeAndDecodeOne(pieceSolid(stepped));
    part.indices[1] = part.indices[2];
    expect(pieceRoundTrip(pieceSolid(stepped), part, piece, origin, UNIT_M).problem).toMatch(
      /triangles differ/
    );
  });

  describe('on two pieces of one lot, a change to the first', () => {
    const [a, b] = [pieceSolid(stepped), pieceSolid(stepped)];
    const decoded = () => encodeAndDecode([a, b]);
    const check = (part: MeshTilePart, pieces: MeshTilePiece[], origin: [number, number]) =>
      [a, b].map((m, k) => pieceRoundTrip(m, part, pieces[k], origin, UNIT_M).problem);

    it('passes untouched', () => {
      const { part, pieces, origin } = decoded();
      expect(check(part, pieces, origin)).toEqual([null, null]);
    });

    it('fails on a triangle wound the other way', () => {
      const { part, pieces, origin } = decoded();
      [part.indices[1], part.indices[2]] = [part.indices[2], part.indices[1]];
      expect(check(part, pieces, origin)).toEqual([
        "triangles differ: 1 decoded not in the artifact, 1 of the artifact's " +
          `${part.indices.length / 6} not decoded`,
        null
      ]);
    });

    it('fails on a triangle drawn twice', () => {
      const { part, pieces, origin } = decoded();
      const twice = withIndices(part, [...part.indices.subarray(0, 3), ...part.indices]);
      expect(check(twice, pieces, origin)).toEqual([
        'triangles differ: 1 decoded not in the artifact',
        null
      ]);
    });

    it('fails on a triangle left out', () => {
      const { part, pieces, origin } = decoded();
      const dropped = withIndices(part, [...part.indices.subarray(3)]);
      expect(check(dropped, pieces, origin)).toEqual([
        `triangles differ: 1 of the artifact's ${part.indices.length / 6} not decoded`,
        null
      ]);
    });

    it('fails on both pieces when a triangle moves to the second', () => {
      const { part, pieces, origin } = decoded();
      const shift = pieces[1].firstVertex;
      for (let k = 0; k < 3; k++) part.indices[k] += shift;
      expect(check(part, pieces, origin)).toEqual([
        `triangles differ: 1 of the artifact's ${part.indices.length / 6} not decoded`,
        'triangles differ: 1 decoded not in the artifact'
      ]);
    });

    it("fails on a wall corner's gradient changed", () => {
      const { part, pieces, origin } = decoded();
      const view = new DataView(part.vertices.buffer);
      const at = (v: number, o: number) => view.getInt16(v * MESH_VERTEX_BYTES + o, true);
      // the first triangle with no plan area is a wall here: every wall of stepped is vertical
      let t = 0;
      for (; t < part.indices.length; t += 3) {
        const [p, q, r] = [0, 1, 2].map((k) => part.indices[t + k]);
        const plan =
          (at(q, 0) - at(p, 0)) * (at(r, 2) - at(p, 2)) -
          (at(q, 2) - at(p, 2)) * (at(r, 0) - at(p, 0));
        if (plan === 0) break;
      }
      const v = part.indices[t];
      part.vertices[v * MESH_VERTEX_BYTES + 11] ^= 1;
      const [problemA, problemB] = check(part, pieces, origin);
      expect(problemA).toMatch(/^triangles differ: \d+ decoded not in the artifact/);
      expect(problemB).toBeNull();
    });
  });

  it('names a piece whose wall corner lost its gradient', () => {
    const { part, piece, origin } = encodeAndDecodeOne(twoGradientsAtOneCorner);
    part.vertices[2 * MESH_VERTEX_BYTES + 11] = 7;
    expect(pieceRoundTrip(twoGradientsAtOneCorner, part, piece, origin, UNIT_M).problem).toMatch(
      /triangles differ/
    );
  });

  it('names a piece whose roof corner does not take the weld rule', () => {
    const { part, piece, origin } = encodeAndDecodeOne(roofOnlyCorner);
    const w = weldPiece(roofOnlyCorner, UNIT_M);
    const v = [...w.x.keys()].find((k) => w.x[k] === 0 && w.y[k] === 10)!;
    part.vertices[v * MESH_VERTEX_BYTES + 11] = 0;
    expect(pieceRoundTrip(roofOnlyCorner, part, piece, origin, UNIT_M).problem).toMatch(
      /triangles differ/
    );
  });

  describe("in a tower's part", () => {
    const mixed = litBy(6, UP, LEVEL, UP);
    const upAndDown = litBy(6, UP, DOWN, UP);
    const check = (m: SolidMesh, regrade?: (gradient: number, v: number) => number) => {
      const { part, piece, origin } = encodeAndDecodeOne(m, true);
      for (let v = 0; regrade && v < piece.vertexCount; v++) {
        const at = v * MESH_VERTEX_BYTES + 11;
        part.vertices[at] = regrade(part.vertices[at], v);
      }
      return pieceRoundTrip(m, part, piece, origin, UNIT_M).problem;
    };

    it('passes a wall found by its stored normals', () => {
      const meshes = [tippedWall, uprightSlope, mixed, upAndDown, twoWalls(true)];
      expect(meshes.map((m) => check(m))).toEqual(meshes.map(() => null));
    });

    it("fails on a wall that lost its gradients, or a roof that kept a wall's", () => {
      for (const m of [tippedWall, mixed, upAndDown])
        expect(check(m, () => 255)).toMatch(/triangles differ/);
      expect(check(uprightSlope, (_, v) => uprightSlope.gradient[v])).toMatch(/triangles differ/);
    });

    it('holds the same mesh by its corners in an ordinary part', () => {
      for (const withNormals of [true, false, true]) {
        const { part, piece, origin } = encodeAndDecodeOne(tippedWall, withNormals);
        expect(pieceRoundTrip(tippedWall, part, piece, origin, UNIT_M).problem).toBeNull();
      }
    });
  });

  it('names a triangle that reaches into another piece', () => {
    const { part, piece, origin } = encodeAndDecodeOne(pieceSolid(stepped));
    const short = { ...piece, vertexCount: piece.vertexCount - 1 };
    part.lots[0].pieces = [short, { ...piece, firstVertex: piece.vertexCount - 1, vertexCount: 1 }];
    expect(pieceRoundTrip(pieceSolid(stepped), part, short, origin, UNIT_M).problem).toMatch(
      /triangles differ/
    );
  });

  it("counts a wall triangle rounded off its plane, and holds it to the artifact's gradients", () => {
    const { part, piece, origin } = encodeAndDecodeOne(offPlaneWall);
    expect(pieceRoundTrip(offPlaneWall, part, piece, origin, UNIT_M)).toEqual({
      problem: null,
      normalDiffers: 1,
      normalsDiffer: 0
    });
    // the gradient the old plan-area rule gave its top corner (none: 255) is a difference now
    const w = weldPiece(offPlaneWall, UNIT_M);
    const top = [...w.x.keys()].find((k) => w.x[k] === 1)!;
    part.vertices[top * MESH_VERTEX_BYTES + 11] = 255;
    expect(pieceRoundTrip(offPlaneWall, part, piece, origin, UNIT_M).problem).toMatch(
      /triangles differ/
    );
  });
});
