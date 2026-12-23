// The joined shape cleaned: its flat faces in as few triangles as they need, and nothing moved.
import { describe, expect, it } from 'vitest';
import {
  cleanFaces,
  concatSolids,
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
import { areaByGroup, furthestCorner, openEdges, shortestEdge, volume } from './tower-meshes';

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

  it('keeps a 5 cm step', async () => {
    const m = await cleaned([box(0, 0, 0, 10, 10, 10), box(10, 0, 0, 20, 10, 10.05)]);
    expect(heightsOf(m)).toContain(10.05);
    expect(heightsOf(m)).toContain(10);
    expect(volume(m)).toBeCloseTo(2005, 6); // 1,000 and 1,005 cubic metres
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

describe('shapeMesh', () => {
  const file = (over: Partial<ShapeFile>): ShapeFile => ({
    format: 'sfh-shape/1',
    bid: 'b',
    lots: ['0001001'],
    sources: ['LiDAR'],
    guesses: [],
    frame: { crs: 'EPSG:7131', origin: [0, 0], angle: 0 },
    pastFootprintM: 0,
    plain: { solids: [box(0, 0, 0, 10, 10, 10), box(10, 0, 0, 20, 10, 10)] },
    detailed: { solids: [box(0, 0, 0, 5, 5, 5)] },
    ...over
  });

  it('joins and cleans the version asked for', async () => {
    expect(volume(await shapeMesh(file({}), 'plain'))).toBeCloseTo(2000, 6);
    expect(triangles(await shapeMesh(file({}), 'plain'))).toBe(12);
    expect(volume(await shapeMesh(file({}), 'detailed'))).toBeCloseTo(125, 6);
  });

  it('gives the plain mesh when there is no detailed shape', async () => {
    const none = file({ detailed: null });
    expect(await shapeMesh(none, 'detailed')).toEqual(await shapeMesh(none, 'plain'));
  });

  it('only sets the solids side by side when the file says not to join', async () => {
    const apart = file({ join: false });
    expect(await shapeMesh(apart, 'plain')).toEqual(concatSolids(meshesOf(apart.plain.solids)));
  });
});

const joinedFiles = [...readShapeFiles(TOWERS_DIR).values()].filter((f) => f.join !== false);
const JOINED_FILES = await Promise.all(
  joinedFiles.flatMap((file) =>
    (['plain', 'detailed'] as const).map(
      async (version): Promise<[string, 'plain' | 'detailed', LocalMesh, LocalMesh]> => [
        file.lots[0],
        version,
        await shapeMesh(file, version),
        await joinSolids(meshesOf((file[version] ?? file.plain).solids))
      ]
    )
  )
);

describe('the joined files', () => {
  it.each(JOINED_FILES)(
    '%s %s is closed, within its limit and near the fewest',
    (_, version, m) => {
      expect(openEdges(m)).toBe(0);
      expect(triangles(m)).toBeLessThanOrEqual(version === 'plain' ? 1500 : 25000);
      expect(triangles(m)).toBeLessThanOrEqual(1.05 * fewestTriangles(m));
    }
  );

  it.each(JOINED_FILES)('%s %s keeps its volume', (_, __, m, raw) => {
    expect(Math.abs(volume(m) / volume(raw) - 1)).toBeLessThan(0.0005);
  });

  it.each(JOINED_FILES)('%s %s keeps its surface where it was', (_, __, m, raw) => {
    expect(furthestCorner(m, raw)).toBeLessThanOrEqual(TOLERANCE_M);
    expect(furthestCorner(raw, m)).toBeLessThanOrEqual(TOLERANCE_M);
    // two corners in one place would leave a triangle with no side to face by
    expect(shortestEdge(m)).toBeGreaterThan(0.001);
    // a triangle over another, or folded back, would add to a wall's area
    const before = areaByGroup(raw);
    const after = areaByGroup(m);
    expect(after).toHaveLength(before.length);
    const share = after.map((area, group) => Math.abs(area - before[group]) / (before[group] || 1));
    expect(Math.max(...share)).toBeLessThan(0.00005);
  });

  it('comes out the same each time', async () => {
    const file = joinedFiles.find((f) => f.lots[0] === '0233035')!;
    const [, , first] = JOINED_FILES.find(([lot, v]) => lot === '0233035' && v === 'detailed')!;
    expect(await shapeMesh(file, 'detailed')).toEqual(first);
  });
});
