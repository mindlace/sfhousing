// Rims and roofs of a version 3 shape file: the solids they come to, as meshes and by volume.
import { describe, expect, it } from 'vitest';
import { heightsOf } from '../assayer/shared-ground';
import { solidAt } from '../assayer/plans';
import { solidFindings } from '../lib/towers/check';
import { openEdgeCount, shapeMesh } from '../lib/towers/join';
import {
  formatShapeFile,
  parseShapeFile,
  shapeHash,
  shapeProblems,
  type Point2,
  type Point3,
  type ShapeFile,
  type ShapeSolid
} from '../lib/towers/shape';
import { solidMeshes, type LocalMesh } from '../lib/towers/solids';
import { openEdges, volume } from '../lib/towers/surface';
import { ringArea } from '../../src/lib/solids/rings';

/** A file as its text has it. */
const written = (solids: unknown, over: object = {}, format = 'sfh-shape/3') => ({
  format,
  bid: 'a',
  lots: ['0001'],
  sources: ['LiDAR'],
  guesses: [],
  frame: { crs: 'EPSG:7131', origin: [52815.284, 28415.071], angle: 44.9 },
  pastFootprintM: 0,
  shape: { solids, ...over }
});
const read = (...solids: unknown[]): ShapeFile =>
  parseShapeFile(JSON.stringify(written(solids)), 'x.json');
const solidsOf = (...items: unknown[]) => read(...items).shape.solids;
const problemsOf = (...solids: unknown[]) => shapeProblems(written(solids));

type FacesSolid = Extract<ShapeSolid, { faces: unknown }>;
const facesOf = (solid: ShapeSolid): FacesSolid['faces'] => ('faces' in solid ? solid.faces : []);
const meshOf = (solid: ShapeSolid): LocalMesh => solidMeshes({ solids: [solid] })[0].mesh;

/** The volume of the solids, each of which is closed. */
function volumeOf(solids: readonly ShapeSolid[]): number {
  return solids.reduce((sum, solid) => {
    const mesh = meshOf(solid);
    expect(openEdges(mesh)).toBe(0);
    return sum + volume(mesh);
  }, 0);
}
/** Cubic metres a volume of written numbers may be off, and one of numbers that were rounded. */
const [EXACT_M3, ROUNDED_M3] = [1e-6, 1e-4];
const expectVolume = (solids: readonly ShapeSolid[], m3: number, off = EXACT_M3) =>
  expect(Math.abs(volumeOf(solids) - m3)).toBeLessThan(off);

/** The mesh's corners, each once. */
const cornersOf = (solid: ShapeSolid): Point3[] => {
  const { positions } = meshOf(solid);
  return Array.from({ length: positions.length / 3 }, (_, v) => [
    positions[3 * v],
    positions[3 * v + 1],
    positions[3 * v + 2]
  ]);
};

const RECT = [0, 0, 15, 22];
const L: Point2[] = [[0, 0], [6, 0], [6, 2], [2, 2], [2, 5], [0, 5]]; // prettier-ignore
const rim = (over: object) => ({ name: 'parapet', rim: { z: [3, 4.1], ...over } });

