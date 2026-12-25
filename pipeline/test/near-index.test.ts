import { describe, expect, it } from 'vitest';
import { boundsOf, NearIndex, polygonsOf } from '../lib/near-index';

describe('NearIndex', () => {
  const index = new NearIndex<string>(10);
  index.add('a', [-25, -5, 25, 5], 'long');
  index.add('b', [30, 0, 35, 5], 'right');
  index.add('b', [-5, 200, 5, 210], 'far');

  it('gives what meets a box once, however many cells and boxes it fills, less those named', () => {
    expect(index.near([[-30, -10, 29, 10]], [])).toEqual(['long']);
    expect(
      index
        .near(
          [
            [-30, -10, 0, 10],
            [20, 0, 30, 3]
          ],
          []
        )
        .sort()
    ).toEqual(['long', 'right']);
    expect(index.near([[20, 0, 30, 3]], ['a'])).toEqual(['right']);
    expect(index.near([], [])).toEqual([]);
  });

  it('passes over what shares a cell and does not meet the box', () => {
    expect(index.near([[36, 6, 39, 9]], [])).toEqual([]);
  });
});

describe('boundsOf', () => {
  it('is the box round the points, wider by what is asked', () => {
    const line: [number, number][] = [
      [3, 1],
      [-2, 7]
    ];
    expect(boundsOf(line)).toEqual([-2, 1, 3, 7]);
    expect(boundsOf(line, 2)).toEqual([-4, -1, 5, 9]);
  });
});

describe('polygonsOf', () => {
  it('reads a polygon and several, and nothing else', () => {
    const ring = [
      [0, 0],
      [1, 0],
      [0, 1],
      [0, 0]
    ];
    const of = (type: string, coordinates: unknown) =>
      polygonsOf(JSON.stringify({ type, coordinates }));
    expect(of('Polygon', [ring, ring])).toEqual([[ring, ring]]);
    expect(of('MultiPolygon', [[ring], [ring]])).toEqual([[ring], [ring]]);
    expect(of('LineString', ring)).toBeNull();
  });
});
