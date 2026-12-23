// A hand-made tower cut by lot: on made shapes and lots, then the committed files on the live ones.
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GRID_EXTENT, tileUnitMetres } from '../../src/lib/data/mesh-grid';
import { solidEdgeUse, uncutWallGradient, type SolidMesh } from '../../src/lib/solids/piece';
import { WALL_LIGHT_FLOOR } from '../../src/lib/solids/wall-light';
import { pointInRing, ringOps, type Ring } from '../../src/lib/solids/rings';
import { cacheRoot, sharedCache } from '../lib/cache-root';
import { openDuck, type Duck } from '../lib/duck';
import { signedVolume6 } from '../lib/solids/assemble';
import { createCutter, type Cutter } from '../lib/solids/cut';
import { snapFit, type LocalFit } from '../lib/solids/fitted';
import { shapeMesh } from '../lib/towers/join';
import {
  lotRegions,
  modelBuilding,
  modelFit,
  modelLngLat,
  ringsOnGrid,
  snapModel,
  swapToTake,
  type ModelledBuilding
} from '../lib/towers/pieces';
import { readShapeFiles, TOWERS_DIR, type Point2, type ShapeFile } from '../lib/towers/shape';
import { solidMeshes, type LocalMesh } from '../lib/towers/solids';
import { TOWERS } from '../solids-config';
import { lotsOf } from '../lib/solids/read';
import { siteOf } from '../lib/towers/site';
import type { SolidsCommandOpts } from '../steps/solids';
import { gridCorners, openCity } from '../steps/towers-building';
import { foldedNeedle, roofNormalsZ, slivered } from './fit-rows';
import { storedNormalsOff, turnedTriangles, volume } from './tower-meshes';

/** A place downtown on the grid: whole steps in z15 tile row 12664. */
const [X0, Y0] = [42_950_000, 103_750_000];
const UNIT = tileUnitMetres(15, Math.floor(Y0 / GRID_EXTENT), GRID_EXTENT);
const ops = ringOps(3);

type Box = [x0: number, y0: number, x1: number, y1: number];
/** Metres about the made place, y north, on the grid. */
const onGrid = (x: number, y: number): Point2 => [X0 + x / UNIT, Y0 - y / UNIT];
const rect = (...[x0, y0, x1, y1]: Box): Ring[] => [
  [onGrid(x0, y0), onGrid(x1, y0), onGrid(x1, y1), onGrid(x0, y1)]
];

/** A mesh as `modelFit` makes it, set down at the made place without the database. */
function placed(m: LocalMesh, move: (x: number, y: number) => Point2 = (x, y) => [x, y]): LocalFit {
  const n = m.positions.length / 3;
  const at = Array.from({ length: n }, (_, v) =>
    onGrid(...move(m.positions[3 * v], m.positions[3 * v + 1]))
  );
  // the surfaces are modelFit's own; the corners stand where `move` put them
  const { surfaces } = modelFit(m, new Float64Array(2 * n).fill(37));
  return {
    x0: X0,
    y0: Y0,
    x: Float64Array.from(at, ([x]) => x - X0),
    y: Float64Array.from(at, ([, y]) => y - Y0),
    zDm: Float64Array.from({ length: n }, (_, v) => m.positions[3 * v + 2] * 10),
    indices: m.indices,
    surfaces
  };
}

const boxMesh = (...[x0, y0, x1, y1]: Box): LocalMesh =>
  solidMeshes({ solids: [{ name: 'box', box: [x0, y0, 0, x1, y1, 30] }] })[0].mesh;

const circle = (radius: number, corners: number): Point2[] =>
  Array.from({ length: corners }, (_, k) => {
    const angle = (2 * Math.PI * (k + 0.3)) / corners;
    return [radius * Math.cos(angle), radius * Math.sin(angle)];
  });
const drum = (radius: number, corners: number, curved = true): LocalMesh =>
  solidMeshes({
    solids: [
      {
        name: 'drum',
        levels: [{ z: 0, outline: circle(radius, corners) }, { z: 20 }],
        ...(curved ? { curved } : {})
      }
    ]
  })[0].mesh;

const less = (m: LocalFit, triangles: number): LocalFit => ({
  ...m,
  indices: m.indices.slice(3 * triangles),
  surfaces: m.surfaces.slice(triangles)
});
/** With the first triangle repeated until there are `count`. */
const padded = (m: LocalFit, count: number): LocalFit => {
  const added = count - m.surfaces.length;
  const again = <T>(of: ArrayLike<T>) => Array.from({ length: added }, () => [...Array.from(of)]);
  return {
    ...m,
    indices: Uint32Array.from([...m.indices, ...again(m.indices.slice(0, 3)).flat()]),
    surfaces: Uint8Array.from([...m.surfaces, ...again(m.surfaces.slice(0, 1)).flat()])
  };
};

interface Change {
  /** In place of the box, in both versions. */
  plain?: LocalFit;
  footprint?: Ring[];
  plainWallM?: number;
  detailedWallM?: number;
  pastFootprintM?: number;
  detailedPastM?: number;
  pastSupportM?: number;
  plainTriangles?: number;
  detailedTriangles?: number;
  hole?: boolean;
  detailedHole?: boolean;
  detailed?: null;
  accepted?: string;
  replaces?: ShapeFile['replaces'];
  lots?: ReadonlyMap<string, Ring[]>;
  neighbours?: { bid: string; rings: Ring[] }[];
  cutter?: Cutter;
}

