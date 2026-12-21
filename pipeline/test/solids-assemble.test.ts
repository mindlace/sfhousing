import { describe, expect, it } from 'vitest';
import { GRID_SIZE, gridTileOf, lngLatToGrid } from '../../src/lib/data/mesh-grid';
import {
  pieceSolid,
  prismsSolid,
  solidEdgeUse,
  solidTriangles,
  type GridBox,
  type SolidMesh
} from '../../src/lib/solids/piece';
import { ringArea } from '../../src/lib/solids/rings';
import { MeshWeldError } from '../../src/lib/solids/union-mesh';
import {
  assembleBuildings,
  assemblePieces,
  assemblePiecesCounting,
  cleanRing,
  fallbackOutlines,
  pieceCheck,
  repairCrossedPolygon,
  ringCrossesItself,
  signedVolume6,
  type Mesher,
  type RenderPieceRow
} from '../lib/solids/assemble.js';
import { createCutter } from '../lib/solids/cut';
import { simplifyPiece } from '../lib/solids/simplify.js';
import { flatBox, gable, rotated } from './fit-faces';
import { fitRowOf, lotOver, slantedStripRows, squareRows } from './fit-rows';
import { cube, roofTriangleIndex, withoutTriangle } from './solid-meshes';
import { SOLID_VERTEX_BYTES, solidFromBlobs, solidToBlobs } from '../lib/solids/blob.js';

type Pt = [number, number];

/** The grid step nearest (−122.4, 37.78): every shape below is offset from it. */
const [X0, Y0] = lngLatToGrid(-122.4, 37.78).map(Math.round);

const gridToLngLat = (gx: number, gy: number): Pt => [
  (gx / GRID_SIZE) * 360 - 180,
  (Math.atan(Math.sinh(Math.PI * (1 - (2 * gy) / GRID_SIZE))) * 180) / Math.PI
];

/** A rectangle in grid steps from (X0, Y0), as one polygon of one closed ring. */
const rect = (x0: number, y0: number, x1: number, y1: number): Pt[][] => [
  [
    [X0 + x0, Y0 + y0],
    [X0 + x1, Y0 + y0],
    [X0 + x1, Y0 + y1],
    [X0 + x0, Y0 + y1],
    [X0 + x0, Y0 + y0]
  ]
];

const toLngLat = (polygon: Pt[][]): Pt[][] =>
  polygon.map((ring) => ring.map(([x, y]) => gridToLngLat(x, y)));

/** k 0: a 100 × 60 base, 10 m; k 1: a step on its back corner, 10 to 21.5 m; k 2: a front strip. */
const SHAPES: Record<number, { polygon: Pt[][]; baseM: number; heightM: number }> = {
  0: { polygon: rect(0, 0, 100, 60), baseM: 0, heightM: 10 },
  1: { polygon: rect(0, 0, 60, 30), baseM: 10, heightM: 21.5 },
  2: { polygon: rect(0, 54, 100, 60), baseM: 10, heightM: 12 }
};

function row(
  bid: string,
  k: number,
  src: string,
  parcelId: string | null,
  over: Partial<RenderPieceRow> = {}
): RenderPieceRow {
  const shape = SHAPES[k];
  return {
    bid,
    k,
    src,
    parcelId,
    baseM: shape.baseM,
    heightM: shape.heightM,
    hs: 3,
    groundM: 12.5,
    groundMinM: 11.75,
    polygons: [toLngLat(shape.polygon)],
    ...over
  };
}

const lots = new Map<string, Pt[][][]>([
  ['L1', [rect(0, 0, 100, 60)]],
  ['L2', [rect(200, 0, 300, 60)]]
]);

const rows = [row('b1', 0, 'base', 'L1'), row('b1', 1, 'step', 'L1')];
const boxes: GridBox[] = [0, 1].map((k) => ({
  rings: SHAPES[k].polygon,
  baseM: SHAPES[k].baseM,
  heightM: SHAPES[k].heightM
}));

/** A closed mesh with its last triangle taken away. */
const openMesh: SolidMesh = (() => {
  const m = pieceSolid(boxes);
  return { ...m, indices: m.indices.slice(0, -3) };
})();
const halfCoverage = prismsSolid([{ rings: rect(0, 0, 50, 60), baseM: 0, heightM: 10 }]);
const oneVertexTwoStepsOut = prismsSolid([
  {
    rings: [
      [
        [X0, Y0],
        [X0 + 100, Y0],
        [X0 + 102, Y0 + 60],
        [X0, Y0 + 60]
      ]
    ],
    baseM: 0,
    heightM: 10
  }
]);
/** 2,800 copies of the two boxes' prisms: over the 65,536 triangle cap. */
const overCap = prismsSolid(Array.from({ length: 2800 }, () => boxes).flat());

const distinctBids = (rs: RenderPieceRow[]): string[] => [...new Set(rs.map((r) => r.bid))].sort();

