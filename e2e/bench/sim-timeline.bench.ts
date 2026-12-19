// bench:map cases for the simulation at / with the timeline docked (timeline-ui R-5, Task 22; docs/dev/map-perf.md):
//  1. the 10 s pan of map-pan.bench.ts over downtown while the timeline plays; rAF frame-time
//     p50/p95, passes at p95 <= 16.7 ms;
//  2. only with SFH_BENCH_DATASET (the live city): cell installs during the fill, sampled once a
//     frame from the map's debug snapshot until the map drains. Frame-granular (see the test):
//     busy frame time and long-task time per cell, not the install cost itself;
//  3. the provisional open (OQ-3): an autosaved document with a painted policy is restored, so the
//     page opens it without that policy and then sets the full document; time from navigation to
//     first results of any kind (`filledThrough >= 0`, which may be the stripped open's), to first
//     results for the full document (also not stale), and to a whole window
//     (`filledThrough === lastIndex`, not stale). Each open is a fresh context: a cold cache;
//  4. the same times for an empty document;
//  5. only with SFH_BENCH_DATASET: the re-mesh share. In a finished game (every policy offered and
//     editable) each policy is switched on through its row, then each timer edit the first
//     permitting policy's editor offers (each stage of each route shortened by 0.5 month); after
//     each edit the forecast refills and the map drains. From `simStats()` deltas: the cells the
//     edits set, those re-meshed (a shape changed) and those that only wrote rows (dates).
// Numbers are printed as `key=value` lines starting `bench:map`. Needs a display.
import { expect, test, type Page } from '@playwright/test';
import type { SfhFzpDebug } from '../../src/lib/fzp/debug';
import type { SfhMapDebug } from '../../src/lib/map/debug';
import type { SimDoc4 } from '../../src/lib/timeline/sim-doc4';
import { seedRuns } from '../helpers/play';
import { openKind } from '../helpers/run';
import { BAR_MS, pct, verdict } from './bench-util';

type Win = Window & { __sfhMap?: SfhMapDebug; __sfhFzp?: SfhFzpDebug };

/** The live dataset under bench (`playwright.bench.config.ts`), else fixture-0. */
const LIVE = process.env.SFH_BENCH_DATASET;
const DATASET = LIVE ?? 'fixture-0';
/** The autosave key of the schema 4 document (`SIM_KEY4` in src/lib/timeline/sim-doc4.ts). */
const SIM_KEY = 'sfhousing:sim:v2';

const DOWNTOWN = {
  center: [-122.401, 37.789] as [number, number],
  zoom: 15,
  pitch: 55,
  bearing: 0
};
const PAN_MS = 10_000;
/** Pan speed, scaled by each frame's delta so 60 Hz and 120 Hz displays pan alike. */
const PAN_PX_PER_S = 360;
/** Opens timed per document kind. */
const OPEN_REPS = 3;

// ---- in-page probes ------------------------------------------------------------------------------

/** What the init-script probe records from navigation start (`performance.now()` origin). */
interface Probe {
  /** First frame with `filledThrough >= 0`, ms; null before. May be the stripped provisional open. */
  first: number | null;
  /** First frame with `filledThrough >= 0` and not stale: results for the full document, ms. */
  firstFull: number | null;
  /** First frame the window is whole by `filledThrough === lastIndex` alone, ms. */
  wholeRaw: number | null;
  /** The same and not stale (the full document's results), ms. */
  whole: number | null;
  /** One entry per frame from the map's timeline: [t, installs, pending, cells]. */
  frames: [number, number, number, number][];
  /** Long tasks (>= 50 ms of main thread): [start, duration]. */
  longTasks: [number, number][];
  /** True once the window is whole, the map has drained and 10 frames passed with it idle. */
  drained: boolean;
}
type ProbeWin = Win & { __probe?: Probe };

/**
 * Installs, before any page script, a rAF loop that stamps the milestones and (when `frames`)
 * samples the map's timeline snapshot each frame, and collects long tasks. Runs until the window
 * is whole and the map has drained (`pending === 0` for 10 frames), not merely until it is whole.
 */
