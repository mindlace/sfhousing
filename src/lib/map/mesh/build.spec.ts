import { describe, expect, it } from 'vitest';
import { decodeFeatures, meshFeatures, meshTile } from './build';
import { DEFAULT_HEIGHT_M, STRIDE, type MeshFeature, type MeshPart } from './types';
import { encodeTile, fixtureTile, lngLatToTile } from './test/fixture-tiles';

const sq = (x0: number, y0: number, s: number) => [
  { x: x0, y: y0 },
  { x: x0 + s, y: y0 },
  { x: x0 + s, y: y0 + s },
  { x: x0, y: y0 + s },
  { x: x0, y: y0 }
];
const feature = (
  key: string,
  polygons: MeshFeature['polygons'],
  heightM = 12,
  baseM = 0
): MeshFeature => ({
  key,
  parcelId: key,
  heightM,
  baseM,
  hs: null,
  polygons,
  bbox: [0, 0, 100, 100]
});
const read = (p: MeshPart) => new DataView(p.vertices);

interface Vertex {
  x: number;
  y: number;
  z: number;
  lot: number;
  n: [number, number, number];
  g: number;
}
const vertices = (p: MeshPart): Vertex[] => {
  const dv = read(p);
  const out: Vertex[] = [];
  for (let o = 0; o < p.vertices.byteLength; o += STRIDE) {
    out.push({
      x: dv.getInt16(o, true),
      y: dv.getInt16(o + 2, true),
      z: dv.getUint16(o + 4, true),
      lot: dv.getUint16(o + 6, true),
      n: [dv.getInt8(o + 8), dv.getInt8(o + 9), dv.getInt8(o + 10)],
      g: dv.getUint8(o + 11)
    });
  }
  return out;
};

/** The square with a square hole, outer and hole in opposite orientations as classifyRings gives. */
const holed = () => [[sq(0, 0, 100), sq(25, 25, 50).reverse()]];

// The fixture's z15 tile holding parcel 3512014 (a tower drawn as 8 stacked boxes).
const ref = lngLatToTile([-122.4179679, 37.7601348], 15);

