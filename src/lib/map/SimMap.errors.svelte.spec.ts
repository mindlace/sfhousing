// Start-up failures that are not "no WebGL 2", and the buildings archive's failure and Retry. Own
// file: vi.mock is file-wide.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';
import type { Manifest } from '$lib/data/manifest';
import manifestJson from '../../../e2e/fixtures/data/fixture-0/manifest.json';
import SimMap from './SimMap.svelte';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { MESH_LAYER_ID, type MeshLotsLayer } from './mesh/layer';
import type { LotRuntime, ModelId } from './mesh/lot-control';
import { syntheticModel } from './mesh/test/synthetic-model';
import type { ToWorker } from './mesh/types';
import type { SimMapHandle } from './types';

const FIXTURE = '/e2e/fixtures/data/fixture-0/';
const manifest = JSON.parse(
  JSON.stringify(manifestJson).replaceAll('/data/fixture-0/', FIXTURE)
) as Manifest;

const flags = vi.hoisted(() => ({
  styleThrows: false,
  deckFails: false,
  /** The mesh worker opens this archive until the first retry, then the real one. */
  brokenArchive: null as string | null,
  /** Every message the layer posted to its worker. */
  posted: [] as { type: string }[],
  /** The last mesh layer's runtime. */
  runtime: null as LotRuntime | null
}));

vi.mock('./style', async (importOriginal) => {
  const real = await importOriginal<typeof import('./style')>();
  return {
    ...real,
    buildStyle: (...a: Parameters<typeof real.buildStyle>) => {
      if (flags.styleThrows) throw new Error('style build failed');
      return real.buildStyle(...a);
    }
  };
});

// The lazy deck chunk fails to load (offline, a stale deploy's chunk 404s, …).
vi.mock('./deck-loader', async (importOriginal) => {
  const real = await importOriginal<typeof import('./deck-loader')>();
  return {
    loadDeck: () =>
      flags.deckFails ? Promise.reject(new Error('deck chunk failed to load')) : real.loadDeck()
  };
});

// The mesh layer's real worker, behind a wrapper that records what the layer posts and, with
// `brokenArchive`, opens that archive (and no mesh archive) first and the real ones from the first
// retry on.
vi.mock('./mesh/layer', async (importOriginal) => {
  const real = await importOriginal<typeof import('./mesh/layer')>();
  class Layer extends real.MeshLotsLayer {
    constructor(o: ConstructorParameters<typeof real.MeshLotsLayer>[0]) {
      flags.runtime = o.runtime;
      super({
        ...o,
        createWorker: () => {
          const w = new Worker(new URL('./mesh/worker.ts', import.meta.url), { type: 'module' });
          let good: Extract<ToWorker, { type: 'init' }> | null = null;
          const post = w.postMessage.bind(w) as (m: ToWorker) => void;
          w.postMessage = ((m: ToWorker) => {
            flags.posted.push(m);
            if (m.type === 'init' && flags.brokenArchive) {
              good = m;
              // No mesh archive either: every tile comes from the broken buildings archive.
              return post({
                type: 'init',
                url: new URL(flags.brokenArchive, location.href).href,
                meshUrl: null
              });
            }
            if (m.type === 'retry' && good) {
              post(good);
              good = null;
              return;
            }
            post(m);
          }) as Worker['postMessage'];
          return w;
        }
      });
    }
  }
  return { ...real, MeshLotsLayer: Layer };
});

const ERROR_COPY = "The map couldn't load. Reload the page to try again.";

let hosts: HTMLElement[] = [];
afterEach(() => {
  for (const h of hosts) h.remove();
  hosts = [];
  flags.styleThrows = false;
  flags.deckFails = false;
  flags.brokenArchive = null;
  flags.posted = [];
  flags.runtime = null;
  vi.restoreAllMocks();
});

async function mount() {
  const target = document.createElement('div');
  target.style.cssText = 'width:600px;height:400px';
  document.body.appendChild(target);
  hosts.push(target);
  const events: Event[] = [];
  target.addEventListener('mapunsupported', (e) => events.push(e));
  const onready = vi.fn();
  const onfailed = vi.fn();
  const screen = await render(SimMap, { target, props: { manifest, onready, onfailed } });
  const root = target.querySelector<HTMLElement>('[data-testid="map-root"]')!;
  return { screen, root, onready, onfailed, events };
}