async function installProbe(page: Page, frames: boolean): Promise<void> {
  await page.addInitScript((withFrames) => {
    const w = window as ProbeWin;
    const probe: Probe = {
      first: null,
      firstFull: null,
      wholeRaw: null,
      whole: null,
      frames: [],
      longTasks: [],
      drained: false
    };
    w.__probe = probe;
    let idle = 0;
    try {
      new PerformanceObserver((l) => {
        for (const e of l.getEntries()) probe.longTasks.push([e.startTime, e.duration]);
      }).observe({ type: 'longtask', buffered: true });
    } catch {
      // Long tasks unsupported: the list stays empty.
    }
    const tick = (t: number) => {
      const f = w.__sfhFzp;
      if (f) {
        if (probe.first === null && f.filledThrough >= 0) probe.first = t;
        if (probe.firstFull === null && f.filledThrough >= 0 && !f.stale) probe.firstFull = t;
        const whole = f.lastIndex >= 0 && f.filledThrough === f.lastIndex;
        if (probe.first !== null && whole && probe.wholeRaw === null) probe.wholeRaw = t;
        if (probe.first !== null && whole && !f.stale && probe.whole === null) probe.whole = t;
      }
      if (withFrames) {
        const s = w.__sfhMap?.timelineSnapshot();
        if (s) probe.frames.push([t, s.installs, s.pending, s.cells]);
      }
      const pending = w.__sfhMap?.timelineSnapshot()?.pending ?? 0;
      idle = probe.whole !== null && pending === 0 ? idle + 1 : 0;
      if (idle >= 10) probe.drained = true;
      else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, frames);
}

/** The probe's record once the window is whole and the map has drained. */
async function waitWhole(page: Page): Promise<Probe> {
  await page.waitForFunction(() => (window as ProbeWin).__probe?.drained === true, undefined, {
    timeout: 170_000
  });
  return page.evaluate(() => (window as ProbeWin).__probe!);
}

async function waitMapReady(page: Page): Promise<void> {
  await expect(page.getByTestId('map-root')).toHaveAttribute('data-state', 'ready', {
    timeout: 30_000
  });
  await page.waitForFunction(() => !!(window as Win).__sfhMap?.map);
}

// ---- 1. the pan with the timeline docked ----------------------------------------------------------

test('bench:map: /sim timeline docked, pan', async ({ page }) => {
  await page.goto('/');
  await waitMapReady(page);
  await page.waitForFunction(() => {
    const f = (window as Win).__sfhFzp;
    return !!f && f.phase === 'ready' && f.lastIndex >= 0 && f.filledThrough === f.lastIndex;
  });
  await page.waitForFunction(() => ((window as Win).__sfhMap!.timelineSnapshot()?.cells ?? 0) > 0, {
    timeout: 60_000
  });

  const renderer = await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2');
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    const r = gl && ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : 'unknown';
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
    return r;
  });
  const dpr = await page.evaluate(() => devicePixelRatio);

  await page.evaluate(
    (f) =>
      new Promise<void>((resolve) => {
        const map = (window as Win).__sfhMap!.map!;
        map.once('idle', () => resolve());
        map.jumpTo(f);
      }),
    DOWNTOWN
  );
  // Playback runs through the pan: the page's own `setTime` each frame, as when a person plays.
  await page.getByTestId('tl-play').click();
  await expect.poll(() => page.evaluate(() => (window as Win).__sfhFzp!.playing)).toBe(true);

  const deltas = await page.evaluate(
    ({ ms, speed }) =>
      new Promise<number[]>((resolve) => {
        const map = (window as Win).__sfhMap!.map!;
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
          const dir = Math.floor(el / 2500) % 2 === 0 ? 1 : -1;
          map.panBy([(dir * speed * dt) / 1000, 0], { animate: false });
          requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }),
    { ms: PAN_MS, speed: PAN_PX_PER_S }
  );
  const after = await page.evaluate(() => {
    const s = (window as Win).__sfhMap!.timelineSnapshot();
    return {
      cells: s?.cells ?? 0,
      parts: s?.parts ?? 0,
      playing: (window as Win).__sfhFzp!.playing
    };
  });

  const sorted = [...deltas].sort((a, b) => a - b);
  const p50 = pct(sorted, 50);
  const p95 = pct(sorted, 95);
  const line =
    `bench:map case=sim-timeline-docked dataset=${DATASET} frames=${deltas.length} ` +
    `cells=${after.cells} parts=${after.parts} playing=${after.playing} p50=${p50.toFixed(1)}ms ` +
    `p95=${p95.toFixed(1)}ms bar=${BAR_MS}ms ${verdict(p95)} dpr=${dpr} renderer="${renderer}"`;
  console.log(line);
  test.info().annotations.push({ type: 'bench:map', description: line });
  expect(p95, line).toBeLessThanOrEqual(BAR_MS);
});

// ---- 2. apply time per cells during the fill (live city only) --------------------------------------

