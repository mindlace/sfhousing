import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PMTiles } from 'pmtiles';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  GRID_EXTENT,
  MAX_LOTS_PER_PART,
  MAX_PART_VERTICES,
  MESH_TILE_OVERHANG,
  MESH_VERTEX_BYTES,
  decodeMeshTile,
  encodeMeshTile,
  gridTileOf,
  type MeshTile,
  type MeshTileLot
} from '../../src/lib/data/mesh-tile';
import { FRONT_FOOT_DM, FRONT_KIND, WALL_BYTES, readWall } from '../../src/lib/data/front-faces';
import { groundFloorTriangles, prismsSolid, type GridBox } from '../../src/lib/solids/piece';
import { BBOX, FIXTURE_PROFILE } from '../config';
import { openDuck, runSqlFile, type Duck } from '../lib/duck';
import { which } from '../lib/exec';
import { recordReads } from '../lib/file-reads';
import { groundFileOf } from '../lib/ground/artifact';
import { canonicalJson, readLock, writeLock } from '../lib/lock';
import { NodeFileSource } from '../lib/pmtiles-file';
import { lookOf } from '../lib/front-kit/solid';
import { solidsFilesOf } from '../lib/solids/artifact';
import { runSql } from '../lib/sql';
import { BuildError, build } from '../steps/build';
import { loadRenderBoxes } from '../steps/render-boxes';
import { boxesFilesOf } from '../lib/lidar/artifact';
import { MINI, openMiniDuck } from './helpers';
import { withoutTriangle } from './solid-meshes';
import { checkV43, checkV47 } from '../steps/check';
import {
  BUILDINGS_INPUT,
  noLotPolygons,
  noLotShapes,
  parcelIdsAtZoom,
  parcelIdsByTile,
  writeBuildingsTiles
} from '../steps/tiles';
import { tileUnitMetres } from '../../src/lib/data/mesh-grid';
import { weldPiece } from '../lib/mesh-weld';
import {
  checkFarTiles,
  checkTilePieces,
  countDropped,
  countModelledFlaws,
  countPieceFlaws,
  keptNoLotPieces,
  pieceOverhang,
  piecesWithoutTile,
  towersNotWhole
} from '../steps/mesh-tile-checks';
import {
  MESH_TILES_PMTILES,
  farLots,
  farTilesFromPieces,
  formatMeshTilesDump,
  meshTilesFromPieces,
  solidsContentProblem,
  writeMeshTiles,
  type ArtifactPieceRow
} from '../steps/mesh-tiles';

/** The z15 tile (5240, 12662): the north-west child of z14 (2620, 6331). */
const X0 = 5240 * GRID_EXTENT;
const Y0 = 12662 * GRID_EXTENT;

interface BoxSpec {
  /** West and north edges in grid steps from the tile origin (X0, Y0), and the size. */
  x: number;
  y: number;
  w: number;
  h: number;
  heightM: number;
  baseM?: number;
}

/** A prism piece as the artifact stores one: its boxes meshed by prismsSolid, on the grid. */
function piece(
  bid: string,
  parcelId: string | null,
  specs: BoxSpec[],
  o: { hs?: number | null; ordinal?: number } = {}
): ArtifactPieceRow {
  const grid: GridBox[] = specs.map((s) => ({
    rings: [
      [
        [X0 + s.x, Y0 + s.y],
        [X0 + s.x + s.w, Y0 + s.y],
        [X0 + s.x + s.w, Y0 + s.y + s.h],
        [X0 + s.x, Y0 + s.y + s.h]
      ]
    ],
    baseM: s.baseM ?? 0,
    heightM: s.heightM
  }));
  const mesh = prismsSolid(grid);
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  for (let v = 0; v < mesh.x.length; v++) {
    minX = Math.min(minX, mesh.x[v]);
    maxX = Math.max(maxX, mesh.x[v]);
    minY = Math.min(minY, mesh.y[v]);
    maxY = Math.max(maxY, mesh.y[v]);
  }
  const centreX = Math.floor((minX + maxX) / 2);
  const centreY = Math.floor((minY + maxY) / 2);
  const [tileX, tileY] = gridTileOf(centreX, centreY, 15);
  return {
    parcelId,
    bid,
    ordinal: o.ordinal ?? 0,
    method: 'prisms',
    modelled: false,
    replaced: false,
    fallback: null,
    hs: o.hs ?? null,
    groundM: 3,
    groundMinM: 2,
    boxes: specs.map((s, k) => ({
      k,
      heightM: s.heightM,
      baseM: s.baseM ?? 0,
      cx: Math.floor(X0 + s.x + s.w / 2),
      cy: Math.floor(Y0 + s.y + s.h / 2)
    })),
    centreX,
    centreY,
    tileX,
    tileY,
    openEdges: 0,
    outsideVertices: 0,
    triangles: mesh.indices.length / 3,
    prismTriangles: mesh.indices.length / 3,
    prismTrianglesNoGround: mesh.indices.length / 3 - groundFloorTriangles(mesh),
    mesh
  };
}

const box = (x: number, y: number, heightM = 10, baseM = 0): BoxSpec => ({
  x,
  y,
  w: 200,
  h: 200,
  heightM,
  baseM
});

interface TileVertex {
  x: number;
  y: number;
  zDm: number;
  lot: number;
}

function vertexAt(part: MeshTile['parts'][number], v: number): TileVertex {
  const view = new DataView(part.vertices.buffer, part.vertices.byteOffset);
  const at = v * MESH_VERTEX_BYTES;
  return {
    x: view.getInt16(at, true),
    y: view.getInt16(at + 2, true),
    zDm: view.getUint16(at + 4, true),
    lot: view.getUint16(at + 6, true)
  };
}

const allVertices = (t: MeshTile): TileVertex[] =>
  t.parts.flatMap((p) =>
    Array.from({ length: p.vertices.length / MESH_VERTEX_BYTES }, (_, v) => vertexAt(p, v))
  );
const minLocalX = (t: MeshTile): number => Math.min(...allVertices(t).map((v) => v.x));
const lotKeys = (t: MeshTile): string[] => t.parts.flatMap((p) => p.lots.map((l) => l.key));
const sortedLotKeys = (tiles: MeshTile[]): string[] => tiles.flatMap(lotKeys).sort();
const triangles = (t: MeshTile): number => t.parts.reduce((s, p) => s + p.indices.length / 3, 0);
const sum = (xs: number[]): number => xs.reduce((s, x) => s + x, 0);
const tileAt = (tiles: MeshTile[], z: number, x: number, y: number): MeshTile => {
  const t = tiles.find((u) => u.z === z && u.x === x && u.y === y);
  if (!t) throw new Error(`no tile ${z}/${x}/${y}`);
  return t;
};
const childrenOf = (tiles: MeshTile[], z: number, x: number, y: number): MeshTile[] =>
  tiles.filter((t) => t.z === z + 1 && t.x >> 1 === x && t.y >> 1 === y);
const lotOf = (t: MeshTile, key: string): MeshTileLot => {
  const lot = t.parts.flatMap((p) => p.lots).find((l) => l.key === key);
  if (!lot) throw new Error(`no lot ${key}`);
  return lot;
};

/** A row's piece welded as the packer welds it, at its z15 tile's metres a step. */
const weld = (p: ArtifactPieceRow) => weldPiece(p.mesh, tileUnitMetres(15, p.tileY, GRID_EXTENT));

/** Triangles whose corners lie in two pieces' vertex ranges. */
function trianglesCrossingPieces(part: MeshTile['parts'][number]): number {
  const pieceOf = new Int32Array(part.vertices.length / MESH_VERTEX_BYTES).fill(-1);
  let k = 0;
  for (const lot of part.lots)
    for (const p of lot.pieces) {
      pieceOf.fill(k++, p.firstVertex, p.firstVertex + p.vertexCount);
    }
  let n = 0;
  for (let i = 0; i < part.indices.length; i += 3) {
    const [a, b, c] = [0, 1, 2].map((j) => pieceOf[part.indices[i + j]]);
    if (a !== b || b !== c) n++;
  }
  return n;
}

/** Down-facing triangles (cross z below 0) at ground, and above it. */
function downFacing(t: MeshTile): { atGround: number; above: number } {
  let atGround = 0;
  let above = 0;
  for (const part of t.parts)
    for (let i = 0; i < part.indices.length; i += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => vertexAt(part, part.indices[i + k]));
      const cz = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
      if (cz >= 0) continue;
      if (a.zDm === 0 && b.zDm === 0 && c.zDm === 0) atGround++;
      else above++;
    }
  return { atGround, above };
}

const pieceAcrossEdge = piece('b1', 'L1', [{ x: -100, y: 1000, w: 400, h: 200, heightM: 10 }]);
const westHalfOfL1 = piece('b1', 'L1', [box(8000, 1000)]);
const eastHalfOfL1 = piece('b2', 'L1', [box(8300, 1000)]);
const noLotPiece = (bid: string) => piece(bid, null, [box(1000, 1000)]);
const raisedPart = piece('b5', 'L5', [box(1000, 1000, 12), box(1000, 1000, 30, 12)]);
const threeLots = [
  piece('b1', 'L1', [box(100, 100)]),
  piece('b2', 'L2', [box(400, 100)]),
  piece('b3', 'L3', [box(700, 100)])
];
const twoBuildingsOnL2 = [
  piece('ba', 'L2', [box(1000, 1000, 12), box(1000, 1000, 30, 12)], { hs: null }),
  piece('bb', 'L2', [box(1300, 1000, 9)], { hs: 4 })
];
// One piece in each z15 child of z14 (2620, 6331), two in one of them, and one in (5242, 12662).
const spread = [
  piece('b1', 'L1', [box(1000, 1000)]),
  piece('b2', 'L2', [box(9000, 1000)]),
  piece('b3', 'L3', [box(1000, 9000)]),
  piece('b4', 'L4', [box(9000, 9000)]),
  piece('b5', 'L5', [box(9500, 9500)]),
  piece('b6', 'L6', [box(17000, 1000)])
];
/** A piece whose every box snapped shut: its boxes kept, no mesh. */
function collapsed(bid: string, parcelId: string | null): ArtifactPieceRow {
  const p = piece(bid, parcelId, [box(3000, 3000, 7)]);
  const empty = new Uint32Array(0);
  return {
    ...p,
    fallback: 'collapsed',
    triangles: 0,
    prismTriangles: 0,
    prismTrianglesNoGround: 0,
    mesh: {
      x: new Int32Array(0),
      y: new Int32Array(0),
      zDm: new Uint16Array(0),
      normals: new Int8Array(0),
      gradient: new Uint8Array(0),
      indices: empty
    }
  };
}
/** Two buildings on one lot, side by side: they share a wall's corners. */
const adjacentOnL2 = [piece('ba', 'L2', [box(1000, 1000)]), piece('bb', 'L2', [box(1200, 1000)])];
const smallLots = threeLots.slice(0, 2);
/** 8,200 boxes apart on one lot: 65,600 welded corners, past what 16-bit indices address. */
const hugeLot = piece(
  'b9',
  'L9',
  Array.from({ length: 8200 }, (_, i) => ({
    x: 100 + 8 * (i % 91),
    y: 2000 + 8 * Math.floor(i / 91),
    w: 4,
    h: 4,
    heightM: 10
  }))
);
const hugePiece = piece('b9', 'L9', [{ x: -40000, y: 1000, w: 80400, h: 200, heightM: 10 }]);

describe('pieceOverhang', () => {
  it('is how far the piece reaches past its z15 tile box, in grid steps', () => {
    expect(pieceOverhang(pieceAcrossEdge)).toBe(100);
    expect(pieceOverhang(westHalfOfL1)).toBe(8);
    expect(pieceOverhang(eastHalfOfL1)).toBe(0);
    expect(pieceOverhang(noLotPiece('b5'))).toBe(0);
    // North of the tile: y from -700, centre still inside.
    expect(
      pieceOverhang(piece('b6', 'L6', [{ x: 1000, y: -700, w: 200, h: 1600, heightM: 9 }]))
    ).toBe(700);
  });

  it('measures a piece past the bound', () => {
    const wide = piece('b7', 'L7', [{ x: -3000, y: 1000, w: 6400, h: 200, heightM: 10 }]);
    expect(pieceOverhang(wide)).toBe(3000);
    expect(pieceOverhang(wide)).toBeGreaterThan(MESH_TILE_OVERHANG);
  });
});

