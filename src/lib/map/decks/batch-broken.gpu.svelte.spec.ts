// A deck program that fails to compile: its own file, because vi.mock replaces ./shaders for every
// test in the file.
import { expect, it, vi } from 'vitest';
import { createMapGround } from '../ground/map-ground';
import { createLotRuntime } from '../mesh/lot-control';
import { lightUniform, tokenRgb } from '../mesh/look';
import { coreWorker } from '../mesh/test/core-worker';
import { mountMeshMap } from '../mesh/test/gpu-map';
import { groundBody } from '../mesh/test/ground-vertices';
import { deckThrough, decksBody } from '../test/decks';
import { hillGrid, RUSSIAN_HILL as AT, square } from '../test/hill-grid';

vi.mock('./shaders', async (importOriginal) => {
  const real = await importOriginal<typeof import('./shaders')>();
  return { ...real, DECK_VERTEX_SHADER: `${real.DECK_VERTEX_SHADER}\nthis is not glsl;\n` };
});

it('a broken deck program says once that the decks failed, and the buildings still draw', async () => {
  const ground = createMapGround({ terrain: 't', ground: 'g' });
  const deck = deckThrough([
    [-60, 40],
    [60, 40]
  ]);
  const urls = [await groundBody(hillGrid(() => 0)), await decksBody([deck])].map((body) =>
    URL.createObjectURL(new Blob([body]))
  );
  const failed: string[] = [];
  const m = await mountMeshMap({
    fog: false,
    camera: { center: AT, zoom: 17, pitch: 0, bearing: 0 },
    runtime: createLotRuntime({ ground }),
    layerOptions: {
      meshArchiveUrl: 'mesh',
      ground,
      groundUrl: urls[0],
      decksUrl: urls[1],
      onDecksFailed: (message) => failed.push(message),
      createWorker: coreWorker([{ key: 'A', ring: square(0, 0, 40), heightM: 20, groundM: 0 }])
    }
  });
  await expect.poll(() => failed).toHaveLength(1);
  await m.settle();
  await m.frame();
  expect(failed).toEqual([expect.stringMatching(/^bridge decks shader/)]);
  expect(m.layer!.stats().decks).toBe(0);
  // a lit roof
  const { dir } = lightUniform(undefined, 0);
  expect(dir[2]).toBeGreaterThan(0.9);
  const existing = tokenRgb('light', 'existing').map((v) => 255 * v);
  const land = tokenRgb('light', 'land').map((v) => 255 * v);
  const [roof, beside] = [m.pixelAt(AT, 20), m.pixelAt([AT[0], AT[1] + 40 / 111_000], 0)];
  expect(Math.abs(roof[0] - existing[0])).toBeLessThan(Math.abs(roof[0] - land[0]));
  expect(Math.abs(beside[0] - land[0])).toBeLessThanOrEqual(1);
  m.destroy();
  for (const url of urls) URL.revokeObjectURL(url);
});
