// bench:map sim mesh parity (docs/dev/map-perf.md "Sim mesh cases"): the simulated, historic and
// generated buildings and the moved looks as the mesh layer draws them, against deck's cell
// layers, which drew them before (the dev renderer switch, `setBuildingRenderer`). For each shot,
// light and dark, fog off: deck's screenshot, the mesh's, and the bare shot ('none': neither draws
// the buildings; deck still draws the moved looks' floor lines and slab edges, as in both other
// shots). `parityStats` over building pixels (any pixel where either shot differs from the bare
// one, so ghosts count) must stay at or under 15%: a bar on the two lightings, not on equal ones
// (see PARITY_MAX_PCT). The shots go to the design's asset folder as
// parity-<shot>-<theme>-<deck|mesh>.jpg, the record taken before deck's building layers go; the
// bare shots to the test's output folder.
// Needs a live dataset: SFH_BENCH_DATASET=<v> npm run bench:map -- 'sim-parity\.bench'.
import { mkdirSync } from 'node:fs';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { defaultFrame } from '../../src/lib/map/camera';
import type { BuildingRenderer, SfhMapDebug } from '../../src/lib/map/debug';
import { PULSE_MS } from '../../src/lib/map/timelapse/constants';
import type { Day } from '../../src/lib/timelapse/time';
import { newVisitor } from '../helpers/game';
import { injectParityStats, parityOf } from '../helpers/parity';

type Win = Window & { __sfhMap?: SfhMapDebug; __sfhBrush?: { ready?: boolean } };
type CameraFrame = ReturnType<typeof defaultFrame>;

const DATASET = process.env.SFH_BENCH_DATASET;
const ASSETS = 'docs/superpowers/specs/assets/2026-12-18-mesh-lots-stage-2-design';
/**
 * The bar measures two lightings: the mesh lights sim parts as the city buildings beside them
 * (fill-extrusion lighting, roofs brightest), deck with phong. Stage 1's 6% bar assumed one
 * lighting on both sides; with deck's phong in the sim shader every pair here gave 0.8 to 5.1%,
 * and as built 6.9 to 12.7% (docs/dev/map-perf.md "Sim mesh cases"). 15% catches a missing tint,
 * cut or ghost, not the lighting.
 */
const PARITY_MAX_PCT = 15;

const DOWNTOWN: CameraFrame = { center: [-122.401, 37.789], zoom: 15.5, pitch: 55, bearing: 0 };
const MISSION: CameraFrame = { center: [-122.4185, 37.7602], zoom: 15.5, pitch: 55, bearing: 0 };
/** The whole city at zoom 11.5, from the default camera's centre and bearing. */
const WHOLE_CITY: CameraFrame = { ...defaultFrame(1280), zoom: 11.5 };
/** The phone's default camera (zoom 12.2, pitch 45), on the bench's 1280 px canvas. */
const PHONE: CameraFrame = defaultFrame(390);
/** The painted district's buildings (`compositionDistrict(42, 8)`), as e2e/compositions.spec.ts. */
const DISTRICT: CameraFrame = { center: [-122.4194, 37.7749], zoom: 17.3, pitch: 55, bearing: -20 };

/**
 * One shot: a camera, the clock's day (none on /p) and, for `pulse`, the win's pulse held at half
 * its sweep from the camera's centre (`pulseAt`).
 */
interface Shot {
  name: string;
  frame: CameraFrame;
  day?: Day;
  pulse?: boolean;
}

/**
 * The synthetic timeline (`makeSyntheticTimeline(1, 30000)`, 2026-10-16 to 2050-12-31) at four
 * days: early, when most projects are in planning (ghosts); while many rise; at its end, when most
 * stand complete; and a day of many exits fading.
 */
