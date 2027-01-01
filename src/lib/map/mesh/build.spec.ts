import { describe, expect, it } from 'vitest';
import { groundUnder } from '$lib/data/ground-codec';
import { hillGrid, RUSSIAN_HILL, square } from '../test/hill-grid';
import { decodeFeatures, meshFeatures, meshTile } from './build';
import { DEFAULT_HEIGHT_M, STRIDE, type MeshFeature, type MeshPart, type TileRef } from './types';
import { encodeTile, fixtureTile, lngLatToTile } from './test/fixture-tiles';
import { featureIn, groundVertices, noGroundBits, ringInTile } from './test/ground-vertices';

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
  groundM: null,
  groundMinM: null,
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

interface Triangle {
  corners: [Vertex, Vertex, Vertex];
  /** The unit normal the winding gives: cross(b − a, c − a) in (x, y-south, z dm). */
  n: [number, number, number];
}
/** Each triangle of a part with the normal its winding gives, as the tile shader derives it. */
const triangles = (p: MeshPart): Triangle[] => {
  const vs = vertices(p);
  const out: Triangle[] = [];
  for (let t = 0; t < p.indices.length; t += 3) {
    const [a, b, c] = [vs[p.indices[t]], vs[p.indices[t + 1]], vs[p.indices[t + 2]]];
    const u = [b.x - a.x, b.y - a.y, b.z - a.z];
    const w = [c.x - a.x, c.y - a.y, c.z - a.z];
    const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    const len = Math.hypot(n[0], n[1], n[2]);
    // + 0: no −0 components
    out.push({ corners: [a, b, c], n: [n[0] / len + 0, n[1] / len + 0, n[2] / len + 0] });
  }
  return out;
};
const isWall = (t: Triangle) => t.n[2] === 0;
/** The middle of a triangle's corners on the plan. */
const planMid = (t: Triangle) => [
  (t.corners[0].x + t.corners[1].x + t.corners[2].x) / 3,
  (t.corners[0].y + t.corners[1].y + t.corners[2].y) / 3
];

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

  it('leaves bytes 8 to 10 of every tile vertex zero with no ground', async () => {
    const features = [
      feature('a', [[sq(0, 0, 100)]]),
      feature('b', holed(), 12, 3),
      feature('c', [[sq(0, 0, 100).reverse()]], 30)
    ];
    const parts = [...meshFeatures(features), ...meshTile(await fixtureTile(ref), ref).parts];
    for (const p of parts) {
      for (let o = 0; o < p.vertices.byteLength; o += STRIDE)
        expect([8, 9, 10].map((b) => read(p).getUint8(o + b))).toEqual([0, 0, 0]);
    }
  });

  it('winds each wall horizontal and outward, each roof up', () => {
    const [p] = meshFeatures([feature('a', [[sq(0, 0, 100)]])]);
    const ts = triangles(p);
    const walls = ts.filter(isWall);
    const roof = ts.filter((t) => !isWall(t));
    expect(walls).toHaveLength(8);
    expect(roof).toHaveLength(2);
    for (const t of walls) expect(Math.hypot(t.n[0], t.n[1])).toBeCloseTo(1, 9);
    // The wall along y = 0 is the north edge (y runs south): it faces north.
    const northWall = walls.filter((t) => t.n[1] < 0);
    expect(northWall).toHaveLength(2);
    for (const t of northWall) {
      expect(t.corners.map((v) => v.y)).toEqual([0, 0, 0]);
      expect(t.n).toEqual([0, -1, 0]);
    }
    for (const t of roof) {
      expect(t.corners.map((v) => v.z)).toEqual([120, 120, 120]);
      expect(t.n).toEqual([0, 0, 1]);
    }
  });

  it("a hole's walls face into the hole", () => {
    const [p] = meshFeatures([feature('a', holed())]);
    const inner = triangles(p).filter((t) => {
      const [x, y] = planMid(t);
      return isWall(t) && x >= 25 && x <= 75 && y >= 25 && y <= 75;
    });
    expect(inner).toHaveLength(8);
    for (const t of inner) {
      const [x, y] = planMid(t);
      // Away from the solid ring, towards the hole's centre (50, 50).
      expect((50 - x) * t.n[0] + (50 - y) * t.n[1]).toBeGreaterThan(0);
    }
  });

  it('every triangle faces outward (front-face winding the layer culls with)', () => {
    for (const polygons of [[[sq(0, 0, 100)]], holed(), [[sq(0, 0, 100).reverse()]]]) {
      const [p] = meshFeatures([feature('a', polygons, 12, 3)]);
      const ts = triangles(p);
      expect(ts.length).toBeGreaterThan(0);
      for (const t of ts) {
        if (!isWall(t)) {
          expect(t.n).toEqual([0, 0, 1]);
          continue;
        }
        const [x, y] = planMid(t);
        const inHole = x >= 25 && x <= 75 && y >= 25 && y <= 75;
        // Outer walls face away from the square's centre; a hole's walls face towards it.
        const away = (x - 50) * t.n[0] + (y - 50) * t.n[1];
        expect(inHole ? -away : away).toBeGreaterThan(0);
      }
    }
  });

  it('writes the vertical-gradient factor: walls from base to top, roofs 1', () => {
    const [p] = meshFeatures([feature('a', [[sq(0, 0, 100)]], 37.5, 0)]);
    const ts = triangles(p);
    const wallCorners = ts.filter(isWall).flatMap((t) => t.corners);
    const roofCorners = ts.filter((t) => !isWall(t)).flatMap((t) => t.corners);
    // sqrt(37.5 / 150) = 0.5: wall base 0, wall top 0.5, roof 1.
    expect(new Set(wallCorners.filter((v) => v.z === 0).map((v) => v.g))).toEqual(new Set([0]));
    expect(new Set(wallCorners.filter((v) => v.z === 375).map((v) => v.g))).toEqual(new Set([128]));
    expect(new Set(roofCorners.map((v) => v.g))).toEqual(new Set([255]));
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
    // 28 polygon features: 21 single rectangles (5-point rings: 16 wall + 4 roof vertices,
    // 8 + 2 triangles), 2 rectangles with a rectangular courtyard (features 6 and 8: 32 + 8
    // vertices, 16 + 8 triangles), 4 twelve-sided steps (13-point rings: 48 + 12 vertices,
    // 24 + 10 triangles) and an eight-sided step (3512011's 26 m box, a 9-point ring: 32 + 8
    // vertices, 16 + 6 triangles).
    expect(mesh.parts).toHaveLength(1);
    const [p] = mesh.parts;
    expect(p.vertices.byteLength / STRIDE).toBe(21 * 20 + 2 * 40 + 4 * 60 + 40);
    expect(p.indices.length).toBe(3 * (21 * 10 + 2 * 24 + 4 * 34 + 22));
    expect(p.indices).toBeInstanceOf(Uint16Array);
    expect(mesh.triangles).toBe(21 * 10 + 2 * 24 + 4 * 34 + 22);
  });

  it("lists each lot with its tallest box's height and hs", async () => {
    const mesh = meshTile(await fixtureTile(ref), ref);
    const t = `~${ref.z}/${ref.x}/${ref.y}`;
    expect(
      mesh.parts[0].lots.map((l) => [l.key, l.parcelId, l.heightM, l.hs, l.boxes.length])
    ).toEqual([
      ['3512002', '3512002', 16.5, 0, 2],
      ['3512001', '3512001', 12, 0, 1],
      ['3512022', '3512022', 4, 0, 1],
      ['0026T001A', '0026T001A', 12, 2, 1],
      ['8711023C', '8711023C', 7, 3, 1],
      ['3512006', '3512006', 9, 0, 2],
      [`${t}/8`, null, 9, 0, 1],
      ['3512007', '3512007', 8, 1, 1],
      ['3512011', '3512011', 26, 0, 2],
      ['3512010', '3512010', 18, 0, 1],
      ['3512014', '3512014', 60, 0, 8],
      ['3512013', '3512013', 7.9, 1, 1],
      [`${t}/22`, null, 12, 0, 1],
      [`${t}/23`, null, 24, 0, 1],
      [`${t}/24`, null, 36, 0, 1],
      [`${t}/25`, null, 48, 0, 1],
      [`${t}/26`, null, 60, 0, 1],
      ['3512015', '3512015', 6, 0, 1]
    ]);
    // Boxes are [heightM, baseM] in tile order.
    expect(mesh.parts[0].lots[0].boxes).toEqual([
      [15, 0],
      [16.5, 15]
    ]);
    // The centre is the mean of the boxes' bbox centres: 3512002's two boxes span x 485–511
    // and y 852–937 and 935–937, so (498, 894.5) and (498, 936).
    expect(mesh.parts[0].lots[0]).toMatchObject({ cx: 498, cy: 915.25 });
    // A lot drawn in the tile's buffer keeps its centre outside 0–4096.
    expect(mesh.parts[0].lots[17]).toMatchObject({ key: '3512015', cx: 4117 });
  });
});

