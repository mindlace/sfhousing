// bench:map mesh lots cases (docs/dev/map-perf.md "Mesh lots cases"): the mesh layer's existing
// buildings panned at the default camera and at pitch 70, with 5,000 lots changing state every
// frame, and with 1,000 lots drawn as models. The pitch-70 pan also asserts the layer draws
// prebuilt mesh tiles (`meshTiles` > 0, the camera's zoom reaching z14) and that none fell back
// (`meshFallbacks` 0). The tiles ahead cases pan one way over tiles not yet loaded, and back and
// forth in a large window, each with the ring off and on, and report the wanted tiles that were
// missing. Each passes at p95 ≤ 33.3 ms (PAN_BAR_MS). fixture-0 has 18 parcels, so
// every case needs a live dataset: SFH_BENCH_DATASET=<v> npm run bench:map.
import { expect, test, type Page } from '@playwright/test';
import type { SfhBrushDebug } from '../../src/lib/brush/debug';
import type { ParcelId } from '../../src/lib/data/parcel';
import { defaultFrame } from '../../src/lib/map/camera';
import type { SfhMapDebug } from '../../src/lib/map/debug';
import { newVisitor } from '../helpers/game';
import { meshSettled } from '../helpers/mesh';
import { missingLine, missingWhile, PAN_BAR_MS, panFor, pct, verdict } from './bench-util';

type Win = Window & { __sfhMap?: SfhMapDebug; __sfhBrush?: SfhBrushDebug };
type CameraFrame = ReturnType<typeof defaultFrame>;

const BENCH_VIEW: CameraFrame = { center: [-122.401, 37.789], zoom: 15, pitch: 55, bearing: 0 };
const PAN_MS = 10_000;
const PAN_PX_PER_S = 360;
const CHURN_LOTS = 5_000;
const MODEL_LOTS = 1_000;
const MODEL_TRIANGLES = 5_000;

test.skip(!process.env.SFH_BENCH_DATASET, 'needs a live dataset (fixture-0 has 18 parcels)');

async function open(page: Page): Promise<{ renderer: string; dpr: number }> {
  await newVisitor(page);
  await page.goto('/');
  await expect(page.getByTestId('map-root')).toHaveAttribute('data-state', 'ready', {
    timeout: 60_000
  });
  await page.waitForFunction(() => !!(window as Win).__sfhMap?.lots);
  // The worker host's revision-0 snapshot resets the controller (and the sim layer); let it land.
  await page.waitForFunction(() => !!(window as Win).__sfhBrush?.ready);
  return page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2');
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    const r = gl && ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : 'unknown';
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
    return { renderer: r, dpr: devicePixelRatio };
  });
}

async function jump(page: Page, frame: CameraFrame, settleMs?: number): Promise<void> {
  await page.evaluate((f) => (window as Win).__sfhMap!.map!.jumpTo(f), frame);
  await meshSettled(page, settleMs);
}

/**
 * `n` distinct parcel ids the mesh drew, from the bench view and, while short, from views stepped
 * outward around it (each settled). Ends back at the bench view.
 */
async function drawnIds(page: Page, n: number): Promise<string[]> {
  const ids = new Set<string>();
  const take = async () => {
    for (const b of await page.evaluate(() => (window as Win).__sfhMap!.renderedLots())) {
      if (b.parcelId) ids.add(b.parcelId);
    }
  };
  await jump(page, BENCH_VIEW);
  await take();
  const [lng, lat] = BENCH_VIEW.center;
  for (let ring = 1; ids.size < n && ring <= 4; ring++) {
    for (const [dx, dy] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1]
    ]) {
      if (ids.size >= n) break;
      await jump(page, {
        ...BENCH_VIEW,
        center: [lng + dx * ring * 0.006, lat + dy * ring * 0.005]
      });
      await take();
    }
  }
  await jump(page, BENCH_VIEW);
  return [...ids].slice(0, n);
}

async function report(
  page: Page,
  name: string,
  deltas: number[],
  env: { renderer: string; dpr: number },
  extra = '',
  meshTilesExpected = false
): Promise<void> {
  // The frames are timed; settle the layer before the stats that are asserted are read.
  if (meshTilesExpected) await meshSettled(page);
  const stats = await page.evaluate(() => (window as Win).__sfhMap!.meshStats()!);
  const sorted = [...deltas].sort((a, b) => a - b);
  const p50 = pct(sorted, 50);
  const p95 = pct(sorted, 95);
  const line =
    `bench:map case="${name}" frames=${deltas.length} p50=${p50.toFixed(1)}ms ` +
    `p95=${p95.toFixed(1)}ms bar=${PAN_BAR_MS}ms ${verdict(p95, PAN_BAR_MS)} ` +
    `tiles=${stats.tilesDrawn} triangles=${stats.triangles} meshTiles=${stats.meshTiles} ` +
    `meshFallbacks=${stats.meshFallbacks} meshDecodes=${stats.meshDecodes} ` +
    `decodeMeanMs=${(stats.meshDecodes === 0 ? 0 : stats.meshDecodeMsTotal / stats.meshDecodes).toFixed(2)} ` +
    `decodeMaxMs=${stats.meshDecodeMsMax.toFixed(2)}${extra} dpr=${env.dpr} ` +
    `renderer="${env.renderer}"`;
  console.log(line);
  test.info().annotations.push({ type: 'bench:map', description: line });
  expect(p95, line).toBeLessThanOrEqual(PAN_BAR_MS);
  if (meshTilesExpected) {
    expect(stats.meshTiles, line).toBeGreaterThan(0);
    expect(stats.meshFallbacks, line).toBe(0);
  }
}

