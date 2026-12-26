import { describe, expect, it } from 'vitest';
import {
  MESH_VERTEX_BYTES,
  decodeMeshTile,
  encodeMeshTile,
  type MeshTile,
  type MeshTileLot,
  type MeshTilePiece
} from '../../data/mesh-tile';
import { groundUnder } from '$lib/data/ground-codec';
import { FRONT_FOOT_DM } from '$lib/data/front-faces';
import { hillGrid, offset, RUSSIAN_HILL, square } from '../test/hill-grid';
import { tileMeshFromMeshTile } from './mesh-tile';
import { readGroundBits } from './ground-bits';
import { lngLatToTile } from './test/fixture-tiles';
import { HOUSE_AT, HOUSE_TOP_M, houseTile, type HouseOptions } from './test/front-tile';
import {
  featureIn,
  groundVertices,
  meshTileOf,
  noGroundBits,
  ringInTile
} from './test/ground-vertices';
import { transferables } from './worker-core';

function lot(
  key: string,
  parcelId: string | null,
  firstVertex: number,
  vertexCount: number
): MeshTileLot {
  return {
    key,
    parcelId,
    cx: 12.25,
    cy: -3.5,
    heightM: 14.5,
    hs: parcelId === null ? null : 3,
    boxes: [
      [14.5, 0],
      [6, 2.5]
    ],
    pieces: [{ firstVertex, vertexCount, groundM: 12.5, groundMinM: null }]
  };
}

/**
 * GPU vertices whose lot is `lots[i]` for vertex i: x, y, z and gradient from the seed, bytes 8
 * to 10 zero as the codec requires.
 */
function vertexBytes(lots: number[], seed: number): Uint8Array {
  const bytes = new Uint8Array(lots.length * MESH_VERTEX_BYTES);
  const view = new DataView(bytes.buffer);
  lots.forEach((lotIndex, i) => {
    const at = i * MESH_VERTEX_BYTES;
    view.setInt16(at, seed * 100 - i * 37, true);
    view.setInt16(at + 2, seed * 50 + i * 13, true);
    view.setUint16(at + 4, seed + i * 9, true);
    view.setUint16(at + 6, lotIndex, true);
    view.setUint8(at + 11, (seed * 3 + i * 40) & 255);
  });
  return bytes;
}

const sample: MeshTile = {
  z: 15,
  x: 5241,
  y: 12663,
  extent: 8192,
  parts: [
    {
      vertices: vertexBytes([0, 0, 0, 1, 1, 1], 1),
      indices: new Uint16Array([0, 1, 2, 3, 4, 5]),
      lots: [lot('3512014', '3512014', 0, 3), lot('~15/5241/12663/0', null, 3, 3)]
    },
    {
      vertices: vertexBytes([0, 0, 0], 9),
      indices: new Uint16Array([0, 1, 2]),
      lots: [lot('0001/002', '0001002', 0, 3)]
    }
  ]
};