describe('meshTile with lots left out', () => {
  const lotsOf = (data: Uint8Array, leaveOut?: ReadonlySet<string>) =>
    meshTile(data, ref, null, leaveOut).parts.flatMap((p) => p.lots.map((l) => l.key));

  it('meshes every other lot as before', async () => {
    const data = await fixtureTile(ref);
    const all = lotsOf(data);
    expect(all).toContain('3512014');
    expect(lotsOf(data, new Set())).toEqual(all);
    const left = lotsOf(data, new Set(['3512014', 'nowhere']));
    expect(left).toEqual(all.filter((k) => k !== '3512014'));
    const triangles = (leaveOut?: ReadonlySet<string>) =>
      meshTile(data, ref, null, leaveOut).triangles;
    expect(triangles(new Set(['3512014']))).toBeLessThan(triangles());
  });

  it('goes by the parcel id alone: a feature with none is never left out', async () => {
    const data = await fixtureTile(ref);
    const noLot = lotsOf(data).filter((k) => k.startsWith('~'));
    expect(noLot.length).toBeGreaterThan(0);
    expect(lotsOf(data, new Set([...noLot, 'null', 'undefined', '']))).toEqual(lotsOf(data));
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
    expect(features).toHaveLength(28);
    for (const f of features) {
      expect(Number.isFinite(f.heightM)).toBe(true);
      expect(Number.isFinite(f.baseM)).toBe(true);
    }
  });
});

