// Shape files of version 3: items in groups, with labels and what they rest on, written out as solids.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { importClosure } from '../lib/import-closure';
import { MOST_DEEP, MOST_SOLIDS } from '../lib/towers/items/types';
import {
  formatShapeFile,
  parseShapeFile,
  shapeHash,
  shapeProblems,
  type ShapeFile,
  type Comparison,
  type ShapeReview
} from '../lib/towers/shape';
import { solidMeshes } from '../lib/towers/solids';

const ROOT = resolve(import.meta.dirname, '../..');

/** A file as its text has it. */
const written = (solids: unknown, over: object = {}) => ({
  format: 'sfh-shape/3',
  bid: 'a',
  lots: ['0001'],
  sources: ['LiDAR'],
  guesses: [],
  frame: { crs: 'EPSG:7131', origin: [52815.284, 28415.071], angle: 44.9 },
  shape: { solids },
  ...over
});
const read = (solids: unknown, over: object = {}): ShapeFile =>
  parseShapeFile(JSON.stringify(written(solids, over)), 'x.json');
const problemsOf = (solids: unknown) => shapeProblems(written(solids)).join('\n');

const BODY = { name: 'body', levels: [{ z: 0, rect: [0, 0, 9, 9] }, { z: 9 }], curved: [[0, 1]] };
const SLAB = { name: 'slab', box: [0, -1, 3, 4, 0, 3.2] };
const RAIL = { name: 'rail', bar: { from: [0, -1, 4], to: [4, -1, 4], width: 0.3 } };
const BRACE = { name: 'brace', box: [1, -1, 3, 2, 0, 4] };

const comparison: Comparison = {
  hashes: {
    shape: '1'.repeat(64),
    today: '2'.repeat(64),
    points: '3'.repeat(64),
    trees: '4'.repeat(64)
  },
  points: 5000,
  trees: null,
  today: { wallM: 1.2, roofM: 0.9, triangles: 800 },
  model: { wallM: 0.3, roofM: 0.4, triangles: 24 }
};
const review: ShapeReview = {
  verdict: 'draw',
  by: 'agent',
  date: '2026-12-29',
  why: 'it is the building',
  evidence: 'lidar',
  hashes: { shape: '1'.repeat(64), outside: '2'.repeat(64), points: '3'.repeat(64) }
};

/** Groups about a box until it is so deep. */
const nested = (deep: number): unknown =>
  Array.from({ length: deep - 1 }).reduce<unknown>(
    (inner, _, i) => ({ name: `g${deep - 1 - i}`, group: [inner] }),
    SLAB
  );

describe('items', () => {
  it('reads a version 2 shape under version 3 as the same solids', () => {
    const solids = [BODY, SLAB, RAIL];
    const old = read(solids, { format: 'sfh-shape/2' });
    const now = read(solids);
    expect(old.shape.solids).toEqual(solids);
    expect(old.described).toBeUndefined();
    expect(now.shape.solids).toEqual(solids.map((solid) => ({ ...solid, items: [solid.name] })));
    expect(now.described).toEqual({ solids });
    expect(solidMeshes(now.shape).map(({ name, mesh }) => ({ name, mesh }))).toEqual(
      solidMeshes(old.shape)
    );
  });

  it('writes a group out flat, in the order of the file, each solid under its path', () => {
    const { shape } = read([
      { name: 'balcony', group: [SLAB, { name: 'edge', group: [RAIL, BRACE] }] },
      BODY
    ]);
    expect(shape.solids).toEqual([
      { ...SLAB, name: 'balcony / slab', items: ['balcony', 'slab'] },
      { ...RAIL, name: 'balcony / edge / rail', items: ['balcony', 'edge', 'rail'] },
      { ...BRACE, name: 'balcony / edge / brace', items: ['balcony', 'edge', 'brace'] },
      { ...BODY, items: ['body'] }
    ]);
    expect(solidMeshes(shape)[1]).toMatchObject({
      name: 'balcony / edge / rail',
      items: ['balcony', 'edge', 'rail']
    });
  });

  it('hands basis down, and the nearer one wins, and a label to nothing inside the item', () => {
    const { shape } = read([
      {
        name: 'balcony',
        label: 'balcony',
        basis: 'photo',
        group: [SLAB, { ...RAIL, label: 'railing' }, { ...BRACE, basis: 'guess' }]
      },
      BODY
    ]);
    expect(shape.solids.map(({ label, basis }) => [label, basis])).toEqual([
      [undefined, 'photo'],
      ['railing', 'photo'],
      [undefined, 'guess'],
      [undefined, undefined]
    ]);
    for (const i of [0, 2, 3]) expect(Object.keys(shape.solids[i])).not.toContain('label');
  });

  it('keeps the label of a solid in each of its copies, and out of what is cut from it', () => {
    const bay = { ...BODY, label: 'bay', cut: [{ ...SLAB, box: [0, 0, 0, 1, 1, 1] }] };
    const item = { ...bay, mirror: { x: -5 }, repeat: { y: [0, 50] } };
    const { shape, described } = read([{ name: 'wing', label: 'wing', group: [item] }]);
    expect(shape.solids.map(({ label }) => label)).toEqual(['bay', 'bay', 'bay', 'bay']);
    expect(shape.cuts!.flatMap(({ away }) => away.solids.map(({ label }) => label))).toEqual(
      Array.from({ length: 4 }, () => undefined)
    );
    expect(described!.solids[0].label).toBe('wing');
  });

  it('takes items as deep and as many as the limits', () => {
    expect(read([nested(MOST_DEEP)]).shape.solids[0].items).toHaveLength(MOST_DEEP);
    const many = Array.from({ length: MOST_SOLIDS }, () => SLAB);
    expect(read([{ name: 'all', group: many }]).shape.solids).toHaveLength(MOST_SOLIDS);
  });
});

