// bench:map timeline cases (timelapse-render spec §4.7 and §6, docs/dev/map-perf.md): the same
// 10 s pan as map-pan.bench.ts over downtown (the citywide case: at the default desktop camera)
// with a 30,000-project synthetic whole-city timeline loaded, while `setTime` moves every frame.
// Reports rAF frame-time p50/p95 and the demolish pump's largest per-frame operation count;
// passes at p95 ≤ 16.7 ms.
import { expect, test, type Page } from '@playwright/test';
import type { SfhBrushDebug } from '../../src/lib/brush/debug';
import type { SfhMapDebug } from '../../src/lib/map/debug';
import type { BarMode } from '../../src/lib/map/types';
import { newVisitor } from '../helpers/game';
import { PULSE_MS } from '../../src/lib/map/timelapse/constants';
import { BAR_MS, pct, transitLayersOn, verdict } from './bench-util';

type Win = Window & { __sfhMap?: SfhMapDebug; __sfhBrush?: SfhBrushDebug };

const PROJECTS = 30_000;
const DOWNTOWN = {
  center: [-122.401, 37.789] as [number, number],
  zoom: 15.5,
  pitch: 55,
  bearing: 0
};
/** The default desktop camera (src/lib/map/camera.ts defaultFrame(1280)). */
const CITY = {
  center: [-122.4194, 37.7749] as [number, number],
  zoom: 13,
  pitch: 55,
  bearing: -20
};
const PAN_MS = 10_000;
/** Pan speed, scaled by each frame's delta so 60 Hz and 120 Hz displays pan alike. */
const PAN_PX_PER_S = 360;
/** The synthetic timeline's range (src/lib/map/test/synthetic-timeline.ts SYNTHETIC_START/END). */
const DAY_START = 20742;
const DAY_END = 29584;
/** fzp-mode's fastest playback speed, 3 years/s, in simulated days per second. */
const PLAYBACK_DAYS_PER_S = 1095.7;
/** The drag case sweeps the full range once in this long, then back. */
const DRAG_SWEEP_MS = 2000;

/**
 * `daysPerS` is the sweep speed: the day is a triangle wave over [DAY_START, DAY_END]. `limits` adds
 * the synthetic height limits (`loadSyntheticLimits(1)`: whole-city contours and a 3 km downtown
 * lid, plain mode) once the timeline is in. `halos` turns on the mark layer from DAY_START
 * (`setHalos`): a mark on every tenth project (synthetic-timeline.ts).
 * `camera` is where the pan starts. `city` loads the synthetic city feed (one marker per
 * project), so with `halos` the marks thin below zoom 14 (MARK_AREA_ZOOM: one mark a square
 * shows); the others load none. `far` sets far bars (`setBarMode('far')`, as /sim):
 * from zoom 12 at one size, so the citywide case draws bars at the default camera. `pulse` runs
 * the win's pulse (`pulseBuilt` from the map's centre, PULSE_MS long) again each time the last one
 * ends, for the whole pan.
 */
const CASES = [
  {
    name: 'playback',
    daysPerS: PLAYBACK_DAYS_PER_S,
    limits: false,
    halos: false,
    city: false,
    far: false,
    pulse: false,
    camera: DOWNTOWN
  },
  {
    name: 'drag',
    daysPerS: (DAY_END - DAY_START) / (DRAG_SWEEP_MS / 1000),
    limits: false,
    halos: false,
    city: false,
    far: false,
    pulse: false,
    camera: DOWNTOWN
  },
  {
    name: 'playback + limits',
    daysPerS: PLAYBACK_DAYS_PER_S,
    limits: true,
    halos: false,
    city: false,
    far: false,
    pulse: false,
    camera: DOWNTOWN
  },
  {
    name: 'playback + halos',
    daysPerS: PLAYBACK_DAYS_PER_S,
    limits: false,
    halos: true,
    city: false,
    far: false,
    pulse: false,
    camera: DOWNTOWN
  },
  {
    name: 'citywide playback',
    daysPerS: PLAYBACK_DAYS_PER_S,
    limits: false,
    halos: true,
    city: true,
    far: true,
    pulse: false,
    camera: CITY
  },
  {
    name: 'playback + pulse',
    daysPerS: PLAYBACK_DAYS_PER_S,
    limits: false,
    halos: false,
    city: false,
    far: false,
    pulse: true,
    camera: DOWNTOWN
  }
] as const;

