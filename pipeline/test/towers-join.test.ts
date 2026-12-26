// The joined shape cleaned: its flat faces in as few triangles as they need, and nothing moved.
import { describe, expect, it } from 'vitest';
import {
  cleanFaces,
  concatSolids,
  facesOf,
  fewestTriangles,
  joinSolids,
  shapeMesh
} from '../lib/towers/join';
import {
  readShapeFiles,
  TOWERS_DIR,
  type Point2,
  type ShapeFile,
  type ShapeSolid
} from '../lib/towers/shape';
import { solidMeshes, type LocalMesh } from '../lib/towers/solids';
import {
  againstFaces,
  furthestCorner,
  movedDeeper,
  openEdges,
  trianglesOf,
  volume
} from '../lib/towers/surface';
import { areaByGroup } from './tower-meshes';

const TOLERANCE_M = 0.005;

const triangles = (m: LocalMesh): number => m.indices.length / 3;
const heightsOf = (m: LocalMesh): number[] => [...m.positions].filter((_, i) => i % 3 === 2);
const meshesOf = (solids: ShapeSolid[]): LocalMesh[] => solidMeshes({ solids }).map((s) => s.mesh);
const cleaned = async (solids: ShapeSolid[]): Promise<LocalMesh> =>
  cleanFaces(await joinSolids(meshesOf(solids)));

const box = (...sides: [number, number, number, number, number, number]): ShapeSolid => ({
  name: `box ${sides.join(' ')}`,
  box: sides
});

/** Half a drum on the y axis' right, its round wall curved and its back flat. */
const halfDrum = (name: string, bottom: number, top: number): ShapeSolid => ({
  name,
  levels: [
    {
      z: bottom,
      outline: Array.from({ length: 9 }, (_, k): Point2 => {
        const angle = ((k - 4) * Math.PI) / 8;
        return [4 * Math.cos(angle), 4 * Math.sin(angle)];
      })
    },
    { z: top }
  ],
  curved: [[0, 8]]
});

describe('cleaning', () => {
  it('two flush boxes clean to twelve triangles', async () => {
    const boxes = [box(0, 0, 0, 10, 10, 10), box(10, 0, 0, 20, 10, 10)];
    expect(triangles(await cleaned(boxes))).toBe(12);
  });

  it('counts the fewest for a box with a square hole', () => {
    const [ring] = meshesOf([
      {
        name: 'ring',
        levels: [
          {
            z: 0,
            rect: [0, 0, 10, 10],
            holes: [
              [
                [3, 3],
                [7, 3],
                [7, 7],
                [3, 7]
              ]
            ]
          },
          { z: 5 }
        ]
      }
    ]);
    expect(fewestTriangles(ring)).toBe(32);
  });

  it('counts the fewest past corners the join left on straight edges', async () => {
    const boxes = [box(0, 0, 0, 10, 10, 10), box(10, 0, 0, 20, 10, 10)];
    const joined = await joinSolids(meshesOf(boxes));
    expect(fewestTriangles(joined)).toBe(12);
  });

  it('will not count a mesh that is open', () => {
    const [mesh] = meshesOf([box(0, 0, 0, 1, 1, 1)]);
    const open = { ...mesh, indices: mesh.indices.slice(3), groups: mesh.groups.slice(1) };
    expect(() => fewestTriangles(open)).toThrow(/open edge/);
  });

  it('keeps a 5 cm step, which a coarser tolerance would slope', async () => {
    const raw = await joinSolids(
      meshesOf([box(0, 0, 0, 10, 10, 10), box(10, 0, 0, 20, 10, 10.05)])
    );
    const m = await cleanFaces(raw);
    expect(heightsOf(m)).toContain(10.05);
    expect(volume(m)).toBeCloseTo(2005, 6); // 1,000 and 1,005 cubic metres
    expect(furthestCorner(raw, m).awayM).toBeLessThan(1e-6);
    expect(furthestCorner(raw, await cleanFaces(raw, 0.06)).awayM).toBeGreaterThan(0.02);
  });

  it('never merges a curved wall into a flat one', async () => {
    // the box's side runs on in the plane of the half drum's last facet
    const facet = 4 * Math.cos(Math.PI / 16);
    const turned = (x: number, y: number): Point2 => {
      const angle = (7 * Math.PI) / 16;
      return [x * Math.cos(angle) - y * Math.sin(angle), x * Math.sin(angle) + y * Math.cos(angle)];
    };
    const wing: ShapeSolid = {
      name: 'wing',
      levels: [
        { z: 0, outline: [turned(1, 0), turned(facet, 0), turned(facet, 9), turned(1, 9)] },
        { z: 10 }
      ]
    };
    const solids = [halfDrum('drum', 0, 10), wing];
    const raw = await joinSolids(meshesOf(solids));
    const m = await cleaned(solids);
    expect(new Set(m.groups)).toEqual(new Set([0, 1]));
    expect(areaByGroup(m)[1]).toBeCloseTo(areaByGroup(raw)[1], 6);
  });

  it('keeps two curved walls apart where one stands on the other', async () => {
    const m = await cleaned([halfDrum('lower', 0, 10), halfDrum('upper', 10, 14)]);
    expect(new Set(m.groups)).toEqual(new Set([0, 1, 2]));
    const [, lower, upper] = areaByGroup(m);
    expect(lower / upper).toBeCloseTo(2.5, 6); // 10 m of wall on 4 m
  });
});

