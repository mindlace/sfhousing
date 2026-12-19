// bench:map timeline cases (docs/dev/map-perf.md). Three groups, each reporting rAF frame-time
// p50/p95 and held to p95 <= 16.7 ms (a report-only case prints its line and passes):
// - Timeline cases (timelapse-render spec §4.7 and §6): the same 10 s pan as map-pan.bench.ts over
//   downtown (citywide: at the default desktop camera) with a 30,000-project synthetic whole-city
//   timeline loaded, while `setTime` moves every frame; scrubbing writes no lot state (`simSays`).
// - History scale cases: the history's load on `/` through the debug hook
//   (`loadSyntheticHistory`), played or dragged over the ruler.
// - History page cases: `/history` itself playing a page file at 3x, the synthetic one by default
//   or a real one (`SFH_BENCH_HISTORY`, on its dataset `SFH_BENCH_DATASET`).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { loadavg } from 'node:os';
import { expect, test, type Page } from '@playwright/test';
import type { SfhBrushDebug } from '../../src/lib/brush/debug';
import type { GeneratedBuilding } from '../../src/lib/generator';
import { toLngLat } from '../../src/lib/generator/geo';
import type {
  EncodedRing,
  HistoryFile,
  HistoryShapes,
  NewBuilding,
  Project,
  Thing
} from '../../src/lib/history/file';
import { parseHistoryFile } from '../../src/lib/history/file';
import { dayOfText } from '../../src/lib/history/days';
import { historyFeed } from '../../src/lib/history/feed';
import type { TimelineSnapshot } from '../../src/lib/map/timelapse/types';
import { compositionDistrict } from '../../src/lib/map/fixtures/composition-district';
import { mulberry32 } from '../../src/lib/map/test/synthetic-city';
import { MIN_TILE_Z } from '../../src/lib/map/mesh/tiles';
import { M_PER_DEG_LAT, M_PER_DEG_LNG } from '../../src/lib/plan/geometry';
import type { SfhMapDebug } from '../../src/lib/map/debug';
import type { HideFeed } from '../../src/lib/map/test/synthetic-history';
import type { BarMode, HideEntry } from '../../src/lib/map/types';
import { newVisitor } from '../helpers/game';
import { PULSE_MS } from '../../src/lib/map/timelapse/constants';
import { BAR_MS, pct, transitLayersOn, verdict } from './bench-util';

type Win = Window & { __sfhMap?: SfhMapDebug; __sfhBrush?: SfhBrushDebug };

/**
 * Lots drawn last frame that the sim layer holds a say on. The lot days clear lots on the GPU and
 * scrubbing writes no lot state, so this stays 0 through every case.
 */
const simSays = (page: Page) =>
  page.evaluate(() => {
    const hook = (window as Win).__sfhMap!;
    let n = 0;
    for (const id of new Set(hook.renderedLots().map((b) => b.parcelId)))
      if (Object.keys(hook.lots?.sim.get(id) ?? {}).length > 0) n++;
    return n;
  });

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
/** The phone's default camera (src/lib/map/camera.ts defaultFrame(390)), on the 1280 px canvas. */
const PHONE = {
  center: [-122.4194, 37.7749] as [number, number],
  zoom: 12.2,
  pitch: 45,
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
  },
  {
    name: 'playback, phone default',
    daysPerS: PLAYBACK_DAYS_PER_S,
    limits: false,
    halos: false,
    city: false,
    far: false,
    pulse: false,
    camera: PHONE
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
    expect(await simSays(page)).toBe(0);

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
        demolished: s?.demolish.total ?? 0
      };
    });
    expect(after.cells).toBe(cells);
    // The mark cases drew their marks; the others none.
    expect(after.marks > 0).toBe(halos);
    // Only the city cases loaded the feed.
    expect(after.cityMarkers > 0).toBe(city);
    expect(after.barMode).toBe(far ? 'far' : 'street');
    // Playback and drag both cross demolition days, and scrubbing across them wrote no lot state.
    expect(after.demolished).toBeGreaterThan(0);
    const says = await simSays(page);
    expect(says).toBe(0);

    const sorted = [...deltas].sort((a, b) => a - b);
    const p50 = pct(sorted, 50);
    const p95 = pct(sorted, 95);
    const line =
      `bench:map timeline=${name} frames=${deltas.length} projects=${projects} ` +
      `p50=${p50.toFixed(1)}ms parts=${after.parts} ${limitsField(limitCounts)}` +
      halosField(halos, after) +
      cityField(city, after) +
      `p95=${p95.toFixed(1)}ms ` +
      `simSays=${says} bar=${BAR_MS}ms ${verdict(p95)} ` +
      `dpr=${dpr} renderer="${renderer}"`;
    console.log(line);
    test.info().annotations.push({ type: 'bench:map', description: line });
    expect(p95, line).toBeLessThanOrEqual(BAR_MS);
  });