/** A limits case's synthetic height limits (the overlay slot), installed; its counts, else null. */
async function loadLimits(page: Page, limits: boolean) {
  if (!limits) return null;
  const c = await page.evaluate(() => (window as Win).__sfhMap!.loadSyntheticLimits(1));
  if (!(c.rimPaths > 10_000 && c.chains > 1_000))
    throw new Error(`synthetic limits are too small: ${JSON.stringify(c)}`);
  return c;
}
const limitsField = (c: Awaited<ReturnType<typeof loadLimits>>) =>
  c ? `limits=${c.faces}/${c.rimPaths}/${c.chains} ` : '';

/** A halos case turns the halo layer on from DAY_START (`setHalos`); the others leave it off. */
async function showHalos(page: Page, halos: boolean) {
  const from = halos ? DAY_START : null;
  await page.evaluate(
    (f) => (window as Win).__sfhMap!.setHalos(f === null ? null : { from: f }),
    from
  );
}
/** A far case sets far bars (`setBarMode('far')`, as /sim); the others keep street bars. */
async function setBars(page: Page, far: boolean) {
  const mode: BarMode = far ? 'far' : 'street';
  await page.evaluate((m) => (window as Win).__sfhMap!.setBarMode(m), mode);
}
const halosField = (halos: boolean, c: { marks: number }) => (halos ? `marks=${c.marks} ` : '');
const cityField = (city: boolean, c: { cityMarkers: number }) =>
  city ? `markers=${c.cityMarkers} ` : '';

