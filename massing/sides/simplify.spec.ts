import { describe, expect, it } from 'vitest';
import type { Pt } from '../geom/frame';
import { keptVertices } from './simplify';

describe('keptVertices', () => {
  it('takes out a vertex near the line through its neighbours', () => {
    const path: Pt[] = [
      [0, 0],
      [10, 0.2],
      [20, 0]
    ];
    expect(keptVertices(path, false, 0.25)).toEqual([0, 2]);
  });

  it('keeps a needle that doubles back along its neighbours line, however thin', () => {
    // the vertex at (30, 0) lies on the line through (0, 0) and (10, 0), 20 m beyond the segment
    const ring: Pt[] = [
      [0, 0],
      [30, 0],
      [10, 0],
      [10, 20],
      [0, 20]
    ];
    expect(keptVertices(ring, true, 0.25)).toContain(1);
  });

  it('never takes out a pinned vertex', () => {
    const path: Pt[] = [
      [0, 0],
      [8, 0],
      [20, 0]
    ];
    expect(keptVertices(path, false, 0.25, [false, true, false])).toEqual([0, 1, 2]);
  });
});