// Hover (docs/dev/map-perf.md "Sim mesh cases"): playback at the bench camera with no pan, and a
// mouse moving over the canvas every frame (a pointermove on the canvas, as a resting mouse that
// moves sends), so each frame runs the hover pick (the pick pass and its readPixels) over the
// timeline's buildings. Held to the timeline bar.
test('bench:map: timeline playback + hover', async ({ page }) => {
  await transitLayersOn(page);
  await newVisitor(page);
  await page.goto('/');
  await expect(page.getByTestId('map-root')).toHaveAttribute('data-state', 'ready', {
    timeout: 30_000
  });
  await page.waitForFunction(() => !!(window as Win).__sfhMap?.snapshot());
  await page.waitForFunction(() => !!(window as Win).__sfhBrush?.ready);
  const { cells } = await page.evaluate(
    (n) => (window as Win).__sfhMap!.loadSyntheticTimeline(1, n, false),
    PROJECTS
  );
  await page.waitForFunction(
    (n) => {
      const s = (window as Win).__sfhMap!.timelineSnapshot();
      return !!s && s.cells >= n && s.pending === 0;
    },
    cells,
    { timeout: 120_000 }
  );
  await page.evaluate((d) => (window as Win).__sfhMap!.setTime(d), DAY_START);
  await page.evaluate(
    (f) =>
      new Promise<void>((resolve) => {
        const map = (window as Win).__sfhMap!.map!;
        map.once('idle', () => resolve());
        map.jumpTo(f);
      }),
    DOWNTOWN
  );
  const deltas = await page.evaluate(
    ({ ms, d0, d1, rate }) =>
      new Promise<number[]>((resolve) => {
        const hook = (window as Win).__sfhMap!;
        const canvas = hook.map!.getCanvas();
        const box = canvas.getBoundingClientRect();
        const span = d1 - d0;
        const out: number[] = [];
        let start = -1;
        let last = -1;
        const step = (t: number) => {
          if (start < 0) start = last = t;
          const dt = t - last;
          if (dt > 0) out.push(dt);
          last = t;
          const el = t - start;
          if (el >= ms) return resolve(out);
          const phase = ((rate * el) / 1000) % (2 * span);
          hook.setTime(d0 + (phase <= span ? phase : 2 * span - phase));
          // A circle of a third of the canvas's height around its centre, once every 2 s.
          const a = (2 * Math.PI * el) / 2000;
          canvas.dispatchEvent(
            new PointerEvent('pointermove', {
              pointerType: 'mouse',
              bubbles: true,
              clientX: box.left + box.width / 2 + (Math.cos(a) * box.height) / 3,
              clientY: box.top + box.height / 2 + (Math.sin(a) * box.height) / 3
            })
          );
          requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }),
    { ms: PAN_MS, d0: DAY_START, d1: DAY_END, rate: PLAYBACK_DAYS_PER_S }
  );
  const sorted = [...deltas].sort((a, b) => a - b);
  const p50 = pct(sorted, 50);
  const p95 = pct(sorted, 95);
  const line =
    `bench:map timeline=playback + hover frames=${deltas.length} projects=${PROJECTS} ` +
    `p50=${p50.toFixed(1)}ms p95=${p95.toFixed(1)}ms load=${loadAverage()} ` +
    `bar=${BAR_MS}ms ${verdict(p95)}`;
  console.log(line);
  test.info().annotations.push({ type: 'bench:map', description: line });
  expect(p95, line).toBeLessThanOrEqual(BAR_MS);
});

// Run swap (docs/dev/map-perf.md "Sim mesh cases"): during playback at the bench camera, a
// second synthetic run (`makeSyntheticTimeline(2, 30000)`) goes in as a `swap: true` revision 0
// over the first, as the simulation swaps runs. From the frame it is applied until SimBuildings
// has drained (`timelinePending() === 0`: the controller's steps and SimBuildings' ops; read each
// frame, where the timeline's snapshot would cost the frame several ms), the largest rAF gap and the frames over
// 50 ms; the apply call's own time and the longest long task (pre-flight S1); and each frame over
// 50 ms with the sim bytes on the GPU then. The controller hands the cells over in steps (pre-flight
// S1). The "bars off" variant, which takes deck's stage bars out, is held to no frame over the 50 ms
// slice bar. With the bars it is report only: their rebuild over 30,000 projects (about 50 ms, as
// before this branch) is one task after the last step, a known limit while the bars stay on deck.

/** The slice bar: no frame of an install over this (docs/dev/map-perf.md "Budgets"). */
const SLICE_BAR_MS = 50;
/** Frames before the install, and after the drain, counted in the gaps. */
const LEAD_FRAMES = 30;
const TAIL_FRAMES = 10;

/** What a frame-gap watch over an install saw. */
interface InstallWatch {
  /** rAF gaps from the frame the install ran in until TAIL_FRAMES after the drain. */
  gaps: number[];
  /** SimBuildings' bytes on the GPU at each gap's frame. */
  bytes: number[];
  applyMs: number;
  /** Long tasks (>= 50 ms) that ended after the install was called, ms each. */
  longTasks: number[];
  /** From the install call to the first frame with nothing pending, ms. */
  drainMs: number;
}

type WatchWin = Win & {
  /** Runs `install` on frame LEAD_FRAMES of a rAF loop (`onFrame` each frame) and watches it. */
  __watchInstall?: (
    install: () => number,
    drained: () => boolean,
    onFrame: (t: number) => void,
    lead: number,
    tail: number
  ) => Promise<InstallWatch>;
};

/** Puts `__watchInstall` on the page. */
async function installWatch(page: Page): Promise<void> {
  await page.evaluate(() => {
    (window as WatchWin).__watchInstall = (install, drained, onFrame, lead, tail) =>
      new Promise((resolve) => {
        const hook = (window as WatchWin).__sfhMap!;
        const longTasks: number[] = [];
        let appliedAt = -1;
        const obs = new PerformanceObserver((l) => {
          for (const e of l.getEntries())
            if (appliedAt >= 0 && e.startTime + e.duration >= appliedAt) longTasks.push(e.duration);
        });
        obs.observe({ type: 'longtask' });
        const gaps: number[] = [];
        const bytes: number[] = [];
        let last = -1;
        let frame = 0;
        let applyMs = 0;
        let drainMs = -1;
        let after = 0;
        const step = (t: number) => {
          if (appliedAt >= 0) {
            gaps.push(t - last);
            bytes.push(hook.simStats()?.bytes ?? 0);
          }
          last = t;
          onFrame(t);
          if (frame++ === lead) {
            appliedAt = performance.now();
            applyMs = install();
          } else if (appliedAt >= 0) {
            if (drainMs < 0 && drained()) drainMs = t - appliedAt;
            if (drainMs >= 0 && ++after >= tail) {
              obs.disconnect();
              return resolve({ gaps, bytes, applyMs, longTasks, drainMs });
            }
          }
          requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      });
  });
}

/**
 * Shared line fields of an install watch: the four longest frames as index:ms, and the frames over
 * the bar as index:ms@MB (SimBuildings' bytes on the GPU then).
 */
function watchFields(w: InstallWatch): string {
  const over = w.gaps.flatMap((g, i) =>
    g > SLICE_BAR_MS ? [`${i}:${g.toFixed(0)}@${(w.bytes[i] / 1024 / 1024).toFixed(0)}MB`] : []
  );
  const maxGap = Math.max(0, ...w.gaps);
  const top = w.gaps
    .map((g, i) => [g, i] as const)
    .sort((a, b) => b[0] - a[0])
    .slice(0, 4)
    .map(([g, i]) => `${i}:${g.toFixed(0)}`);
  const longest = Math.max(0, ...w.longTasks);
  return (
    `frames=${w.gaps.length} maxGap=${maxGap.toFixed(1)}ms top=[${top.join(',')}] ` +
    `over50=${over.length} ` +
    `overFrames=[${over.join(',')}] applyMs=${w.applyMs.toFixed(1)} ` +
    `longestTask=${longest.toFixed(0)}ms longTasks=${w.longTasks.length} ` +
    `drainMs=${w.drainMs.toFixed(0)} simMB=${(Math.max(0, ...w.bytes) / 1024 / 1024).toFixed(0)}`
  );
}

for (const bars of [true, false])
  test(`bench:map: timeline run swap${bars ? '' : ', bars off'}`, async ({ page }) => {
    await transitLayersOn(page);
    await newVisitor(page);
    await page.goto('/');
    await expect(page.getByTestId('map-root')).toHaveAttribute('data-state', 'ready', {
      timeout: 30_000
    });
    await page.waitForFunction(() => !!(window as Win).__sfhMap?.snapshot());
    await page.waitForFunction(() => !!(window as Win).__sfhBrush?.ready);
    const { cells } = await page.evaluate(
      (n) => (window as Win).__sfhMap!.loadSyntheticTimeline(1, n, false),
      PROJECTS
    );
    await page.waitForFunction(
      (n) => {
        const s = (window as Win).__sfhMap!.timelineSnapshot();
        return !!s && s.cells >= n && s.pending === 0;
      },
      cells,
      { timeout: 120_000 }
    );
    await setBars(page, false);
    if (!bars) await page.evaluate(() => (window as Win).__sfhMap!.setBarMode('off'));
    await page.evaluate((d) => (window as Win).__sfhMap!.setTime(d), DAY_START);
    await page.evaluate(
      (f) =>
        new Promise<void>((resolve) => {
          const map = (window as Win).__sfhMap!.map!;
          map.once('idle', () => resolve());
          map.jumpTo(f);
        }),
      DOWNTOWN
    );
    const budget = await page.evaluate(() => (window as Win).__sfhMap!.simUploadBytesPerFrame);
    await installWatch(page);
    const watch = await page.evaluate(
      async ({ n, d0, d1, rate, lead, tail }) => {
        const w = window as WatchWin;
        const hook = w.__sfhMap!;
        const apply = await hook.prepareSyntheticSwap(2, n);
        const span = d1 - d0;
        let start = -1;
        return w.__watchInstall!(
          apply,
          () => hook.timelinePending() === 0,
          (t) => {
            if (start < 0) start = t;
            const phase = ((rate * (t - start)) / 1000) % (2 * span);
            hook.setTime(d0 + (phase <= span ? phase : 2 * span - phase));
          },
          lead,
          tail
        );
      },
      {
        n: PROJECTS,
        d0: DAY_START,
        d1: DAY_END,
        rate: PLAYBACK_DAYS_PER_S,
        lead: LEAD_FRAMES,
        tail: TAIL_FRAMES
      }
    );
    const after = await page.evaluate(() => (window as Win).__sfhMap!.timelineSnapshot()!);
    expect(after.cells).toBe(cells);
    const over = watch.gaps.filter((g) => g > SLICE_BAR_MS).length;
    const line =
      `bench:map case=run-swap${bars ? '' : '-bars-off'} projects=${PROJECTS} cells=${cells} ` +
      `${watchFields(watch)} uploadMB=${budget / 1024 / 1024} load=${loadAverage()} ` +
      `bar=${SLICE_BAR_MS}ms ${caseVerdict(over === 0 ? 0 : Infinity, !bars)}`;
    console.log(line);
    test.info().annotations.push({ type: 'bench:map', description: line });
    if (!bars) expect(over, line).toBe(0);
  });

// History scale cases (docs/dev/map-perf.md "History scale cases"): the history page's load on the
// real page and SimMap: `makeSyntheticHistory(1)` (20,000 slots with build days, the record's
// hides times 1.5 (4,235 entries, one edge each, bunched as the record's), 30,000 look records) in
// bar mode 'off', played over the ruler (2005-01-01 to 2026-12-04) or dragged back and forth
// across it, during the same pan, at zoom 15.5 over the Mission (the dense quarter and the
// fixture's surveyed buildings, whose lots carry hide entries) and at the desktop default. The
// stress case (12,000 hide entries, desktop playback) prints its line and never fails the run.

/** The ruler (src/lib/map/test/synthetic-history.ts HISTORY_FROM, HISTORY_TO). */
const HISTORY_FROM = 12784;
const HISTORY_TO = 20791;
/** The Mission, over the fixture's buildings, at the street cases' zoom and pitch. */
const MISSION = {
  center: [-122.4185, 37.7602] as [number, number],
  zoom: 15.5,
  pitch: 55,
  bearing: 0
};
/**
 * Cells of this many metres (`makeSyntheticHistory`'s `cellM`); unset: `HISTORY_CELL_M`. For
 * measuring other sizes: `VITE_SFH_HISTORY_CELL_M=1500 npm run bench:map -- --grep "history scale"`.
 */
/** The whole city at zoom 11.5, from the desktop default's centre and bearing. */
const WHOLE_CITY = { ...CITY, zoom: 11.5 };
const HISTORY_CELL_M = process.env.VITE_SFH_HISTORY_CELL_M
  ? Number(process.env.VITE_SFH_HISTORY_CELL_M)
  : undefined;
/**
 * The gate runs on the real dataset (`SFH_BENCH_DATASET=2026-12-04-fd00b53d`): the history's lots
 * are that version's own lots with surveyed buildings, so every hide acts on a building the tiles
 * draw. Without it the cases run on fixture-0 as a quick check, where only 23 lots are drawn.
 */
const HISTORY_DATASET = process.env.SFH_BENCH_DATASET;
/**
 * On the real dataset, the fewest hidden lots with a drawn building in view at each shown day, by
 * camera: set below the counts seen on 2026-12-17 (docs/dev/map-perf.md "History scale cases").
 */
const HIDDEN_DRAWN_FLOOR = { street: 40, desktop: 100 };
/**
 * The floor at a camera: none on fixture-0, whose few drawn lots may all be out of view, none with
 * no hides, and none below the mesh tiles' least zoom (`MIN_TILE_Z`, 12), where no existing
 * building is drawn to hide (the whole city at 11.5).
 */
const hiddenDrawnFloor = (camera: { zoom: number }, hides: HideFeed) =>
  !HISTORY_DATASET || hides === 'none' || camera.zoom < MIN_TILE_Z
    ? 0
    : camera === MISSION
      ? HIDDEN_DRAWN_FLOOR.street
      : HIDDEN_DRAWN_FLOOR.desktop;
/** Hide entries by feed: the record's mix times 1.5, the stress feed, none. */
const HIDE_ENTRIES: Record<HideFeed, number> = { record: 4_235, stress: 12_000, none: 0 };
/**
 * `SFH_BENCH_CPU_THROTTLE=4` adds the desktop default's playback at that CPU slowdown (Chromium's
 * `Emulation.setCPUThrottlingRate`), with and without the hides: a rough guide to a slower
 * computer, reported only.
 */
const CPU_THROTTLE = Number(process.env.SFH_BENCH_CPU_THROTTLE ?? 0);
/** Days whose shown looks and buildings the line reports: 2008-07-01, 2016-01-01, 2024-07-01. */
const SHOWN_DAYS = [14061, 16801, 19905];

const HISTORY_DRAG_DAYS_PER_S = (HISTORY_TO - HISTORY_FROM) / (DRAG_SWEEP_MS / 1000);
interface HistoryCase {
  name: string;
  daysPerS: number;
  camera: typeof CITY | typeof MISSION;
  hides: HideFeed;
  /** Held to the bar; a report-only case prints its line and passes. */
  gate: boolean;
  throttle?: number;
}
const HISTORY_CASES: HistoryCase[] = [
  { name: 'playback, zoom 15.5', daysPerS: PLAYBACK_DAYS_PER_S, camera: MISSION },
  { name: 'drag, zoom 15.5', daysPerS: HISTORY_DRAG_DAYS_PER_S, camera: MISSION },
  { name: 'playback, desktop default', daysPerS: PLAYBACK_DAYS_PER_S, camera: CITY },
  { name: 'drag, desktop default', daysPerS: HISTORY_DRAG_DAYS_PER_S, camera: CITY },
  { name: 'playback, whole city', daysPerS: PLAYBACK_DAYS_PER_S, camera: WHOLE_CITY }
].map((c) => ({ ...c, hides: 'record' as const, gate: true }));
HISTORY_CASES.push({
  name: 'stress, 12,000 hides, playback, desktop default',
  daysPerS: PLAYBACK_DAYS_PER_S,
  camera: CITY,
  hides: 'stress',
  gate: false
});
if (CPU_THROTTLE > 1)
  for (const hides of ['record', 'none'] as const)
    HISTORY_CASES.push({
      name: `${CPU_THROTTLE}x CPU, ${hides === 'none' ? 'no hides' : 'hides'}, playback, desktop default`,
      daysPerS: PLAYBACK_DAYS_PER_S,
      camera: CITY,
      hides,
      gate: false,
      throttle: CPU_THROTTLE
    });

/** Sets the day and waits until nothing is pending and two frames have drawn it. */
async function settleAt(page: Page, day: number) {
  await page.evaluate((d) => (window as Win).__sfhMap!.setTime(d), day);
  await page.waitForFunction(
    () => (window as Win).__sfhMap!.timelineSnapshot()?.pending === 0,
    null,
    {
      timeout: 60_000
    }
  );
  await page.evaluate(
    () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
  );
}

for (const { name, daysPerS, camera, hides, gate, throttle } of HISTORY_CASES)
  test(`bench:map: history scale ${name}`, async ({ page }) => {
    await transitLayersOn(page);
    await newVisitor(page);
    await page.goto('/');
    await expect(page.getByTestId('map-root')).toHaveAttribute('data-state', 'ready', {
      timeout: 30_000
    });
    await page.waitForFunction(() => !!(window as Win).__sfhMap?.snapshot());
    await page.waitForFunction(() => !!(window as Win).__sfhBrush?.ready);
    const renderer = await page.evaluate(() => {
      const gl = document.createElement('canvas').getContext('webgl2');
      const ext = gl?.getExtension('WEBGL_debug_renderer_info');
      const r = gl && ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : 'unknown';
      gl?.getExtension('WEBGL_lose_context')?.loseContext();
      return r;
    });
    const dpr = await page.evaluate(() => devicePixelRatio);

    // The page opens at the record's date.
    await page.evaluate((d) => (window as Win).__sfhMap!.setTime(d), HISTORY_TO);
    const counts = await page.evaluate(
      ({ m, d, f }) =>
        (window as Win).__sfhMap!.loadSyntheticHistory(1, m ?? undefined, d ?? undefined, f),
      { m: HISTORY_CELL_M ?? null, d: HISTORY_DATASET ?? null, f: hides }
    );
    expect(counts).toMatchObject({ slots: 20_000, hides: HIDE_ENTRIES[hides], looks: 30_000 });
    expect([counts.from, counts.to]).toEqual([HISTORY_FROM, HISTORY_TO]);
    await page.waitForFunction(
      (n) => ((window as Win).__sfhMap!.timelineSnapshot()?.cells ?? 0) >= n,
      counts.cells,
      { timeout: 120_000 }
    );
    await page.evaluate(
      (f) =>
        new Promise<void>((resolve) => {
          const map = (window as Win).__sfhMap!.map!;
          map.once('idle', () => resolve());
          map.jumpTo(f);
        }),
      camera
    );
    await settleAt(page, HISTORY_TO);
    expect(await simSays(page)).toBe(0);

    // What three days show at this camera: looks drawn (the snapshot, with the zoom gate), looks
    // and buildings in time in the view, lots hidden citywide.
    const shown: string[] = [];
    for (const day of SHOWN_DAYS) {
      await settleAt(page, day);
      const s = await page.evaluate((d) => {
        const m = (window as Win).__sfhMap!;
        return { drawn: m.timelineSnapshot()!.looksShown, ...m.syntheticHistoryShown(d)! };
      }, day);
      expect(s.looks).toBeGreaterThan(0);
      expect(s.drawn).toBeGreaterThan(0);
      expect(s.hiddenDrawn).toBeGreaterThanOrEqual(hiddenDrawnFloor(camera, hides));
      shown.push(`${day}:${s.drawn}/${s.looks}/${s.buildings}/${s.hiddenLots}/${s.hiddenDrawn}`);
    }
    await settleAt(page, HISTORY_FROM);

    const unthrottle = await throttleCpu(page, throttle);
    // Frame gaps, and the hide edges each frame's setTime crossed.
    const { deltas, crossed } = await page.evaluate(
      ({ ms, speed, start: d0, end: d1, rate }) =>
        new Promise<{ deltas: number[]; crossed: number[] }>((resolve) => {
          const hook = (window as Win).__sfhMap!;
          const map = hook.map!;
          const span = d1 - d0;
          const out: number[] = [];
          const edges: number[] = [];
          let start = -1;
          let last = -1;
          let day = d0;
          const step = (t: number) => {
            if (start < 0) start = last = t;
            const dt = t - last;
            if (dt > 0) out.push(dt);
            last = t;
            const el = t - start;
            if (el >= ms) return resolve({ deltas: out, crossed: edges });
            const phase = ((rate * el) / 1000) % (2 * span);
            const next = d0 + (phase <= span ? phase : 2 * span - phase);
            edges.push(hook.syntheticHistoryEdges(day, next));
            day = next;
            hook.setTime(next);
            const dir = Math.floor(el / 2500) % 2 === 0 ? 1 : -1;
            map.panBy([(dir * speed * dt) / 1000, 0], { animate: false });
            requestAnimationFrame(step);
          };
          requestAnimationFrame(step);
        }),
      { ms: PAN_MS, speed: PAN_PX_PER_S, start: HISTORY_FROM, end: HISTORY_TO, rate: daysPerS }
    );
    await unthrottle();

    const after = await page.evaluate(() => {
      const m = (window as Win).__sfhMap!;
      const s = m.timelineSnapshot();
      return {
        cells: s?.cells ?? 0,
        looks: s?.looks ?? 0,
        bars: s?.bars ?? 0,
        barMode: s?.barMode ?? 'street',
        hides: s?.demolish.total ?? 0
      };
    });
    // Nothing replaced the synthetic history during the pan; no bars in mode 'off'.
    expect(after.cells).toBe(counts.cells);
    expect(after.looks).toBe(counts.looks);
    expect(after.barMode).toBe('off');
    expect(after.bars).toBe(0);
    expect(after.hides).toBe(HIDE_ENTRIES[hides]);
    // Scrubbing across the hide edges wrote no lot state.
    const says = await simSays(page);
    expect(says).toBe(0);

    const sorted = [...deltas].sort((a, b) => a - b);
    const p50 = pct(sorted, 50);
    const p95 = pct(sorted, 95);
    const crossedSorted = [...crossed].sort((a, b) => a - b);
    const crossedMean = crossed.reduce((a, b) => a + b, 0) / Math.max(1, crossed.length);
    const load = loadAverage();
    const line =
      `bench:map history=${name} frames=${deltas.length} p50=${p50.toFixed(1)}ms ` +
      `p95=${p95.toFixed(1)}ms edges/frame(pan) mean=${crossedMean.toFixed(1)} ` +
      `p95=${pct(crossedSorted, 95)} max=${crossedSorted.at(-1) ?? 0} ` +
      `edges/frame(3x) mean=${counts.edgesMean.toFixed(1)} p95=${counts.edgesP95} ` +
      `max=${counts.edgesMax} edges=${counts.edges} load=${load} ` +
      `slots=${counts.slots} cells=${counts.cells} parts=${counts.parts} ` +
      `partVertices=${counts.partVertices} hides=${counts.hides} looks=${counts.looks} ` +
      `tapeDashes=${counts.tapeDashes} unbuiltDashes=${counts.unbuiltDashes} ` +
      `lookVertices=${counts.lookVertices} dataset=${HISTORY_DATASET ?? 'fixture-0'} shown(day:drawn/looks/buildings/hidden/hiddenDrawn)=${shown.join(',')} ` +
      `simSays=${says} bar=${BAR_MS}ms ` +
      `${caseVerdict(p95, gate)} dpr=${dpr} renderer="${renderer}"`;
    console.log(line);
    test.info().annotations.push({ type: 'bench:map', description: line });
    expect(p95, line).toBeLessThanOrEqual(caseBar(gate));
  });

// History install (docs/dev/map-perf.md "Sim mesh cases"): the gate's history (real dataset with
// SFH_BENCH_DATASET) installed at the record's date over the Mission, update and looks in one
// task as the page sends them; from that frame until SimBuildings holds every cell and has
// drained, the same watch as the run swap's. SimMap runs the update in a later task, so its
// `applyMs` is the call alone; the longest long task is the install's own time (pre-flight S1). Held to no frame over the 50 ms slice bar but
// one install frame, which the history scale perf spec accepts once at load (up to 150 ms,
// `LOOKS_FRAME_MS`): the line names it. Its cause is not yet timed apart (deleting deck's
// sand, slab and stalled-floor sublayers did not remove it).
/** The one install frame allowed past the slice bar; its cause is not yet timed apart. */
const LOOKS_FRAME_MS = 150;

test('bench:map: history install', async ({ page }) => {
  await transitLayersOn(page);
  await newVisitor(page);
  await page.goto('/');
  await expect(page.getByTestId('map-root')).toHaveAttribute('data-state', 'ready', {
    timeout: 30_000
  });
  await page.waitForFunction(() => !!(window as Win).__sfhMap?.snapshot());
  await page.waitForFunction(() => !!(window as Win).__sfhBrush?.ready);
  await page.evaluate(
    (f) =>
      new Promise<void>((resolve) => {
        const map = (window as Win).__sfhMap!.map!;
        map.once('idle', () => resolve());
        map.jumpTo(f);
      }),
    MISSION
  );
  await page.evaluate((d) => (window as Win).__sfhMap!.setTime(d), HISTORY_TO);
  const budget = await page.evaluate(() => (window as Win).__sfhMap!.simUploadBytesPerFrame);
  await installWatch(page);
  const { watch, counts } = await page.evaluate(
    async ({ m, d, lead, tail }) => {
      const w = window as WatchWin;
      const hook = w.__sfhMap!;
      const install = await hook.prepareSyntheticHistory(1, m ?? undefined, d ?? undefined);
      let counts = { cells: 0, slots: 0 };
      const watch = await w.__watchInstall!(
        () => {
          const c = install();
          counts = { cells: c.cells, slots: c.slots };
          return c.applyMs;
        },
        () => {
          return hook.simStats()!.cells >= counts.cells && hook.timelinePending() === 0;
        },
        () => {},
        lead,
        tail
      );
      return { watch, counts };
    },
    { m: HISTORY_CELL_M ?? null, d: HISTORY_DATASET ?? null, lead: LEAD_FRAMES, tail: TAIL_FRAMES }
  );
  // Past the slice bar: at most the one frame that builds the looks' layers, under its own bar.
  const over = watch.gaps.filter((g) => g > SLICE_BAR_MS);
  const pass = over.length === 0 || (over.length === 1 && over[0] <= LOOKS_FRAME_MS);
  const line =
    `bench:map case=history-install dataset=${HISTORY_DATASET ?? 'fixture-0'} ` +
    `slots=${counts.slots} cells=${counts.cells} ${watchFields(watch)} ` +
    `uploadMB=${budget / 1024 / 1024} load=${loadAverage()} bar=${SLICE_BAR_MS}ms ` +
    `looksFrameBar=${LOOKS_FRAME_MS}ms ${pass ? 'PASS' : 'FAIL'}`;
  console.log(line);
  test.info().annotations.push({ type: 'bench:map', description: line });
  expect(pass, line).toBe(true);
});

/** The bar a case is held to: none for a report-only case. */
function caseBar(gate: boolean): number {
  return gate ? BAR_MS : Infinity;
}
function caseVerdict(p95: number, gate: boolean): string {
  return gate ? verdict(p95) : `report only (${verdict(p95)})`;
}
/** Slows the page's CPU by `rate` (none when unset); resolves to the undo. */
async function throttleCpu(page: Page, rate: number | undefined): Promise<() => Promise<void>> {
  if (!rate) return async () => {};
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate });
  return async () => {
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    await cdp.detach();
  };
}
/** The machine's 1, 5 and 15 minute load averages, for the line. */
function loadAverage(): string {
  return loadavg()
    .map((x) => x.toFixed(2))
    .join('/');
}

