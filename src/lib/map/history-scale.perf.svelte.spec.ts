// The history page's client budgets at its scale (history page plan, Task 4): today's timeline
// budgets (timeline.perf.svelte.spec.ts) held with `makeSyntheticHistory(1)` in: 20,000 slots with
// build days, the record's hides times 1.5 (4,235 entries), 30,000 look records, in bar mode 'off'. The
// map is real (fixture manifest); everything goes in through SimMap's handle, as the page does.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { Deck } from '@deck.gl/core';
import { MapLibreOverlay } from '@deck.gl/maplibre';
import type { Map as MapLibreMap } from 'maplibre-gl';
import type { Manifest } from '$lib/data/manifest';
import '../../routes/layout.css';
import manifestJson from '../../../e2e/fixtures/data/fixture-0/manifest.json';
import SimMap from './SimMap.svelte';
import { HISTORY_FROM, HISTORY_TO, makeSyntheticHistory } from './test/synthetic-history';
import type { SimMapHandle } from './types';

// See SimMap.svelte.spec.ts: the committed fixture dataset is served by Vitest's dev server.
const FIXTURE = '/e2e/fixtures/data/fixture-0/';
const manifest = JSON.parse(
  JSON.stringify(manifestJson).replaceAll('/data/fixture-0/', FIXTURE)
) as Manifest;

/** Today's bars (timeline.perf.svelte.spec.ts): setTime, the pump's frame, the frame gap. */
const SET_TIME_P95_MS = 0.05;
const PUMP_FRAME_MS = 8;
const SWAP_FRAME_GAP_MS = 50;
/** The history's own: a jump across the whole ruler converges in this many pump frames. */
const PUMP_JUMP_FRAMES = 12;
/** The lot looks' build (docs/dev/map-interfaces.md "Cost of a build"). */
const SET_LOOKS_MS = 50;
/**
 * The one frame in which deck builds the looks' layers (attributes, tessellation, pipelines): the
 * controller's ruling (Task 4, fix round 1) accepts it once at load, before the page can be used.
 */
const LOOKS_FRAME_MS = 150;

const SAMPLES = 2000;
const SAMPLES_PER_FRAME = 10;
/** fzp-mode's fastest speed, 3 years/s, at 60 frames/s: the days one frame advances. */
const DAYS_PER_FRAME = (3 * 365.2425) / 60;
/** A drag across the whole ruler in 2 s (the bench's drag), at 60 frames/s. */
const DRAG_DAYS_PER_FRAME = (HISTORY_TO - HISTORY_FROM) / 120;
/** Warm setLotLooks calls timed after the first. */
const WARM_LOOKS = 7;

/** Over the fixture's surveyed buildings in the Mission, whose lots carry hide entries. */
const FIXTURE_BUILDINGS: [number, number] = [-122.4185, 37.7602];

/** Cells of this many metres; unset: `HISTORY_CELL_M` (for measuring other sizes). */
const CELL_M = import.meta.env.VITE_SFH_HISTORY_CELL_M
  ? Number(import.meta.env.VITE_SFH_HISTORY_CELL_M)
  : undefined;
const history = makeSyntheticHistory(1, CELL_M);

let hosts: HTMLElement[] = [];

beforeEach(() => {
  vi.stubEnv('VITE_E2E', '1'); // installs window.__sfhMap (debug.ts)
});

afterEach(() => {
  for (const h of hosts) h.remove();
  hosts = [];
  vi.unstubAllEnvs();
});

const dbg = () => window.__sfhMap!;
const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));

function overlayOf(map: MapLibreMap): MapLibreOverlay {
  const controls = (map as unknown as { _controls: unknown[] })._controls;
  return controls.find((c) => c instanceof MapLibreOverlay) as MapLibreOverlay;
}
const deckOf = (map: MapLibreMap) => (overlayOf(map) as unknown as { _deck: Deck })._deck;

