// Cuts in a version 3 shape file: what is taken away from an item, and from nothing else.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { solidFindings } from '../lib/towers/check';
import { cleaningFaults } from '../lib/towers/faults';
import { MOST_DEEP } from '../lib/towers/items/types';
import { cleanFaces, joinSolids, loadLibrary, openEdgeCount, shapeMesh } from '../lib/towers/join';
import {
  formatShapeFile,
  parseShapeFile,
  shapeHash,
  shapeProblems,
  type Point2,
  type Shape,
  type ShapeFile
} from '../lib/towers/shape';
import { allMeshes, cutMeshes, solidMeshes } from '../lib/towers/solids';
import { volume } from '../lib/towers/surface';

/** A file as its text has it. */
const written = (solids: unknown, { floors, ...over }: Record<string, unknown> = {}) => ({
  format: 'sfh-shape/3',
  bid: 'a',
  lots: ['0001'],
  sources: ['LiDAR'],
  guesses: [],
  frame: { crs: 'EPSG:7131', origin: [52815.284, 28415.071], angle: 44.9 },
  shape: { solids, ...(floors !== undefined && { floors }) },
  ...over
});
const read = (...solids: unknown[]): ShapeFile =>
  parseShapeFile(JSON.stringify(written(solids)), 'x.json');
const problemsOf = (...solids: unknown[]) => shapeProblems(written(solids));

const joinedOf = (shape: Shape) =>
  joinSolids(
    solidMeshes(shape).map(({ mesh }) => mesh),
    cutMeshes(shape)
  );
/** The volume of the items joined, which leave no edge open. */
async function m3Of(...items: unknown[]): Promise<number> {
  const mesh = await joinedOf(read(...items).shape);
  expect(openEdgeCount(mesh)).toBe(0);
  return volume(mesh);
}

/** 10 x 1 x 10 m, and what goes through it, 2 x 1 x 3 m of it. */
const WALL = { name: 'wall', box: [0, 0, 0, 10, 1, 10] };
const SLOT = { name: 'slot', box: [4, -0.1, 2, 6, 1.1, 5] };
const CUT_WALL = { ...WALL, cut: [SLOT] };

afterEach(() => vi.restoreAllMocks());

