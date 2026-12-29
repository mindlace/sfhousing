// Items of a version 3 shape file moved, mirrored and repeated, against the same solids by hand.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { solidFindings } from '../lib/towers/check';
import { mirrorSolid, placeSolid } from '../lib/towers/items/place';
import {
  formatShapeFile,
  parseShapeFile,
  shapeHash,
  shapeProblems,
  TOWERS_DIR,
  type Point2,
  type Point3,
  type ShapeFile,
  type ShapeSolid
} from '../lib/towers/shape';
import { solidMeshes, type LocalMesh } from '../lib/towers/solids';
import { openEdges, trianglesOf, volume } from '../lib/towers/surface';

/** A file as its text has it. */
const written = (solids: unknown) => ({
  format: 'sfh-shape/3',
  bid: 'a',
  lots: ['0001'],
  sources: ['LiDAR'],
  guesses: [],
  frame: { crs: 'EPSG:7131', origin: [52815.284, 28415.071], angle: 44.9 },
  pastFootprintM: 0,
  shape: { solids }
});
const read = (...solids: unknown[]): ShapeFile =>
  parseShapeFile(JSON.stringify(written(solids)), 'x.json');
const problemsOf = (...solids: unknown[]) => shapeProblems(written(solids));

/** The solids by name and numbers. */
const solidsOf = (...items: unknown[]) =>
  read(...items).shape.solids.map(({ items: _items, ...solid }) => solid);
const namesOf = (...items: unknown[]) => solidsOf(...items).map(({ name }) => name);
const boxesOf = (...items: unknown[]) =>
  solidsOf(...items).map((solid) => ('box' in solid ? solid.box : null));
const meshOf = (solid: ShapeSolid): LocalMesh => solidMeshes({ solids: [solid] })[0].mesh;
const volumeOf = (solids: ShapeSolid[]) =>
  solidMeshes({ solids }).reduce((sum, { mesh }) => sum + volume(mesh), 0);

type Box = [number, number, number, number, number, number];
const BOX: Box = [1, 0, 0, 3, 1, 5];
const SLAB = { name: 'slab', box: BOX };
const RAIL = { name: 'rail', box: [1, 0, 5, 3, 0.1, 6] };
const L: Point2[] = [[0, 0], [6, 0], [6, 2], [2, 2], [2, 5], [0, 5]]; // prettier-ignore

