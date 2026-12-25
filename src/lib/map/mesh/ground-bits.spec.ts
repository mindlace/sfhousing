import { describe, expect, it } from 'vitest';
import { groundAt, type GroundGrid } from '$lib/data/ground-codec';
import { lngLatToGrid } from '$lib/data/mesh-grid';
import { farGroundM } from '../ground/far';
import { FAR_FOOT_M } from '../ground/stand';
import { hillGrid, offset } from '../test/hill-grid';
import {
  GROUND_BITS_LOW_M,
  groundInTile,
  readGroundBits,
  standVertices,
  writeGroundBits
} from './ground-bits';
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

describe('standVertices', () => {
  const tile = lngLatToTile(offset(0, 0), 15);
  const extent = 8192;
  /** Two vertices at one place, a foot and 9 m up. */
  const wallAt = (eastM: number) => {
    const [lng, lat] = offset(eastM, 0);
    const [gx, gy] = lngLatToGrid(lng, lat);
    const dv = twoVertices();
    for (const [v, up] of [0, 90].entries()) {
      dv.setInt16(v * STRIDE, Math.round(gx - tile.x * extent), true);
      dv.setInt16(v * STRIDE + 2, Math.round(gy - tile.y * extent), true);
      dv.setUint16(v * STRIDE + 4, up, true);
    }
    return { dv, drawnM: (g: GroundGrid) => farGroundM(g, gx, gy) };
  };

  it('ends a wall 10 m under its lowest ground', () => {
    // so wide that the ground drawn far off is the slope itself here
    const grid = hillGrid((e) => 100 + e / 4, { spanM: 6000 });
    const { dv } = wallAt(20);
    standVertices(dv, 0, 2, { groundM: 105, groundMinM: 103 }, { grid, tile, extent });
    expect(readGroundBits(dv, 0).standM).toBe(93);
    expect(readGroundBits(dv, STRIDE).standM).toBe(105);
  });

  it('ends a wall over a cliff under the ground its far tiles draw', () => {
    const grid = hillGrid((e) => (e < 0 ? 0 : 80));
    const { dv, drawnM } = wallAt(10);
    standVertices(dv, 0, 2, { groundM: 80, groundMinM: 80 }, { grid, tile, extent });
    expect(drawnM(grid)).toBeLessThan(70);
    expect(Math.abs(readGroundBits(dv, 0).standM - (drawnM(grid) - FAR_FOOT_M))).toBeLessThan(0.1);
    expect(readGroundBits(dv, STRIDE).standM).toBe(80);
  });
});
