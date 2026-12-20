import { describe, expect, it } from 'vitest';
import { GRID_SIZE, gridTileOf, lngLatToGrid } from '../../src/lib/data/mesh-tile';
import {
  pieceSolid,
  prismsSolid,
  solidEdgeUse,
  solidTriangles,
  type GridBox,
  type SolidMesh
} from '../../src/lib/solids/piece';
import { MeshWeldError } from '../../src/lib/solids/union-mesh';
import {
  assembleBuildings,
  assemblePieces,
  assemblePiecesCounting,
  pieceCheck,
  type RenderPieceRow
} from '../lib/solids/assemble.js';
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
const overCap = prismsSolid(Array.from({ length: 700 }, () => boxes).flat());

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