describe('move', () => {
  it('turns by 90, 180, 270 and 360 with no error at all', () => {
    const outline: Point2[] = [[3, 1], [7.12345678901234, 1], [3, 4]]; // prettier-ignore
    const wedge = { name: 'wedge', levels: [{ z: 0, outline }, { z: 2 }] };
    const turned = (turn: number) => {
      const [solid] = solidsOf({ ...wedge, move: { turn } });
      return 'levels' in solid ? solid.levels[0].outline : null;
    };
    expect(turned(90)).toEqual([[-1, 3], [-1, 7.12345678901234], [-4, 3]]); // prettier-ignore
    expect(turned(180)).toEqual([[-3, -1], [-7.12345678901234, -1], [-3, -4]]); // prettier-ignore
    expect(turned(270)).toEqual([[1, -3], [1, -7.12345678901234], [4, -3]]); // prettier-ignore
    expect(turned(-90)).toEqual(turned(270));
    expect(turned(360)).toEqual(outline);
    expect(turned(450)).toEqual(turned(90));

    // a box stays a box, and no zero is negative
    expect(boxesOf({ ...SLAB, move: { turn: 90 } })).toEqual([[-1, 1, 0, 0, 3, 5]]);
    expect(boxesOf({ ...SLAB, move: { turn: 180 } })).toEqual([[-3, -1, 0, -1, 0, 5]]);
    expect(boxesOf({ ...SLAB, move: { turn: 270 } })).toEqual([[0, -3, 0, 1, -1, 5]]);
    expect(boxesOf({ ...SLAB, move: { turn: 360 } })).toEqual([BOX]);
  });

  it("turns about the item's own origin before it moves", () => {
    expect(boxesOf({ ...SLAB, move: { by: [10, 20, 2], turn: 90 } })).toEqual([
      [9, 21, 2, 10, 23, 7]
    ]);
    // a group turns about the group's origin, not each solid about its own
    const post = { ...SLAB, move: { by: [10, 0, 0] } };
    expect(boxesOf({ name: 'bay', group: [post], move: { turn: 90 } })).toEqual([
      [-1, 11, 0, 0, 13, 5]
    ]);
  });

  it('makes a box turned by any other angle an outline', () => {
    const [solid] = solidsOf({ ...SLAB, move: { by: [1, 0, 2], turn: 30 } });
    expect(solid).toEqual({
      name: 'slab',
      levels: [
        {
          z: 2,
          outline: [
            [1.866025, 0.5],
            [3.598076, 1.5],
            [3.098076, 2.366025],
            [1.366025, 1.366025]
          ]
        },
        { z: 7 }
      ]
    });
    expect(volumeOf([solid])).toBeCloseTo(10, 4);
  });

  it('moves by 0 and leaves the number untouched', () => {
    const box = [0.1234567890123456, 1 / 3, 2 / 3, 1.1234567890123457, 4 / 3, 5 / 3];
    expect(boxesOf({ ...SLAB, box, move: { by: [0, 0, 0] } })).toEqual([box]);
    expect(boxesOf({ ...SLAB, box, move: { by: [0, 0, 1], turn: 0 } })).toEqual([
      [box[0], box[1], 1.666667, box[3], box[4], 2.666667]
    ]);
  });

  it('leaves a rect a rect and a level without an outline as it is, unless it turns', () => {
    const block = { name: 'block', levels: [{ z: 0, rect: [0, 0, 4, 2] }, { z: 3 }] };
    expect(solidsOf({ ...block, move: { by: [1, 1, 1] } })).toEqual([
      { name: 'block', levels: [{ z: 1, rect: [1, 1, 5, 3] }, { z: 4 }] }
    ]);
    expect(solidsOf({ ...block, move: { turn: 90 } })).toEqual([
      { name: 'block', levels: [{ z: 0, outline: [[0, 0], [0, 4], [-2, 4], [-2, 0]] }, { z: 3 }] } // prettier-ignore
    ]);
  });

  it('changes nothing of the solid it is given', () => {
    const solid: ShapeSolid = {
      name: 'wing',
      levels: [{ z: 0, outline: L, holes: [[[0.5, 0.5], [1, 0.5], [1, 1]]] }, { z: 3 }], // prettier-ignore
      curved: [[0, 1]]
    };
    const before = JSON.stringify(solid);
    placeSolid(solid, { turn: 30, by: [1, 2, 3] });
    mirrorSolid(solid, 'x', 4);
    expect(JSON.stringify(solid)).toBe(before);
  });
});