describe('assemblePieces', () => {
  it('makes one piece a building and lot, its boxes in k order', () => {
    const [p] = assemblePieces([row('b1', 1, 'step', 'L1'), row('b1', 0, 'base', 'L1')], lots);
    expect(p).toMatchObject({
      bid: 'b1',
      parcelId: 'L1',
      ordinal: 0,
      method: 'prisms',
      fallback: null
    });
    expect(p.boxes.map((b) => b.k)).toEqual([0, 1]);
    expect(solidEdgeUse(p.mesh).open).toBe(0);
    expect(p.openEdges).toBe(0);
    expect(p.outsideVertices).toBe(0);
  });

  it("joins a building's remainders on no lot into ordinal 0", () => {
    const off = assemblePieces([row('b2', 0, 'base', null), row('b2', 2, 'front', null)], lots);
    expect(off.map((p) => [p.parcelId, p.ordinal])).toEqual([[null, 0]]);
    expect(off[0].boxes.map((b) => b.k)).toEqual([0, 2]);
  });

  it('marks a building with part boxes as parts', () => {
    expect(assemblePieces([row('b3', 0, 'part', 'L1')], lots)[0].method).toBe('parts');
    const mixed = assemblePieces([row('b3', 0, 'base', 'L1'), row('b3', 1, 'part', null)], lots);
    expect(mixed.map((p) => p.method)).toEqual(['parts', 'parts']);
  });

  it("falls back to the lot's prisms with the reason", () => {
    const open = assemblePieces(rows, lots, () => openMesh)[0];
    expect(open.fallback).toBe('open');
    expect(open.prismTriangles).toBe(solidTriangles(open.mesh));
    expect(open.mesh).toEqual(prismsSolid(boxes));
    expect(open.openEdges).toBe(0);
    expect(
      assemblePieces(rows, lots, () => {
        throw new MeshWeldError(9);
      })[0].fallback
    ).toBe('mesher');
    expect(assemblePieces(rows, lots, () => halfCoverage)[0].fallback).toBe('coverage');
    expect(assemblePieces(rows, lots, () => oneVertexTwoStepsOut)[0].fallback).toBe('outside');
    expect(assemblePieces(rows, lots, () => overCap)[0].fallback).toBe('triangles');
  });

  it('passes other errors from the mesher through', () => {
    expect(() =>
      assemblePieces(rows, lots, () => {
        throw new TypeError('bug');
      })
    ).toThrow(TypeError);
  });

  it('measures the vertices outside the lot on what the piece keeps', () => {
    const [p] = assemblePieces([row('b5', 0, 'base', 'L2')], lots);
    expect(p.fallback).toBe('outside');
    expect(p.outsideVertices).toBe(4);
  });

  it('draws a missing height at 6 m and a missing base at 0', () => {
    expect(
      assemblePieces([row('b4', 0, 'box', 'L1', { heightM: null, baseM: null })], lots)[0].boxes[0]
    ).toMatchObject({ heightM: 6, baseM: 0 });
  });

  it('gives each box its bbox centre and the piece its centre and z15 tile', () => {
    const [p] = assemblePieces(rows, lots);
    expect(p.boxes.map((b) => [b.cx - X0, b.cy - Y0])).toEqual([
      [50, 30],
      [30, 15]
    ]);
    expect([p.centreX - X0, p.centreY - Y0]).toEqual([50, 30]);
    expect([p.tileX, p.tileY]).toEqual(gridTileOf(p.centreX, p.centreY, 15));
    expect(p).toMatchObject({ hs: 3, groundM: 12.5, groundMinM: 11.75 });
  });

  it('keeps a box snapping shut in the list but out of the mesh', () => {
    const speck = row('b6', 2, 'box', 'L1', { polygons: [toLngLat(rect(10.1, 10.1, 10.3, 10.4))] });
    const [p] = assemblePieces([...rows.map((r) => ({ ...r, bid: 'b6' })), speck], lots);
    expect(p.boxes.map((b) => b.k)).toEqual([0, 1, 2]);
    expect(p.fallback).toBeNull();
    expect(p.mesh).toEqual(pieceSolid(boxes));
  });

  it('closes boxes whose corners snap together', () => {
    const near = row('b7', 2, 'box', null, {
      baseM: 0,
      heightM: 4,
      polygons: [toLngLat(rect(99.7, 0.2, 140, 60))]
    });
    const [p] = assemblePieces([row('b7', 0, 'base', null), near], lots);
    expect(p.mesh).toEqual(
      pieceSolid([
        { rings: rect(0, 0, 100, 60), baseM: 0, heightM: 10 },
        { rings: rect(100, 0, 140, 60), baseM: 0, heightM: 4 }
      ])
    );
    expect(p.fallback).toBeNull();
    expect(solidEdgeUse(p.mesh).open).toBe(0);
  });

  it('records a piece whose every box snaps shut as collapsed, and counts it', () => {
    const speck = row('b8', 0, 'box', 'L1', { polygons: [toLngLat(rect(5.1, 5.1, 5.3, 5.2))] });
    const { pieces, dropped } = assemblePiecesCounting([...rows, speck], lots);
    expect(pieces.map((p) => p.bid)).toEqual(['b1', 'b8']);
    expect(dropped).toBe(1);
    const [p] = assemblePieces([speck], lots);
    expect(p).toMatchObject({
      parcelId: 'L1',
      bid: 'b8',
      ordinal: 0,
      fallback: 'collapsed',
      openEdges: 0,
      outsideVertices: 0,
      prismTriangles: 0,
      prismTrianglesNoGround: 0
    });
    expect(p.mesh.x).toHaveLength(0);
    expect(p.mesh.indices).toHaveLength(0);
    expect(p.boxes.map((b) => [b.k, b.heightM, b.baseM])).toEqual([[0, 10, 0]]);
    // the centre and tile of the boxes' own bbox: the speck snaps to a point or a sliver
    expect(Math.abs(p.centreX - (X0 + 5))).toBeLessThanOrEqual(1);
    expect(Math.abs(p.centreY - (Y0 + 5))).toBeLessThanOrEqual(1);
    expect([p.tileX, p.tileY]).toEqual(gridTileOf(p.centreX, p.centreY, 15));
  });

  it("counts the piece's prisms with and without their ground floors", () => {
    const [p] = assemblePieces(rows, lots);
    // two boxes of 8 wall, 2 roof and 2 floor triangles; only k 0's floor is on the ground
    expect(p.prismTriangles).toBe(24);
    expect(p.prismTrianglesNoGround).toBe(22);
  });

  it('counts pieces whose parcel id names no lot', () => {
    const { pieces, lotMissing, dropped } = assemblePiecesCounting(
      [...rows, row('b9', 0, 'base', 'L404'), row('b10', 0, 'base', null)],
      lots
    );
    expect(lotMissing).toBe(1);
    expect(dropped).toBe(0);
    expect(pieces.find((p) => p.bid === 'b9')).toMatchObject({ parcelId: 'L404', fallback: null });
  });

  it('orders pieces by parcel id (no lot last), bid and ordinal', () => {
    const out = assemblePieces(
      [
        row('b9', 0, 'base', null),
        row('b2', 0, 'base', 'L1'),
        row('b1', 0, 'base', null),
        row('b9', 0, 'base', 'L1'),
        row('b1', 0, 'base', 'L0')
      ],
      lots
    );
    expect(out.map((p) => [p.parcelId, p.bid])).toEqual([
      ['L0', 'b1'],
      ['L1', 'b2'],
      ['L1', 'b9'],
      [null, 'b1'],
      [null, 'b9']
    ]);
  });

  it('round-trips a solid through its blobs', () => {
    const m = assemblePieces(rows, lots)[0].mesh;
    const b = solidToBlobs(m);
    expect(b.vertices.length).toBe(m.x.length * SOLID_VERTEX_BYTES);
    expect(b.indices.length).toBe(m.indices.length * 4);
    expect(solidFromBlobs(b.vertices, b.indices)).toEqual(m);
  });

  it('refuses blobs that are not whole vertices or indices', () => {
    expect(() => solidFromBlobs(new Uint8Array(13), new Uint8Array(0))).toThrow();
    expect(() => solidFromBlobs(new Uint8Array(14), new Uint8Array(3))).toThrow();
  });

  it('refuses an index past the vertex count', () => {
    // one whole vertex (14 bytes) and one index naming vertex 1
    const index = new Uint8Array(4);
    new DataView(index.buffer).setUint32(0, 1, true);
    expect(() => solidFromBlobs(new Uint8Array(14), index)).toThrow('index 1 past 1 vertices');
    new DataView(index.buffer).setUint32(0, 0, true);
    expect(solidFromBlobs(new Uint8Array(14), index).indices).toEqual(new Uint32Array([0]));
  });

  it('a sliver whose box snaps shut has no region to cut and falls back with cut', async () => {
    // a lot line 0.4 steps inside the gable's west wall: a 0.38 m² piece that rounds to nothing
    const rows = [...squareRows('b', 0.048, 8), ...squareRows('b', 9.952, 8, [0.048, 0])];
    const { pieces } = assemblePiecesCounting(
      rows,
      lotOver(rows),
      undefined,
      2,
      new Map([['b', fitRowOf('b', gable())]]),
      await createCutter()
    );
    expect(['open', 'coverage', 'outside', 'cut']).toContain(pieces[0].fitFallback);
    expect(pieces[1].fitFallback).toBeNull();
  });

  it('a thin cut piece that snaps inside out draws stage 1 and counts under cut', async () => {
    // a strip a few centimetres wide along a wall at 5.6°: its long walls' corners round past
    // each other, so its snapped cut is closed but wound inward (negative volume)
    const rows = slantedStripRows(5.6, 0.02, 0.07, 0.03);
    const { pieces, counts } = assemblePiecesCounting(
      rows,
      lotOver(rows),
      undefined,
      2,
      new Map([['b', fitRowOf('b', rotated(flatBox(10, 8, 6), 5.6))]]),
      await createCutter()
    );
    const strip = pieces.find((p) => p.parcelId === 'A')!;
    expect(strip).toMatchObject({ method: 'fitted', fitFallback: 'cut', fallback: null });
    expect(solidTriangles(strip.mesh)).toBe(strip.stage1Triangles);
    expect(signedVolume6(strip.mesh)).toBeGreaterThan(0);
    expect(counts.fitFallbacks.cut).toBe(1);
    expect(pieces.find((p) => p.parcelId === 'B')!.fitFallback).toBeNull();
  });

  it('gives the same bytes twice', async () => {
    const rows = [...squareRows('b', 5, 8), ...squareRows('b', 5, 8, [5, 0])];
    const run = async () =>
      assemblePiecesCounting(
        rows,
        lotOver(rows),
        undefined,
        2,
        new Map([['b', fitRowOf('b', gable())]]),
        await createCutter()
      ).pieces.map((p) => p.mesh);
    expect(await run()).toEqual(await run());
  });
});

