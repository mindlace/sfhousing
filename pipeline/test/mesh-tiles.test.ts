import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PMTiles } from 'pmtiles';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  GRID_EXTENT,
  MAX_LOTS_PER_PART,
  MESH_TILE_OVERHANG,
  MESH_VERTEX_BYTES,
  decodeMeshTile,
  encodeMeshTile,
  gridTileOf,
  type MeshTile,
  type MeshTileLot
} from '../../src/lib/data/mesh-tile';
import { groundFloorTriangles, prismsSolid, type GridBox } from '../../src/lib/solids/piece';
import { FIXTURE_PROFILE } from '../config';
import { openDuck, type Duck } from '../lib/duck';
import { readLock, writeLock } from '../lib/lock';
import { NodeFileSource } from '../lib/pmtiles-file';
import { solidsFilesOf } from '../lib/solids/artifact';
import { runSql } from '../lib/sql';
import { BuildError, build } from '../steps/build';
import { loadRenderBoxes } from '../steps/render-boxes';
import { boxesFilesOf } from '../lib/lidar/artifact';
import { MINI, openMiniDuck } from './helpers';
import { tileUnitMetres } from '../../src/lib/data/mesh-grid';
import { weldPiece } from '../lib/mesh-weld';
import {
  MESH_TILES_PMTILES,
  checkTilePieces,
  countPieceFlaws,
  countWeldDrops,
  formatMeshTilesDump,
  meshTilesFromPieces,
  pieceOverhang,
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
        normalDiffers: 0,
        problems: []
      });
  });

  it('names the pieces of a lot whose rows come in another order', () => {
    const swapped = [...spread, twoBuildingsOnL2[1], twoBuildingsOnL2[0], raisedPart];
    const z15 = decoded.find((t) => t.z === 15 && t.x === 5240 && t.y === 12662)!;
    const r = checkTilePieces(z15, swapped);
    expect(r.mismatched).toBe(2);
    expect(r.problems).toEqual([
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
    const lock = readLock(join(MINI, 'sources.lock.json'));
    db = await openMiniDuck();
    await runSql(db, '50_clip.sql');
    await loadRenderBoxes(db, boxesFilesOf(lock, join(MINI, 'raw'), true)!);
    result = await writeMeshTiles({
      db,
      files: solidsFilesOf(lock, join(MINI, 'raw'), true),
      outDir,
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
      'solids.buildings': 12,
      'solids.pieces': 14,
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
      'solids.pieces.fallback.collapsed': 0
    });
    // welded: fewer vertices than triangles
    expect(result.counts['mesh_tiles.vertices']).toBeGreaterThan(0);
    expect(result.counts['mesh_tiles.vertices']).toBeLessThan(
      result.counts['mesh_tiles.triangles_no_ground']
    );
    // every mini wall is vertical and every roof flat but b13's gable, whose slopes the tile
    // keeps; the mini mesher leaves two slivers in bpier and the front strip's union three in
    // b02, where the strip's face meets the fit's wall (the cut's faces merged, b06 has none)
    expect(result.counts['mesh_tiles.triangles.normal_differs']).toBe(0);
    expect(result.counts['mesh_tiles.triangles_degenerate']).toBe(5);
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
    expect(tiles).toBeGreaterThan(0);
    expect(tiles).toBeLessThan(artifact.triangles);
    expect(prisms).toBeLessThan(artifact.prisms);
    expect(prisms).toBe(artifact.noGround);
  });

  it('reads back: every tile decodes, keyed lots and no ground floors', async () => {
    const archive = new PMTiles(new NodeFileSource(join(outDir, MESH_TILES_PMTILES)));
    const metadata = await archive.getMetadata();
    expect(metadata).toEqual({ format: 'sfh-mesh-tile', version: 2 });
    const dump = await formatMeshTilesDump(join(outDir, MESH_TILES_PMTILES));
    const lines = dump
      .trimEnd()
      .split('\n')
      .map((l) => JSON.parse(l) as MeshTile);
    // in tile id order: z14 first, each zoom along the Hilbert curve
    expect(lines.map((t) => [t.z, t.x, t.y])).toEqual([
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
    await expect(formatMeshTilesDump(join(outDir, MESH_TILES_PMTILES))).resolves.toBe(dump);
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
    expect(
      piecesOf(d, 'b06')
        .map((p) => p.lot)
        .sort()
    ).toEqual(['3512006', '~b06/0']);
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
      // every piece collapsed: the artifact is the build's, with no mesh to draw
      const pieces = join(dir, 'pieces.parquet');
      await db.run(
        `COPY (SELECT * REPLACE ('collapsed' AS fallback, ''::BLOB AS vertices, ''::BLOB AS indices)
               FROM read_parquet('${mini.pieces}'))
         TO '${pieces}' (FORMAT parquet)`
      );
      const result = await writeMeshTiles({
        db,
        files: { buildings: mini.buildings, pieces },
        outDir: dir,
        profile: FIXTURE_PROFILE,
        fixture: true
      });
      expect(result.written).toBe(false);
      expect(existsSync(join(dir, MESH_TILES_PMTILES))).toBe(false);
      expect(result.warnings).toEqual([
        'building-solids artifact has no piece to draw: mesh-tiles.pmtiles not written'
      ]);
      expect(result.counts['mesh_tiles.pieces.collapsed']).toBe(14);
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
        outDir: tmpdir(),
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
        profile: FIXTURE_PROFILE,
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
        profile: FIXTURE_PROFILE,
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

describe('countWeldDrops', () => {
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
    countWeldDrops(counts, threeLots[0]);
    expect(counts).toEqual(zero());
    const emptied = slivers(piece('bs', 'L8', [box(100, 100)]));
    countWeldDrops(counts, emptied);
    expect(counts).toEqual({
      'mesh_tiles.triangles_degenerate': 2,
      'mesh_tiles.pieces.emptied': 1
    });
    // it goes into no tile
    expect(meshTilesFromPieces([emptied])).toEqual([]);
  });

  it('counts nothing for a collapsed piece', () => {
    const counts = zero();
    countWeldDrops(counts, collapsed('bx', 'L1'));
    countWeldDrops(counts, { ...slivers(threeLots[0]), fallback: 'collapsed' });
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
