import { describe, expect, it } from 'vitest';
import {
  readShapeFiles,
  TOWERS_DIR,
  type Point2,
  type Point3,
  type ShapeSolid
} from '../lib/towers/shape.js';
import { solidMeshes } from '../lib/towers/solids.js';
import { levelTriangles, openEdges, trianglesOf, volume } from './tower-meshes';

const meshOf = (solid: ShapeSolid) => solidMeshes({ solids: [solid] })[0].mesh;
const groupsWhere = (m: ReturnType<typeof meshOf>, level: boolean) => {
  const levels = levelTriangles(m);
  return [...m.groups].filter((_, t) => levels[t] === level);
};

const octagon: Point2[] = [
  [10, -4],
  [10, 4],
  [4, 10],
  [-4, 10],
  [-10, 4],
  [-10, -4],
  [-4, -10],
  [4, -10]
];

describe('solidMeshes', () => {
  it('keeps each solid apart, with its name', () => {
    const meshes = solidMeshes({
      solids: [
        { name: 'tower', box: [0, 0, 0, 2, 3, 4] },
        { name: 'plant', box: [0, 0, 4, 1, 1, 5] }
      ]
    });
    expect(meshes.map((s) => s.name)).toEqual(['tower', 'plant']);
    expect(volume(meshes[0].mesh)).toBeCloseTo(24, 9);
    expect(meshes[0].mesh.indices.length / 3).toBe(12);
  });

  it('an upright wall, a slope and a ledge are one closed solid', () => {
    const m = meshOf({
      name: 'tower',
      levels: [
        { z: 0, rect: [0, 0, 20, 10] },
        { z: 10 },
        { z: 10, rect: [0, 0, 10, 10] },
        { z: 20, rect: [0, 0, 5, 10] }
      ]
    });
    expect(openEdges(m)).toBe(0);
    expect(volume(m)).toBeCloseTo(2000 + 750, 6);
  });

  it('leaves no face inside the solid at a ledge', () => {
    const m = meshOf({
      name: 'tower',
      levels: [
        { z: 0, rect: [0, 0, 20, 10] },
        { z: 10 },
        { z: 10, rect: [0, 0, 10, 10] },
        { z: 20 }
      ]
    });
    const inside = trianglesOf(m).filter(
      (corners) =>
        corners.every((c) => c[2] === 10) && corners.reduce((s, c) => s + c[0], 0) / 3 < 10
    );
    expect(inside).toEqual([]);
  });

  it('a ledge out, a ledge that crosses the wall below and a ledge with a hole are closed', () => {
    const m = meshOf({
      name: 'tower',
      levels: [
        { z: 0, rect: [0, 0, 10, 10] },
        { z: 5 },
        { z: 5, rect: [-3, 2, 12, 7] },
        { z: 8 },
        {
          z: 8,
          outline: [
            [-5, -5],
            [15, -5],
            [15, 15],
            [-5, 15]
          ],
          holes: [
            [
              [1, 3],
              [1, 4],
              [2, 4],
              [2, 3]
            ]
          ]
        },
        { z: 10 }
      ]
    });
    expect(openEdges(m)).toBe(0);
    expect(volume(m)).toBeCloseTo(500 + 15 * 5 * 3 + (400 - 1) * 2, 6);
  });

  it('closes a ledge that meets a slanted wall off the round numbers', () => {
    const m = meshOf({
      name: 'tower',
      levels: [
        { z: 0, outline: [...octagon] },
        { z: 7.3 },
        { z: 7.3, rect: [-9.37, -7.11, 8.23, 9.77] },
        { z: 11.9 }
      ]
    });
    expect(openEdges(m)).toBe(0);
    expect(volume(m)).toBeCloseTo(328 * 7.3 + 17.6 * 16.88 * 4.6, 5);
  });

  it('closes a ledge whose outline touches the one below at corners only', () => {
    const m = meshOf({
      name: 'tower',
      levels: [
        // two notched corners, whose inner corners lie on the slanted side of the outline above
        {
          z: 0,
          outline: [
            [0, 0],
            [10, 0],
            [10, 10],
            [4, 10],
            [4, 8],
            [2, 8],
            [2, 6],
            [0, 6]
          ]
        },
        { z: 5 },
        {
          z: 5,
          outline: [
            [1, 1],
            [9, 1],
            [9, 9],
            [5, 9],
            [1, 5]
          ]
        },
        { z: 8 }
      ]
    });
    expect(openEdges(m)).toBe(0);
    expect(volume(m)).toBeCloseTo(88 * 5 + 56 * 3, 6);
  });

  it('closes a ledge whose hole touches the outline above', () => {
    const m = meshOf({
      name: 'tower',
      levels: [
        { z: 0, rect: [0, 0, 10, 10] },
        { z: 5 },
        {
          z: 5,
          outline: [
            [0, 5],
            [5, 0],
            [10, 5],
            [5, 10]
          ]
        },
        { z: 8 }
      ]
    });
    expect(openEdges(m)).toBe(0);
    expect(volume(m)).toBeCloseTo(500 + 50 * 3, 6);
  });

  it('keeps a corner that lies on a straight wall closed', () => {
    const m = meshOf({
      name: 'tower',
      levels: [
        {
          z: 0,
          outline: [
            [0, 0],
            [5, 0],
            [10, 0],
            [10, 10],
            [0, 10]
          ]
        },
        {
          z: 6,
          outline: [
            [0, 0],
            [5, -1],
            [10, 0],
            [10, 10],
            [0, 10]
          ]
        }
      ]
    });
    expect(openEdges(m)).toBe(0);
    expect(volume(m)).toBeCloseTo(600 + (5 * 6) / 2, 6);
  });

  it.each([false, true])('a hole goes all the way up, wound either way (%s)', (reversed) => {
    const hole: Point2[] = [
      [8, 8],
      [12, 8],
      [12, 12],
      [8, 12]
    ];
    const m = meshOf({
      name: 'court block',
      levels: [
        { z: 0, rect: [0, 0, 20, 20], holes: [reversed ? hole.toReversed() : hole] },
        { z: 10 }
      ]
    });
    expect(openEdges(m)).toBe(0);
    expect(volume(m)).toBeCloseTo((20 * 20 - 4 * 4) * 10, 6);
  });

  it('splits a sloped wall from its first lower corner to its second upper one', () => {
    // the wall from [0, 0] to [10, 0] twists: which diagonal is used shows in the volume
    const twisted: Point2[] = [
      [0, 0],
      [10, 3],
      [10, 10],
      [0, 10]
    ];
    const m = meshOf({
      name: 'tower',
      levels: [
        { z: 0, rect: [0, 0, 10, 10] },
        { z: 9, outline: twisted }
      ]
    });
    const wall = trianglesOf(m).filter((corners) => corners.every((c) => c[1] <= 3));
    expect(wall).toContainEqual([
      [0, 0, 0],
      [10, 0, 0],
      [10, 3, 9]
    ]);
    expect(wall).toContainEqual([
      [0, 0, 0],
      [10, 3, 9],
      [0, 0, 9]
    ]);
  });

  it('curved walls share a group and caps do not', () => {
    const m = meshOf({
      name: 'tower',
      curved: true,
      levels: [{ z: 0, outline: octagon }, { z: 10 }, { z: 10, rect: [-4, -4, 4, 4] }, { z: 12 }]
    });
    expect(new Set(groupsWhere(m, false))).toEqual(new Set([1]));
    expect(new Set(groupsWhere(m, true))).toEqual(new Set([0]));
  });

  it('marks only the walls between the corners named', () => {
    const curvedWalls = (curved: [number, number][]) => {
      const m = meshOf({ name: 'tower', curved, levels: [{ z: 0, outline: octagon }, { z: 10 }] });
      return [1, 2].map((group) => [...m.groups].filter((g) => g === group).length / 2);
    };
    expect(curvedWalls([[0, 3]])).toEqual([3, 0]);
    // the second pair runs past the outline's last corner to its first
    expect(
      curvedWalls([
        [0, 3],
        [6, 0]
      ])
    ).toEqual([3, 2]);
  });

  it('a slanted bar is closed and has its volume', () => {
    const m = meshOf({ name: 'brace', bar: { from: [0, 0, 0], to: [3, 4, 12], width: 0.5 } });
    expect(openEdges(m)).toBe(0);
    expect(volume(m)).toBeCloseTo(13 * 0.25, 6);
    expect(m.indices.length / 3).toBe(12);
  });

  // `across` is square to the bar: level, or square to x too for a bar that stands nearly upright
  it.each([
    ['upright', [0, 0, 5], [0, 1, 0]],
    ['hanging', [0, 0, -5], [0, 1, 0]],
    ['level', [3, 4, 0], [0.8, -0.6, 0]],
    ['nearly upright', [0.3, 0.4, 5], [0, 5 / Math.hypot(5, 0.4), -0.4 / Math.hypot(5, 0.4)]],
    ['slanted', [-4, 2, 9], [1 / Math.sqrt(5), 2 / Math.sqrt(5), 0]]
  ] as [string, Point3, Point3][])('turns the sides of an %s bar', (_, to, across) => {
    const from: Point3 = [1, 2, 3];
    const length = Math.hypot(...to);
    const [x, y, z] = to.map((v) => v / length);
    const [ax, ay, az] = across;
    const up = [ay * z - az * y, az * x - ax * z, ax * y - ay * x];
    const key = (p: number[]) => p.map((v) => (Math.round(v * 1e4) / 1e4 + 0).toFixed(4)).join();
    const expected = [0, 1].flatMap((end) =>
      [-1, 1].flatMap((s) =>
        [-1, 1].map((u) => key(from.map((v, k) => v + end * to[k] + s * across[k] + u * up[k])))
      )
    );
    const m = meshOf({
      name: 'brace',
      bar: { from, to: from.map((v, k) => v + to[k]) as Point3, width: 2 }
    });
    const corners = new Set(trianglesOf(m).flat().map(key));
    expect([...corners].sort()).toEqual(expected.sort());
    expect(openEdges(m)).toBe(0);
    expect(volume(m)).toBeCloseTo(4 * length, 6);
  });
});

describe('the committed towers', () => {
  it.each([...readShapeFiles(TOWERS_DIR)])('%s: every solid is closed and has size', (_, f) => {
    for (const s of [f.plain, f.detailed].flatMap((x) => (x ? solidMeshes(x) : []))) {
      expect(openEdges(s.mesh), s.name).toBe(0);
      expect(volume(s.mesh), s.name).toBeGreaterThan(0.01);
    }
  });
});