const WEST = rect(-20, 0, 0, 20);
const EAST = rect(0, 0, 20, 20);
const TWO_LOTS = new Map([
  ['west', WEST],
  ['east', EAST]
]);

let cutter: Cutter;
beforeAll(async () => {
  cutter = await createCutter();
});

/** A box 24 by 10 m over the line between two lots of 20 m, run through `modelBuilding`. */
function model(change: Change = {}): ReturnType<typeof modelBuilding> {
  const box = (past = 0): LocalFit => placed(boxMesh(-12.3, 4.2 - past, 11.7, 14.2));
  let plain = change.plain ?? box(change.pastFootprintM);
  let detailed = change.plain ?? box(change.detailedPastM ?? change.pastFootprintM);
  if (change.plainTriangles) plain = padded(plain, change.plainTriangles);
  if (change.detailedTriangles) detailed = padded(detailed, change.detailedTriangles);
  if (change.hole) plain = less(plain, 1);
  if (change.detailedHole) detailed = less(detailed, 1);
  const shape = { solids: [] };
  const errors = (wallM: number) => ({ wallM, roofM: 0.4, triangles: 12 });
  const file: ShapeFile = {
    format: 'sfh-shape/1',
    bid: 'made',
    lots: ['west', 'east'],
    sources: ['LiDAR'],
    guesses: [],
    frame: { crs: 'EPSG:7131', origin: [0, 0], angle: 0 },
    pastFootprintM: 0,
    plain: shape,
    detailed: change.detailed === null ? null : shape,
    ...(change.accepted ? { accepted: change.accepted } : {}),
    ...(change.replaces ? { replaces: change.replaces } : {}),
    scores: {
      hashes: { shape: '', today: '', points: '' },
      points: 1,
      today: { wallM: 1, roofM: 1, triangles: 1 },
      plain: errors(change.plainWallM ?? 0.5),
      detailed: change.detailed === null ? null : errors(change.detailedWallM ?? 0.3),
      pastFootprintM: 0,
      pastSupportM: change.pastSupportM ?? null,
      pastSilentShare: null
    }
  };
  return modelBuilding({
    file,
    plain,
    detailed,
    lots: change.lots ?? TWO_LOTS,
    footprint: change.footprint ?? rect(-12.3, 4.2, 11.7, 14.2),
    neighbours: change.neighbours ?? [],
    cutter: change.cutter ?? cutter
  });
}
function drawn(change: Change = {}): ModelledBuilding {
  const b = model(change);
  if ('fallback' in b) throw new Error(`${b.fallback}: ${b.why}`);
  return b;
}

const maxX = (m: SolidMesh): number => Math.max(...m.x);
const minX = (m: SolidMesh): number => Math.min(...m.x);
const triangleCount = (m: SolidMesh): number => m.indices.length / 3;
/** The plan area under the up-facing triangles, square metres. */
function planAreaM2(meshes: Iterable<SolidMesh | LocalFit>): number {
  const up: Ring[] = [];
  for (const m of meshes) {
    const south = 'normals' in m ? 1 : -1; // a fit keeps its winding with y north
    const [ox, oy] = 'x0' in m ? [m.x0, m.y0] : [0, 0];
    for (let t = 0; t < m.indices.length; t += 3) {
      const ring = [0, 1, 2].map((k): Point2 => {
        const v = m.indices[t + k];
        return [m.x[v] + ox - X0, m.y[v] + oy - Y0];
      });
      if (south * ops.area([ring]) > 0) up.push(south > 0 ? ring : ring.reverse());
    }
  }
  return up.length ? ops.area(ops.union(up)) * UNIT ** 2 : 0;
}
/** The lot whose region holds a point given in metres about the made place. */
function ownerOf(regions: ReadonlyMap<string, Ring[]>, [x, y]: Point2): string | undefined {
  const at = onGrid(x, y);
  const holds = (rings: Ring[]) => rings.filter((ring) => pointInRing(at, ring)).length % 2 === 1;
  const owners = [...regions].filter(([, rings]) => holds(rings)).map(([lot]) => lot);
  expect(owners.length).toBeLessThanOrEqual(1);
  return owners[0];
}