describe('meshTilesFromPieces', () => {
  it("stores a piece once, in its centre's tile, reaching past the edge", () => {
    const tiles = meshTilesFromPieces([pieceAcrossEdge]);
    const z15 = tiles.filter((t) => t.z === 15);
    expect(z15).toHaveLength(1);
    expect(minLocalX(z15[0])).toBeLessThan(0);
  });

  it("holds exactly its four z15 tiles' pieces at z14", () => {
    const tiles = meshTilesFromPieces(spread);
    expect(lotKeys(tileAt(tiles, 14, 2620, 6331))).toEqual(
      sortedLotKeys(childrenOf(tiles, 14, 2620, 6331))
    );
    expect(triangles(tileAt(tiles, 14, 2620, 6331))).toBe(
      sum(childrenOf(tiles, 14, 2620, 6331).map(triangles))
    );
    expect(childrenOf(tiles, 14, 2620, 6331)).toHaveLength(4);
    expect(lotKeys(tileAt(tiles, 14, 2621, 6331))).toEqual(['L6']);
  });

  it('orders tiles by z, x, y and re-bases z14 on its own extent', () => {
    const tiles = meshTilesFromPieces(spread);
    expect(tiles.map((t) => [t.z, t.x, t.y, t.extent])).toEqual([
      [14, 2620, 6331, 16384],
      [14, 2621, 6331, 16384],
      [15, 5240, 12662, 8192],
      [15, 5240, 12663, 8192],
      [15, 5241, 12662, 8192],
      [15, 5241, 12663, 8192],
      [15, 5242, 12662, 8192]
    ]);
    // b4's box starts 9000 steps east of the z14 tile's west edge, 808 into its z15 tile.
    const b4At = (t: MeshTile) => Math.min(...allVertices(t).map((v) => v.x));
    expect(b4At(tileAt(tiles, 15, 5241, 12663))).toBe(808);
    expect(Math.min(...allVertices(tileAt(tiles, 15, 5242, 12662)).map((v) => v.x))).toBe(
      17000 - 2 * 8192
    );
    const z14 = tileAt(tiles, 14, 2620, 6331);
    expect(Math.max(...allVertices(z14).map((v) => v.x))).toBe(9700);
  });

  it('a lot split across two tiles keeps one key', () => {
    const tiles = meshTilesFromPieces([westHalfOfL1, eastHalfOfL1]);
    expect(tiles.filter((t) => t.z === 15).map((t) => lotKeys(t))).toEqual([['L1'], ['L1']]);
    expect(lotKeys(tiles.filter((t) => t.z === 14)[0])).toEqual(['L1']);
  });

  it('keys a building on no lot by its id and ordinal', () => {
    expect(lotKeys(meshTilesFromPieces([noLotPiece('bpier')])[0])).toEqual(['~bpier/0']);
    expect(lotOf(meshTilesFromPieces([noLotPiece('bpier')])[0], '~bpier/0').parcelId).toBe(null);
  });

  it('writes no normal: bytes 8 to 10 of every vertex are zero', () => {
    const t = meshTilesFromPieces([raisedPart, ...twoBuildingsOnL2])[0];
    const reserved = t.parts.flatMap((p) =>
      Array.from({ length: p.vertices.length / MESH_VERTEX_BYTES }, (_, v) =>
        Array.from(p.vertices.subarray(v * MESH_VERTEX_BYTES + 8, v * MESH_VERTEX_BYTES + 11))
      )
    );
    expect(reserved.length).toBeGreaterThan(0);
    expect(reserved.every((bytes) => bytes.every((b) => b === 0))).toBe(true);
  });

  it('drops ground floors and keeps raised undersides', () => {
    const t = meshTilesFromPieces([raisedPart])[0];
    expect(downFacing(t).atGround).toBe(0);
    expect(downFacing(t).above).toBeGreaterThan(0);
    // two boxes of 8 wall and 2 roof triangles, the upper one's 2-triangle underside
    expect(triangles(t)).toBe(22);
    expect(groundFloorTriangles(raisedPart.mesh)).toBe(2);
  });

  it('welds the corners each piece uses into one vertex each', () => {
    const t = meshTilesFromPieces([raisedPart])[0];
    const vertices = allVertices(t);
    const used = new Set(t.parts.flatMap((p) => Array.from(p.indices)));
    expect(used.size).toBe(vertices.length);
    // the lower box's 4 floor and 4 roof corners, the upper box's 4 and 4: the lower roof and the
    // upper underside share the lower walls' top corners
    expect(vertices).toHaveLength(16);
    expect(t.parts[0].lots[0].pieces).toEqual([
      { firstVertex: 0, vertexCount: 16, groundM: 3, groundMinM: 2 }
    ]);
    expect(t.parts[0].indices).toBeInstanceOf(Uint16Array);
  });

  it('splits parts by lots, never a lot', () => {
    expect(meshTilesFromPieces(threeLots, 2)[0].parts.map((p) => p.lots.length)).toEqual([2, 1]);
    const split = meshTilesFromPieces([...twoBuildingsOnL2, threeLots[2]], 1)[0];
    expect(split.parts.map((p) => p.lots.map((l) => l.key))).toEqual([['L2'], ['L3']]);
    expect(split.parts[0].lots[0].pieces).toHaveLength(2);
  });

  it('splits parts at the vertex cap, never a lot', () => {
    expect(
      meshTilesFromPieces(threeLots, MAX_LOTS_PER_PART, 20)[0].parts.map((p) => p.lots.length)
    ).toEqual([2, 1]);
  });

  it('gives a lot over the vertex cap a part of its own with 32-bit indices', () => {
    expect(weld(hugeLot).x.length).toBeGreaterThan(65_536);
    const [t] = meshTilesFromPieces([...smallLots, hugeLot], MAX_LOTS_PER_PART, 20);
    expect(t.parts.map((p) => p.indices instanceof Uint32Array)).toEqual([false, true]);
    expect(t.parts.map((p) => p.lots.map((l) => l.key))).toEqual([['L1', 'L2'], ['L9']]);
    // under the default cap the huge lot still needs 32-bit indices, in a part apart
    const [whole] = meshTilesFromPieces([...smallLots, hugeLot]);
    expect(whole.parts.map((p) => p.indices instanceof Uint32Array)).toEqual([false, true]);
  });

  it('never welds two pieces of one lot', () => {
    const part = meshTilesFromPieces(adjacentOnL2)[0].parts[0];
    expect(part.lots[0].pieces).toHaveLength(2);
    expect(trianglesCrossingPieces(part)).toBe(0);
    // each piece keeps its own copy of the corners on the wall the two share
    expect(allVertices(meshTilesFromPieces(adjacentOnL2)[0])).toHaveLength(16);
  });

  it("writes a lot's pieces in artifact row order", () => {
    const t = meshTilesFromPieces(twoBuildingsOnL2)[0];
    expect(lotOf(t, 'L2').pieces.map((p) => p.vertexCount)).toEqual(
      twoBuildingsOnL2.map((p) => weld(p).x.length)
    );
    // ba's boxes stand at x 1000, bb's at 1300: each piece's vertices are its own row's
    const westOf = (q: MeshTileLot['pieces'][number]) =>
      Math.min(
        ...Array.from(
          { length: q.vertexCount },
          (_, v) => vertexAt(t.parts[0], q.firstVertex + v).x
        )
      );
    expect(lotOf(t, 'L2').pieces.map(westOf)).toEqual([1000, 1300]);
  });

  it('writes each vertex with its part-local lot', () => {
    const t = meshTilesFromPieces(threeLots)[0];
    const lots = new Set(allVertices(t).map((v) => v.lot));
    expect([...lots].sort()).toEqual([0, 1, 2]);
    expect(allVertices(t)).toHaveLength(24);
  });

  it('packs byte-identical tiles twice', () => {
    const once = meshTilesFromPieces([...spread, ...twoBuildingsOnL2]).map(encodeMeshTile);
    const twice = meshTilesFromPieces([...spread, ...twoBuildingsOnL2]).map(encodeMeshTile);
    expect(twice).toEqual(once);
  });

  it("gives the lot today's fields", () => {
    const t = meshTilesFromPieces(twoBuildingsOnL2)[0];
    expect(lotOf(t, 'L2')).toMatchObject({
      heightM: 30,
      hs: 4,
      boxes: [
        [12, 0],
        [30, 12],
        [9, 0]
      ],
      parcelId: 'L2'
    });
    // the boxes' centres in tile units: (1100, 1100) twice and (1400, 1100)
    expect(lotOf(t, 'L2').cx).toBeCloseTo(1200, 6);
    expect(lotOf(t, 'L2').cy).toBe(1100);
  });

  it('leaves a collapsed piece out of every tile, and its lot when nothing else is on it', () => {
    const tiles = meshTilesFromPieces([
      threeLots[0],
      collapsed('bx', 'L1'),
      collapsed('by', 'L2'),
      collapsed('bz', null)
    ]);
    expect(tiles.map((t) => [t.z, lotKeys(t)])).toEqual([
      [14, ['L1']],
      [15, ['L1']]
    ]);
    expect(lotOf(tiles[1], 'L1').pieces).toHaveLength(1);
    expect(lotOf(tiles[1], 'L1').boxes).toEqual([[10, 0]]);
    expect(meshTilesFromPieces([collapsed('by', 'L2')])).toEqual([]);
  });

  it('throws on a piece outside int16 reach', () => {
    expect(() => meshTilesFromPieces([hugePiece])).toThrow(/piece b9\|L9/);
  });
});

describe('checkTilePieces', () => {
  const rows = [...spread, ...twoBuildingsOnL2, raisedPart];
  const decoded = meshTilesFromPieces(rows).map((t) => decodeMeshTile(encodeMeshTile(t)));

  it("holds every decoded piece to the artifact row the lot table's order names", () => {
    for (const t of decoded)
      expect(checkTilePieces(t, rows), `${t.z}/${t.x}/${t.y}`).toEqual({
        pieces: t.parts.reduce((s, p) => s + p.lots.reduce((u, l) => u + l.pieces.length, 0), 0),
        mismatched: 0,
        rowsDiffer: 0,
        normalDiffers: 0,
        normalsDiffer: 0,
        problems: []
      });
  });

  it('names the pieces of a lot whose rows come in another order', () => {
    const swapped = [...spread, twoBuildingsOnL2[1], twoBuildingsOnL2[0], raisedPart];
    const z15 = decoded.find((t) => t.z === 15 && t.x === 5240 && t.y === 12662)!;
    const r = checkTilePieces(z15, swapped);
    expect(r.mismatched).toBe(2);
    // the row's boxes are in the pieces' order
    expect(r.rowsDiffer).toBe(1);
    expect(r.problems).toEqual([
      expect.stringMatching(/15\/5240\/12662 lot L2: its row/),
      expect.stringMatching(/piece bb\|L2: triangles differ/),
      expect.stringMatching(/piece ba\|L2: triangles differ/)
    ]);
  });

  it('names a piece whose decoded triangle is wound the other way', () => {
    const z15 = decoded.find((t) => t.z === 15 && t.x === 5240 && t.y === 12662)!;
    const flipped = decodeMeshTile(encodeMeshTile(z15));
    const indices = flipped.parts[0].indices;
    [indices[1], indices[2]] = [indices[2], indices[1]];
    const r = checkTilePieces(flipped, rows);
    expect(r.mismatched).toBe(1);
    expect(r.problems).toEqual([
      expect.stringMatching(/piece b1\|L1: triangles differ: 1 decoded not in the artifact/)
    ]);
  });

  it('names a piece the tile lacks', () => {
    const z15 = decoded.find((t) => t.z === 15 && t.x === 5240 && t.y === 12662)!;
    const extra = piece('bnew', 'L7', [box(3000, 3000)]);
    const r = checkTilePieces(z15, [...rows, extra]);
    expect(r.mismatched).toBe(1);
    expect(r.problems).toEqual([expect.stringMatching(/piece bnew\|L7: .*not in its tile/)]);
  });
});

/** The row as a hand-made tower's piece. */
const tower = (p: ArtifactPieceRow): ArtifactPieceRow => ({
  ...p,
  method: 'modelled',
  modelled: true
});
const noMesh = collapsed('none', null).mesh;
/** The row as a building a tower stands in for: its boxes kept, nothing drawn. */
const replacedRow = (p: ArtifactPieceRow): ArtifactPieceRow => ({
  ...p,
  replaced: true,
  triangles: 0,
  mesh: noMesh
});
/** A tower's row on a lot its model does not reach. */
const emptyTower = (p: ArtifactPieceRow): ArtifactPieceRow => ({
  ...tower(p),
  triangles: 0,
  mesh: noMesh
});

/**
 * A house 200 steps square with its front: the body stands behind y + 160 and the front, a box down
 * to the foot mark, before it and 20 steps out over the pavement. Each side of the front is a face.
 */
function house(bid: string, parcelId: string | null, x: number, y: number): ArtifactPieceRow {
  const p = piece(bid, parcelId, [box(x, y)]);
  const body = piece(bid, parcelId, [{ x, y, w: 200, h: 160, heightM: 10 }]).mesh;
  const m = piece(bid, parcelId, [{ x, y: y + 160, w: 200, h: 60, heightM: 9 }]).mesh;
  const kinds = new Map<string, number>();
  const faceOf = Uint32Array.from(m.x, (_, v) => {
    const normal = m.normals.subarray(3 * v, 3 * v + 3).join();
    kinds.set(normal, kinds.get(normal) ?? kinds.size);
    return kinds.get(normal)!;
  });
  // the triangles in turn from each end, so that no face's come one after another
  const count = m.indices.length / 3;
  const order = Array.from({ length: count }, (_, k) => (k % 2 ? count - 1 - (k >> 1) : k >> 1));
  return {
    ...p,
    house: {
      body,
      front: {
        ...m,
        zDm: Int16Array.from(m.zDm, (z) => (z === 0 ? FRONT_FOOT_DM : z)),
        indices: Uint32Array.from(order.flatMap((t) => [...m.indices.subarray(3 * t, 3 * t + 3)])),
        alongCm: Uint16Array.from(m.x, (vx) => 12 * (vx - X0 - x)),
        faceOf,
        faces: Array.from({ length: kinds.size }, (_, k) => ({
          ...lookOf({ kind: FRONT_KIND.wall, tone: k }),
          lengthCm: 2400
        }))
      },
      levelM: 3,
      door: null,
      garage: null
    }
  };
}
const withoutHouse = ({ house: _drawn, ...p }: ArtifactPieceRow): ArtifactPieceRow => p;
const reread = (t: MeshTile): MeshTile => decodeMeshTile(encodeMeshTile(t));
const lotVertices = (part: MeshTile['parts'][number]): number =>
  sum(part.lots.flatMap((l) => l.pieces.map((q) => q.vertexCount)));
const isFrontPart = (part: MeshTile['parts'][number]) => part.walls !== undefined;