describe('meshFeatures', () => {
  it('extrudes a square: 4 walls and a 2-triangle roof', () => {
    const [p] = meshFeatures([feature('a', [[sq(0, 0, 100)]])]);
    expect(p.vertices.byteLength / STRIDE).toBe(20);
    expect(p.indices.length / 3).toBe(10);
    expect(p.indices).toBeInstanceOf(Uint16Array);
  });

  it('extrudes a square with a square hole: 8 walls and an 8-triangle roof', () => {
    const [p] = meshFeatures([feature('a', holed())]);
    expect(p.vertices.byteLength / STRIDE).toBe(40);
    expect(p.indices.length / 3).toBe(24);
  });

  it('writes z in decimetres, base and height', () => {
    const [p] = meshFeatures([feature('a', [[sq(0, 0, 100)]], 12.34, 3)]);
    const zs = new Set<number>();
    for (let i = 0; i < p.vertices.byteLength / STRIDE; i++) {
      zs.add(read(p).getUint16(i * STRIDE + 4, true));
    }
    expect([...zs].sort((a, b) => a - b)).toEqual([30, 123]);
  });

  it('wall normals are horizontal unit vectors pointing out; roof normals point up', () => {
    const [p] = meshFeatures([feature('a', [[sq(0, 0, 100)]])]);
    const vs = vertices(p);
    const walls = vs.filter((v) => v.n[2] === 0);
    const roof = vs.filter((v) => v.n[2] !== 0);
    expect(walls).toHaveLength(16);
    expect(roof).toHaveLength(4);
    for (const v of walls)
      expect(Math.abs(Math.hypot(v.n[0], v.n[1]) - 127)).toBeLessThanOrEqual(2);
    // The wall along y = 0 is the north edge (y runs south): its normal points north.
    const northWall = walls.filter((v) => v.n[1] < 0);
    expect(northWall).toHaveLength(4);
    for (const v of northWall) {
      expect(v.y).toBe(0);
      expect(v.n).toEqual([0, -127, 0]);
    }
    for (const v of roof) {
      expect(v.z).toBe(120);
      expect(v.n).toEqual([0, 0, 127]);
    }
  });

  it("a hole's walls face into the hole", () => {
    const [p] = meshFeatures([feature('a', holed())]);
    const inner = vertices(p).filter(
      (v) => v.n[2] === 0 && v.x >= 25 && v.x <= 75 && v.y >= 25 && v.y <= 75
    );
    expect(inner).toHaveLength(16);
    for (const v of inner) {
      // Away from the solid ring, towards the hole's centre (50, 50).
      expect((50 - v.x) * v.n[0] + (50 - v.y) * v.n[1]).toBeGreaterThan(0);
    }
  });

  it('every triangle faces outward (front-face winding the layer culls with)', () => {
    for (const polygons of [[[sq(0, 0, 100)]], holed(), [[sq(0, 0, 100).reverse()]]]) {
      const [p] = meshFeatures([feature('a', polygons, 12, 3)]);
      const vs = vertices(p);
      expect(p.indices.length).toBeGreaterThan(0);
      for (let t = 0; t < p.indices.length; t += 3) {
        const [a, b, c] = [vs[p.indices[t]], vs[p.indices[t + 1]], vs[p.indices[t + 2]]];
        const u = [b.x - a.x, b.y - a.y, b.z - a.z];
        const w = [c.x - a.x, c.y - a.y, c.z - a.z];
        const cross = [
          u[1] * w[2] - u[2] * w[1],
          u[2] * w[0] - u[0] * w[2],
          u[0] * w[1] - u[1] * w[0]
        ];
        for (const v of [a, b, c]) {
          expect(cross[0] * v.n[0] + cross[1] * v.n[1] + cross[2] * v.n[2]).toBeGreaterThan(0);
        }
      }
    }
  });

  it('writes the vertical-gradient factor: walls from base to top, roofs 1', () => {
    const [p] = meshFeatures([feature('a', [[sq(0, 0, 100)]], 37.5, 0)]);
    const vs = vertices(p);
    // sqrt(37.5 / 150) = 0.5: wall base 0, wall top 0.5, roof 1.
    expect(new Set(vs.filter((v) => v.n[2] === 0 && v.z === 0).map((v) => v.g))).toEqual(
      new Set([0])
    );
    expect(new Set(vs.filter((v) => v.n[2] === 0 && v.z === 375).map((v) => v.g))).toEqual(
      new Set([128])
    );
    expect(new Set(vs.filter((v) => v.n[2] !== 0).map((v) => v.g))).toEqual(new Set([255]));
  });

  it('splits lots into parts of at most maxLotsPerPart; no lot spans two parts', () => {
    // Features are grouped by lot before the tile is split, so lot a's second feature (the
    // fourth in the tile, after c opened part 2) still lands in part 1 with a's first.
    const fs = ['a', 'b', 'c', 'a', 'd'].map((k, i) => feature(k, [[sq(i * 200, 0, 100)]]));
    const parts = meshFeatures(fs, 2);
    expect(parts.map((p) => p.lots.map((l) => l.key))).toEqual([
      ['a', 'b'],
      ['c', 'd']
    ]);
    expect(parts[0].lots[0].boxes).toHaveLength(2);
    // Each part's vertices name part-local lots; a's two boxes (x 0 and x 600) are both lot 0 of part 1.
    const p0 = vertices(parts[0]);
    expect(p0).toHaveLength(60);
    expect(new Set(p0.filter((v) => v.x <= 100 || v.x >= 600).map((v) => v.lot))).toEqual(
      new Set([0])
    );
    expect(new Set(p0.filter((v) => v.x >= 200 && v.x <= 300).map((v) => v.lot))).toEqual(
      new Set([1])
    );
    expect(new Set(vertices(parts[1]).map((v) => v.lot))).toEqual(new Set([0, 1]));
  });
});