describe('lotRegions', () => {
  const step = TOWERS.regionStepM / UNIT;

  it('gives what no lot holds to the nearest lot', () => {
    const lots = new Map([
      ['west', rect(0, 0, 20, 10)],
      ['east', rect(20, 0, 40, 10)]
    ]);
    const regions = lotRegions(lots, rect(-6, -8, 46, 18), step);
    expect(ownerOf(regions, [-3, 5])).toBe('west');
    expect(ownerOf(regions, [43, 5])).toBe('east');
    // past the end of the line between them too, whichever lot comes first
    for (const [y, x] of [-7.5, -4, -1, 11, 14, 17.5].flatMap((y) =>
      [0.3, 2, 6].map((x) => [y, x])
    )) {
      expect(ownerOf(regions, [20 - x, y]), `${-x}, ${y}`).toBe('west');
      expect(ownerOf(regions, [20 + x, y]), `${x}, ${y}`).toBe('east');
    }
  });

  it('halves the corner between two lots that meet at an angle', () => {
    // west faces south, east faces west: the ground between them is nearest west above the diagonal
    const lots = new Map([
      ['west', rect(-20, 0, 0, 20)],
      ['east', rect(0, -20, 20, 20)]
    ]);
    const regions = lotRegions(lots, rect(-9, -9, 5, 5), step);
    for (const far of [1, 3, 7]) {
      expect(ownerOf(regions, [-far, -far + 0.5])).toBe('west');
      expect(ownerOf(regions, [-far + 0.5, -far])).toBe('east');
    }
  });

  it('leaves the line between two lots where it is, and covers the plan once', () => {
    const plan = rect(-26, -6, 25, 24);
    const regions = lotRegions(TWO_LOTS, plan, step);
    for (const [lot, own] of TWO_LOTS)
      expect(ops.area(ops.difference(ops.region(own), regions.get(lot)!))).toBeLessThan(0.1);
    const both = [...regions.values()];
    expect(ops.area(ops.difference(ops.region(plan), both.flat()))).toBeLessThan(0.1);
    const sum = both.reduce((total, rings) => total + ops.area(rings), 0);
    expect(sum - ops.area(ops.union(...both))).toBeLessThan(0.1);
  });

  it('gives lots that hold the whole plan back as they are', () => {
    const regions = lotRegions(TWO_LOTS, rect(-12, 4, 12, 14), step);
    for (const [lot, own] of TWO_LOTS)
      expect(ops.area(regions.get(lot)!)).toBeCloseTo(ops.area(ops.region(own)), 1);
  });
});

describe('the cut', () => {
  it('cuts along the line between two lots, and only there', () => {
    const b = drawn();
    expect(b).toMatchObject({ near: 'detailed', detailedFallback: null, overlaps: [] });
    for (const version of ['plain', 'detailed'] as const) {
      const [west, east] = ['west', 'east'].map((lot) => b.pieces.get(lot)![version]);
      expect(maxX(west)).toBe(minX(east));
      expect(maxX(west)).toBe(X0);
      expect([triangleCount(west), triangleCount(east)]).toEqual([12, 12]);
      for (const piece of [west, east]) {
        expect(solidEdgeUse(piece).open).toBe(0);
        expect(signedVolume6(piece)).toBeGreaterThan(0);
      }
      expect(planAreaM2([west, east]) / 240).toBeCloseTo(1, 1); // to a step on each side
    }
  });

  it('keeps a wall past its lot, on the nearest one', () => {
    const b = drawn({ pastFootprintM: 7 }); // 2.8 m past both lots
    expect(b.pastFootprintM).toBeCloseTo(7, 1);
    const [west, east] = ['west', 'east'].map((lot) => b.pieces.get(lot)!.plain);
    expect(maxX(west)).toBe(minX(east));
    expect(planAreaM2([west, east]) / (24 * 17)).toBeCloseTo(1, 2);
  });

  it('a lot the model does not reach gets an empty mesh, not a fault', () => {
    const b = drawn({ lots: new Map([...TWO_LOTS, ['far', rect(20, 0, 40, 20)]]) });
    expect(b.pieces.get('far')!.plain.indices.length).toBe(0);
    expect(b.pieces.get('far')!.detailed.indices.length).toBe(0);
    expect([...b.pieces.keys()].sort()).toEqual(['east', 'far', 'west']);
    expect(b.leftOut).toEqual([]); // nothing of it is lost
  });

  it('gives the same pieces whatever order the lots come in', () => {
    // the two hold the same 4 m, which goes to one of them
    const lots: [string, Ring[]][] = [
      ['west', rect(-20, 0, 2, 20)],
      ['east', rect(-2, 0, 20, 20)]
    ];
    const [one, other] = [lots, [...lots].reverse()].map((l) => drawn({ lots: new Map(l) }));
    expect([...one.pieces]).toEqual([...other.pieces]);
    expect([...one.pieces.keys()]).toEqual(['east', 'west']);
  });

  it('leaves out a part thinner than the grid holds', () => {
    // 1 cm of the box stands on the lot to its east
    const east = rect(11.69, 0, 30, 20);
    const lots = new Map([
      ['west', rect(-20, 0, 11.69, 20)],
      ['east', east]
    ]);
    const b = drawn({ lots });
    expect(b.pieces.get('east')!.plain.indices.length).toBe(0);
    expect(planAreaM2([b.pieces.get('west')!.plain]) / 240).toBeCloseTo(1, 1);
    // and says what was lost: 1 cm by 10 m by 30 m
    expect(b.leftOut).toEqual([
      { lot: 'east', version: 'plain', volumeM3: expect.closeTo(3, 1) },
      { lot: 'east', version: 'detailed', volumeM3: expect.closeTo(3, 1) }
    ]);
  });

  it('lights a wall the same on both sides of the line between two lots', () => {
    // a front 60 m high over the line, and on the lot to the east a tower over it
    const low = [[-12, 5], [12, 5], [12, 15], [-12, 15]] as Point2[]; // prettier-ignore
    const high = [[4, 5], [12, 5], [12, 15], [4, 15]] as Point2[]; // prettier-ignore
    const levels = [{ z: 0, outline: low }, { z: 30 }, { z: 60 }, { z: 60, outline: high }];
    const rows = [80, 110, 140, 170, 200].map((z) => ({ z }));
    const [{ mesh }] = solidMeshes({ solids: [{ name: 'made', levels: [...levels, ...rows] }] });
    const whole = placed(mesh);
    const b = drawn({ plain: whole, footprint: rect(-12, 5, 12, 15) });
    const [west, east] = ['west', 'east'].map((lot) => b.pieces.get(lot)!.plain);
    expect([west, east].map((m) => Math.max(...m.zDm))).toEqual([600, 2000]);
    /** The gradients of a piece's front at each height, on the line between the lots only or all. */
    const front = (m: SolidMesh, onLine: boolean) => {
      const at = new Map<number, Set<number>>();
      for (let v = 0; v < m.x.length; v++) {
        if (m.normals[3 * v + 1] !== 127 || (onLine && m.x[v] !== X0)) continue;
        at.set(m.zDm[v] / 10, (at.get(m.zDm[v] / 10) ?? new Set()).add(m.gradient[v]));
      }
      return [...at].sort(([p], [q]) => p - q).map(([z, of]) => [z, ...of]);
    };
    const uncut = (z: number) => [z, uncutWallGradient(z, 0, 200)];
    expect(front(west, true).length).toBeGreaterThan(1);
    expect(front(west, true)).toEqual(front(west, true).map(([z]) => uncut(z)));
    expect(front(east, true)).toEqual(front(west, true));
    for (const m of [west, east])
      expect(front(m, false)).toEqual(front(m, false).map(([z]) => uncut(z)));
  });

  it('does not cut a building on one lot', () => {
    const cut = () => {
      throw new Error('cut');
    };
    const b = drawn({ lots: new Map([['west', WEST]]), cutter: cut });
    expect(b.pieces.get('west')!.plain).toEqual(snapModel(placed(boxMesh(-12.3, 4.2, 11.7, 14.2))));
  });
});

