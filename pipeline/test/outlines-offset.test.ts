import { describe, expect, it } from 'vitest';
import { translate, type MultiPoly } from '../geom';
import type { Shift } from '../lib/lidar/register';
import {
  isSure,
  localOffsets,
  matchOutlines,
  type SurePlace,
  type Vec
} from '../lib/outlines/offset';

const lShape: MultiPoly = [
  [
    [
      [50000, 20000],
      [50012, 20000],
      [50012, 20008],
      [50006, 20008],
      [50006, 20020],
      [50000, 20020]
    ]
  ]
];
const movedBy = translate;

describe('matchOutlines', () => {
  it('finds a move of 0.8 m east and 0.35 m south to 5 cm', () => {
    const { move, share } = matchOutlines(lShape, movedBy(lShape, 0.8, -0.35))!;
    expect(Math.hypot(move[0] - 0.8, move[1] + 0.35)).toBeLessThanOrEqual(0.05);
    expect(share).toBeGreaterThan(0.98);
  });

  /** A building with one corner at (50000, 20000), its length turned from east. */
  const turned = (length: number, width: number, degrees: number): MultiPoly => {
    const [cos, sin] = [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];
    const corners = [
      [0, 0],
      [length, 0],
      [length, width],
      [0, width]
    ];
    return [[corners.map(([x, y]) => [50000 + x * cos - y * sin, 20000 + x * sin + y * cos])]];
  };

  it.each([
    [40, 8, 15],
    [40, 8, 30],
    [40, 8, 70],
    // 3.6 degrees from north, where only a step along the building itself gains
    [300, 13, 93.6],
    [300, 13, 86.4]
  ])('finds the move of a building of %i x %i m turned %d degrees', (length, width, degrees) => {
    const long = turned(length, width, degrees);
    const { move, share } = matchOutlines(long, movedBy(long, -1.15, 0.28))!;
    expect(Math.hypot(move[0] + 1.15, move[1] - 0.28)).toBeLessThan(0.1);
    expect(share).toBeGreaterThan(0.98);
  });

  it('climbs the same way whatever the order of the ring, its edges equal or a point twice', () => {
    for (const shape of [turned(12, 12, 20), turned(300, 13, 93.6)]) {
      const ring = shape[0][0];
      const city = movedBy(shape, -1.15, 0.28);
      const { move } = matchOutlines(shape, city)!;
      for (const other of [
        ring.toReversed(),
        [...ring.slice(1), ring[0]],
        [ring[2], ring[3], ring[0], ring[1]],
        [ring[0], ring[0], ...ring.slice(1)]
      ])
        expect(matchOutlines([[other]], city)!.move).toEqual(move);
    }
  });

  it('gives the share before the move, and does not move what is in place', () => {
    // 1 m east of 168 m2 that is 20 m deep: 20 m2 of each stands alone
    expect(matchOutlines(lShape, movedBy(lShape, 1, 0))!.shareBefore).toBeCloseTo(148 / 188, 4);
    expect(matchOutlines(lShape, lShape)).toEqual({ move: [0, 0], shareBefore: 1, share: 1 });
  });

  it('gives null when less than half is common, though a move would bring them together', () => {
    expect(matchOutlines(lShape, movedBy(lShape, 6, 0))).toBeNull();
    expect(matchOutlines(lShape, movedBy(lShape, 60, 0))).toBeNull();
  });

  it('takes a courtyard for open ground', () => {
    const square = (at: number, side: number): [number, number][] => [
      [at, at],
      [at + side, at],
      [at + side, at + side],
      [at, at + side]
    ];
    const whole: MultiPoly = [[square(0, 20)]];
    const ring: MultiPoly = [[square(0, 20), square(5, 10)]];
    expect(matchOutlines(whole, ring)!.shareBefore).toBeCloseTo(0.75, 4);
    const { move, share } = matchOutlines(ring, movedBy(ring, -0.4, 0.4))!;
    expect(Math.hypot(move[0] + 0.4, move[1] - 0.4)).toBeLessThanOrEqual(0.05);
    expect(share).toBeGreaterThan(0.98);
  });
});

const place = (x: number, y: number, group: number, offset: Vec): SurePlace => ({
  at: [x, y],
  group,
  offset
});
const far = { id: 'far', at: [90000, -40000] as Vec, group: 1 };