// The page in the bench (docs/dev/map-perf.md "History page cases"): /history itself, its worker,
// its playhead and its headline, on fixture-0, reading Task 4's synthetic history written as a
// page file (`syntheticHistoryFile`) and served by page.route in place of the committed fixture.
// The page's own Play at 3x (3 years a second) runs from 2005 to the record's date, about 7.3 s,
// during the same pan, at zoom 15.5 over the Mission and at the desktop default.

/** Lots with one building (or a Planning case, or a permit never begun) and its slots. */
const FILE_SLOT_LOTS = 14_500;
/** Of them, those whose building had a Planning case that left two years before it began. */
const FILE_OUTLINE_PAIRS = 2_500;
/** Of the begun buildings, those whose lot was demolished and cleared for them. */
const FILE_CLEARED = 3_750;
/** Lots whose building stalled: half with floors, half a slab; half of each resumed. */
const FILE_STALLED = 2_000;
/** Lots with one alteration the City's list names: a tag. */
const FILE_TAGS = 1_500;
/** The share of the begun and stalled buildings' lots that carry a tile building (hides). */
const FILE_TILE_SHARE = 0.3;
/** The dense quarter's centre (the Mission and SoMa) and the city's land, as Task 4's. */
const FILE_DENSE = { lng: -122.41, lat: 37.769, share: 0.4, pitchM: 70 };
const FILE_CITY = { w: -122.51, s: 37.708, e: -122.37, n: 37.81 };
const FILE_STOREYS: [stories: number, weight: number][] = [
  [1, 10],
  [2, 15],
  [3, 15],
  [5, 15],
  [6, 10],
  [8, 10],
  [12, 8],
  [20, 7],
  [40, 6],
  [50, 4]
];