describe('the checks', () => {
  it.each<[string, Change]>([
    ['past', { pastFootprintM: 8.1 }],
    ['support', { pastSupportM: 1.4 }],
    ['triangles', { plainTriangles: 1501 }],
    ['score', { plainWallM: 9 }],
    ['open', { hole: true }],
    ['cut', { cutter: () => null }],
    ['sum', { cutter: (fit) => fit }]
  ])('falls back whole for %s', (reason, change) => {
    const b = model(change);
    expect(b).toMatchObject({ fallback: reason });
    expect((b as { why: string }).why).not.toBe('');
  });

  it.each<[string, Change]>([
    ['past', { detailedPastM: 8.1 }],
    ['triangles', { detailedTriangles: 25_001 }],
    ['score', { detailedWallM: 9 }],
    ['open', { detailedHole: true }]
  ])('%s of the detailed shape leaves plain near', (reason, change) => {
    const b = drawn(change);
    expect(b).toMatchObject({ near: 'plain', detailedFallback: reason });
    expect(b.pastFootprintM).toBeLessThan(0.1);
    for (const { plain, detailed } of b.pieces.values()) expect(detailed).toBe(plain);
  });

  it('a file with no detailed shape draws plain near, and that is no fallback', () => {
    expect(drawn({ detailed: null })).toMatchObject({ near: 'plain', detailedFallback: null });
  });

  it('an accepted landmark skips its score and its support, and no other check', () => {
    const accepted = 'owner, 2026-12-22';
    expect(drawn({ accepted, plainWallM: 9, pastSupportM: 3 }).near).toBe('detailed');
    for (const [reason, change] of [
      ['triangles', { plainTriangles: 1501 }],
      ['past', { pastFootprintM: 8.1 }],
      ['open', { hole: true }]
    ] as const)
      expect(model({ accepted, ...change })).toMatchObject({ fallback: reason });
  });

  it('allows as many triangles as the limit', () => {
    // a round wall of 376 corners: 2 a wall and 374 a cap
    const fit = placed(drum(10, 376));
    expect(fit.surfaces.length).toBe(TOWERS.plainTriangles);
    const file = readShapeFiles(TOWERS_DIR).get('626a57f8-ccf3-497d-a764-266e91e9253d')!;
    const on = { lots: new Map([['west', WEST]]), footprint: rect(-9, -9, 9, 9), neighbours: [] };
    expect(modelBuilding({ file, plain: fit, detailed: fit, ...on, cutter })).toHaveProperty(
      'near'
    );
  });

  it('reports the area inside a neighbour, not inside a replaced building', () => {
    const b = drawn({
      replaces: [{ bid: 'old wing' }],
      neighbours: [
        { bid: 'next', rings: rect(8.7, 12.2, 30, 40) }, // 3 by 2 m of the box
        { bid: 'old wing', rings: rect(-12.3, 4.2, -6, 9) },
        { bid: 'beside', rings: rect(11.7, 0, 30, 12.2) }
      ]
    });
    expect(b.overlaps).toEqual([{ bid: 'next', areaM2: expect.closeTo(6, 1) }]);
  });
});

/** The corners of a mesh by place, each with the normals of the triangles that pass `keep`. */
function normalsByCorner(m: SolidMesh, keep: (normal: number[]) => boolean): string[][] {
  const at = new Map<string, string[]>();
  for (let v = 0; v < m.x.length; v++) {
    const normal = [...m.normals.subarray(3 * v, 3 * v + 3)];
    if (!keep(normal)) continue;
    const key = `${m.x[v]},${m.y[v]},${m.zDm[v]}`;
    at.set(key, [...(at.get(key) ?? []), normal.join()]);
  }
  return [...at.values()];
}

