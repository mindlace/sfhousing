// A hand-made tower's walls where they meet the ground, from the shape to what the page draws.
import { beforeAll, describe, expect, it } from 'vitest';
import {
  GRID_EXTENT,
  GRID_SIZE,
  gridTileOf,
  lngLatToGrid,
  tileUnitMetres
} from '../../src/lib/data/mesh-grid';
import {
  MESH_VERTEX_BYTES,
  decodeMeshTile,
  encodeMeshTile,
  gridStepsPerUnit,
  type MeshTile
} from '../../src/lib/data/mesh-tile';
import { groundInTile, readGroundBits } from '../../src/lib/map/mesh/ground-bits';
import { tileMeshFromMeshTile } from '../../src/lib/map/mesh/mesh-tile';
import { hillGrid, offset } from '../../src/lib/map/test/hill-grid';
import { solidEdgeUse, type SolidMesh } from '../../src/lib/solids/piece';
import { createCutter, type Cutter } from '../lib/solids/cut';
import type { LocalFit } from '../lib/solids/fitted';
import { modelFaces, modelFit, snapModel } from '../lib/towers/pieces';
import type { Point2, ShapeSolid } from '../lib/towers/shape';
import { solidMeshes } from '../lib/towers/solids';
import {
  farTilesFromPieces,
  meshTilesFromPieces,
  type ArtifactPieceRow
} from '../steps/mesh-tiles';

const [X0, Y0] = lngLatToGrid(...offset(0, 0)).map(Math.round);
const [TILE_X, TILE_Y] = gridTileOf(X0, Y0, 15);
const UNIT = tileUnitMetres(15, TILE_Y, GRID_EXTENT);
/** Half a grid step each way, and a centimetre for the ring's own height. */
const NEAR_M = Math.hypot(UNIT, UNIT) / 2 + 0.01;

/** A shape as `modelFit` makes it, set down on the grid without the database. */
function placed(solid: ShapeSolid): LocalFit {
  const [{ mesh }] = solidMeshes({ solids: [solid] });
  const n = mesh.positions.length / 3;
  const { surfaces } = modelFit(mesh, new Float64Array(2 * n).fill(37));
  const at = (k: number, scale: number) =>
    Float64Array.from({ length: n }, (_, v) => mesh.positions[3 * v + k] * scale);
  return {
    x0: X0,
    y0: Y0,
    x: at(0, 1 / UNIT),
    y: at(1, -1 / UNIT),
    zDm: at(2, 10),
    indices: mesh.indices,
    surfaces
  };
}

/** A leg 2 m wide that leans in from 26 m east to 11 m over 169 m, as Sutro Tower's do. */
const HIGH_M = 169;
const westAt = (z: number) => 26 - (15 * z) / HIGH_M;
const square = (x: number): Point2[] => [[x, -1], [x + 2, -1], [x + 2, 1], [x, 1]]; // prettier-ignore
const LEG: ShapeSolid = {
  name: 'leg',
  levels: [
    { z: 0, outline: square(westAt(0)) },
    { z: HIGH_M, outline: square(westAt(HIGH_M)) }
  ]
};

const trianglesOf = (m: Pick<SolidMesh, 'indices'>): number[][] =>
  Array.from({ length: m.indices.length / 3 }, (_, t) => [...m.indices.slice(3 * t, 3 * t + 3)]);

/** The corners at a height in decimetres, by place, sorted. */
const cornersAt = (m: SolidMesh, zDm: number): string[] =>
  [
    ...new Set([...m.x.keys()].filter((v) => m.zDm[v] === zDm).map((v) => `${m.x[v]},${m.y[v]}`))
  ].sort();

/** The triangles that run from the ground up past the first decimetre. */
const bent = (m: SolidMesh) =>
  trianglesOf(m).filter((t) => {
    const z = t.map((v) => m.zDm[v]);
    return Math.min(...z) === 0 && Math.max(...z) > 1;
  }).length;