describe('a rim', () => {
  it('is mitred on a rect, in, out and both', () => {
    const [inner, outer, whole] = [14.4 * 21.4, 15.4 * 22.4, 330];
    expectVolume(solidsOf(rim({ rect: RECT, in: 0.3 })), (whole - inner) * 1.1);
    expectVolume(solidsOf(rim({ rect: RECT, out: 0.2 })), (outer - whole) * 1.1);
    expectVolume(solidsOf(rim({ rect: RECT, in: 0.3, out: 0.2 })), (outer - inner) * 1.1);
    expect(solidsOf(rim({ rect: RECT, in: 0.3, out: 0 }))).toEqual([
      {
        name: 'parapet',
        items: ['parapet'],
        levels: [
          {
            z: 3,
            outline: [[0, 0], [15, 0], [15, 22], [0, 22]], // prettier-ignore
            holes: [[[0.3, 0.3], [14.7, 0.3], [14.7, 21.7], [0.3, 21.7]]] // prettier-ignore
          },
          { z: 4.1 }
        ]
      }
    ]);
  });

  it('is mitred on an L, at its inner corner too', () => {
    const [solid] = solidsOf(rim({ outline: L, in: 0.3 }));
    expect('levels' in solid && solid.levels[0].holes).toEqual([
      [[0.3, 0.3], [5.7, 0.3], [5.7, 1.7], [1.7, 1.7], [1.7, 4.7], [0.3, 4.7]] // prettier-ignore
    ]);
    expectVolume([solid], (18 - 11.76) * 1.1);
    const [out] = solidsOf(rim({ outline: L, out: 0.5 }));
    expect('levels' in out && out.levels[0].outline?.[3]).toEqual([2.5, 2.5]);
  });

  it('is as wide on a slant, and on a wall that has a corner in its middle', () => {
    const slant: Point2[] = [[0, 0], [4, 0], [8, 0], [8, 6], [3, 6]]; // prettier-ignore
    const [solid] = solidsOf(rim({ outline: slant, in: 0.3 }));
    const hole = 'levels' in solid ? solid.levels[0].holes![0] : [];
    expect(hole[1]).toEqual([4, 0.3]);
    // each corner beside the slant is 0.3 m from it
    const length = Math.hypot(3, 6);
    for (const [x, y] of [hole[0], hole[4]])
      expect(Math.abs((6 * x - 3 * y) / length - 0.3)).toBeLessThan(1e-6);
    volumeOf([solid]);
  });

  it('runs along two sides only, square at its ends', () => {
    const solids = solidsOf(rim({ rect: RECT, in: 0.3, sides: [[0, 2]] }));
    expect(solids).toMatchObject([
      {
        name: 'parapet, side 1',
        items: ['parapet'],
        levels: [
          { z: 3, outline: [[0, 0], [15, 0], [15, 22], [14.7, 22], [14.7, 0.3], [0, 0.3]] }, // prettier-ignore
          { z: 4.1 }
        ]
      }
    ]);
    expectVolume(solids, (37 * 0.3 - 0.09) * 1.1);

    const apart = solidsOf(rim({ rect: RECT, in: 0.3, out: 0.1, sides: [[0, 1], [2, 3]] })); // prettier-ignore
    expect(apart.map(({ name }) => name)).toEqual(['parapet, side 1', 'parapet, side 2']);
    expectVolume(apart, 2 * 15 * 0.4 * 1.1);
    // past the last corner to the first
    const round = solidsOf(rim({ rect: RECT, in: 0.3, sides: [[3, 1]] }));
    expect('levels' in round[0] && round[0].levels[0].outline).toEqual(
      [[0, 22], [0, 0], [15, 0], [15, 0.3], [0.3, 0.3], [0.3, 22]] // prettier-ignore
    );
  });

  it('names the sides of each copy', () => {
    const sided = rim({ rect: RECT, in: 0.3, sides: [[0, 1], [2, 3]] }); // prettier-ignore
    const names = (item: object) => solidsOf(item).map(({ name }) => name);
    expect(names({ ...sided, repeat: { z: [0, 5] } })).toEqual([
      'parapet 1, side 1',
      'parapet 1, side 2',
      'parapet 2, side 1',
      'parapet 2, side 2'
    ]);
    expect(names({ name: 'bay', group: [sided], mirror: { x: 0 } })).toEqual([
      'bay 1 / parapet, side 1',
      'bay 1 / parapet, side 2',
      'bay 2 / parapet, side 1',
      'bay 2 / parapet, side 2'
    ]);
  });

  it('turns and mirrors', () => {
    for (const turn of [0, 30, 90])
      expectVolume(
        solidsOf({ ...rim({ outline: L, in: 0.3 }), move: { turn }, mirror: { x: 9 } }),
        2 * 6.24 * 1.1,
        ROUNDED_M3
      );
  });

  it('is counted by its sides before any is made', () => {
    const sided = rim({ rect: RECT, in: 0.3, sides: [[0, 1], [1, 2], [2, 3]] }); // prettier-ignore
    expect(problemsOf({ ...sided, repeat: { z: { step: 2, count: 1e9 } } })).toEqual([
      'shape, parapet: comes to 3000000000 solids, 5000 at most'
    ]);
    const sides = Array.from({ length: 5001 }, () => [0, 1]);
    expect(problemsOf({ name: 'bay', group: [rim({ rect: RECT, in: 0.3, sides })] })).toEqual([
      'shape, bay / parapet: comes to 5001 solids, 5000 at most'
    ]);
  });

  it('refuses one that goes in further than the outline is wide, or neither in nor out', () => {
    const tooFar = /^shape, parapet: goes in 8 m, too far for the wall from corner 0 to corner 1$/;
    for (const inM of [7.5, 8, 12])
      expect(problemsOf(rim({ rect: RECT, in: inM }))).toEqual([
        expect.stringMatching(inM === 8 ? tooFar : /too far for the wall from corner 0/)
      ]);
    // a neck 0.5 m wide between two rooms: every wall is long enough
    const neck: Point2[] = [[0, 0], [4, 0], [4, 2], [9, 2], [9, 0], [13, 0], [13, 4], [9, 4], [9, 2.5], [4, 2.5], [4, 4], [0, 4]]; // prettier-ignore
    expect(problemsOf(rim({ outline: neck, in: 0.3 }))).toEqual([
      'shape, parapet: goes further in or out than the outline has room for'
    ]);
    expect(problemsOf(rim({ outline: neck, in: 0.2 }))).toEqual([]);
    for (const none of [{}, { in: 0 }, { in: 0, out: 0 }])
      expect(problemsOf(rim({ rect: RECT, ...none }))).toEqual([
        'shape, parapet: goes neither in nor out'
      ]);
  });

  /** The outline of the one solid of a rim along some walls, or the problem. */
  const along = (outline: Point2[], sides: [number, number], over: object) => {
    const item = rim({ outline, sides: [sides], ...over });
    const [problem] = problemsOf(item);
    if (problem) return problem;
    const [solid] = solidsOf(item);
    expect(volumeOf([solid])).toBeGreaterThan(0);
    return 'levels' in solid ? solid.levels[0].outline : undefined;
  };
  const tooFar = (inM: number, from: number, to: number) =>
    `shape, parapet: goes in ${inM} m, too far for the wall from corner ${from} to corner ${to}`;

  it('refuses one along some walls that comes to another wall or passes it', () => {
    const rect: Point2[] = [[0, 0], [10, 0], [10, 6], [0, 6]]; // prettier-ignore
    for (const inM of [6, 7, 20]) expect(along(rect, [0, 1], { in: inM })).toBe(tooFar(inM, 0, 1));
    expect(along(rect, [0, 1], { in: 5.9 })).toEqual([[0, 0], [10, 0], [10, 5.9], [0, 5.9]]); // prettier-ignore
    // all the walls but one
    expect(along(rect, [0, 3], { in: 0.3 })).toHaveLength(8);
    // an arm of the L is 2 m wide, whether another is behind it or not
    for (const inM of [2, 3, 5, 6]) {
      expect(along(L, [0, 1], { in: inM })).toBe(tooFar(inM, 0, 1));
      expect(along(L, [4, 5], { in: inM === 2 ? 5 : inM + 3 })).toMatch(/too far for the wall/);
    }
    expect(along(L, [0, 1], { in: 1.9 })).toHaveLength(4);
    // the far wall is 2 m away, on a slant whose numbers are rounded
    const turned = L.map(([x, y]): Point2 => [0.8 * x - 0.6 * y, 0.6 * x + 0.8 * y]);
    expect(along(turned, [0, 1], { in: 2 })).toBe(tooFar(2, 0, 1));
  });

  it('goes along two walls through an inner corner, and out only', () => {
    expect(along(L, [2, 4], { in: 0.3 })).toEqual(
      [[6, 2], [2, 2], [2, 5], [1.7, 5], [1.7, 1.7], [6, 1.7]] // prettier-ignore
    );
    expect(along(L, [2, 4], { in: 2 })).toMatch(/goes in 2 m, too far for the wall/);
    expect(along(L, [0, 1], { out: 7 })).toEqual([[0, -7], [6, -7], [6, 0], [0, 0]]); // prettier-ignore
  });

  it('ends at a wall beside it that is written in several pieces', () => {
    // the left wall has corners at 0.2 and 0.25 m, and the right one bends by a degree or so
    const pieces: Point2[] = [[0, 0], [10, 0], [10, 0.2], [9.9, 6], [0, 6], [0, 0.25], [0, 0.2]]; // prettier-ignore
    expect(along(pieces, [0, 1], { in: 0.3 })).toEqual([[0, 0], [10, 0], [10, 0.3], [0, 0.3]]); // prettier-ignore
    for (const inM of [6, 7]) expect(along(pieces, [0, 1], { in: inM })).toBe(tooFar(inM, 0, 1));
    // a step in the outline is no piece of the wall
    const step: Point2[] = [[0, 0], [10, 0], [10, 6], [1, 6], [1, 0.2], [0, 0.2]]; // prettier-ignore
    expect(along(step, [0, 1], { in: 0.3 })).toBe(tooFar(0.3, 0, 1));
  });

  it('is square at a corner that is not, over the wall beside it or short of it', () => {
    // 45 degrees at corner 0 and 135 at corner 1
    const skew: Point2[] = [[0, 0], [10, 0], [14, 4], [4, 4]]; // prettier-ignore
    expect(along(skew, [0, 1], { in: 0.3 })).toEqual([[0, 0], [10, 0], [10, 0.3], [0, 0.3]]); // prettier-ignore
    expect(along(skew, [0, 1], { in: 4 })).toBe(tooFar(4, 0, 1));
    expect(along(skew, [0, 1], { in: 5 })).toBe(tooFar(5, 0, 1));
    // both walls beside it lean over it and meet 3 m in
    const gable: Point2[] = [[0, 0], [10, 0], [5, 3]]; // prettier-ignore
    expect(along(gable, [0, 1], { in: 2 })).toHaveLength(4);
    for (const inM of [3, 5]) expect(along(gable, [0, 1], { in: inM })).toBe(tooFar(inM, 0, 1));
  });
});