describe('snapModel', () => {
  const isWall = (n: number[]) => Math.abs(n[2]) < 64;

  it('blends a cylinder and keeps its rim sharp', () => {
    const m = snapModel(placed(drum(10, 16)));
    const walls = normalsByCorner(m, isWall);
    expect(walls).toHaveLength(32);
    const wallNormalSpreadAtCorner = Math.max(...walls.map((n) => new Set(n).size - 1));
    expect(wallNormalSpreadAtCorner).toBe(0); // both walls at a corner share one normal
    const capNormals: number[][] = [];
    for (let v = 0; v < m.x.length; v++) {
      const normal = [...m.normals.subarray(3 * v, 3 * v + 3)];
      const [x, y] = [(m.x[v] - X0) * UNIT, (m.y[v] - Y0) * UNIT];
      if (!isWall(normal)) capNormals.push(m.zDm[v] ? normal : normal.map((n) => -n));
      // a wall's points out from the axis
      else expect((normal[0] * x + normal[1] * y) / (127 * Math.hypot(x, y))).toBeGreaterThan(0.99);
    }
    expect(capNormals.every((n) => n[2] === 127)).toBe(true);
  });

  it('keeps a drum that is not marked curved sharp at every wall', () => {
    const walls = normalsByCorner(snapModel(placed(drum(10, 16, false))), isWall);
    expect(Math.min(...walls.map((n) => new Set(n).size))).toBe(2);
  });

  /** A box turned out of line with the grid. */
  const turnedBox = (...box: Box): LocalFit =>
    placed(boxMesh(...box), (x, y) => [0.8 * x - 0.6 * y, 0.6 * x + 0.8 * y]);

  it('gives a flat shape the normals snapFit gives, where its corners are on the grid', () => {
    const f = turnedBox(-12.3, 4.2, 11.7, 14.2);
    const whole = { ...f, x: f.x.map(Math.round), y: f.y.map(Math.round) };
    const [m, asFit] = [snapModel(whole), snapFit(whole)];
    expect({ ...m, gradient: null }).toEqual({ ...asFit, gradient: null });
  });

  it('gives a flat face its direction before rounding, however narrow it is', () => {
    const f = turnedBox(-12.3, 4.2, 11.7, 4.6); // its ends are 0.4 m wide
    const m = snapModel(f);
    expect(storedNormalsOff(m, f, UNIT)).toHaveLength(12);
    expect(mostOff(storedNormalsOff(m, f, UNIT))).toBeLessThan(0.5);
    expect(mostOff(storedNormalsOff(snapFit(f), f, UNIT))).toBeGreaterThan(3);
    // and the rest is what snapFit gives
    const others = { normals: null, gradient: null };
    expect({ ...m, ...others }).toEqual({ ...snapFit(f), ...others });
  });

  /** A box from `z0` to `z1` metres, its walls cut into rows `rowM` high. */
  const rowsBox = (z0: number, z1: number, rowM: number): LocalFit => {
    const count = Math.round((z1 - z0) / rowM);
    const levels = Array.from({ length: count }, (_, k) => ({ z: z0 + (k + 1) * rowM }));
    const outline = [[0, 0], [30, 0], [30, 20], [0, 20]] as Point2[]; // prettier-ignore
    const [{ mesh }] = solidMeshes({
      solids: [{ name: 'shaft', levels: [{ z: z0, outline }, ...levels] }]
    });
    return placed(mesh);
  };
  /** The share of its light a wall keeps at each height of its corners, as the shader clamps it. */
  const lit = (m: SolidMesh): Map<number, number> => {
    const at = new Map<number, number>();
    for (let v = 0; v < m.x.length; v++) {
      if (m.normals[3 * v + 2] !== 0) continue;
      const share = Math.min(1, Math.max(WALL_LIGHT_FLOOR, m.gradient[v] / 255));
      const held = at.get(m.zDm[v]);
      if (held !== undefined) expect(share).toBe(held);
      at.set(m.zDm[v], share);
    }
    return at;
  };
  const ONE_STEP = 1 / 255;

  // over 150 m tall, under it, short enough to stay under the floor, and off the ground
  it.each([
    [0, 300],
    [0, 120],
    [0, 60],
    [0.5, 90],
    [40, 100]
  ])(
    // prettier-ignore
    'lights a wall from %d to %d m the same in rows as uncut, and uncut as an ordinary wall',
    (z0, z1) => {
      const uncut = lit(snapModel(rowsBox(z0, z1, z1 - z0)));
      const asFit = lit(snapFit(rowsBox(z0, z1, z1 - z0)));
      expect([...uncut.keys()].sort((a, b) => a - b)).toEqual([z0 * 10, z1 * 10]);
      expect(uncut).toEqual(asFit);

      const rows = lit(snapModel(rowsBox(z0, z1, (z1 - z0) / 20)));
      expect(rows.size).toBe(21);
      const [low, high] = [uncut.get(z0 * 10)!, uncut.get(z1 * 10)!];
      for (const [zDm, share] of rows) {
        const straight = low + ((high - low) * (zDm / 10 - z0)) / (z1 - z0);
        expect(Math.abs(share - straight)).toBeLessThanOrEqual(ONE_STEP);
      }
    }
  );

  /** A solid of levels, whose walls are `curved` or flat, set down at the made place. */
  const levelled = (levels: { z: number; outline?: Point2[] }[], curved = false): LocalFit =>
    placed(
      solidMeshes({ solids: [{ name: 'made', levels, ...(curved ? { curved } : {}) }] })[0].mesh
    );
  /** Which triangles the shader finds both wall and roof on, by the normals at their corners. */
  const crossing = (m: SolidMesh): number[] =>
    Array.from({ length: triangleCount(m) }, (_, t) => t).filter((t) => {
      const sides = [0, 1, 2].map((k) => Math.abs(m.normals[3 * (3 * t + k) + 2]) < 12.7);
      return new Set(sides).size === 2;
    });

  it.each([
    ['tall', 1],
    ['low', 0.4]
  ])('gives a %s wall that curves over the line its full light where the line is', (_, scale) => {
    // metres across, at each height
    const profile = [[0, 20], [40, 20], [80, 20], [120, 19.5], [140, 18], [160, 14], [170, 8]]; // prettier-ignore
    const levels = profile.map(([z, r]) => ({ z: z * scale, outline: circle(r * scale, 24) }));
    const m = snapModel(levelled(levels, true));
    const over = crossing(m);
    const top = Math.min(...over.flatMap((t) => [0, 1, 2].map((k) => m.zDm[3 * t + k])));
    expect(over.length).toBeGreaterThan(0);
    expect(top).toBeGreaterThan(0);
    for (const t of over)
      expect([0, 1, 2].map((k) => m.gradient[3 * t + k])).toEqual([255, 255, 255]);
    const low = WALL_LIGHT_FLOOR * 255;
    for (let v = 0; v < m.x.length; v++) {
      if (Math.abs(m.normals[3 * v + 2]) >= 12.7) continue;
      const share = Math.min(1, m.zDm[v] / top);
      expect(Math.abs(m.gradient[v] - low - (255 - low) * share)).toBeLessThanOrEqual(0.5);
    }
  });

  it('lights the walls below and above a ledge the grid flattens as one', () => {
    // 2 cm, a sixth of a grid step, and the wall above has corners the wall below has not
    const low = [[0, 0], [20, 0], [20, 20], [0, 20]] as Point2[]; // prettier-ignore
    const [a, b] = [0.02, 19.98];
    const high = [[a, a], [10, a], [b, a], [b, 10], [b, b], [10, b], [a, b], [a, 10]] as Point2[]; // prettier-ignore
    const m = snapModel(
      levelled([{ z: 0, outline: low }, { z: 60 }, { z: 60, outline: high }, { z: 120 }])
    );
    const upright = [...m.x.keys()].filter((v) => m.normals[3 * v + 2] === 0);
    const lights = new Set(upright.map((v) => `${m.zDm[v] / 10} ${m.gradient[v]}`));
    expect(lights).toEqual(
      new Set([0, 60, 120].map((z) => `${z} ${uncutWallGradient(z, 0, 120)}`))
    );
  });

  it('leaves the fade beside a flat face that leans past the line from the ground up', () => {
    const side = (z: number) => 60 - 0.2 * z;
    const levels = [0, 30, 60, 90, 120, 150].map((z) => ({
      z,
      outline: [[0, 0], [20, 0], [20, side(z)], [0, side(z)]] as Point2[] // prettier-ignore
    }));
    const m = snapModel(levelled(levels));
    expect(crossing(m)).toEqual([]);
    const leans = Array.from({ length: m.x.length }, (_, v) => m.normals[3 * v + 2]);
    expect(leans.some((z) => z > 20 && z < 30)).toBe(true); // 11 degrees
    const upright = [...m.x.keys()].filter((v) => leans[v] === 0);
    const lights = new Map(upright.map((v) => [m.zDm[v] / 10, m.gradient[v]]));
    expect([...lights].sort(([p], [q]) => p - q)).toEqual(
      // the corners it shares with the leaning face's foot are lifted with that
      [0, 0.1, 30, 60, 90, 120, 150].map((z) => [z, uncutWallGradient(z, 0, 150)])
    );
  });

  it('drops a triangle the grid flattens, and stays closed', () => {
    const [m, asFit] = [snapModel(slivered()), snapFit(slivered())];
    expect([flatTriangles(asFit), flatTriangles(m)]).toEqual([1, 0]);
    expect(solidEdgeUse(m)).toEqual({ open: 0, pinched: 0 });
    expect(signedVolume6(m)).toBe(signedVolume6(asFit));
    // the roof beside it is parted at its corner, and faces up still
    expect(roofNormalsZ(m)).toEqual(roofNormalsZ(m).map(() => 127));
  });

  it('lays a needle the grid turns over back into the face beside it', () => {
    const f = foldedNeedle();
    const [m, asFit] = [snapModel(f), snapFit(f)];
    expect(turnedTriangles(asFit, f, UNIT)).toHaveLength(1);
    expect(turnedTriangles(m, f, UNIT)).toEqual([]);
    expect(solidEdgeUse(m).open).toBe(0);
    expect(triangleCount(m)).toBe(triangleCount(asFit));
    // every corner is where rounding put it
    expect(cornersOf(m)).toEqual(cornersOf(asFit));
  });

  it('lays a needle into another kind of surface, but never into or out of a curved wall', () => {
    const f = foldedNeedle();
    /** The needle's surface, and that of the roof it folds over. */
    const turnedWith = (needle: number, roof: number) => {
      const surfaces = f.surfaces.map((s, t) => (t === 2 ? needle : s === 1 ? roof : s));
      return turnedTriangles(snapModel({ ...f, surfaces }), f, UNIT).length;
    };
    expect([turnedWith(0, 1), turnedWith(1, 0), turnedWith(3, 3)]).toEqual([0, 0, 0]);
    expect([turnedWith(3, 1), turnedWith(1, 3), turnedWith(4, 3)]).toEqual([1, 1, 1]);
  });

  it('takes the swap that turns most back, its own kind of surface first', () => {
    const [own, other] = [1, 0];
    const best = (...swaps: [surface: number, less: number][]) =>
      swapToTake(own, swaps.map(([surface, less]) => ({ surface, less }))); // prettier-ignore
    expect(best([own, 1], [own, 2], [other, 3])).toMatchObject({ surface: own, less: 2 });
    expect(best([own, 0], [other, 1], [other, 3])).toMatchObject({ surface: other, less: 3 });
    expect(best([own, 0], [other, 0], [3, 5])).toBeNull();
  });
});