const TIMELINE_SHOTS: Shot[] = [
  { name: 'timeline-planning', frame: DOWNTOWN, day: 21100 },
  { name: 'timeline-rising', frame: DOWNTOWN, day: 23500 },
  { name: 'timeline-complete', frame: DOWNTOWN, day: 29584 },
  { name: 'timeline-dying', frame: DOWNTOWN, day: 25500 },
  { name: 'timeline-pulse', frame: DOWNTOWN, day: 29584, pulse: true },
  { name: 'timeline-phone', frame: PHONE, day: 25500 }
];
/** The synthetic history on the dataset's own lots: 2008-07-01, 2016-01-01, 2024-07-01. */
const HISTORY_SHOTS: Shot[] = [
  { name: 'history-2008', frame: MISSION, day: 14061 },
  { name: 'history-2016', frame: MISSION, day: 16801 },
  { name: 'history-2024', frame: MISSION, day: 19905 },
  { name: 'history-2016-city', frame: WHOLE_CITY, day: 16801 }
];
const P_SHOTS: Shot[] = [{ name: 'p-district', frame: DISTRICT }];

test.skip(!DATASET, 'needs a live dataset (fixture-0 has 18 parcels)');

/** `/` as a new visitor, the map ready and the worker host's own revision 0 landed. */
async function open(page: Page, scheme: 'light' | 'dark'): Promise<void> {
  await page.emulateMedia({ colorScheme: scheme });
  await newVisitor(page);
  await page.goto('/');
  await expect(page.getByTestId('map-root')).toHaveAttribute('data-state', 'ready', {
    timeout: 60_000
  });
  await page.waitForFunction(() => !!(window as Win).__sfhMap?.map?.getLayer('mesh-lots'));
  await page.waitForFunction(() => !!(window as Win).__sfhBrush?.ready);
  const dark = await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches);
  expect(dark).toBe(scheme === 'dark');
  await injectParityStats(page);
  await page.evaluate(() => (window as Win).__sfhMap!.setMeshFog(false));
}

/**
 * Waits until a fresh frame draws with the tiles loaded, the mesh, the timeline's queue,
 * SimBuildings and /p's controller all drained and no /p rise running, then MapLibre's idle and 30
 * frames more, so deck's first draw of re-encoded cells and the last uploads have landed.
 */
async function settle(page: Page): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(
          () =>
            new Promise<boolean>((resolve) => {
              const hook = (window as Win).__sfhMap!;
              const map = hook.map!;
              map.once('render', () => {
                const tl = hook.timelineSnapshot();
                const gen = hook.snapshot();
                resolve(
                  map.areTilesLoaded() &&
                    hook.meshStats()!.pending === 0 &&
                    hook.simStats()!.pending === 0 &&
                    (tl?.pending ?? 0) === 0 &&
                    (gen?.pending ?? 0) === 0 &&
                    (gen?.rising ?? 0) === 0
                );
              });
              map.triggerRepaint();
            })
        ),
      { message: 'the map, the mesh and the buildings settle', timeout: 120_000 }
    )
    .toBe(true);
  // MapLibre's idle: no label fade or placement still running (at zoom 11.5 the labels' fade
  // outweighs the few building pixels).
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const map = (window as Win).__sfhMap!.map!;
        map.once('idle', () => resolve());
        map.triggerRepaint();
      })
  );
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        let n = 30;
        const tick = () => (--n > 0 ? requestAnimationFrame(tick) : resolve());
        requestAnimationFrame(tick);
      })
  );
}

/** Puts the shot's camera, day and pulse on the map. */
async function frameShot(page: Page, shot: Shot): Promise<void> {
  await page.evaluate(
    ({ frame, day, pulse, pulseMs }) => {
      const hook = (window as Win).__sfhMap!;
      hook.map!.jumpTo(frame);
      if (day !== undefined) hook.setTime(day);
      hook.pulseAt(frame.center as [number, number], pulse ? pulseMs / 2 : -1, pulseMs);
    },
    { frame: shot.frame, day: shot.day, pulse: !!shot.pulse, pulseMs: PULSE_MS }
  );
}