describe('repeat', () => {
  const at = (x: number, y: number, z: number): Box => [1 + x, y, z, 3 + x, 1 + y, 5 + z];

  it('puts copy n at n times the step', () => {
    const post = { name: 'post', box: [0, 0, 0, 1, 1, 1] };
    const boxes = boxesOf({ ...post, repeat: { x: { step: 0.1, count: 4 } } });
    // 3 * 0.1 is 0.30000000000000004
    expect(boxes.map((box) => box?.[0])).toEqual([0, 0.1, 0.2, 0.3]);
  });

  it('makes a grid of 2 by 3, numbered x first', () => {
    const repeat = { y: { step: 2, count: 3 }, x: [0, 4] };
    expect(solidsOf({ ...SLAB, repeat })).toEqual(
      [at(0, 0, 0), at(4, 0, 0), at(0, 2, 0), at(4, 2, 0), at(0, 4, 0), at(4, 4, 0)].map(
        (box, i) => ({ name: `slab ${i + 1}`, box })
      )
    );
  });

  it('takes a list of places, and leaves the item out when 0 is not in it', () => {
    expect(boxesOf({ ...SLAB, repeat: { z: [0, 4.5, 8.75] } })).toEqual(
      [0, 4.5, 8.75].map((z) => at(0, 0, z))
    );
    expect(solidsOf({ ...SLAB, repeat: { z: [4.5] } })).toEqual([
      { name: 'slab', box: at(0, 0, 4.5) }
    ]);
  });

  it('repeats along a line', () => {
    const tread = { name: 'tread', box: [0, 0, 0, 1, 0.28, 0.18] };
    const boxes = boxesOf({ ...tread, repeat: { step: [0, 0.28, 0.18], count: 12 } });
    expect(boxes).toHaveLength(12);
    expect(boxes[1]).toEqual([0, 0.28, 0.18, 1, 0.56, 0.36]);
    expect(boxes[11]).toEqual([0, 3.08, 1.98, 1, 3.36, 2.16]);
    // each tread ends where the next begins
    boxes.slice(1).forEach((box, i) => expect(box?.[1]).toBe(boxes[i]?.[4]));
  });

  it('gives one name to one copy', () => {
    const bay = { name: 'bay', group: [SLAB] };
    expect(namesOf({ ...bay, repeat: { x: { step: 4, count: 1 } } })).toEqual(['bay / slab']);
    expect(namesOf({ ...bay, repeat: { x: { step: 4, count: 2 } } })).toEqual([
      'bay 1 / slab',
      'bay 2 / slab'
    ]);
  });

  it('numbers copies inside copies, and keeps the names on the way down without', () => {
    const { solids } = read({
      name: 'bay',
      label: 'bay',
      group: [{ ...SLAB, repeat: { z: [0, 6] } }, RAIL],
      repeat: { x: [0, 9] }
    }).shape;
    expect(solids.map(({ name, items, label }) => [name, items, label])).toEqual([
      ['bay 1 / slab 1', ['bay', 'slab'], 'bay'],
      ['bay 1 / slab 2', ['bay', 'slab'], 'bay'],
      ['bay 1 / rail', ['bay', 'rail'], 'bay'],
      ['bay 2 / slab 1', ['bay', 'slab'], 'bay'],
      ['bay 2 / slab 2', ['bay', 'slab'], 'bay'],
      ['bay 2 / rail', ['bay', 'rail'], 'bay']
    ]);
  });

  it('leaves an item with a count of 0 out', () => {
    expect(namesOf({ ...SLAB, repeat: { x: { step: 1, count: 0 } } }, RAIL)).toEqual(['rail']);
    expect(namesOf({ ...SLAB, repeat: { step: [1, 0, 0], count: 0 } }, RAIL)).toEqual(['rail']);
    expect(
      namesOf(
        {
          name: 'bay',
          group: [{ ...SLAB, repeat: { x: { step: 1, count: 1e9 } } }],
          repeat: { x: { step: 1, count: 0 } }
        },
        RAIL
      )
    ).toEqual(['rail']);
  });
});