const mostOff = (normals: { degrees: number }[]): number =>
  normals.reduce((most, { degrees }) => Math.max(most, degrees), 0);

/** Triangles lit as a roof or a floor that carry a wall's gradient. */
function gradedLevels(m: SolidMesh): number {
  let graded = 0;
  for (let t = 0; t < m.indices.length; t += 3) {
    const corners = [...m.indices.subarray(t, t + 3)];
    const isLevel = Math.abs(m.normals[3 * corners[0] + 2]) > 95; // well under 45 degrees
    if (isLevel && corners.some((v) => m.gradient[v] !== 255)) graded++;
  }
  return graded;
}

const cornersOf = (m: SolidMesh): Set<string> =>
  new Set(Array.from(m.x, (x, v) => `${x},${m.y[v]},${m.zDm[v]}`));

/** Triangles whose corners are on one line. */
function flatTriangles(m: SolidMesh): number {
  let flat = 0;
  for (let t = 0; t < m.indices.length; t += 3) {
    const [a, b, c] = m.indices.subarray(t, t + 3);
    const u = [m.x[b] - m.x[a], m.y[b] - m.y[a], m.zDm[b] - m.zDm[a]];
    const w = [m.x[c] - m.x[a], m.y[c] - m.y[a], m.zDm[c] - m.zDm[a]];
    const cross = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    if (cross.every((v) => v === 0)) flat++;
  }
  return flat;
}

