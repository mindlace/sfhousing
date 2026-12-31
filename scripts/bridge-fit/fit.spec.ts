import { describe, expect, it } from 'vitest';
import * as bayBridgeSizes from '../../src/lib/map/bridges/bay-bridge-west-sizes';
import * as goldenGateSizes from '../../src/lib/map/bridges/golden-gate-sizes';
import { BridgeBuilder, type Pair } from '../../src/lib/map/bridges/parts';
import type { Sized } from '../../src/lib/map/bridges/sized';
import { BRIDGES } from './bridge';
import { fit, passes, strays, takenOut, type Mask, type PartCheck } from './fit';

const level = (): number => 0;
const SIDE: Pair = [0, 20];

/** Numbers in -1 to 1 from a fixed seed. */
function noise(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return (state / 2 ** 32) * 2 - 1;
  };
}

/** Points every 0.25 m on the box's faces but the one below, up to 0.05 m off them. */
function boxPoints(): Float32Array {
  const next = noise(7);
  const points: number[] = [];
  for (let a = 0.125; a < 20; a += 0.25)
    for (let b = 0.125; b < 20; b += 0.25)
      for (const face of SIDE)
        for (const axis of [0, 1, 2]) {
          if (axis === 2 && face === 0) continue;
          const point = [a, b];
          point.splice(axis, 0, face + 0.05 * next());
          points.push(...point);
        }
  return Float32Array.from(points);
}

function built(...boxes: { name: string; u?: Pair; z?: Pair }[]) {
  const b = new BridgeBuilder();
  for (const { name, u = SIDE, z = SIDE } of boxes) b.part(name, 'solid').box(u, SIDE, z);
  return b.finish();
}

const check = (name: string, u: Pair = [-2, 22]): PartCheck => ({
  name,
  parts: [name],
  limitM: 0.3,
  leastSeen: 0.98,
  boxes: [{ u, v: [-2, 22], z: [-2, 22] }]
});
const points = boxPoints();
const only = (mesh: ReturnType<typeof built>, masks: readonly Mask[] = [], scan = points) =>
  fit(mesh, scan, [check('box')], masks, level)[0];