/**
 * A ready SimMap over the fixture's surveyed buildings (the mesh layer draws them, and their
 * hide entries write real lot state), in timeline mode with bar mode 'off' and no cells yet, so the
 * controller's module load is not timed as part of an install. Deck's draw is skipped (as
 * timeline.perf.svelte.spec.ts does for setTime): headless Chromium draws with SwiftShader, whose
 * CPU vertex shader takes seconds a frame over the looks' 780,000 vertices, off screen or not.
 * Every budget here is main-thread JS; layers, the pump and MapLibre run as usual, and bench:map
 * measures the frames on the real GPU.
 */
async function mountTimeline() {
  const target = document.createElement('div');
  target.style.cssText = 'width:600px;height:400px';
  document.body.appendChild(target);
  hosts.push(target);
  let resolveReady!: (h: SimMapHandle) => void;
  const ready = new Promise<SimMapHandle>((r) => (resolveReady = r));
  await render(SimMap, { target, props: { manifest, onready: (h) => resolveReady(h) } });
  const root = target.querySelector<HTMLElement>('[data-testid="map-root"]')!;
  await expect.poll(() => root.dataset.state, { timeout: 20_000 }).toBe('ready');
  const h = await ready;
  const map = h.getMap()!;
  await expect.poll(() => deckOf(map).isInitialized, { timeout: 10_000 }).toBe(true);
  map.jumpTo({ center: FIXTURE_BUILDINGS, zoom: 17, pitch: 0, bearing: 0 });
  overlayOf(map).setProps({ layerFilter: () => false });
  h.setBarMode('off');
  h.applyTimeline({ revision: 0, cells: [], removedCells: [], demolish: [] });
  await expect.poll(() => dbg().timelineSnapshot(), { timeout: 20_000 }).not.toBeNull();
  return { h, map };
}

/** Slices installed and the demolish pump caught up. */
async function converged() {
  await expect
    .poll(() => dbg().timelineSnapshot()?.pending, { timeout: 60_000, interval: 50 })
    .toBe(0);
}

/** The history in at `day`: its update, then its looks, as the page sends them. */
async function load(h: SimMapHandle, day: number) {
  h.setTime(day);
  h.applyTimeline(history.update);
  h.setLotLooks(history.looks);
  await expect
    .poll(() => dbg().timelineSnapshot()?.cells, { timeout: 60_000 })
    .toBe(history.update.cells.length);
  await converged();
  expect(dbg().timelineSnapshot()!.looks).toBe(history.looks.kind.length);
}

const p95 = (xs: Float64Array | number[]) => {
  const s = Float64Array.from(xs).sort();
  return s[Math.ceil(0.95 * s.length) - 1];
};
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1];
const pumpFrames = () => performance.getEntriesByName('sfh-pump', 'measure').map((e) => e.duration);

/** Calls per batch: about 1 ms of calls (performance.now() is clamped to 100 µs here). */
function callsPerBatch(h: SimMapHandle): number {
  let n = 0;
  const t0 = performance.now();
  let day = HISTORY_FROM;
  while (performance.now() - t0 < 5) {
    for (let i = 0; i < 100; i++) h.setTime((day += 0.001));
    n += 100;
  }
  h.setTime(HISTORY_FROM);
  return Math.max(100, Math.ceil(n / 5));
}

/**
 * One run from 2005-01-01 at 3 years/s: SAMPLES single timed calls, each followed by a batch,
 * a frame every SAMPLES_PER_FRAME samples (as timeline.perf.svelte.spec.ts's setTimeRun).
 */
async function setTimeRun(h: SimMapHandle, calls: number) {
  const single = new Float64Array(SAMPLES);
  const batched = new Float64Array(SAMPLES);
  const step = DAYS_PER_FRAME / ((calls + 1) * SAMPLES_PER_FRAME);
  let day = HISTORY_FROM;
  for (let i = 0; i < SAMPLES; i++) {
    if (i % SAMPLES_PER_FRAME === 0) await nextFrame();
    let t0 = performance.now();
    h.setTime(day);
    single[i] = performance.now() - t0;
    day += step;
    t0 = performance.now();
    for (let k = 0; k < calls; k++) {
      h.setTime(day);
      day += step;
    }
    batched[i] = (performance.now() - t0) / calls;
  }
  h.setTime(HISTORY_FROM);
  await converged();
  return { single: p95(single), batched: p95(batched) };
}