describe('house fronts in the tiles', () => {
  const rows = [
    house('h1', 'L1', 1000, 1000),
    piece('b2', 'L1', [box(1300, 1000, 7)]),
    piece('b3', 'L2', [box(1600, 1000)])
  ];
  const tiles = meshTilesFromPieces(rows);
  const z15 = tileAt(tiles, 15, 5240, 12662);
  const z14 = tileAt(tiles, 14, 2620, 6331);

  it('draws a house with a front from its body and front at zoom 15', () => {
    const [ordinary, front] = z15.parts;
    const [h1] = lotOf(z15, 'L1').pieces;
    const ys = Array.from({ length: h1.vertexCount }, (_, v) => vertexAt(ordinary, v).y);
    expect(Math.max(...ys)).toBe(1160);
    // a box less its floor each
    expect(ordinary.indices.length / 3).toBe(30);
    expect(front.indices.length / 3).toBe(10);
    const view = new DataView(front.vertices.buffer);
    const zs = Array.from({ length: front.vertices.length / MESH_VERTEX_BYTES }, (_, v) =>
      view.getInt16(v * MESH_VERTEX_BYTES + 4, true)
    );
    expect([...new Set(zs)].sort((a, b) => a - b)).toEqual([FRONT_FOOT_DM, 90]);
    // each face's vertices one after another, their walls the row's
    const tones = zs.map((_, v) => readWall(new DataView(front.walls!.buffer), 16 * v).face.tone);
    expect(tones.filter((tone, v) => tone !== tones[v - 1])).toHaveLength(5);
    expect(new Set(tones).size).toBe(5);
    expect(checkTilePieces(reread(z15), rows)).toMatchObject({ mismatched: 0, rowsDiffer: 0 });
  });

  it("draws today's shape of the same house at zoom 14", () => {
    const today = tileAt(meshTilesFromPieces(rows.map(withoutHouse)), 14, 2620, 6331);
    expect(encodeMeshTile(z14)).toEqual(encodeMeshTile(today));
    expect(checkTilePieces(reread(z14), rows)).toMatchObject({ mismatched: 0, rowsDiffer: 0 });
  });

  it('gives a house one lot row in each part it is in, with its boxes in both', () => {
    expect(z15.parts.map((p) => p.lots.map((l) => l.key))).toEqual([['L1', 'L2'], ['L1']]);
    const [ordinary, front] = z15.parts.map((p) => p.lots[0]);
    expect(front.boxes).toEqual([
      [10, 0],
      [7, 0]
    ]);
    const { pieces: drawnOrdinary, ...row } = ordinary;
    const { pieces: drawnFront, ...frontRow } = front;
    expect(frontRow).toEqual(row);
    expect([drawnOrdinary.length, drawnFront.length]).toEqual([2, 1]);
  });

  it('keeps ordinary vertices at 12 bytes and fronts in parts of their own', () => {
    const mixed = tileAt(
      meshTilesFromPieces([
        ...rows,
        { ...piece('t', 'L1', [box(2000, 1000, 90)]), method: 'modelled', modelled: true }
      ]),
      15,
      5240,
      12662
    );
    expect(mixed.parts.map((p) => [!!p.normals, !!p.walls])).toEqual([
      [false, false],
      [true, false],
      [true, true]
    ]);
    for (const part of mixed.parts) {
      const vertices = lotVertices(part);
      expect(part.vertices.length).toBe(vertices * MESH_VERTEX_BYTES);
      expect(part.walls?.length ?? 0).toBe(isFrontPart(part) ? vertices * WALL_BYTES : 0);
    }
    expect(checkTilePieces(reread(mixed), rows).mismatched).toBe(1);
  });

  it('splits a front part at 65,535 lots as other parts are', () => {
    const row = ['L1', 'L2', 'L3'].map((lot, k) => house(`h${k}`, lot, 1000 + 300 * k, 1000));
    const split = tileAt(meshTilesFromPieces(row, 2), 15, 5240, 12662);
    expect(split.parts.map((p) => [isFrontPart(p), p.lots.length])).toEqual([
      [false, 2],
      [false, 1],
      [true, 2],
      [true, 1]
    ]);
    const atCap = tileAt(meshTilesFromPieces(row, MAX_LOTS_PER_PART, 25), 15, 5240, 12662);
    expect(atCap.parts.filter(isFrontPart).length).toBeGreaterThan(1);
  });

  it('stands body and front on one level where the house has no measured ground', () => {
    const bare = rows.map((p) =>
      p.house ? { ...p, groundM: null, groundMinM: null, house: { ...p.house, levelM: 41.5 } } : p
    );
    const [near, far] = [15, 14].map((z) => meshTilesFromPieces(bare).find((t) => t.z === z)!);
    const levels = near.parts.map((p) => p.lots[0].pieces[0]);
    expect(levels.map((l) => [l.groundM, l.groundMinM])).toEqual([
      [41.5, 41.5],
      [41.5, 41.5]
    ]);
    expect(far.parts[0].lots[0].pieces[0].groundM).toBeNull();
    for (const t of [near, far]) expect(checkTilePieces(reread(t), bare).rowsDiffer).toBe(0);
  });

  it('draws nothing of a piece whose body and front are empty, and never today’s mesh', () => {
    const h = house('h1', null, 1000, 1000);
    const none = {
      ...h,
      house: { ...h.house!, body: noMesh, front: { ...h.house!.front, indices: new Uint32Array() } }
    };
    const both = meshTilesFromPieces([none, rows[2]]);
    expect(lotKeys(tileAt(both, 15, 5240, 12662))).toEqual(['L2']);
    expect(lotKeys(tileAt(both, 14, 2620, 6331))).toEqual(['~h1/0', 'L2']);
    // alone it leaves no zoom 15 tile
    const alone = meshTilesFromPieces([none]);
    expect(alone.map((t) => t.z)).toEqual([14]);
    expect(piecesWithoutTile(alone, [none])).toEqual([]);
    expect(piecesWithoutTile(alone, [h])).toHaveLength(1);
  });

  it('is not taken for a tower by the checks', () => {
    expect(towersNotWhole(tiles.map(reread), [])).toBe(0);
    // a front that hides in an ordinary part is a fault of that part
    const today = tileAt(meshTilesFromPieces(rows.map(withoutHouse)), 15, 5240, 12662);
    expect(checkTilePieces(reread(today), rows).mismatched).toBe(1);
  });

  it('counts the front in how far a piece reaches past its tile', () => {
    const atEdge = house('h1', 'L1', 1000, 7990);
    expect(pieceOverhang(withoutHouse(atEdge))).toBe(0);
    // its middle is in the tile, its wall at the south edge, its front past it
    expect(pieceOverhang(atEdge)).toBe(18);
  });
});

/** No buildings tile. */
const NONE: ReadonlyMap<string, ReadonlySet<string>> = new Map();

type Part = MeshTile['parts'][number];
const keys = (part: Part): string[] => part.lots.map((l) => l.key);
const rowOf = (part: Part, key: string): MeshTileLot => {
  const row = part.lots.find((l) => l.key === key);
  if (!row) throw new Error(`no lot ${key}`);
  return row;
};
const towersOf = (rows: ArtifactPieceRow[]) => rows.filter((p) => p.modelled);
/** Whether each part is a towers' one: they alone store normals. */
const ofTowers = (t: MeshTile) => t.parts.map((p) => p.normals !== undefined);
const partsNaming = (t: MeshTile, key: string) => t.parts.filter((p) => keys(p).includes(key));

