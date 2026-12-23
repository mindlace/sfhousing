import { describe, expect, it } from 'vitest';
import { groundAt } from '$lib/data/ground-codec';
import { lngLatToGrid } from '$lib/data/mesh-grid';
import { hillGrid, offset } from '../test/hill-grid';
import { farGroundM } from './far';

describe('farGroundM', () => {
  it('is the ground itself on an even slope', () => {
    const g = hillGrid((e, n) => 100 + e / 4 - n / 6);
    for (const [e, n] of [
      [0, 0],
      [131, -77],
      [-300, 240]
    ]) {
      const at = offset(e, n);
      expect(Math.abs(farGroundM(g, ...lngLatToGrid(...at)) - groundAt(g, ...at))).toBeLessThan(
        0.2
      );
    }
  });

  it('levels a cliff over about 80 m each way', () => {
    const g = hillGrid((e) => (e < 0 ? 0 : 80));
    const at = (e: number) => farGroundM(g, ...lngLatToGrid(...offset(e, 0)));
    expect(at(-170)).toBe(0);
    expect(at(170)).toBe(80);
    expect(at(5)).toBeGreaterThan(5);
    expect(at(5)).toBeLessThan(75);
    // never a step
    for (let e = -160; e < 160; e += 4) {
      expect(at(e + 4)).toBeGreaterThanOrEqual(at(e));
      expect(at(e + 4) - at(e)).toBeLessThan(8);
    }
  });

  it('holds its edge past the grid', () => {
    const g = hillGrid(() => 40);
    expect(farGroundM(g, ...lngLatToGrid(...offset(-5000, 9000)))).toBe(40);
  });
});
