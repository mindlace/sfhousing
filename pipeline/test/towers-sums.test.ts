// Sums in place of numbers, floors, and a repeat by floor, in a version 3 shape file.
import { describe, expect, it } from 'vitest';
import { floorHeights, MOST_FLOORS, MOST_SUM, sumOf, type Names } from '../lib/towers/items/sums';
import {
  formatShapeFile,
  parseShapeFile,
  shapeProblems,
  type ShapeFile,
  type ShapeSolid
} from '../lib/towers/shape';

/** A file as its text has it. */
const written = (shape: object, format = 'sfh-shape/3') => ({
  format,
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

const bare = (solid: ShapeSolid) => {
  const { items: _items, label: _label, basis: _basis, ...rest } = solid;
  return rest;
};
/** The solids by name and numbers. */
const solidsOf = (shape: object) => read(shape).shape.solids.map(bare);
const boxesOf = (shape: object) =>
  Object.fromEntries(
    solidsOf(shape).map((solid) => [solid.name, 'box' in solid ? solid.box : null])
  );

/** Five floors: f1 0, f2 4.2, then 3.1 apart. */
const EVEN = { from: 0, ground: 4.2, height: 3.1, count: 5 };
const NAMES: Names = { floors: [0, 4.2, 7.3, 10.4, 13.5, 16.6], storey: 3.1 };

describe('a sum', () => {
  it.each([
    ['top - 0.1', 16.5],
    ['2 * (f2 + 1) / 4', 2.6],
    ['-storey + 4', 0.9],
    ['last', 5],
    [' f1+f5 ', 13.5],
    ['2 - 3 - 4', -5],
    ['8 / 4 / 2', 1],
    ['1 + 2 * 3', 7],
    ['--2', 2],
    ['1.5e1 + .5', 15.5]
  ])('works out %s', (text, value) => {
    expect(sumOf(text, NAMES)).toBe(value);
  });

  it('rounds to a millionth, never to a negative zero', () => {
    expect(sumOf('1 / 3', {})).toBe(0.333333);
    expect(sumOf('-0', {})).toBe(0);
  });

  it.each([
    ['', /ends where a number is expected/],
    ['1 +', /ends where a number is expected/],
    ['2 3', /cannot be read at "3"/],
    ['(1', /a bracket is not closed/],
    ['1)', /cannot be read at "\)"/],
    ['+1', /cannot be read at "\+"/],
    ['2 ^ 3', /cannot be read at "\^"/],
    ['1 / 0', /divides by zero/],
    ['1 / (2 - 2)', /divides by zero/],
    ['1e999', /comes to no finite number/],
    ['1e300 * 1e300', /comes to no finite number/],
    ['f9', /no name "f9": the names are f1 to f5, top, last, storey$/],
    ['Top', /no name "Top": the names are f1 to f5, top, last/],
    ['f0', /no name "f0"/]
  ])('says what is wrong with %s', (text, message) => {
    expect(() => sumOf(text, NAMES)).toThrow(message);
  });

  it('says which names there are when some are not', () => {
    expect(() => sumOf('storey', { floors: NAMES.floors })).toThrow(
      /storey is only for a repeat by floor/
    );
    expect(() => sumOf('f9', { floors: NAMES.floors })).toThrow(/f1 to f5, top, last$/);
    expect(() => sumOf('f2', { floors: [0, 3] })).toThrow(/the names are f1, top, last$/);
    expect(() => sumOf('top', {})).toThrow(/no name "top": there are no floors here/);
  });

  it('refuses one that is too long before it reads it, and takes one that is not', () => {
    expect(() => sumOf('('.repeat(10_000), {})).toThrow(
      `a sum of 10000 characters, ${MOST_SUM} at most`
    );
    expect(sumOf(`${'('.repeat(99)}1${')'.repeat(99)}`, {})).toBe(1);
    expect(sumOf(`${'-'.repeat(199)}1`, {})).toBe(-1);
  });
});

describe('floors', () => {
  it('are even: the ground one, then as many of one height', () => {
    expect(floorHeights(EVEN, {})).toEqual(NAMES.floors);
    expect(floorHeights({ from: 2, ground: 4, height: 3, count: 1 }, {})).toEqual([2, 6]);
  });

  it('takes a list of heights', () => {
    const floors = floorHeights({ z: [0, 4.2, 7.3, 10.4] }, {});
    expect(sumOf('last', { floors })).toBe(3);
    expect(sumOf('f3', { floors })).toBe(7.3);
    expect(sumOf('top', { floors })).toBe(10.4);
  });
});

describe('sums in a file', () => {
  it('may stand wherever metres, degrees or copies do', () => {
    const floors = { z: [0, 4, 7] };
    const outline = [[0, 0], ['f2', 0], [0, 'f2']]; // prettier-ignore
    const solids = [
      {
        name: 'wedge',
        levels: [
          { z: 'f1', outline, holes: [[['1', 1], [2, '1'], [1, 2]]] }, // prettier-ignore
          { z: 'top' }
        ]
      },
      { name: 'block', levels: [{ z: 0, rect: [0, 0, 'f2', 'last'] }, { z: 'top' }] },
      { name: 'box', box: ['-1', 0, 'f2', 1, 'last * 2', 'top'] },
      { name: 'bar', bar: { from: [0, 0, 'f2'], to: [0, 'f2', 'top'], width: 'f2 / 10' } },
      {
        name: 'moved',
        box: [0, 0, 0, 2, 1, 1],
        move: { by: ['f2', 0, 'top'], turn: '45 * 4' },
        mirror: { x: 'f2 + 1' },
        repeat: { y: { step: 'f2', count: 'last' } }
      },
      { name: 'listed', box: [0, 0, 0, 1, 1, 1], repeat: { z: ['f1', 'f2'] } },
      {
        name: 'line',
        box: [0, 0, 0, 1, 1, 1],
        repeat: { step: ['f2', 0, 0], count: 'last' }
      }
    ];
    expect(solidsOf({ floors, solids })).toEqual(
      solidsOf({
        solids: [
          {
            name: 'wedge',
            levels: [
              {
                z: 0,
                outline: [[0, 0], [4, 0], [0, 4]], // prettier-ignore
                holes: [[[1, 1], [2, 1], [1, 2]]] // prettier-ignore
              },
              { z: 7 }
            ]
          },
          { name: 'block', levels: [{ z: 0, rect: [0, 0, 4, 2] }, { z: 7 }] },
          { name: 'box', box: [-1, 0, 4, 1, 4, 7] },
          { name: 'bar', bar: { from: [0, 0, 4], to: [0, 4, 7], width: 0.4 } },
          {
            name: 'moved',
            box: [0, 0, 0, 2, 1, 1],
            move: { by: [4, 0, 7], turn: 180 },
            mirror: { x: 5 },
            repeat: { y: { step: 4, count: 2 } }
          },
          { name: 'listed', box: [0, 0, 0, 1, 1, 1], repeat: { z: [0, 4] } },
          { name: 'line', box: [0, 0, 0, 1, 1, 1], repeat: { step: [4, 0, 0], count: 2 } }
        ]
      })
    );
  });

  it('rounds a sum to a millionth and leaves a plain number alone', () => {
    const box = [1 / 3, 0.1234567890123456, '1 / 3', 1.2345678901234567, '2 / 3', 1];
    expect(boxesOf({ solids: [{ name: 'a', box }] }).a).toEqual([
      box[0],
      box[1],
      0.333333,
      box[3],
      0.666667,
      1
    ]);
  });

  it('are not for the corners of a curved pair', () => {
    const levels = [{ z: 0, rect: [0, 0, 1, 1] }, { z: 1 }];
    const solids = [{ name: 'a', levels, curved: [['0', 1]] }];
    expect(problemsOf({ solids })[0]).toMatch(/shape, a: curved is neither/);
  });

  it('are of version 3 alone', () => {
    const solids = [{ name: 'a', box: [0, 0, 0, 1, 1, '2'] }];
    expect(shapeProblems(written({ solids }, 'sfh-shape/2'))).toEqual([
      'shape, a: the box is not six numbers'
    ]);
    const floors = written({ floors: EVEN, solids }, 'sfh-shape/2');
    expect(shapeProblems(floors)).toContain('shape: unknown key "floors"');
  });
});

describe('a repeat by floor', () => {
  const glass = {
    name: 'glass',
    box: [0, 0, 0, 1, 0.1, 'storey - 0.5'],
    repeat: { floors: [1, 'last'] }
  };

  it('repeats by floor, with the storey of each', () => {
    const floors = { z: [0, 4.2, 7.2, 12.2] };
    expect(boxesOf({ floors, solids: [glass] })).toEqual({
      'glass 1': [0, 0, 0, 1, 0.1, 3.7],
      'glass 2': [0, 0, 4.2, 1, 0.1, 6.7],
      'glass 3': [0, 0, 7.2, 1, 0.1, 11.7]
    });
    const some = { ...glass, repeat: { floors: ['last - 1', 2] } };
    expect(boxesOf({ floors, solids: [some] })).toEqual({ glass: [0, 0, 4.2, 1, 0.1, 6.7] });
  });

  it('works out all that is in the item floor by floor, its counts and images too', () => {
    const floors = { z: [0, 3, 7] };
    const post = {
      name: 'post',
      box: [0, 0, 0, 0.5, 0.5, 'storey'],
      repeat: { x: { step: 1, count: 'storey' } }
    };
    const solids = [
      {
        name: 'bay',
        group: [post],
        move: { by: [0, 'storey', 0] },
        mirror: { x: 10 },
        repeat: { floors: [1, 2] }
      }
    ];
    const boxes = boxesOf({ floors, solids });
    expect(Object.keys(boxes)).toHaveLength(2 * 3 + 2 * 4);
    expect(boxes['bay 1 / post 1']).toEqual([0, 3, 0, 0.5, 3.5, 3]);
    expect(boxes['bay 2 / post 1']).toEqual([19.5, 3, 0, 20, 3.5, 3]);
    expect(boxes['bay 3 / post 4']).toEqual([3, 4, 3, 3.5, 4.5, 7]);
    expect(boxes['bay 4 / post 1']).toEqual([19.5, 4, 3, 20, 4.5, 7]);
  });

  it('hands storey on to a group in it, whatever floors that has', () => {
    const inner = {
      name: 'in',
      floors: { z: ['0', 'storey'] },
      group: [{ name: 'a', box: [0, 0, 0, 1, 1, 'top + storey'] }]
    };
    const solids = [{ name: 'out', group: [inner], repeat: { floors: [1, 2] } }];
    expect(boxesOf({ floors: { z: [0, 3, 7] }, solids })).toEqual({
      'out 1 / in / a': [0, 0, 0, 1, 1, 6],
      'out 2 / in / a': [0, 0, 3, 1, 1, 11]
    });
  });

  it('works a group’s own floors out by the outer ones, and uses its own inside only', () => {
    const wing = {
      name: 'wing',
      // f2 4, then two floors of 3 above: f1 4, f2 7, top 10
      floors: { from: 'f2', ground: 3, height: 3, count: 'last - 1', basis: 'guess' },
      group: [{ name: 'body', box: [0, 0, 0, 1, 1, 'top'] }],
      move: { by: ['f2', 0, 0] },
      repeat: { z: ['0', 'top'] }
    };
    const after = { name: 'after', box: [0, 0, 0, 1, 1, 'top'] };
    expect(boxesOf({ floors: { z: [0, 4, 8, 12] }, solids: [wing, after] })).toEqual({
      'wing 1 / body': [4, 0, 0, 5, 1, 10],
      'wing 2 / body': [4, 0, 12, 5, 1, 22],
      after: [0, 0, 0, 1, 1, 12]
    });
    // its repeat by floor is over the outer floors; a group in it has its floors
    const stacked = {
      name: 'wing',
      floors: { z: [0, 2, 5] },
      group: [{ name: 'slab', box: [0, 0, 0, 1, 1, 'f2'], repeat: { floors: [2, 2] } }],
      repeat: { floors: [3, 3] }
    };
    expect(boxesOf({ floors: { z: [0, 4, 8, 12] }, solids: [stacked] })).toEqual({
      'wing / slab': [0, 0, 10, 1, 1, 12]
    });
  });

  const house = (count: number) => ({
    floors: { ...EVEN, count, basis: 'photo' },
    solids: [
      { name: 'body', levels: [{ z: 0, rect: [0, 0, 15, 22] }, { z: 'top' }] },
      { name: 'parapet', box: [0, 0, 'top - 0.1', 15, 0.3, 'top + 1'] },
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
        move: { by: [1.5, 0, 'f2'] },
        mirror: { x: 7.5 }
      }
    ]
  });

  it('adds a floor to the spec’s apartment house when count goes from 5 to 6', () => {
    const tops = (count: number) =>
      Object.fromEntries(
        solidsOf(house(count)).map((solid) => [
          solid.name,
          'levels' in solid
            ? solid.levels.map((level) => level.z)
            : 'box' in solid
              ? [solid.box[2], solid.box[5]]
              : null
        ])
      );
    const of = (top: number) => ({
      body: [0, top],
      parapet: [Math.round((top - 0.1) * 1e6) / 1e6, top + 1],
      'street bay 1 / body': [4.2, top],
      'street bay 1 / cornice': [Math.round((top - 0.3) * 1e6) / 1e6, top],
      'street bay 2 / body': [4.2, top],
      'street bay 2 / cornice': [Math.round((top - 0.3) * 1e6) / 1e6, top]
    });
    expect(tops(5)).toEqual(of(16.6));
    expect(tops(6)).toEqual(of(19.7));
  });

  it('writes the floors back as they were', () => {
    const shape = house(5);
    const file = read(shape);
    const text = formatShapeFile(file);
    expect(text).toContain('"floors": {"from":0,"ground":4.2,"height":3.1,"count":5,');
    expect(JSON.parse(text).shape).toEqual(shape);
    expect(formatShapeFile(parseShapeFile(text, 'x.json'))).toBe(text);
    const group = { name: 'wing', floors: { z: [0, 3] }, group: [shape.solids[0]] };
    const nested = formatShapeFile(read({ solids: [group] }));
    expect(JSON.parse(nested).shape).toEqual({ solids: [group] });
  });
});

const SLAB = { name: 'slab', box: [0, 0, 0, 1, 1, 1] };
const one = (over: object, floors: object | null = EVEN) => ({
  ...(floors && { floors }),
  solids: [{ name: 'bay', group: [{ ...SLAB, ...over }] }]
});
const BAD: [string, object, string][] = [
  [
    'a repeat by floor with no floors',
    one({ repeat: { floors: [1, 2] } }, null),
    'shape, bay / slab: there are no floors to repeat by'
  ],
  [
    'a repeat past the last',
    one({ repeat: { floors: [2, 6] } }),
    'shape, bay / slab: the repeat goes to floor 6, and the last is 5'
  ],
  [
    'a repeat from floor 0',
    one({ repeat: { floors: [0, 2] } }),
    'shape, bay / slab: the repeat goes from floor 0, and the first is 1'
  ],
  [
    'a repeat from 3 to 2',
    one({ repeat: { floors: [3, 2] } }),
    'shape, bay / slab: the repeat goes from floor 3 down to floor 2'
  ],
  [
    'half a floor',
    one({ repeat: { floors: [1, '5 / 2'] } }),
    'shape, bay / slab: the floor "5 / 2" comes to 2.5, not a whole number'
  ],
  [
    'half a floor as a number',
    one({ repeat: { floors: [1.5, 2] } }),
    'shape, bay / slab: the floor 1.5 is not a whole number'
  ],
  [
    'a repeat by floor with one floor',
    one({ repeat: { floors: [1] } }),
    'shape, bay / slab: the repeat by floor needs a first and a last floor'
  ],
  [
    'a repeat by floor and along an axis',
    one({ repeat: { floors: [1, 2], x: [0] } }),
    'shape, bay / slab: unknown key "x"'
  ],
  ['floors on a solid', one({ floors: EVEN }), 'shape, bay / slab: unknown key "floors"'],
  [
    'heights that do not rise',
    one({}, { z: [0, 4, 4] }),
    'shape, floors: the floors do not rise: top is 4, not above f2 at 4'
  ],
  [
    'a storey of no height',
    one({}, { from: 0, ground: 4, height: 0, count: 2 }),
    'shape, floors: the floors do not rise: top is 4, not above f2 at 4'
  ],
  [
    'no floor at all',
    one({}, { ...EVEN, count: 0 }),
    `shape, floors: the count 0 is not a whole number from 1 to ${MOST_FLOORS}`
  ],
  [
    'floors without end',
    one({}, { ...EVEN, count: 1e9 }),
    `shape, floors: the count 1000000000 is not a whole number from 1 to ${MOST_FLOORS}`
  ],
  [
    'floors of a sum that is no count',
    one({}, { ...EVEN, count: '5 / 2' }),
    `shape, floors: the count "5 / 2" comes to 2.5, not a whole number from 1 to ${MOST_FLOORS}`
  ],
  [
    'a list of one height',
    one({}, { z: [0] }),
    'shape, floors: z is not a list of two or more heights'
  ],
  [
    'floors with a height that is none',
    one({}, { from: 0, ground: 4, count: 2 }),
    'shape, floors: height is not a number'
  ],
  ['floors both ways', one({}, { z: [0, 3], count: 2 }), 'shape, floors: unknown key "count"'],
  ['floors that are none', one({}, [0, 3]), 'shape, floors: not an object'],
  [
    'floors resting on nothing there is',
    one({}, { z: [0, 3], basis: 'seen' }),
    'shape, floors: the basis "seen" is not one of measured, photo, drawing, guess, generated'
  ],
  [
    'floors that name themselves',
    one({}, { ...EVEN, ground: 'top' }),
    'shape, floors: the sum "top": no name "top": there are no floors here'
  ],
  [
    'storey outside a repeat by floor',
    one({ box: [0, 0, 0, 1, 1, 'storey'] }),
    'shape, bay / slab: the sum "storey": storey is only for a repeat by floor'
  ],
  [
    'storey in the repeat by floor itself',
    one({ repeat: { floors: [1, 'storey'] } }),
    'shape, bay / slab: the sum "storey": storey is only for a repeat by floor'
  ],
  [
    'a bad sum in a move',
    one({ move: { turn: '1 +' } }),
    'shape, bay / slab: the sum "1 +": ends where a number is expected'
  ],
  [
    'a bad sum in a solid',
    one({ box: [0, 0, 0, 1, 1, '1 / 0'] }),
    'shape, bay / slab: the sum "1 / 0": divides by zero'
  ],
  [
    'a count of 2.5',
    one({ repeat: { x: { step: 1, count: '2.5' } } }),
    'shape, bay / slab: the count "2.5" comes to 2.5, not a whole number of 0 or more'
  ],
  [
    'a count under 0 as a sum',
    one({ repeat: { step: [1, 0, 0], count: 'last - 9' } }),
    'shape, bay / slab: the count "last - 9" comes to -4, not a whole number of 0 or more'
  ]
];

describe('the problems', () => {
  it.each(BAD)('names the problem: %s', (_, shape, message) => {
    expect(problemsOf(shape)).toEqual([message]);
  });

  it('names a group’s floors by its path', () => {
    const solids = [{ name: 'wing', floors: { z: [3, 0] }, group: [SLAB] }];
    expect(problemsOf({ solids })).toEqual([
      'shape, wing, floors: the floors do not rise: top is 0, not above f1 at 3'
    ]);
  });

  it('tells each of two items of one path', () => {
    const [flat, bad] = [
      { ...SLAB, box: [0, 0, 0, 0, 1, 1] },
      { ...SLAB, box: [0, 0, 0, 1, 1, '1 / 0'] }
    ];
    expect(problemsOf({ solids: [flat, bad] })).toEqual([
      'shape, slab: the box has no size',
      'shape, slab: the sum "1 / 0": divides by zero'
    ]);
    const wing = (z: number[]) => ({ name: 'wing', floors: { z }, group: [SLAB] });
    expect(problemsOf({ solids: [wing([3, 0]), wing([4, 1])] })).toHaveLength(2);
  });

  it('names the copy of a floor, and tells it once', () => {
    const solids = [
      {
        name: 'balcony',
        group: [{ name: 'rail', box: [0, 0, 0, 1, 1, 'storey - 3.5'] }],
        repeat: { floors: [1, 4] }
      }
    ];
    expect(problemsOf({ floors: { z: [0, 4.2, 7.2, 10.2, 13] }, solids })).toEqual([
      'shape, balcony 2 / rail: the box has no size'
    ]);
    const sum = { name: 'a', box: [0, 0, 0, 1, 1, '1 / (storey - 3)'] };
    expect(
      problemsOf({
        floors: { z: [0, 4, 7, 10] },
        solids: [{ ...sum, repeat: { floors: [1, 3] } }]
      })
    ).toEqual(['shape, a 2: the sum "1 / (storey - 3)": divides by zero']);
  });

  it('is told of floors times copies before any mesh is made', () => {
    const floors = { z: Array.from({ length: MOST_FLOORS + 1 }, (_, i) => i) };
    const many = (count: number) => ({
      ...SLAB,
      repeat: { x: { step: 1, count } }
    });
    const bay = (item: object, name = 'bay') => ({
      name,
      group: [item],
      repeat: { floors: [1, 'last'] }
    });
    const started = performance.now();
    expect(problemsOf({ floors, solids: [bay(many(6))] })).toEqual([
      expect.stringMatching(/^shape, bay: comes to at least 50\d\d solids, 5000 at most$/)
    ]);
    const deep = Array.from({ length: 6 }).reduce<object>(
      (inner, _, i) => bay(inner, `g${i}`),
      bay(many(0))
    );
    expect(problemsOf({ floors, solids: [deep, SLAB] })).toEqual([
      expect.stringMatching(/comes to at least \d+ items, those of no solid too, 50000 at most$/)
    ]);
    expect(performance.now() - started).toBeLessThan(2000);
  });
});

/** A count of 0, which leaves the item out. */
const NONE = { x: { step: 1, count: 0 } };

describe('an item left out by a count of 0', () => {
  it.each<[string, object, string]>([
    ['a box with no size', { box: [0, 0, 0, 0, 1, 1] }, 'the box has no size'],
    [
      'a bad sum',
      { box: [0, 0, 0, 1, 1, 'f9'] },
      'the sum "f9": no name "f9": the names are f1 to f5, top, last'
    ],
    [
      'storey with no floor',
      { box: [0, 0, 0, 1, 1, 'storey'] },
      'the sum "storey": storey is only for a repeat by floor'
    ]
  ])('has its numbers checked: %s', (_, keys, message) => {
    const solids = [{ ...SLAB, ...keys, repeat: NONE }, SLAB];
    expect(problemsOf({ floors: EVEN, solids })).toEqual([`shape, slab: ${message}`]);
    // in a group that is left out too, whose counts make no copy
    const many = { ...SLAB, ...keys, repeat: { x: { step: 1, count: 1e9 } } };
    const bay = { name: 'bay', group: [many], repeat: NONE };
    expect(problemsOf({ floors: EVEN, solids: [bay, SLAB] })).toEqual([
      `shape, bay / slab: ${message}`
    ]);
  });

  it('is checked with the floors and the storey it would have', () => {
    const tall = { name: 'tall', box: [0, 0, 0, 1, 1, 'storey - 3.5'], repeat: NONE };
    const bay = (floors: number[]) => ({
      floors: { z: floors },
      solids: [{ name: 'bay', group: [tall, SLAB], repeat: { floors: [1, 'last'] } }]
    });
    expect(problemsOf(bay([0, 4, 8]))).toEqual([]);
    expect(problemsOf(bay([0, 4, 7]))).toEqual(['shape, bay 2 / tall: the box has no size']);
    const wing = {
      name: 'wing',
      floors: { z: [0, 3] },
      group: [{ name: 'a', box: [0, 0, 0, 1, 1, 'top'] }],
      repeat: NONE
    };
    expect(problemsOf({ solids: [wing, SLAB] })).toEqual([]);
  });

  it('is checked before a file is said to come to no solids', () => {
    const flat = { ...SLAB, box: [0, 0, 0, 0, 1, 1], repeat: NONE };
    expect(problemsOf({ solids: [flat] })).toEqual(['shape, slab: the box has no size']);
    expect(problemsOf({ solids: [{ ...SLAB, repeat: NONE }] })).toEqual([
      'shape: comes to no solids'
    ]);
  });

  it('is checked once a storey, however many floors are stacked', () => {
    const floors = { z: Array.from({ length: 200 }, (_, i) => i * 3 + i * i * 1e-4) };
    const all = { floors: [1, 'last'] };
    const deep = Array.from({ length: 5 }).reduce<object>(
      (inner, _, i) => ({ name: `g${i}`, group: [inner], repeat: all }),
      { ...SLAB, repeat: NONE }
    );
    const started = performance.now();
    const left = { name: 'left', group: [deep], repeat: NONE };
    expect(problemsOf({ floors, solids: [left, SLAB] })).toEqual([]);
    expect(performance.now() - started).toBeLessThan(2000);
  });
});

describe('the items walked where nothing is made', () => {
  /** Groups `deep` deep, each with floors of heights that no other has, left out as a whole. */
  const stacked = (deep: number, count: number, name = 'left') => {
    const floors = {
      z: Array.from(
        { length: count + 1 },
        (_, i) => `storey * ${i + (i * i) / 97} + ${i ** 3} / 1009`
      )
    };
    const inner = Array.from({ length: deep }).reduce<object>(
      (item, _, i) => ({ name: `g${i}`, floors, group: [item], repeat: { floors: [1, 'last'] } }),
      { ...SLAB }
    );
    return { name, group: [inner], repeat: NONE };
  };
  const floors = { z: Array.from({ length: 13 }, (_, i) => i * 3 + i * i * 1e-2) };
  const timed = (shape: object) => {
    const started = performance.now();
    const problems = problemsOf(shape);
    expect(performance.now() - started).toBeLessThan(2000);
    return problems;
  };

  it('are held to the limit of items, and the item left out is named', () => {
    expect(timed({ floors, solids: [stacked(6, 12), SLAB] })).toEqual([
      'shape, left: comes to at least 50001 items, those of no solid too, 50000 at most'
    ]);
    expect(timed({ floors, solids: [stacked(3, 12), SLAB] })).toEqual([]);
  });

  it('are held to it together, and then none is named', () => {
    const many = Array.from({ length: 4 }, (_, i) => stacked(4, 12, `left ${i}`));
    expect(timed({ floors, solids: [...many, SLAB] })).toEqual([
      expect.stringMatching(
        /^shape: comes to at least \d+ items, those of no solid too, 50000 at most$/
      )
    ]);
  });

  it('are counted once each', () => {
    const tall = { z: Array.from({ length: MOST_FLOORS + 1 }, (_, i) => i * 3 + i * i * 1e-4) };
    const left = Array.from({ length: 30 }, (_, i) => ({ ...SLAB, name: `s${i}`, repeat: NONE }));
    const bay = { name: 'bay', group: left, repeat: { floors: [1, 'last'] } };
    // 31 items a floor and the slab, 31,001 of the 50,000
    expect(problemsOf({ floors: tall, solids: [bay, SLAB] })).toEqual([]);
  });

  it('are walked as fast on the most floors there may be', () => {
    const tall = { z: Array.from({ length: MOST_FLOORS + 1 }, (_, i) => i * 3 + i * i * 1e-4) };
    const deep = Array.from({ length: 6 }).reduce<object>(
      (inner, _, i) => ({ name: `g${i}`, group: [inner], repeat: { floors: [1, 'last'] } }),
      { ...SLAB, repeat: NONE }
    );
    const left = { name: 'left', group: [deep], repeat: NONE };
    const started = performance.now();
    expect(problemsOf({ floors: tall, solids: [left, SLAB] })).toEqual([]);
    expect(performance.now() - started).toBeLessThan(10_000);
  });
});

describe('a solid that goes wrong only once it is placed', () => {
  // so far out that a metre is nothing
  const far = (count: number) => ({ x: { step: 1e17, count } });

  it('is told by its first copy, with how many more there are', () => {
    expect(problemsOf({ solids: [{ ...SLAB, repeat: far(50) }] })).toEqual([
      'shape, slab 2: the box has no size',
      'shape, slab: 48 more of its copies are wrong too'
    ]);
  });

  it('is told in the singular of one more', () => {
    expect(problemsOf({ solids: [{ ...SLAB, repeat: far(3) }] })).toEqual([
      'shape, slab 2: the box has no size',
      'shape, slab: 1 more of its copies is wrong too'
    ]);
  });

  it('is told for each item, and one copy alone without a count', () => {
    const group = [
      { ...SLAB, name: 'a' },
      { ...SLAB, name: 'b' }
    ];
    expect(problemsOf({ solids: [{ name: 'bay', group, repeat: far(2) }] })).toEqual([
      'shape, bay 2 / a: the box has no size',
      'shape, bay 2 / b: the box has no size'
    ]);
  });
});