describe('two blocks whose walls cross within a few centimetres', () => {
  // cut down from 0567028: joining corners before faces left a flap 3.3 m high and 1.8 m long there
  const upTo = (name: string, z0: number, z1: number, outline: [number, number][]): ShapeSolid => ({
    name,
    levels: [{ z: z0, outline }, { z: z1 }]
  });
  // prettier-ignore
  const solids: ShapeSolid[] = [
    {
      name: 'front block',
      levels: [
        { z: 0, outline: [[-3.538, -20.375], [7.341, -20.213], [7.158, -7.895], [-3.721, -8.056]] },
        { z: 36 },
        {
          z: 36,
          outline: [[-3.538, -20.375], [7.341, -20.213], [7.158, -7.895], [-3.721, -8.056]],
          holes: [[[1.206, -13.884], [1.182, -12.284], [2.482, -12.265], [2.506, -13.864]]]
        },
        { z: 41.35 }
      ]
    },
    upTo('back block', 0, 40.9, [[-7.547, -9.013], [11.041, -8.737], [10.913, -0.088], [-7.675, -0.364]]),
    {
      name: 'back roof',
      levels: [
        { z: 40.5, outline: [[-7.679, -8.915], [11.169, -8.635], [11.054, -0.836], [-7.794, -1.116]] },
        { z: 41 },
        { z: 41.367, outline: [[-7.679, -8.915], [11.169, -8.635], [11.168, -8.535], [-7.68, -8.815]] }
      ]
    },
    {
      name: 'front roof',
      levels: [
        { z: 40.9, outline: [[-3.597, -20.456], [1.303, -20.383], [1.13, -8.784], [-3.769, -8.857]] },
        { z: 41.367 },
        { z: 41.912, outline: [[-3.597, -20.456], [1.303, -20.383], [1.301, -20.283], [-3.598, -20.356]] }
      ]
    },
    upTo('spandrel', 39.6, 42.77, [[-7.98, -2.069], [-7.35, -2.059], [-7.366, -1.009], [-7.996, -1.019]]),
    upTo('pier', 0, 42.77, [[-7.996, -1.019], [-7.366, -1.009], [-7.38, -0.029], [-8.01, -0.039]])
  ];

  it('are cleaned with no flap left standing off the walls', async () => {
    const raw = await joinSolids(meshesOf(solids));
    const cleaned = await cleanFaces(raw);
    expect(againstFaces(cleaned, raw, facesOf(raw), TOLERANCE_M).turned).toEqual([]);
    expect(furthestCorner(cleaned, raw).awayM).toBeLessThanOrEqual(TOLERANCE_M);
  });
});

describe('the check for what cleaning moves', () => {
  const step = () => joinSolids(meshesOf([box(0, 0, 0, 10, 10, 10), box(10, 0, 0, 20, 10, 10.05)]));

  it('finds a 5 cm step made a slope', async () => {
    const raw = await step();
    expect(await movedDeeper(await cleanFaces(raw), raw, TOLERANCE_M)).toEqual([]);
    expect(await movedDeeper(await cleanFaces(raw, 0.06), raw, TOLERANCE_M)).not.toEqual([]);
  });
});

describe('the check for folds', () => {
  const corner = async () => {
    const raw = await joinSolids(
      meshesOf([box(0, 0, 0, 20, 5, 9), box(0, 0, 0, 5, 20, 9), box(5, 5, 0, 9, 7, 9)])
    );
    return { raw, faces: facesOf(raw), m: await cleanFaces(raw) };
  };
  const levelArea = (m: LocalMesh, t: number): number => {
    const [[ax, ay], [bx, by], [cx, cy]] = trianglesOf(m)[t];
    return ((bx - ax) * (cy - ay) - (by - ay) * (cx - ax)) / 2;
  };

  /** The mesh with the edge between two roof triangles swapped, so that one lies face down. */
  function folded(m: LocalMesh): LocalMesh {
    const isRoof = trianglesOf(m).map((t) => t.every(([, , z]) => z === 9));
    for (let s = 0; s < isRoof.length; s++)
      for (let t = 0; t < isRoof.length; t++)
        for (let k = 0; k < 9; k++) {
          const at = (of: number, turn: number) => m.indices[3 * of + (turn % 3)];
          const [a, b, c] = [at(s, k), at(s, k + 1), at(s, k + 2)];
          const j = Math.floor(k / 3);
          if (!isRoof[s] || !isRoof[t] || at(t, j) !== b || at(t, j + 1) !== a) continue;
          const d = at(t, j + 2);
          const indices = Uint32Array.from(m.indices);
          indices.set([a, d, c], 3 * s);
          indices.set([d, b, c], 3 * t);
          const swapped = { ...m, indices };
          if (Math.min(levelArea(swapped, s), levelArea(swapped, t)) < -1) return swapped;
        }
    throw new Error('no edge folds');
  }

  it('passes the cleaned mesh', async () => {
    const { raw, faces, m } = await corner();
    const { turned, faces: held } = againstFaces(m, raw, faces, TOLERANCE_M);
    expect(turned).toEqual([]);
    expect(Math.max(...held.map((f) => f.addedM2))).toBeLessThan(1e-6);
  });

  it('finds one swapped edge that leaves a triangle face down over another', async () => {
    const { raw, faces, m } = await corner();
    const fold = folded(m);
    // everything else still holds
    expect(openEdges(fold)).toBe(0);
    expect(volume(fold)).toBeCloseTo(volume(raw), 6);
    expect(furthestCorner(fold, raw).awayM).toBe(0);
    const { turned, faces: held } = againstFaces(fold, raw, faces, TOLERANCE_M);
    expect(turned).toHaveLength(1);
    expect(turned[0].areaM2).toBeGreaterThan(1);
    expect(Math.max(...held.map((f) => f.addedM2))).toBeCloseTo(turned[0].areaM2, 6);
  });

  it('finds a triangle over another that faces the same way', async () => {
    const { raw, faces, m } = await corner();
    const doubled = {
      positions: m.positions,
      indices: Uint32Array.from([...m.indices, ...m.indices.slice(0, 3)]),
      groups: Uint32Array.from([...m.groups, m.groups[0]])
    };
    const { turned, faces: held } = againstFaces(doubled, raw, faces, TOLERANCE_M);
    expect(turned).toEqual([]);
    expect(Math.max(...held.map((f) => f.addedM2))).toBeGreaterThan(1);
  });
});