describe('towers in the tiles', () => {
  /** An ordinary building on lot A, a tower on A and B, and a building it replaces on B. */
  const pieces = [
    piece('ordinary', 'A', [box(1000, 1000, 12)], { hs: 2 }),
    tower(
      piece('tower', 'A', [
        box(1300, 1000, 140),
        { x: 1350, y: 1050, w: 100, h: 100, heightM: 150, baseM: 140 }
      ])
    ),
    replacedRow(piece('annex', 'B', [box(1700, 1000, 20)], { hs: 1 })),
    tower(piece('tower', 'B', [box(1500, 1000, 90)]))
  ];
  const near = meshTilesFromPieces(pieces);
  const z15 = tileAt(near, 15, 5240, 12662);
  const z14 = tileAt(near, 14, 2620, 6331);
  const [[z13], [z12]] = [
    farTilesFromPieces(pieces, 13, NONE),
    farTilesFromPieces(pieces, 12, NONE)
  ];

  it('holds a tower once in every zoom, the same shape, in a part of its own', () => {
    for (const t of [z15, z14, z13, z12]) {
      expect(ofTowers(t)).toEqual([false, true]);
      expect(t.parts.map(keys)).toEqual([['A'], ['A', 'B']]);
      // a box, then the two boxes of the tower on A with the one on B
      expect(t.parts.map((p) => p.indices.length / 3)).toEqual([10, 32]);
    }
    expect(towersNotWhole([z15, z14, z13, z12], towersOf(pieces))).toBe(0);
  });

  it("gives the tower's lot row the whole lot's height and boxes", () => {
    for (const t of [z15, z14, z13, z12]) {
      const { pieces: ordinary, ...own } = rowOf(t.parts[0], 'A');
      expect(own).toMatchObject({
        heightM: 150,
        hs: 2,
        boxes: [
          [12, 0],
          [140, 0],
          [150, 140]
        ]
      });
      const { pieces: towers, ...row } = rowOf(t.parts[1], 'A');
      expect(row).toEqual(own);
      expect([ordinary.length, towers.length]).toEqual([1, 1]);
      // the replaced building's box is still the lot's
      expect(rowOf(t.parts[1], 'B')).toMatchObject({
        hs: 1,
        boxes: [
          [20, 0],
          [90, 0]
        ]
      });
    }
  });

  it('gives a tower part its normals at every zoom, four bytes a corner', () => {
    for (const t of [z15, z14, z13, z12]) {
      const { normals, vertices } = t.parts[1];
      expect(normals).toHaveLength((4 * vertices.length) / MESH_VERTEX_BYTES);
      const each = Array.from({ length: normals!.length / 4 }, (_, v) =>
        [...normals!.subarray(4 * v, 4 * v + 4)].join()
      );
      expect(new Set(each)).toEqual(
        new Set(['0,0,127,0', '0,0,-127,0', '127,0,0,0', '-127,0,0,0', '0,127,0,0', '0,-127,0,0'])
      );
    }
  });

  it('far tiles hold every building of a tower lot and no other lot', () => {
    const others = [
      piece('beside', 'C', [box(2000, 1000)]),
      piece('pier', null, [box(3000, 1000)])
    ];
    const noLot = emptyTower(piece('tower', null, [box(1600, 1300)]));
    const all = [...pieces, ...others, noLot];
    expect([...farLots(all)]).toEqual(['A', 'B']);
    for (const z of [12, 13] as const) {
      const tiles = farTilesFromPieces(all, z, NONE);
      expect(tiles.map((t) => [t.z, t.x, t.y, t.extent])).toEqual([
        [z, 5240 >> (15 - z), 12662 >> (15 - z), 16384]
      ]);
      expect(tiles[0]).toEqual(z === 13 ? z13 : z12);
      expect(
        checkFarTiles([...tiles, ...(z === 13 ? [z12] : [z13])].map(reread), all, NONE)
      ).toEqual({
        missing: 0,
        extra: 0,
        collapsed: 0,
        unnamed: 0
      });
    }
  });

  it('rounds z13 to two steps and z12 to four', () => {
    const odd = tower(piece('odd', 'A', [{ x: 1001, y: 1003, w: 200, h: 205, heightM: 9.7 }]));
    const cornersAt = (z: 12 | 13) => {
      const [tile] = farTilesFromPieces([odd], z, NONE);
      return new Set(allVertices(tile).map((v) => `${v.x},${v.y},${v.zDm}`));
    };
    // z13 (1310, 3165) starts 16,384 steps north of the z15 tile, z12 (655, 1582) 49,152
    const corners = (xs: number[], ys: number[]) =>
      new Set(xs.flatMap((x) => ys.flatMap((y) => [`${x},${y},0`, `${x},${y},97`])));
    expect(cornersAt(13)).toEqual(corners([501, 601], [8192 + 502, 8192 + 604]));
    expect(cornersAt(12)).toEqual(corners([250, 300], [12288 + 251, 12288 + 302]));
    expect(rowOf(farTilesFromPieces([odd], 12, NONE)[0].parts[0], 'A')).toMatchObject({
      cx: 1101 / 4,
      cy: 12288 + 1105 / 4
    });
  });

  it('draws nothing for a replaced piece, and does not count it as emptied', () => {
    const annex = pieces[2];
    expect(rowOf(z15.parts[1], 'B').pieces).toHaveLength(1);
    expect(partsNaming(z14, 'B').map((p) => rowOf(p, 'B').pieces.length)).toEqual([1]);
    const counts = { 'mesh_tiles.triangles_degenerate': 0, 'mesh_tiles.pieces.emptied': 0 };
    countDropped(counts, annex);
    countDropped(counts, emptyTower(piece('tower', null, [box(1600, 1300)])));
    expect(counts).toEqual({
      'mesh_tiles.triangles_degenerate': 0,
      'mesh_tiles.pieces.emptied': 0
    });
    // alone on its lot it leaves no trace near
    expect(meshTilesFromPieces([annex])).toEqual([]);
  });

  it("keeps a far lot's row where nothing on it is drawn", () => {
    // the reader leaves the lots a far tile names out of the ordinary buildings tile, so a lot
    // that only held a replaced building must be named too
    const lone = replacedRow(piece('annex', 'D', [box(9000, 40000, 20)]));
    const missed = emptyTower(piece('tower', 'E', [box(9500, 40000, 20)]));
    const all = [...pieces, lone, missed];
    const tiles = [...farTilesFromPieces(all, 13, NONE), ...farTilesFromPieces(all, 12, NONE)];
    // the lots with nothing drawn are among the ordinary ones
    const named = (z: number, areTowers: boolean) =>
      tiles
        .filter((t) => t.z === z)
        .flatMap((t) => t.parts.filter((p) => (p.normals !== undefined) === areTowers))
        .flatMap((p) => p.lots.map((l) => [l.key, l.pieces.length]));
    for (const z of [12, 13]) {
      expect(named(z, false)).toEqual([
        ['A', 1],
        ['D', 0],
        ['E', 0]
      ]);
      expect(named(z, true)).toEqual([
        ['A', 1],
        ['B', 1]
      ]);
    }
    expect(checkFarTiles(tiles.map(reread), all, NONE)).toEqual({
      missing: 0,
      extra: 0,
      collapsed: 0,
      unnamed: 0
    });
  });

  it('splits the towers into parts between lots, at every zoom', () => {
    const towers = ['A', 'B', 'C'].map((lot, i) =>
      tower(
        piece(`t${lot}`, lot, [box(1000 + 300 * i, 1000, 80), box(1000 + 300 * i, 1000, 90, 80)])
      )
    );
    // 44 corners each (walls share none), so two fit under the cap and three do not
    for (const t of meshTilesFromPieces(towers, MAX_LOTS_PER_PART, 100)) {
      expect(ofTowers(t)).toEqual([true, true]);
      expect(t.parts.map((p) => keys(p).join(''))).toEqual(['AB', 'C']);
    }
  });

  /** A made-up tower of so many boxes, one on another: 14 corners or so a box. */
  const stacked = (lot: string, x: number, y: number, boxes: number) =>
    tower(
      piece(
        `t${lot}`,
        lot,
        Array.from({ length: boxes }, (_, k) => box(x, y, k + 1, k))
      )
    );

  it('keeps 16-bit indices while a downtown of towers passes 65,536 vertices in one tile', () => {
    const towers = Array.from({ length: 40 }, (_, i) =>
      stacked(`L${String(i).padStart(2, '0')}`, 1000 + 210 * (i % 8), 1000 + 210 * (i >> 3), 150)
    );
    const tiles = [
      ...meshTilesFromPieces(towers),
      ...farTilesFromPieces(towers, 13, NONE),
      ...farTilesFromPieces(towers, 12, NONE)
    ];
    const verticesOf = (p: Part) => p.vertices.length / MESH_VERTEX_BYTES;
    for (const z of [15, 14, 13, 12]) {
      const [t] = tiles.filter((u) => u.z === z);
      expect(sum(t.parts.map(verticesOf))).toBeGreaterThan(MAX_PART_VERTICES);
      expect(t.parts.length).toBeGreaterThan(1);
      expect(t.parts.every((p) => verticesOf(p) <= MAX_PART_VERTICES)).toBe(true);
      expect(t.parts.every((p) => p.indices instanceof Uint16Array)).toBe(true);
      // no lot in two parts, none left out
      expect(lotKeys(t)).toEqual(towers.map((p) => p.parcelId));
      expect(checkTilePieces(reread(t), towers)).toMatchObject({ mismatched: 0, rowsDiffer: 0 });
    }
    expect(towersNotWhole(tiles.map(reread), towers)).toBe(0);
    expect(checkFarTiles(tiles.filter((t) => t.z < 14).map(reread), towers, NONE)).toEqual({
      missing: 0,
      extra: 0,
      collapsed: 0,
      unnamed: 0
    });
  });

  it('gives a tower alone over the limit a part of its own with 32-bit indices', () => {
    const towers = [
      stacked('A', 1000, 1000, 10),
      stacked('B', 1300, 1000, 5000),
      stacked('C', 1600, 1000, 10)
    ];
    for (const t of meshTilesFromPieces(towers)) {
      expect(t.parts.map((p) => keys(p).join(''))).toEqual(['A', 'B', 'C']);
      expect(t.parts.map((p) => p.indices.BYTES_PER_ELEMENT)).toEqual([2, 4, 2]);
      expect(checkTilePieces(reread(t), towers).mismatched).toBe(0);
    }
  });

  it('gives every normal back after the round trip', () => {
    for (const t of [...near, z13, z12]) {
      const check = checkTilePieces(reread(t), pieces);
      expect(check.normalsDiffer).toBe(0);
      expect(check).toMatchObject({ mismatched: 0, problems: [] });
    }
    const changed = reread(z15);
    changed.parts[1].normals![1] ^= 1;
    const check = checkTilePieces(changed, pieces);
    expect(check.normalsDiffer).toBeGreaterThan(0);
    expect(check.mismatched).toBe(1);
    expect(check.problems[0]).toMatch(/piece tower\|A: normals differ/);
  });

  it('a tower in one tile and its neighbour in the next: the lot is in both far tiles', () => {
    // z13 tiles are 32,768 steps wide and z12 65,536: the neighbour is over both edges
    const next = piece('ordinary', 'A', [box(66000, 1000, 12)]);
    const all = [next, ...pieces.slice(1)];
    for (const z of [12, 13] as const) {
      const tiles = farTilesFromPieces(all, z, NONE);
      expect(tiles.map((t) => t.parts.map(keys))).toEqual([[['A', 'B']], [['A']]]);
      expect(tiles.map(ofTowers)).toEqual([[true], [false]]);
      expect(tiles.map((t) => rowOf(t.parts[0], 'A').pieces.length)).toEqual([1, 1]);
      expect(tiles.map((t) => rowOf(t.parts[0], 'A').boxes)).toEqual([
        [
          [140, 0],
          [150, 140]
        ],
        [[12, 0]]
      ]);
    }
  });

  it('counts what a far tile lacks, has too many of and lost to the rounding', () => {
    const tiles = () => [z13, z12].map(reread);
    const withoutLot = tiles();
    withoutLot[0].parts = [];
    // lot A's two pieces and lot B's tower and replaced building, at z13 alone
    expect(checkFarTiles(withoutLot, pieces, NONE).missing).toBe(4);
    const withoutPiece = tiles();
    withoutPiece[1].parts[0].lots[0].pieces.pop();
    expect(checkFarTiles(withoutPiece, pieces, NONE).missing).toBe(1);
    expect(checkFarTiles([z12].map(reread), pieces, NONE).missing).toBe(4);
    const extra = tiles();
    extra[1].parts[0].lots.push({ ...extra[1].parts[0].lots[0], key: 'C', pieces: [] });
    expect(checkFarTiles(extra, pieces, NONE)).toEqual({
      missing: 0,
      extra: 1,
      collapsed: 0,
      unnamed: 0
    });
    // one step wide, 1001 to 1002: one corner at z13's two steps, two at z12's four
    const speck = piece('speck', 'A', [{ x: 1001, y: 1001, w: 1, h: 1, heightM: 9 }]);
    const checked = (all: ArtifactPieceRow[]) =>
      checkFarTiles(
        [...farTilesFromPieces(all, 13, NONE), ...farTilesFromPieces(all, 12, NONE)].map(reread),
        all,
        NONE
      );
    expect(checked([tower(speck)])).toEqual({ missing: 0, extra: 0, collapsed: 1, unnamed: 0 });
    // a neighbour that vanishes from the far tile is a building missing from it
    expect(checked([speck, pieces[1]])).toEqual({ missing: 1, extra: 0, collapsed: 0, unnamed: 0 });
  });

  it('counts a lot whose tower a tile lacks or holds twice, at each zoom', () => {
    const tiles = [z15, z14, z13, z12];
    tiles.forEach((_, i) => {
      const changed = tiles.map(reread);
      const { lots } = changed[i].parts[1];
      lots.push(lots[0]);
      expect(towersNotWhole(changed, towersOf(pieces))).toBe(1);
      lots.splice(0);
      expect(towersNotWhole(changed, towersOf(pieces))).toBe(2);
      changed.splice(i, 1);
      expect(towersNotWhole(changed, towersOf(pieces))).toBe(2);
    });
    // drawn, but not as a tower: with no normals of its own
    const ordinary = tiles.map(reread);
    delete ordinary[1].parts[1].normals;
    expect(towersNotWhole(ordinary, towersOf(pieces))).toBe(2);
  });

  it('counts a tower piece that is open', () => {
    const counts = { 'solids.modelled.open': 0 };
    const closed = pieces[1];
    countModelledFlaws(counts, closed);
    countModelledFlaws(counts, pieces[2]);
    countModelledFlaws(counts, { ...pieces[0], mesh: withoutTriangle(pieces[0].mesh, 0) });
    expect(counts).toEqual({ 'solids.modelled.open': 0 });
    countModelledFlaws(counts, { ...closed, mesh: withoutTriangle(closed.mesh, 0) });
    expect(counts).toEqual({ 'solids.modelled.open': 1 });
  });
});

