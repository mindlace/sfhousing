// Items of a version 3 shape file that stand on a wall, against the same solids by hand.
import { describe, expect, it } from 'vitest';
import {
  formatShapeFile,
  parseShapeFile,
  shapeProblems,
  type Point2,
  type ShapeFile,
  type ShapeSolid
} from '../lib/towers/shape';

/** A file as its text has it. */
const written = (shape: object) => ({
  format: 'sfh-shape/3',
  bid: 'a',
  lots: ['0001'],
  sources: ['LiDAR'],
  guesses: [],
  frame: { crs: 'EPSG:7131', origin: [52815.284, 28415.071], angle: 44.9 },
  pastFootprintM: 0,
  shape
});
const read = (shape: object): ShapeFile => parseShapeFile(JSON.stringify(written(shape)), 'x.json');
const problemsOf = (shape: object) => shapeProblems(written(shape));

const bare = ({ items: _items, label: _label, basis: _basis, ...rest }: ShapeSolid) => rest;
/** Each solid's numbers, by its name. */
const solidsOf = (shape: object) =>
  Object.fromEntries(
    read(shape).shape.solids.map((solid) => {
      const { name, ...numbers } = bare(solid);
      return [name, 'box' in numbers ? numbers.box : 'levels' in numbers ? numbers.levels : null];
    })
  );
/** What the items come to, less the body they stand on. */
const besides = (body: object, items: object[], floors?: object) => {
  const { body: _body, ...rest } = solidsOf({
    ...(floors && { floors }),
    solids: [{ name: 'body', ...body }, ...items]
  });
  return rest;
};

const BOX = { box: [0, 0, 0, 10, 6, 9] };
/** An L as seen from outside, 2 m wide and tall at its left end, on a south wall at y 0. */
const TALL = { name: 'tall', box: [0, -1, 0, 0.5, 0, 3] };
const FOOT = { name: 'foot', box: [0.5, -1, 0, 2, 0, 1] };
const sign = (on: object, over: object = {}) => ({ name: 'L', group: [TALL, FOOT], on, ...over });
const SLAB = { name: 'slab', box: [0, -1, 0, 2, 0, 0.5] };

