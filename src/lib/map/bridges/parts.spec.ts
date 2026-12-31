import { describe, expect, it } from 'vitest';
import { BridgeBuilder, type Pair, type PartKind, type Point } from './parts';
import { crossesBox, isInside, onlyParts, volume, unmatchedEdges } from './test/surface';

const made = (kind: PartKind, draw: (b: BridgeBuilder) => void) => {
  const b = new BridgeBuilder().part('one', kind);
  draw(b);
  return b.finish();
};

/** Each vertex less its offset from the part's axis. */
const axisOf = (mesh: ReturnType<typeof made>): number[][] =>
  Array.from({ length: mesh.positions.length / 3 }, (_, v) =>
    [0, 1, 2].map((c) => mesh.positions[v * 3 + c] - mesh.thin.axis[v * 4 + c])
  );

const BENT: Point[] = [
  [0, 0, 0],
  [5, 0, 1],
  [10, 0, 0]
];

/** Turns level and climbs. */
const TURNED: Point[] = [
  [0, 0, 0],
  [5, 0, 1],
  [9, 3, 1],
  [9, 9, 0]
];

/** Paths that bend through upright: `bar`'s own level side turns about between their segments. */
const THROUGH_UP: [string, Point[]][] = [
  [
    'leans over',
    [
      [0, 0, 0],
      [0.5, 0, 10],
      [0, 0, 20]
    ]
  ],
  [
    'starts upright',
    [
      [0, 0, 0],
      [0, 0, 10],
      [1, 0, 20]
    ]
  ]
];

const lengthOf = (path: Point[]): number =>
  path.slice(1).reduce((sum, to, k) => sum + Math.hypot(...to.map((v, c) => v - path[k][c])), 0);

/** Whether just off each triangle along its turn is outside, and just behind it inside. */
const facesOutward = (mesh: ReturnType<typeof made>): boolean =>
  Array.from({ length: mesh.indices.length / 3 }, (_, t) => {
    const [a, b, c] = [0, 1, 2].map((i) => {
      const v = mesh.indices[t * 3 + i] * 3;
      return [mesh.positions[v], mesh.positions[v + 1], mesh.positions[v + 2]];
    });
    const [e, f] = [b, c].map((to) => to.map((v, k) => v - a[k]));
    const normal = [0, 1, 2].map((k) => {
      const [i, j] = [(k + 1) % 3, (k + 2) % 3];
      return e[i] * f[j] - e[j] * f[i];
    });
    const off = (by: number): Point => {
      const [x, y, z] = [0, 1, 2].map(
        (k) => (a[k] + b[k] + c[k]) / 3 + (by * normal[k]) / Math.hypot(...normal)
      );
      return [x, y, z];
    };
    return !isInside(mesh, off(1e-3)) && isInside(mesh, off(-1e-3));
  }).every(Boolean);