describe('pieceCheck', () => {
  it('passes a closed piece that covers its boxes inside its lot', () => {
    expect(pieceCheck(pieceSolid(boxes), boxes, lots.get('L1')!)).toBeNull();
  });

  it('skips the lot check with no lot', () => {
    expect(pieceCheck(oneVertexTwoStepsOut, boxes, null)).toBeNull();
  });

  it('allows a vertex one step outside', () => {
    const oneOut = prismsSolid([{ rings: rect(0, 0, 101, 60), baseM: 0, heightM: 10 }]);
    expect(pieceCheck(oneOut, boxes, lots.get('L1')!)).toBeNull();
  });
});

describe('assembleBuildings', () => {
  it('audits every building', () => {
    const all = [...rows, row('b2', 0, 'base', null), row('b3', 0, 'part', 'L1')];
    const pieces = assemblePieces(all, lots);
    expect(assembleBuildings(all, pieces).map((b) => b.bid)).toEqual(distinctBids(all));
  });

  it('meshes the building whole and sums its pieces', () => {
    const split = [
      row('b1', 0, 'base', 'L1', { polygons: [toLngLat(rect(0, 0, 50, 60))] }),
      row('b1', 0, 'base', null, { polygons: [toLngLat(rect(50, 0, 100, 60))] }),
      row('b1', 1, 'step', 'L1')
    ];
    const pieces = assemblePieces(split, lots, () => openMesh);
    const [b] = assembleBuildings(split, pieces);
    expect(b).toMatchObject({ bid: 'b1', method: 'prisms', pieces: 2, piecesFallback: 2 });
    expect(b.pieceTriangles).toBe(pieces.reduce((s, p) => s + solidTriangles(p.mesh), 0));
    expect(b.prismTriangles).toBe(pieces.reduce((s, p) => s + p.prismTriangles, 0));
    expect(b.triangles).toBe(solidTriangles(b.mesh));
    expect(solidEdgeUse(b.mesh).open).toBe(0);
  });

  it('lists a building whose every piece collapsed', () => {
    const speck = row('b8', 0, 'box', 'L1', { polygons: [toLngLat(rect(5.1, 5.1, 5.3, 5.2))] });
    const [b] = assembleBuildings([speck], assemblePieces([speck], lots));
    expect(b).toMatchObject({ bid: 'b8', pieces: 1, piecesFallback: 1, triangles: 0 });
  });
});