test('bench:map: /sim fill, install frames per cells', async ({ page }) => {
  test.skip(!LIVE, 'SFH_BENCH_DATASET is not set: fixture-0 has too few cells to time');
  test.setTimeout(300_000);
  await installProbe(page, true);
  await page.goto('/');
  // The probe runs until the window is whole and the map has drained, so no slice goes unsampled.
  const probe = await waitWhole(page);
  const frames = probe.frames;
  const settled = await page.evaluate(() => (window as Win).__sfhMap!.timelineSnapshot());
  const installsAll = frames.length ? frames[frames.length - 1][1] - frames[0][1] : 0;

  // A frame is busy when slices were queued at its start or cells installed during it. Spans are
  // runs of busy frames, each [t0, t1]. This is frame-granular: a frame counts whole (a 2 ms slice
  // reads as one frame), so `frame_ms_per_cell` is vsync over cells per slice until a slice
  // outgrows a frame. It is not the install cost. Long tasks (>= 50 ms) inside a span give the
  // main-thread time that can be seen without a production hook; shorter slices stay invisible.
  interface Span {
    t0: number;
    t1: number;
    installs: number;
  }
  const spans: Span[] = [];
  let cur: Span | null = null;
  for (let i = 0; i + 1 < frames.length; i++) {
    const [t, inst, pending] = frames[i];
    const [t2, inst2] = frames[i + 1];
    if (!(pending > 0 || inst2 > inst)) {
      if (cur) spans.push(cur);
      cur = null;
      continue;
    }
    cur ??= { t0: t, t1: t, installs: 0 };
    cur.t1 = t2;
    cur.installs += inst2 - inst;
  }
  if (cur) spans.push(cur);
  const longIn = (sp: Span) =>
    probe.longTasks
      .filter(([st, d]) => st + d > sp.t0 && st < sp.t1)
      .reduce((a, [, d]) => a + d, 0);
  const frameMs = spans.reduce((a, sp) => a + (sp.t1 - sp.t0), 0);
  const longMs = spans.reduce((a, sp) => a + longIn(sp), 0);
  const installs = spans.reduce((a, sp) => a + sp.installs, 0);
  const per = spans.map((sp) => (sp.t1 - sp.t0) / Math.max(1, sp.installs)).sort((x, y) => x - y);
  const longest = spans.reduce((m, sp) => Math.max(m, sp.t1 - sp.t0), 0);
  const n = Math.max(1, installs);
  const line =
    `bench:map case=fill-install dataset=${DATASET} cells=${settled?.cells ?? 0} ` +
    `installs=${installs} installs_all=${installsAll} busy_spans=${spans.length} ` +
    `busy_frame_ms=${frameMs.toFixed(0)} frame_ms_per_cell=${(frameMs / n).toFixed(2)} ` +
    `span_frame_ms_per_cell_p50=${(per.length ? pct(per, 50) : 0).toFixed(2)} ` +
    `span_frame_ms_per_cell_p95=${(per.length ? pct(per, 95) : 0).toFixed(2)} ` +
    `longtask_ms=${longMs.toFixed(0)} longtask_ms_per_cell=${(longMs / n).toFixed(2)} ` +
    `longtasks=${probe.longTasks.length} longest_span_ms=${longest.toFixed(0)} ` +
    `frames=${frames.length} first_results_ms=${probe.first?.toFixed(0)} ` +
    `first_full_ms=${probe.firstFull?.toFixed(0)} whole_ms=${probe.whole?.toFixed(0)}`;
  console.log(line);
  test.info().annotations.push({ type: 'bench:map', description: line });
  expect(installs).toBeGreaterThan(0);
});

// ---- 3 and 4. the provisional open, and an empty open to compare ----------------------------------

/**
 * A schema 4 document with one painted zoning policy (a stroke from the Mission to downtown, so
 * its brush resolves to many lots on the live city) in force from a year after `asOf`.
 */
function paintedDoc(asOf: number): SimDoc4 {
  const from = [-122.419, 37.76];
  const to = [-122.401, 37.789];
  const n = 12;
  const path = Array.from({ length: n }, (_, i) => [
    Math.round((from[0] + ((to[0] - from[0]) * i) / (n - 1)) * 1e6) / 1e6,
    Math.round((from[1] + ((to[1] - from[1]) * i) / (n - 1)) * 1e6) / 1e6
  ]) as [number, number][];
  return {
    schema: 4,
    kind: 'sim',
    datasetVersion: DATASET,
    policy: {
      schema: 4,
      kinds: {
        zoning: [
          {
            id: 'bench-painted',
            label: 'Painted',
            preset: null,
            on: true,
            where: { tag: 'painted' },
            spans: [
              {
                from: asOf + 365,
                to: null,
                what: {
                  tag: 'brushes',
                  brushes: [
                    {
                      id: 'bench-brush',
                      kind: 'paint',
                      stories: 8,
                      strokes: [{ path, radiusM: 300 }]
                    }
                  ]
                }
              }
            ]
          }
        ],
        permitting: [],
        money: []
      }
    }
  };
}