describe('the measure of a bridge model against the scan', () => {
  it('a model on its points passes', () => {
    const result = only(built({ name: 'box' }));
    expect(result).toMatchObject({ name: 'box', limitM: 0.3, toModel: 1, toPoints: 1, seen: 1 });
    expect(Math.min(...result.cells)).toBeGreaterThan(1900);
    expect(passes(result)).toBe(true);
  });

  it('a face 0.5 m off fails at 0.3 m', () => {
    const result = only(built({ name: 'box', z: [0, 20.5] }));
    expect(result.toModel).toBeLessThan(0.95);
    expect(result.toPoints).toBeLessThan(0.95);
    expect(passes(result)).toBe(false);
  });

  it('a missing part shows in the points', () => {
    const result = only(built({ name: 'box', z: [0, 10] }));
    expect(result.toModel).toBeLessThan(0.7);
    expect(passes(result)).toBe(false);
  });

  it('an invented part shows as not seen', () => {
    const mesh = built({ name: 'box' }, { name: 'invented', u: [40, 60] });
    const [real, invented] = fit(
      mesh,
      points,
      [check('box'), check('invented', [38, 62])],
      [],
      level
    );
    expect(passes(real)).toBe(true);
    expect(invented.seen).toBeLessThan(0.5);
    expect(passes(invented)).toBe(false);
  });

  it('a part with less to be seen than it had fails, though what is seen fits', () => {
    const open = points.filter((_, i) => points[i - (i % 3)] < 19.9);
    const look = { ...check('box', [-2, 62]), leastSeen: 0.3 };
    const [longer] = fit(built({ name: 'box', u: [0, 60] }), open, [look], [], level);
    expect(longer).toMatchObject({ toModel: 1, toPoints: 1 });
    expect(passes(longer)).toBe(true);
    expect(passes({ ...longer, leastSeen: 0.5 })).toBe(false);
  });

  it('a part that runs out of its boxes is told of', () => {
    const tall = built({ name: 'box', z: [0, 30] });
    expect(strays(built({ name: 'box' }), [check('box')], [], [], level)).toEqual([]);
    const [stray, ...rest] = strays(tall, [check('box')], [], [], level);
    expect(stray.part).toBe('box');
    expect(stray.at[2]).toBeGreaterThan(22);
    expect(rest).toEqual([]);
    const named = { why: 'the mast', parts: ['box'], u: SIDE, v: SIDE, z: [22, 30] as Pair };
    expect(strays(tall, [check('box')], [], [named], level)).toEqual([]);
    expect(strays(tall, [check('box')], [], [{ ...named, parts: ['other'] }], level)).toHaveLength(
      1
    );
    // one with no check at all is for the list of what is not checked
    expect(strays(tall, [check('other')], [], [], level)).toEqual([]);
  });

  it('a masked point does not count', () => {
    const next = noise(11);
    const cloud = Array.from({ length: 9000 }, (_, i) => (i % 3 === 0 ? 21.5 : 10) + 0.4 * next());
    const scan = Float32Array.from([...points, ...cloud]);
    const mesh = built({ name: 'box' });
    const mask: Mask = { why: 'cloud', u: [21, 22], v: [9, 11], z: [9, 11] };
    expect(only(mesh, [], scan).toModel).toBeLessThan(1);
    expect(only(mesh, [mask], scan).toModel).toBe(1);
    const taken = takenOut(scan, [check('box')], [mask, { ...mask, why: 'again' }], level);
    expect(taken).toMatchObject([
      { why: 'cloud', points: 3000 },
      { why: 'again', points: 0 }
    ]);
  });

  it('a mask over the road, and on both sides, takes only its own band', () => {
    const scan = Float32Array.from([
      ...points,
      ...[10, -10, 0].flatMap((v) => Array.from({ length: 30 }, () => [10, v, 27]).flat())
    ]);
    const mask: Mask = { why: 'cars', u: [0, 20], v: [9, 11], overRoad: [1, 3], eachSide: true };
    const boxes = [{ u: [-2, 22] as Pair, v: [-22, 22] as Pair, z: [-2, 30] as Pair }];
    const wide = [{ ...check('box'), boxes }];
    expect(takenOut(scan, wide, [mask], () => 25)[0].points).toBe(60);
    expect(takenOut(scan, wide, [mask], () => 27)[0].points).toBe(0);
  });

  it('the far side of a thin bar is not looked for, but one laid on a wall is', () => {
    const near = points.filter((_, i) => points[i - (i % 3)] < 0.1);
    const bar = only(built({ name: 'box', u: [0, 0.8] }), [], near);
    expect(bar).toMatchObject({ toModel: 1, toPoints: 1 });
    expect(bar.seen).toBeGreaterThan(0.9);
    const laid = built({ name: 'wall', u: [0, 5] }, { name: 'box', u: [-0.8, 0] });
    expect(only(laid, [], near).toPoints).toBeLessThan(0.2);
  });

  it('a cable and a chord out of place are found, though their points are near their sides', () => {
    const next = noise(5);
    const cable: number[] = [];
    const chord: number[] = [];
    for (let i = 0; i < 6000; i++) {
      const u = 10 + 10 * next();
      // the half of it that a scan from above shows
      const turn = (Math.PI / 2) * (1 + next());
      const far = 0.5 + 0.05 * next();
      cable.push(u, 5 + far * Math.cos(turn), 10 + far * Math.sin(turn));
      // the top, 0.9 wide, and one side, 1.2 deep
      if (i % 2) chord.push(u, 0.45 * next(), 10.6 + 0.05 * next());
      else chord.push(u, 0.45 + 0.05 * next(), 10 + 0.6 * next());
    }
    const at = (part: 'cable' | 'chord', z: number, v = 5) => {
      const b = new BridgeBuilder();
      if (part === 'chord') b.part('box', 'truss').box([0, 20], [-0.45, 0.45], [z - 0.6, z + 0.6]);
      else {
        b.part('box', 'cable').tube(
          [
            [0, v, z],
            [20, v, z]
          ],
          0.5
        );
      }
      const scan = Float32Array.from(part === 'cable' ? cable : chord);
      const limitM = part === 'cable' ? 0.3 : 0.5;
      const looked = { ...check('box'), limitM, leastSeen: 0.5 };
      return passes(fit(b.finish(), scan, [looked], [], level)[0]);
    };
    expect([at('cable', 10), at('cable', 10.5), at('cable', 9.5)]).toEqual([true, false, false]);
    expect([at('cable', 10, 5.2), at('cable', 10, 5.35)]).toEqual([true, false]);
    expect([at('chord', 10), at('chord', 10.6), at('chord', 9.4)]).toEqual([true, false, false]);
  });

  it('one span of a cable aside is found, though the rest is in its place', () => {
    const next = noise(5);
    const cable: number[] = [];
    for (let i = 0; i < 2000; i++) {
      // the half of it that a scan from above shows
      const turn = (Math.PI / 2) * (1 + next());
      cable.push(40 + 40 * next(), 5 + 0.5 * Math.cos(turn), 10 + 0.5 * Math.sin(turn));
    }
    const aside = (off: number) => {
      const b = new BridgeBuilder();
      b.part('box', 'cable').tube(
        [
          [0, 5, 10],
          [39, 5, 10],
          [41, 5 + off, 10],
          [80, 5 + off, 10]
        ],
        0.5
      );
      const spans = [[0, 39] as Pair, [41, 80] as Pair].map((u) => ({
        ...check('box', u),
        leastSeen: 0.5
      }));
      return fit(b.finish(), Float32Array.from(cable), spans, [], level).map(passes);
    };
    expect(aside(0)).toEqual([true, true]);
    expect(aside(0.4)).toEqual([true, false]);
  });

  it('what lies inside another part is not looked for', () => {
    const b = new BridgeBuilder();
    b.part('box', 'solid').box(SIDE, SIDE, SIDE);
    // half of it buried in the box, the rest far from any point
    b.part('beam', 'solid').box([5, 35], [9, 11], [9, 11]);
    const beam = { ...check('beam', [0, 40]) };
    const [result] = fit(b.finish(), points, [beam], [], level);
    // 15 m of the beam stands out of the box; its sides and top are 6 m round, by cells of a metre
    expect(result.cells[1]).toBeGreaterThan(80);
    expect(result.cells[1]).toBeLessThan(110);
  });
});