/** Shoelace area of a ring of grid steps (no closing repeat); CCW positive with y up. */
const shoelace = (ring: Pt[]): number =>
  ring.reduce((s, [x, y], i) => {
    const [nx, ny] = ring[(i + 1) % ring.length];
    return s + x * ny - nx * y;
  }, 0) / 2;

/** A corner where the ring turns straight back on itself (cyclic, the closing edge too). */
const hasFoldBack = (ring: Pt[]): boolean =>
  ring.some((b, i) => {
    const a = ring[(i + ring.length - 1) % ring.length];
    const c = ring[(i + 1) % ring.length];
    const [ux, uy, vx, vy] = [b[0] - a[0], b[1] - a[1], c[0] - b[0], c[1] - b[1]];
    return ux * vy - uy * vx === 0 && ux * vx + uy * vy < 0;
  });

/** The live ring that hung clipper's union (local grid steps): a 2 × 1 rectangle and a spike. */
const FOLDED: Pt[] = [
  [76, 6],
  [76, 7],
  [75, 7],
  [74, 7],
  [74, 6],
  [73, 6],
  [72, 6]
];

describe('cleanRing', () => {
  it('takes the spike off the ring that hung clipper, keeping straight-through corners', () => {
    const cleaned = cleanRing(FOLDED);
    expect(cleaned).toEqual([
      [76, 6],
      [76, 7],
      [75, 7],
      [74, 7],
      [74, 6]
    ]);
    expect(shoelace(cleaned)).toBe(shoelace(FOLDED));
    expect(hasFoldBack(cleaned)).toBe(false);
  });

  it('takes a spike off the closing edge', () => {
    const ring: Pt[] = [
      [5, 0],
      [0, 0],
      [0, 3],
      [4, 3],
      [4, 0],
      [8, 0]
    ];
    expect(cleanRing(ring)).toEqual([
      [0, 0],
      [0, 3],
      [4, 3],
      [4, 0]
    ]);
  });

  it('takes off a spike on a spike', () => {
    const ring: Pt[] = [
      [0, 0],
      [4, 0],
      [4, 4],
      [4, 7],
      [3, 7],
      [5, 7],
      [4, 7],
      [4, 9],
      [4, 4],
      [0, 4]
    ];
    expect(cleanRing(ring)).toEqual([
      [0, 0],
      [4, 0],
      [4, 4],
      [0, 4]
    ]);
  });

  it('takes a spike off a hole as off an outer', () => {
    const hole: Pt[] = [
      [2, 2],
      [2, 4],
      [2, 6],
      [2, 4],
      [4, 4],
      [4, 2]
    ];
    expect(cleanRing(hole)).toEqual([
      [2, 2],
      [2, 4],
      [4, 4],
      [4, 2]
    ]);
  });

  it('leaves under three corners of a ring that is only a spike', () => {
    expect(
      cleanRing([
        [0, 0],
        [5, 0],
        [9, 0],
        [5, 0]
      ]).length
    ).toBeLessThan(3);
  });

  it('leaves a clean ring as it is', () => {
    const ring: Pt[] = [
      [0, 0],
      [10, 0],
      [10, 5],
      [5, 5],
      [5, 8],
      [0, 8]
    ];
    expect(cleanRing(ring)).toEqual(ring);
  });

  it('leaves no fold-back and the same area on seeded random rings with spikes put in', () => {
    let seed = 20261219;
    const next = (n: number): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    for (let t = 0; t < 300; t++) {
      // a star-shaped ring: corners at rising angles, integer radii
      const n = 3 + next(10);
      const ring: Pt[] = [];
      for (let i = 0; i < n; i++) {
        const angle = (2 * Math.PI * (i + next(100) / 200)) / n;
        const radius = 20 + next(60);
        ring.push([Math.round(radius * Math.cos(angle)), Math.round(radius * Math.sin(angle))]);
      }
      const area = shoelace(ring);
      const spiked: Pt[] = [];
      for (const p of ring) {
        spiked.push(p);
        if (next(3) === 0) {
          // out and straight back along an integer direction, sometimes two deep
          const [dx, dy] = [next(7) - 3, next(7) - 3];
          if (dx === 0 && dy === 0) continue;
          const len = 1 + next(4);
          spiked.push([p[0] + dx * len, p[1] + dy * len]);
          if (next(2) === 0) spiked.push([p[0] + dx * (len + 2), p[1] + dy * (len + 2)]);
          spiked.push([p[0] + dx * len, p[1] + dy * len], p);
        }
      }
      const cleaned = cleanRing(spiked);
      expect(hasFoldBack(cleaned), JSON.stringify(spiked)).toBe(false);
      expect(shoelace(cleaned), JSON.stringify(spiked)).toBe(area);
    }
  });
});

describe('a box with a fold-back', () => {
  it('assembles from the cleaned ring, passes every check and counts the ring cleaned', () => {
    const folded = [...FOLDED, FOLDED[0]].map(([x, y]): Pt => [X0 + x, Y0 + y]);
    const spiky = row('b9', 0, 'base', null, {
      polygons: [toLngLat(rect(0, 0, 40, 30)), toLngLat([folded])]
    });
    const { pieces, ringsCleaned } = assemblePiecesCounting([spiky], lots);
    expect(ringsCleaned).toBe(1);
    expect(pieces).toHaveLength(1);
    expect(pieces[0].fallback).toBeNull();
    expect(solidEdgeUse(pieces[0].mesh).open).toBe(0);
  });

  it('counts no ring that snaps to under three corners, and keeps its corners in the box centre', () => {
    // two corners there and back: dropped as before, not a cleaned ring
    const sliver: Pt[] = [
      [X0 + 10, Y0 + 5],
      [X0 + 10, Y0 + 5],
      [X0 + 60, Y0 + 9],
      [X0 + 10, Y0 + 5]
    ];
    const speck = row('b10', 0, 'base', null, {
      polygons: [toLngLat(rect(0, 0, 40, 30)), toLngLat([sliver])]
    });
    const { pieces, ringsCleaned } = assemblePiecesCounting([speck], lots);
    expect(ringsCleaned).toBe(0);
    expect(pieces[0].boxes[0]).toMatchObject({ cx: X0 + 30, cy: Y0 + 15 });
  });
});

