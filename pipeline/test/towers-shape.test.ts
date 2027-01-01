import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { canonicalJson } from '../lib/lock.js';
import { shortBid } from '../lib/towers/drawn.js';
import {
  formatShapeFile,
  parseShapeFile,
  readShapeFiles,
  replacedElsewhere,
  shapeFileName,
  shapeHash,
  shapeProblems,
  type Comparison,
  TOWERS_DIR,
  type Point2,
  type ShapeFile,
  type ShapeReview,
  type ShapeSolid
} from '../lib/towers/shape.js';

const good = (): ShapeFile => ({
  format: 'sfh-shape/2',
  bid: 'a',
  lots: ['0001', '0002'],
  sources: ['LiDAR'],
  guesses: [],
  frame: { crs: 'EPSG:7131', origin: [52815.284, 28415.071], angle: 44.9 },
  shape: { solids: [{ name: 'tower', box: [0, 0, 0, 10, 10, 30] }] }
});

const comparison = (): Comparison => ({
  hashes: {
    shape: '1'.repeat(64),
    today: '2'.repeat(64),
    points: '3'.repeat(64),
    trees: '4'.repeat(64)
  },
  points: 5000,
  trees: { places: 1, points: 300 },
  today: { wallM: 1.2, roofM: 0.9, triangles: 800 },
  model: { wallM: 0.3, roofM: 0.4, triangles: 24 }
});
const review = (over: Partial<ShapeReview> = {}): ShapeReview => ({
  verdict: 'draw',
  by: 'owner',
  date: '2026-12-26',
  why: 'it is the building',
  evidence: 'lidar',
  excused: [
    { kind: 'missing', areaM2: 12.5, bounds: [0, 0, 5, 2.5], named: { what: 'a tree', share: 0.9 } }
  ],
  unexplained: [{ kind: 'extra', areaM2: 3, bounds: [-1, 4, 2, 5] }],
  hashes: { shape: '1'.repeat(64), outside: '2'.repeat(64), points: '3'.repeat(64) },
  ...over
});

/** Every optional field in use. */
const full = (): ShapeFile => ({
  ...good(),
  name: { text: 'The Tower', source: 'https://example.org/tower' },
  guesses: [{ what: 'core', value: '5.5 m', why: 'no point reaches it' }],
  replaces: [{ bid: 'b', alsoOn: ['0009'] }],
  outside: [{ part: 'leg', why: 'the mapped lot stops short of it' }],
  lots: ['0001'],
  join: false,
  shape: {
    solids: [
      { name: 'leg', bar: { from: [0, 0, 0], to: [3, 4, 12], width: 0.5 } },
      {
        name: 'drum',
        curved: [[0, 2]],
        levels: [
          { z: 0, rect: [0, 0, 10, 10], holes: [[[2, 2], [4, 2], [4, 4]]] }, // prettier-ignore
          { z: 5 }
        ]
      }
    ]
  },
  review: review(),
  comparison: comparison()
});

const withSolid = (f: ShapeFile, solid: unknown): unknown => ({
  ...f,
  shape: { solids: [solid as ShapeSolid] }
});
const withLevels = (f: ShapeFile, levels: unknown[], more: object = {}): unknown =>
  withSolid(f, { name: 'shaft', levels, ...more });
const square = [[0, 0], [9, 0], [9, 9], [0, 9]]; // prettier-ignore
const hole = [[2, 2], [4, 2], [4, 4], [2, 4]]; // prettier-ignore

