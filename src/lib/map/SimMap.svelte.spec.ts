import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';
import type { GeoJSONSource } from 'maplibre-gl';
import type { Manifest } from '$lib/data/manifest';
import '../../routes/layout.css';
import manifestJson from '../../../e2e/fixtures/data/fixture-0/manifest.json';
import type { GeneratedBuilding } from '$lib/generator';
import SimMap from './SimMap.svelte';
import { packCell } from './pack';
import { TOKENS } from './palette';
import { MESH_LAYER_ID, type MeshLotsLayer } from './mesh/layer';
import genJson from './fixtures/generated-small.json';
import type { ParcelSummaryLike, SimMapHandle, SimMapProps } from './types';

const flags = vi.hoisted(() => ({ silentWorker: false }));

// The loading test's mesh worker never answers: its tiles stay pending. Every other test runs the
// real layer and worker.
vi.mock('./mesh/layer', async (importOriginal) => {
  const real = await importOriginal<typeof import('./mesh/layer')>();
  class Layer extends real.MeshLotsLayer {
    constructor(o: ConstructorParameters<typeof real.MeshLotsLayer>[0]) {
      super(
        flags.silentWorker
          ? {
              ...o,
              createWorker: () =>
                ({ postMessage() {}, terminate() {}, onmessage: null }) as unknown as Worker
            }
          : o
      );
    }
  }
  return { ...real, MeshLotsLayer: Layer };
});

// Fixture data: the client tests run on Vitest's Vite dev server, whose root is the repo, so the
// committed fixture dataset is reachable at /e2e/fixtures/data/fixture-0/... (Vite serves range
// requests, which pmtiles needs). Point the manifest's root-relative URLs there: no fetch stub.
const FIXTURE = '/e2e/fixtures/data/fixture-0/';
const manifest = JSON.parse(
  JSON.stringify(manifestJson).replaceAll('/data/fixture-0/', FIXTURE)
) as Manifest;

const HANDLE_FNS = [
  'applyGenerated',
  'setChunkStatus',
  'setPanEnabled',
  'setBottomInset',
  'getMap',
  'setOverlayLayers',
  'onResyncNeeded'
] as const;

const CREDIT = '© OpenStreetMap · About this model';
/** Longer than any test runs: the credit stays open until the test acts on it. */
const LONG = 600_000;

let hosts: HTMLElement[] = [];
let errors: unknown[] = [];
const onError = (e: ErrorEvent) => errors.push(e.error ?? e.message);
const onRejection = (e: PromiseRejectionEvent) => errors.push(e.reason);

beforeEach(() => {
  errors = [];
  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onRejection);
});

afterEach(() => {
  flags.silentWorker = false;
  window.removeEventListener('error', onError);
  window.removeEventListener('unhandledrejection', onRejection);
  for (const h of hosts) h.remove();
  hosts = [];
  vi.restoreAllMocks();
});

function host(width = 600): HTMLElement {
  const el = document.createElement('div');
  el.style.cssText = `width:${width}px;height:400px`;
  document.body.appendChild(el);
  hosts.push(el);
  return el;
}

async function mount(props: Partial<SimMapProps> = {}, width = 600) {
  const target = host(width);
  let resolveReady!: (h: SimMapHandle) => void;
  const ready = new Promise<SimMapHandle>((r) => (resolveReady = r));
  const onready = vi.fn((h: SimMapHandle) => resolveReady(h));
  const screen = await render(SimMap, {
    target,
    props: { manifest, onready, ...props }
  });
  const root = target.querySelector<HTMLElement>('[data-testid="map-root"]')!;
  return { target, screen, ready, onready, root };
}

async function chunkData(map: import('maplibre-gl').Map) {
  const data = await (map.getSource('chunk-status') as GeoJSONSource).getData();
  return data as unknown as { features: { properties: { status: string } }[] };
}
/** Chunk statuses in the GeoJSON source. setData is coalesced per frame, so poll this. */
const statusesIn = async (map: import('maplibre-gl').Map) =>
  (await chunkData(map)).features.map((f) => f.properties.status);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const creditOf = (t: HTMLElement) => t.querySelector<HTMLElement>('.maplibregl-ctrl-attrib');
const toggleOf = (t: HTMLElement) => t.querySelector<HTMLElement>('.maplibregl-ctrl-attrib-button');
const isOpen = (t: HTMLElement) => !!creditOf(t)?.classList.contains('maplibregl-compact-show');
const cssVar = (n: string) => document.documentElement.style.getPropertyValue(n);

/**
 * Runs `at(credit, toggle)` once, in the task that adds the credit (a MutationObserver callback
 * runs at that task's first microtask checkpoint): before its timer or any frame.
 */
function atInsert<T>(at: (credit: HTMLElement, toggle: HTMLElement) => T): { value: () => T } {
  let result: { v: T } | null = null;
  const watch = new MutationObserver(() => {
    const c = document.querySelector<HTMLElement>('.maplibregl-ctrl-attrib');
    const t = c?.querySelector<HTMLElement>('.maplibregl-ctrl-attrib-button');
    if (result || !c || !t) return;
    result = { v: at(c, t) };
    watch.disconnect();
  });
  watch.observe(document.body, { childList: true, subtree: true });
  return { value: () => result?.v as T };
}

/**
 * Watches the credit's timer (the one scheduled with delay `ms`): true once it has run or been
 * cleared, or, read after the handle is ready (the map has loaded, where the timer starts), when
 * none was scheduled; so a test can wait for it without a wait of its own.
 */
function watchTimer(ms: number): () => boolean {
  const realSet = window.setTimeout.bind(window);
  const realClear = window.clearTimeout.bind(window);
  const ids = new Set<number>();
  let settled = false;
  vi.spyOn(window, 'setTimeout').mockImplementation(((
    cb: TimerHandler,
    delay?: number,
    ...rest: unknown[]
  ) => {
    if (delay !== ms || typeof cb !== 'function') return realSet(cb, delay, ...rest);
    const id = realSet(() => {
      try {
        (cb as () => void)();
      } finally {
        settled = true;
      }
    }, delay);
    ids.add(id);
    return id;
  }) as typeof window.setTimeout);
  vi.spyOn(window, 'clearTimeout').mockImplementation((id) => {
    if (typeof id === 'number' && ids.has(id)) settled = true;
    realClear(id);
  });
  return () => settled || ids.size === 0;
}
const idle = (h: SimMapHandle) =>
  new Promise<void>((r) => {
    const map = h.getMap()!;
    if (map.loaded() && map.areTilesLoaded()) return r();
    map.once('idle', () => r());
  });

