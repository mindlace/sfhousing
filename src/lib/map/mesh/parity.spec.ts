import { describe, expect, it } from 'vitest';
import { parityStats } from './test/parity';

/** RGBA pixels, alpha 255. */
const px = (...rgb: [number, number, number][]) =>
  new Uint8Array(rgb.flatMap(([r, g, b]) => [r, g, b, 255]));

describe('parityStats', () => {
  it('counts building pixels against the ground and averages the difference', () => {
    const g = px([0, 0, 0], [0, 0, 0]);
    const a = px([255, 255, 255], [0, 0, 0]);
    const b = px([230, 255, 255], [0, 0, 0]);
    expect(parityStats(a, b, g)).toEqual({ meanPct: (25 / 255 / 3) * 100, buildingPx: 1 });
  });

  it('a pixel that differs from the ground in either image is a building pixel', () => {
    const g = px([10, 10, 10], [10, 10, 10], [10, 10, 10]);
    const a = px([10, 10, 10], [100, 10, 10], [15, 15, 15]);
    const b = px([10, 40, 10], [10, 10, 10], [15, 15, 15]);
    // pixel 3 is within the threshold of the ground in both: not counted
    const r = parityStats(a, b, g);
    expect(r.buildingPx).toBe(2);
    expect(r.meanPct).toBeCloseTo(((30 + 90) / 255 / 6) * 100, 10);
  });

  it('no building pixels: mean 0', () => {
    const g = px([1, 2, 3]);
    expect(parityStats(g, g, g)).toEqual({ meanPct: 0, buildingPx: 0 });
  });
});