describe('shapeMesh', () => {
  const file = (over: Partial<ShapeFile>): ShapeFile => ({
    format: 'sfh-shape/2',
    bid: 'b',
    lots: ['0001001'],
    sources: ['LiDAR'],
    guesses: [],
    frame: { crs: 'EPSG:7131', origin: [0, 0], angle: 0 },
    pastFootprintM: 0,
    shape: { solids: [box(0, 0, 0, 10, 10, 10), box(10, 0, 0, 20, 10, 10)] },
    ...over
  });

  it('joins and cleans the solids', async () => {
    const mesh = await shapeMesh(file({}));
    expect(volume(mesh)).toBeCloseTo(2000, 6);
    expect(triangles(mesh)).toBe(12);
  });

  it('only sets the solids side by side when the file says not to join', async () => {
    const apart = file({ join: false });
    expect(await shapeMesh(apart)).toEqual(concatSolids(meshesOf(apart.shape.solids)));
  });
});

it('a file comes out the same each time', async () => {
  const file = [...readShapeFiles(TOWERS_DIR).values()].find((f) => f.lots[0] === '0233035')!;
  expect(await shapeMesh(file)).toEqual(await shapeMesh(file));
});

describe('joining', () => {
  it('joins two overlapping boxes into one closed mesh', async () => {
    const joined = await joinSolids(meshesOf([box(0, 0, 0, 10, 10, 10), box(5, 0, 0, 15, 10, 10)]));
    expect(openEdges(joined)).toBe(0);
    expect(volume(joined)).toBeCloseTo(1500, 6); // two 10 by 10 by 10 boxes sharing half
  });

  const drum = (name: string, x: number): ShapeSolid => ({
    name,
    levels: [
      {
        z: 0,
        outline: Array.from({ length: 16 }, (_, k): [number, number] => [
          x + 4 * Math.cos((k * Math.PI) / 8),
          4 * Math.sin((k * Math.PI) / 8)
        ])
      },
      { z: 20 }
    ],
    curved: true
  });

  it('keeps curved groups through the join', async () => {
    const joined = await joinSolids(meshesOf([box(-2, -9, 0, 2, 9, 10), drum('drum', 0)]));
    expect(openEdges(joined)).toBe(0);
    expect(Math.max(...joined.groups)).toBe(1);
    expect(joined.groups).toHaveLength(joined.indices.length / 3);
    // a curved triangle stands on the drum's wall
    joined.groups.forEach((group, t) => {
      if (!group) return;
      for (let k = 0; k < 3; k++) {
        const v = joined.indices[3 * t + k];
        const [x, y] = [joined.positions[3 * v], joined.positions[3 * v + 1]];
        expect(Math.abs(Math.hypot(x, y) - 3.96)).toBeLessThan(0.05);
      }
    });
  });

  it.each([
    ['joined', joinSolids],
    ['set side by side', concatSolids]
  ])('%s, two solids keep their curved walls apart', async (_, put) => {
    const mesh = await put(meshesOf([drum('one', 0), drum('other', 5)]));
    expect([...new Set(mesh.groups)].sort()).toEqual([0, 1, 2]);
    expect(openEdges(mesh)).toBe(0);
  });

  it('leaves what stands apart in two pieces', async () => {
    const parts = meshesOf([box(0, 0, 0, 10, 10, 10), box(20, 0, 0, 30, 10, 10)]);
    expect(volume(await joinSolids(parts))).toBeCloseTo(2000, 6);
    expect(concatSolids(parts).indices).toHaveLength(72);
  });
});
