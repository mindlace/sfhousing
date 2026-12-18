// The dev hook for trying a model on a lot (window.__sfhMap.models, src/lib/map/debug.ts): a
// same-origin glb drawn in place of a lot's box through the city layer, and taken off again.
// Runs against the VITE_E2E build; the glb is e2e/fixtures/models/test-tower.glb (two unit boxes,
// a copy of src/lib/map/mesh/fixtures/two-boxes.glb), served at /models/test-tower.glb.
import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { meshSettled } from './helpers/mesh';
import { gotoEditor, jumpAndIdle, type LngLat, type Win } from './helpers/sharing';

const MODEL = readFileSync(new URL('./fixtures/models/test-tower.glb', import.meta.url));
// Fixture parcel 3512014: a 60 m existing building of 8 boxes.
const LOT = '3512014';
const AT = { center: [-122.4179679, 37.7601348] as LngLat, zoom: 17, pitch: 45, bearing: 0 };

const lotState = (page: Page) =>
  page.evaluate((id) => (window as Win).__sfhMap!.lotState(id as never), LOT);

/** The mesh's triangles after a fresh frame. */
const triangles = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const hook = (window as Win).__sfhMap!;
        hook.map!.once('render', () => resolve(hook.meshStats()!.triangles));
        hook.map!.triggerRepaint();
      })
  );

test('the dev hook draws a glb on a lot and removes it', async ({ page }) => {
  await page.route('**/models/test-tower.glb', (r) =>
    r.fulfill({ status: 200, contentType: 'model/gltf-binary', body: MODEL })
  );
  await gotoEditor(page);
  await jumpAndIdle(page, AT);
  await meshSettled(page);
  expect(await lotState(page)).toMatchObject({ view: 'standing', model: null });
  const bare = await triangles(page);

  const model = await page.evaluate(
    (id) =>
      (window as Win).__sfhMap!.models.assign(id as never, '/models/test-tower.glb', {
        bearingDeg: 30
      }),
    LOT
  );
  expect(await lotState(page)).toMatchObject({ view: 'hidden', model });
  // Two boxes of 12 triangles: one instance's triangles join the tiles'.
  await expect.poll(() => triangles(page)).toBe(bare + 24);

  await page.evaluate((id) => (window as Win).__sfhMap!.models.remove(id as never), LOT);
  expect(await lotState(page)).toMatchObject({ view: 'standing', model: null });
  await expect.poll(() => triangles(page)).toBe(bare);
});

test('the dev hook refuses another origin and names a missing file', async ({ page }) => {
  await page.route('**/models/missing.glb', (r) => r.fulfill({ status: 404, body: '' }));
  await gotoEditor(page);
  const errors = await page.evaluate(async () => {
    const models = (window as Win).__sfhMap!.models;
    const reason = (p: Promise<unknown>) =>
      p.then(
        () => 'resolved',
        (e: Error) => e.message
      );
    return [
      await reason(models.load('https://example.com/x.glb')),
      await reason(models.load('/models/missing.glb'))
    ];
  });
  expect(errors[0]).toBe('models: same-origin URLs only');
  expect(errors[1]).toMatch(/^models: http:\/\/localhost:\d+\/models\/missing\.glb: HTTP 404$/);
});