const dayText = (day: number) => new Date(day * 86_400_000).toISOString().slice(0, 10);

/** A ring of [lng, lat] as the file writes it: decimetres from `anchor`, delta-coded, open. */
function encodeRing(ring: [number, number][], anchor: [number, number]): EncodedRing {
  const open =
    ring.length > 1 && ring[0][0] === ring.at(-1)![0] && ring[0][1] === ring.at(-1)![1]
      ? ring.slice(0, -1)
      : ring;
  const out: number[] = [];
  let [px, py] = [0, 0];
  for (const [lng, lat] of open) {
    const x = Math.round((lng - anchor[0]) * M_PER_DEG_LNG * 10);
    const y = Math.round((lat - anchor[1]) * M_PER_DEG_LAT * 10);
    out.push(x - px, y - py);
    [px, py] = [x, y];
  }
  return out;
}

interface FileExemplar {
  lot: EncodedRing;
  parts: { ring: EncodedRing; topM: number }[];
  building: GeneratedBuilding;
}

/** Real generated buildings on their lots, encoded around each lot's label point. */
function fileExemplars(): Map<number, FileExemplar[]> {
  const out = new Map<number, FileExemplar[]>();
  for (const [stories] of FILE_STOREYS) {
    const { parcels, buildings } = compositionDistrict(42, stories);
    const byId = new Map(parcels.map((p) => [p.id, p]));
    out.set(
      stories,
      buildings
        .filter((b) => b.stories === stories)
        .map((building) => {
          const p = byId.get(building.parcelId)!;
          return {
            building,
            lot: encodeRing(toLngLat(p.polygon[0], p.labelPoint), p.labelPoint),
            parts: building.parts.map((part) => ({
              ring: encodeRing(part.footprint, p.labelPoint),
              topM: part.topM
            }))
          };
        })
    );
  }
  return out;
}