const GABLE = { kind: 'gable', along: 'x' };
const HIP = { kind: 'hip', along: 'x', slope: 3 };
const SHED = { kind: 'shed', high: '+y' };
const VAULT = { kind: 'vault', along: 'x', steps: 8 };
const roof = (over: object) => ({
  name: 'roof',
  roof: { rect: [0, 0, 10, 6], base: 0, eave: 3, ridge: 5, ...over }
});
/** Along x on a rect of 10 by 6, and along y on one of 6 by 10. */
const bothWays = (kind: object) => [roof(kind), roof({ ...kind, along: 'y', rect: [0, 0, 6, 10] })];

/** The flats of 3 m to each side, 2 m high, on 10 m, and the block under them. */
const vaultM3 = (steps: number) => {
  const radius = (3 * 3 + 2 * 2) / (2 * 2);
  const angle = (4 * Math.atan(2 / 3)) / steps;
  return 180 + 10 * ((steps * radius ** 2 * Math.sin(angle)) / 2 - 3 * (radius - 2));
};
const KINDS: [string, object[], number][] = [
  ['gable', bothWays(GABLE), 240],
  ['hip', bothWays(HIP), 228],
  ['shed', ['+y', '-y', '+x', '-x'].map((high) => roof({ ...SHED, high })), 240],
  ['vault', bothWays(VAULT), vaultM3(8)]
];
/** How far from flat a face of rounded corners may be, m. */
const FLAT_M = 2e-6;