describe('a model on the map', () => {
  it('stands where its frame puts it, turned, wound outward and sorted into surfaces', async () => {
    const db = await openDuck();
    try {
      const frame = {
        crs: 'EPSG:7131' as const,
        origin: [52815.284, 28415.071] as Point2,
        angle: 44.9
      };
      const [{ mesh }] = solidMeshes({
        solids: [{ name: 'wedge', levels: [{ z: 0, rect: [-9, -4, 9, 4] }, { z: 12, rect: [-5, -4, 9, 4] }] }] // prettier-ignore
      });
      const fit = modelFit(mesh, await modelLngLat(db, mesh, frame));
      const back = await gridCorners(db, [snapModel(fit)], frame);
      const corners: LocalMesh = {
        positions: back,
        indices: Uint32Array.from({ length: back.length / 3 }, (_, v) => v),
        groups: new Uint32Array(back.length / 9)
      };
      expect(volume(corners) / volume(mesh)).toBeCloseTo(1, 1);
      for (let v = 0; v < back.length; v += 3) {
        // a leaning wall's foot has a ring of corners a decimetre over it
        const lift = Math.abs(back[v + 2] - 0.1) < 0.01 ? 0.1 : 0;
        const away = Array.from({ length: mesh.positions.length / 3 }, (_, c) =>
          Math.hypot(
            ...[0, 1, 2].map((k) => back[v + k] - mesh.positions[3 * c + k] - (k === 2 ? lift : 0))
          )
        );
        expect(Math.min(...away)).toBeLessThan(0.1); // half a step each way, half a decimetre
      }
      expect([...fit.surfaces].sort()).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 2, 2]);
    } finally {
      db.close();
    }
  });

  it('numbers each curved wall from 3, and refuses more than a byte holds', () => {
    const m = drum(10, 8);
    const at = new Float64Array(2 * (m.positions.length / 3));
    const two = { ...m, groups: m.groups.map((g, t) => (g ? 1 + (t % 2) : 0)) };
    expect(new Set(modelFit(two, at).surfaces)).toEqual(new Set([1, 2, 3, 4]));
    const many = { ...m, groups: m.groups.map((g) => (g ? 254 : 0)) };
    expect(() => modelFit(many, at)).toThrow(/curved walls/);
  });
});

const ROOT = resolve(import.meta.dirname, '../..');
/** The machine's own cache, only read: a test's setup points the shared one at an empty folder. */
const LIVE_CACHE = sharedCache(cacheRoot({ ...process.env, SFH_CACHE_DIR: undefined }));
const CITY: SolidsCommandOpts = {
  lockPath: join(ROOT, 'pipeline/sources.lock.json'),
  rawDir: LIVE_CACHE.raw,
  byName: false,
  repoRoot: ROOT
};
/** Metres: the widest a triangle that rounding turned over may be; under one grid step, 0.118 m. */
const MOST_TURNED_M = 0.11;
/** Degrees: the most a stored normal may be off the unrounded face under it. */
const MOST_NORMAL_OFF = 1;
/**
 * Square metres each file's turned triangles may add up to, a little over what they do: a tower that
 * goes past it has changed. 0 where none is named.
 */
