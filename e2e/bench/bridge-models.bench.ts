// bench:map cases of the bridges' made models, the Golden Gate's: pictures for a person to look at,
// the time the browser takes to build it, and frame times with and without it.
// Needs a live dataset: SFH_BENCH_DATASET=<v> npm run bench:map -- 'bridge-models\.bench'
// (--grep pictures, 'build time' or speed for one of the three).
import { loadavg } from 'node:os';
import { expect, test, type Browser, type Page } from '@playwright/test';
import type { SfhMapDebug } from '../../src/lib/map/debug';
import { newVisitor } from '../helpers/game';
import { meshStats } from '../helpers/mesh';
import { pct, verdict } from './bench-util';

type Win = Window & { __sfhMap?: SfhMapDebug };
type Place = [lng: number, lat: number];
interface Camera {
  center: Place;
  zoom: number;
  pitch: number;
  bearing: number;
}

const DATASET = process.env.SFH_BENCH_DATASET;
test.skip(!DATASET, 'needs a live dataset (fixture-0 has no Golden Gate)');

/** The place `u` metres north of mid-span along the bridge; to a metre or two. */
const along = (u: number): Place => [-122.4785486 - 1.048e-6 * u, 37.8197541 + 8.9711e-6 * u];
const SQUARE_ON = 265;
const SOUTH_TOWER_U = -640;
const NORTH_TOWER_U = 640;

/** The machine's 1, 5 and 15 minute load averages. */
const load = () =>
  loadavg()
    .map((x) => x.toFixed(2))
    .join('/');

/** Opens the map as a new visitor and waits until both bridges' models are drawn. */
async function open(page: Page): Promise<void> {
  await newVisitor(page);
  await page.goto('/');
  await expect(page.getByTestId('map-root')).toHaveAttribute('data-state', 'ready', {
    timeout: 60_000
  });
  await expect
    .poll(async () => (await meshStats(page)).structures, {
      message: "the bridges' models are drawn",
      timeout: 60_000
    })
    .toBe(2);
}

/**
 * Moves the camera and waits until everything asked for is in. `meshSettled` would not do: far out,
 * and over the water, there is no building tile to draw.
 */
async function jump(page: Page, camera: Camera): Promise<void> {
  await page.evaluate(
    (c) =>
      new Promise<void>((resolve) => {
        const map = (window as Win).__sfhMap!.map!;
        map.once('idle', () => resolve());
        map.jumpTo(c);
        map.triggerRepaint();
      }),
    camera
  );
  await expect
    .poll(async () => (await meshStats(page)).pending, {
      message: 'the mesh layer has nothing pending',
      timeout: 60_000
    })
    .toBe(0);
}

// ---- pictures ----

const FAR_ZOOMS = [11, 12, 13, 14];
const NEAR_ZOOMS = [15, 16, 17, 18];
const VIEWS: { name: string; u: number; bearing: number; zooms: number[] }[] = [
  { name: 'south-east', u: 0, bearing: 300, zooms: [...FAR_ZOOMS, ...NEAR_ZOOMS] },
  { name: 'square-on', u: 0, bearing: SQUARE_ON, zooms: [...FAR_ZOOMS, ...NEAR_ZOOMS] },
  { name: 'along-road', u: 0, bearing: 355, zooms: [...FAR_ZOOMS, ...NEAR_ZOOMS] },
  { name: 'south-tower-arch', u: -850, bearing: 320, zooms: NEAR_ZOOMS },
  { name: 'north-end', u: 1100, bearing: 230, zooms: NEAR_ZOOMS }
];
const SIZES = [
  { size: 'desktop', use: { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 } },
  { size: 'phone', use: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3 } }
];

/** The map alone, over the whole window. */
const MAP_ALONE = `body * { visibility: hidden !important; }
  [data-testid=map-root], [data-testid=map-root] * { visibility: visible !important; }
  [data-testid=map-root] {
    position: fixed !important; inset: 0 !important; width: auto !important; height: auto !important;
  }
  .maplibregl-control-container { display: none !important; }`;