describe('meshFeatures on the ground', () => {
  const tile = lngLatToTile(RUSSIAN_HILL, 15);
  const box = square(0, 0, 20);
  const level = { grid: hillGrid(() => 78), tile, extent: 4096 };

  it('stands a feature on its stored ground and its feet 10 m under the lowest', () => {
    const f = featureIn(tile, 4096, 'a', [box], { groundM: 80, groundMinM: 74.5 });
    const [part] = meshFeatures([f], undefined, level);
    const bits = groundVertices(part);
    expect(bits.some((b) => b.z === 0) && bits.some((b) => b.z > 0)).toBe(true);
    expect(bits.filter((b) => b.z === 0).every((b) => b.standM === 64.5)).toBe(true);
    expect(bits.filter((b) => b.z > 0).every((b) => b.standM === 80)).toBe(true);
    expect(bits.every((b) => b.groundM === 78)).toBe(true);
  });

  it('stands a feature with no stored ground on the ground under its footprint', () => {
    for (const stored of [{}, { groundM: 80 }, { groundMinM: 74.5 }]) {
      const [part] = meshFeatures([featureIn(tile, 4096, 'a', [box], stored)], undefined, level);
      const bits = groundVertices(part);
      expect(bits.filter((b) => b.z === 0).every((b) => b.standM === 68)).toBe(true);
      expect(bits.filter((b) => b.z > 0).every((b) => b.standM === 78)).toBe(true);
    }
  });

  it('gives each vertex the ground at its own place', () => {
    const grid = hillGrid((e) => 100 + e / 4);
    const [part] = meshFeatures([featureIn(tile, 4096, 'a', [square(0, 0, 40)])], undefined, {
      ...level,
      grid
    });
    const bits = groundVertices(part);
    const middle = bits.reduce((sum, b) => sum + b.x, 0) / bits.length;
    for (const b of bits) expect(b.groundM).toBeCloseTo(b.x > middle ? 105 : 95, 0);
  });

  it('changes nothing else in a vertex', async () => {
    const data = await fixtureTile(ref);
    const [flat] = meshTile(data, ref).parts;
    const [lifted] = meshTile(
      data,
      ref,
      hillGrid(() => 78)
    ).parts;
    const rest = (p: MeshPart) =>
      new Uint8Array(p.vertices).filter((_, i) => i % STRIDE < 8 || i % STRIDE > 10);
    expect(rest(lifted)).toEqual(rest(flat));
    expect(lifted.indices).toEqual(flat.indices);
    expect(noGroundBits(flat)).toBe(true);
    expect(noGroundBits(lifted)).toBe(false);
  });
});