/** Fails unless each face's corners are on one plane and none lies on an edge of another face. */
function expectGoodFaces(solid: ShapeSolid): void {
  const faces = facesOf(solid);
  const corners = [
    ...new Map(faces.flatMap(({ ring }) => ring.map((p) => [p.join(), p]))).values()
  ];
  for (const { ring } of faces) {
    const normal = ring.reduce<Point3>(
      ([x, y, z], a, i) => {
        const b = ring[(i + 1) % ring.length];
        return [
          x + (a[1] - b[1]) * (a[2] + b[2]),
          y + (a[2] - b[2]) * (a[0] + b[0]),
          z + (a[0] - b[0]) * (a[1] + b[1])
        ];
      },
      [0, 0, 0]
    );
    const size = Math.hypot(...normal);
    const off = ring.map(
      (p) => p.reduce((sum, v, k) => sum + (v - ring[0][k]) * normal[k], 0) / size
    );
    expect(Math.max(...off.map(Math.abs))).toBeLessThan(FLAT_M);
    ring.forEach((a, i) => {
      const b = ring[(i + 1) % ring.length];
      const gap = (p: Point3, q: Point3) => Math.hypot(...p.map((v, k) => v - q[k]));
      for (const c of corners)
        if (gap(a, c) > 0 && gap(c, b) > 0)
          expect(gap(a, c) + gap(c, b) - gap(a, b)).toBeGreaterThan(1e-9);
    });
  }
}