describe('tileMeshFromMeshTile', () => {
  it("hands the codec's parts to the layer as TileMeshData", () => {
    const d = tileMeshFromMeshTile(encodeMeshTile(sample), { z: 15, x: 5241, y: 12663 });
    expect({ z: d.z, x: d.x, y: d.y, extent: d.extent }).toEqual({
      z: 15,
      x: 5241,
      y: 12663,
      extent: 8192
    });
    expect(d.parts).toHaveLength(2);
    d.parts.forEach((p, i) => {
      expect(p.vertices).toBeInstanceOf(ArrayBuffer);
      expect(new Uint8Array(p.vertices)).toEqual(sample.parts[i].vertices);
      expect(Array.from(p.indices)).toEqual(Array.from(sample.parts[i].indices));
      expect(p.indices).toBeInstanceOf(Uint16Array);
    });
    expect(d.parts[0].lots[0]).not.toHaveProperty('pieces');
    expect(d.parts[0].lots).toEqual([
      {
        key: '3512014',
        parcelId: '3512014',
        cx: 12.25,
        cy: -3.5,
        heightM: 14.5,
        hs: 3,
        boxes: [
          [14.5, 0],
          [6, 2.5]
        ]
      },
      {
        key: '~15/5241/12663/0',
        parcelId: null,
        cx: 12.25,
        cy: -3.5,
        heightM: 14.5,
        hs: null,
        boxes: [
          [14.5, 0],
          [6, 2.5]
        ]
      }
    ]);
    // Every part's triangles, not only the first's.
    expect(d.triangles).toBe(sample.parts.reduce((n, p) => n + p.indices.length / 3, 0));
    expect(d.triangles).toBe(3);
  });

  it('gives every part buffers of its own, so the transfer list holds no buffer twice', () => {
    const d = tileMeshFromMeshTile(encodeMeshTile(sample), { z: 15, x: 5241, y: 12663 });
    const list = transferables(d);
    expect(list).toHaveLength(4);
    expect(new Set(list).size).toBe(4);
    for (const p of d.parts) {
      expect(p.indices.byteOffset).toBe(0);
      expect(p.indices.buffer.byteLength).toBe(p.indices.byteLength);
    }
    expect(d.parts[0].vertices.byteLength).toBe(sample.parts[0].vertices.byteLength);
  });

  it("gives a tower's normals buffers of their own", () => {
    const normals = Int8Array.from([127, 0, 0, 0, 0, -127, 0, 0, 0, 0, 127, 0]);
    const tower = { ...sample.parts[1], normals };
    const parts = [sample.parts[0], tower, tower];
    const d = tileMeshFromMeshTile(encodeMeshTile({ ...sample, parts }), sample);
    expect(Object.keys(d.parts[0]).sort()).toEqual(['indices', 'lots', 'vertices']);
    for (const p of d.parts.slice(1)) {
      expect(p.normals).toBeInstanceOf(ArrayBuffer);
      expect(new Int8Array(p.normals!)).toEqual(normals);
    }
    const list = transferables(d);
    expect(list).toHaveLength(8);
    expect(new Set(list).size).toBe(8);
  });

  it('refuses a tile that is not the one asked for', () => {
    expect(() => tileMeshFromMeshTile(encodeMeshTile(sample), { z: 15, x: 1, y: 1 })).toThrow(
      /mesh tile: /
    );
    expect(() =>
      tileMeshFromMeshTile(encodeMeshTile(sample), { z: 14, x: 5241, y: 12663 })
    ).toThrow(/mesh tile: /);
  });

  it('throws the codec error for a malformed tile', () => {
    const bytes = encodeMeshTile(sample);
    expect(() => tileMeshFromMeshTile(bytes.slice(0, 40), { z: 15, x: 5241, y: 12663 })).toThrow(
      /mesh tile: truncated/
    );
    const bad = bytes.slice();
    bad[0] = 0;
    expect(() => tileMeshFromMeshTile(bad, { z: 15, x: 5241, y: 12663 })).toThrow(
      /mesh tile: bad magic/
    );
  });
});