/** The four ropes of a group, from its middle. */
const FOUR: readonly Pair[] = [
  [-0.27, -0.46],
  [-0.27, 0.46],
  [0.27, -0.46],
  [0.27, 0.46]
];
/** The middles of three groups, 9 m apart. */
const GROUPS: readonly Pair[] = [2.5, 11.5, 20.5].map((u): Pair => [u, 10.05]);

/** Points every 0.2 m up each rope, up to 0.03 m off its middle. */
function ropePoints(ropes = FOUR, groups = GROUPS): Float32Array {
  const next = noise(11);
  const cloud: number[] = [];
  for (const [u, v] of groups)
    for (const [du, dv] of ropes)
      for (let z = 0.1; z < 20; z += 0.2)
        cloud.push(u + du + 0.03 * next(), v + dv + 0.03 * next(), z);
  return Float32Array.from(cloud);
}

/** A bar a group, `off` from the middle, against ropes; without `standsFor` as it is itself. */
function ropesHeld({ off = [0, 0] as Pair, scan = ropePoints(), standsFor = true }) {
  const b = new BridgeBuilder();
  b.part('ropes', 'solid');
  for (const [u, v] of GROUPS) {
    const about = (middle: number): Pair => [middle - 0.03, middle + 0.03];
    b.box(about(u + off[0]), about(v + off[1]), [0, 20]);
  }
  const held: PartCheck = {
    name: 'ropes',
    parts: ['ropes'],
    limitM: 0.5,
    leastSeen: 0.98,
    boxes: GROUPS.map(([u]) => ({ u: [u - 1.5, u + 1.5], v: [8.5, 11.8], z: [0, 20] })),
    ...(standsFor && { standsFor: FOUR })
  };
  return fit(b.finish(), scan, [held], [], level)[0];
}

describe('a bar that stands for a group of ropes', () => {
  it('passes in the middle of the four, and only as what it stands for', () => {
    const four = ropesHeld({});
    expect(four).toMatchObject({ toModel: 1, toPoints: 1, seen: 1 });
    expect(passes(four)).toBe(true);
    const alone = ropesHeld({ standsFor: false });
    expect(alone.toModel).toBeLessThan(0.95);
    expect(passes(alone)).toBe(false);
  });

  it.each<[string, Pair]>([
    ['along', [0.6, 0]],
    ['back along', [-0.6, 0]],
    ['across', [0, 0.6]],
    ['back across', [0, -0.6]]
  ])('misses when it is 0.6 m off %s', (_, off) => {
    const moved = ropesHeld({ off });
    // the points tell it: a rope beside another is near one of the four again
    expect(moved.toModel).toBeLessThan(0.7);
    expect(passes(moved)).toBe(false);
  });

  it('misses where the scan has no ropes, or half of them', () => {
    // a group that is not there is not seen, as with any part
    const gone = ropesHeld({ scan: ropePoints(FOUR, GROUPS.slice(1)) });
    expect(gone.seen).toBeLessThan(0.7);
    expect(passes(gone)).toBe(false);
    const row = ropesHeld({ scan: ropePoints(FOUR.filter(([, dv]) => dv > 0)) });
    expect(passes(row)).toBe(false);
  });

  it('misses where the model has no bar', () => {
    const more = ropesHeld({ scan: ropePoints(FOUR, [...GROUPS, [3.6, 10.05]]) });
    expect(more.toModel).toBeLessThan(0.95);
  });

  it('leaves the other checks as they are', () => {
    const mesh = built({ name: 'box' });
    const [box, held] = fit(
      mesh,
      points,
      [check('box'), { ...check('box'), name: 'held', standsFor: [[0, 0]] }],
      [],
      level
    );
    expect(held).toEqual({ ...box, name: 'held' });
    expect(box).toEqual(only(mesh));
  });
});