describe('what the checks find in tiles from a faulty packer', () => {
  /** A tower on lots A and B, its neighbour on A, a building it replaces on B, a second tower. */
  const rows = [
    piece('neighbour', 'A', [box(1000, 1000, 12)], { hs: 2 }),
    tower(piece('tower', 'A', [box(1300, 1000, 150)])),
    replacedRow(piece('annex', 'B', [box(1700, 1000, 20)])),
    tower(piece('tower', 'B', [box(1500, 1000, 90)])),
    tower(piece('second', 'C', [box(4000, 1000, 80)]))
  ];
  const near = (of: ArtifactPieceRow[]) => meshTilesFromPieces(of);
  const far = (of: ArtifactPieceRow[], old: ReadonlyMap<string, ReadonlySet<string>> = NONE) => [
    ...farTilesFromPieces(of, 13, old),
    ...farTilesFromPieces(of, 12, old)
  ];
  /** The rows with some of them as a faulty packer would read them. */
  const packed = (
    isFaulty: (p: ArtifactPieceRow) => boolean,
    fault: (p: ArtifactPieceRow) => ArtifactPieceRow
  ) => rows.map((p) => (isFaulty(p) ? fault(p) : p));
  const isSecond = (p: ArtifactPieceRow) => p.bid === 'second';
  const isAny = () => true;
  /** V43's counts of the tiles, against the artifact's own rows. */
  function faults(
    nearTiles: MeshTile[],
    farTiles: MeshTile[],
    artifact: ArtifactPieceRow[] = rows,
    old: ReadonlyMap<string, ReadonlySet<string>> = NONE
  ) {
    const [nearRead, farRead] = [nearTiles, farTiles].map((tiles) => tiles.map(reread));
    const each = [...nearRead, ...farRead].map((t) => checkTilePieces(t, artifact));
    return {
      mismatched: sum(each.map((c) => c.mismatched)) + piecesWithoutTile(nearRead, artifact).length,
      rowsDiffer: sum(each.map((c) => c.rowsDiffer)),
      notWhole: towersNotWhole(
        [...nearRead, ...farRead],
        artifact.filter((p) => p.modelled)
      ),
      ...checkFarTiles(farRead, artifact, old)
    };
  }
  const clean = {
    mismatched: 0,
    rowsDiffer: 0,
    notWhole: 0,
    missing: 0,
    extra: 0,
    collapsed: 0,
    unnamed: 0
  };

  it('takes only the type of a row from the packer', () => {
    // a shared function would excuse its own fault: the rows below stand in for one
    const source = readFileSync(join(import.meta.dirname, '../steps/mesh-tile-checks.ts'), 'utf8');
    const imports = source.match(/^import [^;]*;$/gm)!;
    expect(imports.filter((line) => line.includes("'./"))).toEqual([
      "import type { ArtifactPieceRow } from './mesh-tiles';"
    ]);
    expect(imports.join()).not.toContain('mesh-tile-pack');
    // nor anything from the weld, whose proof takes nothing from it either
    expect(imports.join()).toContain("'../lib/mesh-weld-check'");
    expect(imports.join()).not.toContain("'../lib/mesh-weld'");
    const proof = readFileSync(join(import.meta.dirname, '../lib/mesh-weld-check.ts'), 'utf8');
    const from = [...proof.matchAll(/ from '([^']+)';$/gm)].map(([, path]) => path);
    expect(from).toEqual(['../../src/lib/data/mesh-tile', '../../src/lib/solids/piece']);
  });

  it('finds nothing in the tiles of a sound one', () => {
    expect(faults(near(rows), far(rows))).toEqual(clean);
  });

  it('finds a tower left out at every zoom', () => {
    const read = packed(isSecond, (p) => ({ ...p, mesh: noMesh }));
    // whether only the packer lost it or the artifact's blob is not what its column says
    expect(faults(near(read), far(read)).notWhole).toBe(4);
    expect(faults(near(read), far(read), read).notWhole).toBe(2);
    expect(faults(near(read), far(read), read).mismatched).toBeGreaterThan(0);
  });

  it('finds a tower left out near or far alone', () => {
    const read = packed(isSecond, (p) => ({ ...p, mesh: noMesh }));
    expect(faults(near(read), far(rows)).notWhole).toBe(2);
    expect(faults(near(rows), far(read)).notWhole).toBe(2);
  });

  it('finds towers drawn as ordinary buildings, with no normals', () => {
    const read = packed(isAny, (p) => ({ ...p, modelled: false }));
    // three lots with a tower, at two zooms
    expect(faults(near(read), far(rows)).notWhole).toBe(6);
  });

  /** One step wide: one corner on z13's grid, a wall still on z12's. */
  const mast = (heightM: number): BoxSpec => ({ x: 1501, y: 1101, w: 1, h: 1, heightM });
  const withMast = (heightM: number) =>
    rows.map((p) =>
      p.bid === 'tower' && p.parcelId === 'B'
        ? tower(piece('tower', 'B', [box(1510, 1000, 90), mast(heightM)]))
        : p
    );

  it('passes a sliver of a tower over a lot line that a far grid leaves out', () => {
    // higher than the rest of the lot's piece, lower than the tower's on the next lot
    const over = withMast(120);
    expect(faults(near(over), far(over), over)).toEqual(clean);
  });

  it('finds a tower that a far grid cuts short', () => {
    const mastHigh = withMast(180);
    expect(faults(near(mastHigh), far(mastHigh), mastHigh)).toEqual({ ...clean, collapsed: 1 });
  });

  it('finds far shapes at half their height', () => {
    const read = packed(isAny, (p) => ({
      ...p,
      mesh: { ...p.mesh, zDm: p.mesh.zDm.map((z) => z >> 1) }
    }));
    // four pieces at each of two zooms
    expect(faults(near(rows), far(read)).mismatched).toBe(8);
  });

  it('finds far shapes moved 500 units', () => {
    const read = packed(isAny, (p) => ({
      ...p,
      mesh: { ...p.mesh, x: p.mesh.x.map((x) => x + 1000) }
    }));
    expect(faults(near(rows), farTilesFromPieces(read, 13, NONE)).mismatched).toBe(4);
  });

  it('finds a tower whose lot the far tiles forget', () => {
    const read = rows.filter((p) => !isSecond(p));
    // its one piece at each zoom, on a lot no far tile names
    expect(faults(near(rows), far(read))).toMatchObject({ missing: 2, mismatched: 2 });
  });

  it('finds a neighbour dropped at every zoom', () => {
    const read = rows.filter((p) => p.bid !== 'neighbour');
    expect(faults(near(read), far(read))).toMatchObject({
      missing: 2,
      mismatched: 4
    });
  });

  it("finds a lot row that is not its buildings'", () => {
    const boxes = (change: (b: ArtifactPieceRow['boxes']) => ArtifactPieceRow['boxes']) =>
      packed(isSecond, (p) => ({ ...p, boxes: change(p.boxes) }));
    const half = boxes((all) => all.map((b) => ({ ...b, heightM: b.heightM / 2 })));
    const more = boxes((all) => [...all, ...all]);
    const moved = boxes((all) => all.map((b) => ({ ...b, cx: b.cx + 400 })));
    // C's row in the tile of each zoom
    for (const read of [half, more, moved])
      expect(faults(near(read), far(read))).toEqual({ ...clean, rowsDiffer: 4 });
  });

  it('finds a tile that was never made', () => {
    // away from the towers: a z15 tile, and a z14 one, of its own
    const apart = [...rows, piece('apart', 'D', [box(20000, 1000)])];
    const tiles = near(apart);
    expect(faults(tiles, far(apart), apart)).toEqual(clean);
    for (const z of [14, 15]) {
      const x = 5242 >> (15 - z);
      const without = tiles.filter((t) => t.z !== z || t.x !== x);
      expect(without).toHaveLength(tiles.length - 1);
      expect(faults(without, far(apart), apart)).toEqual({ ...clean, mismatched: 1 });
    }
    expect(piecesWithoutTile([], apart)).toHaveLength(2 * 5);
    expect(piecesWithoutTile([], apart)[0]).toMatch(/piece neighbour\|A: .*no z15 tile/);
  });

  it("finds a piece's ground that is not the artifact's", () => {
    for (const change of [{ groundM: 1.5 }, { groundMinM: 1 }, { groundM: null }]) {
      const read = packed(isSecond, (p) => ({ ...p, ...change }));
      // C's row in the tile of each zoom
      expect(faults(near(read), far(read))).toEqual({ ...clean, rowsDiffer: 4 });
    }
  });

  describe('old boxes on no lot', () => {
    /** A z13 tile unit is 8 grid steps, as the polygons are drawn. */
    const at = '13/1310/3165';
    const ring = (x: number, y: number, w: number, h: number): [number, number][] => [
      [X0 + x, Y0 + y],
      [X0 + x + w, Y0 + y],
      [X0 + x + w, Y0 + y + h],
      [X0 + x, Y0 + y + h]
    ];
    const old = [{ bid: 'second', heightM: 134.2, baseM: 0, rings: [ring(1000, 1000, 300, 90)] }];
    const kept = (rings: [number, number][][], heightM = 134.2, baseM = 0) =>
      keptNoLotPieces([{ address: at, heightM, baseM, rings }], old, []);

    it('finds one the buildings tile still draws, and names the building', () => {
      const says = [`building second: its old box on no lot is in the buildings tile ${at}`];
      expect(kept([ring(1000, 1000, 300, 90)])).toEqual(says);
      // on the tile's units, a corner simplified away and cut at the tile's edge
      expect(kept([ring(1004, 996, 296, 96)])).toEqual(says);
      expect(kept([ring(1000, 1000, 300, 90).slice(1)])).toEqual(says);
      expect(kept([ring(1000, 1000, 80, 90)])).toEqual(says);
    });

    it('finds the square a tile draws in place of a tiny shape', () => {
      // it covers a little of the outline and reaches well off it
      const square = [ring(1290, 1040, 64, 64)];
      expect(kept(square)).toHaveLength(1);
      // or across a sliver, with no corner of either in the other
      const sliver = [{ ...old[0], rings: [ring(1000, 1070, 900, 4)] }];
      const polygon = { address: at, heightM: 134.2, baseM: 0, rings: square };
      expect(keptNoLotPieces([polygon], sliver, [])).toHaveLength(1);
      expect(kept(square, 21)).toEqual([]);
      expect(kept([ring(1340, 1040, 64, 64)])).toEqual([]);
      // not a square: a building of the same height
      expect(kept([ring(1290, 1040, 64, 80)])).toEqual([]);
    });

    it('passes over a neighbour', () => {
      // one of another height that lies on it, and those of its height beside or around it
      expect(kept([ring(1000, 1000, 300, 90)], 21)).toEqual([]);
      expect(kept([ring(1000, 1000, 300, 90)], 134.2, 25)).toEqual([]);
      expect(kept([ring(1300, 1000, 300, 90)])).toEqual([]);
      expect(kept([ring(800, 800, 900, 900)])).toEqual([]);
    });

    describe('beside a strip of another building, end to end and as high', () => {
      // Two garden strips of the live city, 9 m high, and the square z13 drew for the second.
      const address = '13/1310/3166';
      const strip = { heightM: 9, baseM: 0 };
      const tower = {
        ...strip,
        bid: 'tower',
        rings: [
          [
            [42947696.8, 103757939.1],
            [42947554.2, 103757799.6],
            [42947557.1, 103757796.6],
            [42947567.5, 103757807.2],
            [42947697.5, 103757938.4],
            [42947696.8, 103757939.1]
          ] as [number, number][]
        ]
      };
      const neighbour = {
        ...strip,
        rings: [
          [
            [42947782.1, 103758026.4],
            [42947696.8, 103757939.1],
            [42947697.5, 103757938.4],
            [42947704, 103757944.9],
            [42947783.4, 103758025.1],
            [42947782.1, 103758026.4]
          ] as [number, number][]
        ]
      };
      const square = {
        ...strip,
        address,
        rings: [
          [
            [42947704, 103757928],
            [42947704, 103757944],
            [42947688, 103757944],
            [42947688, 103757928],
            [42947704, 103757928]
          ] as [number, number][]
        ]
      };
      const { bid: _, ...towerBox } = tower;
      const inInput = `building tower: its old box on no lot is in the buildings tiles' input`;
      const inTile = `building tower: its old box on no lot is in the buildings tile ${address}`;

      it('passes over the square when the input has the neighbour and not the old box', () => {
        expect(keptNoLotPieces([square], [tower], [neighbour])).toEqual([]);
        // one of another height does not explain it
        const higher = { ...neighbour, heightM: 12 };
        expect(keptNoLotPieces([square], [tower], [higher])).toEqual([inTile]);
      });

      it('finds an old box in the input, whatever is beside it and whether or not it is drawn', () => {
        expect(keptNoLotPieces([square], [tower], [neighbour, towerBox])).toEqual([inInput]);
        expect(keptNoLotPieces([], [tower], [neighbour, towerBox])).toEqual([inInput]);
        // under text a hair off it still does not explain its own polygon
        const [outline] = towerBox.rings;
        const moved = {
          ...towerBox,
          rings: [outline.map(([x, y]): [number, number] => [x + 0.1, y])]
        };
        expect(keptNoLotPieces([square], [tower], [moved])).toEqual([inTile]);
        // nor under its own
        expect(keptNoLotPieces([square], [tower], [towerBox])).toEqual([inInput, inTile]);
      });
    });
  });

  describe('far lots in a buildings tile beside their own', () => {
    /** The tile north of the towers', z13 and z12, whose old polygons reach over the edge. */
    const [north13, north12] = ['13/1310/3164', '12/655/1581'];
    const old = new Map([
      [north13, new Set(['A', 'plain lot'])],
      [north12, new Set(['A', 'B'])],
      ['13/1310/3165', new Set(['A', 'B', 'C'])]
    ]);

    it('names them there with the whole lot’s row and no pieces', () => {
      const tiles = far(rows, old);
      const at = (key: string) => tiles.find((t) => `${t.z}/${t.x}/${t.y}` === key)!;
      expect(tiles.map((t) => `${t.z}/${t.x}/${t.y}`)).toEqual([
        north13,
        '13/1310/3165',
        north12,
        '12/655/1582'
      ]);
      expect(at(north13).parts.map(keys)).toEqual([['A']]);
      expect(at(north12).parts.map(keys)).toEqual([['A', 'B']]);
      const own = rowOf(at('13/1310/3165').parts[0], 'A');
      // the same place, seen from the tile above
      expect(rowOf(reread(at(north13)).parts[0], 'A')).toEqual({
        ...own,
        cy: own.cy + 16384,
        pieces: []
      });
      expect(own).toMatchObject({ parcelId: 'A', heightM: 150, hs: 2 });
      expect(faults(near(rows), tiles, rows, old)).toEqual(clean);
    });

    it('gives the row the whole lot where its buildings are in two tiles', () => {
      const split = [piece('north', 'A', [box(1000, -40000, 30)]), ...rows.slice(1)];
      const beside = new Map([['13/1311/3165', new Set(['A'])]]);
      const tiles = farTilesFromPieces(split, 13, beside);
      const row = tiles.find((t) => t.x === 1311)!.parts[0].lots[0];
      expect(row).toMatchObject({
        heightM: 150,
        boxes: [
          [30, 0],
          [150, 0]
        ]
      });
    });

    it('counts one that no far tile names', () => {
      expect(faults(near(rows), far(rows), rows, old)).toEqual({ ...clean, unnamed: 3 });
    });
  });
});

describe('parcelIdsByTile', () => {
  it('lists the lots of each buildings tile, every one the zoom draws in some tile', async () => {
    const file = 'e2e/fixtures/data/fixture-0/buildings.pmtiles';
    for (const z of [12, 13]) {
      const tiles = await parcelIdsByTile(file, z, BBOX);
      expect([...tiles.keys()].every((k) => k.startsWith(`${z}/`))).toBe(true);
      const all = new Set([...tiles.values()].flatMap((ids) => [...ids]));
      expect(all).toContain('3512006');
      expect(all.size).toBe(await parcelIdsAtZoom(file, z, BBOX));
    }
  });

  it('reads the polygons with no parcel id in grid steps', async () => {
    const polygons = await noLotPolygons('e2e/fixtures/data/fixture-0/buildings.pmtiles', 13, BBOX);
    expect(polygons.map((p) => [p.address, p.heightM, p.baseM])).toEqual([
      ['13/1310/3166', 9, 0],
      ['13/1310/3166', 6, 0]
    ]);
    // eight z15 grid steps a unit
    expect(polygons[1].rings[0][0]).toEqual([(1310 * 4096 + 1175) * 8, (3166 * 4096 + 3346) * 8]);
  });
});