const BAD: [string, (f: ShapeFile) => unknown, RegExp][] = [
  ['not an object', () => 7, /not an object/],
  ['another format', (f) => ({ ...f, format: 'sfh-shape/0' }), /format/],
  ['an unknown key', (f) => ({ ...f, lot: '0001' }), /unknown key "lot"/],
  ['an unknown key in the frame', (f) => ({ ...f, frame: { ...f.frame, z: 1 } }), /frame.*"z"/],
  [
    'an unknown key in a solid',
    (f) => withSolid(f, { name: 'shaft', box: [0, 0, 0, 1, 1, 1], curved: true }),
    /shape, shaft: unknown key "curved"/
  ],
  [
    'an unknown key in a level',
    (f) => withLevels(f, [{ z: 0, outline: square, hole }, { z: 5 }]),
    /shaft.*unknown key "hole"/
  ],
  ['a solid of no kind', (f) => withSolid(f, { name: 'shaft' }), /shaft.*levels, box or bar/],
  ['a solid with no name', (f) => withSolid(f, { box: [0, 0, 0, 1, 1, 1] }), /solid 1.*name/],
  ['no solids', (f) => ({ ...f, shape: { solids: [] } }), /shape: no solids/],
  ['no shape', ({ shape: _, ...f }) => f, /shape: no solids/],
  ['fewer than two levels', (f) => withLevels(f, [{ z: 0, outline: square }]), /shaft.*two levels/],
  [
    'a level lower than the one before',
    (f) => withLevels(f, [{ z: 5, outline: square }, { z: 4 }]),
    /shaft.*z 4 is lower/
  ],
  [
    'a slope whose corner count differs',
    (f) =>
      withLevels(f, [
        { z: 0, outline: square },
        { z: 5, outline: square.slice(0, 3) }
      ]),
    /shaft.*z 5.*corners/
  ],
  [
    'a slope whose hole count differs',
    (f) =>
      withLevels(f, [
        { z: 0, outline: square, holes: [hole] },
        { z: 5, outline: square }
      ]),
    /shaft.*z 5.*holes/
  ],
  [
    "a slope whose hole's corner count differs",
    (f) =>
      withLevels(f, [
        { z: 0, outline: square, holes: [hole] },
        { z: 5, outline: square, holes: [hole.slice(0, 3)] }
      ]),
    /shaft.*z 5.*hole 1.*corners/
  ],
  [
    'a slope whose hole turns the other way',
    (f) =>
      withLevels(f, [
        { z: 0, outline: square, holes: [hole] },
        { z: 5, outline: square, holes: [hole.toReversed()] }
      ]),
    /shaft.*z 5.*hole 1.*other way/
  ],
  [
    'an outline that crosses itself',
    (f) => withLevels(f, [{ z: 0, outline: [[0, 0], [9, 9], [12, 0], [0, 9]] }, { z: 5 }]), // prettier-ignore
    /shaft.*z 0.*crosses itself/
  ],
  [
    'an outline with a corner twice',
    (f) => withLevels(f, [{ z: 0, outline: [...square, [0, 9]] }, { z: 5 }]),
    /shaft.*z 0.*crosses itself/
  ],
  [
    'a hole that crosses itself',
    (f) =>
      withLevels(f, [
        { z: 0, outline: square, holes: [[[1, 1], [4, 4], [4, 1], [1, 5]]] }, // prettier-ignore
        { z: 5 }
      ]),
    /shaft.*z 0.*hole 1.*crosses itself/
  ],
  [
    'an outline whose corner touches an upright edge, 1e-10 m off it',
    (f) =>
      withLevels(f, [
        { z: 0, outline: [[0, 0], [9, 0], [9, 9], [0, 9], [9 - 1e-10, 4.5]] }, // prettier-ignore
        { z: 5 }
      ]),
    /shaft.*z 0.*crosses itself/
  ],
  [
    'a hole that reaches its outline',
    (f) =>
      withLevels(f, [
        { z: 0, outline: square, holes: [[[2, 2], [11, 2], [4, 4]]] }, // prettier-ignore
        { z: 5 }
      ]),
    /shaft.*z 0.*hole 1.*inside/
  ],
  [
    'a clockwise outline',
    (f) => withLevels(f, [{ z: 0, outline: square.toReversed() }, { z: 5 }]),
    /shaft.*z 0.*clockwise/
  ],
  ['a first level without an outline', (f) => withLevels(f, [{ z: 0 }, { z: 5 }]), /shaft.*first/],
  [
    'both an outline and a rect',
    (f) => withLevels(f, [{ z: 0, outline: square, rect: [0, 0, 1, 1] }, { z: 5 }]),
    /shaft.*z 0.*both/
  ],
  [
    'holes on a level that carries the outline on',
    (f) => withLevels(f, [{ z: 0, outline: square }, { z: 5, holes: [hole] }]), // prettier-ignore
    /shaft.*z 5.*holes/
  ],
  [
    'a rect of no size',
    (f) => withLevels(f, [{ z: 0, rect: [0, 0, 0, 5] }, { z: 5 }]),
    /shaft.*z 0.*size/
  ],
  [
    'a last ledge with nothing above it',
    (f) => withLevels(f, [{ z: 0, outline: square }, { z: 5 }, { z: 5, rect: [0, 0, 2, 2] }]),
    /shaft.*z 5.*no height/
  ],
  [
    'a first ledge with nothing below it',
    (f) => withLevels(f, [{ z: 0, outline: square }, { z: 0, rect: [0, 0, 2, 2] }, { z: 5 }]),
    /shaft.*z 0.*no height/
  ],
  [
    'curved corners that are not there',
    (f) => withLevels(f, [{ z: 0, outline: square }, { z: 5 }], { curved: [[0, 4]] }),
    /shaft.*curved/
  ],
  [
    'curved corners that meet',
    (f) => withLevels(f, [{ z: 0, outline: square }, { z: 5 }], { curved: [[2, 2]] }),
    /shaft.*curved/
  ],
  [
    'curved corners on a solid whose corner count changes',
    (f) =>
      withLevels(
        f,
        [
          { z: 0, outline: square },
          { z: 5 },
          { z: 5, outline: [[0, 0], [5, 0], [9, 5], [9, 9], [0, 9]] }, // prettier-ignore
          { z: 8 }
        ],
        { curved: [[0, 2]] }
      ),
    /shaft: curved.*4 corners.*5/
  ],
  [
    'a box of no size',
    (f) => withSolid(f, { name: 'shaft', box: [0, 0, 5, 1, 1, 5] }),
    /shaft.*size/
  ],
  [
    'a box of too few numbers',
    (f) => withSolid(f, { name: 'shaft', box: [0, 0, 5, 1] }),
    /shaft.*box/
  ],
  [
    'a bar of no length',
    (f) => withSolid(f, { name: 'shaft', bar: { from: [1, 1, 1], to: [1, 1, 1], width: 1 } }),
    /shaft.*size/
  ],
  [
    'a bar of no width',
    (f) => withSolid(f, { name: 'shaft', bar: { from: [1, 1, 1], to: [1, 1, 5], width: 0 } }),
    /shaft.*size/
  ],
  ['a name without a source', (f) => ({ ...f, name: { text: 'The Tower' } }), /name.*source/],
  [
    'an unjoined shape that no one reviewed',
    (f) => ({ ...f, lots: ['0001'], join: false }),
    /join.*owner/
  ],
  [
    'an unjoined shape that an agent reviewed',
    (f) => ({ ...f, lots: ['0001'], join: false, review: review({ by: 'agent' }) }),
    /join.*owner/
  ],
  [
    'an unjoined shape on two lots',
    (f) => ({ ...f, review: review(), join: false }),
    /join.*one lot/
  ],
  ['a second shape', (f) => ({ ...f, detailed: f.shape }), /unknown key "detailed"/],
  ['no sources', (f) => ({ ...f, sources: [] }), /sources/],
  ['no lots', (f) => ({ ...f, lots: [] }), /lots/],
  ['lots out of order', (f) => ({ ...f, lots: ['0002', '0001'] }), /lots.*sorted/],
  ['a guess without a reason', (f) => ({ ...f, guesses: [{ what: 'core' }] }), /guess 1.*why/],
  ...(
    [
      ['of a verdict there is not', { verdict: 'good' }, /verdict/],
      ['by nobody known', { by: 'maker' }, /by/],
      ['of no day', { date: '2026-13-40' }, /date/],
      ['with no why', { why: ' ' }, /why/],
      ['on other evidence', { evidence: 'photo' }, /evidence/],
      ['with no hash', { hashes: { ...review().hashes, points: 'x' } }, /no hash of points/],
      ['with an unknown hash', { hashes: { ...review().hashes, today: 'x' } }, /hashes.*"today"/],
      ['with an unknown key', { score: 1 }, /unknown key "score"/],
      ['with one list of places and not the other', { excused: undefined }, /excused.*unexplained/],
      ['whose places are no list', { excused: 'all' }, /excused is not a list/],
      [
        'with a place of no kind',
        { unexplained: [{ areaM2: 1, bounds: [0, 0, 1, 1] }] },
        /unexplained 1.*kind/
      ],
      [
        'with a place of no bounds',
        { unexplained: [{ kind: 'extra', areaM2: 1, bounds: [0, 1] }] },
        /unexplained 1.*bounds/
      ],
      [
        'with a place named by more than the whole',
        {
          excused: [
            { kind: 'extra', areaM2: 1, bounds: [0, 0, 1, 1], named: { what: 'a tree', share: 2 } }
          ]
        },
        /excused 1.*named/
      ]
    ] as const
  ).map(([name, over, message]): (typeof BAD)[number] => [
    `a review ${name}`,
    (f) => ({ ...f, review: { ...review(), ...over } }),
    new RegExp(`review.*${message.source}`)
  ]),
  ...(
    [
      ['of no errors', { model: undefined }, /model: no errors/],
      [
        'with an error that is no number',
        { model: { wallM: 1, roofM: null, triangles: 2 } },
        /model/
      ],
      [
        'with a wall error on one side only',
        { model: { wallM: null, roofM: 1, triangles: 2 } },
        /today and model/
      ],
      ['of no points', { points: 0 }, /points/],
      ['with no word of the trees', { trees: undefined }, /trees: neither null nor/],
      ['with trees at no place', { trees: { places: 0, points: 3 } }, /trees: neither null nor/],
      ['with a hash that is none', { hashes: { ...comparison().hashes, trees: 'x' } }, /of trees/],
      ['with an unknown key', { pastFootprintM: 1 }, /unknown key "pastFootprintM"/]
    ] as const
  ).map(([name, over, message]): (typeof BAD)[number] => [
    `a comparison ${name}`,
    (f) => ({ ...f, comparison: { ...comparison(), ...over } }),
    new RegExp(`comparison.*${message.source}`)
  ]),
  ['a replaced building equal to its own', (f) => ({ ...f, replaces: [{ bid: 'a' }] }), /replaces/],
  ...(
    [
      ['that is no list', 'bay', /outside is not a list/],
      ['with no part', [{ why: 'mapped wrong' }], /outside 1: needs part and why/],
      ['with no why', [{ part: 'bay', why: ' ' }], /outside 1: needs part and why/],
      ['with an unknown key', [{ part: 'bay', why: 'x', upTo: 3 }], /outside 1.*"upTo"/],
      [
        'for a part named before',
        [
          { part: 'bay', why: 'x' },
          { part: 'leg', why: 'x' },
          { part: 'bay', why: 'y' }
        ],
        /outside 3: "bay" is named already/
      ]
    ] as const
  ).map(([name, outside, message]): (typeof BAD)[number] => [
    `an outside entry ${name}`,
    (f) => ({ ...f, outside }),
    message
  ])
];