describe('the hash of version 3', () => {
  const hashOf = (solids: unknown, over?: object) => shapeHash(read(solids, over));
  const hash = hashOf([BODY, SLAB, RAIL]);

  it('leaves the hash as it was when a name, a label, a basis or a grouping changes', () => {
    expect(hashOf([{ ...BODY, name: 'tower' }, SLAB, RAIL])).toBe(hash);
    expect(hashOf([{ ...BODY, label: 'tower' }, SLAB, RAIL])).toBe(hash);
    expect(hashOf([{ ...BODY, basis: 'guess' }, SLAB, RAIL])).toBe(hash);
    expect(hashOf([BODY, { name: 'balcony', group: [SLAB, RAIL] }])).toBe(hash);
  });

  it('gives another hash when a solid moves by a millimetre', () => {
    expect(hashOf([BODY, { ...SLAB, box: [0, -1, 3.001, 4, 0, 3.2] }, RAIL])).not.toBe(hash);
    // and none for less than a millionth
    expect(hashOf([BODY, { ...SLAB, box: [-1e-8, -1, 3, 4, 0, 3.2] }, RAIL])).toBe(hash);
  });

  it('gives the same hash for the solids in another order', () => {
    expect(hashOf([RAIL, BODY, SLAB])).toBe(hash);
  });

  it('gives the same hash whatever `outside`, the review and the comparison say', () => {
    const outside = [{ part: 'slab', why: 'the mapped lot stops short of it' }];
    expect(hashOf([BODY, SLAB, RAIL], { outside })).toBe(hash);
    expect(hashOf([BODY, SLAB, RAIL], { review })).toBe(hash);
    expect(hashOf([BODY, SLAB, RAIL], { comparison })).toBe(hash);
    expect(hashOf([BODY, SLAB, RAIL], { sources: ['a photo'] })).not.toBe(hash);
  });
});

describe('the text of version 3', () => {
  const TEXT = `{
  "format": "sfh-shape/3",
  "bid": "a",
  "lots": ["0001"],
  "sources": [
    "LiDAR"
  ],
  "guesses": [],
  "frame": {"crs":"EPSG:7131","origin":[52815.284,28415.071],"angle":44.9},
  "shape": {
    "solids": [
      {"name":"bay","label":"bay","group":[{"name":"body","box":[0,0,0,1,1,3]}]},
      {
        "name": "west balcony",
        "label": "balcony",
        "basis": "photo",
        "group": [
          {"name":"slab","box":[0,-1,3,4,0,3.2]},
          {
            "name": "edge",
            "group": [
              {"name":"rail","bar":{"from":[0,-1,4],"to":[4,-1,4],"width":0.3}},
              {"name":"brace","box":[1,-1,3,2,0,4]}
            ]
          }
        ]
      },
      {
        "name": "tower",
        "levels": [{"z":0,"outline":[[0,0],[15.25,0],[15.25,22.75],[0,22.75]]},{"z":12.125},{"z":12.125,"rect":[1,1,9,9]},{"z":20}]
      }
    ]
  }
}
`;

  it('prints what it reads', () => {
    expect(formatShapeFile(parseShapeFile(TEXT, 'x.json'))).toBe(TEXT);
  });

  it('writes the items back when the file is judged and scored', () => {
    const file = parseShapeFile(TEXT, 'x.json');
    const text = formatShapeFile({ ...file, review, comparison });
    expect(text).toContain('"group": [');
    expect(text).not.toContain('"items"');
    expect(text).not.toContain('"described"');
    expect(parseShapeFile(text, 'x.json')).toEqual({ ...file, review, comparison });
  });
});