/**
 * Every shot under each renderer in turn (deck, mesh, none), so deck's encode of every cell runs
 * once; each shot is framed again for each renderer. Then the pairs are held to the bar.
 */
async function shootAll(
  page: Page,
  info: TestInfo,
  scheme: 'light' | 'dark',
  shots: Shot[]
): Promise<void> {
  mkdirSync(ASSETS, { recursive: true });
  const canvas = page.locator('.maplibregl-canvas');
  const png: Record<BuildingRenderer, Buffer[]> = { deck: [], mesh: [], none: [] };
  for (const renderer of ['deck', 'mesh', 'none'] as const) {
    await page.evaluate((r) => (window as Win).__sfhMap!.setBuildingRenderer(r), renderer);
    for (const shot of shots) {
      await frameShot(page, shot);
      await settle(page);
      png[renderer].push(await canvas.screenshot());
      await canvas.screenshot({
        type: 'jpeg',
        quality: 80,
        scale: 'css',
        path:
          renderer === 'none'
            ? info.outputPath(`parity-${shot.name}-${scheme}-none.jpg`)
            : `${ASSETS}/parity-${shot.name}-${scheme}-${renderer}.jpg`
      });
    }
  }
  await page.evaluate(() => (window as Win).__sfhMap!.setBuildingRenderer('mesh'));
  for (const [i, shot] of shots.entries()) {
    const stats = await parityOf(page, png.deck[i], png.mesh[i], png.none[i]);
    const line =
      `bench:map sim-parity shot=${shot.name} theme=${scheme} ` +
      `zoom=${shot.frame.zoom} pitch=${shot.frame.pitch} meanPct=${stats.meanPct.toFixed(2)} ` +
      `buildingPx=${stats.buildingPx} bar=${PARITY_MAX_PCT}%`;
    console.log(line);
    info.annotations.push({ type: 'bench:map', description: line });
    expect(stats.buildingPx, line).toBeGreaterThan(0);
    expect.soft(stats.meanPct, line).toBeLessThanOrEqual(PARITY_MAX_PCT);
  }
}

for (const scheme of ['light', 'dark'] as const) {
  test(`bench:map: sim parity, timeline, ${scheme}`, async ({ page }, info) => {
    test.setTimeout(600_000);
    await open(page, scheme);
    const { cells } = await page.evaluate(() =>
      (window as Win).__sfhMap!.loadSyntheticTimeline(1, 30_000)
    );
    await page.waitForFunction(
      (n) => ((window as Win).__sfhMap!.timelineSnapshot()?.cells ?? 0) >= n,
      cells,
      { timeout: 120_000 }
    );
    // The stage bars are deck's in every shot; off, so only the buildings differ.
    await page.evaluate(() => (window as Win).__sfhMap!.setBarMode('off'));
    await shootAll(page, info, scheme, TIMELINE_SHOTS);
  });

  test(`bench:map: sim parity, history, ${scheme}`, async ({ page }, info) => {
    test.setTimeout(600_000);
    await open(page, scheme);
    // The page opens at the record's date.
    await page.evaluate(() => (window as Win).__sfhMap!.setTime(20791));
    const counts = await page.evaluate(
      (d) => (window as Win).__sfhMap!.loadSyntheticHistory(1, undefined, d),
      DATASET
    );
    await page.waitForFunction(
      (n) => ((window as Win).__sfhMap!.timelineSnapshot()?.cells ?? 0) >= n,
      counts.cells,
      { timeout: 120_000 }
    );
    await shootAll(page, info, scheme, HISTORY_SHOTS);
  });

  test(`bench:map: sim parity, /p, ${scheme}`, async ({ page }, info) => {
    test.setTimeout(300_000);
    await open(page, scheme);
    const { parcels } = await page.evaluate(() =>
      (window as Win).__sfhMap!.loadCompositionDistrict(42, 8)
    );
    expect(parcels).toBeGreaterThan(40);
    await shootAll(page, info, scheme, P_SHOTS);
  });
}