const row = (mesh: SolidMesh): ArtifactPieceRow => ({
  parcelId: 'L1',
  bid: 'made',
  ordinal: 0,
  method: 'modelled',
  modelled: true,
  replaced: false,
  fallback: null,
  hs: null,
  groundM: 100,
  groundMinM: 98,
  boxes: [],
  centreX: X0,
  centreY: Y0,
  tileX: TILE_X,
  tileY: TILE_Y,
  openEdges: 0,
  outsideVertices: 0,
  triangles: mesh.indices.length / 3,
  prismTriangles: 0,
  prismTrianglesNoGround: 0,
  detailTriangles: mesh.indices.length / 3,
  mesh,
  detailed: mesh
});

/** The piece's tile at each zoom, packed and read back. */
function tilesOf(mesh: SolidMesh): Map<number, { bytes: Uint8Array; tile: MeshTile }> {
  const rows = [row(mesh)];
  const tiles = [
    ...meshTilesFromPieces(rows),
    ...farTilesFromPieces(rows, 13, new Map()),
    ...farTilesFromPieces(rows, 12, new Map())
  ];
  return new Map(
    tiles.map((t) => {
      const bytes = encodeMeshTile(t);
      return [t.z, { bytes, tile: decodeMeshTile(bytes) }];
    })
  );
}
const ZOOMS = [12, 13, 14, 15];

/** A tile's first part as a mesh in its own units. */
function partMesh({ vertices, indices }: { vertices: Uint8Array; indices: ArrayLike<number> }) {
  const dv = new DataView(vertices.buffer, vertices.byteOffset, vertices.byteLength);
  const n = vertices.byteLength / MESH_VERTEX_BYTES;
  const read = (of: (at: number) => number) =>
    Array.from({ length: n }, (_, v) => of(v * MESH_VERTEX_BYTES));
  return {
    x: Int32Array.from(read((at) => dv.getInt16(at, true))),
    y: Int32Array.from(read((at) => dv.getInt16(at + 2, true))),
    zDm: Uint16Array.from(read((at) => dv.getUint16(at + 4, true))),
    gradient: Uint8Array.from(read((at) => dv.getUint8(at + 11))),
    normals: new Int8Array(),
    indices: Uint32Array.from(indices),
    standM: read((at) => readGroundBits(dv, at).standM)
  };
}

describe('the foot of a leaning wall', () => {
  const leg = snapModel(placed(LEG));

  it('stands on a ring of corners a decimetre up, straight over the foot', () => {
    expect(cornersAt(leg, 0)).toHaveLength(4);
    expect(cornersAt(leg, 1)).toEqual(cornersAt(leg, 0));
    expect(bent(leg)).toBe(0);
    expect(solidEdgeUse(leg).open).toBe(0);
    // two a side
    expect(trianglesOf(leg)).toHaveLength(12 + 8);
  });

  it.each(ZOOMS)('keeps the ring in the z%i tile', (z) => {
    for (const part of tilesOf(leg).get(z)!.tile.parts) {
      const m = partMesh(part);
      expect(cornersAt(m, 0)).toHaveLength(4);
      expect(cornersAt(m, 1)).toEqual(cornersAt(m, 0));
      expect(bent(m)).toBe(0);
    }
  });

  it("has the wall's own normal and light under the ring", () => {
    const west = trianglesOf(leg).filter(([a]) => leg.normals[3 * a] < -100);
    const strip = west.filter((t) => t.every((v) => leg.zDm[v] <= 1));
    expect(strip).toHaveLength(2);
    const normals = west.flat().map((v) => [...leg.normals.subarray(3 * v, 3 * v + 3)].join());
    expect(new Set(normals).size).toBe(1);
    const lights = strip.flat().map((v) => leg.gradient[v]);
    expect(Math.max(...lights) - Math.min(...lights)).toBeLessThanOrEqual(1);
  });

  it.each([
    ['falls below 0', () => -3],
    ['slopes', (e: number) => 100 + e / 4]
  ])('draws the wall where the shape has it over ground that %s', (_, height) => {
    const grid = hillGrid(height);
    for (const [z, { bytes }] of tilesOf(leg)) {
      const steps = gridStepsPerUnit(z);
      const extent = GRID_SIZE / 2 ** z / steps;
      const [x, y] = [Math.floor(X0 / (extent * steps)), Math.floor(Y0 / (extent * steps))];
      const tile = tileMeshFromMeshTile(bytes, { z, x, y }, grid);
      for (const part of tile.parts) {
        const m = partMesh({ vertices: new Uint8Array(part.vertices), indices: part.indices });
        const eastM = (v: number) => ((x * extent + m.x[v]) * steps - X0) * UNIT;
        const upM = (v: number) => m.standM[v] + m.zDm[v] / 10 - 100;
        for (const heightM of [0.1, 0.5, 2, 10, 60, 160]) {
          const crossings = trianglesOf(m).flatMap((t) =>
            t.flatMap((from, k) => {
              const to = t[(k + 1) % 3];
              const [low, high] = [upM(from), upM(to)];
              if (low === high || (low - heightM) * (high - heightM) > 0) return [];
              const share = (heightM - low) / (high - low);
              return [eastM(from) + share * (eastM(to) - eastM(from))];
            })
          );
          const off = Math.abs(Math.min(...crossings) - westAt(heightM));
          expect(off, `z${z}, ${heightM} m up`).toBeLessThan(NEAR_M * steps);
        }
        // and it still ends under the lowest ground, there and at its own place
        const feet = [...m.x.keys()].filter((v) => m.zDm[v] === 0);
        for (const v of feet) {
          const here = groundInTile(grid, { z, x, y }, extent, m.x[v], m.y[v]);
          expect(m.standM[v]).toBeLessThan(Math.min(98, here));
        }
      }
    }
  });
});