describe('meshTile where no feature has stored ground', () => {
  const AT: [number, number] = [-122.4179679, 37.7601348];
  const grid = hillGrid((e, n) => 100 + e / 4 - n / 10, { at: AT, spanM: 2400 });

  /** A feature's rings as lng/lat, from its tile's units. */
  const toLngLat = (t: TileRef, extent: number, f: MeshFeature) =>
    f.polygons.flat().map((ring) =>
      ring.map(({ x, y }) => {
        const n = 2 ** t.z;
        const south = Math.PI * (1 - (2 * (t.y + y / extent)) / n);
        return [
          ((t.x + x / extent) / n) * 360 - 180,
          (Math.atan(Math.sinh(south)) * 180) / Math.PI
        ];
      })
    );

  /** The stand of each feature's roof and feet, features in tile order, each lot whole. */
  function standsIn(data: Uint8Array, t: TileRef) {
    const { extent, features } = decodeFeatures(data, t);
    const out = new Map<MeshFeature, { roof: Set<number>; feet: Set<number> }>();
    for (const f of features) {
      const [part] = meshFeatures([f], undefined, { grid, tile: t, extent });
      const bits = groundVertices(part);
      out.set(f, {
        roof: new Set(bits.filter((b) => b.z > 0).map((b) => b.standM)),
        feet: new Set(bits.filter((b) => b.z === 0).map((b) => b.standM))
      });
    }
    // the tile whole is its features, lot by lot
    const whole = meshTile(data, t, grid).parts.flatMap(groundVertices);
    const alone = features.flatMap((f) =>
      meshFeatures([f], undefined, { grid, tile: t, extent }).flatMap(groundVertices)
    );
    const places = (vs: typeof whole) =>
      vs.map((v) => [v.x, v.y, v.z, v.standM, v.groundM].join(' ')).sort();
    expect(places(whole)).toEqual(places(alone));
    return { extent, stands: out };
  }

  it('stands every feature of a real z12 buildings tile, which has no ground values, on groundUnder its footprint', async () => {
    const t = lngLatToTile(AT, 12);
    const { extent, stands } = standsIn(await fixtureTile(t), t);
    expect(stands.size).toBe(19);
    const levels = new Set<number>();
    for (const [f, { roof, feet }] of stands) {
      expect([f.groundM, f.groundMinM], f.key).toEqual([null, null]);
      const under = groundUnder(grid, toLngLat(t, extent, f));
      expect(roof.size, f.key).toBe(1);
      expect(Math.abs([...roof][0] - under.medianM), f.key).toBeLessThanOrEqual(0.051);
      // a box over another has no feet
      expect(feet.size, f.key).toBe(f.baseM > 0 ? 0 : 1);
      for (const foot of feet)
        expect(Math.abs(foot - (under.minM - 10)), f.key).toBeLessThanOrEqual(0.051);
      levels.add([...roof][0]);
    }
    expect(levels.size).toBeGreaterThan(8);
    // a building in parts: each part on the ground under itself
    const tower = [...stands].filter(([f]) => f.key === '3512014');
    expect(tower.length).toBeGreaterThan(4);
  });

  it('stands a building cut by a tile edge the same from both tiles', async () => {
    // real: 3512015 is whole in the buffer of two z14 tiles, with no ground in either
    const west = lngLatToTile(AT, 14);
    const pair = [];
    for (const t of [west, { ...west, x: west.x + 1 }]) {
      const { stands } = standsIn(await fixtureTile(t), t);
      const [, stand] = [...stands].find(([f]) => f.key === '3512015')!;
      pair.push(stand);
    }
    expect(pair[0].roof.size).toBe(1);
    expect(pair[0]).toEqual(pair[1]);

    // made: a 60 m building over the edge between two z12 tiles, in both tiles' buffers
    const left = lngLatToTile(AT, 12);
    const right = { ...left, x: left.x + 1 };
    const edge: [number, number] = [(right.x / 2 ** 12) * 360 - 180, AT[1]];
    // gentle enough that the far ground, which drops at a tile's edge, asks for no deeper foot
    const slope = hillGrid((e) => 100 + e / 80, { at: edge, spanM: 6000 });
    const [a, b] = [left, right].map((t) => {
      const points = ringInTile(square(12, 0, 60, edge), t, 4096);
      const ring = points.map((p): [number, number] => [p.x, p.y]);
      const data = encodeTile('buildings', 4096, [
        { type: 3, rings: [ring], properties: { parcelId: 'cut', heightM: 9 } }
      ]);
      const bits = meshTile(data, t, slope).parts.flatMap(groundVertices);
      return { bits, xs: ring.map((p) => p[0]), stands: new Set(bits.map((v) => v.standM)) };
    });
    // over the edge in each, and neither half at the ground under itself alone
    expect(Math.min(...a.xs)).toBeLessThan(4096);
    expect(Math.max(...a.xs)).toBeGreaterThan(4096);
    expect(Math.min(...b.xs)).toBeLessThan(0);
    expect(a.stands.size).toBe(2);
    expect(a.stands).toEqual(b.stands);
    expect(a.bits.map((v) => v.groundM)).toEqual(b.bits.map((v) => v.groundM));
    expect(Math.abs(Math.max(...a.stands) - 100.15)).toBeLessThan(0.1);
  });
});

describe('decodeFeatures: stored ground', () => {
  it('reads both values where a feature has them, null where not', async () => {
    const { features } = decodeFeatures(await fixtureTile(ref), ref);
    const groundOf = (key: string) => {
      const f = features.find((g) => g.key === key)!;
      return [f.groundM, f.groundMinM];
    };
    expect(groundOf('3512001')).toEqual([20, 20]);
    expect(groundOf('3512015')).toEqual([null, null]);
  });
});
