import { describe, expect, it } from 'vitest';
import { groundAt, type GroundGrid } from '$lib/data/ground-codec';
import { lngLatToGrid } from '$lib/data/mesh-grid';
import { hillGrid, offset } from '../test/hill-grid';
import { farGround, farGroundM, holdFarGround } from './far';

/**
 * The ground MapLibre draws from `samples`-wide pixels over a mesh of `pixels` of them a square: a
 * corner is the mean of the four pixels round it, a square two triangles split north-west to
 * south-east. `alone`: with no neighbour at its level, a tile holds the pixels at its edge. Read
 * from the grid itself, a place at a time.
 */
function drawnOver(
  g: GroundGrid,
  samples: number,
  pixels: number,
  alone = false
): (gx: number, gy: number) => number {
  const means = new Map<string, number>();
  const meanM = (col: number, row: number): number => {
    const key = `${col},${row}`;
    const known = means.get(key);
    if (known !== undefined) return known;
    let [sum, count] = [0, 0];
    for (let sy = row * samples; sy < (row + 1) * samples; sy++)
      for (let sx = col * samples; sx < (col + 1) * samples; sx++) {
        const [i, j] = [sx - g.x0, sy - g.y0];
        if (i < 0 || j < 0 || i >= g.width || j >= g.height) continue;
        sum += g.dm[j * g.width + i] / 10;
        count++;
      }
    means.set(key, sum / count);
    return sum / count;
  };
  return (gx, gy) => {
    const [x, y] = [gx, gy].map((v) => v / 2 ** 5 / samples / pixels);
    const within = (v: number, place: number) => {
      const first = Math.floor((place * pixels) / 256) * 256;
      return alone ? Math.min(Math.max(v, first), first + 255) : v;
    };
    const pixelM = (px: number, py: number): number => meanM(within(px, x), within(py, y));
    const cornerM = (cx: number, cy: number): number =>
      (pixelM(cx - 1, cy - 1) + pixelM(cx, cy - 1) + pixelM(cx - 1, cy) + pixelM(cx, cy)) / 4;
    const [i, j] = [Math.floor(x), Math.floor(y)];
    const [u, v] = [x - i, y - j];
    const corner = (a: number, b: number) => cornerM((i + a) * pixels, (j + b) * pixels);
    const [nw, se] = [corner(0, 0), corner(1, 1)];
    if (v >= u) return nw + (corner(0, 1) - nw) * v + (se - corner(0, 1)) * u;
    return nw + (corner(1, 0) - nw) * u + (se - corner(1, 0)) * v;
  };
}

/** The levels of the terrain source, and the mesh of a tile at its lowest zoom. */
const DRAWN: [string, number, number][] = [
  ['level 11', 16, 1],
  ['level 10', 32, 1],
  ['level 10, two pixels a square', 32, 2],
  ['level 9', 64, 1],
  ['level 8', 128, 1],
  ['level 8 on the mesh of a zoom 8 tile', 128, 2]
];

describe('farGroundM', () => {
  it('is the ground itself on an even slope', () => {
    const g = hillGrid((e, n) => 100 + e / 4 - n / 6, { spanM: 6000 });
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

  it.each(DRAWN)('is never over the ground as drawn: %s', (_, samples, pixels) => {
    const g = hillGrid((e, n) => (e + n / 3 < 0 ? 0 : 80), { spanM: 6000 });
    const drawn = drawnOver(g, samples, pixels);
    const over: number[] = [];
    for (let e = -400; e <= 400; e += 37)
      for (let n = -400; n <= 400; n += 41) {
        const at = lngLatToGrid(...offset(e, n));
        over.push(farGroundM(g, ...at) - drawn(...at));
      }
    expect(Math.max(...over)).toBeLessThan(0.01);
  });

  it.each(DRAWN)(
    'is under a tile drawn with no neighbour at its level: %s',
    (_, samples, pixels) => {
      // the edge of two zoom 8 tiles, along the city's south
      const at: [number, number] = [-122.4673, 37.71859];
      const over: number[] = [];
      for (const side of [1, -1]) {
        const g = hillGrid((e, n) => (side * n < 20 ? 0 : 80), { at, spanM: 6000 });
        const drawn = drawnOver(g, samples, pixels, true);
        for (let e = -100; e <= 100; e += 37)
          for (let n = -400; n <= 400; n += 11) {
            const place = lngLatToGrid(...offset(e, n, at));
            over.push(farGroundM(g, ...place) - drawn(...place));
          }
      }
      expect(Math.max(...over)).toBeLessThan(0.01);
    }
  );

  it('far.ts is at or under the mesh of levels 8 and 9 at every corner', () => {
    // hills and cuts smaller than the coarse pixels
    const heightAt = (e: number, n: number) =>
      60 + 50 * Math.sin(e / 90) * Math.cos(n / 130) + (Math.abs(e - n) < 60 ? -40 : 0);
    const g = hillGrid(heightAt, { spanM: 6000 });
    const far = farGround(g);
    for (const [name, samples, pixels] of DRAWN.slice(3)) {
      const drawn = drawnOver(g, samples, pixels);
      const over: number[] = [];
      for (let j = 0; j < far.height; j++)
        for (let i = 0; i < far.width; i++) {
          // a level 11 corner in samples; past 1.5 km from the edge no pixel is off the grid
          const [x, y] = [(far.x0 + i) * 16, (far.y0 + j) * 16];
          const edge = Math.min(x - g.x0, y - g.y0, g.x0 + g.width - x, g.y0 + g.height - y);
          if (edge < 400) continue;
          over.push(far.metres[j * far.width + i] - drawn(x * 32, y * 32));
        }
      expect(over.length, name).toBeGreaterThan(2000);
      expect(Math.max(...over), name).toBeLessThan(0.01);
    }
  });

  it('levels a cliff, with no step', () => {
    const g = hillGrid((e) => (e < 0 ? 0 : 80), { spanM: 8000 });
    const at = (e: number) => farGroundM(g, ...lngLatToGrid(...offset(e, 0)));
    // a pixel of level 8 is 484 m, and a square of its mesh up to two
    expect(at(-1500)).toBe(0);
    expect(at(1500)).toBe(80);
    expect(at(400)).toBeGreaterThan(5);
    expect(at(400)).toBeLessThan(75);
    for (let e = -1500; e < 1500; e += 4) {
      expect(at(e + 4)).toBeGreaterThanOrEqual(at(e));
      expect(at(e + 4) - at(e)).toBeLessThan(8);
    }
  });

  it('reads the far ground a grid was given, and makes none', () => {
    const made = farGround(hillGrid(() => 40));
    const g = hillGrid(() => 90);
    holdFarGround(g, made);
    expect(farGround(g)).toBe(made);
    expect(farGroundM(g, ...lngLatToGrid(...offset(0, 0)))).toBe(40);
  });

  it('holds its edge past the grid', () => {
    const g = hillGrid(() => 40);
    expect(farGroundM(g, ...lngLatToGrid(...offset(-5000, 9000)))).toBe(40);
  });
});