const MOST_TURNED_M2: Record<string, number> = {
  '0233035': 55,
  '0240002': 1.2,
  '3719003': 21,
  '3722079': 5.7,
  '3725007': 17,
  '3736124': 170,
  '3748028': 1.6
};
const hasRaw = existsSync(CITY.rawDir);
const FILES = [...readShapeFiles(TOWERS_DIR).values()];

/** A committed file on the live lots: what was built, and what from. */
async function modelled(db: Duck, lot: string) {
  const file = FILES.find((f) => f.lots.includes(lot))!;
  const { footprint, neighbours } = await siteOf(
    db,
    file.bid,
    (file.replaces ?? []).map((r) => r.bid)
  );
  const [ownRings, ...theirs] = await ringsOnGrid(db, [
    footprint,
    ...neighbours.map((n) => n.rings)
  ]);
  const onLots = await lotsOf(db, file.bid, file.bid);
  const [plain, detailed] = await Promise.all(
    (['plain', 'detailed'] as const).map(async (version) => {
      const mesh = await shapeMesh(file, version);
      return modelFit(mesh, await modelLngLat(db, mesh, file.frame));
    })
  );
  const cutter = await createCutter();
  /** The pieces before they are rounded, plain's then detailed's; the whole model on one lot. */
  const cuts: (LocalFit | null)[] = [];
  const built = modelBuilding({
    file,
    plain,
    detailed,
    lots: new Map([...onLots].map(([id, polygons]) => [id, polygons.flat()])),
    footprint: ownRings,
    neighbours: neighbours.map(({ bid }, i) => ({ bid, rings: theirs[i] })),
    cutter: (fit, region) => {
      cuts.push(cutter(fit, region));
      return cuts[cuts.length - 1];
    }
  });
  if (!cuts.length) cuts.push(plain, detailed);
  return { built, file, cuts, whole: { plain, detailed } };
}

describe.skipIf(!hasRaw)(`the files on the live lots (needs ${CITY.rawDir})`, () => {
  let db: Duck;
  beforeAll(async () => {
    db = await openCity(CITY, join(ROOT, 'pipeline/.cache/towers'));
  }, 600_000);
  afterAll(() => db?.close());

  it('181 Fremont keeps every wall past its lot line', async () => {
    const { built: b, whole } = await modelled(db, '3719450');
    if ('fallback' in b) throw new Error(`${b.fallback}: ${b.why}`);
    expect(b.pastFootprintM).toBeGreaterThan(4);
    expect(b.pastFootprintM).toBeLessThanOrEqual(8);
    for (const version of ['plain', 'detailed'] as const) {
      const pieces = [...b.pieces.values()].map((p) => p[version]);
      expect(planAreaM2(pieces) / planAreaM2([whole[version]])).toBeCloseTo(1, 2);
    }
  });

  it.each(FILES.map((f) => [f.lots[0], f] as const))(
    '%s is drawn in both versions, a closed piece a lot, nothing facing the wrong way',
    async (lot, file) => {
      const { built: b, cuts } = await modelled(db, lot);
      if ('fallback' in b) throw new Error(`${b.fallback}: ${b.why}`);
      expect(b.detailedFallback).toBeNull();
      expect(b.near).toBe(file.detailed ? 'detailed' : 'plain');
      // the file's is rounded to 0.1 m, and a metre of the grid is up to 0.3% off one of the file's
      const offRecord = Math.abs(b.pastFootprintM - file.pastFootprintM);
      expect(offRecord).toBeLessThanOrEqual(0.05 + 0.003 * file.pastFootprintM);
      expect([...b.pieces.keys()].sort()).toEqual(file.lots);
      const versions = file.detailed ? (['plain', 'detailed'] as const) : (['plain'] as const);
      const unrounded = [...cuts];
      let turnedM2 = 0;
      for (const version of versions)
        for (const pieces of b.pieces.values()) {
          const piece = pieces[version];
          const from = unrounded.shift();
          if (!piece.indices.length) continue;
          expect(solidEdgeUse(piece).open).toBe(0);
          expect(signedVolume6(piece)).toBeGreaterThan(0);
          expect(flatTriangles(piece)).toBe(0);
          const off = storedNormalsOff(piece, from!, UNIT);
          expect(off.filter((n) => n.degrees > MOST_NORMAL_OFF)).toEqual([]);
          expect(gradedLevels(piece)).toBe(0);
          const turned = turnedTriangles(piece, from!, UNIT);
          expect(turned.filter((t) => t.widthM > MOST_TURNED_M)).toEqual([]);
          turnedM2 += turned.reduce((sum, { areaM2 }) => sum + areaM2, 0);
        }
      expect(turnedM2).toBeLessThanOrEqual(MOST_TURNED_M2[lot] ?? 0);
    },
    60_000
  );

  it('comes out the same each time', async () => {
    const [one, two] = [await modelled(db, '3725129'), await modelled(db, '3725129')];
    expect(one.built).toEqual(two.built);
  });
});
