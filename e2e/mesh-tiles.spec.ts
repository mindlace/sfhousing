// The existing buildings drawn from the dataset's prebuilt mesh tiles (manifest `meshTiles`) at
// z14 and z15, and the buildings tiles standing in when the mesh archive fails. fixture-0 names
// mesh-tiles.pmtiles in its manifest. Hover tooltips need a mouse: chromium project only.
import { expect, test, type Page } from '@playwright/test';
import { meshSettled, meshStats } from './helpers/mesh';
import { gotoEditor, jumpAndIdle, projectToPage, type LngLat } from './helpers/sharing';

// Fixture parcel 3512014 (e2e/fixtures/data/fixture-0/parcels/50_25.json): label point and a
// 60 m existing building.
const PARCEL_3512014: LngLat = [-122.4179679, 37.7601348];
const CAMERA = { center: PARCEL_3512014, zoom: 15, pitch: 0, bearing: 0 };
const MESH_ARCHIVE = '**/data/fixture-0/mesh-tiles.pmtiles';

const tip = (page: Page) => page.getByTestId('map-root').getByRole('tooltip');
const buildingsBanner = (page: Page) =>
  page
    .getByRole('status')
    .filter({ hasText: "Existing buildings couldn't load. Generated buildings still work." });

async function openAtLot(page: Page): Promise<void> {
  await gotoEditor(page);
  await jumpAndIdle(page, CAMERA);
  await meshSettled(page);
}

test.describe('mesh tiles', () => {
  // eslint-disable-next-line playwright/no-skipped-test
  test.skip(({ isMobile }) => isMobile, 'chromium project only');

  test('existing buildings draw from mesh tiles at z15 and keep their tooltip', async ({
    page
  }) => {
    await openAtLot(page);
    const stats = await meshStats(page);
    expect(stats.meshTiles).toBeGreaterThan(0);
    expect(stats.meshFallbacks).toBe(0);
    const [x, y] = await projectToPage(page, PARCEL_3512014);
    await page.mouse.move(x, y, { steps: 5 });
    await expect(tip(page)).toContainText('Parcel 3512014');
    await expect(tip(page)).toContainText('Existing building');
  });

  test('a failing mesh archive falls back to the buildings tiles', async ({ page }) => {
    await page.route(MESH_ARCHIVE, (r) => r.abort());
    await openAtLot(page);
    const s = await meshStats(page);
    expect([s.meshTiles, s.meshFallbacks > 0, s.tilesLoaded > 0]).toEqual([0, true, true]);
    const [x, y] = await projectToPage(page, PARCEL_3512014);
    await page.mouse.move(x, y, { steps: 5 });
    await expect(tip(page)).toContainText('Parcel 3512014');
    await expect(tip(page)).toContainText('Existing building');
    await expect(buildingsBanner(page)).toHaveCount(0);
  });
});