for (const { size, use } of SIZES)
  test.describe(size, () => {
    test.use(use);
    for (const theme of ['light', 'dark'] as const)
      test(`pictures, ${theme}, ${size}`, async ({ page }, info) => {
        test.setTimeout(600_000);
        await page.emulateMedia({ colorScheme: theme });
        await open(page);
        await page.addStyleTag({ content: MAP_ALONE });
        await page.waitForFunction(({ width, height }) => {
          const canvas = (window as Win).__sfhMap!.map!.getCanvas();
          return canvas.clientWidth === width && canvas.clientHeight === height;
        }, use.viewport);
        for (const { name, u, bearing, zooms } of VIEWS)
          for (const zoom of zooms) {
            await jump(page, { center: along(u), zoom, pitch: 60, bearing });
            expect((await meshStats(page)).structures, `${name} z${zoom}`).toBe(2);
            await page.screenshot({
              path: info.outputPath(`${name}-z${zoom}-${theme}-${size}.png`),
              animations: 'disabled'
            });
          }
      });
  });

// ---- build time ----

const LOADS = 5;
const SLOWED = 6;
/** The spec's most for building and placing at full speed. */
const BUILD_BAR_MS = 50;
const MEASURES = ['build', 'place', 'programs'].map((of) => `sfh-bridge-${of}:golden-gate-bridge`);

/** The measures of one first visit, ms, in a context of its own. */
async function buildTimes(browser: Browser, rate: number): Promise<number[]> {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate });
    await open(page);
    return await page.evaluate(
      (names) => names.map((name) => performance.getEntriesByName(name)[0].duration),
      MEASURES
    );
  } finally {
    await context.close();
  }
}

test('build time', async ({ browser }) => {
  test.setTimeout(600_000);
  const sums: number[] = []; // the median at each speed
  for (const rate of [1, SLOWED]) {
    const loads: number[][] = [];
    for (let i = 0; i < LOADS; i++) loads.push(await buildTimes(browser, rate));
    const middle = (of: (ms: number[]) => number) => {
      const sorted = loads.map(of).sort((a, b) => a - b);
      return { median: pct(sorted, 50), worst: sorted[LOADS - 1] };
    };
    const said = (of: (ms: number[]) => number) => {
      const { median, worst } = middle(of);
      return `${median.toFixed(1)}/${worst.toFixed(1)}ms`;
    };
    const speed = `cpu=1/${rate} loads=${LOADS} (median/worst) load=${load()}`;
    const sum = middle(([build, place]) => build + place);
    console.log(
      `bridge build: build=${said(([build]) => build)} place=${said(([, place]) => place)} ` +
        `sum=${said(([build, place]) => build + place)} ${speed}`
    );
    console.log(
      `bridge build, programs: ${said(([, , programs]) => programs)} ` +
        `sum with them=${said(([build, place, programs]) => build + place + programs)} ` +
        `each=${loads.map(([, , programs]) => programs.toFixed(1)).join(',')} ${speed}`
    );
    sums.push(sum.median);
  }
  expect(sums[0], 'build and place at full speed').toBeLessThanOrEqual(BUILD_BAR_MS);
});

// ---- speed ----

const RUN_MS = 6_000;
/** With the models and without: this order, twice, so that a drift falls on both alike. */
const ORDER = [true, false, false, true];
/** The most the models may add to the 95th percentile frame. */
const SPEED_BAR_MS = 1;

/** Market and Montgomery. */
const [LNG, LAT]: Place = [-122.4019, 37.7892];
const CASES: { name: string; from: Camera; to: Camera }[] = [
  ...[13.5, 15.5].map((zoom) => {
    const camera = { zoom, pitch: 60, bearing: SQUARE_ON };
    return {
      name: `pan along, zoom ${zoom}`,
      from: { ...camera, center: along(SOUTH_TOWER_U) },
      to: { ...camera, center: along(NORTH_TOWER_U) }
    };
  }),
  {
    name: 'turn round the south tower, zoom 16',
    from: { center: along(SOUTH_TOWER_U), zoom: 16, pitch: 65, bearing: 0 },
    to: { center: along(SOUTH_TOWER_U), zoom: 16, pitch: 65, bearing: 360 }
  },
  {
    name: 'zoom 12 to 16 over mid-span',
    from: { center: along(0), zoom: 12, pitch: 60, bearing: SQUARE_ON },
    to: { center: along(0), zoom: 16, pitch: 60, bearing: SQUARE_ON }
  },
  {
    // the bridge is behind the camera: what its model costs where nobody sees it
    name: 'pan over downtown, looking south, zoom 15.5',
    from: { center: [LNG - 0.006, LAT], zoom: 15.5, pitch: 60, bearing: 180 },
    to: { center: [LNG + 0.006, LAT], zoom: 15.5, pitch: 60, bearing: 180 }
  }
];