/** The map's mesh layer, as MapLibre holds it. */
const meshOf = (map: import('maplibre-gl').Map) =>
  (map.getLayer(MESH_LAYER_ID) as unknown as { implementation: MeshLotsLayer } | undefined)
    ?.implementation ?? null;

/** One frame the map draws. */
const drawn = (map: import('maplibre-gl').Map) =>
  new Promise<void>((r) => {
    map.once('render', () => r());
    map.triggerRepaint();
  });

/**
 * Waits on the map's frames until `holds()` is true: it is checked after each frame drawn, so it
 * waits for the condition itself and no clock (the test's own timeout bounds it).
 */
async function untilFrame(map: import('maplibre-gl').Map, holds: () => boolean): Promise<void> {
  while (!holds()) await drawn(map);
}

/** Map idle, then no mesh tile pending and some drawn, then a frame: the mesh shows the view. */
async function meshSettled(map: import('maplibre-gl').Map): Promise<void> {
  await new Promise<void>((r) => {
    map.once('idle', () => r());
    map.triggerRepaint();
  });
  await untilFrame(map, () => {
    const st = meshOf(map)?.stats();
    return !!st && st.pending === 0 && st.tilesDrawn > 0;
  });
  await drawn(map);
}

describe('SimMap teardown (Review Focus 5)', { timeout: 30_000 }, () => {
  it('unmounting before load leaves no canvas and throws nothing', async () => {
    const { screen } = await mount();
    await screen.unmount();
    await sleep(500);
    expect(errors).toEqual([]);
    expect(document.querySelector('.maplibregl-canvas')).toBeNull();
  });

  it('unmounting after the map exists but before deck attaches is clean', async () => {
    const { screen, target, onready } = await mount();
    await expect
      .poll(() => target.querySelector('.maplibregl-canvas'), { timeout: 15_000 })
      .not.toBeNull();
    await screen.unmount();
    await sleep(500);
    expect(errors).toEqual([]);
    expect(document.querySelector('.maplibregl-canvas')).toBeNull();
    expect(onready.mock.calls.length).toBeLessThanOrEqual(1);
  });
});

