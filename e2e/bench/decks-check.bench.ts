// bench:map bridge pictures: the bridge decks at the places where a fault has shown or is likely,
// light and dark, for a person to look at. Apart from ground-check.bench.ts, which already takes
// about 27 minutes. Asserts only that the map stands on terrain and draws the decks.
// Needs a live dataset: SFH_BENCH_DATASET=<v> npm run bench:map -- 'decks-check\.bench'
import { expect, test, type Page } from '@playwright/test';
import type { SfhMapDebug } from '../../src/lib/map/debug';
import { newVisitor } from '../helpers/game';
import { meshSettled } from '../helpers/mesh';

type Win = Window & { __sfhMap?: SfhMapDebug };

const DATASET = process.env.SFH_BENCH_DATASET;

interface Place {
  name: string;
  center: [number, number];
  bearing: number;
  /** Where the place shows; the views' own zooms when left out. */
  zooms?: number[];
}
const PLACES: Place[] = [
  { name: 'golden-gate-from-the-city', center: [-122.4783, 37.8185], bearing: -15 },
  { name: 'golden-gate-north-end', center: [-122.4797, 37.8305], bearing: 0 },
  { name: 'bay-bridge-west', center: [-122.379, 37.7985], bearing: 130 },
  { name: 'bay-bridge-yerba-buena', center: [-122.366, 37.8105], bearing: 30 },
  { name: 'bay-bridge-east', center: [-122.348, 37.818], bearing: 20 },
  // the decks stop here and the basemap's road goes on
  { name: 'bay-bridge-grid-edge', center: [-122.3328, 37.8232], bearing: 60 },
  { name: 'bay-bridge-approach', center: [-122.3935, 37.7865], bearing: -30 },
  { name: 'central-freeway', center: [-122.4165, 37.77], bearing: 10 },
  { name: '101-280-interchange', center: [-122.4045, 37.7345], bearing: 0 },
  { name: '280-mariposa', center: [-122.3925, 37.764], bearing: -20 },
  { name: '280-two-levels', center: [-122.3995, 37.7401], bearing: -30 },
  { name: '101-over-blanken', center: [-122.3955, 37.7109], bearing: 20 },
  { name: 'geary-under-fillmore', center: [-122.4331, 37.7843], bearing: 80, zooms: [15.5, 17.9] },
  { name: 'third-street-bridge', center: [-122.389, 37.777], bearing: 30, zooms: [15.5, 17] },
  { name: 'daly-city-bart', center: [-122.4695, 37.7055], bearing: -20 },
  { name: 'john-daly-overpass', center: [-122.47094, 37.70513], bearing: -40, zooms: [15.5, 18] },
  { name: 'alcatraz-walk', center: [-122.42197, 37.82709], bearing: 0, zooms: [17.8] }
];
const VIEWS: { theme: 'light' | 'dark'; pitch: number; zooms: number[] }[] = [
  { theme: 'light', pitch: 60, zooms: [12.2, 13, 14, 15.5, 17] },
  { theme: 'light', pitch: 70, zooms: [13, 17] },
  { theme: 'dark', pitch: 60, zooms: [12.2, 13, 14, 17] }
];

test.skip(!DATASET, 'needs a live dataset (fixture-0 has no bridges of note)');

async function jump(page: Page, camera: Omit<Place, 'name'> & { zoom: number; pitch: number }) {
  const { center, bearing, zoom, pitch } = camera;
  await page.evaluate((c) => (window as Win).__sfhMap!.map!.jumpTo(c), {
    center,
    bearing,
    zoom,
    pitch
  });
  await expect
    .poll(() => page.evaluate(() => (window as Win).__sfhMap!.map!.areTilesLoaded()), {
      message: "the map's tiles load",
      timeout: 60_000
    })
    .toBe(true);
  await meshSettled(page, 60_000);
}

for (const { theme, pitch, zooms } of VIEWS)
  test(`bridges, ${theme}, pitch ${pitch}`, async ({ page }, info) => {
    test.setTimeout(600_000);
    await page.emulateMedia({ colorScheme: theme });
    await newVisitor(page);
    await page.goto('/');
    await expect(page.getByTestId('map-root')).toHaveAttribute('data-state', 'ready', {
      timeout: 60_000
    });
    await page.waitForFunction(() => !!(window as Win).__sfhMap?.map?.getLayer('mesh-lots'));
    for (const place of PLACES)
      for (const zoom of place.zooms ?? zooms) {
        await jump(page, { ...place, zoom, pitch });
        // a flat map or one with no decks would give pictures of nothing
        const drawn = await page.evaluate(() => {
          const hook = (window as Win).__sfhMap!;
          return { terrain: !!hook.map!.getTerrain(), decks: hook.meshStats()!.decks };
        });
        expect(drawn.terrain, `${place.name} z${zoom}: terrain`).toBe(true);
        expect(drawn.decks, `${place.name} z${zoom}: decks`).toBeGreaterThan(0);
        await page.screenshot({
          path: info.outputPath(`${place.name}-z${zoom}-p${pitch}-${theme}.png`),
          animations: 'disabled'
        });
      }
  });
