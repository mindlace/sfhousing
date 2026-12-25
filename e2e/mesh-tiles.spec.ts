// The existing buildings drawn from the dataset's prebuilt mesh tiles (manifest `meshTiles`) at
// z14 and z15, and the buildings tiles standing in when the mesh archive fails. fixture-0 names
// mesh-tiles.pmtiles in its manifest. Hover tooltips need a mouse: chromium project only.
import { expect, test, type Page } from '@playwright/test';
import { lotView, meshSettled, meshStats } from './helpers/mesh';
import { pixelAt } from './helpers/pixels';
import { gotoEditor, jumpAndIdle, projectToPage, type LngLat, type Win } from './helpers/sharing';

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

  test('a house with a front is selected, hidden and cleared whole', async ({ page }) => {
    // Lot 3512001 (building b01 of the mini): its front faces south, with a bay up to the roof east
    // of its middle and a flight of stairs that stands 2 m out before the wall at its west end.
    // Seen from the south; 3512008, three lots with no building on, has the same ground.
    const HOUSE = '3512001';
    const BAY: LngLat = [-122.4194355, 37.760047];
    const STAIRS: LngLat = [-122.419466, 37.760033];
    const BARE: LngLat = [-122.4186488, 37.760047];
    await gotoEditor(page);
    await jumpAndIdle(page, { center: BAY, zoom: 17, pitch: 60, bearing: 0 });
    await meshSettled(page);
    expect((await meshStats(page)).frontTriangles).toBeGreaterThan(0);

    /** The page point of a place on the ground, or `up` pixels over it. */
    const pointAt = async (at: LngLat, up = 0): Promise<[number, number]> => {
      const [x, y] = await projectToPage(page, at);
      return [x, y - up];
    };
    // 10 px up the screen is some 5 m up the bay
    const bay = await pointAt(BAY, 10);
    const stairs = await pointAt(STAIRS);
    const pressed = ([x, y]: [number, number]) =>
      page.evaluate(
        ([x, y]) => {
          const hook = (window as Win).__sfhMap!;
          const r = hook.map!.getCanvas().getBoundingClientRect();
          return hook.pickAt(x - r.left, y - r.top)?.parcelId ?? null;
        },
        [x, y] as const
      );
    /** How far a point's colour is from the bare lot's, the most of its three channels. */
    const offGround = async ([x, y]: [number, number]): Promise<number> => {
      const ground = await pixelAt(page, ...(await pointAt(BARE)));
      const shown = await pixelAt(page, x, y);
      return Math.max(...shown.map((v, k) => Math.abs(v - ground[k])));
    };

    for (const point of [bay, stairs]) {
      expect(await pressed(point)).toBe(HOUSE);
      expect(await offGround(point)).toBeGreaterThan(8);
    }
    await page.mouse.move(...bay, { steps: 5 });
    await expect(tip(page)).toContainText(`Parcel ${HOUSE}`);

    await page.evaluate(
      (id) => (window as Win).__sfhMap!.lots!.sim.set(id as never, { view: 'cleared' }),
      HOUSE
    );
    expect(await lotView(page, HOUSE)).toBe('cleared');
    await meshSettled(page);
    await page.mouse.move(bay[0] + 1, bay[1]);
    await expect(tip(page)).toBeHidden();
    for (const point of [bay, stairs]) expect(await pressed(point)).toBeNull();
    // the cleared lot's sand lies where the house stood; before it nothing of the front is left
    expect(await offGround(stairs)).toBeLessThanOrEqual(4);
  });
});
