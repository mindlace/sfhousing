import { describe, expect, it } from 'vitest';
import { unmatchedEdges } from '../../../../massing/test/mesh-checks';
import { BridgeBuilder } from './parts';
import { isInside } from './test/surface';
import { truss } from './truss';

const SECTION = {
  chordAcrossM: 1.05,
  topDeepM: 1.15,
  bottomDeepM: 1.08,
  webAcrossM: 0.9,
  postM: 0.5,
  diagonalM: 0.75
};

describe('truss', () => {
  it('has a chord above and below, a post at each node and a diagonal in each panel', () => {
    const b = new BridgeBuilder().part('truss', 'truss');
    truss(b, {
      nodes: [
        { u: 0, top: true },
        { u: 7.6, top: false },
        { u: 15.2, top: true }
      ],
      topAt: (u) => [u, 0, 0],
      bottomAt: (u) => [u, 0, -7.7],
      section: SECTION
    });
    const mesh = b.finish();
    expect(unmatchedEdges(mesh)).toBe(0);
    const zs = mesh.positions.filter((_, i) => i % 3 === 2);
    expect(Math.min(...zs)).toBeGreaterThanOrEqual(-7.7 - 0.54 - 1e-3);
    expect(Math.max(...zs)).toBeLessThanOrEqual(0.575 + 1e-3);
    expect(mesh.indices.length / 3).toBe(100);
    // a post is 0.5 along by 0.9 across
    expect(isInside(mesh, [7.6 + 0.2, 0.4, -2])).toBe(true);
    expect(isInside(mesh, [7.6 + 0.3, 0.4, -2])).toBe(false);
    // the diagonals run from the top at 0 to the bottom at 7.6 and up to the top at 15.2
    expect(isInside(mesh, [3.8, 0, -3.85])).toBe(true);
    expect(isInside(mesh, [11.4, 0, -3.85])).toBe(true);
  });
});