describe('noLotShapes', () => {
  it("reads the shapes with no parcel id of the tiles' input in grid steps", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sfh-no-lot-shapes-'));
    const db = await miniWithFarBoxes();
    try {
      await writeInput(db, dir);
      const shapes = noLotShapes(join(dir, BUILDINGS_INPUT));
      expect(shapes.map((s) => [s.heightM, s.baseM])).toEqual([
        [9, 0],
        [6, 0]
      ]);
      // the pier whose polygon the test above reads from the tile, to a unit of it
      const [polygon] = (
        await noLotPolygons('e2e/fixtures/data/fixture-0/buildings.pmtiles', 13, BBOX)
      ).filter((p) => p.heightM === 6);
      const west = (rings: [number, number][][]) => Math.min(...rings.flat().map(([x]) => x));
      expect(Math.abs(west(shapes[1].rings) - west(polygon.rings))).toBeLessThanOrEqual(8);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/** Writes the z12 and z13 tiles' input into `dir`, and runs no tippecanoe. */
async function writeInput(db: Duck, dir: string, solidPieces?: string): Promise<void> {
  const run = async () => ({ code: 0, stdout: '', stderr: '' });
  await writeBuildingsTiles(db, dir, dir, { split: true, solidPieces }, { run });
}

/** The mini with the boxes the z12 and z13 buildings tiles draw, as a build with towers has it. */
async function miniWithFarBoxes(): Promise<Duck> {
  const lock = readLock(join(MINI, 'sources.lock.json'));
  const db = await openMiniDuck();
  await runSql(db, '50_clip.sql');
  await loadRenderBoxes(db, boxesFilesOf(lock, join(MINI, 'raw'), true)!);
  // what 70_export.sql makes of the pieces, without the neighborhoods it also writes
  await db.run(`
    CREATE OR REPLACE TABLE buildings_export AS
    SELECT parcel_id, bid, height_m, base_m, hs,
           ST_AsGeoJSON(ST_Transform(geom, 'EPSG:7131', 'EPSG:4326', always_xy := true))
             AS geojson4326
    FROM pieces`);
  await runSqlFile(db, join(import.meta.dirname, '../sql/77_low_export.sql'));
  return db;
}

const MINI_GROUND = groundFileOf(
  readLock(join(MINI, 'sources.lock.json')),
  join(MINI, 'raw'),
  true
)!;
const hasTippecanoe = !!(await which('tippecanoe'));
if (!hasTippecanoe) console.warn('[tools] tippecanoe not found: skipping the towers’ old boxes');

describe('writeMeshTiles on the mini with towers', () => {
  let dir: string;
  let db: Duck;
  /**
   * The mini's artifact with two towers: b06 on lot 3512006 beside besri, its part on no lot
   * empty, and b10, whose model misses lot 3512010; b01 replaced. `change` is SQL over it,
   * `reason` why b14's shape is not drawn, and `carried` replaced buildings whose rows draw a part
   * of a model.
   */
  async function writeWith(
    change: { buildings?: string; pieces?: string; reason?: string; carried?: string[] } = {},
    outDir: string = dir
  ) {
    const buildingsInput = join(outDir, BUILDINGS_INPUT);
    const lock = readLock(join(MINI, 'sources.lock.json'));
    const mini = solidsFilesOf(lock, join(MINI, 'raw'), true)!;
    const files = {
      buildings: join(dir, 'buildings.parquet'),
      pieces: join(dir, 'pieces.parquet'),
      fronts: join(dir, 'fronts.parquet')
    };
    const isTower = `bid IN ('b06', 'b10')`;
    // as `solids` leaves them: no front on a tower or a building it stands in for
    await db.run(`
      COPY (SELECT * FROM read_parquet('${mini.fronts}') WHERE NOT ${isTower} AND bid <> 'b01')
      TO '${files.fronts}' (FORMAT parquet)`);
    // the mini's own tower, b14, here as one whose review has today's shape drawn
    const method = `CASE WHEN ${isTower} THEN 'modelled' WHEN bid = 'b14' THEN 'parts' ELSE method END`;
    const isEmpty = `(bid = 'b01' OR (bid = 'b06' AND parcel_id IS NULL) OR parcel_id = '3512010')`;
    const kept = (column: string) => `CASE WHEN ${isEmpty} THEN ''::BLOB ELSE ${column} END`;
    const count = `(CASE WHEN ${isEmpty} THEN 0 ELSE triangles END)`;
    const carried = `bid IN (${(change.carried ?? []).map((bid) => `'${bid}'`).join() || 'NULL'})`;
    await db.run(`
      COPY (SELECT * REPLACE (
              CASE WHEN ${carried} THEN 'modelled' ELSE ${method} END AS method,
              bid = 'b01' AS replaced, ${change.pieces ?? count} AS triangles,
              ${kept('vertices')} AS vertices, ${kept('indices')} AS indices)
            FROM read_parquet('${mini.pieces}'))
      TO '${files.pieces}' (FORMAT parquet)`);
    await db.run(`
      COPY (SELECT * REPLACE (
              ${method} AS method,
              CASE WHEN bid = 'b14' THEN '${change.reason ?? 'worse'}' END AS model_reason,
              ${change.buildings ?? 'triangles'} AS triangles)
            FROM read_parquet('${mini.buildings}'))
      TO '${files.buildings}' (FORMAT parquet)`);
    return writeMeshTiles({
      db,
      files,
      groundFile: MINI_GROUND,
      outDir,
      buildingsInput,
      profile: FIXTURE_PROFILE,
      fixture: true
    });
  }
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'sfh-mesh-tiles-towers-'));
    cpSync('e2e/fixtures/data/fixture-0/buildings.pmtiles', join(dir, 'buildings.pmtiles'));
    db = await miniWithFarBoxes();
    // the input alone, with b06's part on no lot in it
    await writeInput(db, dir);
  });
  afterAll(() => {
    db?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  describe.skipIf(!hasTippecanoe)('with the buildings tiles made for them [tools]', () => {
    /** The z12 and z13, then the z14 and z15 features `writeBuildingsTiles` gives tippecanoe. */
    async function exportOf(name: string, solidPieces?: string) {
      const out = join(dir, name);
      await writeBuildingsTiles(db, out, out, { split: true, solidPieces });
      const lines = (file: string) => readFileSync(join(out, file), 'utf8').trimEnd().split('\n');
      return { out, low: lines('buildings.geojsonseq'), high: lines('boxes.geojsonseq') };
    }
    const onNoLot = (lines: string[]) =>
      lines
        .map((l) => (JSON.parse(l) as { properties: Record<string, unknown> }).properties)
        .filter((p) => p.parcelId === undefined)
        .map((p) => p.heightM);

    it('leaves a tower’s part on no lot out of z12 and z13 and keeps every other shape', async () => {
      await writeWith();
      const today = await exportOf('today');
      const made = await exportOf('made', join(dir, 'pieces.parquet'));
      // b06 is 9 m and partly on no lot; bpier, 6 m, is a pier with no lot and no tower
      expect(onNoLot(today.low)).toEqual([9, 6]);
      expect(onNoLot(made.low)).toEqual([6]);
      const isB06 = (l: string) => onNoLot([l])[0] === 9;
      expect(made.low).toEqual(today.low.filter((l) => !isB06(l)));
      expect(made.high).toEqual(today.high);

      const { counts, warnings } = await writeWith({}, made.out);
      expect(warnings).toEqual([]);
      expect(counts['mesh_tiles.far.no_lot_kept']).toBe(0);
      expect(checkV43(counts, false)).toMatchObject({ id: 'V43', ok: true });
      for (const z of [12, 13])
        expect(
          (await noLotPolygons(join(made.out, 'buildings.pmtiles'), z, BBOX)).map((p) => p.heightM)
        ).toEqual([6]);
      // the same archive with the part kept is still a failure
      const kept = await writeWith({}, today.out);
      expect(kept.counts['mesh_tiles.far.no_lot_kept']).toBe(3);
      expect(checkV43(kept.counts, false).ok).toBe(false);
    });

    it('leaves out a replaced building’s too, and nothing where no tower is drawn', async () => {
      const files = { replaced: join(dir, 'replaced.parquet'), none: join(dir, 'none.parquet') };
      for (const [name, bid] of [
        ['replaced', 'bpier'],
        ['none', '']
      ] as const)
        await db.run(`
          COPY (SELECT bid, 'prisms' AS method, bid = '${bid}' AS replaced
                FROM (SELECT DISTINCT bid FROM low_export))
          TO '${files[name]}' (FORMAT parquet)`);
      const today = await exportOf('today');
      expect(onNoLot((await exportOf('replaced', files.replaced)).low)).toEqual([9]);
      const none = await exportOf('none', files.none);
      expect({ low: none.low, high: none.high }).toEqual({ low: today.low, high: today.high });
      expect(
        readFileSync(join(none.out, 'buildings.pmtiles')).equals(
          readFileSync(join(today.out, 'buildings.pmtiles'))
        )
      ).toBe(true);
    });
  });

  it('names a tower that is not drawn, unless its review or its comparison decided it', async () => {
    const named = (counts: Record<string, number>) =>
      Object.keys(counts).filter((key) => key.startsWith('solids.modelled.not_drawn.'));
    for (const reason of ['worse', 'score'])
      expect(named((await writeWith({ reason })).counts)).toEqual([]);
    const { counts, warnings } = await writeWith({ reason: 'failed: the solids do not join' });
    expect(named(counts)).toEqual(['solids.modelled.not_drawn.failed.3512014_b14.json']);
    expect(warnings).toContain(
      '3512014_b14.json: the tower is not drawn: failed: the solids do not join'
    );
    expect(checkV43(counts, false).detail).toMatch(/3512014_b14\.json \(failed\)/);
    expect(named((await writeWith({ reason: 'open' })).counts)).toEqual([
      'solids.modelled.not_drawn.open.3512014_b14.json'
    ]);
  });

  it('writes them near and far with nothing for V43 to fault', async () => {
    const { counts, warnings } = await writeWith();
    // b06 is partly on no lot, and these buildings tiles and their input, made without its shape,
    // keep that part
    const kept = 'mesh_tiles.far.no_lot_kept';
    expect(warnings).toEqual(
      ["tiles' input", 'tile 13/1310/3166', 'tile 12/655/1583'].map(
        (place) => `building b06: its old box on no lot is in the buildings ${place}`
      )
    );
    expect(counts[kept]).toBe(3);
    expect(checkV43(counts, false).ok).toBe(false);
    counts[kept] = 0;
    expect(counts).toMatchObject({
      // as `solids` counts them: a building once, a replaced one as nothing else
      'solids.buildings': 13,
      'solids.buildings.prisms': 7,
      'solids.buildings.parts': 1,
      'solids.buildings.fitted': 2,
      'solids.buildings.fit_fell_back': 0,
      'solids.buildings.modelled': 2,
      'solids.buildings.replaced': 1,
      'solids.buildings.model_fallback': 1,
      'solids.pieces.fitted': 2,
      'solids.modelled.open': 0,
      'solids.modelled.over_limit': 0,
      'mesh_tiles.pieces.mismatched': 0,
      'mesh_tiles.pieces.emptied': 0,
      'mesh_tiles.towers': 2,
      'mesh_tiles.towers.not_whole': 0,
      'mesh_tiles.far.lots': 4,
      'mesh_tiles.far.tiles': 2,
      'mesh_tiles.far.missing': 0,
      'mesh_tiles.far.extra': 0,
      'mesh_tiles.far.collapsed': 0,
      'mesh_tiles.far.unnamed': 0,
      'mesh_tiles.lots.row_differs': 0
    });
    expect(checkV43(counts, false)).toMatchObject({ id: 'V43', ok: true });
    const lines = (await formatMeshTilesDump(join(dir, MESH_TILES_PMTILES)))
      .trimEnd()
      .split('\n')
      .map((l) => JSON.parse(l) as { z: number; parts: Record<string, unknown>[] });
    expect(lines.map((t) => t.z)).toEqual([12, 13, 14, 14, 15, 15]);
    // one tile a zoom has towers in it, b06's, and there in one part
    for (const z of [12, 13, 14, 15]) {
      const parts = lines.filter((t) => t.z === z).flatMap((t) => t.parts);
      expect(parts.filter((p) => p.normals && !p.walls)).toHaveLength(1);
      for (const p of parts) {
        const stored = ['normals', 'walls'].filter((key) => p[key]);
        const named = ['vertices', 'indices', 'lots', ...stored];
        expect(Object.keys(p)).toEqual(named);
        if (p.normals)
          expect((p.normals as string).length / 8).toBe(
            (p.vertices as string).length / 2 / MESH_VERTEX_BYTES
          );
      }
    }
  });

  it('counts a replaced building that draws a part of its model as replaced alone', async () => {
    // b02 was made of prisms and b03 from its fit; each row now holds a part of b10's model
    const { counts } = await writeWith({ carried: ['b02', 'b03'] });
    expect(counts).toMatchObject({
      'solids.buildings': 13,
      'solids.buildings.prisms': 6,
      'solids.buildings.parts': 1,
      'solids.buildings.fitted': 1,
      'solids.buildings.fit_fell_back': 0,
      'solids.buildings.modelled': 2,
      'solids.buildings.replaced': 3,
      'mesh_tiles.towers': 2,
      'mesh_tiles.towers.not_whole': 0,
      'mesh_tiles.pieces.mismatched': 0,
      'mesh_tiles.far.missing': 0,
      'mesh_tiles.far.extra': 0
    });
    const big = `CASE WHEN bid = 'b02' THEN 25001 ELSE triangles END`;
    const over = await writeWith({ carried: ['b02'], pieces: big });
    expect(over.counts['solids.modelled.over_limit']).toBe(1);
  });

  it('holds each tower to the limit', async () => {
    // the shape whole, before it is cut by lot, and a piece at a time
    const whole = await writeWith({
      buildings: `CASE WHEN bid = 'b10' THEN 25001 ELSE triangles END`
    });
    expect(whole.counts['solids.modelled.over_limit']).toBe(1);
    const pieces = await writeWith({
      pieces: `CASE WHEN bid IN ('b06', 'b10') THEN 25001 ELSE triangles END`
    });
    expect(pieces.counts['solids.modelled.over_limit']).toBe(2);
    const other = await writeWith({
      buildings: `CASE WHEN bid = 'b02' THEN 9000 ELSE triangles END`
    });
    expect(other.counts['solids.modelled.over_limit']).toBe(0);
  });
});

describe('solidsContentProblem', () => {
  let dir: string;
  let db: Duck;
  let piecesFile: string;
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'sfh-mesh-tiles-'));
    db = await openDuck();
    piecesFile = join(dir, 'pieces.parquet');
    // b14 has two boxes, the second with no height or base; bpier is on no lot.
    await db.run(`
      CREATE TABLE render_rows AS SELECT * FROM (VALUES
        ('b14', 0, '3512014', 20.0, 0.0, 0),
        ('b14', 1, '3512014', NULL, NULL, 0),
        ('bpier', 0, NULL, 12.0, 0.0, NULL),
        ('bspeck', 0, '3512001', 4.0, 0.0, 0)
      ) t(bid, k, parcel_id, height_m, base_m, hs)`);
    await db.run(`
      COPY (SELECT * FROM (VALUES
        ('3512014', 'b14', 0, 0,
         [{'k': 0, 'height_m': 20.0, 'base_m': 0.0, 'cx': 1, 'cy': 1},
          {'k': 1, 'height_m': 6.0, 'base_m': 0.0, 'cx': 1, 'cy': 1}], NULL),
        (NULL, 'bpier', 0, NULL,
         [{'k': 0, 'height_m': 12.0, 'base_m': 0.0, 'cx': 1, 'cy': 1}], NULL),
        ('3512001', 'bspeck', 0, 0,
         [{'k': 0, 'height_m': 4.0, 'base_m': 0.0, 'cx': 1, 'cy': 1}], 'collapsed')
      ) t(parcel_id, bid, ordinal, hs, boxes, fallback))
      TO '${piecesFile}' (FORMAT parquet)`);
  });
  afterAll(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const renderPieces = async (sql: string) => {
    await db.run(`CREATE OR REPLACE TABLE render_pieces AS ${sql}`);
  };

  it('passes pieces that are the render pieces, a collapsed one too, reading a missing height as 6 and base as 0', async () => {
    await renderPieces('SELECT * FROM render_rows');
    expect(await solidsContentProblem(db, piecesFile)).toBe(null);
  });

  it("stops on pieces that are not the build's render pieces", async () => {
    await renderPieces(
      `SELECT * REPLACE (CASE WHEN bid = 'b14' AND k = 0 THEN 21.0 ELSE height_m END AS height_m)
       FROM render_rows`
    );
    expect(await solidsContentProblem(db, piecesFile)).toMatch(
      /piece b14\|3512014.*run npm run pipeline -- solids$/
    );
  });

  it('stops on a changed hs', async () => {
    await renderPieces(
      `SELECT * REPLACE (CASE WHEN bid = 'bpier' THEN 2 ELSE hs END AS hs) FROM render_rows`
    );
    expect(await solidsContentProblem(db, piecesFile)).toMatch(
      /piece bpier\|~.*run npm run pipeline -- solids$/
    );
  });

  it('stops on a render piece the artifact lacks, and on an artifact piece with no render piece', async () => {
    await renderPieces(
      `SELECT * FROM render_rows UNION ALL SELECT 'bnew', 0, '3512001', 5.0, 0.0, 0`
    );
    expect(await solidsContentProblem(db, piecesFile)).toMatch(
      /piece bnew\|3512001.*run npm run pipeline -- solids$/
    );
    await renderPieces(`SELECT * FROM render_rows WHERE bid <> 'bpier'`);
    expect(await solidsContentProblem(db, piecesFile)).toMatch(
      /piece bpier\|~.*run npm run pipeline -- solids$/
    );
  });
});