describe('a cut', () => {
  it('cuts an opening through a wall', async () => {
    expect(await m3Of(CUT_WALL)).toBeCloseTo(94, 6);
    const mesh = await shapeMesh(read(CUT_WALL));
    expect(openEdgeCount(mesh)).toBe(0);
    expect(volume(mesh)).toBeCloseTo(94, 6);
  });

  it('is written out beside the solids, inner before outer', () => {
    const { shape } = read(
      { name: 'a', box: [0, 0, 0, 1, 1, 1] },
      { name: 'bay', group: [WALL, CUT_WALL], cut: [{ ...SLOT, name: 'door' }] }
    );
    expect(shape.solids.map(({ name }) => name)).toEqual(['a', 'bay / wall', 'bay / wall']);
    expect(shape.cuts).toMatchObject([
      { name: 'bay / wall / slot', first: 2, count: 1 },
      { name: 'bay / door', first: 1, count: 2 }
    ]);
    expect(shape.cuts![0].away).toEqual({
      solids: [{ ...SLOT, name: 'bay / wall / slot', items: ['bay', 'wall', 'slot'] }]
    });
    expect(allMeshes(shape).map(({ name }) => name)).toEqual([
      ...['a', 'bay / wall', 'bay / wall'],
      ...['bay / wall / slot', 'bay / door']
    ]);
    // no key where there is none
    expect(Object.keys(read(WALL).shape)).toEqual(['solids']);
    const none = { x: { step: 1, count: 0 } };
    expect(Object.keys(read({ ...WALL, cut: [{ ...SLOT, repeat: none }] }).shape)).toEqual([
      'solids'
    ]);
  });

  it('cuts through all of a group and nothing outside it', async () => {
    const back = { name: 'back', box: [0, 1, 0, 10, 2, 10] };
    const slot = { ...SLOT, box: [4, -0.1, 2, 6, 2.1, 5] };
    const both = { name: 'both', group: [WALL, back], cut: [slot] };
    expect(await m3Of(both)).toBeCloseTo(200 - 12, 6);
    // a neighbour that stands in half of the hole fills it
    const post = { name: 'post', box: [4, 0, 0, 5, 2, 10] };
    expect(await m3Of(both, post)).toBeCloseTo(200 - 6, 6);
    expect(await m3Of(post, both)).toBeCloseTo(200 - 6, 6);
  });

  it('takes several items away, a rim’s wall and a roof among them', async () => {
    const other = { ...SLOT, name: 'other', box: [7, -0.1, 2, 9, 1.1, 5] };
    expect(await m3Of({ ...WALL, cut: [SLOT, other] })).toBeCloseTo(88, 6);
    const kind = { kind: 'gable', along: 'y', rect: [4, -0.1, 6, 1.1], base: 2, eave: 4, ridge: 5 };
    expect(await m3Of({ ...WALL, cut: [{ name: 'arch', roof: kind }] })).toBeCloseTo(95, 6);
    const rim = { rect: [0, 0, 10, 10], z: [0, 3], in: 1 };
    const gate = { name: 'gate', box: [4, -0.1, -0.1, 6, 1.1, 2] };
    const fence = { name: 'fence', rim, cut: [gate] };
    expect(await m3Of(fence)).toBeCloseTo(36 * 3 - 4, 6);
    expect(read(fence).shape.cuts).toMatchObject([{ name: 'fence / gate' }]);
  });

  it('moves, turns, mirrors and repeats the cut with its item', async () => {
    const placed = {
      move: { by: [3, 2, 1], turn: 30 },
      mirror: { x: -9 },
      repeat: { z: [0, 12] }
    };
    // corners of a turned one are rounded to a millionth: each wall is right to 1e-4
    expect(Math.abs((await m3Of({ ...CUT_WALL, ...placed })) - 4 * 94)).toBeLessThan(4e-4);
    const quarter = { ...placed, move: { by: [3, 2, 1], turn: 90 } };
    expect(await m3Of({ ...CUT_WALL, ...quarter })).toBeCloseTo(4 * 94, 6);
    const { cuts } = read({ ...CUT_WALL, ...placed }).shape;
    expect(cuts!.map(({ name, first, count }) => [name, first, count])).toEqual([
      ['wall 1 / slot', 0, 1],
      ['wall 2 / slot', 1, 1],
      ['wall 3 / slot', 2, 1],
      ['wall 4 / slot', 3, 1]
    ]);
    // where the slot alone would go
    const numbers = ({ solids }: Shape) =>
      solids.map(({ name: _name, items: _items, ...solid }) => solid);
    expect(cuts!.flatMap(({ away }) => numbers(away))).toEqual(
      numbers(read({ ...SLOT, ...placed }).shape)
    );
  });

  it('is repeated and moved in itself', async () => {
    const slot = { ...SLOT, box: [0, -0.1, 0, 2, 1.1, 1], move: { by: [1, 0, 1] } };
    const many = { ...slot, repeat: { x: [0, 3], z: { step: 2, count: 4 } } };
    expect(await m3Of({ ...WALL, cut: [many] })).toBeCloseTo(100 - 16, 6);
    const { cuts } = read({ ...WALL, cut: [many] }).shape;
    expect(cuts).toHaveLength(1);
    expect(cuts![0].name).toBe('wall / slot');
    expect(cuts![0].away.solids.at(-1)!.name).toBe('wall / slot 8');
  });

  it('knows the floors and the storey of its item', async () => {
    const wall = {
      name: 'wall',
      box: [0, 0, 0, 10, 1, 'storey'],
      cut: [{ name: 'slot', box: [4, -0.1, 1, 6, 1.1, 'storey - 1'] }],
      repeat: { floors: [1, 'last'] }
    };
    const wing = { name: 'wing', floors: { z: [0, 4, 7] }, group: [wall] };
    expect(await m3Of(wing)).toBeCloseTo(70 - 4 - 2, 6);
    // a group's own floors are its cut's too
    const box = [0, 0, 0, 10, 1, 'top'];
    const hall = { ...wing, group: [{ name: 'body', box }] };
    const slot = { name: 'slot', box: [4, -0.1, 'f2', 6, 1.1, 'top - 1'] };
    expect(await m3Of({ ...hall, cut: [slot] })).toBeCloseTo(70 - 4, 6);
  });

  it('cuts a cut', async () => {
    // a post is left in the hole
    const post = { name: 'post', box: [4.5, -0.2, 1, 5, 1.2, 6] };
    const hole = { name: 'hole', group: [{ ...SLOT, cut: [post] }] };
    const bay = { name: 'bay', group: [WALL], cut: [hole] };
    expect(await m3Of(bay)).toBeCloseTo(100 - 6 + 1.5, 6);
    const [cut] = read(bay).shape.cuts!;
    expect(cut).toMatchObject({ name: 'bay / hole', first: 0, count: 1 });
    expect(cut.away.cuts).toMatchObject([{ name: 'bay / hole / slot / post', first: 0, count: 1 }]);
    // an item cut in a group that is cut
    const door = { name: 'door', box: [1, -0.1, -0.1, 2, 1.1, 2] };
    expect(await m3Of({ name: 'bay', group: [CUT_WALL], cut: [door] })).toBeCloseTo(92, 6);
  });

  it('keeps a round hole’s wall curved', async () => {
    const outline = Array.from({ length: 16 }, (_, i): Point2 => {
      const angle = (i * Math.PI) / 8;
      return [5 + 2 * Math.cos(angle), 5 + 2 * Math.sin(angle)];
    });
    const drum = { name: 'drum', levels: [{ z: -0.1, outline }, { z: 1.1 }], curved: true };
    const slab = { name: 'slab', box: [0, 0, 0, 10, 10, 1], cut: [drum] };
    const { shape } = read(slab, { name: 'other', box: [20, 0, 0, 21, 1, 1] });
    const { positions, indices, groups } = await cleanFaces(await joinedOf(shape));
    const isRound = (t: number) =>
      [...indices.subarray(3 * t, 3 * t + 3)].every((v) => {
        const [x, y] = positions.subarray(3 * v, 3 * v + 2);
        return Math.abs(Math.hypot(x - 5, y - 5) - 2) < 1e-6;
      });
    const isSide = (t: number) => {
      const zs = [...indices.subarray(3 * t, 3 * t + 3)].map((v) => positions[3 * v + 2]);
      return new Set(zs).size > 1;
    };
    const round = [...groups.keys()].filter((t) => isRound(t) && isSide(t));
    expect(round).toHaveLength(32);
    const [group] = round.map((t) => groups[t]);
    expect(group).toBeGreaterThan(0);
    groups.forEach((of, t) => expect(of).toBe(round.includes(t) ? group : 0));
  });

  it('puts items without a cut in the join in the order of the file', async () => {
    const wasm = await loadLibrary();
    const union = wasm.Manifold.union.bind(wasm.Manifold) as (
      all: InstanceType<typeof wasm.Manifold>[]
    ) => InstanceType<typeof wasm.Manifold>;
    const joined: number[][] = [];
    vi.spyOn(wasm.Manifold, 'union').mockImplementation(((
      all: InstanceType<typeof wasm.Manifold>[]
    ) => {
      joined.push(all.map((solid) => Math.round(solid.volume())));
      return union(all);
    }) as typeof wasm.Manifold.union);
    const block = (name: string, x: number, m: number) => ({ name, box: [x, 0, 0, x + m, 1, 1] });
    await m3Of(block('a', 20, 3), block('b', 30, 5), CUT_WALL, block('c', 40, 7));
    expect(joined).toEqual([[3, 5, 94, 7]]);
    joined.length = 0;
    await m3Of(block('a', 20, 3), { name: 'g', group: [WALL, block('b', 30, 5)], cut: [SLOT] });
    expect(joined).toEqual([[100, 5], [3, 99]]); // prettier-ignore
  });
});

