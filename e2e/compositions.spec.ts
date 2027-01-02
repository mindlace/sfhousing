import { expect, test } from '@playwright/test';
import { gotoEditor, type Win } from './helpers/sharing';

// One height: src/lib/map/fixtures/composition-district.spec.ts holds the district at every other.
test('elevated composition district at 20 floors', async ({ page }, info) => {
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await gotoEditor(page);
  const result = await page.evaluate(async () => {
    const map = (window as Win).__sfhMap!;
    const result = await map.loadCompositionDistrict(42, 20);
    await new Promise<void>((resolve) => {
      map.map!.once('idle', () => resolve());
      map.map!.jumpTo({ center: [-122.4194, 37.7749], zoom: 16.3, pitch: 55, bearing: -20 });
    });
    return result;
  });
  expect(result.parcels).toBeGreaterThan(40);
  await page.waitForFunction(() => ((window as Win).__sfhMap!.snapshot()?.pending ?? 1) === 0);
  const totals = await page.evaluate(() => (window as Win).__sfhMap!.generatedParcels());
  expect(totals).toHaveLength(result.parcels);
  expect(totals.every((p) => p.units > 0)).toBe(true);
  await page.getByTestId('map-root').screenshot({ path: info.outputPath('district-20.png') });
});
