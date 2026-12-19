// The dev hook for trying a model on a lot (window.__sfhMap.models, src/lib/map/debug.ts): a
// same-origin glb drawn in place of a lot's box through the city layer, and taken off again; and
// one standing in for a timeline project (SimBuildings' project models), picked as the project.
// Runs against the VITE_E2E build; the glb is e2e/fixtures/models/test-tower.glb (two unit boxes,
// a copy of src/lib/map/mesh/fixtures/two-boxes.glb), served at /models/test-tower.glb.
import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { packTimedCell } from '../src/lib/map/pack-timed';
import type { TimelineUpdate } from '../src/lib/map/types';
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

// A footprint-only pipeline project ~44 m east of the fixture building at LOT (as
// SimMap.timeline.svelte.spec.ts's picking tests), and a spot 44 m south of it for its model.
const FP: LngLat = [AT.center[0] + 0.0005, AT.center[1]];
const FP_DAY = 21000;
const MODEL_AT: LngLat = [FP[0], FP[1] - 0.0004];
/** Metres to degrees here. */
const M_LNG = 1 / 88_000;
const M_LAT = 1 / 111_000;
const project: TimelineUpdate = {
  revision: 0,
  cells: [
    packTimedCell('e2e-model', [
      {
        schedule: {
          projectId: 'fx-model',
          origin: 'pipeline',
          parcelIds: ['9100001'],
          pathway: 'discretionary',
          entered: { filed: 20800 },
          end: { kind: 'open' },
          revisions: [{ day: 20800, units: 10, stories: null }],
          existingUnits: 0,
          multiPhase: false,
          phase: null
        },
        massings: [
          {
            footprint: [
              [FP[0] - 0.0001, FP[1] - 0.00008],
              [FP[0] + 0.0001, FP[1] - 0.00008],
              [FP[0] + 0.0001, FP[1] + 0.00008],
              [FP[0] - 0.0001, FP[1] + 0.00008]
            ]
          }
        ],
        pickParcelId: '9100001'
      }
    ])
  ],
  removedCells: [],
  demolish: []
};

/** The timeline project a click at `ll` (on the ground) would pick, through SimMap's pick. */
const partAt = (page: Page, ll: LngLat) =>
  page.evaluate((ll) => {
    const hook = (window as Win).__sfhMap!;
    const p = hook.map!.project(ll);
    return hook.timelinePartAt(p.x, p.y)?.projectId ?? null;
  }, ll);

test('a project model stands in for a timeline project and picks as it', async ({ page }) => {
  await page.route('**/models/test-tower.glb', (r) =>
    r.fulfill({ status: 200, contentType: 'model/gltf-binary', body: MODEL })
  );
  await gotoEditor(page);
  await jumpAndIdle(page, { center: FP, zoom: 18, pitch: 0, bearing: 0 });
  await meshSettled(page);
  await page.evaluate(
    ([u, day]) => {
      const hook = (window as Win).__sfhMap!;
      hook.setTime(day);
      hook.applyTimeline(u);
    },
    [project, FP_DAY] as const
  );
  await expect
    .poll(() => page.evaluate(() => (window as Win).__sfhMap!.timelineSnapshot()?.pending ?? -1))
    .toBe(0);
  await meshSettled(page);
  expect(await page.evaluate(() => (window as Win).__sfhMap!.simStats())).toMatchObject({
    cells: 1,
    pending: 0
  });
  // The project's massing picks as it; the spot for its model is not the project's yet.
  await expect.poll(() => partAt(page, FP)).toBe('fx-model');
  // Box A of the glb (1 m, x 0..1 east, y -1..0 north) at scale 10: its top is over this point.
  const onModel: LngLat = [MODEL_AT[0] + 5 * M_LNG, MODEL_AT[1] - 5 * M_LAT];
  expect(await partAt(page, onModel)).toBeNull();
  const bare = await triangles(page);

  await page.evaluate(
    (anchor) =>
      (window as Win).__sfhMap!.models.assignProject('fx-model', '/models/test-tower.glb', {
        anchor,
        scale: 10
      }),
    MODEL_AT
  );
  // One instance of two 12-triangle boxes joins the drawn triangles.
  await expect.poll(() => triangles(page)).toBe(bare + 24);
  await expect.poll(() => partAt(page, onModel)).toBe('fx-model');
  // The massing draws nothing in its place: its footprint no longer picks.
  await expect.poll(() => partAt(page, FP)).toBeNull();
});