describe('a roof', () => {
  it.each(KINDS)('is a closed %s of the right volume, each way round', (kind, items, m3) => {
    for (const item of items) {
      const solids = solidsOf(item);
      expect(solids).toHaveLength(1);
      expect(solids[0]).toMatchObject({ name: 'roof', items: ['roof'] });
      expectVolume(solids, m3, kind === 'vault' ? ROUNDED_M3 : EXACT_M3);
      expectGoodFaces(solids[0]);
    }
  });

  it('is high on the side a shed says', () => {
    const highAt = (high: string) =>
      cornersOf(solidsOf(roof({ ...SHED, high }))[0])
        .filter(([, , z]) => z === 5)
        .map(([x, y]) => [x, y].join())
        .sort();
    expect(highAt('+x')).toEqual(['10,0', '10,6']);
    expect(highAt('-x')).toEqual(['0,0', '0,6']);
    expect(highAt('+y')).toEqual(['0,6', '10,6']);
    expect(highAt('-y')).toEqual(['0,0', '10,0']);
  });

  it('ends the ridge in one edge', () => {
    const ridgeOf = (item: object) =>
      cornersOf(solidsOf(item)[0])
        .filter(([, , z]) => z === 5)
        .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const [along, across] = bothWays(GABLE);
    expect(ridgeOf(along)).toEqual([[0, 3, 5], [10, 3, 5]]); // prettier-ignore
    expect(ridgeOf(across)).toEqual([[3, 0, 5], [3, 10, 5]]); // prettier-ignore
    expect(ridgeOf(roof({ ...HIP, slope: 4 }))).toEqual([[4, 3, 5], [6, 3, 5]]); // prettier-ignore
  });

  it('is a pyramid as a hip whose slope is half its length', () => {
    const [solid] = solidsOf(roof({ ...HIP, slope: 5 }));
    expect(cornersOf(solid)).toHaveLength(9);
    expectVolume([solid], 180 + 40);
    // half of a length that has no exact number
    const [fine] = solidsOf(roof({ ...HIP, rect: [0.1, 0, 0.7, 6], slope: 0.3 }));
    expect(cornersOf(fine)).toHaveLength(9);
    const [third] = solidsOf(roof({ ...HIP, rect: [0, 0, 1 / 3, 6], slope: '1 / 6' }));
    expect(cornersOf(third)).toHaveLength(9);
    volumeOf([fine, third]);
  });

  it('marks a vault’s flats as one curved wall and its ends as flat', () => {
    const { positions, indices, groups } = meshOf(solidsOf(roof(VAULT))[0]);
    expect([...new Set(groups)].sort()).toEqual([0, 1]);
    expect(groups.filter((group) => group === 1)).toHaveLength(2 * 8);
    groups.forEach((group, t) => {
      const xs = [...indices.subarray(3 * t, 3 * t + 3)].map((v) => positions[3 * v]);
      if (group) expect(new Set(xs).size).toBe(2);
    });
    for (const [, [item]] of KINDS.slice(0, 3))
      expect([...new Set(meshOf(solidsOf(item)[0]).groups)]).toEqual([0]);
  });

  it('sets a vault’s flats at equal angles, up to half a circle', () => {
    const lengths = (over: object) => {
      const [solid] = solidsOf(roof({ ...VAULT, ...over }));
      return facesOf(solid)
        .filter(({ curved }) => curved)
        .map(({ ring }) => Math.hypot(...ring[1].map((v, k) => v - ring[2][k])));
    };
    for (const over of [{ steps: 4 }, { steps: 5 }, { steps: 12 }, { steps: 6, ridge: 6 }]) {
      const all = lengths(over);
      expect(all).toHaveLength(over.steps);
      for (const length of all) expect(Math.abs(length - all[0])).toBeLessThan(3e-6);
    }
  });

  it('stands on the block below it when its base is its eave', () => {
    for (const [kind, items, m3] of KINDS)
      for (const item of items) {
        const flat = { ...item, roof: { ...(item as { roof: object }).roof, base: 3 } };
        expectVolume(solidsOf(flat), m3 - 180, kind === 'vault' ? ROUNDED_M3 : EXACT_M3);
      }
  });

  const eaves = { out: 0.5, thick: 0.2 };
  /** What eaves add to a rect of 10 by 6. */
  const EAVES_M3 = 0.2 * (11 * 7 - 60);

  it('carries the slopes on past the walls', () => {
    const [solid] = solidsOf(roof({ ...GABLE, eaves }));
    const lowest = Math.min(...cornersOf(solid).flatMap(([, , z]) => (z > 0 ? [z] : [])));
    // 0.5 m further down a slope of 2 in 3, then its thickness
    expect(lowest).toBe(2.466667);
    expect(cornersOf(solid)).toContainEqual([-0.5, -0.5, 2.666667]);
    expect(cornersOf(solid)).toContainEqual([10.5, 3, 5]);
    for (const [, items, m3] of KINDS)
      for (const item of items) {
        const wide = { ...item, roof: { ...(item as { roof: object }).roof, eaves } };
        const solids = solidsOf(wide);
        expectVolume(solids, m3 + EAVES_M3, ROUNDED_M3);
        expectGoodFaces(solids[0]);
      }
  });

  it('carries on a hip whose ends are steeper or flatter than its sides', () => {
    // the ends' slope is 1 in 1, 2 in 3 and 2 in 5; the sides' 2 in 3
    for (const slope of [2, 3, 5]) {
      const [solid] = solidsOf(roof({ ...HIP, slope, eaves }));
      expectVolume([solid], 240 - 4 * slope + EAVES_M3, ROUNDED_M3);
      expectGoodFaces(solid);
      const steepest = Math.max(2 / 3, 2 / slope);
      const corner = cornersOf(solid).filter(([x, y]) => x === -0.5 && y === -0.5);
      expect(Math.max(...corner.map(([, , z]) => z))).toBeCloseTo(3 - steepest / 2, 5);
    }
  });

  it('repeats a shed as a sawtooth, turns and mirrors a roof', () => {
    const saw = solidsOf({ ...roof(SHED), repeat: { y: { step: 6, count: 4 } } });
    expect(saw.map(({ name }) => name)).toEqual(['roof 1', 'roof 2', 'roof 3', 'roof 4']);
    expectVolume(saw, 4 * 240);
    for (const turn of [0, 30, 90, 211.7])
      for (const [, items, m3] of KINDS)
        for (const item of items) {
          const wide = { ...item, roof: { ...(item as { roof: object }).roof, eaves } };
          const solids = solidsOf({ ...wide, move: { by: [3.3, 0, 1], turn }, mirror: { y: -4 } });
          expect(solids).toHaveLength(2);
          // positive: wound outward still
          expectVolume(solids, 2 * (m3 + EAVES_M3), 3 * ROUNDED_M3);
        }
  });

  it('joins with what it stands on', async () => {
    const body = { name: 'body', box: [0, 0, 0, 10, 6, 3] };
    for (const kind of [GABLE, HIP, SHED, VAULT]) {
      const file = read(body, {
        name: 'top',
        group: [roof({ ...kind, base: 1, eaves })],
        move: { by: [0, 0, 0] }
      });
      const mesh = await shapeMesh(file);
      expect(openEdgeCount(mesh)).toBe(0);
      const m3 = KINDS.find(([name]) => name === kind.kind)![2] + EAVES_M3;
      expect(Math.abs(volume(mesh) - m3)).toBeLessThan(0.01);
    }
  });

  it('is found in plan, and by its heights', () => {
    const areaAt = (item: object, z: number) => {
      const rings = solidAt(solidsOf(item)[0], z);
      return { rings: rings.length, m2: rings.reduce((sum, ring) => sum + ringArea(ring), 0) };
    };
    const m2 = (v: number) => expect.closeTo(v, 4);
    expect(areaAt(roof(GABLE), 4)).toEqual({ rings: 1, m2: m2(30) });
    expect(areaAt(roof(GABLE), 0)).toEqual({ rings: 1, m2: m2(60) });
    expect(areaAt(roof(GABLE), 5)).toEqual({ rings: 0, m2: 0 });
    expect(areaAt(roof(GABLE), -1)).toEqual({ rings: 0, m2: 0 });
    expect(areaAt(roof(HIP), 4)).toEqual({ rings: 1, m2: m2(7 * 3) });
    expect(areaAt(roof(SHED), 4)).toEqual({ rings: 1, m2: m2(30) });
    // the walls, and a strip of 0.2 by 11 m in the eaves on each side
    expect(areaAt(roof({ ...GABLE, eaves }), 2.6)).toEqual({ rings: 3, m2: m2(60 + 4.4) });
    expect(new Set(heightsOf(solidsOf(roof(GABLE))[0]))).toEqual(new Set([0, 3, 5]));
  });

  it('is told to be thin when it is', () => {
    const shape = (ridge: number) =>
      read({ ...roof({ ...SHED, base: 3, ridge }), move: { turn: 20 } }).shape;
    expect(solidFindings(shape(3.2))).toEqual({
      faults: [],
      notes: ['1 solid(s) thinner than 0.3 m: roof']
    });
    expect(solidFindings(shape(3.4))).toEqual({ faults: [], notes: [] });
  });
});