/** A bow-tie: its two lobes meet where its second and fourth edges cross, at (5, 5). */
const BOW_TIE: Pt[] = [
  [0, 0],
  [10, 10],
  [10, 0],
  [0, 10]
];

/** Ring operations that fail the test when called: the polygon library is not reached. */
const UNREACHED = {
  region: (): never => {
    throw new Error('the polygon library was called');
  },
  polygons: (): never => {
    throw new Error('the polygon library was called');
  }
};

describe('crossed rings', () => {
  it('finds a crossing with whole numbers, and none in a clean ring or at a shared corner', () => {
    expect(ringCrossesItself(BOW_TIE)).toBe(true);
    expect(ringCrossesItself(FOLDED.slice(0, 5))).toBe(false);
    // a figure eight whose loops touch at one corner does not cross
    expect(
      ringCrossesItself([
        [0, 0],
        [5, 5],
        [10, 0],
        [10, 10],
        [5, 5],
        [0, 10]
      ])
    ).toBe(false);
  });

  it('repairs a bow-tie into simple rings with its even-odd area', () => {
    const repaired = repairCrossedPolygon([BOW_TIE]);
    expect(repaired).toHaveLength(2);
    for (const polygon of repaired) {
      expect(polygon).toHaveLength(1);
      expect(ringCrossesItself(polygon[0])).toBe(false);
    }
    const area = repaired.reduce((sum, [outer]) => sum + Math.abs(shoelace(outer)), 0);
    expect(area).toBe(50);
  });

  it('leaves a polygon with no crossing ring as it is, never calling the polygon library', () => {
    const clean = [cleanRing(FOLDED)];
    expect(repairCrossedPolygon(clean, UNREACHED)).toEqual([clean]);
    expect(repairCrossedPolygon(clean, UNREACHED)[0]).toBe(clean);
  });

  it('assembles a box with a bow-tie ring into a closed piece and counts the ring repaired', () => {
    const tie = [...BOW_TIE, BOW_TIE[0]].map(([x, y]): Pt => [X0 + 4 * x, Y0 + 4 * y]);
    const crossed = row('b11', 0, 'base', null, { polygons: [toLngLat([tie])] });
    const { pieces, ringsRepaired } = assemblePiecesCounting([crossed], lots);
    expect(ringsRepaired).toBe(1);
    expect(pieces).toHaveLength(1);
    expect(pieces[0].fallback).toBeNull();
    expect(solidEdgeUse(pieces[0].mesh).open).toBe(0);
  });

  it('keeps a crossed sliver with nothing left at whole steps as it was, counted as kept', () => {
    // from building 024a69b6 on lot 1797027: a sliver a step or so wide whose lobes round away
    const sliver: Pt[] = [
      [147, 0],
      [97, 3],
      [76, 4],
      [32, 6],
      [0, 8]
    ];
    expect(ringCrossesItself(sliver)).toBe(true);
    expect(repairCrossedPolygon([sliver])).toEqual([]);
    const ring = [...sliver, sliver[0]].map(([x, y]): Pt => [X0 + x, Y0 + y]);
    const thin = row('b12', 0, 'base', null, { polygons: [toLngLat([ring])] });
    const { pieces, ringsRepaired, crossedKept, dropped } = assemblePiecesCounting([thin], lots);
    expect(ringsRepaired).toBe(0);
    expect(crossedKept).toBe(1);
    expect(dropped).toBe(0);
    expect(pieces[0].fallback).not.toBe('collapsed');
  });

  it('repairs a thin ring whose lobes clipper turns round at whole steps', () => {
    // from building 3d373a18: made at whole steps, one lobe came back as a hole in no polygon
    const thin: Pt[] = [
      [0, 0],
      [6, 40],
      [9, 52],
      [10, 63],
      [16, 100],
      [22, 136],
      [4, 24]
    ];
    const repaired = repairCrossedPolygon([thin]);
    expect(repaired.length).toBeGreaterThan(0);
    for (const polygon of repaired) {
      expect(ringArea(polygon[0])).toBeGreaterThan(0);
      for (const ring of polygon) expect(ringCrossesItself(ring)).toBe(false);
    }
  });

  it('gives no repair for a region with a hole no polygon holds, and passes other errors', () => {
    const unplaced = {
      region: (rings: Pt[][]) => rings,
      polygons: (): never => {
        throw new Error('no polygon holds the hole at 1, 2');
      }
    };
    expect(repairCrossedPolygon([BOW_TIE], unplaced)).toEqual([]);
    const broken = {
      region: (rings: Pt[][]) => rings,
      polygons: (): never => {
        throw new Error('something else');
      }
    };
    expect(() => repairCrossedPolygon([BOW_TIE], broken)).toThrow('something else');
  });

  it('puts a repaired corner within a step of where the edges cross, on the grid', () => {
    // from building 03402c44 on lot 5531001: the edges cross at about (0.97, 94.97)
    const tie: Pt[] = [
      [16, 1],
      [0, 101],
      [0, 102],
      [14, 0]
    ];
    const repaired = repairCrossedPolygon([tie]);
    const corners = repaired.flat(2);
    expect(corners.every(([x, y]) => Number.isInteger(x) && Number.isInteger(y))).toBe(true);
    const nearest = Math.min(...corners.map(([x, y]) => Math.hypot(x - 0.965, y - 94.97)));
    expect(nearest).toBeLessThanOrEqual(Math.SQRT1_2);
    for (const polygon of repaired)
      for (const ring of polygon) expect(ringCrossesItself(ring)).toBe(false);
  });

  it('gives no repair when a rounded ring crosses itself again', () => {
    // the region at hundredths is simple; rounded to whole steps it is the bow-tie again
    const rounded = {
      region: (rings: Pt[][]) => rings,
      polygons: (): Pt[][][] => [
        [
          [
            [0, 0],
            [10.2, 9.8],
            [9.9, 0.3],
            [0.4, 20.1]
          ]
        ]
      ]
    };
    expect(repairCrossedPolygon([BOW_TIE], rounded)).toEqual([]);
  });

  it('measures only the hole the repair added, not one the polygon had', () => {
    // the looped ring of building 4bccf53b, with a 6 × 4 courtyard it already had
    const looped: Pt[] = [
      [21, 0],
      [31, 0],
      [31, 3],
      [20, 5],
      [20, 7],
      [22, 7],
      [22, 4],
      [26, 4],
      [26, 7],
      [26, 9],
      [26, 10],
      [2, 14],
      [0, 3]
    ];
    const court: Pt[] = [
      [6, 6],
      [12, 6],
      [12, 10],
      [6, 10]
    ];
    const close = (ring: Pt[]): Pt[] => [...ring, ring[0]].map(([x, y]): Pt => [X0 + x, Y0 + y]);
    const holed = row('b15', 0, 'base', 'L1', {
      polygons: [toLngLat([close(looped), close(court)])]
    });
    const counted = assemblePiecesCounting([holed], lots);
    expect(counted.repairedHoled).toEqual([{ bid: 'b15', parcelId: 'L1', holeArea: 4 }]);
  });

  it('counts no added hole when the repair re-cuts a courtyard the polygon had', () => {
    // a 100 × 75 courtyard whose own ring crosses at one corner: the repair gives it back with
    // other corners (about 7,425 square steps and a 2 square step lobe), no hole area added
    const outer: Pt[] = [
      [0, 0],
      [200, 0],
      [200, 200],
      [0, 200]
    ];
    const court: Pt[] = (
      [
        [50, 50],
        [150, 50],
        [150, 125],
        [50, 125],
        [52, 48]
      ] as Pt[]
    ).reverse();
    const close = (ring: Pt[]): Pt[] => [...ring, ring[0]].map(([x, y]): Pt => [X0 + x, Y0 + y]);
    const recut = row('b17', 0, 'base', 'L1', {
      polygons: [toLngLat([close(outer), close(court)])]
    });
    const counted = assemblePiecesCounting([recut], lots);
    expect(counted.ringsRepaired).toBe(1);
    expect(counted.repairedHoled).toEqual([]);
  });

  it('counts no added hole when the repair keeps the hole the polygon had', () => {
    // a bow-tie whose right lobe holds a 4 × 4 hole: two polygons, the hole as it was
    const tie: Pt[] = [
      [0, 0],
      [40, 40],
      [40, 0],
      [0, 40]
    ];
    const hole: Pt[] = [
      [30, 18],
      [34, 18],
      [34, 22],
      [30, 22]
    ];
    const close = (ring: Pt[]): Pt[] => [...ring, ring[0]].map(([x, y]): Pt => [X0 + x, Y0 + y]);
    const crossed = row('b16', 0, 'base', 'L1', {
      polygons: [toLngLat([close(tie), close(hole)])]
    });
    const counted = assemblePiecesCounting([crossed], lots);
    expect(counted.ringsRepaired).toBe(1);
    expect(counted.repairedHoled).toEqual([]);
  });

  it('counts a repair that leaves a polygon with a hole, and names it', () => {
    // from building 4bccf53b on lot 0217023: the ring loops over itself round a 2 × 2 hole
    const looped: Pt[] = [
      [21, 0],
      [31, 0],
      [31, 3],
      [20, 5],
      [20, 7],
      [22, 7],
      [22, 4],
      [26, 4],
      [26, 7],
      [26, 9],
      [26, 10],
      [2, 14],
      [0, 3]
    ];
    const repaired = repairCrossedPolygon([looped]);
    expect(repaired).toHaveLength(1);
    expect(repaired[0]).toHaveLength(2);
    expect(Math.abs(ringArea(repaired[0][1]))).toBe(4);
    const ring = [...looped, looped[0]].map(([x, y]): Pt => [X0 + x, Y0 + y]);
    const holed = row('b13', 0, 'base', 'L1', { polygons: [toLngLat([ring])] });
    const plain = row('b14', 0, 'base', 'L1');
    const counted = assemblePiecesCounting([holed, plain], lots);
    expect(counted.ringsRepaired).toBe(1);
    expect(counted.repairedHoled).toEqual([{ bid: 'b13', parcelId: 'L1', holeArea: 4 }]);
  });
});