describe('an item on a wall', () => {
  // the wall, then the tall end and the foot, 1 m along it and 2 m up
  const WALLS: [corner: number, tall: number[], foot: number[]][] = [
    [0, [1, -1, 2, 1.5, 0, 5], [1.5, -1, 2, 3, 0, 3]],
    [1, [10, 1, 2, 11, 1.5, 5], [10, 1.5, 2, 11, 3, 3]],
    [2, [8.5, 6, 2, 9, 7, 5], [7, 6, 2, 8.5, 7, 3]],
    [3, [-1, 4.5, 2, 0, 5, 5], [-1, 3, 2, 0, 4.5, 3]]
  ];
  it.each(WALLS)('stands outside wall %i of a box, the right way round', (corner, tall, foot) => {
    const on = { of: 'body', corner, along: 1, z: 2 };
    expect(besides(BOX, [sign(on)])).toEqual({ 'L / tall': tall, 'L / foot': foot });
  });

  it('stands at the corner and at z 0 when it says no more', () => {
    expect(besides(BOX, [{ ...SLAB, on: { of: 'body', corner: 1 } }])).toEqual({
      slab: [10, 0, 0, 11, 2, 0.5]
    });
  });

  it('stands on a line with outside on its right', () => {
    const lines: [line: Point2[], slab: number[]][] = [
      [[[2, 3], [9, 3]], [3, 2, 4, 5, 3, 4.5]], // prettier-ignore
      [[[2, 3], [2, 9]], [2, 4, 4, 3, 6, 4.5]], // prettier-ignore
      [[[9, 3], [2, 3]], [6, 3, 4, 8, 4, 4.5]], // prettier-ignore
      [[[2, 9], [2, 3]], [1, 6, 4, 2, 8, 4.5]] // prettier-ignore
    ];
    for (const [line, slab] of lines)
      expect(solidsOf({ solids: [{ ...SLAB, on: { line, along: 1, z: 4 } }] })).toEqual({ slab });
    // a wall 3 to 4, 5 m of it along
    const slant = { line: [[1, 1], ['1 + 3', 5]], along: '2 + 3', z: 0 }; // prettier-ignore
    expect(solidsOf({ solids: [{ ...SLAB, on: slant }] })).toEqual({
      slab: [
        { z: 0, outline: [[4.8, 4.4], [6, 6], [5.2, 6.6], [4, 5]] }, // prettier-ignore
        { z: 0.5 }
      ]
    });
  });

  it('follows a body that was moved and turned', () => {
    const at = { of: 'body', corner: 0, along: 1, z: 5 };
    const moved = { ...BOX, move: { by: [1, 2, 3], turn: 90 } };
    // the wall at y 0 is now at x 1 and faces east
    expect(besides(moved, [{ ...SLAB, on: at }])).toEqual({ slab: [1, 3, 5, 2, 5, 5.5] });
    const rect = { levels: [{ z: 0, rect: [0, 0, 10, 6] }, { z: 9 }] };
    expect(besides({ ...rect, move: moved.move }, [{ ...SLAB, on: at }])).toEqual({
      slab: [1, 3, 5, 2, 5, 5.5]
    });
    expect(besides({ ...BOX, move: { by: [1, 2, 3] } }, [{ ...SLAB, on: at }])).toEqual({
      slab: [2, 1, 5, 4, 2, 5.5]
    });
    // by any angle: as if the two were turned as one
    const move = { by: [1, 2, 0], turn: 30 };
    const [levels] = Object.values(besides({ ...BOX, move }, [{ ...SLAB, on: at }]));
    const pair = {
      name: 'all',
      group: [
        { name: 'body', ...BOX },
        { ...SLAB, on: at }
      ],
      move
    };
    const asOne = solidsOf({ solids: [pair] })['all / slab'];
    const cornersOf = (made: typeof asOne) =>
      (made as { outline?: Point2[] }[]).flatMap(({ outline = [] }) => outline.flat());
    expect(cornersOf(asOne)).toHaveLength(8);
    cornersOf(levels).forEach((v, i) => expect(v).toBeCloseTo(cornersOf(asOne)[i], 5));
  });

  it('stands on a body that is cut, and on one that stands on another', () => {
    const cut = [{ name: 'door', box: [-0.1, -0.1, -0.1, 4, 1, 2] }];
    const wing = {
      name: 'wing',
      box: [0, -4, 0, 3, 0, 5],
      on: { of: 'body', corner: 1, along: 1 }
    };
    // the wing's wall 1 faces along the body's wall, away from its start
    const slab = { ...SLAB, on: { of: 'wing', corner: 1, along: 1 } };
    const all = { wing: [10, 1, 0, 14, 4, 5], slab: [11, 4, 0, 13, 5, 0.5] };
    expect(besides({ ...BOX, cut }, [wing, slab])).toEqual(all);
    // in whatever order they are written
    expect(besides(BOX, [slab, wing])).toEqual(all);
  });

  it('stands upright on a sloping wall, where the wall is at z', () => {
    const levels = [
      { z: 0, rect: [0, 0, 10, 6] },
      { z: 4, rect: [1, 1, 9, 5] }
    ];
    expect(
      besides({ levels }, [{ ...SLAB, on: { of: 'body', corner: 0, along: 1, z: 2 } }])
    ).toEqual({ slab: [1.5, -0.5, 2, 3.5, 0.5, 2.5] });
  });

  it('takes the wall that goes up from a setback, and the one that ends at the very top', () => {
    const levels = [
      { z: 0, rect: [0, 0, 10, 6] },
      { z: 5 },
      { z: 5, outline: [[2, 2], [8, 2], [8, 5]] }, // prettier-ignore
      { z: 9 }
    ];
    const at = (z: number, corner = 0) =>
      besides({ levels }, [{ ...SLAB, on: { of: 'body', corner, z } }]).slab;
    expect(at(4.9)).toEqual([0, -1, 4.9, 2, 0, 5.4]);
    expect(at(5)).toEqual([2, 1, 5, 4, 2, 5.5]);
    expect(at(9)).toEqual([2, 1, 9, 4, 2, 9.5]);
    // the outline below has a corner 3, and the one above has none
    expect(at(4.9, 3)).toEqual([-1, 4, 4.9, 0, 6, 5.4]);
    const on = { of: 'body', corner: 3, z: 5 };
    expect(
      problemsOf({
        solids: [
          { name: 'body', levels },
          { ...SLAB, on }
        ]
      })
    ).toEqual(['shape, slab: "body" has no corner 3: its outline at z 5 has corners 0 to 2']);
  });

  it('puts balconies by floor on a podium, a tower and a setback, each on its own floor’s wall', () => {
    const levels = [
      { z: 0, rect: [0, 0, 20, 20] },
      { z: 'f2' },
      { z: 'f2', rect: [2, 2, 18, 18] },
      { z: 'f4' },
      { z: 'f4', rect: [5, 5, 15, 15] },
      { z: 'top' }
    ];
    const balcony = {
      name: 'balcony',
      box: [0, -1, 0, 2, 0, 'storey - 1'],
      on: { of: 'body', corner: 0, along: 1, z: 0.5 },
      repeat: { floors: [1, 'last'] }
    };
    expect(besides({ levels }, [balcony], { z: [0, 4, 7, 10, 15] })).toEqual({
      'balcony 1': [1, -1, 0.5, 3, 0, 3.5],
      'balcony 2': [3, 1, 4.5, 5, 2, 6.5],
      'balcony 3': [3, 1, 7.5, 5, 2, 9.5],
      'balcony 4': [6, 4, 10.5, 8, 5, 14.5]
    });
    const line = { line: [[0, 0], [9, 0]], along: 'storey' }; // prettier-ignore
    expect(solidsOf({ floors: { z: [0, 4, 7] }, solids: [{ ...balcony, on: line }] })).toEqual({
      'balcony 1': [4, -1, 0, 6, 0, 3],
      'balcony 2': [3, -1, 4, 5, 0, 6]
    });
  });

  it('mirrors and repeats after it stands', () => {
    const on = { of: 'body', corner: 1, along: 1 };
    const item = { ...SLAB, on, mirror: { x: 5 }, repeat: { z: [0, 3] } };
    expect(besides(BOX, [item])).toEqual({
      'slab 1': [10, 1, 0, 11, 3, 0.5],
      'slab 2': [-1, 1, 0, 0, 3, 0.5],
      'slab 3': [10, 1, 3, 11, 3, 3.5],
      'slab 4': [-1, 1, 3, 0, 3, 3.5]
    });
    const floors = { z: [0, 3, 7] };
    const byFloor = { ...item, repeat: { floors: [2, 2] } };
    expect(besides(BOX, [byFloor], floors)).toEqual({
      'slab 1': [10, 1, 3, 11, 3, 3.5],
      'slab 2': [-1, 1, 3, 0, 3, 3.5]
    });
  });

  it('takes its cuts with it, and a cutter may stand too', () => {
    const door = { name: 'door', box: [0.5, -1.1, -0.1, 1, 0.1, 0.6] };
    const { shape } = read({
      solids: [
        { name: 'body', ...BOX, cut: [{ ...SLAB, on: { line: [[4, 1], [6, 1]] } }] }, // prettier-ignore
        { ...SLAB, on: { of: 'body', corner: 1, along: 1 }, cut: [door] }
      ]
    });
    expect(shape.cuts?.map(({ name, away }) => [name, away.solids.map(bare)])).toEqual([
      ['body / slab', [{ name: 'body / slab', box: [4, 0, 0, 6, 1, 0.5] }]],
      ['slab / door', [{ name: 'slab / door', box: [9.9, 1.5, -0.1, 11.1, 2, 0.6] }]]
    ]);
  });

  it('finds the body in its own list, whatever another list has', () => {
    const inner = { name: 'body', box: [0, 0, 0, 2, 2, 2] };
    const bay = { name: 'bay', group: [inner, { ...SLAB, on: { of: 'body', corner: 0, z: 1 } }] };
    expect(besides(BOX, [{ ...bay, on: { of: 'body', corner: 1, along: 1 } }])).toEqual({
      'bay / body': [8, 1, 0, 10, 3, 2],
      'bay / slab': [10, 1, 1, 11, 3, 1.5]
    });
  });

  it('is written back as it was described', () => {
    const solids = [
      { name: 'body', ...BOX },
      sign({ of: 'body', corner: 2, along: '1 + 1', z: 3 })
    ];
    const text = formatShapeFile(read({ solids }));
    expect(JSON.parse(text).shape).toEqual({ solids });
    expect(formatShapeFile(parseShapeFile(text, 'x.json'))).toBe(text);
  });
});