describe('both', () => {
  it('may have sums in place of their numbers', () => {
    const floors = { z: [0, 3, 6] };
    const items = [
      { name: 'a', rim: { rect: [0, 0, 'top', 'top'], z: ['top', 'top + 1'], in: 'f2 / 10' } },
      { name: 'b', rim: { outline: [[0, 0], ['f2', 0], [0, 'f2']], z: [0, 'f2'], out: '0.1 * 2' } }, // prettier-ignore
      roof({
        ...HIP,
        rect: [0, 0, 'top + 4', 'top'],
        base: 'top',
        eave: 'top + 2',
        ridge: 'top + 4',
        slope: 'f2',
        eaves: { out: 'f2 / 6', thick: '1 / 5' }
      }),
      { ...roof({ ...VAULT, steps: 'last * 4' }), name: 'c' }
    ];
    const plain = [
      { name: 'a', rim: { rect: [0, 0, 6, 6], z: [6, 7], in: 0.3 } },
      { name: 'b', rim: { outline: [[0, 0], [3, 0], [0, 3]], z: [0, 3], out: 0.2 } }, // prettier-ignore
      roof({ ...HIP, base: 6, eave: 8, ridge: 10, eaves: { out: 0.5, thick: 0.2 } }),
      { ...roof(VAULT), name: 'c' }
    ];
    const file = parseShapeFile(JSON.stringify(written(items, { floors })), 'x.json');
    expect(file.shape.solids).toEqual(solidsOf(...plain));
  });

  it('are written back as they were described, and hashed by their solids', () => {
    const items = [rim({ rect: RECT, in: 0.3 }), roof(GABLE)];
    const file = read(...items);
    const text = formatShapeFile(file);
    expect(JSON.parse(text).shape).toEqual({ solids: items });
    const [parapet, top] = items;
    expect(shapeHash(read({ ...top, name: 'b', label: 'roof' }, parapet))).toBe(shapeHash(file));
    expect(shapeHash(read(parapet, roof({ ...GABLE, ridge: 5.001 })))).not.toBe(shapeHash(file));
    const { items: _items, ...levels } = file.shape.solids[0];
    expect(shapeHash(read(levels))).toBe(shapeHash(read(parapet)));
  });
});