/**
 * A 30-tread staircase of 2-step treads from (40, 0) to (100, 60), closed by (0, 60) and (0, 0):
 * its straight edge takes the treads' 60 square steps off 4,260.
 */
const STAIRS: Pt[] = [
  [40, 0],
  ...Array.from({ length: 30 }, (_, i): Pt[] => [
    [40 + 2 * i + 2, 2 * i],
    [40 + 2 * i + 2, 2 * i + 2]
  ]).flat(),
  [0, 60],
  [0, 0]
];

describe('simplified outlines', () => {
  const stairsRow = (): RenderPieceRow =>
    row('b20', 0, 'base', 'L1', {
      polygons: [toLngLat([[...STAIRS, STAIRS[0]].map(([x, y]): Pt => [X0 + x, Y0 + y])])]
    });
  const corners = (boxes: readonly GridBox[]): number =>
    boxes.reduce((s, b) => s + b.rings.reduce((t, r) => t + r.length, 0), 0);

  it('meshes the simplified boxes, keeps the box keys and heights, and counts', () => {
    const seen: number[] = [];
    const spy = (boxes: readonly GridBox[]): SolidMesh => {
      seen.push(corners(boxes));
      return pieceSolid(boxes);
    };
    const counted = assemblePiecesCounting([stairsRow()], lots, spy);
    expect(seen).toEqual([4]);
    expect(counted).toMatchObject({
      ringsSimplified: 1,
      cornersBefore: STAIRS.length,
      cornersAfter: 4,
      simplifyKept: 0
    });
    const [p] = counted.pieces;
    expect(p.fallback).toBeNull();
    expect(p.boxes).toEqual([expect.objectContaining({ k: 0, heightM: 10, baseM: 0 })]);
  });

  it('meshes the boxes as they are at 0 steps', () => {
    const seen: number[] = [];
    const spy = (boxes: readonly GridBox[]): SolidMesh => {
      seen.push(corners(boxes));
      return pieceSolid(boxes);
    };
    const counted = assemblePiecesCounting([stairsRow()], lots, spy, 0);
    expect(seen).toEqual([STAIRS.length]);
    expect(counted).toMatchObject({ ringsSimplified: 0, cornersAfter: STAIRS.length });
  });

  const original = (): GridBox => ({
    rings: [STAIRS.map(([x, y]): Pt => [X0 + x, Y0 + y])],
    baseM: 0,
    heightM: 10
  });
  /** The full rung's outlines of the stairs, as the ladder made them. */
  const fullRung = () =>
    simplifyPiece([original()], { steps: 2, lot: lots.get('L1')!, insideSteps: 1 }).boxes;
  /** The mesh's distinct plan corners. */
  const planCorners = (m: SolidMesh): Set<string> =>
    new Set(Array.from(m.x, (x, v) => `${x},${m.y[v]}`));

  it("draws an open piece's prisms from the full rung's outlines: one straight wall", () => {
    const counted = assemblePiecesCounting([stairsRow()], lots, () => openMesh);
    const [p] = counted.pieces;
    expect(p.fallback).toBe('open');
    expect(corners(fullRung())).toBe(4);
    expect(sameMesh(p.mesh, prismsSolid(fullRung()))).toBe(true);
    // the 61-corner staircase is one wall: four corners in plan, closed, as the box's own were
    expect(planCorners(p.mesh).size).toBe(4);
    expect(solidEdgeUse(p.mesh).open).toBe(0);
    expect(counted.fallbackSimplified).toBe(1);
    // the keys, heights and bases, and today's prism count, are the boxes' own
    expect(p.boxes).toEqual([expect.objectContaining({ k: 0, heightM: 10, baseM: 0 })]);
    expect(p.prismTriangles).toBe(solidTriangles(prismsSolid([original()])));
    // every corner drawn is a corner of the boxes, so none is farther out of the lot
    const own = planCorners(prismsSolid([original()]));
    expect([...planCorners(p.mesh)].every((c) => own.has(c))).toBe(true);
    expect(p.outsideVertices).toBe(0);
  });

  it('draws a mesher, outside or triangles fallback from the full rung too', () => {
    const throwing = (): never => {
      throw new MeshWeldError(1);
    };
    const [p] = assemblePieces([stairsRow()], lots, throwing);
    expect(p.fallback).toBe('mesher');
    expect(sameMesh(p.mesh, prismsSolid(fullRung()))).toBe(true);
    const [over] = assemblePieces([stairsRow()], lots, () => overCap);
    expect(over.fallback).toBe('triangles');
    expect(sameMesh(over.mesh, prismsSolid(fullRung()))).toBe(true);
    const [out] = assemblePieces([stairsRow()], lots, () => oneVertexTwoStepsOut);
    expect(out.fallback).toBe('outside');
    expect(sameMesh(out.mesh, prismsSolid(fullRung()))).toBe(true);
  });

  it("keeps a coverage fallback on the boxes' own prisms, as before", () => {
    const counted = assemblePiecesCounting([stairsRow()], lots, () => halfCoverage);
    const [p] = counted.pieces;
    expect(p.fallback).toBe('coverage');
    expect(sameMesh(p.mesh, prismsSolid([original()]))).toBe(true);
    expect(counted.fallbackSimplified).toBe(0);
  });

  it("keeps the boxes' own prisms after the ladder went down for coverage", () => {
    const meshes = [halfCoverage, openMesh, openMesh];
    let call = 0;
    const counted = assemblePiecesCounting([stairsRow()], lots, () => meshes[call++]);
    const [p] = counted.pieces;
    expect(call).toBe(3);
    expect(p.fallback).toBe('open');
    expect(sameMesh(p.mesh, prismsSolid([original()]))).toBe(true);
    expect(counted.fallbackSimplified).toBe(0);
  });

  it('keeps a box whose simplified ring is degenerate, or whose rings differ in number', () => {
    const own = original();
    const square: Pt[] = [
      [X0, Y0],
      [X0 + 10, Y0],
      [X0 + 10, Y0 + 10],
      [X0, Y0 + 10]
    ];
    const line: Pt[] = [
      [X0, Y0],
      [X0 + 10, Y0],
      [X0 + 20, Y0]
    ];
    expect(fallbackOutlines([own], [{ ...own, rings: [square] }])[0].rings).toEqual([square]);
    expect(fallbackOutlines([own], [{ ...own, rings: [square.slice(0, 2)] }])[0]).toBe(own);
    expect(fallbackOutlines([own], [{ ...own, rings: [line] }])[0]).toBe(own);
    expect(fallbackOutlines([own], [{ ...own, rings: [square, square] }])[0]).toBe(own);
  });

  it("keeps the boxes' own prisms when simplification changed no ring", () => {
    const counted = assemblePiecesCounting([row('b1', 0, 'base', 'L1')], lots, () => openMesh);
    expect(counted.pieces[0].fallback).toBe('open');
    expect(counted.pieces[0].mesh).toEqual(prismsSolid([boxes[0]]));
    expect(counted.fallbackSimplified).toBe(0);
  });
});