describe('the spec’s apartment house', () => {
  const house = (count: number) => ({
    floors: { from: 0, ground: 4.2, height: 3.1, count, basis: 'photo' },
    solids: [
      { name: 'body', levels: [{ z: 0, rect: [0, 0, 15, 22] }, { z: 'top' }] },
      { name: 'parapet', rim: { rect: [0, 0, 15, 22], z: ['top - 0.1', 'top + 1'], in: 0.3 } },
      {
        name: 'street bay',
        label: 'bay',
        group: [
          {
            name: 'body',
            levels: [
              { z: 0, outline: [[0, 0.1], [0, 0], [0.6, -0.9], [2.4, -0.9], [3, 0], [3, 0.1]] }, // prettier-ignore
              { z: 'top - f2' }
            ]
          },
          { name: 'cornice', box: [0.5, -1.1, 'top - f2 - 0.3', 2.5, 0, 'top - f2'] }
        ],
        on: { of: 'body', corner: 0, along: 1.5, z: 'f2' },
        mirror: { x: 7.5 }
      }
    ]
  });
  const to = (v: number) => Math.round(v * 1e6) / 1e6;
  /** Its solids by hand, with the roof at `top`. */
  const byHand = (top: number) => ({
    body: [{ z: 0, rect: [0, 0, 15, 22] }, { z: top }],
    parapet: [
      {
        z: to(top - 0.1),
        outline: [[0, 0], [15, 0], [15, 22], [0, 22]], // prettier-ignore
        holes: [[[0.3, 0.3], [14.7, 0.3], [14.7, 21.7], [0.3, 21.7]]] // prettier-ignore
      },
      { z: to(top + 1) }
    ],
    'street bay 1 / body': [
      { z: 4.2, outline: [[1.5, 0.1], [1.5, 0], [2.1, -0.9], [3.9, -0.9], [4.5, 0], [4.5, 0.1]] }, // prettier-ignore
      { z: top }
    ],
    'street bay 1 / cornice': [2, -1.1, to(top - 0.3), 4, 0, top],
    'street bay 2 / body': [
      {
        z: 4.2,
        outline: [[10.5, 0.1], [10.5, 0], [11.1, -0.9], [12.9, -0.9], [13.5, 0], [13.5, 0.1]] // prettier-ignore
      },
      { z: top }
    ],
    'street bay 2 / cornice': [11, -1.1, to(top - 0.3), 13, 0, top]
  });

  it('is written out as two bays of two solids, the body and the parapet', () => {
    expect(solidsOf(house(5))).toEqual(byHand(16.6));
  });

  it('gains a floor in all of it when count goes from 5 to 6', () => {
    expect(solidsOf(house(6))).toEqual(byHand(19.7));
  });
});