describe('BridgeBuilder shapes', () => {
  it.each<[string, number, (b: BridgeBuilder) => void]>([
    ['box', 24, (b) => b.box([0, 2], [0, 3], [0, 4])],
    ['box, given backwards', 24, (b) => b.box([2, 0], [-3, 0], [4, 0])],
    [
      'prism, clockwise',
      6,
      (b) =>
        b.prism(
          [
            [0, 0],
            [0, 2],
            [2, 0]
          ],
          0,
          3
        )
    ],
    ['taper', 28 / 3, (b) => b.taper({ x: [0, 2], y: [0, 2] }, 0, { x: [0, 1], y: [0, 1] }, 4)],
    [
      'extrude with a hollow',
      10,
      (b) =>
        b.extrude(
          [
            [0, 0],
            [3, 0],
            [3, 2],
            [2, 2],
            [2, 1],
            [0, 1]
          ],
          0,
          2.5
        )
    ],
    [
      'ring',
      32,
      (b) =>
        b.ring(
          [
            [0, 0],
            [6, 0],
            [6, 6],
            [0, 6]
          ],
          [
            [1, 1],
            [5, 1],
            [5, 5],
            [1, 5]
          ],
          0,
          1.6
        )
    ],
    [
      'bar, level',
      6,
      (b) =>
        b.bar(
          [
            [0, 0, 0],
            [6, 0, 0]
          ],
          1,
          1
        )
    ],
    [
      'bar, upright',
      6,
      (b) =>
        b.bar(
          [
            [0, 0, 0],
            [0, 0, 6]
          ],
          1,
          1
        )
    ]
  ])('%s is closed and faces outward', (_, cubicM, draw) => {
    const mesh = made('solid', draw);
    expect(unmatchedEdges(mesh)).toBe(0);
    expect(volume(mesh)).toBeCloseTo(cubicM, 3);
  });

  it('a bent bar and a tube are closed', () => {
    const bar = made('solid', (b) => b.bar(BENT, 1, 0.6));
    expect(unmatchedEdges(bar)).toBe(0);
    // mitred: the section times the path's length
    expect(volume(bar)).toBeCloseTo(0.6 * 2 * Math.sqrt(26), 3);
    const tube = made('solid', (b) => b.tube(BENT, 0.5));
    expect(unmatchedEdges(tube)).toBe(0);
    const expected = 2.598 * 0.25 * 2 * Math.sqrt(26);
    expect(Math.abs(volume(tube) / expected - 1)).toBeLessThan(0.01);
  });

  it('a thin vertex less its offset lies on the axis', () => {
    const mesh = made('cable', (b) =>
      b.tube(
        [
          [0, 0, 0],
          [10, 0, 0]
        ],
        0.462
      )
    );
    for (const [, y, z] of axisOf(mesh)) {
      expect(Math.abs(y)).toBeLessThan(1e-5);
      expect(Math.abs(z)).toBeLessThan(1e-5);
    }
    expect(mesh.thin.axis[3]).toBeCloseTo(0.462, 6);
    expect(new Set(mesh.thin.leastPx)).toEqual(new Set([1.5]));
  });

  it('a bar 0.9 by 0.6 has half width 0.3', () => {
    const mesh = made('truss', (b) => b.bar(BENT, 0.9, 0.6));
    expect(mesh.thin.axis[3]).toBeCloseTo(0.3, 6);
    expect(new Set(mesh.thin.leastPx)).toEqual(new Set([1]));
  });

  // the wide side ends 0.25 past the thin one: half of what one is wider than the other
  it.each([
    ['across', 0.9, 0.4, 3.25, 3],
    ['deep', 0.4, 0.9, 3, 3.25]
  ])('a bar wide %s is widened as far one way as the other', (_, acrossM, deepM, toY, toZ) => {
    const { positions, thin } = made('truss', (b) =>
      b.bar(
        [
          [0, 0, 0],
          [10, 0, 0]
        ],
        acrossM,
        deepM
      )
    );
    // as the shader moves a vertex, for a least width of 6 m
    const widened = Array.from({ length: positions.length / 3 }, (_, v) => {
      const grow = 3 / thin.axis[v * 4 + 3];
      return [0, 1, 2].map((c) => positions[v * 3 + c] + thin.axis[v * 4 + c] * (grow - 1));
    });
    const most = (c: number) => Math.max(...widened.map((at) => Math.abs(at[c])));
    expect(most(1)).toBeCloseTo(toY, 5);
    expect(most(2)).toBeCloseTo(toZ, 5);
  });

  it('a solid part has no thin data', () => {
    const mesh = made('solid', (b) => {
      b.box([0, 1], [0, 1], [0, 1]);
      b.bar(BENT, 1, 1);
    });
    expect(mesh.thin.axis.length).toBe((mesh.positions.length / 3) * 4);
    expect(mesh.thin.leastPx.length).toBe(mesh.positions.length / 3);
    expect(mesh.thin.axis.every((v) => v === 0)).toBe(true);
    expect(mesh.thin.leastPx.every((v) => v === 0)).toBe(true);
  });

  it('faint parts come last, and the ropes after the rest of them', () => {
    const b = new BridgeBuilder();
    for (const kind of ['rope', 'solid', 'truss', 'cable'] as const)
      b.part(kind, kind).box([0, 1], [0, 1], [0, 1]);
    const mesh = b.finish();
    expect(mesh.parts.map((p) => p.kind)).toEqual(['solid', 'cable', 'truss', 'rope']);
    expect(mesh.thin.faintFrom).toBe(mesh.parts[2].from);
    expect(mesh.thin.ropesFrom).toBe(mesh.parts[3].from);
    let next = 0;
    for (const part of mesh.parts) {
      expect(part.from).toBe(next);
      next += part.count;
    }
    expect(next).toBe(mesh.indices.length);
    expect(unmatchedEdges(mesh)).toBe(0);
    expect(volume(mesh)).toBeCloseTo(4, 3);
  });

  it.each<[string, PartKind, 'none' | 'all', 'none' | 'all']>([
    ['a solid part', 'solid', 'none', 'none'],
    ['a truss', 'truss', 'all', 'none'],
    ['a rope', 'rope', 'all', 'all']
  ])('%s alone says where its faint parts and ropes begin', (_, kind, faint, ropes) => {
    const mesh = made(kind, (b) => b.box([0, 1], [0, 1], [0, 1]));
    const from = { none: mesh.indices.length, all: 0 };
    expect(mesh.thin.faintFrom).toBe(from[faint]);
    expect(mesh.thin.ropesFrom).toBe(from[ropes]);
  });

  it('a loft given upper outline first faces outward', () => {
    const at = (z: number): Point[] => [
      [0, 0, z],
      [2, 0, z],
      [2, 3, z],
      [0, 3, z]
    ];
    const mesh = made('solid', (b) => b.loft(at(4), at(0)));
    expect(unmatchedEdges(mesh)).toBe(0);
    expect(volume(mesh)).toBeCloseTo(24, 3);
  });

  it.each(THROUGH_UP)('a tube that %s holds its shape', (_, path) => {
    const mesh = made('solid', (b) => b.tube(path, 0.5));
    expect(unmatchedEdges(mesh)).toBe(0);
    expect(facesOutward(mesh)).toBe(true);
    expect(Math.abs(volume(mesh) / (2.598 * 0.25 * lengthOf(path)) - 1)).toBeLessThan(0.01);
  });

  it.each(THROUGH_UP)('a bar that %s throws', (_, path) => {
    expect(() => made('solid', (b) => b.bar(path, 0.9, 0.6))).toThrow('bridge part one: ');
  });

  it('a bar through upright draws with a level side given as up', () => {
    const [, path] = THROUGH_UP[0];
    const mesh = made('solid', (b) => b.bar(path, 0.9, 0.6, [0, 1, 0]));
    expect(facesOutward(mesh)).toBe(true);
    expect(volume(mesh)).toBeCloseTo(0.54 * lengthOf(path), 3);
  });

  it('a tube has normals square to the bisector of a bend', () => {
    const mesh = made('solid', (b) =>
      b.tube(
        [
          [0, 0, 0],
          [10, 0, 5],
          [20, 0, 0]
        ],
        0.5
      )
    );
    // the six vertices of the middle node's ring, after the first node's
    for (let v = 6; v < 12; v++) {
      expect(mesh.positions[v * 3]).toBeCloseTo(10, 0);
      expect(mesh.normals[v * 3]).toBeCloseTo(0, 5);
    }
  });

  it.each<[string, Point[]]>([
    ['one point', [[0, 0, 0]]],
    [
      'a point twice in a row',
      [
        [0, 0, 0],
        [5, 0, 0],
        [5, 0, 0],
        [9, 0, 0]
      ]
    ]
  ])('a path of %s throws', (_, path) => {
    expect(() => made('solid', (b) => b.bar(path, 1, 1))).toThrow('bridge part one: ');
    expect(() => made('solid', (b) => b.tube(path, 0.5))).toThrow('bridge part one: ');
  });

  // the wide side of a flat bar is 0.15 past its thin one's; a mitre stretches that a little
  it.each<[string, Point[], number, (b: BridgeBuilder, path: Point[]) => void]>([
    ['a bar bent', BENT, 0.151, (b, path) => b.bar(path, 0.9, 0.6)],
    ['a bar turned', TURNED, 0.17, (b, path) => b.bar(path, 0.9, 0.6)],
    ['a square bar bent', BENT, 1e-5, (b, path) => b.bar(path, 0.6, 0.6)],
    ['a square bar turned', TURNED, 1e-5, (b, path) => b.bar(path, 0.6, 0.6)],
    ['a tube bent', BENT, 1e-5, (b, path) => b.tube(path, 0.3)],
    ['a tube turned', TURNED, 1e-5, (b, path) => b.tube(path, 0.3)]
  ])('%s has every vertex less its offset on a node', (_, path, within, draw) => {
    const mesh = made('brace', (b) => draw(b, path));
    for (const at of axisOf(mesh)) {
      const off = path.map((node) => Math.hypot(...node.map((v, c) => v - at[c])));
      expect(Math.min(...off)).toBeLessThan(within);
    }
    const halves = mesh.thin.axis.filter((_, i) => i % 4 === 3);
    expect(new Set(halves)).toEqual(new Set([Math.fround(0.3)]));
  });

  it('a name comes once', () => {
    const b = new BridgeBuilder().part('one', 'solid');
    expect(() => b.part('one', 'solid')).toThrow('bridge part one: twice');
  });
});

