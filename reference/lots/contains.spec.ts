import { describe, expect, it } from 'vitest';
import { contains } from './contains';
import type { Outline } from './file';

const ring = (x0: number, y0: number, x1: number, y1: number): number[] => [
  x0,
  y0,
  x1,
  y0,
  x1,
  y1,
  x0,
  y1,
  x0,
  y0
];

const holey: Outline = {
  blklot: '0001001',
  mapblklot: '0001001',
  bbox: [0, 0, 30, 10],
  polygons: [[ring(0, 0, 10, 10), ring(4, 4, 6, 6)], [ring(20, 0, 30, 10)]]
};

describe('contains', () => {
  it('finds a point inside, outside, in a hole and in a second polygon', () => {
    expect(contains(holey, 2, 2)).toBe(true);
    expect(contains(holey, 15, 5)).toBe(false);
    expect(contains(holey, 50, 50)).toBe(false);
    expect(contains(holey, 5, 5)).toBe(false);
    expect(contains(holey, 25, 5)).toBe(true);
  });

  it('counts a point on an edge or a corner as inside', () => {
    expect(contains(holey, 0, 5)).toBe(true);
    expect(contains(holey, 10, 10)).toBe(true);
    expect(contains(holey, 5, 0)).toBe(true);
    expect(contains(holey, 4, 5)).toBe(true); // the hole's edge
    expect(contains(holey, 30, 10)).toBe(true);
  });
});