const EAVES = { out: 0.5, thick: 0.2 };
const BAD: [string, object, string][] = [
  ['a rim that is none', { rim: 7 }, 'the rim is not an object'],
  ['a rim of one height', { rim: { rect: RECT, in: 1, z: [3] } }, 'z is not two heights, from and to'], // prettier-ignore
  ['a rim that goes down', rim({ rect: RECT, in: 1, z: [3, 1] }), 'z 1 is lower than the level before, 3'], // prettier-ignore
  ['a rim of no height', rim({ rect: RECT, in: 1, z: [3, 3] }), 'the rim has no height, from z 3 to z 3'], // prettier-ignore
  ['a rim that goes in by a word', rim({ rect: RECT, in: true }), 'in is not a number'],
  ['a rim that goes in under 0', rim({ rect: RECT, in: -1, out: 2 }), 'in is under 0'],
  ['a rim with an unknown key', rim({ rect: RECT, in: 1, up: 1 }), 'unknown key "up"'],
  ['sides of one corner', rim({ rect: RECT, in: 1, sides: [[1, 1]] }), 'sides is not a list of pairs of two different corners'], // prettier-ignore
  ['no sides', rim({ rect: RECT, in: 1, sides: [] }), 'sides is not a list of pairs of two different corners'], // prettier-ignore
  ['sides to a corner past the last', rim({ rect: RECT, in: 1, sides: [[2, 4]] }), 'sides goes to corner 4, and the last is 3'], // prettier-ignore
  ['a rim on nothing', rim({ in: 1 }), 'the first level has no outline'],
  ['a roof that is none', { roof: 'gable' }, 'the roof is not an object'],
  ['a roof there is none of', roof({ kind: 'mansard' }), 'the kind "mansard" is not one of gable, hip, shed, vault'], // prettier-ignore
  ['a roof with a key of another', roof({ ...GABLE, slope: 2 }), 'unknown key "slope"'],
  ['a ridge that runs along z', roof({ ...GABLE, along: 'z' }), 'along is not one of x, y'],
  ['a shed high on x', roof({ ...SHED, high: 'x' }), 'high is not one of +x, -x, +y, -y'],
  ['a rect of three', roof({ ...GABLE, rect: [0, 0, 1] }), 'the rect is not four numbers'],
  ['a rect of no size', roof({ ...GABLE, rect: [0, 0, 0, 6] }), 'the rect has no size'],
  ['no eave', roof({ ...GABLE, eave: undefined }), 'eave is not a number'],
  ['3 steps', roof({ ...VAULT, steps: 3 }), 'steps is 3, not a whole number from 4 to 12'],
  ['13 steps', roof({ ...VAULT, steps: 13 }), 'steps is 13, not a whole number from 4 to 12'],
  ['half a step', roof({ ...VAULT, steps: 4.5 }), 'steps is 4.5, not a whole number from 4 to 12'], // prettier-ignore
  ['half a step as a sum', roof({ ...VAULT, steps: '5 / 2' }), 'steps "5 / 2" comes to 2.5, not a whole number from 4 to 12'], // prettier-ignore
  ['a ridge not over the eave', roof({ ...GABLE, ridge: 3 }), 'the ridge at 3 is not over the eave at 3'], // prettier-ignore
  ['a base over the eave', roof({ ...GABLE, base: 4 }), 'the base at 4 is over the eave at 3'],
  ['a slope over half', roof({ ...HIP, slope: 5.1 }), 'the slope 5.1 is over half the length, 5'],
  ['a slope of 0', roof({ ...HIP, slope: 0 }), 'the slope 0 is not over 0'],
  ['a slope over half as a sum', roof({ ...HIP, slope: '3 * 2' }), 'the slope "3 * 2" comes to 6, over half the length, 5'], // prettier-ignore
  ['a slope of 0 as a sum', roof({ ...HIP, slope: '3 - 3' }), 'the slope "3 - 3" comes to 0, not over 0'], // prettier-ignore
  ['a vault too high', roof({ ...VAULT, ridge: 6.1 }), 'the vault rises 3.1, over half its width, 3'], // prettier-ignore
  ['eaves that are none', roof({ ...GABLE, eaves: 0.5 }), 'the eaves need out and thick, two numbers'], // prettier-ignore
  ['eaves with another key', roof({ ...GABLE, eaves: { ...EAVES, up: 1 } }), 'unknown key "up"'],
  ['eaves of no thickness', roof({ ...GABLE, eaves: { out: 0.5, thick: 0 } }), 'the out and thick of the eaves are not both over 0'], // prettier-ignore
  ['eaves down to the base', roof({ ...GABLE, base: 2.5, eaves: EAVES }), 'the eaves come down to 2.466667, not over the base at 2.5'], // prettier-ignore
  ['a bad sum in a roof', roof({ ...GABLE, ridge: 'top' }), 'the sum "top": no name "top": there are no floors here'] // prettier-ignore
];