describe('surface checks', () => {
  const two = () => {
    const b = new BridgeBuilder().part('boxes', 'solid');
    b.box([0, 2], [0, 2], [0, 2]);
    b.box([1, 3], [1, 3], [1, 3]);
    b.part('bar', 'truss').bar(
      [
        [10, 0, 0],
        [16, 0, 0]
      ],
      1,
      1
    );
    return b.finish();
  };

  it('is inside where solids of a part overlap', () => {
    expect(isInside(two(), [1.5, 1.4, 1.3])).toBe(true);
    expect(isInside(two(), [0.5, 0.4, 0.3])).toBe(true);
    expect(isInside(two(), [5, 1.4, 1.3])).toBe(false);
  });

  it('counts the triangles that reach into a box, not those that touch it', () => {
    const crossing = (x: Pair, y: Pair, z: Pair) => crossesBox(two(), { x, y, z });
    // the bar runs through it, with no corner inside: two triangles on each of its four sides
    expect(crossing([12, 13], [-2, 2], [-2, 2])).toBe(8);
    expect(crossing([12, 13], [0.5, 2], [-2, 2])).toBe(0);
    expect(crossing([12, 13], [-0.2, 0.2], [-0.2, 0.2])).toBe(0);
    expect(crossing([-1, 0.5], [0.5, 0.6], [0.5, 0.6])).toBeGreaterThan(0);
  });

  it('keeps one part with its data', () => {
    const bar = onlyParts(two(), ['bar']);
    expect(bar.parts).toEqual([{ name: 'bar', kind: 'truss', from: 0, count: 36 }]);
    expect(bar.thin.faintFrom).toBe(0);
    expect(bar.thin.ropesFrom).toBe(36);
    expect(volume(bar)).toBeCloseTo(6, 3);
    expect(bar.thin.axis[3]).toBeCloseTo(0.5, 6);
    expect(bar.thin.leastPx.length).toBe(bar.positions.length / 3);
    expect(() => onlyParts(two(), ['rope'])).toThrow('rope');
  });

  it('keeps where the ropes begin', () => {
    const b = new BridgeBuilder();
    for (const kind of ['solid', 'rope', 'truss'] as const)
      b.part(kind, kind).box([0, 1], [0, 1], [0, 1]);
    const mesh = b.finish();
    const fromOf = (names: string[]) => {
      const { faintFrom, ropesFrom } = onlyParts(mesh, names).thin;
      return [faintFrom, ropesFrom];
    };
    expect(fromOf(['solid', 'truss', 'rope'])).toEqual([36, 72]);
    expect(fromOf(['solid', 'rope'])).toEqual([36, 36]);
    expect(fromOf(['solid', 'truss'])).toEqual([36, 72]);
    expect(fromOf(['solid'])).toEqual([36, 36]);
  });
});