test('bench:map: mesh pan at the default camera', async ({ page }) => {
  const env = await open(page);
  await jump(page, defaultFrame(1280));
  const [deltas, missing] = await missingWhile(page, () =>
    panFor(page, { ms: PAN_MS, speed: PAN_PX_PER_S })
  );
  await report(page, 'mesh pan at the default camera', deltas, env, ` ${missingLine(missing)}`);
});

test('bench:map: mesh pan at pitch 70', async ({ page }) => {
  // The app's pitch cap, looking south-west across the city: the buildings run to the horizon.
  const env = await open(page);
  await jump(page, { center: [-122.401, 37.789], zoom: 15, pitch: 70, bearing: 225 });
  const [deltas, missing] = await missingWhile(page, () =>
    panFor(page, { ms: PAN_MS, speed: PAN_PX_PER_S })
  );
  await report(page, 'mesh pan at pitch 70', deltas, env, ` ${missingLine(missing)}`, true);
});

/** What each request for building tiles waits, as on a real network, ms. */
const TILE_DELAY_MS = Number(process.env.SFH_BENCH_TILE_DELAY_MS ?? 150);

interface AheadCase {
  name: string;
  frame: CameraFrame;
  /** CSS px a second, west. */
  speed: number;
  ms: number;
  /** Turns back this often, ms; else it goes one way, over tiles not loaded before it. */
  flipMs?: number;
  size?: { width: number; height: number };
}

/** The longest wait for a view, or its ring, to load behind the delay. */
const AHEAD_SETTLE_MS = 60_000;

/** Zoom 14 from the city's south-east: the ground it pans over has buildings. */
const SOUTH_EAST: CameraFrame = { ...defaultFrame(1280), center: [-122.395, 37.765], zoom: 14 };
const AHEAD_CASES: AheadCase[] = [
  ...[
    { name: 'zoom 14', frame: SOUTH_EAST, px: 1800 },
    { name: 'zoom 15 pitch 55', frame: BENCH_VIEW, px: 3600 },
    { name: 'zoom 15 pitch 70', frame: { ...BENCH_VIEW, pitch: 70 }, px: 3600 }
  ].flatMap(({ px, ...c }) =>
    [360, 1200].map((speed) => ({ ...c, speed, ms: (px / speed) * 1000 }))
  ),
  {
    // The view alone holds most of the tile cache here.
    name: 'back and forth, 1920 by 1000, zoom 15 pitch 60',
    frame: { ...BENCH_VIEW, pitch: 60, bearing: 225 },
    speed: 600,
    ms: PAN_MS,
    flipMs: 1000,
    size: { width: 1920, height: 1000 }
  }
];

for (const { name, frame, speed, ms, flipMs = Infinity, size } of AHEAD_CASES)
  for (const ahead of [false, true])
    test(`bench:map: tiles ahead ${ahead ? 'on' : 'off'}, ${name}, ${speed} px/s`, async ({
      page
    }) => {
      if (size) await page.setViewportSize(size);
      await page.route(/\/(mesh-tiles|buildings)\.pmtiles/, async (route) => {
        await new Promise((r) => setTimeout(r, TILE_DELAY_MS));
        // A request the layer cancelled meanwhile has nothing left to continue.
        await route.continue().catch(() => {});
      });
      const env = await open(page);
      await page.evaluate((on) => (window as Win).__sfhMap!.setMeshAhead(on), ahead);
      // Every tile waits, so a large first view takes longer than the usual 5 s.
      await jump(page, frame, AHEAD_SETTLE_MS);
      // What the page opened with, and any ring it had, is dropped: only this view is loaded.
      await page.evaluate(() => (window as Win).__sfhMap!.reloadBuildings());
      await meshSettled(page, AHEAD_SETTLE_MS);
      await page.waitForFunction(
        () => (window as Win).__sfhMap!.meshStats()!.pendingAhead === 0,
        null,
        { timeout: AHEAD_SETTLE_MS }
      );
      const [deltas, missing] = await missingWhile(page, () =>
        panFor(page, { ms, speed: -speed, flipMs })
      );
      const extra = ` ahead=${ahead ? 'on' : 'off'} speed=${speed} tileDelay=${TILE_DELAY_MS}ms ${missingLine(missing)}`;
      await report(page, `tiles ahead, ${name}`, deltas, env, extra);
    });

test('bench:map: lot churn', async ({ page }) => {
  const env = await open(page);
  const churn = await drawnIds(page, CHURN_LOTS);
  expect(churn, 'distinct drawn parcel ids for the churn').toHaveLength(CHURN_LOTS);
  const deltas = await panFor(page, { ms: PAN_MS, speed: PAN_PX_PER_S, churn });
  await report(page, 'lot churn', deltas, env, ` churn=${churn.length}`);
});

test('bench:map: models', async ({ page }) => {
  const env = await open(page);
  const lots = await drawnIds(page, MODEL_LOTS);
  expect(lots, 'distinct drawn parcel ids for the models').toHaveLength(MODEL_LOTS);
  const assigned = await page.evaluate(
    async ({ lots, triangles }) => {
      const hook = (window as Win).__sfhMap!;
      const model = (await hook.loadSyntheticModel(triangles))!;
      for (const id of lots) hook.lots!.city.assignModel(id as ParcelId, model);
      return lots.filter((id) => hook.lots!.city.modelOf(id as ParcelId) === model).length;
    },
    { lots, triangles: MODEL_TRIANGLES }
  );
  expect(assigned).toBe(MODEL_LOTS);
  await meshSettled(page);
  const deltas = await panFor(page, { ms: PAN_MS, speed: PAN_PX_PER_S });
  await report(page, 'models', deltas, env, ` models=${assigned}x${MODEL_TRIANGLES}`);
});