describe('tileMeshFromMeshTile on the ground', () => {
  /** A grid so wide that the ground drawn far off is the slope itself in the middle. */
  const WIDE = { spanM: 6000 };
  it.each([13, 12])('stands a far piece at z%i by the ground of its own place', (z) => {
    const ref = lngLatToTile(RUSSIAN_HILL, z);
    // 1 in 5 east: a tile read at another extent would put the piece on other ground
    const grid = hillGrid((e) => 100 + e / 5, WIDE);
    const feature = featureIn(ref, 16384, 'a', [square(0, 0, 40)], { groundM: 99, groundMinM: 95 });
    const [part] = tileMeshFromMeshTile(meshTileOf(ref, [feature]), ref, grid).parts;
    const bits = groundVertices(part);
    expect(new Set(bits.filter((b) => b.z > 0).map((b) => b.standM))).toEqual(new Set([99]));
    expect(new Set(bits.filter((b) => b.z === 0).map((b) => b.standM))).toEqual(new Set([85]));
    // its west and east walls stand 20 m either side of the middle; a z12 step is 0.5 m
    const grounds = bits.map((b) => b.groundM);
    expect(Math.abs(Math.min(...grounds) - 96)).toBeLessThanOrEqual(0.2);
    expect(Math.abs(Math.max(...grounds) - 104)).toBeLessThanOrEqual(0.2);
  });

  const tile = lngLatToTile(RUSSIAN_HILL, 15);
  const box = square(0, 0, 20);
  const bitsOf = (features: ReturnType<typeof featureIn>[], grid = hillGrid(() => 78)) =>
    tileMeshFromMeshTile(meshTileOf(tile, features), tile, grid).parts.flatMap(groundVertices);

  it('stands a tile piece on its stored ground and its feet 10 m under the lowest', () => {
    const bits = bitsOf([featureIn(tile, 8192, 'a', [box], { groundM: 80, groundMinM: 74.5 })]);
    expect(bits.some((b) => b.z === 0) && bits.some((b) => b.z > 0)).toBe(true);
    expect(bits.filter((b) => b.z === 0).every((b) => b.standM === 64.5)).toBe(true);
    expect(bits.filter((b) => b.z > 0).every((b) => b.standM === 80)).toBe(true);
    expect(bits.every((b) => b.groundM === 78)).toBe(true);
  });

  it('stands each piece on its own ground', () => {
    const bits = bitsOf([
      featureIn(tile, 8192, 'a', [box], { groundM: 80, groundMinM: 74.5 }),
      featureIn(tile, 8192, 'b', [square(40, 0, 20)], { groundM: 91, groundMinM: 90 })
    ]);
    const roofs = [0, 1].map((lot) => bits.filter((b) => b.lot === lot && b.z > 0));
    expect(roofs.map((r) => [...new Set(r.map((b) => b.standM))])).toEqual([[80], [91]]);
  });

  it('stands a piece with no stored ground on the ground under its footprint', () => {
    for (const stored of [{}, { groundM: 80 }, { groundMinM: 74.5 }]) {
      const bits = bitsOf([featureIn(tile, 8192, 'a', [box], stored)]);
      expect(bits.filter((b) => b.z === 0).every((b) => b.standM === 68)).toBe(true);
      expect(bits.filter((b) => b.z > 0).every((b) => b.standM === 78)).toBe(true);
    }
  });

  it.each([
    ['a box over another', [[square(0, 0, 40)], [square(8, 0, 16)]], [0, 20], 0],
    ['two that share a wall', [[square(-10, 0, 20)], [square(10, 0, 20)]], [0, 0], 0],
    ['a court', [[square(0, 0, 40), square(6, 0, 24).reverse()]], [0], 0],
    ['a box with no foot', [[square(0, 0, 40)]], [5], 0],
    ['a shed', [[square(1, 1, 1)]], [0], 0.3]
  ])('finds the footprint of %s in its mesh', (_, boxes, bases, slackM) => {
    const grid = hillGrid((e, n) => 100 + e / 3 + 4 * Math.sin(n / 9), WIDE);
    const bits = bitsOf(
      boxes.map((rings, i) =>
        featureIn(tile, 8192, 'a', rings, { baseM: bases[i], heightM: bases[i] + 20 })
      ),
      grid
    );
    const onGround = boxes.filter((_rings, i) => bases[i] === Math.min(...bases));
    const under = groundUnder(grid, onGround.flat());
    const [roof] = new Set(bits.filter((b) => b.z > 0).map((b) => b.standM));
    expect(Math.abs(roof - under.medianM)).toBeLessThanOrEqual(0.051 + slackM);
    for (const b of bits.filter((v) => v.z === 0))
      expect(Math.abs(b.standM - (under.minM - 10))).toBeLessThanOrEqual(0.051 + slackM);
  });

  /** A corner: metres east and north of the place, metres above the building's base. */
  type Corner = [number, number, number];
  type Solid = Partial<Pick<MeshTilePiece, 'groundM' | 'groundMinM'>> & {
    corners: Corner[];
    faces: number[][];
  };
  /** Solids given corner by corner, one lot a solid, as the worker stands them. */
  const standSolids = (solids: Solid[], grid: ReturnType<typeof hillGrid>) => {
    const bytes = new Uint8Array(solids.flatMap((s) => s.corners).length * MESH_VERTEX_BYTES);
    const dv = new DataView(bytes.buffer);
    const indices: number[] = [];
    let firstVertex = 0;
    const lots = solids.map(({ corners, faces, groundM = null, groundMinM = null }, i) => {
      const points = ringInTile(
        corners.map(([e, n]) => offset(e, n)),
        tile,
        8192
      );
      points.forEach(({ x, y }, c) => {
        const at = (firstVertex + c) * MESH_VERTEX_BYTES;
        dv.setInt16(at, x, true);
        dv.setInt16(at + 2, y, true);
        dv.setUint16(at + 4, Math.round(corners[c][2] * 10), true);
        dv.setUint16(at + 6, i, true);
      });
      indices.push(...faces.flat().map((c) => firstVertex + c));
      const piece = { firstVertex, vertexCount: corners.length, groundM, groundMinM };
      firstVertex += corners.length;
      return { ...lot(`s${i}`, null, 0, 0), pieces: [piece] };
    });
    const parts = [{ vertices: bytes, indices: new Uint16Array(indices), lots }];
    const encoded = encodeMeshTile({ ...tile, extent: 8192, parts }).slice();
    return tileMeshFromMeshTile(encoded, tile, grid).parts.flatMap(groundVertices);
  };
  /** 20 m square, 4 m high on its west side, its roof running down to 0 along its east side. */
  const leanTo = (east = 0): Omit<Solid, 'groundM' | 'groundMinM'> => ({
    corners: [
      [east - 10, 10, 0],
      [east - 10, -10, 0],
      [east - 10, 10, 4],
      [east - 10, -10, 4],
      [east + 10, 10, 0],
      [east + 10, -10, 0]
    ],
    faces: [
      [2, 4, 5], // the roof
      [2, 5, 3],
      [0, 3, 1], // the west wall
      [0, 2, 3],
      [0, 4, 2], // the north and south walls
      [1, 3, 5]
    ]
  });

  it.each([
    ['below the base', 80, 78],
    ['above the base', 76, 76]
  ])('keeps a roof that runs down to 0 on ground %s', (_, groundM, cornerM) => {
    // 78 m under the roof's low side, 74 m under the high one
    const grid = hillGrid((e) => 76 + e / 5, WIDE);
    const bits = standSolids([{ ...leanTo(), groundM, groundMinM: 74 }], grid);
    const roofFoot = bits.slice(4);
    expect(roofFoot.map((b) => b.z)).toEqual([0, 0]);
    for (const b of roofFoot) expect(Math.abs(b.standM - cornerM)).toBeLessThanOrEqual(0.11);
    // the walls beside it still run down to the foot
    expect(bits.slice(0, 2).map((b) => [b.z, b.standM])).toEqual([
      [0, 64],
      [0, 64]
    ]);
    expect(bits.slice(2, 4).map((b) => b.standM)).toEqual([groundM, groundM]);
  });

  it.each([
    ['a roof 1 in 5', [0, 0, 1], [5, 5, 0], false],
    ['a roof 5 in 1', [0, 0, 5], [1, 1, 0], false],
    ['a wall that leans 1 in 20', [0, 0, 20], [1, 1, 0], true],
    ['a sloping underside', [0, 1, 0], [5, 0, 5], true],
    ['a level face', [0, 0, 0], [5, 5, 0], true]
  ])('takes the z 0 corners of %s for a foot or not', (_, heights, easts, foot) => {
    // the corners turn clockwise from above, which faces up, except the underside's
    const north = heights[1] ? [0, 0, -5] : [5, -5, 0];
    const corners = heights.map((z, i): Corner => [easts[i], north[i], z]);
    const bits = standSolids(
      [{ corners, faces: [[0, 1, 2]], groundM: 80, groundMinM: 77 }],
      hillGrid(() => 78)
    );
    const low = bits.filter((b) => b.z === 0);
    expect(low.length).toBeGreaterThan(0);
    expect(low.every((b) => b.standM === (foot ? 67 : 78))).toBe(true);
  });

  it('finds each footprint of several pieces with no stored ground, a roof at 0 included', () => {
    const grid = hillGrid((e, n) => 100 + e / 3 + 4 * Math.sin(n / 9), WIDE);
    const stored = { groundM: 90, groundMinM: 88 };
    const bits = standSolids([leanTo(-60), { ...leanTo(), ...stored }, leanTo(60)], grid);
    for (const [i, east] of [
      [0, -60],
      [2, 60]
    ]) {
      const under = groundUnder(grid, [square(east, 0, 20)]);
      const [foot, , top] = bits.slice(i * 6, i * 6 + 6);
      expect(Math.abs(foot.standM - (under.minM - 10))).toBeLessThanOrEqual(0.051);
      expect(Math.abs(top.standM - under.medianM)).toBeLessThanOrEqual(0.051);
    }
    expect([bits[6].standM, bits[8].standM]).toEqual([78, 90]);
  });

  it('leaves bytes 8 to 10 zero with no grid', () => {
    const bytes = meshTileOf(tile, [
      featureIn(tile, 8192, 'a', [box], { groundM: 80, groundMinM: 74.5 })
    ]);
    const { parts } = tileMeshFromMeshTile(bytes, tile);
    expect(parts.length).toBeGreaterThan(0);
    expect(parts.every(noGroundBits)).toBe(true);
  });
});