/** A body and an item with this `on`, in a building of ten floors with a body of six. */
const onBody = (on: object, item: object = {}, body: object = {}) => ({
  floors: { from: 0, ground: 4, height: 3, count: 10 },
  solids: [
    { name: 'body', box: [0, 0, 0, 10, 6, 'f7 - 1'], ...body },
    { ...SLAB, on: { of: 'body', corner: 0, ...on }, ...item }
  ]
});
const beside = (kind: object) => ({
  solids: [
    { name: 'body', ...kind },
    { ...SLAB, on: { of: 'body', corner: 0 } }
  ]
});
const NOT_ONE = 'and an item can stand only on one that is neither mirrored nor repeated';
const NO_WALLS = 'and an item can stand only on a box or on levels';
const BAD: [string, object, string][] = [
  ['no such solid', onBody({ of: 'tower' }), 'shape, slab: no "tower" in its list to stand on'],
  [
    'a solid of another list',
    { solids: [{ name: 'body', ...BOX }, { name: 'bay', group: [{ ...SLAB, on: { of: 'body', corner: 0 } }] }] }, // prettier-ignore
    'shape, bay / slab: no "body" in its list to stand on'
  ],
  [
    'a name that is twice in the list',
    { solids: [...beside(BOX).solids, { name: 'body', ...BOX }] },
    'shape, slab: "body" is 2 times in its list'
  ],
  [
    'on a bar',
    beside({ bar: { from: [0, 0, 0], to: [0, 0, 9], width: 1 } }),
    `shape, slab: "body" is a bar, ${NO_WALLS}`
  ],
  ['on a group', beside({ group: [TALL] }), `shape, slab: "body" is a group, ${NO_WALLS}`],
  [
    'on a rim',
    beside({ rim: { rect: [0, 0, 9, 9], z: [0, 1], in: 0.3 } }),
    `shape, slab: "body" is a rim, ${NO_WALLS}`
  ],
  [
    'on a repeated body',
    beside({ ...BOX, repeat: { x: [0, 20] } }),
    `shape, slab: "body" is repeated, ${NOT_ONE}`
  ],
  [
    'on a mirrored body',
    beside({ ...BOX, mirror: { x: 20 } }),
    `shape, slab: "body" is mirrored, ${NOT_ONE}`
  ],
  [
    'corner 4 of a box',
    onBody({ corner: 4 }),
    'shape, slab: "body" has no corner 4: its outline at z 0 has corners 0 to 3'
  ],
  ['over its top', onBody({ z: 30 }), 'shape, slab: "body" goes from z 0 to 18, and not to z 30'],
  ['under its foot', onBody({ z: -1 }), 'shape, slab: "body" goes from z 0 to 18, and not to z -1'],
  [
    'over its top on a floor',
    onBody({}, { repeat: { floors: [2, 'last'] } }),
    // the first that is wrong alone
    'shape, slab 6: on floor 7: "body" goes from z 0 to 18, and not to z 19'
  ],
  [
    'a bad sum',
    onBody({ along: 'f99' }),
    'shape, slab: the sum "f99": no name "f99": the names are f1 to f10, top, last'
  ],
  [
    'on a line of no length',
    { solids: [{ ...SLAB, on: { line: [[1, 1], [1, 1]] } }] }, // prettier-ignore
    'shape, slab: the wall it stands on has no length'
  ],
  ['on itself', onBody({ of: 'slab' }), 'shape, slab: stands on itself'],
  ['with a move', onBody({}, { move: { turn: 9 } }), 'shape, slab: both on and move: put it in a group for one of them'], // prettier-ignore
  ['an on that is none', beside(BOX) && { solids: [{ ...SLAB, on: 'body' }] }, 'shape, slab: the on is not an object'], // prettier-ignore
  ['neither of nor line', { solids: [{ ...SLAB, on: { z: 1 } }] }, 'shape, slab: the on needs of or line, one of them'], // prettier-ignore
  ['both of and line', onBody({ line: [[0, 0], [1, 0]] }), 'shape, slab: the on needs of or line, one of them'], // prettier-ignore
  ['no corner', onBody({ corner: undefined }), 'shape, slab: the corner is not a whole number of 0 or more'], // prettier-ignore
  ['a corner that is a sum', onBody({ corner: '1' }), 'shape, slab: the corner is not a whole number of 0 or more'], // prettier-ignore
  ['an of that is no name', onBody({ of: 7 }), 'shape, slab: the of is not a name'],
  ['a line of one point', { solids: [{ ...SLAB, on: { line: [[0, 0]] } }] }, 'shape, slab: the line is not two points'], // prettier-ignore
  ['an along that is no number', onBody({ along: [1] }), 'shape, slab: the along is not a number'],
  ['an unknown key', onBody({ side: 1 }), 'shape, slab: unknown key "side"']
];

