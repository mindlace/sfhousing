import { describe, expect, it } from 'vitest';
import type { Ring } from '../geom/frame';
import type { Massing } from '../geom/massing';
import { rect } from '../test/fixtures';
import { cornerCount } from './outline';

const column = (ring: Ring, topM = 9.3): Massing['columns'][number] => ({ rings: [ring], topM });
const JOG: Ring = [
  [0, 0],
  [20, 0],
  [20, 10],
  [20 - 0.5, 10],
  [19.5, 20],
  [0, 20]
];
const BIG_JOG: Ring = [
  [0, 0],
  [20, 0],
  [20, 10],
  [18, 10],
  [18, 20],
  [0, 20]
];

describe('corners of the outline', () => {
  it('counts a rectangle as 4 and a jog of 2 m as 6', () => {
    expect(cornerCount({ columns: [column(rect(0, 0, 20, 20))] })).toBeCloseTo(4, 6);
    expect(cornerCount({ columns: [column(BIG_JOG)] })).toBeCloseTo(6, 6);
  });

  it('does not count a jog of 0.5 m', () => {
    expect(cornerCount({ columns: [column(JOG)] })).toBeCloseTo(4, 6);
  });

  it('counts the same with extra points on straight walls, or starting at another vertex', () => {
    const dense: Ring = [
      [0, 0],
      [5, 0],
      [10, 0],
      [20, 0],
      [20, 5],
      [20, 10],
      [18, 10],
      [18, 15],
      [18, 20],
      [9, 20],
      [0, 20],
      [0, 8]
    ];
    expect(cornerCount({ columns: [column(dense)] })).toBeCloseTo(6, 6);
    for (let k = 1; k < BIG_JOG.length; k++)
      expect(
        cornerCount({ columns: [column([...BIG_JOG.slice(k), ...BIG_JOG.slice(0, k)])] })
      ).toBeCloseTo(6, 6);
  });

  it('counts holes, leaves out rings under 4 m² and ground under one story, and joins touching columns', () => {
    const court = { rings: [rect(0, 0, 20, 20), rect(5, 5, 15, 15).reverse()], topM: 9.3 };
    expect(cornerCount({ columns: [court] })).toBeCloseTo(8, 6);
    expect(
      cornerCount({ columns: [column(rect(0, 0, 20, 20)), column(rect(30, 0, 31.5, 1.5))] })
    ).toBeCloseTo(4, 6);
    expect(cornerCount({ columns: [column(rect(0, 0, 20, 20), 1)] })).toBe(0);
    // two columns of different tops that touch along a wall are one outline of 4 corners
    expect(
      cornerCount({ columns: [column(rect(0, 0, 10, 20), 9.3), column(rect(10, 0, 20, 20), 12.4)] })
    ).toBeCloseTo(4, 6);
  });
});
