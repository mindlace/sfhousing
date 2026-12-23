// The ground under a pixel on a real map with terrain, through the drawn frame's matrix.
import { afterEach, expect, it } from 'vitest';
import { metersPerPixel } from '../height/labels';
import { hillGrid, RUSSIAN_HILL } from '../test/hill-grid';
import { mountMeshMap, type MeshMap } from '../mesh/test/gpu-map';
import { groundAtPixel } from './pixel';

let open: MeshMap | null = null;
afterEach(() => {
  open?.destroy();
  open = null;
});

/** Pitch 70 on 1200 x 800: the horizon at sea level is row 28.8. */
async function mount(heightAt: (eastM: number, northM: number) => number, zoom: number) {
  const m = await mountMeshMap({
    camera: { center: RUSSIAN_HILL, zoom, pitch: 70, bearing: 0 },
    size: [1200, 800],
    terrain: hillGrid(heightAt, { spanM: 4000 })
  });
  open = m;
  await m.settle();
  return {
    m,
    at: (y: number) => groundAtPixel(m.map, 600, y, (p) => m.layer!.clipOf(p))
  };
}

it('finds the ground in every row below the horizon, and none above', async () => {
  const { m, at } = await mount(() => 0, 15.5);
  expect([10, 26].map(at)).toEqual([null, null]);
  for (let y = 42; y < 800; y += 16) {
    const g = at(y)!;
    expect(Math.abs(m.map.project(g.lngLat).y - y)).toBeLessThan(3);
  }
});

it('finds a peak that stands over the horizon', async () => {
  const peak = (e: number, n: number) => 10 + 270 * Math.exp(-(e * e + (n - 1000) ** 2) / 90_000);
  const { m, at } = await mount(peak, 17);
  for (const y of [10, 26]) {
    const g = at(y)!;
    expect(Math.abs(m.map.project(g.lngLat).y - y)).toBeLessThan(3);
    expect(g.groundM).toBeGreaterThan(100);
    const eyeM = m.layer!.clipOf([...g.lngLat, g.groundM])![3] * metersPerPixel(17);
    expect(eyeM).toBeGreaterThan(1000);
    expect(eyeM).toBeLessThan(1400);
  }
});