describe('writeMeshTiles on the mini fixture', () => {
  let db: Duck;
  let outDir: string;
  let result: Awaited<ReturnType<typeof writeMeshTiles>>;
  beforeAll(async () => {
    outDir = mkdtempSync(join(tmpdir(), 'sfh-mesh-tiles-out-'));
    cpSync('e2e/fixtures/data/fixture-0/buildings.pmtiles', join(outDir, 'buildings.pmtiles'));
    const lock = readLock(join(MINI, 'sources.lock.json'));
    db = await miniWithFarBoxes();
    const files = solidsFilesOf(lock, join(MINI, 'raw'), true)!;
    await writeInput(db, outDir, files.pieces);
    result = await writeMeshTiles({
      db,
      files,
      groundFile: MINI_GROUND,
      outDir,
      buildingsInput: join(outDir, BUILDINGS_INPUT),
      profile: FIXTURE_PROFILE,
      fixture: true
    });
  });
  afterAll(() => {
    db?.close();
    rmSync(outDir, { recursive: true, force: true });
  });

  it('writes the archive and counts the artifact and the tiles', () => {
    expect(result.written).toBe(true);
    expect(existsSync(join(outDir, MESH_TILES_PMTILES))).toBe(true);
    expect(result.warnings).toEqual([]);
    expect(result.counts).toMatchObject({
      'solids.buildings': 13,
      'solids.pieces': 15,
      'solids.pieces.fallback': 0,
      'solids.pieces.open': 0,
      'solids.pieces.outside': 0,
      'solids.pieces.over_cap': 0,
      'solids.pieces.fallback_open': 0,
      'solids.pieces.fallback_over_cap': 0,
      'solids.buildings.no_pieces': 0,
      'solids.audit.missing': 0,
      'mesh_tiles.z14': 2,
      'mesh_tiles.z15': 2,
      'mesh_tiles.over_cap': 0,
      'mesh_tiles.over_overhang': 0,
      'mesh_tiles.pieces.collapsed': 0,
      'mesh_tiles.pieces.mismatched': 0,
      'mesh_tiles.parts_32bit': 0,
      'mesh_tiles.towers': 1,
      'mesh_tiles.towers.not_whole': 0,
      'mesh_tiles.far.lots': 1,
      'mesh_tiles.far.tiles': 2,
      'solids.pieces.fallback.collapsed': 0
    });
    expect(result.counts).toMatchObject({
      'solids.fronts': 7,
      'solids.fronts.fallback.failed': 0,
      'mesh_tiles.fronts.houses': 7,
      'mesh_tiles.fronts.pieces': 8,
      'mesh_tiles.fronts.not_polygons': 0,
      'mesh_tiles.fronts.open': 0,
      'mesh_tiles.fronts.off_pavement': 0,
      'mesh_tiles.fronts.in_neighbour': 0,
      'mesh_tiles.fronts.over_limit': 0,
      'mesh_tiles.fronts.bare': 0,
      'mesh_tiles.fronts.mismatched': 0,
      'mesh_tiles.fronts.lots_missing': 0,
      'mesh_tiles.lots.row_differs': 0
    });
    const fronts = result.counts['mesh_tiles.fronts.triangles'];
    expect(fronts).toBeGreaterThan(0);
    expect(fronts).toBeLessThan(result.counts['mesh_tiles.triangles_no_ground']);
    expect(checkV43(result.counts, false).ok).toBe(true);
    // `build` adds how many records the lock has
    expect(checkV47({ ...result.counts, 'fronts.records': 7 }, false).ok).toBe(true);
    expect(result.counts['mesh_tiles.vertices']).toBeGreaterThan(0);
    // a narrow triangle beside a front: its corners' rounding to the grid turns it by more than
    // 3°, which V43 quotes and never fails on
    expect(result.counts['mesh_tiles.triangles.normal_differs']).toBe(1);
    // every mini wall is vertical and every roof flat but b13's gable, whose slopes the tile
    // keeps, and none leaves a sliver with no area
    expect(result.counts['mesh_tiles.triangles_degenerate']).toBe(0);
    expect(result.counts['mesh_tiles.pieces.emptied']).toBe(0);
    // the mini fixture's pieces sit inside their tiles or reach a little past
    expect(result.counts['mesh_tiles.max_overhang']).toBeGreaterThanOrEqual(0);
    expect(result.counts['mesh_tiles.max_overhang']).toBeLessThanOrEqual(MESH_TILE_OVERHANG);
    expect(result.counts['mesh_tiles.skipped']).toBeUndefined();
    // gzip bytes are live-only
    expect(result.counts['mesh_tiles.bytes']).toBeUndefined();
    expect(result.counts['mesh_tiles.max_bytes_z14']).toBeUndefined();
  });

  it("counts tile triangles and today's prisms both without ground floors", async () => {
    const [artifact] = await db.all<{ triangles: number; prisms: number; noGround: number }>(
      `SELECT sum(triangles)::INTEGER AS triangles, sum(prism_triangles)::INTEGER AS prisms,
              sum(prism_triangles_no_ground)::INTEGER AS noGround
       FROM read_parquet('${join(MINI, 'raw/building-solids/pieces.parquet')}')`
    );
    const tiles = result.counts['mesh_tiles.triangles_no_ground'];
    const prisms = result.counts['mesh_tiles.prism_triangles_no_ground'];
    const fronts = result.counts['mesh_tiles.fronts.triangles'];
    expect(tiles - fronts).toBeGreaterThan(0);
    expect(tiles - fronts).toBeLessThan(artifact.triangles);
    expect(prisms).toBeLessThan(artifact.prisms);
    expect(prisms).toBe(artifact.noGround);
  });

  it('reads back: every tile decodes, keyed lots and no ground floors', async () => {
    const archive = new PMTiles(new NodeFileSource(join(outDir, MESH_TILES_PMTILES)));
    const metadata = await archive.getMetadata();
    expect(metadata).toEqual({ format: 'sfh-mesh-tile', version: 5 });
    const dump = await formatMeshTilesDump(join(outDir, MESH_TILES_PMTILES));
    const lines = dump
      .trimEnd()
      .split('\n')
      .map((l) => JSON.parse(l) as MeshTile);
    // in tile id order: the far tiles of b14's lot first, each zoom along the Hilbert curve
    expect(lines.map((t) => [t.z, t.x, t.y])).toEqual([
      [12, 655, 1583],
      [13, 1310, 3166],
      [14, 2621, 6333],
      [14, 2620, 6333],
      [15, 5242, 12667],
      [15, 5241, 12667]
    ]);
    const got = await archive.getZxy(15, 5241, 12667);
    const tile = decodeMeshTile(new Uint8Array(got!.data));
    expect(lotKeys(tile)).toContain('~bpier/0');
    expect(lotKeys(tile)).toContain('~b06/0');
    expect(downFacing(tile).atGround).toBe(0);
    // the ordinary part is welded: fewer vertices than triangles
    const [ordinary] = tile.parts;
    expect(ordinary.normals).toBeUndefined();
    expect(ordinary.vertices.length / MESH_VERTEX_BYTES).toBeLessThan(ordinary.indices.length / 3);
    await expect(formatMeshTilesDump(join(outDir, MESH_TILES_PMTILES))).resolves.toBe(dump);
  });
});

describe('near tiles kept from an earlier run', () => {
  let dir: string;
  let db: Duck;
  const mini = solidsFilesOf(readLock(join(MINI, 'sources.lock.json')), join(MINI, 'raw'), true)!;
  /** The mini's artifact with no house front: with one, nothing is kept. */
  let fronts: string;
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'sfh-mesh-tiles-kept-'));
    cpSync('e2e/fixtures/data/fixture-0/buildings.pmtiles', join(dir, 'buildings.pmtiles'));
    db = await miniWithFarBoxes();
    await writeInput(db, dir, mini.pieces);
    fronts = join(dir, 'fronts.parquet');
    await db.run(
      `COPY (FROM read_parquet('${mini.fronts}') WHERE false) TO '${fronts}' (FORMAT parquet)`
    );
  });
  afterAll(() => {
    db?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const newStore = (): string => mkdtempSync(join(dir, 'store-'));
  /** The step with the store `keptDir`; `replaced`, SQL, stands in for columns of the pieces. */
  async function written(keptDir: string, replaced?: string) {
    const pieces = join(dir, 'pieces.parquet');
    await db.run(
      `COPY (SELECT * ${replaced ? `REPLACE (${replaced})` : ''} FROM read_parquet('${mini.pieces}'))
       TO '${pieces}' (FORMAT parquet)`
    );
    const said: string[] = [];
    const keeper = { dir: keptDir, force: false, sample: 2, out: (l: string) => void said.push(l) };
    const { value, read } = await recordReads(
      { root: process.cwd(), ignore: [join(MINI, 'raw')] },
      () =>
        writeMeshTiles({
          db,
          files: { buildings: mini.buildings, pieces, fronts },
          groundFile: null,
          outDir: dir,
          buildingsInput: join(dir, BUILDINGS_INPUT),
          profile: FIXTURE_PROFILE,
          fixture: false,
          near: { keeper, code: 'test' }
        })
    );
    const file = join(dir, MESH_TILES_PMTILES);
    const dump = createHash('sha256')
      .update(await formatMeshTilesDump(file))
      .digest('hex');
    const { counts, warnings } = value;
    return { counts, warnings, read, said, bytes: readFileSync(file), dump };
  }

  it('gives the same archive and counts as it did with no store, from an empty and a filled one', async () => {
    const store = newStore();
    const made = await written(store);
    expect(made.said).toEqual(['near-tiles: 0 kept, 2 made, 0 checked again']);
    // both from the code before any tile was kept; of the tiles unzipped, as zlib builds differ
    expect(made.dump).toBe('10fb4a11767c79510e12fe648afd7f36ac082cec11b6ec8de6ca50f91a71e6ba');
    const counts = Object.entries(made.counts).filter(([name]) => !name.includes('bytes'));
    const ofCounts = canonicalJson(Object.fromEntries(counts));
    expect(createHash('sha256').update(ofCounts).digest('hex')).toBe(
      'c68abfc6adf0cd5fed54bfd9a2b5564bf67fe313a1641de7701274b70207f596'
    );
    const kept = await written(store);
    expect(kept.said).toEqual(['near-tiles: 2 kept, 0 made, 2 checked again']);
    expect(kept.bytes.equals(made.bytes)).toBe(true);
    expect(kept.counts).toEqual(made.counts);
    // no file of the store is an input of the group
    expect([made.read, kept.read]).toEqual([[], []]);
  });

  it('makes only the large tile of a piece that changed', async () => {
    const store = newStore();
    await written(store);
    const change = `CASE WHEN bid = 'b13' THEN ground_m + 1 ELSE ground_m END AS ground_m`;
    const after = await written(store, change);
    expect(after.said).toEqual(['near-tiles: 1 kept, 1 made, 1 checked again']);
    expect(after.bytes.equals((await written(newStore(), change)).bytes)).toBe(true);
  });

  it('fails V43 from a kept result as from a made one', async () => {
    const store = newStore();
    // a piece with triangles by its row and none in its mesh: no tile holds it
    const empty = (c: string) => `CASE WHEN bid = 'b13' THEN ''::BLOB ELSE ${c} END AS ${c}`;
    const faulty = `${empty('vertices')}, ${empty('indices')}`;
    const made = await written(store, faulty);
    const kept = await written(store, faulty);
    expect(kept.said).toEqual(['near-tiles: 2 kept, 0 made, 2 checked again']);
    expect(kept.counts['mesh_tiles.pieces.mismatched']).toBeGreaterThan(0);
    expect(checkV43(kept.counts, false).ok).toBe(false);
    expect(kept.counts).toEqual(made.counts);
    expect(kept.warnings).toEqual(made.warnings);
  });
});

describe('writeMeshTiles and the rows of fronts.parquet', () => {
  let db: Duck;
  let dir: string;
  const mini = solidsFilesOf(readLock(join(MINI, 'sources.lock.json')), join(MINI, 'raw'), true)!;
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'sfh-mesh-tiles-fronts-'));
    cpSync('e2e/fixtures/data/fixture-0/buildings.pmtiles', join(dir, 'buildings.pmtiles'));
    db = await miniWithFarBoxes();
    await writeInput(db, dir, mini.pieces);
  });
  afterAll(() => {
    db?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** The build with one of the two files as a query on the mini's gives it. */
  async function written(of: 'fronts' | 'pieces', select: string) {
    const file = join(dir, `${of}.parquet`);
    await db.run(
      `COPY (${select.replace('FROM it', `FROM read_parquet('${mini[of]}')`)})
       TO '${file}' (FORMAT parquet)`
    );
    return writeMeshTiles({
      db,
      files: { ...mini, [of]: file },
      groundFile: MINI_GROUND,
      outDir: dir,
      buildingsInput: join(dir, BUILDINGS_INPUT),
      profile: FIXTURE_PROFILE,
      fixture: true
    });
  }

  it.each([
    [
      'matches no piece',
      `SELECT * REPLACE (bid || 'x' AS bid) FROM it`,
      /1 rows of its front match 0 pieces/
    ],
    [
      'is there twice',
      `WITH f AS (SELECT * FROM it) FROM f UNION ALL (FROM f WHERE bid = 'b01')`,
      /piece b01\|3512001: 2 rows of its front match 1 pieces/
    ],
    [
      "is missing for one of a house's pieces",
      `SELECT * FROM it WHERE bid <> 'b06' OR parcel_id IS NOT NULL`,
      /piece b06\|~: 0 rows of its front match 1 pieces/
    ],
    [
      'has no level',
      `SELECT * REPLACE (CASE WHEN bid <> 'b02' THEN level_m END AS level_m) FROM it`,
      /piece b02\|\w+: its front has no level/
    ],
    [
      'has no mesh',
      `SELECT * REPLACE (CASE WHEN bid <> 'b03' THEN front_faces END AS front_faces) FROM it`,
      /piece b03\|\w+: its front has no mesh/
    ]
  ])('stops when a row %s', async (_what, select, problem) => {
    const run = written('fronts', select);
    await expect(run).rejects.toThrow(problem);
    await expect(run).rejects.toThrow(/run npm run pipeline -- solids$/);
  });

  it('judges a house with pieces in two zoom 14 tiles once', async () => {
    const { counts } = await written(
      'pieces',
      `SELECT * REPLACE (CASE WHEN bid = 'b06' AND parcel_id IS NULL THEN tile_x + 1 ELSE tile_x END
                         AS tile_x) FROM it`
    );
    expect(counts['mesh_tiles.fronts.houses']).toBe(7);
    // `build` adds how many records the lock has
    expect(checkV47({ ...counts, 'fronts.records': 7 }, false).ok).toBe(true);
  });

  it('counts a neighbour whose shape is no polygon', async () => {
    await db.run(`CREATE TABLE kept AS FROM buildings`);
    await db.run(`UPDATE buildings SET geom = ST_Boundary(geom) WHERE bid = 'b10'`);
    try {
      const { counts } = await written('fronts', 'SELECT * FROM it');
      expect(counts['mesh_tiles.fronts.not_polygons']).toBe(1);
    } finally {
      await db.run('DROP TABLE buildings');
      await db.run('ALTER TABLE kept RENAME TO buildings');
    }
  });
});