describe('SimMap ready', { timeout: 30_000 }, () => {
  it('reaches ready, hands over the handle, and the handle drives the map', async () => {
    const warn = vi.spyOn(console, 'warn');
    const error = vi.spyOn(console, 'error');
    const onRetryChunks = vi.fn();
    const { root, ready, onready, target } = await mount({ onRetryChunks });
    await expect.poll(() => root.dataset.state, { timeout: 20_000 }).toBe('ready');
    const h = await ready;
    expect(onready).toHaveBeenCalledTimes(1);
    for (const fn of HANDLE_FNS) expect(typeof h[fn]).toBe('function');
    // No run view: the handle has no switch for it and the root no attribute.
    expect('setRunView' in h).toBe(false);
    expect(root.hasAttribute('data-run-view')).toBe(false);
    expect(target.textContent).not.toContain('Loading map…');

    const map = h.getMap()!;
    h.setPanEnabled(false);
    expect(map.dragPan.isEnabled()).toBe(false);
    expect(map.dragRotate.isEnabled()).toBe(false);
    h.setPanEnabled(true);
    expect(map.dragPan.isEnabled()).toBe(true);
    expect(map.dragRotate.isEnabled()).toBe(true);

    h.setBottomInset(100);
    expect(map.getPadding().bottom).toBe(100);
    await expect.poll(() => root.style.getPropertyValue('--map-bottom-inset')).toBe('100px');

    h.setChunkStatus('50_25', 'error');
    await expect.element(page.getByText("Some parcels didn't load")).toBeVisible();
    await expect.poll(() => statusesIn(map)).toEqual(['error']);
    await page.getByRole('button', { name: 'Retry' }).click();
    expect(onRetryChunks).toHaveBeenCalledTimes(1);
    h.setChunkStatus('50_25', 'ready');
    await expect.element(page.getByText("Some parcels didn't load")).not.toBeInTheDocument();
    await expect.poll(() => statusesIn(map)).toEqual([]);

    // Glyphs and both pmtiles archives resolve from root-relative URLs: no map errors.
    await idle(h);
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    expect(errors).toEqual([]);
  });

  it('coalesces chunk-status updates to one setData per frame', async () => {
    const { root, ready } = await mount();
    await expect.poll(() => root.dataset.state, { timeout: 20_000 }).toBe('ready');
    const h = await ready;
    const map = h.getMap()!;
    await new Promise((r) => requestAnimationFrame(r));
    const setData = vi.spyOn(map.getSource('chunk-status') as GeoJSONSource, 'setData');
    for (const s of ['loading', 'error', 'loading', 'ready', 'error'] as const)
      h.setChunkStatus('50_25', s);
    expect(setData).not.toHaveBeenCalled();
    await new Promise((r) => requestAnimationFrame(r));
    await new Promise((r) => requestAnimationFrame(r));
    expect(setData).toHaveBeenCalledTimes(1);
    await expect.poll(() => statusesIn(map)).toEqual(['error']);
  });

  it('a new manifest remount starts with no chunk statuses', async () => {
    const { root, ready, screen } = await mount();
    await expect.poll(() => root.dataset.state, { timeout: 20_000 }).toBe('ready');
    const h = await ready;
    const first = h.getMap()!;
    h.setChunkStatus('50_25', 'error');
    await expect.element(page.getByText("Some parcels didn't load")).toBeVisible();
    await screen.rerender({ manifest: structuredClone(manifest) });
    await expect
      .poll(() => h.getMap() !== first && root.dataset.state === 'ready', { timeout: 20_000 })
      .toBe(true);
    const second = h.getMap()!;
    await idle(h);
    expect(document.body.textContent).not.toContain("Some parcels didn't load");
    await expect.poll(() => statusesIn(second)).toEqual([]);
  });

  // ---- the credit: a collapsed (i) with "© OpenStreetMap" and About ----

  it('the credit is compact at 1280 px as at 375, its toggle named "Map credits"', async () => {
    for (const width of [1280, 375]) {
      const { target, ready } = await mount({ creditShowMs: LONG }, width);
      await ready;
      const c = creditOf(target)!;
      expect(c.closest('.maplibregl-ctrl-bottom-right')).not.toBeNull();
      expect(c.classList.contains('maplibregl-compact'), `${width}`).toBe(true);
      const t = toggleOf(target)!;
      expect(t.getAttribute('aria-label')).toBe('Map credits');
      expect(t.getAttribute('title')).toBe('Map credits');
      expect(t.getAttribute('aria-expanded')).toBe('true');
      const inner = c.querySelector('.maplibregl-ctrl-attrib-inner')!;
      expect(inner.textContent).toBe(CREDIT);
      const links = [...inner.querySelectorAll('a')].map((a) => [
        a.textContent,
        a.getAttribute('href'),
        a.getAttribute('title')
      ]);
      expect(links).toEqual([
        ['© OpenStreetMap', 'https://www.openstreetmap.org/copyright', null],
        ['About this model', '/about#about-data', null]
      ]);
      t.click();
      expect(isOpen(target)).toBe(false);
      expect(t.getAttribute('aria-expanded')).toBe('false');
      t.click();
      expect(isOpen(target)).toBe(true);
      expect(t.getAttribute('aria-expanded')).toBe('true');
    }
  });

  it('expanded on load; collapsed after creditShowMs', async () => {
    const seen = atInsert((c, t) => ({
      open: c.classList.contains('maplibregl-compact-show'),
      expanded: t.getAttribute('aria-expanded')
    }));
    const { target, ready } = await mount({ creditShowMs: 50 });
    await expect.poll(seen.value).toEqual({ open: true, expanded: 'true' });
    await expect.poll(() => isOpen(target)).toBe(false);
    expect(toggleOf(target)!.getAttribute('aria-expanded')).toBe('false');
    // Closed for the assistive tech too: the details element is not open.
    expect(creditOf(target)!.hasAttribute('open')).toBe(false);
    await ready;
    expect(errors).toEqual([]);
  });

  it('a toggle press before creditShowMs cancels the collapse', async () => {
    const settled = watchTimer(50);
    // Closed, then opened again by hand, in the task that adds the credit: before its timer.
    const seen = atInsert((_, t) => {
      t.click();
      t.click();
      return true;
    });
    const { target, ready } = await mount({ creditShowMs: 50 });
    await expect.poll(seen.value).toBe(true);
    const h = await ready;
    await expect.poll(settled).toBe(true);
    expect(isOpen(target)).toBe(true);
    expect(toggleOf(target)!.getAttribute('aria-expanded')).toBe('true');
    // Nor does a first user zoom close what the person opened.
    const map = h.getMap()!;
    map.zoomTo(map.getZoom() + 0.5, { duration: 0 }, { originalEvent: new WheelEvent('wheel') });
    expect(isOpen(target)).toBe(true);
  });

  it('focus in the credit during creditShowMs keeps it open, the focused link kept', async () => {
    const settled = watchTimer(50);
    // A keyboard user Tabs onto "© OpenStreetMap" in the task that adds the credit.
    const seen = atInsert((c) => {
      c.querySelector<HTMLElement>('a')!.focus();
      return true;
    });
    const { target, ready } = await mount({ creditShowMs: 50 });
    await expect.poll(seen.value).toBe(true);
    await ready;
    await expect.poll(settled).toBe(true);
    expect(isOpen(target)).toBe(true);
    expect(document.activeElement).toBe(creditOf(target)!.querySelector('a'));
  });

  it('a pointer on the credit pauses its collapse; leaving starts the timer again', async () => {
    const scheduled: number[] = [];
    const realSet = window.setTimeout.bind(window);
    vi.spyOn(window, 'setTimeout').mockImplementation(((
      cb: TimerHandler,
      delay?: number,
      ...rest: unknown[]
    ) => {
      if (delay === 50) scheduled.push(delay);
      return realSet(cb, delay, ...rest);
    }) as typeof window.setTimeout);
    const seen = atInsert((c) => {
      c.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }));
      return true;
    });
    const { target, ready } = await mount({ creditShowMs: 50 });
    await expect.poll(seen.value).toBe(true);
    await ready;
    // Loaded with the pointer on it: no timer runs, and it stays open.
    expect(scheduled).toEqual([]);
    expect(isOpen(target)).toBe(true);
    creditOf(target)!.dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse' }));
    expect(scheduled).toEqual([50]);
    await expect.poll(() => isOpen(target)).toBe(false);
  });

  it('a pointer passing over the credit leaves the first user zoom collapsing it', async () => {
    const seen = atInsert((c) => {
      c.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }));
      c.dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse' }));
      return true;
    });
    const { target, ready } = await mount({ creditShowMs: LONG });
    await expect.poll(seen.value).toBe(true);
    const map = (await ready).getMap()!;
    expect(isOpen(target)).toBe(true);
    map.zoomTo(map.getZoom() + 0.5, { duration: 0 }, { originalEvent: new WheelEvent('wheel') });
    expect(isOpen(target)).toBe(false);
  });

  it("the five seconds start on the map's load, not when the credit is added", async () => {
    const scheduled: boolean[] = [];
    const realSet = window.setTimeout.bind(window);
    vi.spyOn(window, 'setTimeout').mockImplementation(((
      cb: TimerHandler,
      delay?: number,
      ...rest: unknown[]
    ) => {
      if (delay === 50) scheduled.push(true);
      return realSet(cb, delay, ...rest);
    }) as typeof window.setTimeout);
    // In the task that adds the credit the map has not loaded: no timer yet.
    const seen = atInsert(() => scheduled.length);
    const { target, ready } = await mount({ creditShowMs: 50 });
    await expect.poll(seen.value).toBe(0);
    // By ready (after the load) it has started, once.
    await ready;
    expect(scheduled).toEqual([true]);
    await expect.poll(() => isOpen(target)).toBe(false);
  });

  it('the first user zoom collapses it; a programmatic jump does not', async () => {
    const { target, ready } = await mount({ creditShowMs: LONG });
    const h = await ready;
    const map = h.getMap()!;
    map.jumpTo({ zoom: map.getZoom() + 0.5 });
    map.easeTo({ bearing: 10, pitch: 20, duration: 0 });
    expect(isOpen(target)).toBe(true);
    map.zoomTo(map.getZoom() + 0.5, { duration: 0 }, { originalEvent: new WheelEvent('wheel') });
    expect(isOpen(target)).toBe(false);
    expect(toggleOf(target)!.getAttribute('aria-expanded')).toBe('false');
    // Once: opened by hand, the next user zoom leaves it open.
    toggleOf(target)!.click();
    map.zoomTo(map.getZoom() + 0.5, { duration: 0 }, { originalEvent: new WheelEvent('wheel') });
    expect(isOpen(target)).toBe(true);
  });

  it('collapseCredit() collapses it, opened by hand too; not while focus is in it', async () => {
    const first = await mount({ creditShowMs: LONG });
    // Before the map: nothing to collapse, and nothing kept for later.
    (first.screen.component as unknown as SimMapHandle).collapseCredit();
    const h = await first.ready;
    expect(isOpen(first.target)).toBe(true);
    h.collapseCredit();
    expect(isOpen(first.target)).toBe(false);
    expect(toggleOf(first.target)!.getAttribute('aria-expanded')).toBe('false');
    expect(creditOf(first.target)!.hasAttribute('open')).toBe(false);

    // Opened by hand before Paint's strip appears: the strip's collapse still closes it.
    const second = await mount({ creditShowMs: LONG });
    const h2 = await second.ready;
    const t = toggleOf(second.target)!;
    t.click();
    t.click();
    expect(isOpen(second.target)).toBe(true);
    (document.activeElement as HTMLElement | null)?.blur();
    h2.collapseCredit();
    expect(isOpen(second.target)).toBe(false);
    expect(t.getAttribute('aria-expanded')).toBe('false');
    // The person can open it again; with focus inside it, a collapse leaves it.
    t.click();
    expect(isOpen(second.target)).toBe(true);
    creditOf(second.target)!.querySelector<HTMLElement>('a')!.focus();
    h2.collapseCredit();
    expect(isOpen(second.target)).toBe(true);
  });

  it('expanded and collapsed it is 24 px tall; the block size is the same within 1 px', async () => {
    for (const width of [375, 1280]) {
      const { target, ready } = await mount({ creditShowMs: LONG }, width);
      await idle(await ready);
      const c = creditOf(target)!;
      const block = () => parseFloat(cssVar('--map-controls-br-block-size'));
      expect(c.getBoundingClientRect().height, `${width} expanded`).toBeCloseTo(24, 0);
      // One line: the text is one 20 px line box.
      const inner = c.querySelector('.maplibregl-ctrl-attrib-inner')!;
      expect(inner.getBoundingClientRect().height, `${width} one line`).toBeCloseTo(20, 0);
      const open = block();
      toggleOf(target)!.click();
      expect(isOpen(target)).toBe(false);
      expect(c.getBoundingClientRect().height, `${width} collapsed`).toBeCloseTo(24, 0);
      const t = toggleOf(target)!.getBoundingClientRect();
      expect(t.width).toBeGreaterThanOrEqual(24);
      expect(t.height).toBeGreaterThanOrEqual(24);
      await expect.poll(() => Math.abs(block() - open)).toBeLessThanOrEqual(1);
    }
  });

  it('Escape in the credit closes it and focuses its toggle; a handled Escape is left alone', async () => {
    const { target, ready } = await mount({ creditShowMs: LONG });
    await ready;
    const link = creditOf(target)!.querySelector<HTMLElement>('a')!;
    link.focus();
    // Already handled (an open explanation took it): the credit stays open.
    const handled = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true
    });
    handled.preventDefault();
    link.dispatchEvent(handled);
    expect(isOpen(target)).toBe(true);
    const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    link.dispatchEvent(esc);
    expect(esc.defaultPrevented).toBe(true);
    expect(isOpen(target)).toBe(false);
    expect(document.activeElement).toBe(toggleOf(target));
    // Closed by the person: from now on only they open and close it (and the strip's collapse,
    // which leaves it while focus is in it).
    toggleOf(target)!.click();
    (await ready).collapseCredit();
    expect(isOpen(target)).toBe(true);
  });

  it('calls queued before ready replay once deck attaches', async () => {
    const { root, screen, ready } = await mount();
    const handle = screen.component as unknown as SimMapHandle;
    handle.setChunkStatus('50_25', 'loading');
    handle.applyGenerated({
      revision: 0,
      cells: [],
      removedCells: [],
      hide: { add: ['QUEUED'], remove: [] }
    });
    await expect.poll(() => root.dataset.state, { timeout: 20_000 }).toBe('ready');
    const h = await ready;
    const map = h.getMap()!;
    expect(window.__sfhMap!.lotState('QUEUED')?.view).toBe('cleared');
    await expect.poll(() => statusesIn(map)).toEqual(['loading']);
  });

  it('inserts the generated and overlay deck layers just beneath the first label layer', async () => {
    const { root, ready } = await mount();
    await expect.poll(() => root.dataset.state, { timeout: 20_000 }).toBe('ready');
    const h = await ready;
    const map = h.getMap()!;
    const pack = packCell(
      '50_25',
      (genJson as unknown as GeneratedBuilding[])
        .slice(0, 3)
        .map((b) => ({ building: b, existingUnits: 0 }))
    );
    h.applyGenerated({
      revision: 0,
      cells: [{ settled: pack, rising: null }],
      removedCells: [],
      hide: { add: [], remove: [] }
    });
    const { ScatterplotLayer } = await import('@deck.gl/layers');
    h.setOverlayLayers([new ScatterplotLayer({ id: 'brush-ring', data: [] })]);
    const firstSymbol = map.getStyle().layers.find((l) => l.type === 'symbol')!.id;
    const group = `deck-maplibre-layer-group-before:${firstSymbol}`;
    // Deck adds its layer group only while the style reports loaded. If a source is still loading
    // (tiles, the chunk-status or transit setData that follow load), SimMap re-sends the layers on
    // the map's next idle, which a loading style always reaches. Wait for that event: a time
    // budget raced it and lost on a loaded machine (#14).
    if (!map.getLayersOrder().includes(group)) await map.once('idle');
    const order = map.getLayersOrder();
    // One deck group (no "last" group above the labels), directly beneath the first label.
    expect(order.filter((id) => id.startsWith('deck-'))).toEqual([group]);
    expect(order.indexOf(group)).toBe(order.indexOf(firstSymbol) - 1);
    expect(errors).toEqual([]);
  });

  it('the mesh layer sits before the chunk layers', async () => {
    const { root, ready } = await mount();
    const map = (await ready).getMap()!;
    // onready runs at the end of the map's load, in state 'ready'.
    await expect.poll(() => root.dataset.state).toBe('ready');
    // getStyle() leaves custom layers out; the order holds them.
    const ids = map.getLayersOrder();
    expect(ids.indexOf('mesh-lots')).toBeGreaterThan(0);
    expect(ids.indexOf('mesh-lots')).toBe(ids.indexOf('chunk-fill') - 1);
    expect(ids.some((id) => id === 'existing-buildings')).toBe(false);
  });

  it('after a context loss and restore the mesh layer is back beneath the deck group', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { root, ready } = await mount();
    const h = await ready;
    const map = h.getMap()!;
    await expect.poll(() => root.dataset.state).toBe('ready');
    const pack = packCell(
      '50_25',
      (genJson as unknown as GeneratedBuilding[])
        .slice(0, 3)
        .map((b) => ({ building: b, existingUnits: 0 }))
    );
    h.applyGenerated({
      revision: 0,
      cells: [{ settled: pack, rising: null }],
      removedCells: [],
      hide: { add: ['3512008'], remove: [] }
    });
    // The mesh draws the generated buildings: an overlay layer gives deck its group.
    const { ScatterplotLayer } = await import('@deck.gl/layers');
    h.setOverlayLayers([new ScatterplotLayer({ id: 'brush-ring', data: [] })]);
    // The hide applies when the generated cell's mesh swaps in.
    await untilFrame(map, () => window.__sfhMap!.lotState('3512008')?.view === 'cleared');
    const deckGroup = () => map.getLayersOrder().find((id) => id.startsWith('deck-'));
    // Deck adds its group once the style reports loaded; SimMap re-sends it on a later idle.
    await untilFrame(map, () => deckGroup() !== undefined);
    const group = deckGroup()!;
    const beneath = group.slice('deck-maplibre-layer-group-before:'.length);
    const ext = map.getCanvas().getContext('webgl2')!.getExtension('WEBGL_lose_context')!;
    ext.loseContext();
    await expect.poll(() => root.dataset.state).toBe('context-lost');
    // Chromium restores a lost context only once the loss has run its course: a frame later.
    await new Promise<void>((r) => requestAnimationFrame(() => r()));
    ext.restoreContext();
    await untilFrame(map, () => {
      const order = map.getLayersOrder();
      return (
        root.dataset.state === 'ready' && order.includes(MESH_LAYER_ID) && order.includes(group)
      );
    });
    const order = map.getLayersOrder();
    expect(order.indexOf(MESH_LAYER_ID)).toBe(order.indexOf('chunk-fill') - 1);
    expect(order.indexOf(MESH_LAYER_ID)).toBeLessThan(order.indexOf(group));
    expect(order.indexOf(group)).toBe(order.indexOf(beneath) - 1);
    // Lot state lives outside the style: the hidden parcel is still cleared.
    expect(window.__sfhMap!.lotState('3512008')?.view).toBe('cleared');
    expect(warn.mock.calls.every((c) => String(c[0]).includes('cannot be restored'))).toBe(true);
  });

  it('a worker restart (the fake context loss) adds the mesh layer back', async () => {
    const { root, ready } = await mount();
    const map = (await ready).getMap()!;
    await expect.poll(() => root.dataset.state).toBe('ready');
    const before = meshOf(map);
    expect(before).not.toBeNull();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // MapLibre's WorkerPool restart handler: snapshot, synthetic loss, restore the snapshot.
    (map as unknown as { _handleWorkersRestarted: () => void })._handleWorkersRestarted();
    await untilFrame(map, () => meshOf(map) === before);
    const order = map.getLayersOrder();
    expect(order.indexOf(MESH_LAYER_ID)).toBe(order.indexOf('chunk-fill') - 1);
    await meshSettled(map);
    expect(meshOf(map)!.stats().tilesLoaded).toBeGreaterThan(0);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("'mesh-lots' cannot be restored"));
  });

  it('the loading bar shows while mesh tiles are in flight', async () => {
    flags.silentWorker = true;
    const { root, ready, target } = await mount();
    const map = (await ready).getMap()!;
    await expect.poll(() => root.dataset.state).toBe('ready');
    map.jumpTo({ center: [-122.4179679, 37.7601348], zoom: 16 });
    // MapLibre's own tiles all load: only the mesh worker's requests are pending.
    await new Promise<void>((r) => {
      map.once('idle', () => r());
      map.triggerRepaint();
    });
    expect(map.areTilesLoaded()).toBe(true);
    expect(meshOf(map)!.stats().pending).toBeGreaterThan(0);
    // The bar shows after its delay (300 ms), while the worker still holds the tiles; the words
    // follow 1.7 s later, the bar still up.
    await untilFrame(map, () => target.querySelector('.sim-map-bar') !== null);
    await untilFrame(map, () => (target.textContent ?? '').includes('Loading buildings…'));
    expect(target.querySelector('.sim-map-bar')).not.toBeNull();
    // A later idle does not clear it while the worker still holds them.
    await new Promise<void>((r) => {
      map.once('idle', () => r());
      map.triggerRepaint();
    });
    expect(target.querySelector('.sim-map-bar')).not.toBeNull();
  });

  it('switches theme via paint properties without setStyle and keeps lot state', async () => {
    const { root, screen, ready } = await mount({ theme: 'light' });
    await expect.poll(() => root.dataset.state, { timeout: 20_000 }).toBe('ready');
    const h = await ready;
    const map = h.getMap()!;
    h.applyGenerated({
      revision: 0,
      cells: [],
      removedCells: [],
      hide: { add: ['3512008'], remove: [] }
    });
    const setStyle = vi.spyOn(map, 'setStyle');
    expect(map.getPaintProperty('background', 'background-color')).toBe(TOKENS.light.land);
    await screen.rerender({ theme: 'dark' });
    await expect
      .poll(() => map.getPaintProperty('background', 'background-color'))
      .toBe(TOKENS.dark.land);
    expect(setStyle).not.toHaveBeenCalled();
    expect(window.__sfhMap!.lotState('3512008')?.view).toBe('cleared');
    await expect.poll(() => root.style.getPropertyValue('--map-land')).toBe(TOKENS.dark.land);
    expect(h.getMap()).toBe(map); // same map: no remount
  });

  // ---- the failure messages: one column ----
  const CHIPS = '--map-chips-bottom';
  const rootVar = () => document.documentElement.style.getPropertyValue(CHIPS);
  const parcels = () =>
    page.getByRole('status').filter({ hasText: "Some parcels didn't load" }).element();
  const buildings = () =>
    page.getByRole('status').filter({ hasText: "Existing buildings couldn't load." }).element();
  /** The buildings archive 404s, so its failure shows with the map ready. */
  const broken = { ...manifest, buildingsTiles: `${FIXTURE}missing-buildings.pmtiles` };

  it('both failures show in one column: the buildings message starts below the parcels one', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { root, ready } = await mount({ manifest: broken });
    // onready is the map's readiness signal.
    const h = await ready;
    expect(root.dataset.state).toBe('ready');
    h.setChunkStatus('50_25', 'error');
    await expect.element(page.getByText("Some parcels didn't load")).toBeVisible();
    await expect
      .element(page.getByText("Existing buildings couldn't load.", { exact: false }))
      .toBeVisible();
    const col = root.querySelector<HTMLElement>('[data-testid="sim-map-chips"]')!;
    expect(col.contains(parcels())).toBe(true);
    expect(col.contains(buildings())).toBe(true);
    const p = parcels().getBoundingClientRect();
    const b = buildings().getBoundingClientRect();
    expect(b.top).toBeGreaterThanOrEqual(p.bottom);
    // Each keeps its shape: parcels one line, fully rounded; buildings a sentence, rounded-lg.
    expect(parseFloat(getComputedStyle(parcels()).borderTopLeftRadius)).toBeGreaterThan(16);
    expect(parseFloat(getComputedStyle(buildings()).borderTopLeftRadius)).toBe(8);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('[map] buildings failed:'));
  });

  it("publishes --map-chips-bottom as the column's bottom, 0px with no failure", async () => {
    const warn = vi.spyOn(console, 'warn');
    const { root, ready, screen } = await mount();
    // onready is the map's readiness signal.
    const h = await ready;
    expect(root.dataset.state).toBe('ready');
    await expect.poll(rootVar).toBe('0px');
    expect(root.style.getPropertyValue(CHIPS)).toBe('0px');
    h.setChunkStatus('50_25', 'error');
    await expect.element(page.getByText("Some parcels didn't load")).toBeVisible();
    const bottom = () =>
      `${Math.ceil(parcels().getBoundingClientRect().bottom - root.getBoundingClientRect().top)}px`;
    await expect.poll(rootVar).toBe(bottom());
    expect(root.style.getPropertyValue(CHIPS)).toBe(rootVar());
    // The page's notices grow: the column moves down, and the value follows.
    root.style.setProperty('--notice-pills-bottom', '40px');
    await expect.poll(rootVar).toBe(bottom());
    expect(parseFloat(rootVar())).toBeGreaterThan(40);
    h.setChunkStatus('50_25', 'ready');
    await expect.poll(rootVar).toBe('0px');
    await screen.unmount();
    expect(rootVar()).toBe('');
    // A chunk's error is not a source failure: nothing warns.
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('SimMap controls footprint vars', { timeout: 30_000 }, () => {
  const IN = '--map-controls-br-inline-size';
  const BL = '--map-controls-br-block-size';
  const rootVar = (n: string) => document.documentElement.style.getPropertyValue(n);
  const px = (n: string) => parseFloat(rootVar(n));
  const measured = (target: HTMLElement, root: HTMLElement) => {
    const r = root.getBoundingClientRect();
    const c = target.querySelector('.maplibregl-ctrl-bottom-right')!.getBoundingClientRect();
    return { inline: r.right - c.left, block: r.bottom - c.top };
  };

  it('publishes the footprint on :root and tracks collapse, inset and unmount', async () => {
    for (const width of [375, 1280]) {
      const { target, root, ready, screen } = await mount({ creditShowMs: LONG }, width);
      const h = await ready;
      await idle(h);

      await expect.poll(() => px(IN)).toBeGreaterThan(0);
      await expect.poll(() => px(BL)).toBeGreaterThan(0);
      const m = measured(target, root);
      expect(Math.abs(px(IN) - m.inline)).toBeLessThanOrEqual(1);
      expect(Math.abs(px(BL) - m.block)).toBeLessThanOrEqual(1);

      const attrib = target.querySelector<HTMLElement>('.maplibregl-ctrl-attrib')!;
      expect(attrib.classList.contains('maplibregl-compact'), `${width}`).toBe(true);
      const toggle = attrib.querySelector<HTMLElement>('.maplibregl-ctrl-attrib-button')!;
      const expandedIn = px(IN);
      toggle.click();
      await expect.poll(() => px(IN)).toBeLessThan(expandedIn);
      toggle.click();
      await expect.poll(() => px(IN)).toBe(expandedIn);

      const before = px(BL);
      h.setBottomInset(100);
      await expect.poll(() => px(BL)).toBeGreaterThanOrEqual(before + 99);
      await expect.poll(() => px(BL)).toBeLessThanOrEqual(before + 101);

      await screen.unmount();
      expect(rootVar(IN)).toBe('');
      expect(rootVar(BL)).toBe('');
    }
  });

  it('before the map exists the block is the inset; in the task that adds the attribution it includes it', async () => {
    // A MutationObserver callback runs at the first microtask checkpoint after the insertion:
    // still the task that called addControl, before any frame.
    let atInsert: { block: number; container: number } | null = null;
    const watch = new MutationObserver(() => {
      const root = document.querySelector<HTMLElement>('[data-testid="map-root"]');
      const c = root?.querySelector('.maplibregl-ctrl-bottom-right .maplibregl-ctrl-attrib');
      if (atInsert || !root || !c) return;
      const rr = root.getBoundingClientRect();
      const cr = root.querySelector('.maplibregl-ctrl-bottom-right')!.getBoundingClientRect();
      atInsert = { block: px(BL), container: rr.bottom - cr.top };
    });
    watch.observe(document.body, { childList: true, subtree: true });
    try {
      const { root, ready, screen } = await mount();
      // No controls yet: the block is the inset (0, then what the page hands over), never a
      // stale or zero value under the inset.
      expect(root.querySelector('.maplibregl-ctrl-bottom-right')).toBeNull();
      expect(rootVar(BL)).toBe('0px');
      screen.component.setBottomInset(45);
      expect(rootVar(BL)).toBe('45px');
      await expect.poll(() => atInsert).not.toBeNull();
      expect(atInsert!.container).toBeGreaterThan(45);
      expect(Math.abs(atInsert!.block - atInsert!.container)).toBeLessThanOrEqual(1);
      // onready is the map's readiness signal; then the block still includes the inset.
      await idle(await ready);
      expect(root.dataset.state).toBe('ready');
      expect(px(BL)).toBeGreaterThan(45);
    } finally {
      watch.disconnect();
    }
  });
});

describe('SimMap picking', { timeout: 30_000 }, () => {
  // Fixture parcel 3512014's label point, inside chunk 50_25.
  const AT: [number, number] = [-122.4179679, 37.7601348];
  const P = '3512014';

  async function readyAtParcel() {
    let resolveSummary: ((s: ParcelSummaryLike | null) => void) | null = null;
    const requestParcelSummary = vi.fn(
      () => new Promise<ParcelSummaryLike | null>((r) => (resolveSummary = r))
    );
    const m = await mount({ requestParcelSummary });
    await expect.poll(() => m.root.dataset.state, { timeout: 20_000 }).toBe('ready');
    const h = await m.ready;
    const map = h.getMap()!;
    map.jumpTo({ center: AT, zoom: 17, pitch: 0, bearing: 0 });
    await meshSettled(map);
    const p = map.project(AT);
    const fire = (type: string, pointerType: string, dx = 0) => {
      const r = map.getCanvas().getBoundingClientRect();
      map.getCanvas().dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          clientX: r.left + p.x + dx,
          clientY: r.top + p.y,
          pointerType,
          pointerId: 7,
          isPrimary: true
        })
      );
    };
    const resolve = (s: ParcelSummaryLike | null) => resolveSummary?.(s);
    return { ...m, h, map, fire, requestParcelSummary, resolve };
  }

  it('a tap shows the card, fills units from the summary, and Close dismisses it', async () => {
    const { h, fire, requestParcelSummary, resolve } = await readyAtParcel();
    fire('pointerdown', 'touch');
    fire('pointerup', 'touch');
    await expect.element(page.getByText(`Parcel ${P}`)).toBeVisible();
    await expect.element(page.getByText('Existing building · units loading…')).toBeVisible();
    expect(requestParcelSummary).toHaveBeenCalledExactlyOnceWith(P);
    resolve({ parcelId: P, eligible: true, existingUnits: 3, generated: null });
    await expect.element(page.getByText('Existing building · 3 units')).toBeVisible();
    await page.getByRole('button', { name: 'Close' }).click();
    await expect.element(page.getByText(`Parcel ${P}`)).not.toBeInTheDocument();

    h.setPanEnabled(false);
    fire('pointerdown', 'touch');
    fire('pointerup', 'touch');
    await sleep(100);
    expect(document.body.textContent).not.toContain(`Parcel ${P}`);
  });

  it('hover at a generated building shows the generated tooltip through the mesh pick', async () => {
    const { h, map } = await readyAtParcel();
    const buildings = genJson as unknown as GeneratedBuilding[];
    const b = buildings[0];
    h.applyGenerated({
      revision: 0,
      cells: [{ settled: packCell('50_25', [{ building: b, existingUnits: 0 }]), rising: null }],
      removedCells: [],
      hide: { add: [], remove: [] }
    });
    const foot = b.parts[0].footprint;
    const at: [number, number] = [
      foot.reduce((t, q) => t + q[0], 0) / foot.length,
      foot.reduce((t, q) => t + q[1], 0) / foot.length
    ];
    map.jumpTo({ center: at, zoom: 18, pitch: 0, bearing: 0 });
    await untilFrame(map, () => {
      const st = window.__sfhMap!.simStats();
      return !!st && st.cells > 0 && st.pending === 0 && meshOf(map)!.stats().simCellsDrawn > 0;
    });
    const pick = vi.spyOn(meshOf(map)!, 'pick');
    const q = map.project(at);
    const r = map.getCanvas().getBoundingClientRect();
    map.getCanvas().dispatchEvent(
      new PointerEvent('pointermove', {
        bubbles: true,
        clientX: r.left + q.x,
        clientY: r.top + q.y,
        pointerType: 'mouse',
        pointerId: 7,
        isPrimary: true
      })
    );
    const tip = page.getByRole('tooltip');
    await expect.element(tip).toMatchTextContent(`Parcel ${b.parcelId}`);
    expect(pick.mock.results[0].value).toMatchObject({ kind: 'sim' });
    expect(tip.element().textContent).not.toContain('Existing building');
  });

  it('setPreview draws the pack in the mesh at its opacity; an opacity change posts nothing', async () => {
    const { h, map } = await readyAtParcel();
    const pack = packCell(
      'preview',
      (genJson as unknown as GeneratedBuilding[])
        .slice(0, 2)
        .map((b) => ({ building: b, existingUnits: 0 }))
    );
    const preview = () => window.__sfhMap!.simPreview();
    h.setPreview({ pack, opacity: 1 });
    await untilFrame(map, () => preview()?.drawn === true);
    const remeshes = window.__sfhMap!.simStats()!.remeshes;
    h.setPreview({ pack, opacity: 0.4 });
    expect(preview()).toEqual({ opacity: 0.4, drawn: true });
    expect(window.__sfhMap!.simStats()!.remeshes).toBe(remeshes);
    h.setPreview(null);
    await untilFrame(map, () => preview()?.drawn === false);
    expect(preview()!.opacity).toBe(0);
  });

  it('hover at a building shows the existing tooltip through the mesh pick', async () => {
    const { map, fire } = await readyAtParcel();
    const mesh = meshOf(map)!;
    const pick = vi.spyOn(mesh, 'pick');
    const qrf = vi.spyOn(map, 'queryRenderedFeatures');
    fire('pointermove', 'mouse');
    const tip = page.getByRole('tooltip');
    await expect.element(tip).toMatchTextContent(`Parcel ${P}`);
    expect(pick).toHaveBeenCalledTimes(1);
    expect(pick.mock.results[0].value).toMatchObject({ parcelId: P });
    // Only transit stops are queried from the style; buildings come from the mesh pick.
    for (const [, o] of qrf.mock.calls) {
      expect((o as { layers?: string[] } | undefined)?.layers ?? []).not.toContain(
        'existing-buildings'
      );
    }
  });

  it('hover shows a tooltip, re-requests when the chunk turns ready, and skips hidden ids', async () => {
    const { h, fire, requestParcelSummary } = await readyAtParcel();
    h.setChunkStatus('50_25', 'loading');
    fire('pointermove', 'mouse');
    const tip = page.getByRole('tooltip');
    await expect.element(tip).toMatchTextContent(`Parcel ${P}`);
    await expect.element(tip).toMatchTextContent('Existing building · units loading…');
    expect(requestParcelSummary).toHaveBeenCalledTimes(1);
    h.setChunkStatus('50_25', 'error');
    await expect.element(tip).toMatchTextContent('Existing building · units unavailable');
    h.setChunkStatus('50_25', 'ready');
    expect(requestParcelSummary).toHaveBeenCalledTimes(2);

    h.applyGenerated({
      revision: 0,
      cells: [],
      removedCells: [],
      hide: { add: [P], remove: [] }
    });
    fire('pointermove', 'mouse', 1);
    await expect
      .poll(() => document.querySelector('[role="tooltip"]')?.textContent ?? '')
      .not.toContain(`Parcel ${P}`);

    h.applyGenerated({ revision: 1, cells: [], removedCells: [], hide: { add: [], remove: [P] } });
    fire('pointermove', 'mouse');
    await expect.element(tip).toMatchTextContent(`Parcel ${P}`);
    fire('pointerleave', 'mouse');
    await expect.element(tip).not.toBeInTheDocument();
  });
});