/** `asOf` of the dataset, read from one plain open (it also warms the HTTP cache for the rest). */
async function readAsOf(page: Page): Promise<number> {
  await page.goto('/');
  await page.waitForFunction(() => (window as Win).__sfhFzp?.phase === 'ready');
  const asOf = await page.evaluate(() => (window as Win).__sfhFzp!.asOf);
  await page.evaluate((k) => localStorage.removeItem(k), SIM_KEY);
  return asOf;
}

for (const kind of ['painted', 'empty'] as const)
  test(`bench:map: /sim open, ${kind} document`, async ({ page, browser, baseURL }) => {
    test.setTimeout(600_000);
    const asOf = await readAsOf(page);
    await page.close();
    const body = kind === 'painted' ? JSON.stringify(paintedDoc(asOf)) : null;
    const firsts: number[] = [];
    const fulls: number[] = [];
    const wholes: number[] = [];
    const wholesRaw: number[] = [];
    let painted = 0;
    for (let rep = 0; rep < OPEN_REPS; rep++) {
      // A fresh context per open: an empty browser cache, as a person's first visit has.
      const ctx = await browser.newContext({
        baseURL,
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor: 2
      });
      const p = await ctx.newPage();
      await p.addInitScript(
        ({ key, doc }) => {
          if (doc === null) localStorage.removeItem(key);
          else
            localStorage.setItem(
              key,
              JSON.stringify({ v: 1, savedAt: new Date().toISOString(), plan: doc })
            );
        },
        { key: SIM_KEY, doc: body }
      );
      await installProbe(p, false);
      await p.goto('/');
      const probe = await waitWhole(p);
      // The restore took: the page holds the painted policy (the empty case holds none).
      painted = await p.evaluate(
        () =>
          (window as Win).__sfhFzp!.policy.kinds.zoning.filter((z) => z.where.tag === 'painted')
            .length
      );
      firsts.push(probe.first!);
      fulls.push(probe.firstFull!);
      wholes.push(probe.whole!);
      wholesRaw.push(probe.wholeRaw!);
      await ctx.close();
    }
    expect(painted).toBe(kind === 'painted' ? 1 : 0);
    const med = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1];
    const fmt = (xs: number[]) => `[${xs.map((x) => x.toFixed(0))}]`;
    const line =
      `bench:map case=open-${kind} dataset=${DATASET} reps=${OPEN_REPS} ` +
      `cache=cold first_any_ms=${med(firsts).toFixed(0)} first_any_all=${fmt(firsts)} ` +
      `first_full_ms=${med(fulls).toFixed(0)} first_full_all=${fmt(fulls)} ` +
      `whole_window_ms=${med(wholes).toFixed(0)} whole_all=${fmt(wholes)} ` +
      `whole_raw_ms=${med(wholesRaw).toFixed(0)} whole_raw_all=${fmt(wholesRaw)}`;
    console.log(line);
    test.info().annotations.push({ type: 'bench:map', description: line });
  });

// ---- 5. the re-mesh share (live city only) ---------------------------------------------------------

type SimCounts = { remeshes: number; rowOnly: number };

/** SimBuildings' cell counts now. */
const simCounts = (page: Page): Promise<SimCounts> =>
  page.evaluate(() => {
    const s = (window as Win).__sfhMap!.simStats()!;
    return { remeshes: s.remeshes, rowOnly: s.rowOnly };
  });

/**
 * Waits until the forecast has refilled after the `before`-th refill and is whole, then until the
 * map's timeline and SimBuildings hold nothing pending on a fresh frame.
 */
async function waitEditDrained(page: Page, before: number): Promise<void> {
  await page.waitForFunction(
    (n) => {
      const f = (window as Win).__sfhFzp!;
      return f.refills.length > n && !f.stale && f.filledThrough === f.lastIndex;
    },
    before,
    { timeout: 120_000 }
  );
  await expect
    .poll(
      () =>
        page.evaluate(
          () =>
            new Promise<boolean>((resolve) => {
              const hook = (window as Win).__sfhMap!;
              hook.map!.once('render', () =>
                resolve(
                  (hook.timelineSnapshot()?.pending ?? 0) === 0 && hook.simStats()!.pending === 0
                )
              );
              hook.map!.triggerRepaint();
            })
        ),
      { message: 'the map drains the edit', timeout: 60_000 }
    )
    .toBe(true);
}