describe('mirror', () => {
  /** The corners of the walls each curved wall has, by its number. */
  const curvedWalls = (solid: ShapeSolid, image: (p: Point3) => Point3 = (p) => p) => {
    const mesh = meshOf(solid);
    const walls: Record<number, string[]> = {};
    trianglesOf(mesh).forEach((triangle, t) => {
      const group = mesh.groups[t];
      if (group) (walls[group] ??= []).push(...triangle.map((p) => image(p).join()));
    });
    return Object.fromEntries(
      Object.entries(walls).map(([group, corners]) => [group, [...new Set(corners)].sort()])
    );
  };

  it('keeps the item and adds its image, wound anticlockwise', () => {
    const wing = { name: 'wing', levels: [{ z: 0, outline: L }, { z: 3 }] };
    const solids = solidsOf({ ...wing, mirror: { x: 7.5 } });
    expect(solids).toEqual([
      { ...wing, name: 'wing 1' },
      {
        name: 'wing 2',
        levels: [
          { z: 0, outline: [[15, 5], [13, 5], [13, 2], [9, 2], [9, 0], [15, 0]] }, // prettier-ignore
          { z: 3 }
        ]
      }
    ]);
    expect(volumeOf(solids)).toBeCloseTo(2 * volumeOf([wing as ShapeSolid]), 9);
    expect(boxesOf({ ...SLAB, mirror: { x: 7.5 } })[1]).toEqual([12, 0, 0, 14, 1, 5]);
    expect(boxesOf({ ...SLAB, mirror: { y: -1 } })[1]).toEqual([1, -3, 0, 3, -2, 5]);
    expect(boxesOf({ ...SLAB, mirror: { y: 0 } })[1]).toEqual([1, -1, 0, 3, 0, 5]);
  });

  it('mirrors a bar', () => {
    const brace = { name: 'brace', bar: { from: [1, 0, 0], to: [2, 1, 1], width: 0.2 } };
    expect(solidsOf({ ...brace, mirror: { x: 0 } })[1]).toEqual({
      name: 'brace 2',
      bar: { from: [-1, 0, 0], to: [-2, 1, 1], width: 0.2 }
    });
  });

  it('renumbers the curved pairs and the holes of a mirrored outline', () => {
    const hole: Point2[] = [[0.5, 0.5], [1.5, 0.5], [1, 1.5]]; // prettier-ignore
    const wing: ShapeSolid = {
      name: 'wing',
      levels: [{ z: 0, outline: L, holes: [hole] }, { z: 3 }],
      curved: [
        [1, 3],
        [4, 0]
      ]
    };
    const [, image] = solidsOf({ ...wing, mirror: { x: 7.5 } });
    expect(image).toMatchObject({
      levels: [{ holes: [[[14, 1.5], [13.5, 0.5], [14.5, 0.5]]] }, { z: 3 }], // prettier-ignore
      curved: [
        [2, 4],
        [5, 1]
      ]
    });
    expect(openEdges(meshOf(image))).toBe(0);
    expect(volumeOf([image])).toBeCloseTo(volumeOf([wing]), 9);
    expect(curvedWalls(image)).toEqual(curvedWalls(wing, ([x, y, z]) => [15 - x, y, z]));
    // every wall curved stays so
    const [, round] = solidsOf({ ...wing, curved: true, mirror: { y: 9 } });
    expect(round).toMatchObject({ curved: true });
  });

  it('keeps corner to corner on a slope from a rect to an outline, mirrored and turned', () => {
    const roof = {
      name: 'roof',
      levels: [
        { z: 0, rect: [0, 0, 10, 6] },
        { z: 2, outline: [[2, 1], [8, 1], [8, 5], [2, 5]] }, // prettier-ignore
        { z: 3, rect: [3, 2, 7, 4] }
      ]
    };
    const plain = volumeOf([roof as ShapeSolid]);
    for (const turn of [0, 30, 90])
      for (const mirror of [{ x: 12 }, { y: -3 }]) {
        const { shape } = read({ ...roof, move: { turn }, mirror });
        expect(shape.solids).toHaveLength(2);
        expect(solidFindings(shape).faults).toEqual([]);
        for (const solid of shape.solids) {
          expect(openEdges(meshOf(solid))).toBe(0);
          expect(Math.abs(volumeOf([solid]) - plain)).toBeLessThan(1e-4);
        }
      }
  });

  it('mirrors before it repeats, and numbers four copies of a group', () => {
    const solids = solidsOf({
      name: 'bay',
      group: [SLAB],
      repeat: { x: { step: 20, count: 2 } },
      mirror: { x: 7.5 }
    });
    // each image right after its original
    expect(solids).toEqual([
      { name: 'bay 1 / slab', box: [1, 0, 0, 3, 1, 5] },
      { name: 'bay 2 / slab', box: [12, 0, 0, 14, 1, 5] },
      { name: 'bay 3 / slab', box: [21, 0, 0, 23, 1, 5] },
      { name: 'bay 4 / slab', box: [32, 0, 0, 34, 1, 5] }
    ]);
  });
});