const bay = (...group: unknown[]) => [{ name: 'bay', group }];
const BAD: [string, unknown, RegExp][] = [
  [
    'two kinds in one item',
    bay({ ...SLAB, ...RAIL, name: 'slab' }),
    /bay \/ slab: needs one of levels, box, bar, rim, roof or group$/m
  ],
  [
    'no kind',
    bay({ name: 'slab' }),
    /bay \/ slab: needs one of levels, box, bar, rim, roof or group$/m
  ],
  ['an unknown key', bay({ ...SLAB, colour: 'red' }), /bay \/ slab: unknown key "colour"/],
  ['a key of another kind', bay({ ...SLAB, curved: true }), /bay \/ slab: unknown key "curved"/],
  [
    'a key only the solids have',
    bay({ ...SLAB, items: ['a'] }),
    /bay \/ slab: unknown key "items"/
  ],
  ['an unknown key in a bar', bay({ ...RAIL, bar: { ...RAIL.bar, z: 1 } }), /bay \/ rail: .*"z"/],
  ['no items', [], /shape: no solids/],
  ['an item that is none', bay(SLAB, 7), /bay \/ item 2: not an object/],
  ['an item with no name', bay({ box: SLAB.box }), /bay \/ item 1: no name/],
  ['an empty group', bay(), /shape, bay: the group is empty/],
  [
    'a group that is no list',
    [{ name: 'bay', group: SLAB }],
    /shape, bay: the group is not a list/
  ],
  [
    'a label that is not a text',
    bay({ ...SLAB, label: 7 }),
    /bay \/ slab: the label is not a text/
  ],
  [
    'a basis there is none of',
    bay({ ...SLAB, basis: 'seen' }),
    /bay \/ slab: the basis "seen" is not one of measured, photo, drawing, guess, generated/
  ],
  ['9 deep', [nested(9)], /g1 \/ g2 .*\/ g8 \/ slab: nested 9 deep, 8 at most$/m],
  [
    '5,001 solids',
    bay(...Array.from({ length: 5001 }, () => SLAB)),
    /shape: comes to 5001 solids, 5000 at most$/m
  ],
  [
    'a box with no size in a group',
    bay({ ...SLAB, box: [0, 0, 5, 1, 1, 5] }),
    /bay \/ slab: the box has no size/
  ],
  [
    'numbers in quotes',
    bay({ ...SLAB, box: [0, 0, 5, 1, 1, 'top'] }),
    /bay \/ slab: the sum "top": no name "top": there are no floors here/
  ]
];

describe('the problems of version 3', () => {
  it.each(BAD)('names the problem: %s', (_, solids, message) => {
    expect(problemsOf(solids)).toMatch(message);
  });

  it('tells each once, and nothing of the solids while an item is not well formed', () => {
    expect(problemsOf([{ ...SLAB, box: 7, label: 7 }])).toBe(
      'shape, slab: the label is not a text'
    );
    expect(problemsOf([{ ...SLAB, box: 7 }])).toBe('shape, slab: the box is not six numbers');
  });

  it('is told of nesting without end', () => {
    expect(problemsOf([nested(5000)])).toMatch(/^shape, .*: nested 9 deep, 8 at most$/);
  });

  it('knows no key `described`, and none of the shape but its solids', () => {
    const file = written([SLAB], { described: { solids: [SLAB] } });
    expect(shapeProblems(file)).toEqual(['unknown key "described"']);
    const more = written([], { shape: { solids: [SLAB], cuts: [] } });
    expect(shapeProblems(more)).toEqual(['shape: unknown key "cuts"']);
  });

  it('keeps label and groups out of version 2', () => {
    const old = (solid: object) => shapeProblems(written([solid], { format: 'sfh-shape/2' }));
    expect(old({ ...SLAB, label: 'slab' })).toEqual(['shape, slab: unknown key "label"']);
    expect(old({ name: 'bay', group: [SLAB] })[0]).toMatch(/needs one of levels, box or bar$/);
  });

  it('refuses version 1, and names both versions it reads', () => {
    const problems = shapeProblems(written([SLAB], { format: 'sfh-shape/1' }));
    expect(problems).toEqual([
      expect.stringMatching(/"sfh-shape\/1", and only sfh-shape\/2 and sfh-shape\/3 are read/)
    ]);
  });
});

it('imports nothing of Node', () => {
  const folder = 'pipeline/lib/towers/items';
  const entries = ['form', 'write-out', 'text', 'place', 'sums'].map(
    (name) => `${folder}/${name}.ts`
  );
  const files = importClosure(ROOT, entries);
  expect(files.filter((file) => !/^(pipeline\/lib\/towers\/items|src)\//.test(file))).toEqual([]);
  // a built-in is in no closure
  const importsNode = (file: string) => /['"]node:/.test(readFileSync(resolve(ROOT, file), 'utf8'));
  expect(files.filter(importsNode)).toEqual([]);
});