describe('what is wrong with it', () => {
  it.each(BAD)('names the problem: %s', (_, shape, problem) => {
    expect(problemsOf(shape)).toEqual([problem]);
  });

  it('tells of a body that is wrong at the body, and once', () => {
    const wrong = onBody({}, {}, { box: [0, 0, 0, 10, 6, 'f77'] });
    expect(problemsOf(wrong)).toEqual([expect.stringMatching(/^shape, body: the sum "f77"/)]);
    const lost = onBody({}, {}, { on: { of: 'hill', corner: 0 } });
    expect(problemsOf(lost)).toEqual(['shape, body: no "hill" in its list to stand on']);
  });

  it('tells of bodies that stand on each other', () => {
    const on = (of: string) => ({ ...BOX, on: { of, corner: 0 } });
    const two = [{ name: 'a', ...on('b') }, { name: 'b', ...on('a') }]; // prettier-ignore
    const told = [
      expect.stringMatching(/^shape, [ab]: stands on "[ab]", which stands on it in turn$/)
    ];
    expect(problemsOf({ solids: two })).toEqual(told);
    // and one that stands on them tells nothing more
    expect(problemsOf({ solids: [{ ...SLAB, ...on('a'), name: 'c' }, ...two] })).toEqual(told);
  });

  it('follows thousands of bodies, each on the next', () => {
    const row = Array.from({ length: 4000 }, (_, i) => ({
      name: `b${i}`,
      box: [0, -1, 0, 1, 0, 1],
      ...(i < 3999 && { on: { of: `b${i + 1}`, corner: 0 } })
    }));
    const started = performance.now();
    expect(solidsOf({ solids: row }).b0).toEqual([0, -4000, 0, 1, -3999, 1]);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('is told of an item that is left out too, on every floor', () => {
    const none = { repeat: { x: { step: 1, count: 0 } } };
    expect(problemsOf(onBody({ corner: 4 }, none))).toEqual([
      'shape, slab: "body" has no corner 4: its outline at z 0 has corners 0 to 3'
    ]);
    const { floors, solids } = onBody({}, { repeat: { floors: [2, 'last'] } });
    const wing = { name: 'wing', group: solids, ...none };
    expect(problemsOf({ floors, solids: [wing, { name: 'x', ...BOX }] })).toEqual([
      'shape, wing / slab: on floor 7: "body" goes from z 0 to 18, and not to z 19'
    ]);
  });
});
