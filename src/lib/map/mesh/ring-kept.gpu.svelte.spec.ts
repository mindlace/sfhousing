// The ring is worked out afresh only when something it depends on changed. In a file of its own:
// vi.mock spies on ./tiles for every test in the file.
import { afterEach, expect, it, vi } from 'vitest';
import { mountMeshMap, type MeshMap } from './test/gpu-map';
import { tilesAhead } from './tiles';

vi.mock('./tiles', { spy: true });

let open: MeshMap | null = null;
afterEach(() => {
  open?.destroy();
  open = null;
});

it('a still view keeps its ring, and a moved camera has another worked out', async () => {
  const center: [number, number] = [-122.4, 37.79];
  const camera = { center, zoom: 15, pitch: 45, bearing: 20 };
  open = await mountMeshMap({ camera, layerOptions: { ahead: true } });
  await open.settle();
  await open.frame();
  const calls = vi.mocked(tilesAhead).mock.calls.length;
  expect(calls).toBeGreaterThan(0);
  for (let i = 0; i < 5; i++) await open.frame();
  expect(tilesAhead).toHaveBeenCalledTimes(calls);
  open.map.jumpTo({ center: [center[0] + 0.0001, center[1]] });
  await open.frame();
  expect(vi.mocked(tilesAhead).mock.calls.length).toBeGreaterThan(calls);
});