describe('SimMap start-up errors', { timeout: 30_000 }, () => {
  it('a non-WebGL throw before the Map exists is an error, not "needs WebGL 2"', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    flags.styleThrows = true;
    const { root, onready, onfailed, events } = await mount();
    await expect.poll(() => root.dataset.state, { timeout: 20_000 }).toBe('error');
    await expect.element(page.getByRole('alert')).toHaveTextContent(ERROR_COPY);
    expect(onfailed).toHaveBeenCalledTimes(1);
    expect(page.getByText('This map needs WebGL 2').query()).toBeNull();
    expect(events).toHaveLength(0);
    expect(onready).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith('[map] failed to start', expect.any(Error));
  });

  it('a deck import failure shows the error state, drops queued updates and never fires onready', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    flags.deckFails = true;
    const { root, onready, screen } = await mount();
    const handle = screen.component as unknown as SimMapHandle;
    handle.applyGenerated({
      revision: 0,
      cells: [],
      removedCells: [],
      hide: { add: ['QUEUED'], remove: [] }
    });
    await expect.poll(() => root.dataset.state, { timeout: 20_000 }).toBe('error');
    await expect.element(page.getByRole('alert')).toHaveTextContent(ERROR_COPY);
    expect(handle.getMap()).toBeNull();
    // Later updates are dropped, not queued for a controller that will never exist.
    expect(() =>
      handle.applyGenerated({
        revision: 1,
        cells: [],
        removedCells: [],
        hide: { add: [], remove: [] }
      })
    ).not.toThrow();
    await new Promise((r) => setTimeout(r, 300));
    expect(onready).not.toHaveBeenCalled();
    expect(root.dataset.state).toBe('error');
    expect(error).toHaveBeenCalledWith('[map] failed to start', expect.anything());
  });
});

describe('SimMap buildings archive failure', () => {
  // Fixture parcels 3512014 and 3512008, inside chunk 50_25.
  const AT: [number, number] = [-122.4179679, 37.7601348];
  const MISSING = `${FIXTURE}missing-buildings.pmtiles`;
  const chip = () =>
    page.getByRole('status').filter({ hasText: "Existing buildings couldn't load." });
  const meshOf = (map: MapLibreMap) =>
    (map.getLayer(MESH_LAYER_ID) as unknown as { implementation: MeshLotsLayer }).implementation;
  /** The reopened archive's tiles are drawn: checked after each frame the map draws. */
  async function meshed(map: MapLibreMap) {
    const done = () => {
      const st = meshOf(map).stats();
      return st.pending === 0 && st.tilesDrawn > 0;
    };
    while (!done())
      await new Promise<void>((r) => {
        map.once('render', () => r());
        map.triggerRepaint();
      });
  }

  async function readyBroken() {
    flags.brokenArchive = MISSING;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const m = await mount();
    const h = (await new Promise<SimMapHandle>((r) => {
      const poll = () => {
        const c = m.screen.component as unknown as SimMapHandle;
        if (m.root.dataset.state === 'ready' && c.getMap()) r(c);
        else setTimeout(poll, 50);
      };
      poll();
    })) as SimMapHandle;
    const map = h.getMap()!;
    map.jumpTo({ center: AT, zoom: 17, pitch: 0, bearing: 0 });
    await expect.element(chip()).toBeVisible();
    return { ...m, h, map, warn };
  }

  it('a missing archive raises the buildings chip; Retry restarts the worker', async () => {
    const { warn, map } = await readyBroken();
    expect(meshOf(map).stats().tilesLoaded).toBe(0);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('[map] buildings failed:'));
    // Warned once, however many tiles failed.
    expect(warn.mock.calls.filter((c) => String(c[0]).includes('buildings failed'))).toHaveLength(
      1
    );
    await page.getByRole('button', { name: 'Retry existing buildings' }).click();
    await expect.element(chip()).not.toBeInTheDocument();
    expect(flags.posted.some((m) => m.type === 'retry')).toBe(true);
    // The reopened archive meshes the view: no new chip.
    await meshed(map);
    expect(meshOf(map).stats().tilesLoaded).toBeGreaterThan(0);
    expect(chip().query()).toBeNull();
  });

  it('retry keeps lot state', async () => {
    const { map } = await readyBroken();
    const control = flags.runtime!.control;
    control.sim.set('3512014', { view: 'cleared' });
    const model = control.registerModel(syntheticModel(200)) as ModelId;
    control.city.assignModel('3512008', model, { anchor: AT });
    await page.getByRole('button', { name: 'Retry existing buildings' }).click();
    await expect.element(chip()).not.toBeInTheDocument();
    await meshed(map);
    expect(window.__sfhMap!.lotState('3512014')?.view).toBe('cleared');
    // The tiles meshed after Retry draw the lot cleared.
    const views = meshOf(map)
      .renderedBoxes()
      .filter((b) => b.parcelId === '3512014')
      .map((b) => b.view);
    expect(views.length).toBeGreaterThan(0);
    expect(views.every((v) => v === 'cleared')).toBe(true);
    expect(window.__sfhMap!.lotState('3512008')).toMatchObject({ view: 'hidden', model });
    expect(control.city.modelOf('3512008')).toBe(model);
  });
});