it('gives an upright box no triangle more, nor a wall whose foot would move under 5 cm', () => {
  const box = snapModel(placed({ name: 'box', box: [0, 0, 0, 10, 10, 30] }));
  expect(trianglesOf(box)).toHaveLength(12);
  const leaning = (byM: number): ShapeSolid => ({
    name: 'leaning',
    levels: [
      { z: 0, outline: square(0) },
      { z: 60, outline: square(byM) }
    ]
  });
  // turned on its top 60 m up, with its foot 15 m down: a fifth of the lean, 4 cm and 6
  expect(trianglesOf(snapModel(placed(leaning(0.2))))).toHaveLength(12);
  expect(trianglesOf(snapModel(placed(leaning(0.3)))).length).toBeGreaterThan(12);
});

it('lifts a roof that runs down to the ground, and leaves the floor', () => {
  const tent = snapModel(
    placed({ name: 'tent', levels: [{ z: 0, rect: [0, 0, 10, 10] }, { z: 5, rect: [4.9, 0, 5.1, 10] }] }) // prettier-ignore
  );
  expect(solidEdgeUse(tent).open).toBe(0);
  expect(bent(tent)).toBe(0);
  expect(cornersAt(tent, 1)).toEqual(cornersAt(tent, 0));
});

describe('a leaning foot over the line between two lots', () => {
  let cutter: Cutter;
  beforeAll(async () => {
    cutter = await createCutter();
  });

  it('has one line of corners on both sides', () => {
    // it leans north, and is cut from south to north through its feet
    const whole = placed({
      name: 'over',
      levels: [
        { z: 0, rect: [-9, -3, 7, 3] },
        { z: 90, rect: [-9, 4, 7, 10] }
      ]
    });
    const half = (west: number, east: number): [number, number][][] => [
      [[west, -200], [east, -200], [east, 200], [west, 200]] // prettier-ignore
    ];
    const faces = modelFaces(whole);
    const [west, east] = [half(-200, 0), half(0, 200)].map((region) =>
      snapModel(cutter(whole, region)!, faces)
    );
    const onLine = (m: SolidMesh) =>
      [...new Set([...m.x.keys()].filter((v) => m.x[v] === X0).map((v) => `${m.y[v]},${m.zDm[v]},${m.gradient[v]}`))]; // prettier-ignore
    for (const m of [west, east]) {
      expect(solidEdgeUse(m).open).toBe(0);
      expect(bent(m)).toBe(0);
      expect(cornersAt(m, 1).filter((c) => c.startsWith(`${X0},`))).toHaveLength(2);
    }
    expect(onLine(west).sort()).toEqual(onLine(east).sort());
  });
});