it('a box that is to hold a piece of its part, and holds none, is told', () => {
  const boxes = [
    { u: [-2, 22] as Pair, v: [-2, 22] as Pair, z: [-2, 22] as Pair },
    { u: [30, 34] as Pair, v: [0, 2] as Pair, z: [4, 6] as Pair }
  ];
  const told = (everyBox: boolean) =>
    strays(built({ name: 'box' }), [{ ...check('box'), boxes, everyBox }], [], [], level);
  expect(told(false)).toEqual([]);
  expect(told(true)).toEqual([{ part: 'box', places: 0, at: [32, 1, 5] }]);
});

const TABLES = {
  'golden-gate': {
    ...goldenGateSizes,
    unseen: ['south tower bracing', 'north tower bracing', 'third south leg'],
    offOnPurpose: []
  },
  // the walls at W4 are sizes of the scan, and stand off it in one number
  'bay-bridge-west': {
    ...bayBridgeSizes,
    unseen: ['W6 lower bracing'],
    offOnPurpose: ['w4Walls']
  }
};

describe.each(['golden-gate', 'bay-bridge-west'] as const)('the checks of %s', (name) => {
  const { mesh, roadZ, checks, masks, unlooked, builtOff, notChecked } = BRIDGES[name];
  const { guesses, SIZES, unseen, offOnPurpose } = TABLES[name];

  it('every guess is named as not checked', () => {
    for (const guess of [...guesses(), ...unseen]) expect(Object.keys(notChecked)).toContain(guess);
  });

  it('every size fitted to the drawn map is named', () => {
    const groups: Readonly<Record<string, Sized>> = SIZES;
    const fits = Object.keys(groups).filter((group) => groups[group].source === 'fit');
    expect(Object.keys(builtOff).sort()).toEqual([...fits, ...offOnPurpose].sort());
    expect(Object.keys(groups)).toEqual(expect.arrayContaining(offOnPurpose));
  });

  it('every part is checked or named as not', () => {
    const checked = new Set(checks.flatMap((c) => c.parts));
    const names = mesh().parts.map((p) => p.name);
    expect(names.filter((part) => !checked.has(part) && !(part in notChecked))).toEqual([]);
    expect([...checked].filter((part) => !names.includes(part))).toEqual([]);
  });

  it('every checked part stays in the boxes of its checks and those named beside them', () => {
    expect(strays(mesh(), checks, masks, unlooked, roadZ)).toEqual([]);
  });

  it('no limit is wider than the plan has it, and each check has what it saw', () => {
    for (const { name: check, limitM, leastSeen } of checks) {
      expect([0.3, 0.5], check).toContain(limitM);
      expect(leastSeen, check).toBeGreaterThan(0);
    }
  });
});

describe("the Bay Bridge's ropes", () => {
  const { mesh, checks, masks, unlooked, roadZ } = BRIDGES['bay-bridge-west'];
  const ropes = checks.filter(({ name }) => name.endsWith('ropes'));

  /** The strays of the ropes with the groups near u moved by `along`, or left out. */
  function told(near: number, along: number | null) {
    const whole = mesh();
    const [positions, indices] = [whole.positions.slice(), whole.indices.slice()];
    const moved = new Set<number>();
    for (const { from, count } of whole.parts.filter(({ kind }) => kind === 'rope'))
      for (let i = from; i < from + count; i++) {
        const corner = whole.indices[i];
        if (Math.abs(whole.positions[corner * 3] - near) > 1) continue;
        if (along === null) indices[i] = whole.indices[from];
        else if (!moved.has(corner)) positions[corner * 3] += along;
        moved.add(corner);
      }
    expect(moved.size).toBeGreaterThan(0);
    return strays({ ...whole, positions, indices }, ropes, masks, unlooked, roadZ);
  }
  const BOTH = ['north-west ropes', 'south-east ropes'];

  // half a panel is 4.6 m, a whole one 9.2: there the next group stands
  it.each([0.5, 3, 4.6, 9.2, -3])('a group %s m along from its place is told', (along) => {
    expect([...new Set(told(-998.4, along).map(({ part }) => part))].sort()).toEqual(BOTH);
  });

  it('a group left out is told', () => {
    expect(told(-998.4, null)).toEqual(
      BOTH.map((part) => expect.objectContaining({ part, places: 0 }))
    );
  });

  it('a short group moved is told, though no check looks at it', () => {
    expect(told(-814.4, 3).map(({ part }) => part)).toEqual(BOTH);
  });
});