describe('meshTile on the fixture', () => {
  it('meshes the fixture z15 tile of parcel 3512014 as 8 distinct boxes', async () => {
    const mesh = meshTile(await fixtureTile(ref), ref);
    expect(mesh).toMatchObject({ ...ref, extent: 4096 });
    const lot = mesh.parts.flatMap((p) => p.lots).find((l) => l.parcelId === '3512014')!;
    expect(new Set(lot.boxes.map(([h, b]) => `${h}/${b}`)).size).toBe(8);
    for (const p of mesh.parts) {
      const n = p.vertices.byteLength / STRIDE;
      for (let i = 0; i < n; i++) {
        expect(read(p).getUint16(i * STRIDE + 6, true)).toBeLessThan(p.lots.length);
      }
      expect(Math.max(...p.indices)).toBeLessThan(n);
    }
  });

  it('gives the fixture tile its exact vertex and index counts', async () => {
    const mesh = meshTile(await fixtureTile(ref), ref);
    // 27 polygon features: 20 single rectangles (5-point rings: 16 wall + 4 roof vertices,
    // 8 + 2 triangles), 2 rectangles with a rectangular courtyard (features 6 and 8: 32 + 8
    // vertices, 16 + 8 triangles) and 5 twelve-sided steps (13-point rings: 48 + 12 vertices,
    // 24 + 10 triangles).
    expect(mesh.parts).toHaveLength(1);
    const [p] = mesh.parts;
    expect(p.vertices.byteLength / STRIDE).toBe(20 * 20 + 2 * 40 + 5 * 60);
    expect(p.indices.length).toBe(3 * (20 * 10 + 2 * 24 + 5 * 34));
    expect(p.indices).toBeInstanceOf(Uint16Array);
    expect(mesh.triangles).toBe(20 * 10 + 2 * 24 + 5 * 34);
  });

  it("lists each lot with its tallest box's height and hs", async () => {
    const mesh = meshTile(await fixtureTile(ref), ref);
    const t = `~${ref.z}/${ref.x}/${ref.y}`;
    expect(
      mesh.parts[0].lots.map((l) => [l.key, l.parcelId, l.heightM, l.hs, l.boxes.length])
    ).toEqual([
      ['3512001', '3512001', 12, 0, 1],
      ['3512002', '3512002', 16.5, 0, 2],
      ['8711023C', '8711023C', 7, 3, 1],
      ['0026T001A', '0026T001A', 12, 2, 1],
      ['3512022', '3512022', 4, 0, 1],
      ['3512006', '3512006', 9, 0, 2],
      [`${t}/8`, null, 9, 0, 1],
      ['3512011', '3512011', 26, 0, 2],
      ['3512010', '3512010', 18, 0, 1],
      ['3512013', '3512013', 7.9, 1, 1],
      ['3512014', '3512014', 60, 0, 8],
      [`${t}/21`, null, 60, 0, 1],
      [`${t}/22`, null, 48, 0, 1],
      [`${t}/23`, null, 12, 0, 1],
      [`${t}/24`, null, 36, 0, 1],
      [`${t}/25`, null, 24, 0, 1],
      ['3512015', '3512015', 6, 0, 1]
    ]);
    // Boxes are [heightM, baseM] in tile order.
    expect(mesh.parts[0].lots[1].boxes).toEqual([
      [15, 0],
      [16.5, 15]
    ]);
    // The centre is the mean of the boxes' bbox centres: 3512002's two boxes span x 481–507
    // and y 851–936 and 934–936, so (494, 893.5) and (494, 935).
    expect(mesh.parts[0].lots[1]).toMatchObject({ cx: 494, cy: 914.25 });
    // A lot drawn in the tile's buffer keeps its centre outside 0–4096.
    expect(mesh.parts[0].lots[16]).toMatchObject({ key: '3512015', cx: 4117 });
  });
});

describe('decodeFeatures', () => {
  const tileRef = { z: 15, x: 10, y: 20 };
  const ring: [number, number][] = [
    [10, 10],
    [110, 10],
    [110, 60],
    [10, 60],
    [10, 10]
  ];

  it('defaults heightM to 6 and baseM to 0; skips non-polygon features', () => {
    const data = encodeTile('buildings', 4096, [
      { type: 1, points: [[5, 5]], properties: { parcelId: 'p', heightM: 9 } },
      { type: 3, rings: [ring], properties: { parcelId: 'q', hs: 2 } },
      { type: 2, rings: [ring], properties: { parcelId: 'r', heightM: 9 } }
    ]);
    const { extent, features } = decodeFeatures(data, tileRef);
    expect(extent).toBe(4096);
    expect(features).toHaveLength(1);
    expect(features[0]).toMatchObject({
      key: 'q',
      parcelId: 'q',
      heightM: DEFAULT_HEIGHT_M,
      baseM: 0,
      hs: 2,
      bbox: [10, 10, 110, 60]
    });
    expect(DEFAULT_HEIGHT_M).toBe(6);
    const mesh = meshTile(data, tileRef);
    expect(mesh.parts[0].lots).toMatchObject([{ key: 'q', heightM: 6, hs: 2, cx: 60, cy: 35 }]);
  });

  it('gives a feature without parcelId the key ~z/x/y/i and parcelId null', () => {
    const data = encodeTile('buildings', 4096, [
      { type: 1, points: [[5, 5]], properties: {} },
      { type: 3, rings: [ring], properties: { heightM: 9, baseM: 3 } },
      { type: 3, rings: [ring], properties: { heightM: 4 } }
    ]);
    const { features } = decodeFeatures(data, tileRef);
    expect(features.map((f) => [f.key, f.parcelId, f.heightM, f.baseM, f.hs])).toEqual([
      ['~15/10/20/1', null, 9, 3, null],
      ['~15/10/20/2', null, 4, 0, null]
    ]);
    // Two features with no parcel are two lots, never one.
    const [part] = meshFeatures(features);
    expect(part.lots.map((l) => [l.key, l.parcelId])).toEqual([
      ['~15/10/20/1', null],
      ['~15/10/20/2', null]
    ]);
  });

  it('every fixture feature has a finite height and base', async () => {
    const { features } = decodeFeatures(await fixtureTile(ref), ref);
    expect(features).toHaveLength(27);
    for (const f of features) {
      expect(Number.isFinite(f.heightM)).toBe(true);
      expect(Number.isFinite(f.baseM)).toBe(true);
    }
  });
});