describe("tileMeshFromMeshTile, a house's front", () => {
  const tile = lngLatToTile(HOUSE_AT, 15);
  const level = (heightM: number) => hillGrid(() => heightM, { at: HOUSE_AT });
  /** The front's vertices as sent: z in decimetres, and whether the tile has it at the foot. */
  function frontOf(o: HouseOptions, grid: ReturnType<typeof hillGrid> | null) {
    const bytes = houseTile(tile, o);
    const stored = decodeMeshTile(bytes).parts.find((p) => p.walls)!;
    const storedZ = new DataView(stored.vertices.buffer);
    const mesh = tileMeshFromMeshTile(bytes, tile, grid);
    const part = mesh.parts.find((p) => p.walls)!;
    const dv = new DataView(part.vertices);
    const vertices = Array.from({ length: dv.byteLength / MESH_VERTEX_BYTES }, (_, v) => {
      const at = v * MESH_VERTEX_BYTES;
      const foot = storedZ.getInt16(at + 4, true) === FRONT_FOOT_DM;
      const zDm = dv.getInt16(at + 4, true);
      return { foot, zDm, storedDm: storedZ.getInt16(at + 4, true), ...readGroundBits(dv, at) };
    });
    expect(vertices.some((v) => v.foot) && vertices.some((v) => !v.foot)).toBe(true);
    return { stored, mesh, part, vertices };
  }

  it('stands a whole front with its building', () => {
    const { vertices } = frontOf({ groundM: 20, groundMinM: 18, pavementM: -1.5 }, level(18.5));
    for (const v of vertices) expect([v.standM, v.groundM]).toEqual([20, 18.5]);
    // what is not at the foot keeps its height, at the base and under it too
    const kept = vertices.filter((v) => !v.foot);
    expect(kept.map((v) => v.zDm)).toEqual(kept.map((v) => v.storedDm));
    expect(Math.min(...kept.map((v) => v.zDm))).toBe(-15);
    expect(Math.max(...kept.map((v) => v.zDm))).toBe(HOUSE_TOP_M * 10);
  });

  it("writes a front foot's depth into its z", () => {
    const { vertices } = frontOf({ groundM: 20, groundMinM: 18 }, level(18));
    // 10 m under the lowest ground: (18 - 10 - 20) * 10
    for (const v of vertices.filter(({ foot }) => foot)) expect(v.zDm).toBe(-120);
  });

  it('sinks a foot under the ground drawn far off, where that is lower', () => {
    // a cliff just south of the house
    const cliff = hillGrid((_, north) => (north < -10 ? 0 : 80), { at: HOUSE_AT });
    const { vertices } = frontOf({ groundM: 80, groundMinM: 80 }, cliff);
    for (const v of vertices.filter(({ foot }) => foot)) expect(v.zDm).toBeLessThan(-100);
  });

  it('puts a foot at the base without a grid', () => {
    const { vertices, part } = frontOf({ groundM: 20, groundMinM: 18, pavementM: -1.5 }, null);
    for (const v of vertices) expect(v.zDm).toBe(v.foot ? 0 : v.storedDm);
    expect(noGroundBits(part)).toBe(true);
  });

  it('stands a front with no stored ground on the ground under it', () => {
    const { vertices } = frontOf({}, level(30));
    for (const v of vertices) expect(v.standM).toBe(30);
    for (const v of vertices.filter(({ foot }) => foot)) expect(v.zDm).toBe(-100);
  });

  it('hands the walls over with the vertices', () => {
    const { stored, mesh, part } = frontOf({}, null);
    expect(part.walls).toBeInstanceOf(ArrayBuffer);
    expect(new Uint8Array(part.walls!)).toEqual(stored.walls);
    expect(new Int8Array(part.normals!)).toEqual(stored.normals);
    expect(mesh.parts).toHaveLength(2);
    expect(mesh.parts[0]).not.toHaveProperty('walls');
    const list = transferables(mesh);
    expect(list).toContain(part.walls);
    // two buffers of the body, four of the front
    expect(list).toHaveLength(6);
    expect(new Set(list).size).toBe(6);
  });
});