/**
 * Task 4's synthetic history (src/lib/map/test/synthetic-history.ts) written as a page file, so
 * the page's own rules (planHistory, historyFeed) make its slots, hides and looks: the same
 * ruler, real generated buildings of 1 to 50 storeys, two fifths of the lots in the dense quarter,
 * outlines that left before a later building, cleared lots, stalled sites and tags, in about the
 * same numbers. The hand-built file's projects and lots (fixture-0's surveyed lots) ride along, so
 * hides act on buildings the tiles draw. Tier 4: made-up test values, never data.
 */
function syntheticHistoryFile(seed: number, hand: HistoryFile): HistoryFile {
  const rnd = mulberry32(seed);
  const between = (lo: number, hi: number) => lo + Math.floor(rnd() * (hi - lo + 1));
  const ex = fileExemplars();
  const weights = FILE_STOREYS.reduce((a, [, w]) => a + w, 0);
  const pickExemplar = () => {
    let r = rnd() * weights;
    let stories = FILE_STOREYS[0][0];
    for (const [s, w] of FILE_STOREYS)
      if ((r -= w) < 0) {
        stories = s;
        break;
      }
    const list = ex.get(stories)!;
    return list[Math.floor(rnd() * list.length)];
  };
  const nLots = FILE_SLOT_LOTS + FILE_STALLED + FILE_TAGS;
  const nDense = Math.round(nLots * FILE_DENSE.share);
  const denseSide = Math.ceil(Math.sqrt(nDense));
  const cityCols = Math.ceil(Math.sqrt(nLots - nDense));
  const anchorOf = (i: number): [number, number] => {
    if (i < nDense) {
      const [c, r] = [i % denseSide, Math.floor(i / denseSide)];
      const off = (k: number) => (k - denseSide / 2) * FILE_DENSE.pitchM;
      return [FILE_DENSE.lng + off(c) / M_PER_DEG_LNG, FILE_DENSE.lat + off(r) / M_PER_DEG_LAT];
    }
    const k = i - nDense;
    const [c, r] = [k % cityCols, Math.floor(k / cityCols)];
    const rows = Math.ceil((nLots - nDense) / cityCols);
    return [
      FILE_CITY.w + ((c + 0.5) * (FILE_CITY.e - FILE_CITY.w)) / cityCols,
      FILE_CITY.s + ((r + 0.5) * (FILE_CITY.n - FILE_CITY.s)) / rows
    ];
  };
  // Roles by a seeded shuffle, so slots, stalled sites and tags mix across the city.
  const role = new Uint8Array(nLots); // 0 slot, 1 stalled, 2 tag
  const order = Array.from({ length: nLots }, (_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  order.forEach(
    (lot, k) => (role[lot] = k < FILE_SLOT_LOTS ? 0 : k < FILE_SLOT_LOTS + FILE_STALLED ? 1 : 2)
  );

  const projects: Project[] = [...hand.record.projects];
  const lots: HistoryShapes['lots'] = { ...hand.shapes.lots };
  const buildings: HistoryShapes['buildings'] = { ...hand.shapes.buildings };
  let pairs = 0;
  let cleared = 0;
  let stalled = 0;
  for (let i = 0; i < nLots; i++) {
    const id = `syn${seed}-${String(i).padStart(5, '0')}`;
    const anchor = anchorOf(i);
    const e = pickExemplar();
    const things: Thing[] = [];
    const lotIds = [id];
    let solid = false;
    const building = (fields: Partial<NewBuilding>) => {
      const b: NewBuilding = {
        id: `${id}:b`,
        project: id,
        lots: lotIds,
        kind: 'building',
        filedAs: 'building',
        homes: e.building.units,
        stories: e.building.stories,
        certificates: [],
        images: [],
        documents: [],
        imageRead: false,
        homesPermitted: e.building.units,
        ...fields
      };
      things.push(b);
      buildings[b.id] = {
        by: 'generator',
        typology: e.building.typology,
        stories: e.building.stories,
        parts: e.parts
      };
      solid = true;
      return b;
    };
    const buildDays = Math.round(
      (e.building.stories <= 3
        ? 570
        : e.building.stories <= 7
          ? 662
          : e.building.stories <= 12
            ? 763
            : 963) *
        (0.6 + 0.8 * rnd())
    );
    if (role[i] === 0) {
      const r = rnd();
      if (r < 0.08) {
        const filed = between(HISTORY_FROM, HISTORY_TO - 30);
        things.push({
          id: `${id}:c`,
          project: id,
          lots: lotIds,
          kind: 'case',
          filed: dayText(filed),
          homesAppliedFor: e.building.units,
          events: [dayText(filed)]
        });
      } else if (r < 0.13) {
        const issued = between(HISTORY_TO - 1500, HISTORY_TO - 10);
        building({ filed: dayText(issued - between(60, 500)), issued: dayText(issued) });
      } else {
        const start = between(HISTORY_FROM + 400, HISTORY_TO - 30);
        const issued = start - between(30, 400);
        const filed = issued - between(60, 500);
        const done = start + buildDays;
        building({
          filed: dayText(filed),
          issued: dayText(issued),
          workBegan: dayText(start),
          ...(done <= HISTORY_TO ? { delivered: dayText(done) } : {})
        });
        if (pairs < FILE_OUTLINE_PAIRS) {
          pairs++;
          const caseFiled = filed - 730 - between(30, 1500);
          things.push({
            id: `${id}:c`,
            project: id,
            lots: lotIds,
            kind: 'case',
            filed: dayText(Math.max(HISTORY_FROM, caseFiled)),
            homesAppliedFor: e.building.units,
            events: [dayText(Math.max(HISTORY_FROM, caseFiled))]
          });
        } else if (cleared < FILE_CLEARED) {
          cleared++;
          const completed = start - between(30, 300);
          const demolished = completed - between(60, 250);
          things.push({
            id: `${id}:d`,
            project: id,
            lots: lotIds,
            kind: 'demolition',
            issued: dayText(Math.max(HISTORY_FROM + 1, demolished)),
            completed: dayText(completed),
            homesRemoved: between(1, 4)
          });
        }
      }
    } else if (role[i] === 1) {
      const start = between(HISTORY_FROM + 300, HISTORY_TO - 400);
      // Floors: paused well into the work; a slab: paused days after it began.
      const paused = Math.min(
        HISTORY_TO - 1,
        start + (stalled % 2 === 0 ? between(200, 600) : between(2, 10))
      );
      const resumed = paused + between(200, 1500);
      const documents: NewBuilding['documents'] = [
        { stated: 'paused', by: { day: dayText(paused) } }
      ];
      if (stalled % 4 >= 2 && resumed <= HISTORY_TO)
        documents.push({ stated: 'resumed', by: { day: dayText(resumed) } });
      stalled++;
      building({
        issued: dayText(start - between(30, 400)),
        workBegan: dayText(start),
        documents
      });
    } else {
      const completed = between(HISTORY_FROM, HISTORY_TO - 1);
      const net = between(1, 6) * (rnd() < 0.2 ? -1 : 1);
      const before = between(2, 12);
      things.push({
        id: `${id}:a`,
        project: id,
        lots: lotIds,
        kind: 'alteration',
        before,
        after: Math.max(0, before + net),
        completed: dayText(completed),
        city: { netHomes: net, day: dayText(Math.min(HISTORY_TO, completed + between(0, 60))) }
      });
    }
    lots[id] = {
      ring: e.lot,
      anchor,
      tileTopM: solid && rnd() < FILE_TILE_SHARE ? Math.max(...e.parts.map((p) => p.topM)) : null
    };
    projects.push({ id, name: `${i + 1} Synthetic St`, bucket: 0, things });
  }
  return {
    record: { ...hand.record, projects },
    shapes: { ...hand.shapes, datasetVersion: HISTORY_DATASET ?? 'fixture-0', lots, buildings }
  };
}

/** The hand-built file the e2e server serves (e2e/fixtures/history/<key>/history.json). */
function handFile(): HistoryFile {
  const dir = new URL('../fixtures/history/', import.meta.url);
  const key = readdirSync(dir).find((name) => /^[0-9a-f]{16}$/.test(name))!;
  return JSON.parse(readFileSync(new URL(`${key}/history.json`, dir), 'utf8')) as HistoryFile;
}
/**
 * A real page file: a key's folder as `cli.ts build` writes it (history.json and panel/), played on
 * the dataset it was built on (`SFH_BENCH_DATASET`). Unset: the synthetic file.
 */
const REAL_HISTORY = process.env.SFH_BENCH_HISTORY;
/** The served file, its days and what the page's own feed makes of it. */
interface PageFile {
  body: string;
  from: number;
  to: number;
  slots: number;
  looks: number;
  hides: HideEntry[];
}
let pageFileCache: PageFile | null = null;
/** The page file as served, made once per run: the real one when named, else the synthetic one. */
function pageFile(): PageFile {
  if (pageFileCache) return pageFileCache;
  let body: string;
  if (REAL_HISTORY) {
    body = readFileSync(join(REAL_HISTORY, 'history.json'), 'utf8');
    const version = (JSON.parse(body) as HistoryFile).shapes.datasetVersion;
    if (version !== HISTORY_DATASET)
      throw new Error(
        `SFH_BENCH_HISTORY's file is on dataset ${version}; set SFH_BENCH_DATASET=${version}`
      );
  } else body = JSON.stringify(syntheticHistoryFile(1, handFile()));
  const file = parseHistoryFile(JSON.parse(body));
  const feed = historyFeed(file);
  pageFileCache = {
    body,
    from: dayOfText(file.record.rulerStart),
    to: dayOfText(file.record.recordDate),
    slots: feed.update.cells.reduce((n, c) => n + c.slotProjectIds.length, 0),
    looks: feed.looks.kind.length,
    hides: feed.update.demolish
  };
  return pageFileCache;
}
/** The lots the file's own hide entries hide on `day`: what the lot days hide on it. */
function hiddenOn(hides: HideEntry[], day: number): number {
  const lots = new Set<string>();
  for (const h of hides)
    if (h.day <= day && (h.until === undefined || day < h.until)) lots.add(h.parcelId);
  return lots.size;
}
/**
 * The fewest the page must draw from the file: for the synthetic one, Task 4's scale less a
 * margin, so the hand-built fixture cannot stand in; a real one is held to its own feed below.
 */
const PAGE_FILE_FLOOR = REAL_HISTORY
  ? { slots: 1, looks: 1, hides: 1 }
  : { slots: 18_000, looks: 30_000, hides: 4_000 };
/** The line's names for the file and its dataset. */
const FILE_KIND = REAL_HISTORY ? 'real' : 'synthetic';
const CASE_SUFFIX = REAL_HISTORY ? ', real file' : '';
/** A play that has not reached the record's date by then has stalled. */
const PLAY_LIMIT_MS = 60_000;

for (const { name, camera } of [
  { name: 'zoom 15.5', camera: MISSION },
  { name: 'desktop default', camera: CITY }
])
  test(`bench:map: /history playback, ${name}${CASE_SUFFIX}`, async ({ page }) => {
    const file = pageFile();
    // The page's worker fetches the file; Chromium routes a dedicated worker's requests too.
    await page.route('**/history-data/*/history.json', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: file.body })
    );
    // A real file's panel buckets come from its own folder (none for the synthetic file).
    await page.route('**/history-data/*/panel/*.json', (route) => {
      const path =
        REAL_HISTORY &&
        join(REAL_HISTORY, 'panel', basename(new URL(route.request().url()).pathname));
      return path && existsSync(path)
        ? route.fulfill({ status: 200, contentType: 'application/json', body: readFileSync(path) })
        : route.fulfill({ status: 404, body: 'Not found' });
    });
    const res = await page.goto('/history');
    expect(res?.status()).toBe(200);
    await expect(page.getByTestId('map-root')).toHaveAttribute('data-state', 'ready', {
      timeout: 30_000
    });
    await expect(page.getByTestId('history-status')).toHaveCount(0, { timeout: 120_000 });
    await page.waitForFunction(
      () => {
        const s = (window as Win).__sfhMap?.timelineSnapshot();
        return !!s && s.looks > 0 && s.pending === 0;
      },
      null,
      { timeout: 120_000 }
    );
    const renderer = await page.evaluate(() => {
      const gl = document.createElement('canvas').getContext('webgl2');
      const ext = gl?.getExtension('WEBGL_debug_renderer_info');
      const r = gl && ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : 'unknown';
      gl?.getExtension('WEBGL_lose_context')?.loseContext();
      return r;
    });
    const dpr = await page.evaluate(() => devicePixelRatio);
    const loaded = (await page.evaluate(() => (window as Win).__sfhMap!.timelineSnapshot()))!;
    // The served file reached the map whole, not the hand-built fixture: the synthetic one at
    // Task 4's scale, either one as its own feed gives it.
    expect(loaded.looks).toBe(file.looks);
    expect(loaded.demolish.total).toBe(file.hides.length);
    expect(loaded.projects).toBeLessThanOrEqual(file.slots);
    expect(loaded.projects).toBeGreaterThanOrEqual(0.9 * file.slots);
    expect(loaded.projects).toBeGreaterThanOrEqual(PAGE_FILE_FLOOR.slots);
    expect(loaded.looks).toBeGreaterThanOrEqual(PAGE_FILE_FLOOR.looks);
    expect(loaded.demolish.total).toBeGreaterThanOrEqual(PAGE_FILE_FLOOR.hides);
    expect(loaded.barMode).toBe('off');

    await page.evaluate(
      (f) =>
        new Promise<void>((resolve) => {
          const map = (window as Win).__sfhMap!.map!;
          map.once('idle', () => resolve());
          map.jumpTo(f);
        }),
      camera
    );
    // Home takes the playhead to 2005; 3x is the faster speed.
    const ruler = page.getByRole('slider', { name: 'Date in the record' });
    await ruler.focus();
    await ruler.press('Home');
    await expect(ruler).toHaveAttribute('aria-valuenow', String(file.from));
    const before = await settledOn(page, file.from);
    // The lot days hide exactly the lots the file's own entries hide on that day. On a real file
    // they are lots the dataset's tiles draw, so this is the cost of hiding real buildings.
    expect(before.demolish.applied).toBe(hiddenOn(file.hides, file.from));
    // The page opens at 1x; one press gives 3x.
    const speedButton = page.getByTestId('tl-speed');
    await expect(speedButton).toHaveText('1×');
    await speedButton.click();
    await expect(speedButton).toHaveText('3×');
    expect(await simSays(page)).toBe(0);

    // Play is pressed on the first frame; frames are counted until the playhead stops at the
    // record's date. The pan runs back and forth as in the other cases.
    const played = await page.evaluate(
      ({ speed, limit }) =>
        new Promise<{ deltas: number[]; day: number; end: number; ms: number }>((resolve) => {
          const map = (window as Win).__sfhMap!.map!;
          const play = document.querySelector<HTMLButtonElement>('[data-testid="tl-play"]')!;
          const ruler = document.querySelector('[data-testid="tl-ruler"]')!;
          const end = Number(ruler.getAttribute('aria-valuemax'));
          const out: number[] = [];
          let start = -1;
          let last = -1;
          const step = (t: number) => {
            if (start < 0) {
              start = last = t;
              play.click();
            }
            const dt = t - last;
            if (dt > 0) out.push(dt);
            last = t;
            const el = t - start;
            const day = Number(ruler.getAttribute('aria-valuenow'));
            if ((el > 0 && day >= end) || el >= limit)
              return resolve({ deltas: out, day, end, ms: el });
            const dir = Math.floor(el / 2500) % 2 === 0 ? 1 : -1;
            map.panBy([(dir * speed * dt) / 1000, 0], { animate: false });
            requestAnimationFrame(step);
          };
          requestAnimationFrame(step);
        }),
      { speed: PAN_PX_PER_S, limit: PLAY_LIMIT_MS }
    );
    expect(played.day).toBe(played.end);
    expect(played.end).toBe(file.to);

    // The map's own day reached the record's date, and the lot days hide the lots hidden there,
    // not those of 2005.
    const after = await settledOn(page, file.to);
    // The play wrote no lot state: the lot days hid the lots on the GPU.
    const says = await simSays(page);
    expect(says).toBe(0);
    const hiddenAtEnd = hiddenOn(file.hides, file.to);
    expect(after.day).toBe(file.to);
    expect(after.demolish.applied).toBe(hiddenAtEnd);
    expect(hiddenAtEnd).not.toBe(before.demolish.applied);
    // Nothing replaced the file during the play; no bars in mode 'off'.
    expect(after.cells).toBe(loaded.cells);
    expect(after.looks).toBe(loaded.looks);
    expect(after.bars).toBe(0);

    const sorted = [...played.deltas].sort((a, b) => a - b);
    const p50 = pct(sorted, 50);
    const p95 = pct(sorted, 95);
    const line =
      `bench:map history-page=${name} file=${FILE_KIND} ` +
      `dataset=${HISTORY_DATASET ?? 'fixture-0'} frames=${played.deltas.length} ` +
      `p50=${p50.toFixed(1)}ms p95=${p95.toFixed(1)}ms played=${(played.ms / 1000).toFixed(1)}s ` +
      `load=${loadAverage()} slots=${loaded.projects} cells=${loaded.cells} ` +
      `parts=${loaded.parts} hides=${loaded.demolish.total} looks=${loaded.looks} ` +
      `hidden=${before.demolish.applied}->${after.demolish.applied} ` +
      `fileMB=${(file.body.length / 1e6).toFixed(1)} ` +
      `simSays=${says} bar=${BAR_MS}ms ` +
      `${verdict(p95)} dpr=${dpr} renderer="${renderer}"`;
    console.log(line);
    test.info().annotations.push({ type: 'bench:map', description: line });
    expect(p95, line).toBeLessThanOrEqual(BAR_MS);
  });

/** Waits until the map holds `day` with nothing queued; its snapshot then. */
async function settledOn(page: Page, day: number): Promise<TimelineSnapshot> {
  await page.waitForFunction(
    (d) => {
      const s = (window as Win).__sfhMap!.timelineSnapshot();
      return !!s && s.day === d && s.pending === 0;
    },
    day,
    { timeout: 60_000 }
  );
  return (await page.evaluate(() => (window as Win).__sfhMap!.timelineSnapshot()))!;
}