describe("the mini's golden mesh tiles", () => {
  /** The artifact's pieces in file order: which lot key and place in its lot each piece takes. */
  let artifact: {
    parcel_id: string | null;
    bid: string;
    ordinal: number;
    fallback: string | null;
  }[];
  beforeAll(async () => {
    const db = await openDuck();
    try {
      artifact = await db.all(
        `SELECT parcel_id, bid, ordinal, fallback
         FROM read_parquet('${join(MINI, 'raw/building-solids/pieces.parquet')}')`
      );
    } finally {
      db.close();
    }
  });

  /** A golden file of the mini's build: the mesh tile dump as decoded tiles. */
  const golden = (name: string): MeshTile[] =>
    readFileSync(join(MINI, 'golden', name), 'utf8')
      .trimEnd()
      .split('\n')
      .map((l) => {
        const t = JSON.parse(l) as {
          z: number;
          x: number;
          y: number;
          extent: number;
          parts: { vertices: string; indices: number[]; lots: MeshTileLot[] }[];
        };
        return {
          ...t,
          parts: t.parts.map((p) => ({
            vertices: new Uint8Array(Buffer.from(p.vertices, 'hex')),
            indices: Uint32Array.from(p.indices),
            lots: p.lots
          }))
        };
      });

  interface TilePiece {
    /** The lot key the piece is filed under: its parcel id, else `~<bid>/<ordinal>`. */
    lot: string;
    tile: MeshTile;
    part: MeshTile['parts'][number];
    firstVertex: number;
    vertexCount: number;
  }

  /** A building's drawn pieces in the z15 tiles, found through the artifact's piece order. */
  function piecesOf(tiles: MeshTile[], bid: string): TilePiece[] {
    const placeInLot = new Map<string, number>();
    const out: TilePiece[] = [];
    for (const r of artifact) {
      if (r.fallback === 'collapsed') continue;
      const lot = r.parcel_id ?? `~${r.bid}/${r.ordinal}`;
      const k = placeInLot.get(lot) ?? 0;
      placeInLot.set(lot, k + 1);
      if (r.bid !== bid) continue;
      for (const tile of tiles.filter((t) => t.z === 15))
        for (const part of tile.parts) {
          const entry = part.lots.find((l) => l.key === lot);
          if (entry) out.push({ lot, tile, part, ...entry.pieces[k] });
        }
    }
    return out;
  }

  /** The unit normal's z of each of a piece's triangles, in metres (x, y-south, z frame). */
  function normalsZ(p: TilePiece): number[] {
    const unit = tileUnitMetres(15, p.tile.y, GRID_EXTENT);
    const end = p.firstVertex + p.vertexCount;
    const out: number[] = [];
    for (let i = 0; i < p.part.indices.length; i += 3) {
      const ids = [0, 1, 2].map((k) => p.part.indices[i + k]);
      if (ids.some((v) => v < p.firstVertex || v >= end)) continue;
      const [a, b, c] = ids.map((v) => {
        const t = vertexAt(p.part, v);
        return [t.x * unit, t.y * unit, t.zDm / 10];
      });
      const [u, w] = [b.map((x, k) => x - a[k]), c.map((x, k) => x - a[k])];
      const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
      const length = Math.hypot(...n);
      if (length > 0) out.push(n[2] / length);
    }
    return out;
  }

  it('draws b13 with sloped roof faces and b06 as two pieces', () => {
    const d = golden('mesh-tiles.decoded.json');
    expect(
      piecesOf(d, 'b13')
        .flatMap(normalsZ)
        .filter((z) => z > 0.1 && z < 0.99).length
    ).toBeGreaterThanOrEqual(2);
    // the lot's piece is its body and its front, the strip on no lot a body alone
    expect(
      piecesOf(d, 'b06')
        .map((p) => p.lot)
        .sort()
    ).toEqual(['3512006', '3512006', '~b06/0']);
  });
});

describe('writeMeshTiles with an artifact that has nothing to draw', () => {
  it('writes no archive and warns that the manifest has no mesh tiles', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sfh-mesh-tiles-collapsed-'));
    const lock = readLock(join(MINI, 'sources.lock.json'));
    const db = await openMiniDuck();
    try {
      await runSql(db, '50_clip.sql');
      await loadRenderBoxes(db, boxesFilesOf(lock, join(MINI, 'raw'), true)!);
      const mini = solidsFilesOf(lock, join(MINI, 'raw'), true)!;
      // every piece collapsed and no tower: the artifact is the build's, with no mesh to draw
      const pieces = join(dir, 'pieces.parquet');
      await db.run(
        `COPY (SELECT * REPLACE ('collapsed' AS fallback, 'prisms' AS method,
                 ''::BLOB AS vertices, ''::BLOB AS indices)
               FROM read_parquet('${mini.pieces}'))
         TO '${pieces}' (FORMAT parquet)`
      );
      const fronts = join(dir, 'fronts.parquet');
      await db.run(
        `COPY (SELECT * FROM read_parquet('${mini.fronts}') WHERE false) TO '${fronts}' (FORMAT parquet)`
      );
      const result = await writeMeshTiles({
        db,
        files: { buildings: mini.buildings, pieces, fronts },
        groundFile: null,
        outDir: dir,
        buildingsInput: join(dir, BUILDINGS_INPUT),
        profile: FIXTURE_PROFILE,
        fixture: true
      });
      expect(result.written).toBe(false);
      expect(existsSync(join(dir, MESH_TILES_PMTILES))).toBe(false);
      expect(result.warnings).toEqual([
        'building-solids artifact has no piece to draw: mesh-tiles.pmtiles not written'
      ]);
      expect(result.counts['mesh_tiles.pieces.collapsed']).toBe(15);
      expect(checkV47(result.counts, false).detail).toBe('no house fronts');
      // with houses in it, the check needs the ground
      await expect(
        writeMeshTiles({
          db,
          files: { ...mini, pieces },
          groundFile: null,
          outDir: dir,
          buildingsInput: join(dir, BUILDINGS_INPUT),
          profile: FIXTURE_PROFILE,
          fixture: true
        })
      ).rejects.toThrow('building-solids has house fronts, and the lock no ground to hold them to');
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('warns about nothing without an artifact', async () => {
    const db = await openDuck();
    try {
      const none = await writeMeshTiles({
        db,
        files: null,
        groundFile: null,
        outDir: tmpdir(),
        buildingsInput: join(tmpdir(), BUILDINGS_INPUT),
        profile: FIXTURE_PROFILE,
        fixture: true
      });
      expect(none).toEqual({ written: false, counts: {}, warnings: [] });
    } finally {
      db.close();
    }
  });
});

describe('build and the building-solids lock entry', () => {
  it('stops before writing anything when the solids were derived from other parcels', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sfh-mesh-tiles-stale-'));
    const outRoot = mkdtempSync(join(tmpdir(), 'sfh-mesh-tiles-stale-out-'));
    try {
      cpSync(MINI, root, { recursive: true });
      const lockPath = join(root, 'sources.lock.json');
      const lock = readLock(lockPath);
      const entry = lock.sources.find((s) => s.id === 'building-solids')!;
      entry.upstreamVersion = entry.upstreamVersion.replace(
        /datasf-parcels=[0-9a-f]{12}/,
        'datasf-parcels=000000000000'
      );
      writeLock(lockPath, lock);
      const run = build({
        lockPath,
        rawDir: join(root, 'raw'),
        rawByName: true,
        outRoot,
        derivedRoot: join(outRoot, 'derived'),
        datasetVersion: 'fixture-0',
        builtAt: '2026-10-10T00:00:00.000Z',
        skipTiles: true
      });
      await expect(run).rejects.toBeInstanceOf(BuildError);
      await expect(run).rejects.toThrow(/datasf-parcels.*run npm run pipeline -- solids$/);
      expect(existsSync(join(outRoot, 'fixture-0'))).toBe(false);
      expect(readFileSync(lockPath, 'utf8')).toContain('datasf-parcels=000000000000');
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(outRoot, { recursive: true, force: true });
    }
  });
});

describe('build with --skip-tiles', () => {
  it('writes no mesh tiles and says the step was skipped', async () => {
    const outRoot = mkdtempSync(join(tmpdir(), 'sfh-mesh-tiles-skip-out-'));
    try {
      const { outDir } = await build({
        lockPath: join(MINI, 'sources.lock.json'),
        rawDir: join(MINI, 'raw'),
        rawByName: true,
        outRoot,
        derivedRoot: join(outRoot, 'derived'),
        datasetVersion: 'fixture-0',
        builtAt: '2026-10-10T00:00:00.000Z',
        skipTiles: true
      });
      const report = JSON.parse(readFileSync(join(outDir, 'report.json'), 'utf8')) as {
        counts: Record<string, number>;
      };
      expect(report.counts['mesh_tiles.skipped']).toBe(1);
      expect(Object.keys(report.counts).filter((k) => /^(solids|mesh_tiles)\./.test(k))).toEqual([
        'mesh_tiles.skipped'
      ]);
      expect(existsSync(join(outDir, MESH_TILES_PMTILES))).toBe(false);
    } finally {
      rmSync(outRoot, { recursive: true, force: true });
    }
  });
});

describe('countDropped', () => {
  const zero = (): Record<string, number> => ({
    'mesh_tiles.triangles_degenerate': 0,
    'mesh_tiles.pieces.emptied': 0
  });
  /** The row with its mesh's triangles all of zero area: three corners on one line. */
  const slivers = (p: ArtifactPieceRow): ArtifactPieceRow => ({
    ...p,
    mesh: {
      x: Int32Array.from([X0, X0 + 10, X0 + 20]),
      y: Int32Array.from([Y0, Y0, Y0]),
      zDm: Uint16Array.from([10, 10, 10]),
      normals: new Int8Array(9),
      gradient: Uint8Array.from([255, 255, 255]),
      indices: Uint32Array.from([0, 1, 2, 2, 1, 0])
    }
  });

  it('counts the zero-area triangles and a piece left with nothing to draw', () => {
    const counts = zero();
    countDropped(counts, threeLots[0]);
    expect(counts).toEqual(zero());
    const emptied = slivers(piece('bs', 'L8', [box(100, 100)]));
    countDropped(counts, emptied);
    expect(counts).toEqual({
      'mesh_tiles.triangles_degenerate': 2,
      'mesh_tiles.pieces.emptied': 1
    });
    // it goes into no tile
    expect(meshTilesFromPieces([emptied])).toEqual([]);
  });

  it('counts nothing for a collapsed piece', () => {
    const counts = zero();
    countDropped(counts, collapsed('bx', 'L1'));
    countDropped(counts, { ...slivers(threeLots[0]), fallback: 'collapsed' });
    expect(counts).toEqual(zero());
  });
});

describe('countPieceFlaws', () => {
  const box = (x0: number, x1: number): GridBox => ({
    rings: [
      [
        [x0, 0],
        [x1, 0],
        [x1, 10],
        [x0, 10]
      ]
    ],
    baseM: 0,
    heightM: 10
  });
  const closed = prismsSolid([box(0, 10)]);
  const open = { ...closed, indices: closed.indices.slice(0, -3) };
  // 6,000 boxes of 12 triangles: over the 65,536 cap, each box closed
  const overCap = prismsSolid(Array.from({ length: 6000 }, (_, i) => box(20 * i, 20 * i + 10)));
  const zero = (): Record<string, number> => ({
    'solids.pieces.open': 0,
    'solids.pieces.over_cap': 0,
    'solids.pieces.fallback_open': 0,
    'solids.pieces.fallback_over_cap': 0
  });

  it('counts a piece that kept its mesh as open or over the cap', () => {
    const counts = zero();
    countPieceFlaws(counts, { fallback: null, mesh: open });
    countPieceFlaws(counts, { fallback: null, mesh: overCap });
    countPieceFlaws(counts, { fallback: null, mesh: closed });
    expect(counts).toEqual({
      'solids.pieces.open': 1,
      'solids.pieces.over_cap': 1,
      'solids.pieces.fallback_open': 0,
      'solids.pieces.fallback_over_cap': 0
    });
  });

  it("counts a fallback piece's own prisms apart", () => {
    const counts = zero();
    countPieceFlaws(counts, { fallback: 'open', mesh: open });
    countPieceFlaws(counts, { fallback: 'triangles', mesh: overCap });
    countPieceFlaws(counts, { fallback: 'coverage', mesh: closed });
    countPieceFlaws(counts, {
      fallback: 'collapsed',
      mesh: { ...closed, indices: new Uint32Array(0) }
    });
    expect(counts).toEqual({
      'solids.pieces.open': 0,
      'solids.pieces.over_cap': 0,
      'solids.pieces.fallback_open': 1,
      'solids.pieces.fallback_over_cap': 1
    });
  });
});