for (const { name, daysPerS, limits, halos, city, far, pulse, camera } of CASES)
  test(`bench:map: timeline ${name}`, async ({ page }) => {
    await transitLayersOn(page);
    await newVisitor(page);
    await page.goto('/');
    await expect(page.getByTestId('map-root')).toHaveAttribute('data-state', 'ready', {
      timeout: 30_000
    });
    await page.waitForFunction(() => !!(window as Win).__sfhMap?.snapshot());
    // The worker host's own revision-0 snapshot (src/lib/sim/display.ts) resets the controller, so
    // let it land before the synthetic timeline goes in.
    await page.waitForFunction(() => !!(window as Win).__sfhBrush?.ready);

    const renderer = await page.evaluate(() => {
      const gl = document.createElement('canvas').getContext('webgl2');
      const ext = gl?.getExtension('WEBGL_debug_renderer_info');
      const r = gl && ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : 'unknown';
      gl?.getExtension('WEBGL_lose_context')?.loseContext();
      return r;
    });
    const dpr = await page.evaluate(() => devicePixelRatio);

    // Each test is a fresh page load, so the pump's `demolishMaxFrameOps` high-water mark starts
    // at 0 for this case. The value read after install is the revision-0 catch-up.
    const { projects, cells } = await page.evaluate(
      ({ n, c }) => (window as Win).__sfhMap!.loadSyntheticTimeline(1, n, c),
      { n: PROJECTS, c: city }
    );
    expect(projects).toBe(PROJECTS);
    // The controller installs the timeline in per-frame slices; wait until every cell is in.
    await page.waitForFunction(
      (n) => ((window as Win).__sfhMap!.timelineSnapshot()?.cells ?? 0) >= n,
      cells,
      { timeout: 120_000 }
    );
    const limitCounts = await loadLimits(page, limits);
    await showHalos(page, halos);
    await setBars(page, far);
    await page.evaluate((d) => (window as Win).__sfhMap!.setTime(d), DAY_START);

    await page.evaluate(
      (f) =>
        new Promise<void>((resolve) => {
          const map = (window as Win).__sfhMap!.map!;
          map.once('idle', () => resolve());
          map.jumpTo(f);
        }),
      camera
    );
    const catchUpOps = await page.evaluate(() => (window as Win).__sfhMap!.demolishMaxFrameOps);

    // Back and forth east/west so the camera stays where it started (as map-pan). `setTime` runs
    // once per frame, before the pan step.
    const deltas = await page.evaluate(
      ({ ms, speed, start: d0, end: d1, rate, pulseMs }) =>
        new Promise<number[]>((resolve) => {
          const hook = (window as Win).__sfhMap!;
          const map = hook.map!;
          const span = d1 - d0;
          const out: number[] = [];
          let start = -1;
          let last = -1;
          /** When the pulse running now began (pan ms); none yet. */
          let pulsed = -Infinity;
          const step = (t: number) => {
            if (start < 0) start = last = t;
            const dt = t - last;
            if (dt > 0) out.push(dt);
            last = t;
            const el = t - start;
            if (el >= ms) return resolve(out);
            const phase = ((rate * el) / 1000) % (2 * span);
            hook.setTime(d0 + (phase <= span ? phase : 2 * span - phase));
            if (pulseMs > 0 && el - pulsed >= pulseMs) {
              pulsed = el;
              const c = map.getCenter();
              hook.pulseBuilt({ centre: [c.lng, c.lat], durationMs: pulseMs });
            }
            const dir = Math.floor(el / 2500) % 2 === 0 ? 1 : -1;
            map.panBy([(dir * speed * dt) / 1000, 0], { animate: false });
            requestAnimationFrame(step);
          };
          requestAnimationFrame(step);
        }),
      {
        ms: PAN_MS,
        speed: PAN_PX_PER_S,
        start: DAY_START,
        end: DAY_END,
        rate: daysPerS,
        pulseMs: pulse ? PULSE_MS : 0
      }
    );

    // Nothing (e.g. a late worker snapshot) replaced the synthetic timeline during the pan.
    const after = await page.evaluate(() => {
      const m = (window as Win).__sfhMap!;
      const s = m.timelineSnapshot();
      return {
        cells: s?.cells ?? 0,
        parts: s?.parts ?? 0,
        marks: s?.marks ?? 0,
        cityMarkers: s?.cityMarkers ?? 0,
        barMode: s?.barMode ?? 'street',
        pumpMaxOps: m.demolishMaxFrameOps
      };
    });
    expect(after.cells).toBe(cells);
    // The mark cases drew their marks; the others none.
    expect(after.marks > 0).toBe(halos);
    // Only the city cases loaded the feed.
    expect(after.cityMarkers > 0).toBe(city);
    expect(after.barMode).toBe(far ? 'far' : 'street');
    // The pump actually ran: playback and drag both cross demolition days.
    expect(after.pumpMaxOps).toBeGreaterThan(0);

    const sorted = [...deltas].sort((a, b) => a - b);
    const p50 = pct(sorted, 50);
    const p95 = pct(sorted, 95);
    const line =
      `bench:map timeline=${name} frames=${deltas.length} projects=${projects} ` +
      `p50=${p50.toFixed(1)}ms parts=${after.parts} ${limitsField(limitCounts)}` +
      halosField(halos, after) +
      cityField(city, after) +
      `p95=${p95.toFixed(1)}ms ` +
      `pumpMaxOps=${after.pumpMaxOps} (catch-up ${catchUpOps}) bar=${BAR_MS}ms ${verdict(p95)} ` +
      `dpr=${dpr} renderer="${renderer}"`;
    console.log(line);
    test.info().annotations.push({ type: 'bench:map', description: line });
    expect(p95, line).toBeLessThanOrEqual(BAR_MS);
  });