describe('an upright bar', () => {
  const post = { name: 'post', bar: { from: [4, 0, 0], to: [4, 0, 3], width: 2 } };
  const cornersOf = (solid: ShapeSolid) => [
    ...new Set(
      trianglesOf(meshOf(solid))
        .flat()
        .map((p) => p.map((v) => (Math.round(v * 1e5) / 1e5 + 0).toFixed(5)).join())
    )
  ];

  /**
   * How far a corner may be off along an axis, m: its middle is rounded to a millionth, half of one
   * at most, and so is `side`, which moves a corner 1.42 m out by 1 millionth at most.
   */
  const OFF_M = 1.5e-6;
  /** Fails unless the solid has these corners at both ends. */
  const expectCorners = (solid: ShapeSolid, plan: Point2[]) => {
    const corners = trianglesOf(meshOf(solid)).flat();
    expect(cornersOf(solid)).toHaveLength(8);
    for (const [x, y] of plan)
      for (const z of [0, 3]) {
        const off = corners.map((c) => Math.max(...[x, y, z].map((v, k) => Math.abs(v - c[k]))));
        expect(Math.min(...off)).toBeLessThan(OFF_M);
      }
  };

  it("turns a post's sides with its group", () => {
    const [solid] = solidsOf({ name: 'porch', group: [post], move: { turn: 45 } });
    const [mid, reach] = [4 * Math.SQRT1_2, Math.SQRT2];
    expectCorners(solid, [
      [mid + reach, mid],
      [mid, mid + reach],
      [mid - reach, mid],
      [mid, mid - reach]
    ]);
    expect(volumeOf([solid])).toBeCloseTo(12, 4);
  });

  it('mirrors the sides, and turns them on in a group that is turned again', () => {
    const turned = { name: 'porch', group: [{ ...post, move: { turn: 30 } }] };
    const [, image] = solidsOf({ ...turned, mirror: { x: 0 } });
    const [mirrored] = solidsOf({ ...post, bar: { ...post.bar, from: [-4, 0, 0], to: [-4, 0, 3] }, move: { turn: -30 } }); // prettier-ignore
    expect(cornersOf(image).sort()).toEqual(cornersOf(mirrored).sort());
    const [again] = solidsOf({ ...turned, move: { turn: 60 } });
    const [straight] = solidsOf({ ...post, move: { turn: 90 } });
    expect(cornersOf(again).sort()).toEqual(cornersOf(straight).sort());
  });

  it('says how its sides face only when it has to', () => {
    const sideOf = (item: object, turn: number) => {
      const [solid] = solidsOf({ ...item, move: { turn } });
      return 'bar' in solid ? solid.bar.side : null;
    };
    expect(sideOf(post, 45)).toEqual([0.707107, 0.707107, 0]);
    // a square post turned by a quarter is the post again
    for (const turn of [0, 90, 180, 270]) expect(sideOf(post, turn)).toBeUndefined();
    const level = { ...post, bar: { ...post.bar, to: [8, 0, 0] } };
    expect(sideOf(level, 45)).toBeUndefined();
    const leaning = { ...post, bar: { ...post.bar, to: [4.1, 0.2, 3] } };
    expect(sideOf(leaning, 90)).toEqual([0, 1, 0]);
    expect(sideOf(leaning, 180)).toBeUndefined();
  });

  it('is one post however many quarters it is turned by, and has one hash', () => {
    const turnedBy = (turn: number, item: object = post) =>
      read({ name: 'porch', group: [item], move: { by: [0, 0, 0], turn } });
    const upright = { name: 'post', bar: { from: [0, 0, 0], to: [0, 0, 3], width: 2 } };
    for (const turn of [30, 45, 100]) {
      const hash = shapeHash(turnedBy(turn, upright));
      for (const quarter of [90, 180, 270, -90])
        expect(shapeHash(turnedBy(turn + quarter, upright))).toBe(hash);
    }
    const [solid] = turnedBy(135, upright).shape.solids;
    expect('bar' in solid && solid.bar.side).toEqual([0.707107, 0.707107, 0]);
    // its image is the post turned the other way
    const mirrored = { ...upright, move: { turn: 30 }, mirror: { x: 0 } };
    const [, image] = read(mirrored).shape.solids;
    expect('bar' in image && image.bar.side).toEqual([0.5, 0.866025, 0]);
  });

  it('keeps `side` out of a file', () => {
    expect(problemsOf({ ...post, bar: { ...post.bar, side: [1, 0, 0] } })).toEqual([
      'shape, post: unknown key "side"'
    ]);
  });
});

describe('the hash', () => {
  const hashOf = (...solids: unknown[]) => shapeHash(read(...solids));

  it('is that of the same thing written by hand', () => {
    const post = { name: 'post', bar: { from: [4, 0, 0], to: [4, 0, 3], width: 0.3 } };
    expect(
      hashOf({ name: 'bay', group: [SLAB, post], move: { by: [10.1, 0.2, 1], turn: 90 } })
    ).toBe(
      hashOf(
        { name: 'one', box: [9.1, 1.2, 1, 10.1, 3.2, 6] },
        { name: 'two', bar: { from: [10.1, 4.2, 1], to: [10.1, 4.2, 4], width: 0.3 } }
      )
    );
    expect(hashOf({ ...SLAB, repeat: { x: [0, 5] } })).toBe(
      hashOf({ name: 'b', box: [6, 0, 0, 8, 1, 5] }, { name: 'a', box: BOX })
    );
  });

  it('tells posts apart that face other ways', () => {
    const post = { name: 'post', bar: { from: [0, 0, 0], to: [0, 0, 3], width: 0.3 } };
    expect(hashOf({ ...post, move: { turn: 45 } })).not.toBe(hashOf(post));
  });
});

