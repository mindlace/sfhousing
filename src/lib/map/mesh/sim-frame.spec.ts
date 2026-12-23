import { describe, expect, it } from 'vitest';
import { MAPLIBRE_EXTENT } from './types';
import { SIM_Q, cellInView, frameOf, toFrame } from './sim-frame';

const LNG0 = -122.45;
const LAT0 = 37.75;
const M_LNG = 87913.4;
const M_LAT = 111195;
/** A closed square ring `m` metres a side from (LNG0, LAT0), as lng/lat pairs. */
const square = (m: number, lng = LNG0, lat = LAT0) =>
  Float64Array.from([
    lng,
    lat,
    lng + m / M_LNG,
    lat,
    lng + m / M_LNG,
    lat + m / M_LAT,
    lng,
    lat + m / M_LAT,
    lng,
    lat
  ]);
/** Metres per tile unit at z15, latitude 37.75. */
const M_PER_UNIT = (40075016.686 * Math.cos((37.75 * Math.PI) / 180)) / 2 ** 15 / MAPLIBRE_EXTENT;

describe('frameOf', () => {
  it('puts a 3 km box inside int16 at under 6 cm a step', () => {
    const f = frameOf(square(3000), 50);
    expect(f.tile.z).toBe(15);
    expect(f.scale * M_PER_UNIT).toBeLessThan(0.06);
    const [qx0, qy0] = toFrame(f, LNG0, LAT0);
    const [qx1, qy1] = toFrame(f, LNG0 + 3000 / M_LNG, LAT0 + 3000 / M_LAT);
    for (const q of [qx0, qy0, qx1, qy1]) expect(Math.abs(q)).toBeLessThanOrEqual(SIM_Q);
    expect([f.lowM, f.topM]).toEqual([0, 50]);
  });

  it('toFrame round-trips through the frame to within half a step', () => {
    const ring = square(2000);
    const f = frameOf(ring, 10);
    const lng = LNG0 + 1234 / M_LNG;
    const lat = LAT0 + 777 / M_LAT;
    const [qx, qy] = toFrame(f, lng, lat);
    expect(Number.isInteger(qx) && Number.isInteger(qy)).toBe(true);
    // back to tile units, then to metres from the tile-unit of the same point
    const [rx, ry] = toFrame(f, lng + 1e-9, lat + 1e-9);
    expect(Math.abs(rx - qx) + Math.abs(ry - qy)).toBeLessThanOrEqual(1);
    const n = 2 ** 15;
    const ux = ((lng + 180) / 360) * n;
    const r = (lat * Math.PI) / 180;
    const uy = ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n;
    const tx = (ux - f.tile.x) * MAPLIBRE_EXTENT;
    const ty = (uy - f.tile.y) * MAPLIBRE_EXTENT;
    expect(Math.abs(f.ox + qx * f.scale - tx)).toBeLessThanOrEqual(f.scale / 2 + 1e-6);
    expect(Math.abs(f.oy + qy * f.scale - ty)).toBeLessThanOrEqual(f.scale / 2 + 1e-6);
  });
});

describe('cellInView', () => {
  const f = frameOf(square(100), 30);
  const ox = f.ox;
  it('a box behind the camera or past fogEndW is out; one corner in view is in', () => {
    const inView = new Float64Array(16);
    // x = (px - ox)/8192, w = 1: the box is centred on the screen
    inView[0] = 1 / 8192;
    inView[12] = -ox / 8192;
    inView[5] = 1 / 8192;
    inView[13] = -f.oy / 8192;
    inView[15] = 1;
    expect(cellInView(inView, f, 0)).toBe(true);
    // past fogEndW: w = 1 is farther than a fog end of 0.5
    expect(cellInView(inView, f, 0.5)).toBe(false);
    expect(cellInView(inView, f, 2)).toBe(true);
    // behind the camera: w <= 0 at every corner
    const behind = Float64Array.from(inView);
    behind[15] = -1;
    expect(cellInView(behind, f, 0)).toBe(false);
    // off to the side: every corner has clip x > w
    const aside = Float64Array.from(inView);
    aside[12] = (-ox + 100_000) / 8192;
    expect(cellInView(aside, f, 0)).toBe(false);
  });

  it('keeps a sim cell standing at 270 m', () => {
    // y = z / 100 - 3.5: the view (y from -1 to 1) spans 250 to 450 m
    const m = new Float64Array(16);
    m[9] = 1 / 100;
    m[13] = -3.5;
    m[15] = 1;
    expect(cellInView(m, f, 0)).toBe(false);
    const standing = frameOf(square(100), 300, 270);
    expect([standing.lowM, standing.topM]).toEqual([270, 300]);
    expect(cellInView(m, standing, 0)).toBe(true);
    // wholly over the view, though its box down to sea level would cross it
    const over = frameOf(square(100), 600, 460);
    expect(cellInView(m, over, 0)).toBe(false);
    // under sea level: w = 5 + z / 10 is 3 at its foot
    const low = Float64Array.from([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.1, 0, 0, 0, 5]);
    expect(cellInView(low, frameOf(square(100), 30), 4)).toBe(false);
    expect(cellInView(low, frameOf(square(100), 30, -20), 4)).toBe(true);
  });
});