const refills = (page: Page): Promise<number> =>
  page.evaluate(() => (window as Win).__sfhFzp!.refills.length);

test('bench:map: /sim policy edits, remesh share', async ({ page }) => {
  test.skip(!LIVE, 'SFH_BENCH_DATASET is not set: fixture-0 has too few cells to count');
  test.setTimeout(1_200_000);
  await seedRuns(page, { phase: 'runs', round: 4, finished: true });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await expect(page.getByTestId('tl-dock')).toBeVisible({ timeout: 60_000 });
  await waitMapReady(page);
  await page.waitForFunction(
    () => {
      const f = (window as Win).__sfhFzp;
      return !!f && f.phase === 'ready' && !f.stale && f.filledThrough === f.lastIndex;
    },
    undefined,
    { timeout: 170_000 }
  );
  await page.waitForFunction(
    () => {
      const s = (window as Win).__sfhMap!.timelineSnapshot();
      return !!s && s.cells > 0 && s.pending === 0;
    },
    undefined,
    { timeout: 120_000 }
  );

  const start = await simCounts(page);
  let edits = 0;
  const perEdit: string[] = [];
  /** One edit through the page: `act`, then the refill and the drain; its counts' deltas. */
  const edit = async (name: string, act: () => Promise<void>) => {
    const before = await simCounts(page);
    const n = await refills(page);
    await act();
    await waitEditDrained(page, n);
    const after = await simCounts(page);
    edits++;
    perEdit.push(`${name}:${after.remeshes - before.remeshes}/${after.rowOnly - before.rowOnly}`);
  };

  // Each offered policy switched on, kind by kind.
  for (const kind of ['Zoning', 'Permitting', 'Public money'] as const) {
    await openKind(page, kind);
    const offs = page.locator('[data-testid="tl-policy"][data-off="true"]');
    const ids = await offs.evaluateAll((els) => els.map((e) => e.getAttribute('data-policy-id')!));
    for (const id of ids) {
      const sw = page
        .locator(`[data-testid="tl-policy"][data-policy-id="${id}"]`)
        .first()
        .getByRole('switch');
      if (!(await sw.isVisible())) continue;
      await edit(`on:${id}`, async () => {
        await sw.click();
        await expect(sw).toHaveAttribute('aria-checked', 'true');
      });
    }
  }

  // Each timer edit the first permitting policy's editor offers: every stage of every route,
  // shortened by 0.5 month where the stage allows it.
  await openKind(page, 'Permitting');
  const permitting = await page
    .locator('[data-testid="tl-policy"]')
    .filter({ has: page.getByTestId('tl-policy-edit') })
    .evaluateAll((els) => els.map((e) => e.getAttribute('data-policy-id')!));
  const editor = page.getByTestId('inspector');
  let timerEdits = 0;
  for (const id of permitting) {
    await page
      .locator(`[data-testid="tl-policy"][data-policy-id="${id}"]`)
      .first()
      .getByTestId('tl-policy-edit')
      .click();
    await expect(editor).toBeVisible();
    const routes = editor.getByRole('group', { name: / timeline$/ });
    if ((await routes.count()) === 0) continue;
    for (let r = 0; r < (await routes.count()); r++) {
      const stages = routes.nth(r).getByRole('button');
      for (let i = 0; i < (await stages.count()); i++) {
        await stages.nth(i).click();
        const shorten = editor.getByRole('button', { name: 'Shorten by 0.5 month' });
        if (!(await shorten.isVisible()) || !(await shorten.isEnabled())) continue;
        await edit(`timer:${id}:${r}:${i}`, () => shorten.click());
        timerEdits++;
      }
    }
    break;
  }

  const end = await simCounts(page);
  const remeshed = end.remeshes - start.remeshes;
  const rowOnly = end.rowOnly - start.rowOnly;
  const cells = remeshed + rowOnly;
  const line =
    `[remesh] edits=${edits} cells=${cells} remeshed=${remeshed} rowOnly=${rowOnly} ` +
    `share=${(cells === 0 ? 0 : remeshed / cells).toFixed(3)} timerEdits=${timerEdits} ` +
    `dataset=${DATASET} perEdit(remeshed/rowOnly)=${perEdit.join(',')}`;
  console.log(line);
  test.info().annotations.push({ type: 'bench:map', description: line });
  expect(edits).toBeGreaterThan(0);
  expect(cells).toBeGreaterThan(0);
});
