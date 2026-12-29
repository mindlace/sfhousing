import { describe, expect, it } from 'vitest';
import { unmatchedEdges } from '../../../../massing/test/mesh-checks';
import { BridgeBuilder, type PartKind, type Point } from './parts';
import { isInside, onlyParts, volume } from './test/surface';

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

  it('faint parts come last', () => {
    const b = new BridgeBuilder();
    for (const kind of ['rope', 'solid', 'truss', 'cable'] as const)
      b.part(kind, kind).box([0, 1], [0, 1], [0, 1]);
    const mesh = b.finish();
    expect(mesh.parts.map((p) => p.kind)).toEqual(['solid', 'cable', 'rope', 'truss']);
    expect(mesh.thin.faintFrom).toBe(mesh.parts[2].from);
    let next = 0;
    for (const part of mesh.parts) {
      expect(part.from).toBe(next);
      next += part.count;
    }
    expect(next).toBe(mesh.indices.length);
    expect(unmatchedEdges(mesh)).toBe(0);
    expect(volume(mesh)).toBeCloseTo(4, 3);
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

  it('keeps one part with its data', () => {
    const bar = onlyParts(two(), ['bar']);
    expect(bar.parts).toEqual([{ name: 'bar', kind: 'truss', from: 0, count: 36 }]);
    expect(bar.thin.faintFrom).toBe(0);
    expect(volume(bar)).toBeCloseTo(6, 3);
    expect(bar.thin.axis[3]).toBeCloseTo(0.5, 6);
    expect(bar.thin.leastPx.length).toBe(bar.positions.length / 3);
    expect(() => onlyParts(two(), ['rope'])).toThrow('rope');
  });
});