describe('SimMap lot state across tile reloads (acceptance #5)', { timeout: 30_000 }, () => {
  const AT: [number, number] = [-122.4179679, 37.7601348]; // parcel 3512014, chunk 50_25
  const P = '3512014';

  async function jumpSettled(map: import('maplibre-gl').Map, zoom: number) {
    map.jumpTo({ center: AT, zoom, pitch: 0, bearing: 0 });
    if (zoom >= 12) return meshSettled(map);
    // Below z12 the mesh draws nothing: the map's idle is enough.
    await new Promise<void>((r) => {
      map.once('idle', () => r());
      map.triggerRepaint();
    });
  }
  // From z14 a parcel draws as several boxes (base, front, step, part); every one must be cleared.
  const expectAllCleared = (map: import('maplibre-gl').Map) => {
    const views = meshOf(map)!
      .renderedBoxes()
      .filter((b) => b.parcelId === P)
      .map((b) => b.view);
    expect(views.length).toBeGreaterThan(0);
    expect(views.every((v) => v === 'cleared')).toBe(true);
  };

  it('a hidden parcel stays cleared after its tiles unload and reload', async () => {
    const { root, ready } = await mount();
    await expect.poll(() => root.dataset.state, { timeout: 20_000 }).toBe('ready');
    const h = await ready;
    const map = h.getMap()!;
    const b = (genJson as unknown as GeneratedBuilding[])[0];
    const pack = packCell('50_25', [{ building: { ...b, parcelId: P }, existingUnits: 1 }]);
    h.applyGenerated({
      revision: 0,
      cells: [{ settled: pack, rising: null }],
      removedCells: [],
      hide: { add: [P], remove: [] }
    });
    await jumpSettled(map, 17);
    expectAllCleared(map);
    const mesh = meshOf(map)!;
    await jumpSettled(map, 11);
    await jumpSettled(map, 17);
    expectAllCleared(map);
    // Drop every mesh tile and mesh the view again.
    const before = mesh.stats().loads;
    mesh.reload();
    await jumpSettled(map, 17);
    console.info(`[F9] mesh tile loads after reload: ${mesh.stats().loads - before}`);
    expect(mesh.stats().loads).toBeGreaterThan(before);
    expectAllCleared(map);
  });
});