describe('localOffsets', () => {
  it('takes the median of the nearest, without the building itself', () => {
    const sure = [
      place(0, 0, 1, [9, 9]),
      place(1, 0, 2, [1, 0]),
      place(2, 0, 3, [1.2, 0]),
      place(3, 0, 4, [1.1, 0]),
      place(500, 0, 5, [-5, 0])
    ];
    expect(localOffsets([{ id: 'c', at: [0, 0], group: 1 }], sure, 3).get('c')).toEqual([1.1, 0]);
  });

  it('uses the sure places there are when there are fewer than asked for', () => {
    expect(localOffsets([far], [place(0, 0, 9, [1, 0])], 150).get('far')).toEqual([1, 0]);
  });

  it('takes the median east and north apart, the mean of the middle two of an even number', () => {
    const sure = [place(1, 0, 2, [1, 6]), place(2, 0, 3, [3, 2])];
    expect(localOffsets([{ id: 'c', at: [0, 0], group: 1 }], sure, 2).get('c')).toEqual([2, 4]);
  });

  it('has none for an outline with no sure place of another group', () => {
    const c = { id: 'c', at: [0, 0] as Vec, group: 1 };
    expect(localOffsets([c], [place(0, 0, 1, [1, 0])], 3).has('c')).toBe(false);
    expect(localOffsets([c], [], 3).size).toBe(0);
  });

  it('orders equal distances by group number, whatever the order of the places', () => {
    const c = { id: 'c', at: [100, 100] as Vec, group: 1 };
    const sure = [
      place(110, 100, 4, [4, 4]),
      place(100, 110, 2, [2, 2]),
      place(90, 100, 3, [3, 3]),
      place(100, 101, 5, [0, 0])
    ];
    for (const places of [sure, sure.toReversed()])
      expect(localOffsets([c], places, 2).get('c')).toEqual([1, 1]);
  });

  it('finds the same places as a search of them all', () => {
    // a fixed walk over 3 km, denser to the south-west
    const at = (i: number): Vec => [
      3000 * ((i * 0.618034) % 1) ** 2,
      3000 * ((i * 0.754878) % 1) ** 2
    ];
    const sure = Array.from({ length: 600 }, (_, i) =>
      place(...at(i), i, [Math.sin(i), Math.cos(i * 2)])
    );
    const city = Array.from({ length: 200 }, (_, i) => ({
      id: `c${i}`,
      at: i % 2 ? at(i) : ([3000 - 15 * i, 15 * i] as Vec),
      group: i
    }));
    const middle = (xs: number[]) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)];
    const expected = city.map((c): [string, Vec] => {
      const nearest = sure
        .filter((s) => s.group !== c.group)
        .map((s) => ({ s, d: Math.hypot(s.at[0] - c.at[0], s.at[1] - c.at[1]) }))
        .sort((a, b) => a.d - b.d)
        .slice(0, 25);
      return [
        c.id,
        [middle(nearest.map((n) => n.s.offset[0])), middle(nearest.map((n) => n.s.offset[1]))]
      ];
    });
    expect([...localOffsets(city, sure, 25)]).toEqual(expected);
  });
});

const fitOf = (change: Partial<Shift>): Shift => ({
  dx: 0.5,
  dy: 0.1,
  source: 'fit',
  score: 0.4,
  best: 0.4,
  ratio: 0.5,
  sharpX: 0.2,
  sharpY: 0.2,
  atEdge: false,
  flagged: false,
  ...change
});

describe('isSure', () => {
  it('is sure only of a confident fit, one to one, that the City confirms', () => {
    expect(isSure('one', fitOf({ ratio: 0.5 }), 0.8)).toBe(true);
    expect(isSure('split', fitOf({ ratio: 0.5 }), 0.8)).toBe(false);
    expect(isSure('one', fitOf({ ratio: 0.6 }), 0.8)).toBe(false);
    expect(isSure('one', fitOf({ ratio: 0.5 }), 0.79)).toBe(false);
    expect(isSure('one', { ...fitOf({ ratio: 0.5 }), source: 'zero' }, 0.9)).toBe(false);
    expect(isSure('one', null, 0.9)).toBe(false);
    // no other place scores at all: the clearest fit there is
    expect(isSure('one', fitOf({ ratio: 0 }), 0.8)).toBe(true);
  });
});