/** A wall on each of two floors, 10 m and 3 m high, whose cut goes from z 1 to `z1`. */
const onTwoFloors = (z1: string) =>
  parseShapeFile(
    JSON.stringify(
      written(
        [
          {
            ...WALL,
            cut: [{ name: 'slot', box: [4, -0.1, 1, 6, 1.1, z1] }],
            repeat: { floors: [1, 2] }
          }
        ],
        { floors: { z: [0, 10, 13] } }
      )
    ),
    'x.json'
  ).shape;

describe('what is wrong with a cut', () => {
  it('tells a cut that takes under 0.01 m3, and one that leaves nothing, by its item', async () => {
    await expect(joinedOf(onTwoFloors('storey - 1.998'))).rejects.toThrow(
      /^wall 2 \/ slot: the cut takes away 0\.004 m3, 0\.01 at least$/
    );
    const beside = { ...SLOT, box: [4, 2, 2, 6, 3, 5] };
    await expect(
      joinedOf(read({ ...WALL, cut: [SLOT, { ...beside, name: 'other' }] }).shape)
    ).rejects.toThrow(
      /^wall \/ other: the cut takes away 0 m3 after the cuts before it, 0\.01 at least$/
    );
    const all = { ...SLOT, box: [-1, -1, -1, 11, 2, 11] };
    const neighbour = { ...WALL, name: 'neighbour' };
    await expect(joinedOf(read(neighbour, { ...WALL, cut: [all] }).shape)).rejects.toThrow(
      /^wall \/ slot: the cut leaves nothing$/
    );
    // of a cut in a cut
    const inner = { name: 'bay', group: [WALL], cut: [{ ...SLOT, cut: [all] }] };
    await expect(joinedOf(read(inner).shape)).rejects.toThrow(
      /^bay \/ slot \/ slot: the cut leaves nothing$/
    );
  });

  it('says of a cutter in an earlier one that it counts after the cuts before it', async () => {
    const small = { name: 'small', box: [4.5, 0, 3, 5, 1, 4] };
    const after =
      /^\S+ \/ small: the cut takes away 0 m3 after the cuts before it, 0\.01 at least$/;
    await expect(joinedOf(read({ ...WALL, cut: [SLOT, small] }).shape)).rejects.toThrow(after);
    // what is cut from an item of a group comes before the group's own cuts
    const group = { name: 'bay', group: [CUT_WALL, { ...WALL, name: 'same', cut: [SLOT] }] };
    await expect(joinedOf(read({ ...group, cut: [small] }).shape)).rejects.toThrow(after);
    // and what is cut from another item does not
    const beside = { ...WALL, name: 'beside', cut: [{ ...SLOT, box: [50, 0, 0, 51, 1, 1] }] };
    await expect(joinedOf(read(CUT_WALL, beside).shape)).rejects.toThrow(
      /^beside \/ slot: the cut takes away 0 m3, 0\.01 at least$/
    );
  });

  it('says a number under the limit of a cut just under it', async () => {
    const slot = { ...SLOT, box: [4, -0.1, 2, 4.00996, 1.1, 3] };
    await expect(joinedOf(read({ ...WALL, cut: [slot] }).shape)).rejects.toThrow(
      /^wall \/ slot: the cut takes away 0\.0099 m3, 0\.01 at least$/
    );
  });

  it('frees all that it made, when a cut is wrong too', async () => {
    const { Manifold } = await loadLibrary();
    const made: { isDeleted(): boolean }[] = [];
    for (const name of ['union', 'difference'] as const) {
      const make = Manifold[name].bind(Manifold) as unknown as (...all: unknown[]) => {
        isDeleted(): boolean;
      };
      vi.spyOn(Manifold, name).mockImplementation(((...all: unknown[]) => {
        made.push(...all.flat().map((solid) => solid as { isDeleted(): boolean }));
        made.push(make(...all));
        return made.at(-1);
      }) as never);
    }
    const group = { name: 'bay', group: [CUT_WALL, { ...WALL, name: 'back' }] };
    await m3Of({ ...group, cut: [{ name: 'g', group: [SLOT, { ...SLOT, name: 'b' }] }] });
    const missed = { ...SLOT, box: [50, 0, 0, 51, 1, 1] };
    await expect(joinedOf(read({ ...group, cut: [missed] }).shape)).rejects.toThrow('takes away');
    expect(made.length).toBeGreaterThan(10);
    expect(made.every((solid) => solid.isDeleted())).toBe(true);
  });

  it('leaves a thin cutter out of the note on thin solids', () => {
    const recess = { name: 'recess', box: [4, -0.1, 2, 6, 0.1, 5] };
    const { shape } = read({ ...WALL, cut: [recess] }, { name: 'pane', box: [0, 1, 0, 1, 1.1, 9] });
    expect(solidFindings(shape)).toEqual({
      faults: [],
      notes: ['1 solid(s) thinner than 0.3 m: pane']
    });
  });

  it('counts cutters among the solids of the limit, and nesting through them', () => {
    const slots = (count: number) => ({ ...SLOT, repeat: { x: { step: 1e-3, count } } });
    expect(problemsOf({ ...WALL, cut: [slots(4999)] })).toEqual([]);
    expect(problemsOf({ ...WALL, cut: [slots(5000)] })).toEqual([
      'shape: comes to 5001 solids, 5000 at most'
    ]);
    expect(problemsOf({ ...WALL, cut: [slots(1e9)] })).toEqual([
      'shape, wall / slot: comes to 1000000000 solids, 5000 at most'
    ]);
    expect(problemsOf({ ...CUT_WALL, repeat: { x: { step: 20, count: 2501 } } })).toEqual([
      'shape, wall: comes to 5002 solids, 5000 at most'
    ]);
    const none = { name: 'none', group: [{ ...SLOT, repeat: { x: { step: 1, count: 0 } } }] };
    const many = { ...none, repeat: { x: { step: 1, count: 25_000 } } };
    expect(problemsOf({ ...WALL, cut: [many] })).toEqual([
      'shape: comes to 50001 items, those of no solid too, 50000 at most'
    ]);

    const nested = (deep: number) =>
      Array.from({ length: deep - 1 }).reduce<object>(
        (inner, _, i) => ({ ...WALL, name: `w${deep - 1 - i}`, cut: [inner] }),
        SLOT
      );
    expect(problemsOf(nested(MOST_DEEP))).toEqual([]);
    expect(problemsOf(nested(MOST_DEEP + 1))).toEqual([
      'shape, w1 / w2 / w3 / w4 / w5 / w6 / w7 / w8 / slot: nested 9 deep, 8 at most'
    ]);
  });

  it('refuses a cut in a join: false file, and an empty one', () => {
    const HASH = '0'.repeat(64);
    const review = {
      ...{ verdict: 'draw', by: 'owner', date: '2026-12-29', why: 'made', evidence: 'lidar' },
      hashes: { shape: HASH, outside: HASH, points: HASH }
    };
    const apart = { join: false, review };
    expect(shapeProblems(written([WALL], apart))).toEqual([]);
    expect(shapeProblems(written([WALL, { name: 'bay', group: [CUT_WALL] }], apart))).toEqual([
      'shape, bay / wall / slot: a cut, which a file with join: false cannot have'
    ]);
    expect(problemsOf({ ...WALL, cut: [] })).toEqual(['shape, wall: the cut is empty']);
    expect(problemsOf({ ...WALL, cut: SLOT })).toEqual(['shape, wall: the cut is not a list']);
    const old = { ...written([CUT_WALL]), format: 'sfh-shape/2' };
    expect(shapeProblems(old)).toEqual(['shape, wall: unknown key "cut"']);
  });

  it('tells what is wrong with an item in it by its path', () => {
    const flat = { ...SLOT, box: [4, 0, 2, 4, 1, 5] };
    expect(problemsOf({ ...WALL, cut: [{ box: SLOT.box }] })).toEqual([
      'shape, wall / item 1: no name'
    ]);
    const twice = { ...WALL, cut: [flat], repeat: { x: [0, 20] } };
    expect(problemsOf(twice)).toEqual(['shape, wall 1 / slot: the box has no size']);
    // where the item it is of is left out too
    const none = { x: { step: 1, count: 0 } };
    expect(problemsOf({ ...WALL, cut: [flat], repeat: none }, WALL)).toEqual([
      'shape, wall / slot: the box has no size'
    ]);
    // and where it goes wrong once it is placed
    const thin = { ...SLOT, box: [4, -0.1, 2, 4.001, 1.1, 5] };
    const wide = { ...WALL, box: [-1e14, 0, 0, 1e14, 1, 1], cut: [thin] };
    expect(problemsOf({ ...wide, move: { by: [1e14, 0, 0] } })).toEqual([
      'shape, wall / slot: the box has no size'
    ]);
  });

  it('checks the cutters as it does the solids', () => {
    const square = [[4, 0], [6, 0], [6, 1], [4, 1]]; // prettier-ignore
    const later = [...square.slice(1), square[0]];
    const levels = [
      { z: 2, outline: square },
      { z: 5, outline: later }
    ];
    const { faults } = solidFindings(read({ ...WALL, cut: [{ name: 'slot', levels }] }).shape);
    expect(faults.map(({ line }) => line)).toEqual([
      expect.stringMatching(/^wall \/ slot, z 2 to 5: twisted/)
    ]);
    const small = { ...SLOT, box: [4, 0, 2, 4.1, 0.1, 2.5] };
    expect(solidFindings(read({ ...WALL, cut: [small] }).shape).faults).toMatchObject([
      { line: expect.stringMatching(/^wall \/ slot: holds 0\.0050 m3/) }
    ]);
  });

  it('names the cutter when a face it made is at fault', async () => {
    const { shape } = read(CUT_WALL);
    const joined = await joinedOf(shape);
    // the top of the hole 3 cm up
    const spoiled = { ...joined, positions: joined.positions.map((v) => (v === 5 ? 5.03 : v)) };
    const lines = async (solids: ReturnType<typeof allMeshes>) =>
      (await cleaningFaults(solids, joined, spoiled)).map(({ line }) => line).join('\n');
    expect(await lines(allMeshes(shape))).toMatch(/z 5\.0\d \(wall \/ slot\)$/m);
    expect(await lines(solidMeshes(shape))).not.toContain('slot');
  });
});