/** A folder holding one file, removed when the test ends. */
function dirWith(...files: [name: string, file: ShapeFile][]): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfh-towers-'));
  onTestFinished(() => fs.rmSync(dir, { recursive: true }));
  for (const [name, file] of files) fs.writeFileSync(path.join(dir, name), formatShapeFile(file));
  return dir;
}

describe('the shape file', () => {
  it('takes a hole with two edges on one line that do not touch', () => {
    // (2,2) (4,2) (4,3) (6,3) (6,2) (8,2) (8,6) (2,6), turned by 26.1 degrees: rounding leaves one
    // end of each edge on the other's line and the next just off it
    const notched: Point2[] = [
      [0.916176812, 2.675933491],
      [2.712231963, 3.555811831],
      [2.272292793, 4.453839407],
      [4.068347945, 5.333717746],
      [4.508287115, 4.435690171],
      [6.304342266, 5.31556851],
      [4.544585587, 8.907678813],
      [-0.843579868, 6.268043794]
    ];
    const outline: Point2[] = [[-5, -5], [12, -5], [12, 12], [-5, 12]]; // prettier-ignore
    const file = withLevels(good(), [{ z: 0, outline, holes: [notched] }, { z: 5 }]);
    expect(shapeProblems(file)).toEqual([]);
  });

  it('reads back what it writes', () => {
    expect(parseShapeFile(formatShapeFile(good()), 'x.json')).toEqual(good());
    expect(parseShapeFile(formatShapeFile(full()), 'x.json')).toEqual(full());
  });

  it('writes one line a solid', () => {
    const lines = formatShapeFile(full()).split('\n');
    expect(lines.filter((l) => l.includes('"name":"leg"'))).toHaveLength(1);
    expect(lines.find((l) => l.includes('"name":"drum"'))).toMatch(/"levels":\[.*\]\}$/);
  });

  it('leaves the review and the comparison out of the hash, and nothing else but `outside`', () => {
    const { review: judged, comparison: compared, ...bare } = full();
    expect([judged, compared]).not.toContain(undefined);
    expect(shapeHash(bare)).toBe(shapeHash(full()));
    expect(shapeHash({ ...good(), guesses: [{ what: 'a', why: 'b' }] })).not.toBe(
      shapeHash(good())
    );
    // as it was before there was a review
    expect(shapeHash({ ...good(), frame: { crs: 'EPSG:7131', origin: [1, 2], angle: 0 } })).toBe(
      '7fcea73fdba2ebe25d20c161573258d7f4b9f1ff32fa60777f3013f33d8ab21c'
    );
  });

  it.each([
    ['scores', { points: 1 }],
    ['accepted', 'owner, 2026-12-22'],
    ['pastFootprintM', 0]
  ])('refuses the old format by its key %s, and says only what to run', (key, value) => {
    const text = JSON.stringify({ ...good(), [key]: value, sources: [] });
    expect(() => parseShapeFile(text, 'x.json')).toThrow(
      /^x\.json:\n {2}the old format: run npx tsx scripts\/convert-reviews\.ts$/
    );
  });

  it('takes a review from before the tools listed the places', () => {
    const { excused, unexplained, ...before } = review();
    expect([excused, unexplained]).toHaveLength(2);
    expect(shapeProblems({ ...good(), review: before })).toEqual([]);
  });

  it('the outside key does not change the hash', () => {
    const outside = [{ part: 'tower', why: 'the mapped lot stops short of it' }];
    expect(shapeHash({ ...good(), outside })).toBe(shapeHash(good()));
    expect(formatShapeFile({ ...good(), outside })).toContain('"part": "tower"');
  });

  it('finds no problem in a good file', () => {
    expect(shapeProblems(good())).toEqual([]);
    expect(shapeProblems(full())).toEqual([]);
  });

  it.each(BAD)('names the problem: %s', (_, change, message) => {
    expect(shapeProblems(change(good())).join('\n')).toMatch(message);
  });

  it('refuses a file of the format before, and says only that', () => {
    const { shape, ...rest } = good();
    const old = { ...rest, format: 'sfh-shape/1', plain: shape, detailed: shape };
    expect(shapeProblems(old)).toEqual([
      expect.stringMatching(/sfh-shape\/1.*only sfh-shape\/2 and sfh-shape\/3/)
    ]);
  });

  it('gives every committed file its solids as they are written, and its hash as before', () => {
    const names = fs.readdirSync(TOWERS_DIR).filter((name) => name.endsWith('.json'));
    const wrong = names.filter((name) => {
      const text = fs.readFileSync(path.join(TOWERS_DIR, name), 'utf8');
      const { review: _, comparison: __, outside: ___, ...raw } = JSON.parse(text);
      if (raw.format !== 'sfh-shape/2') return false;
      const file = parseShapeFile(text, name);
      const hash = createHash('sha256').update(canonicalJson(raw)).digest('hex');
      return (
        JSON.stringify(file.shape) !== JSON.stringify(raw.shape) ||
        file.described !== undefined ||
        shapeHash(file) !== hash
      );
    });
    expect(names.length).toBeGreaterThan(2000);
    expect(wrong).toEqual([]);
  });

  it('throws every problem at once, with the file', () => {
    const text = JSON.stringify({ ...good(), sources: [], lots: [] });
    expect(() => parseShapeFile(text, 'x.json')).toThrow(/x\.json[^]*lots[^]*sources/);
    expect(() => parseShapeFile('{', 'x.json')).toThrow(/x\.json/);
  });

  it('keeps two towers on one lot apart', () => {
    expect(shapeFileName({ lots: ['0001'], bid: 'a' })).not.toBe(
      shapeFileName({ lots: ['0001'], bid: 'b' })
    );
  });

  it('shortens an Overture id and keeps a City one', () => {
    expect(shortBid('626a57f8-ccf3-497d-a764-266e91e9253d')).toBe('626a57f8');
    expect(shortBid('city-0143795')).toBe('city-0143795');
    expect(shortBid('piece-0a1b2c3d')).toBe('piece-0a1b2c3d');
  });

  it('names the shape file of a City building', () => {
    expect(shapeFileName({ lots: ['0123004'], bid: 'city-0143795' })).toBe(
      '0123004_city-0143795.json'
    );
  });

  it('reads a folder by building', () => {
    const other = { ...good(), bid: 'b', lots: ['0000'] };
    const files = readShapeFiles(dirWith(['0001_a.json', good()], ['0000_b.json', other]));
    expect([...files]).toEqual([
      ['b', other],
      ['a', good()]
    ]);
  });

  it('stops on a file named for another building or a second file for one', () => {
    expect(() => readShapeFiles(dirWith(['0001_b.json', good()]))).toThrow(/0001_b\.json/);
    const second = { ...good(), lots: ['0002'] };
    expect(() => readShapeFiles(dirWith(['0001_a.json', good()], ['0002_a.json', second]))).toThrow(
      /0002_a\.json.*0001_a\.json/
    );
  });
});

describe('replacedElsewhere', () => {
  it("names a replaced building off the file's lots", () => {
    const f = { ...good(), lots: ['3720009'], replaces: [{ bid: 'b' }] };
    const lotsOf = new Map([['b', ['3720009', '3721006']]]);
    expect(replacedElsewhere(f, lotsOf)[0]).toMatch(/b .*3721006/);
    const said = { ...f, replaces: [{ bid: 'b', alsoOn: ['3721006'] }] };
    expect(replacedElsewhere(said, lotsOf)).toEqual([]);
  });
});
