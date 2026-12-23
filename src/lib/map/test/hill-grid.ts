// Test only: a ground grid made from a formula in metres round a place.
import type { GroundGrid } from '$lib/data/ground-codec';
import { M_PER_DEG_LAT, M_PER_DEG_LNG } from '$lib/plan/geometry';

export const RUSSIAN_HILL: [number, number] = [-122.4187, 37.8015];
/** Zoom 15 pixels across the world, as the codec's. */
const WORLD_PIXELS = 2 ** 23;

/** The lng/lat that many metres east and north of `at`. */
export function offset(eastM: number, northM: number, at = RUSSIAN_HILL): [number, number] {
  return [at[0] + eastM / M_PER_DEG_LNG, at[1] + northM / M_PER_DEG_LAT];
}

/** A closed square ring of `sideM` round the point that many metres from `at`. */
export function square(
  eastM: number,
  northM: number,
  sideM: number,
  at = RUSSIAN_HILL
): [number, number][] {
  const h = sideM / 2;
  return [
    [-h, -h],
    [-h, h],
    [h, h],
    [h, -h],
    [-h, -h]
  ].map(([e, n]) => offset(eastM + e, northM + n, at));
}

const pixelX = (lng: number) => ((lng + 180) / 360) * WORLD_PIXELS;
const pixelY = (lat: number) =>
  (0.5 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / (2 * Math.PI)) * WORLD_PIXELS;
const lngOf = (px: number) => (px / WORLD_PIXELS) * 360 - 180;
const latOf = (py: number) =>
  (Math.atan(Math.sinh(Math.PI * (1 - (2 * py) / WORLD_PIXELS))) * 180) / Math.PI;

/** `heightAt` (metres from the centre) sampled as the pipeline's grid is, to the decimetre. */
export function hillGrid(
  heightAt: (eastM: number, northM: number) => number,
  { at = RUSSIAN_HILL, spanM = 1200 }: { at?: [number, number]; spanM?: number } = {}
): GroundGrid {
  const [west, south] = offset(-spanM / 2, -spanM / 2, at);
  const [east, north] = offset(spanM / 2, spanM / 2, at);
  const x0 = Math.floor(pixelX(west));
  const y0 = Math.floor(pixelY(north));
  const width = Math.ceil(pixelX(east)) - x0;
  const height = Math.ceil(pixelY(south)) - y0;
  const dm = new Int16Array(width * height);
  for (let j = 0; j < height; j++) {
    const northM = (latOf(y0 + j + 0.5) - at[1]) * M_PER_DEG_LAT;
    for (let i = 0; i < width; i++) {
      const eastM = (lngOf(x0 + i + 0.5) - at[0]) * M_PER_DEG_LNG;
      dm[j * width + i] = Math.round(10 * heightAt(eastM, northM));
    }
  }
  return { x0, y0, width, height, dm };
}