describe('the problems', () => {
  it.each(BAD)('names the problem: %s', (_, item, message) => {
    const problems = problemsOf({ name: 'bay', group: [{ ...item, name: 'it' }] });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/^shape, bay \/ it(, z 3)?: /);
    expect(problems[0]).toContain(`: ${message}`);
  });

  it('tells what is wrong with the outline as of any other', () => {
    expect(problemsOf(rim({ outline: L.toReversed(), in: 0.3 }))).toEqual([
      'shape, parapet, z 3: the outline runs clockwise'
    ]);
    expect(
      problemsOf(
        rim({
          outline: [
            [0, 0],
            [4, 4],
            [4, 0],
            [0, 4]
          ],
          in: 0.3
        })
      )
    ).toEqual([
      // prettier-ignore
      'shape, parapet, z 3: the outline crosses itself'
    ]);
    expect(problemsOf(rim({ outline: L, rect: RECT, in: 0.3 }))).toEqual([
      'shape, parapet, z 3: both an outline and a rect',
      'shape, parapet: the first level has no outline'
    ]);
  });

  it('refuses `faces`, in a file of any version', () => {
    const [{ items: _items, ...solid }] = solidsOf(roof(GABLE));
    expect(problemsOf(solid)).toEqual([
      'shape, roof: needs one of levels, box, bar, rim, roof or group',
      'shape, roof: unknown key "faces"'
    ]);
    const old = (item: object) => shapeProblems(written([item], {}, 'sfh-shape/2'));
    expect(old(solid)).toEqual(['shape, roof: needs one of levels, box or bar']);
    expect(old(roof(GABLE))).toEqual(['shape, roof: needs one of levels, box or bar']);
    expect(old(rim({ rect: RECT, in: 1 }))).toEqual([
      'shape, parapet: needs one of levels, box or bar'
    ]);
  });

  it('tells a roof that is nothing where it is placed', () => {
    expect(problemsOf({ ...roof(GABLE), repeat: { x: [0, 1e18] } })).toEqual([
      'shape, roof 2: the roof has no size'
    ]);
    expect(problemsOf({ ...roof(GABLE), repeat: { x: [0, 1e308] } })).toEqual([
      'shape, roof 2: the roof has a corner that is not three numbers'
    ]);
  });
});