describe('SimMap editor without a timeline (timelapse-render §4.8)', { timeout: 30_000 }, () => {
  it('never requests the lazy timelapse module and emits no timeline- layer', async () => {
    // The generated buildings are the mesh layer's sim cells: deck holds none of them.
    performance.setResourceTimingBufferSize(100_000); // room for any later module fetch
    const { root, ready } = await mount();
    await expect.poll(() => root.dataset.state, { timeout: 20_000 }).toBe('ready');
    const h = await ready;
    const map = h.getMap()!;
    const pack = packCell(
      '50_25',
      (genJson as unknown as GeneratedBuilding[])
        .slice(0, 3)
        .map((b) => ({ building: b, existingUnits: 0 }))
    );
    h.applyGenerated({
      revision: 0,
      cells: [{ settled: pack, rising: null }],
      removedCells: [],
      hide: { add: [], remove: [] }
    });
    await untilFrame(map, () => (window.__sfhMap!.simStats()?.cells ?? 0) > 0);
    const { MapLibreOverlay } = await import('@deck.gl/maplibre');
    const controls = (map as unknown as { _controls: unknown[] })._controls;
    const overlay = controls.find((c) => c instanceof MapLibreOverlay) as unknown as {
      _deck: { props: { layers: { id: string }[] } };
    };
    const ids = overlay._deck.props.layers.map((l) => l.id);
    expect({
      lazyModule: performance
        .getEntriesByType('resource')
        .filter((e) => e.name.includes('timelapse/deck'))
        .map((e) => e.name),
      timelineLayers: ids.filter((id) => id.startsWith('timeline-')),
      generatedLayers: ids.some((id) => id.startsWith('generated-'))
    }).toEqual({ lazyModule: [], timelineLayers: [], generatedLayers: false });
  });
});
