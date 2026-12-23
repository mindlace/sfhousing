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
function drawnM(
  g: GroundGrid,
  at: [number, number],
  samples: number,
  pixels: number,
  alone = false
): number {
  const [x, y] = lngLatToGrid(...at).map((v) => v / 2 ** 5 / samples / pixels);
  const within = (v: number, place: number) => {
    const first = Math.floor((place * pixels) / 256) * 256;
    return alone ? Math.min(Math.max(v, first), first + 255) : v;
  };
  const pixelM = (px: number, py: number): number => {
    const [col, row] = [within(px, x), within(py, y)];
    let [sum, count] = [0, 0];
    for (let sy = row * samples; sy < (row + 1) * samples; sy++)
      for (let sx = col * samples; sx < (col + 1) * samples; sx++) {
        const [i, j] = [sx - g.x0, sy - g.y0];
        if (i < 0 || j < 0 || i >= g.width || j >= g.height) continue;
        sum += g.dm[j * g.width + i] / 10;
        count++;
      }
    return sum / count;
  };
  const cornerM = (cx: number, cy: number): number =>
    (pixelM(cx - 1, cy - 1) + pixelM(cx, cy - 1) + pixelM(cx - 1, cy) + pixelM(cx, cy)) / 4;
  const [i, j] = [Math.floor(x), Math.floor(y)];
  const [u, v] = [x - i, y - j];
  const corner = (a: number, b: number) => cornerM((i + a) * pixels, (j + b) * pixels);
  const [nw, se] = [corner(0, 0), corner(1, 1)];
  if (v >= u) return nw + (corner(0, 1) - nw) * v + (se - corner(0, 1)) * u;
  return nw + (corner(1, 0) - nw) * u + (se - corner(1, 0)) * v;
}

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

  it.each([
    ['level 11', 16, 1],
    ['level 10', 32, 1],
    ['level 10 on the mesh of a zoom 10 tile', 32, 2]
  ])('is never over the ground as drawn: %s', (_, samples, pixels) => {
    const g = hillGrid((e, n) => (e + n / 3 < 0 ? 0 : 80), { spanM: 2400 });
    const over: number[] = [];
    for (let e = -400; e <= 400; e += 37)
      for (let n = -400; n <= 400; n += 41) {
        const at = offset(e, n);
        over.push(farGroundM(g, ...lngLatToGrid(...at)) - drawnM(g, at, samples, pixels));
      }
    expect(Math.max(...over)).toBeLessThan(0.01);
  });

  it.each([
    ['level 11', 16, 1],
    ['level 10', 32, 1],
    ['level 10 on the mesh of a zoom 10 tile', 32, 2]
  ])('is under a tile drawn with no neighbour at its level: %s', (_, samples, pixels) => {
    // the edge of two zoom 10 tiles, along the city's south
    const at: [number, number] = [-122.4673, 37.71859];
    const over: number[] = [];
    for (const side of [1, -1]) {
      const g = hillGrid((e, n) => (side * n < 20 ? 0 : 80), { at, spanM: 2400 });
      for (let e = -100; e <= 100; e += 37)
        for (let n = -400; n <= 400; n += 11) {
          const place = offset(e, n, at);
          over.push(
            farGroundM(g, ...lngLatToGrid(...place)) - drawnM(g, place, samples, pixels, true)
          );
        }
    }
    expect(Math.max(...over)).toBeLessThan(0.01);
  });

  it('levels a cliff, with no step', () => {
    const g = hillGrid((e) => (e < 0 ? 0 : 80), { spanM: 2400 });
    const at = (e: number) => farGroundM(g, ...lngLatToGrid(...offset(e, 0)));
    expect(at(-400)).toBe(0);
    expect(at(400)).toBe(80);
    expect(at(60)).toBeGreaterThan(5);
    expect(at(60)).toBeLessThan(75);
    for (let e = -400; e < 400; e += 4) {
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