/** Moves the camera steadily from one place to the other over `ms`; every frame's time, ms. */
function move(page: Page, o: { from: Camera; to: Camera; ms: number }): Promise<number[]> {
  return page.evaluate(
    ({ from, to, ms }) =>
      new Promise<number[]>((resolve) => {
        const map = (window as Win).__sfhMap!.map!;
        const out: number[] = [];
        let start = -1;
        let last = -1;
        const step = (t: number) => {
          if (start < 0) start = last = t;
          if (t > last) out.push(t - last);
          last = t;
          const share = (t - start) / ms;
          if (share >= 1) return resolve(out);
          const at = (a: number, b: number) => a + share * (b - a);
          map.jumpTo({
            center: [at(from.center[0], to.center[0]), at(from.center[1], to.center[1])],
            zoom: at(from.zoom, to.zoom),
            pitch: at(from.pitch, to.pitch),
            bearing: at(from.bearing, to.bearing)
          });
          requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }),
    o
  );
}

/** Frames as fast as they come: held to the display's rate, a millisecond more would not show. */
const UNHELD = ['--disable-gpu-vsync', '--disable-frame-rate-limit'];

for (const { name, from, to } of CASES)
  test(`speed, ${name}`, async ({ playwright, viewport, deviceScaleFactor }) => {
    test.setTimeout(300_000);
    // the config's own browser, headed, with those switches
    const browser = await playwright.chromium.launch({ args: UNHELD });
    try {
      const page = await browser.newPage({ viewport, deviceScaleFactor });
      await open(page);
      await jump(page, to);
      await jump(page, from);
      // once unmeasured, so that every run finds the same tiles in
      await move(page, { from, to, ms: RUN_MS });
      const runs: { on: boolean; frames: number[] }[] = [];
      for (const on of [...ORDER, ...ORDER]) {
        await page.evaluate((on) => (window as Win).__sfhMap!.setBridgeModels(on), on);
        await jump(page, from);
        expect((await meshStats(page)).structures, `models ${on ? 'on' : 'off'}`).toBe(on ? 2 : 0);
        runs.push({ on, frames: await move(page, { from, to, ms: RUN_MS }) });
      }
      const of = (on: boolean) => {
        const frames = runs.filter((r) => r.on === on).flatMap((r) => r.frames);
        frames.sort((a, b) => a - b);
        return { n: frames.length, p50: pct(frames, 50), p95: pct(frames, 95) };
      };
      const [models, none] = [of(true), of(false)];
      const more = models.p95 - none.p95;
      const each = runs.map(({ on, frames }) => {
        const p95 = pct(
          [...frames].sort((a, b) => a - b),
          95
        );
        return `${on ? 'with' : 'without'}:${p95.toFixed(2)}`;
      });
      const said = (s: typeof models) =>
        `p50=${s.p50.toFixed(2)}ms p95=${s.p95.toFixed(2)}ms frames=${s.n}`;
      console.log(
        `bridge speed ${name}: with ${said(models)}; without ${said(none)}; ` +
          `p95 more=${more.toFixed(2)}ms bar=${SPEED_BAR_MS}ms ${verdict(more, SPEED_BAR_MS)} ` +
          `runs' p95 ${each.join(' ')} load=${load()}`
      );
      expect(more, 'what the models add to the p95 frame, ms').toBeLessThanOrEqual(SPEED_BAR_MS);
    } finally {
      await browser.close();
    }
  });
