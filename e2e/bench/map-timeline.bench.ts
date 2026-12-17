// bench:map timeline cases (timelapse-render spec §4.7 and §6, docs/dev/map-perf.md): the same
// 10 s pan as map-pan.bench.ts over downtown (the citywide case: at the default desktop camera)
// with a 30,000-project synthetic whole-city timeline loaded, while `setTime` moves every frame.
// Reports rAF frame-time p50/p95 and the demolish pump's largest per-frame operation count;
// passes at p95 ≤ 16.7 ms.
import { loadavg } from 'node:os';
import { expect, test, type Page } from '@playwright/test';
import type { SfhBrushDebug } from '../../src/lib/brush/debug';
import type { SfhMapDebug } from '../../src/lib/map/debug';
import type { HideFeed } from '../../src/lib/map/test/synthetic-history';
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
 * The floor at a camera: none on fixture-0, whose few drawn lots may all be out of view, and none
 * with no hides.
 */
const hiddenDrawnFloor = (camera: typeof CITY | typeof MISSION, hides: HideFeed) =>
  !HISTORY_DATASET || hides === 'none'
    ? 0
    : camera === CITY
      ? HIDDEN_DRAWN_FLOOR.desktop
      : HIDDEN_DRAWN_FLOOR.street;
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
  { name: 'drag, desktop default', daysPerS: HISTORY_DRAG_DAYS_PER_S, camera: CITY }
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

/** Sets the day and waits until the pump has caught up and two frames have drawn it. */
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
    const catchUpOps = await page.evaluate(() => (window as Win).__sfhMap!.demolishMaxFrameOps);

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
        pumpMaxOps: m.demolishMaxFrameOps
      };
    });
    // Nothing replaced the synthetic history during the pan; no bars in mode 'off'.
    expect(after.cells).toBe(counts.cells);
    expect(after.looks).toBe(counts.looks);
    expect(after.barMode).toBe('off');
    expect(after.bars).toBe(0);
    expect(after.pumpMaxOps).toBeGreaterThanOrEqual(Math.min(1, HIDE_ENTRIES[hides]));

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
      `pumpMaxOps=${after.pumpMaxOps} (catch-up ${catchUpOps}) bar=${BAR_MS}ms ` +
      `${caseVerdict(p95, gate)} dpr=${dpr} renderer="${renderer}"`;
    console.log(line);
    test.info().annotations.push({ type: 'bench:map', description: line });
    expect(p95, line).toBeLessThanOrEqual(caseBar(gate));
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