it('writes the file back as it was described', () => {
  const items = [
    { ...SLAB, move: { by: [1, 2, 3], turn: 90 }, mirror: { x: 1 }, repeat: { z: [0, 4] } }
  ];
  const text = formatShapeFile(read(...items));
  expect(JSON.parse(text).shape).toEqual({ solids: items });
  expect(formatShapeFile(parseShapeFile(text, 'x.json'))).toBe(text);
});

describe('the limits', () => {
  const copied = (item: object, name: string, count: number) => ({
    name,
    group: [item],
    repeat: { x: { step: 1, count } }
  });
  const quickly = (...solids: unknown[]) => {
    const started = performance.now();
    const problems = problemsOf(...solids);
    expect(performance.now() - started).toBeLessThan(1000);
    return problems;
  };

  it('is told of a count of 1e9, by the name of the item', () => {
    const many = { ...SLAB, repeat: { x: { step: 1, count: 1e9 } } };
    expect(quickly(many, RAIL)).toEqual(['shape, slab: comes to 1000000000 solids, 5000 at most']);
    expect(quickly({ name: 'bay', group: [RAIL, many] })).toEqual([
      'shape, bay / slab: comes to 1000000000 solids, 5000 at most'
    ]);
  });

  it('is told of repeats 8 deep, by the innermost item that is too many', () => {
    const deep = Array.from({ length: 7 }).reduce<object>(
      (inner, _, i) => copied(inner, `g${7 - i}`, 100),
      { ...SLAB, repeat: { x: { step: 1, count: 100 } } }
    );
    expect(quickly(deep)).toEqual([
      'shape, g1 / g2 / g3 / g4 / g5 / g6 / g7: comes to 10000 solids, 5000 at most'
    ]);
    const endless = Array.from({ length: 7 }).reduce<object>(
      (inner, _, i) => copied(inner, `g${7 - i}`, 1e300),
      { ...SLAB, repeat: { x: { step: 1, count: 0 } } }
    );
    expect(quickly(endless)).toEqual([expect.stringMatching(/g7: comes to 2e\+300 items/)]);
  });

  it('is told of 1e9 copies of nothing', () => {
    const nothing = { ...SLAB, repeat: { x: { step: 1, count: 0 } } };
    expect(quickly(copied(nothing, 'bay', 1e9), RAIL)).toEqual([
      'shape, bay: comes to 2000000000 items, those of no solid too, 50000 at most'
    ]);
  });

  it('names no item when it is all of them together', () => {
    const half = { ...SLAB, repeat: { x: { step: 1, count: 3000 } } };
    expect(quickly(half, { ...half, name: 'other' })).toEqual([
      'shape: comes to 6000 solids, 5000 at most'
    ]);
  });
});

const BAD: [string, object, string][] = [
  ['a move that is none', { move: 7 }, 'the move is not an object'],
  ['a move of nothing', { move: {} }, 'the move needs by or turn'],
  ['a move by two numbers', { move: { by: [1, 2] } }, 'the move by is not three numbers'],
  ['a turn that is no number', { move: { turn: true } }, 'the turn is not a number'],
  ['an unknown key of a move', { move: { turn: 9, about: [0, 0] } }, 'unknown key "about"'],
  ['a mirror that is none', { mirror: 7.5 }, 'the mirror needs x or y, one number'],
  ['a mirror in both', { mirror: { x: 1, y: 1 } }, 'the mirror needs x or y, one number'],
  ['a mirror in z', { mirror: { x: 1, z: 1 } }, 'unknown key "z"'],
  ['a repeat that is none', { repeat: 3 }, 'the repeat is not an object'],
  ['a repeat of nothing', { repeat: {} }, 'the repeat needs x, y or z, or a step and a count'],
  ['a repeat both ways', { repeat: { x: [0], step: [1, 0, 0], count: 2 } }, 'unknown key "x"'],
  ['an unknown key of a repeat', { repeat: { x: [0], w: [0] } }, 'unknown key "w"'],
  [
    'no places',
    { repeat: { x: [] } },
    'the repeat along x is neither a list of numbers nor a step and a count'
  ],
  [
    'places that are no numbers',
    { repeat: { z: [0, null] } },
    'the repeat along z is neither a list of numbers nor a step and a count'
  ],
  [
    'an unknown key of an axis',
    { repeat: { y: { step: 1, count: 2, from: 3 } } },
    'unknown key "from"'
  ],
  ['a step that is no number', { repeat: { y: { count: 2 } } }, 'the step is not a number'],
  [
    'a line with one number',
    { repeat: { step: 1, count: 2 } },
    'the step of a line is not three numbers'
  ],
  [
    'a count under 0',
    { repeat: { x: { step: 1, count: -1 } } },
    'the count -1 is not a whole number of 0 or more'
  ],
  [
    'half a copy',
    { repeat: { step: [1, 0, 0], count: 1.5 } },
    'the count 1.5 is not a whole number of 0 or more'
  ]
];