describe('a file with cuts', () => {
  const hashOf = (...items: unknown[]) => shapeHash(read(...items));
  const hash = hashOf(CUT_WALL, SLOT);

  it('gives another hash when the cutter moves, and none when it is renamed', () => {
    const at = (x: number) => ({ ...SLOT, box: [x, -0.1, 2, 6, 1.1, 5] });
    expect(hashOf({ ...WALL, cut: [at(4.001)] }, SLOT)).not.toBe(hash);
    expect(hashOf({ ...WALL, cut: [{ ...SLOT, name: 'b', label: 'door' }] }, SLOT)).toBe(hash);
    expect(hashOf(SLOT, CUT_WALL)).toBe(hash);
    expect(hashOf(SLOT, { name: 'bay', group: [CUT_WALL] })).toBe(hash);
    // what is taken away is not what stands
    expect(hashOf(WALL, SLOT, SLOT)).not.toBe(hash);
    expect(hashOf({ ...SLOT, cut: [WALL] }, SLOT)).not.toBe(hash);
    expect(hashOf(WALL, { ...SLOT, cut: [SLOT] })).not.toBe(hash);
  });

  it('gives one hash in whatever order an item’s cuts are written', () => {
    const other = { ...SLOT, name: 'other', box: [7, -0.1, 2, 9, 1.1, 5] };
    const both = hashOf({ ...WALL, cut: [SLOT, other] });
    expect(hashOf({ ...WALL, cut: [other, SLOT] })).toBe(both);
    expect(hashOf({ ...WALL, cut: [{ name: 'g', group: [other, SLOT] }] })).toBe(both);
    expect(hashOf({ name: 'g', group: [CUT_WALL], cut: [other] })).toBe(both);
    // a cut of one solid of a group is another than of them all
    const back = { ...WALL, name: 'back', box: [0, 1, 0, 10, 2, 10] };
    expect(hashOf({ name: 'g', group: [CUT_WALL, back] })).not.toBe(
      hashOf({ name: 'g', group: [WALL, back], cut: [SLOT] })
    );
  });

  it('is written back as it was described', () => {
    const slots = [SLOT, { ...SLOT, name: 'a slot of another name', basis: 'photo' }];
    const file = read({ ...WALL, cut: slots }, CUT_WALL);
    const text = formatShapeFile(file);
    expect(parseShapeFile(text, 'x.json')).toEqual(file);
    expect(text).toContain(`"cut": [\n          ${JSON.stringify(SLOT)},\n`);
    expect(Math.max(...text.split('\n').map((line) => line.length))).toBeLessThanOrEqual(100);
  });
});
