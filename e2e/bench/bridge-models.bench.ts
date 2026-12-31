// bench:map cases of the bridges' made models: pictures for a person to look at, the time the
// browser takes to build them, and frame times with and without them.
// Needs a live dataset: SFH_BENCH_DATASET=<v> npm run bench:map -- 'bridge-models\.bench'
// (--grep pictures, 'build time' or speed for one of the three, 'speed.*bay-bridge' for a bridge's).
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
test.skip(!DATASET, 'needs a live dataset (fixture-0 has neither bridge)');

interface Bridge {
  name: string;
  structure: string;
  /** The place that many metres along its axis; to a metre or two. */
  along: (m: number) => Place;
  views: { name: string; at: number; bearing: number; zooms: number[] }[];
  speeds: { name: string; from: Camera; to: Camera }[];
}

const FAR_ZOOMS = [11, 12, 13, 14];
const NEAR_ZOOMS = [15, 16, 17, 18];
const ALL_ZOOMS = [...FAR_ZOOMS, ...NEAR_ZOOMS];

/** Along a bridge, round one of its towers, and in over a place on it; `squareOn` a bearing. */
function speedsOf(
  along: Bridge['along'],
  o: {
    squareOn: number;
    from: number;
    to: number;
    tower: [name: string, at: number];
    over: [name: string, at: number];
  }
): Bridge['speeds'] {
  const camera = { pitch: 60, bearing: o.squareOn };
  const [tower, towerAt] = o.tower;
  const [spot, spotAt] = o.over;
  const round = { center: along(towerAt), zoom: 16, pitch: 65 };
  return [
    ...[13.5, 15.5].map((zoom) => ({
      name: `pan along, zoom ${zoom}`,
      from: { ...camera, zoom, center: along(o.from) },
      to: { ...camera, zoom, center: along(o.to) }
    })),
    {
      name: `turn round ${tower}, zoom 16`,
      from: { ...round, bearing: 0 },
      to: { ...round, bearing: 360 }
    },
    {
      name: `zoom 12 to 16 over ${spot}`,
      from: { ...camera, zoom: 12, center: along(spotAt) },
      to: { ...camera, zoom: 16, center: along(spotAt) }
    }
  ];
}

/** North from mid-span. */
const alongGoldenGate = (m: number): Place => [
  -122.4785486 - 1.048e-6 * m,
  37.8197541 + 8.9711e-6 * m
];
/** To Yerba Buena from the central anchorage, X in the model. */
const alongBayBridge = (m: number): Place => [
  -122.3778393 + 7.354e-6 * m,
  37.7981885 + 6.8648e-6 * m
];
/** West of Market and Montgomery: the Bay Bridge's end is out of the picture from here. */
const [LNG, LAT]: Place = [-122.4099, 37.7892];

const BRIDGES: Bridge[] = [
  {
    name: 'golden-gate',
    structure: 'golden-gate-bridge',
    along: alongGoldenGate,
    views: [
      { name: 'south-east', at: 0, bearing: 300, zooms: ALL_ZOOMS },
      { name: 'square-on', at: 0, bearing: 265, zooms: ALL_ZOOMS },
      { name: 'along-road', at: 0, bearing: 355, zooms: ALL_ZOOMS },
      { name: 'south-tower-arch', at: -850, bearing: 320, zooms: NEAR_ZOOMS },
      { name: 'north-end', at: 1100, bearing: 230, zooms: NEAR_ZOOMS }
    ],
    speeds: [
      ...speedsOf(alongGoldenGate, {
        squareOn: 265,
        from: -640,
        to: 640,
        tower: ['the south tower', -640],
        over: ['mid-span', 0]
      }),
      {
        // the Golden Gate is behind the camera and the Bay Bridge beside the picture: what their
        // models cost where nobody sees them
        name: 'pan over downtown, looking south, zoom 15.5',
        from: { center: [LNG - 0.006, LAT], zoom: 15.5, pitch: 60, bearing: 180 },
        to: { center: [LNG + 0.006, LAT], zoom: 15.5, pitch: 60, bearing: 180 }
      }
    ]
  },
  {
    name: 'bay-bridge',
    structure: 'bay-bridge-west',
    along: alongBayBridge,
    views: [
      { name: 'slant', at: -380, bearing: 345, zooms: ALL_ZOOMS },
      { name: 'square-on', at: -380, bearing: 310, zooms: ALL_ZOOMS },
      { name: 'along-road', at: -380, bearing: 40, zooms: ALL_ZOOMS },
      { name: 'first-tower', at: -1084, bearing: 345, zooms: NEAR_ZOOMS },
      { name: 'central-anchorage', at: 0, bearing: 345, zooms: NEAR_ZOOMS },
      { name: 'san-francisco-end', at: -1590, bearing: 345, zooms: NEAR_ZOOMS },
      { name: 'yerba-buena-end', at: 1440, bearing: 200, zooms: NEAR_ZOOMS }
    ],
    speeds: speedsOf(alongBayBridge, {
      squareOn: 310,
      from: -1084,
      to: 1084,
      tower: ['the tower W3', -379],
      over: ['W3', -380]
    })
  }
];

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
    .toBe(BRIDGES.length);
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
    for (const bridge of BRIDGES)
      for (const theme of ['light', 'dark'] as const)
        test(`pictures, ${bridge.name}, ${theme}, ${size}`, async ({ page }, info) => {
          test.setTimeout(600_000);
          await page.emulateMedia({ colorScheme: theme });
          await open(page);
          await page.addStyleTag({ content: MAP_ALONE });
          await page.waitForFunction(({ width, height }) => {
            const canvas = (window as Win).__sfhMap!.map!.getCanvas();
            return canvas.clientWidth === width && canvas.clientHeight === height;
          }, use.viewport);
          for (const { name, at, bearing, zooms } of bridge.views)
            for (const zoom of zooms) {
              await jump(page, { center: bridge.along(at), zoom, pitch: 60, bearing });
              const { structures } = await meshStats(page);
              expect(structures, `${name} z${zoom}`).toBe(BRIDGES.length);
              await page.screenshot({
                path: info.outputPath(`${bridge.name}-${name}-z${zoom}-${theme}-${size}.png`),
                animations: 'disabled'
              });
            }
        });
  });