/**
 * Calls `start`, then records each frame gap (the first includes the call) until the controller
 * has nothing pending, and at least `minFrames` frames.
 */
async function gapsUntilSettled(start: () => void, minFrames = 1): Promise<number[]> {
  const gaps: number[] = [];
  let last = performance.now();
  start();
  for (;;) {
    await nextFrame();
    const now = performance.now();
    gaps.push(now - last);
    last = now;
    if (gaps.length >= minFrames && dbg().timelineSnapshot()!.pending === 0) return gaps;
    if (gaps.length > 10_000) throw new Error('did not settle');
  }
}

const us = (ms: number) => (ms * 1000).toFixed(3);

describe('history scale (real map)', { timeout: 600_000 }, () => {
  // First in the file, so the first call is cold, as the page's one call is.
  it('setLotLooks with 30,000 records takes ≤ 50 ms', async () => {
    const { h } = await mountTimeline();
    h.setTime(HISTORY_TO);
    h.applyTimeline(history.update);
    await expect
      .poll(() => dbg().timelineSnapshot()?.cells, { timeout: 60_000 })
      .toBe(history.update.cells.length);
    await converged();
    let t0 = performance.now();
    h.setLotLooks(history.looks);
    const cold = performance.now() - t0;
    t0 = performance.now();
    await nextFrame();
    const firstFrame = performance.now() - t0;
    expect(dbg().timelineSnapshot()!.looks).toBe(30_000);
    const warm: number[] = [];
    for (let i = 0; i < WARM_LOOKS; i++) {
      h.setLotLooks(null);
      await nextFrame();
      t0 = performance.now();
      h.setLotLooks(history.looks);
      warm.push(performance.now() - t0);
      await nextFrame();
    }
    console.info(
      `[history-scale] setLotLooks 30,000 records: cold ${cold.toFixed(1)} ms (next frame ` +
        `${firstFrame.toFixed(1)} ms), warm [${warm.map((t) => t.toFixed(1))}] ms, median ` +
        `${median(warm).toFixed(1)} ms`
    );
    expect(cold).toBeLessThanOrEqual(SET_LOOKS_MS);
    expect(firstFrame).toBeLessThanOrEqual(LOOKS_FRAME_MS);
    expect(median(warm)).toBeLessThanOrEqual(SET_LOOKS_MS);
  });

  it('setTime p95 ≤ 0.05 ms with the looks and the intervals in', async () => {
    const { h } = await mountTimeline();
    await load(h, HISTORY_FROM);
    expect(dbg().timelineSnapshot()!.demolish.total).toBe(history.update.demolish.length);
    expect(history.update.demolish).toHaveLength(4_235);
    const calls = callsPerBatch(h);
    await setTimeRun(h, calls); // warm-up, discarded
    const runs: { single: number; batched: number }[] = [];
    for (let r = 0; r < 3; r++) runs.push(await setTimeRun(h, calls));
    const single = median(runs.map((r) => r.single));
    const batched = median(runs.map((r) => r.batched));
    console.info(
      `[history-scale] setTime p95 per call, ${SAMPLES} samples/run, median of 3 runs: single ` +
        `${us(single)} µs, batched (${calls} calls) [${runs.map((r) => us(r.batched))}] µs`
    );
    // The single-call p95 reads 0 (performance.now() is clamped to 100 µs here), so only the
    // batched figure is held to the bar; the single one is printed.
    expect(batched).toBeLessThanOrEqual(SET_TIME_P95_MS);
  });

  it('a pump frame scrubbing 2005 to 2026 takes ≤ 8 ms and converges in ≤ 12 frames', async () => {
    const { h } = await mountTimeline();
    await load(h, HISTORY_FROM);
    const atStart = dbg().timelineSnapshot()!.demolish.applied;
    const jump = async (day: number) => {
      performance.clearMeasures('sfh-pump');
      h.setTime(day);
      await converged();
      return pumpFrames();
    };
    const forward = await jump(HISTORY_TO);
    const atEnd = dbg().timelineSnapshot()!.demolish.applied;
    const back = await jump(HISTORY_FROM);
    expect(dbg().timelineSnapshot()!.demolish.applied).toBe(atStart);
    // A drag: the whole ruler in 2 s, there and back, one setTime a frame.
    performance.clearMeasures('sfh-pump');
    const frames = Math.ceil((HISTORY_TO - HISTORY_FROM) / DRAG_DAYS_PER_FRAME);
    for (let f = 1; f <= 2 * frames; f++) {
      const d = f <= frames ? f : 2 * frames - f;
      h.setTime(Math.min(HISTORY_TO, HISTORY_FROM + d * DRAG_DAYS_PER_FRAME));
      await nextFrame();
    }
    await converged();
    const drag = pumpFrames();
    expect(dbg().timelineSnapshot()!.demolish.applied).toBe(atStart);
    const max = (xs: number[]) => Math.max(...xs);
    console.info(
      `[history-scale] pump: applied ${atStart} at 2005-01-01, ${atEnd} at 2026-12-04; jump ` +
        `forward ${forward.length} frames, max ${max(forward).toFixed(2)} ms; back ` +
        `${back.length} frames, max ${max(back).toFixed(2)} ms; drag ${drag.length} frames, ` +
        `max ${max(drag).toFixed(2)} ms, p95 ${p95(drag).toFixed(2)} ms; max ops/frame ` +
        `${dbg().demolishMaxFrameOps}`
    );
    // Most of the record's hides end on the ruler (shown after delivery): fewer at its end.
    expect(atEnd).not.toBe(atStart);
    expect(forward.length).toBeLessThanOrEqual(PUMP_JUMP_FRAMES);
    expect(back.length).toBeLessThanOrEqual(PUMP_JUMP_FRAMES);
    for (const xs of [forward, back, drag]) expect(max(xs)).toBeLessThanOrEqual(PUMP_FRAME_MS);
  });

  // The update and the looks in the same task, at the record's date, as the page and the bench's
  // hook send them. Every frame gap is the update's 50 ms budget but one: the frame that builds
  // the looks' layers, accepted once at load (LOOKS_FRAME_MS).
  it('installing the update keeps every frame gap ≤ 50 ms', async () => {
    const { h } = await mountTimeline();
    h.setTime(HISTORY_TO);
    for (let i = 0; i < 5; i++) await nextFrame();
    const gaps = await gapsUntilSettled(() => {
      h.applyTimeline(history.update);
      h.setLotLooks(history.looks);
    });
    expect(dbg().timelineSnapshot()!.cells).toBe(history.update.cells.length);
    expect(dbg().timelineSnapshot()!.looks).toBe(history.looks.kind.length);
    const sorted = [...gaps].sort((a, b) => b - a);
    const [worst, second] = [sorted[0], sorted[1] ?? 0];
    const over = gaps.flatMap((g, i) => (g > SWAP_FRAME_GAP_MS ? [`${i}:${g.toFixed(0)}`] : []));
    console.info(
      `[history-scale] install at 2026-12-04, ${history.update.cells.length} cells and ` +
        `30,000 looks: ${gaps.length} frames, p50 ${median(gaps).toFixed(1)} ms, p95 ` +
        `${p95(gaps).toFixed(1)} ms, max ${worst.toFixed(1)} ms (frame ${gaps.indexOf(worst)}), ` +
        `next ${second.toFixed(1)} ms, over 50 ms [${over}], applied ` +
        `${dbg().timelineSnapshot()!.demolish.applied}`
    );
    expect(worst).toBeLessThanOrEqual(LOOKS_FRAME_MS);
    expect(second).toBeLessThanOrEqual(SWAP_FRAME_GAP_MS);
  });
});