/** A ring from (x0, y0): a staircase of `treads` treads `tread` steps long, then (0, y1), (0, 0). */
function stairRing(x0: number, treads: number, tread: number): Pt[] {
  const ring: Pt[] = [[x0, 0]];
  for (let i = 0; i < treads; i++)
    ring.push([x0 + (i + 1) * tread, i * tread], [x0 + (i + 1) * tread, (i + 1) * tread]);
  ring.push([0, treads * tread]);
  if (x0 > 0) ring.push([0, 0]);
  return ring;
}

const ringRow = (bid: string, ring: Pt[]): RenderPieceRow =>
  row(bid, 0, 'base', 'L1', {
    polygons: [toLngLat([[...ring, ring[0]].map(([x, y]): Pt => [X0 + x, Y0 + y])])]
  });

const sameMesh = (a: SolidMesh, b: SolidMesh): boolean =>
  (['x', 'y', 'zDm', 'normals', 'gradient', 'indices'] as const).every(
    (k) => a[k].length === b[k].length && a[k].every((v, i) => v === b[k][i])
  );

describe('the coverage ladder', () => {
  it('meshes at one step a piece that loses too much at the full steps', () => {
    // 30 two-step treads: the straight edge takes 60 of 1,860 square steps; at 1 step none go
    const ring = stairRing(0, 30, 2);
    const counted = assemblePiecesCounting([ringRow('b30', ring)], lots);
    const [p] = counted.pieces;
    expect(p.fallback).toBeNull();
    expect(counted.rungs).toEqual({ full: 0, one: 1, none: 0 });
    expect(solidEdgeUse(p.mesh).open).toBe(0);
    const grid: GridBox = {
      rings: [ring.map(([x, y]): Pt => [X0 + x, Y0 + y])],
      baseM: 0,
      heightM: 10
    };
    expect(pieceCheck(p.mesh, [grid], null)).toBeNull();
  });

  it('meshes unsimplified a piece that loses too much at one step too', () => {
    // 20 one-step treads: their straight edge takes 10 of 210 square steps at 2 steps and at 1
    const r = ringRow('b31', stairRing(0, 20, 1));
    const counted = assemblePiecesCounting([r], lots);
    expect(counted.pieces[0].fallback).toBeNull();
    expect(counted.rungs).toEqual({ full: 0, one: 0, none: 1 });
    const [plain] = assemblePieces([r], lots, pieceSolid, 0);
    expect(sameMesh(counted.pieces[0].mesh, plain.mesh)).toBe(true);
  });

  it('falls back to the prisms for coverage when every rung fails it', () => {
    const calls: number[] = [];
    const short = (boxes: readonly GridBox[]): SolidMesh => {
      calls.push(boxes.length);
      return halfCoverage;
    };
    const counted = assemblePiecesCounting([row('b1', 0, 'base', 'L1')], lots, short);
    expect(calls).toHaveLength(3);
    expect(counted.pieces[0].fallback).toBe('coverage');
    expect(counted.rungs).toEqual({ full: 0, one: 0, none: 0 });
    expect(solidTriangles(counted.pieces[0].mesh)).toBe(counted.pieces[0].prismTriangles);
  });

  it('goes on past a rung that fails another way, and gives the last reason', () => {
    const meshes = [halfCoverage, openMesh, openMesh];
    let call = 0;
    const counted = assemblePiecesCounting(
      [row('b1', 0, 'base', 'L1')],
      lots,
      () => meshes[call++]
    );
    expect(call).toBe(3);
    expect(counted.pieces[0].fallback).toBe('open');
  });

  it('starts no ladder for another reason at the full steps', () => {
    let call = 0;
    const [p] = assemblePieces([row('b1', 0, 'base', 'L1')], lots, () => {
      call++;
      return openMesh;
    });
    expect(call).toBe(1);
    expect(p.fallback).toBe('open');
  });

  it('runs one step, then none, at simplifySteps 1, and no ladder at 0', () => {
    for (const [steps, calls] of [
      [1, 2],
      [0, 1]
    ]) {
      let call = 0;
      assemblePiecesCounting(
        [row('b1', 0, 'base', 'L1')],
        lots,
        () => (call++, halfCoverage),
        steps
      );
      expect(call).toBe(calls);
    }
  });

  it('leaves a piece that passes at the full steps as it was', () => {
    let call = 0;
    const counted = assemblePiecesCounting([ringRow('b32', STAIRS)], lots, (boxes) => {
      call++;
      return pieceSolid(boxes);
    });
    expect(call).toBe(1);
    expect(counted.rungs).toEqual({ full: 1, one: 0, none: 0 });
    const grid: GridBox[] = [
      { rings: [STAIRS.map(([x, y]): Pt => [X0 + x, Y0 + y])], baseM: 0, heightM: 10 }
    ];
    const simple = simplifyPiece(grid, { steps: 2, lot: null, insideSteps: 1 });
    expect(sameMesh(counted.pieces[0].mesh, pieceSolid(simple.boxes))).toBe(true);
  });

  it('fills a small hole and keeps the mesh', () => {
    // one 10 × 10 step box at the grid's origin, where `cube` stands, on no lot
    const oneSquare = [
      row('b40', 0, 'base', null, { polygons: [toLngLat(rect(-X0, -Y0, 10 - X0, 10 - Y0))] })
    ];
    const holedMesher: Mesher = () => withoutTriangle(cube(), roofTriangleIndex(cube()));
    const r = assemblePiecesCounting(oneSquare, lots, holedMesher, 2);
    expect(r.pieces[0].fallback).toBeNull();
    expect(solidEdgeUse(r.pieces[0].mesh!).open).toBe(0);
    expect(r.holeFilled).toBe(1);
  });

  it("reads the fill's area limit in metres at the boxes' tile row", () => {
    // a roof triangle of a `side`-step square cube is side² / 2 steps²: about 0.118 m a step at
    // (X0, Y0), so 0.7 m² at 10 steps and 2.8 m² at 20 (over holeFillMaxAreaM2, 1 m²); 0.013 m a
    // step on the grid's top row, so 0.03 m² at 20
    const holed =
      (side: number): Mesher =>
      () =>
        withoutTriangle(cube(side), roofTriangleIndex(cube(side)));
    const filled = (side: number, x0: number, y0: number): number => {
      const square = [
        row('b41', 0, 'base', null, { polygons: [toLngLat(rect(x0, y0, x0 + side, y0 + side))] })
      ];
      return assemblePiecesCounting(square, lots, holed(side), 2).holeFilled;
    };
    expect(filled(10, 0, 0)).toBe(1);
    expect(filled(20, 0, 0)).toBe(0);
    expect(filled(20, -X0, -Y0)).toBe(1);
  });

  it('counts the corners of the rings meshed', () => {
    const ring = stairRing(0, 20, 1);
    const counted = assemblePiecesCounting([ringRow('b31', ring)], lots);
    expect(counted.cornersAfter).toBe(ring.length);
  });
});