describe('the problems', () => {
  it.each(BAD)('names the problem: %s', (_, keys, message) => {
    const problems = problemsOf({ name: 'bay', group: [{ ...SLAB, ...keys }] });
    expect(problems).toEqual([`shape, bay / slab: ${message}`]);
  });

  it('tells a bad solid once, by its first copy, and moves nothing it cannot read', () => {
    const moved = { move: { by: [1, 1, 1], turn: 30 }, mirror: { x: 1 } };
    const bay = (solid: object) => ({ name: 'bay', group: [{ ...solid, ...moved }], ...moved });
    const bad: [object, RegExp][] = [
      [{ name: 'slab', box: 7 }, /^shape, bay 1 \/ slab 1: the box is not six numbers$/],
      [{ name: 'slab', box: [3, 0, 0, 1, 1, 1] }, /^shape, bay 1 \/ slab 1: the box has no size$/],
      [{ name: 'slab', levels: null }, /^shape, bay 1 \/ slab 1: fewer than two levels$/],
      [
        {
          name: 'slab',
          levels: [
            { z: 0, rect: [0, 0, 1, 1] },
            { z: 1, outline: 7 }
          ]
        },
        /^shape, bay 1 \/ slab 1, z 1: the outline is not a list/
      ],
      [{ name: 'slab', bar: 7 }, /^shape, bay 1 \/ slab 1: the bar needs/]
    ];
    for (const [solid, message] of bad)
      expect(problemsOf(bay(solid))).toEqual([expect.stringMatching(message)]);
  });

  it('tells a copy that cannot be, by its number', () => {
    expect(problemsOf({ ...SLAB, repeat: { x: [0, 1e305] } })).toEqual([
      'shape, slab 2: the box is not six numbers'
    ]);
  });

  it('tells a shape whose every item is left out', () => {
    expect(problemsOf({ ...SLAB, repeat: { x: { step: 1, count: 0 } } })).toEqual([
      'shape: comes to no solids'
    ]);
  });

  it('keeps them out of version 2', () => {
    const old = { ...written([{ ...SLAB, mirror: { x: 1 } }]), format: 'sfh-shape/2' };
    expect(shapeProblems(old)).toEqual(['shape, slab: unknown key "mirror"']);
  });
});

it("writes the west face of 706 Mission from the spec's two entries", () => {
  const name = '3706114_aa444d8e-a965-42da-b78f-f680b3788e7e.json';
  const { solids } = parseShapeFile(readFileSync(join(TOWERS_DIR, name), 'utf8'), name).shape;
  const boxOf = (solid: ShapeSolid) => ('box' in solid ? solid.box : null);
  const inFile = solids.filter((solid) => /^west, (pier 1$|band 1 at )/.test(solid.name));
  const boxes = boxesOf(
    { name: 'west, pier 1', box: [-17.23, -12.55, 20.6, -16.62, -10.4, 142.45] },
    {
      name: 'west, band 1',
      box: [-17.23, -10.4, 29.95, -16.62, -8.05, 31],
      repeat: {
        z: [0, 12.9, 16.15, 29.55, 32.7, 54.75, 61.1, 67.65, 74.15, 80.65, 87.15, 100.35, 107.75]
      }
    }
  );
  expect(boxes).toHaveLength(1 + 13);
  expect(boxes).toEqual(inFile.map(boxOf));
});