// ---- build time ----

const LOADS = 5;
const SLOWED = 6;
/** The spec's most for building and placing a bridge at full speed. */
const BUILD_BAR_MS = 50;
/** The least between the end of one bridge's work and the start of the next's: two tasks. */
const APART_MS = 1;

/** What one bridge took on one first visit, ms, and when it was at work. */
interface Built {
  build: number;
  place: number;
  programs: number;
  start: number;
  end: number;
}

/** One first visit in a context of its own: what each of `BRIDGES` took. */
async function buildTimes(browser: Browser, rate: number): Promise<Built[]> {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate });
    await open(page);
    return await page.evaluate(
      (structures) =>
        structures.map((structure) => {
          const [build, place, programs] = ['build', 'place', 'programs'].map(
            (of) => performance.getEntriesByName(`sfh-bridge-${of}:${structure}`)[0]
          );
          return {
            build: build.duration,
            place: place.duration,
            programs: programs.duration,
            start: build.startTime,
            end: place.startTime + place.duration
          };
        }),
      BRIDGES.map((b) => b.structure)
    );
  } finally {
    await context.close();
  }
}

/** The time between two bridges' work, whichever is first; under 0 where they overlap. */
const apart = (a: Built, b: Built): number => Math.max(a.start, b.start) - Math.min(a.end, b.end);

test('build time', async ({ browser }) => {
  test.setTimeout(600_000);
  const sums: { name: string; rate: number; ms: number }[] = []; // the medians
  const gaps: number[] = [];
  for (const rate of [1, SLOWED]) {
    const loads: Built[][] = [];
    for (let i = 0; i < LOADS; i++) loads.push(await buildTimes(browser, rate));
    const speed = `cpu=1/${rate} loads=${LOADS} (median/worst) load=${load()}`;
    for (const [i, { name }] of BRIDGES.entries()) {
      const middle = (of: (ms: Built) => number) => {
        const sorted = loads.map((built) => of(built[i])).sort((a, b) => a - b);
        return { median: pct(sorted, 50), worst: sorted[LOADS - 1] };
      };
      const said = (of: (ms: Built) => number) => {
        const { median, worst } = middle(of);
        return `${median.toFixed(1)}/${worst.toFixed(1)}ms`;
      };
      console.log(
        `bridge build ${name}: build=${said((ms) => ms.build)} place=${said((ms) => ms.place)} ` +
          `sum=${said((ms) => ms.build + ms.place)} ${speed}`
      );
      console.log(
        `bridge build ${name}, programs: ${said((ms) => ms.programs)} ` +
          `sum with them=${said((ms) => ms.build + ms.place + ms.programs)} ` +
          `each=${loads.map((built) => built[i].programs.toFixed(1)).join(',')} ${speed}`
      );
      sums.push({ name, rate, ms: middle((ms) => ms.build + ms.place).median });
    }
    const between = loads.map(([first, second]) => apart(first, second));
    console.log(`bridge build, apart: ${between.map((ms) => ms.toFixed(1)).join(',')}ms ${speed}`);
    gaps.push(...between);
  }
  for (const { name, ms } of sums.filter((s) => s.rate === 1))
    expect(ms, `${name}: build and place at full speed`).toBeLessThanOrEqual(BUILD_BAR_MS);
  expect(Math.min(...gaps), "between the two bridges' work").toBeGreaterThanOrEqual(APART_MS);
});

// ---- speed ----

const RUN_MS = 6_000;
/** With the models and without: this order, twice, so that a drift falls on both alike. */
const ORDER = [true, false, false, true];
/** The most the models may add to the 95th percentile frame. */
const SPEED_BAR_MS = 1;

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

for (const { name, from, to } of BRIDGES.flatMap(({ name: bridge, speeds }) =>
  speeds.map((s) => ({ ...s, name: `${bridge}, ${s.name}` }))
))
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
        expect((await meshStats(page)).structures, `models ${on ? 'on' : 'off'}`).toBe(
          on ? BRIDGES.length : 0
        );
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
