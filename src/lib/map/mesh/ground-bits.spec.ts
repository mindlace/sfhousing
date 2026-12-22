import { describe, expect, it } from 'vitest';
import { groundAt } from '$lib/data/ground-codec';
import { hillGrid, offset } from '../test/hill-grid';
import { GROUND_BITS_LOW_M, groundInTile, readGroundBits, writeGroundBits } from './ground-bits';
import { lngLatToTile } from './test/fixture-tiles';
import { STRIDE } from './types';

const twoVertices = () => new DataView(new ArrayBuffer(2 * STRIDE));

describe('ground bits', () => {
  it.each([
    [-12, -3],
    [0, 0],
    [281.4, 282.9],
    [349.5, -60]
  ])('keeps %f and %f to 0.05 m', (standM, groundM) => {
    const dv = twoVertices();
    writeGroundBits(dv, STRIDE, standM, groundM);
    const back = readGroundBits(dv, STRIDE);
    expect(Math.abs(back.standM - standM)).toBeLessThanOrEqual(0.05);
    expect(Math.abs(back.groundM - groundM)).toBeLessThanOrEqual(0.05);
  });

  it('writes bytes 8 to 10 of its own vertex only', () => {
    const dv = twoVertices();
    writeGroundBits(dv, STRIDE, 349.5, 349.5);
    const written = [...new Uint8Array(dv.buffer)].flatMap((b, i) => (b ? [i] : []));
    expect(written).toEqual([STRIDE + 8, STRIDE + 9, STRIDE + 10]);
  });

  it('holds a height past either end at that end', () => {
    const dv = twoVertices();
    writeGroundBits(dv, 0, 399.2, -80);
    expect(readGroundBits(dv, 0)).toEqual({ standM: 349.5, groundM: GROUND_BITS_LOW_M });
  });
});

describe('groundInTile', () => {
  const g = hillGrid((e, n) => 100 + 30 * Math.sin(e / 70) + 20 * Math.cos(n / 50));

  it.each([
    [12, 4096],
    [13, 4096],
    [14, 16384],
    [15, 8192]
  ])('is groundAt, in and past a z%i tile', (z, extent) => {
    const n = 2 ** z;
    let worst = 0;
    // the last places are past the grid, where both hold its edge
    for (let e = -900; e <= 900; e += 47)
      for (let k = -900; k <= 900; k += 61) {
        const [lng, lat] = offset(e, k);
        const t = lngLatToTile(offset(0, 0), z);
        const x = (((lng + 180) / 360) * n - t.x) * extent;
        const mercatorY = 0.5 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / (2 * Math.PI);
        const y = (mercatorY * n - t.y) * extent;
        worst = Math.max(worst, Math.abs(groundInTile(g, t, extent, x, y) - groundAt(g, lng, lat)));
      }
    expect(worst).toBeLessThan(1e-4);
  });
});
