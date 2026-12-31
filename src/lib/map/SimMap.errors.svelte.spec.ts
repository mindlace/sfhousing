// Start-up failures that are not "no WebGL 2", the buildings archive's failure and Retry, the
// terrain's or the ground's failure (the flat map), and the bridge decks'. Own file: vi.mock is
// file-wide.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';
import type { Manifest } from '$lib/data/manifest';
import manifestJson from '../../../e2e/fixtures/data/fixture-0/manifest.json';
import SimMap from './SimMap.svelte';
import { Map as MapLibreMap } from 'maplibre-gl';
import { bridgesBack } from './decks/bridges';
import type { DeckMesh } from './decks/build';
import { TOKENS } from './palette';
import { MESH_LAYER_ID, type MeshLotsLayer } from './mesh/layer';
import { loadGlb } from './mesh/glb';
import type { LotRuntime, ModelId } from './mesh/lot-control';
import { syntheticModel } from './mesh/test/synthetic-model';
import twoBoxesUrl from './mesh/fixtures/two-boxes.glb?url';
import type { FromWorker, ToWorker } from './mesh/types';
import type { StructureModel } from './structures';
import type { MapGroundOwner } from './ground/map-ground';
import { hillGrid } from './test/hill-grid';
import type { SimMapHandle, SimMapProps } from './types';

const FIXTURE = '/e2e/fixtures/data/fixture-0/';
const manifest = JSON.parse(
  JSON.stringify(manifestJson).replaceAll('/data/fixture-0/', FIXTURE)
) as Manifest;

const flags = vi.hoisted(() => ({
  styleThrows: false,
  /** Runs once a style is built, just before its map is made. */
  onStyle: null as (() => void) | null,
  /** Every map's ground, in the order the maps were asked for. */
  grounds: [] as MapGroundOwner[],
  deckFails: false,
  /** The waits before the terrain is asked for again. */
  retryMs: [1000, 3000, 9000],
  /** The mesh worker opens this archive until the first retry, then the real one. */
  brokenArchive: null as string | null,
  /** Every message the layer posted to its worker. */
  posted: [] as { type: string }[],
  /** The last mesh layer's runtime. */
  runtime: null as LotRuntime | null,
  /** Says to the last mesh layer what its worker would. */
  reply: null as ((m: FromWorker) => void) | null,
  /** The last decks the mesh worker sent. */
  decks: null as FromWorker | null,
  /** The bridge the first of the worker's decks is of; null leaves them as the dataset has them. */
  deckStructure: null as string | null,
  /** The mesh worker is given no decks file: what becomes of it is for `reply` to say. */
  decksWithheld: false,
  /** The mesh worker's script is not there. */
  workerMissing: false,
  /** The bridges with a made model: the table itself, filled and emptied in place. */
  structures: [] as StructureModel[]
}));

vi.mock('./structures', async (importOriginal) => {
  const real = await importOriginal<typeof import('./structures')>();
  return { ...real, STRUCTURE_MODELS: flags.structures };
});

vi.mock('./style', async (importOriginal) => {
  const real = await importOriginal<typeof import('./style')>();
  return {
    ...real,
    buildStyle: (...a: Parameters<typeof real.buildStyle>) => {
      if (flags.styleThrows) throw new Error('style build failed');
      flags.onStyle?.();
      return real.buildStyle(...a);
    }
  };
});

vi.mock('./ground/map-ground', async (importOriginal) => {
  const real = await importOriginal<typeof import('./ground/map-ground')>();
  return {
    ...real,
    createMapGround: (...a: Parameters<typeof real.createMapGround>) => {
      const ground = real.createMapGround(...a);
      flags.grounds.push(ground);
      return ground;
    }
  };
});

vi.mock('./ground/terrain-retry', async (importOriginal) => {
  const real = await importOriginal<typeof import('./ground/terrain-retry')>();
  return {
    terrainWaitMs: (asked: number, message: string) =>
      real.terrainWaitMs(asked, message, flags.retryMs)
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
          if (flags.workerMissing)
            return new Worker(`${FIXTURE}no-such-worker.js`, { type: 'module' });
          const w = new Worker(new URL('./mesh/worker.ts', import.meta.url), { type: 'module' });
          flags.reply = (data) => w.onmessage?.({ data } as MessageEvent<FromWorker>);
          w.addEventListener('message', ({ data }: MessageEvent<FromWorker>) => {
            if (data.type !== 'decks') return;
            // before the layer's own listener reads the same message
            if (flags.deckStructure) data.mesh.paintRanges[0].structure = flags.deckStructure;
            flags.decks = data;
          });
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
                meshUrl: null,
                groundUrl: null,
                decksUrl: null
              });
            }
            if (m.type === 'init' && flags.decksWithheld) return post({ ...m, decksUrl: null });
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
  flags.onStyle = null;
  flags.grounds = [];
  flags.deckFails = false;
  flags.retryMs = [1000, 3000, 9000];
  flags.brokenArchive = null;
  flags.posted = [];
  flags.runtime = null;
  flags.reply = null;
  flags.decks = null;
  flags.deckStructure = null;
  flags.decksWithheld = false;
  flags.workerMissing = false;
  flags.structures.length = 0;
  vi.restoreAllMocks();
});

async function mount(props: Partial<SimMapProps> = {}) {
  const target = document.createElement('div');
  target.style.cssText = 'width:600px;height:400px';
  document.body.appendChild(target);
  hosts.push(target);
  const events: Event[] = [];
  target.addEventListener('mapunsupported', (e) => events.push(e));
  let isReady!: (h: SimMapHandle) => void;
  const ready = new Promise<SimMapHandle>((resolve) => (isReady = resolve));
  const onready = vi.fn(isReady);
  const onfailed = vi.fn();
  const screen = await render(SimMap, { target, props: { manifest, onready, onfailed, ...props } });
  const root = target.querySelector<HTMLElement>('[data-testid="map-root"]')!;
  return { screen, root, ready, onready, onfailed, events };
}

describe('SimMap start-up errors', { timeout: 30_000 }, () => {
  it('a non-WebGL throw before the Map exists is an error, not "needs WebGL 2"', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    flags.styleThrows = true;
    const { root, onready, onfailed, events } = await mount();
    await expect.poll(() => root.dataset.state, { timeout: 20_000 }).toBe('error');
    await expect.element(page.getByRole('alert')).toMatchTextContent(ERROR_COPY);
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
    await expect.element(page.getByRole('alert')).toMatchTextContent(ERROR_COPY);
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

describe('SimMap goes flat when the ground fails', () => {
  // On the fixture's terrain, and west of it, where no terrain tile is ever asked for.
  const ON = { center: [-122.4179679, 37.7601348], zoom: 15, pitch: 0, bearing: 0 } as const;
  const OFF = { center: [-122.5, 37.76], zoom: 15, pitch: 0, bearing: 0 } as const;
  const missing = { ...manifest, terrain: `${FIXTURE}missing-terrain.pmtiles` };

  const warnings = () => vi.spyOn(console, 'warn').mockImplementation(() => {});
  const groundWarnings = (warn: ReturnType<typeof warnings>) =>
    warn.mock.calls.map((c) => String(c[0])).filter((m) => /ground|terrain|hillshade/.test(m));
  const shading = (map: MapLibreMap) => map.getLayoutProperty('hillshade', 'visibility');
  const loadedTerrain = (map: MapLibreMap) =>
    map.style.tileManagers.terrain.getRenderableIds().length;
  const fireError = (map: MapLibreMap, sourceId: string, message = 'no answer') =>
    map.fire('error', { error: new Error(message), sourceId });
  /**
   * A dataset whose terrain archive's first `failures` requests answer `status`, and the requests'
   * count; the others are answered once `answered` settles. Its own address: the page keeps what it
   * has read of an archive.
   */
  function failing(status: number, failures: number, answered?: Promise<void>) {
    const terrain = `${manifest.terrain}?${status}-${failures}-${Math.random()}`;
    const real = window.fetch;
    let asked = 0;
    vi.spyOn(window, 'fetch').mockImplementation((input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (!url.endsWith(terrain)) return real(input, init);
      if (++asked <= failures) return Promise.resolve(new Response('', { status }));
      return answered ? answered.then(() => real(input, init)) : real(input, init);
    });
    const frame = { ...ON, center: [...ON.center] as [number, number] };
    return {
      props: { manifest: { ...manifest, terrain }, initialFrame: frame },
      asked: () => asked
    };
  }

  async function ready(props: Partial<SimMapProps>) {
    const m = await mount(props);
    const handle = await m.ready;
    expect(m.onready).toHaveBeenCalledTimes(1);
    return { ...m, handle, map: handle.getMap()! };
  }

  /** The map made in place of `old`, once it is drawn with every tile in. */
  async function madeAgain(handle: SimMapHandle, old: MapLibreMap): Promise<MapLibreMap> {
    await expect.poll(() => [null, old].includes(handle.getMap())).toBe(false);
    const map = handle.getMap()!;
    await new Promise<void>((r) => {
      map.once('idle', () => r());
      map.triggerRepaint();
    });
    return map;
  }

  it('lifts the map, on the archive’s own bounds, and reads the grid', async () => {
    const warn = warnings();
    const { handle, map } = await ready({ initialFrame: { ...ON, center: [...ON.center] } });
    expect(map.getTerrain()).toEqual({ source: 'terrain', exaggeration: 1 });
    for (const id of ['terrain', 'hillshade'])
      expect((map.getSource(id) as unknown as { bounds: number[] }).bounds[0]).toBeCloseTo(
        -122.4316406,
        6
      );
    await expect.poll(() => handle.ground.state).toBe('ready');
    expect(map.getTerrain()).not.toBeNull();
    expect(groundWarnings(warn)).toEqual([]);
  });

  it('goes flat once when the terrain fails', async () => {
    const warn = warnings();
    const { handle, map } = await ready({ initialFrame: { ...OFF, center: [...OFF.center] } });
    expect(loadedTerrain(map)).toBe(0);
    warn.mockClear();
    const setTerrain = vi.spyOn(map, 'setTerrain');
    fireError(map, 'terrain', 'Bad response code: 404');
    fireError(map, 'hillshade', 'Bad response code: 404');
    expect(setTerrain.mock.calls).toEqual([[null]]);
    expect([handle.ground.state, warn.mock.calls.length]).toEqual(['flat', 1]);
    expect(map.getTerrain()).toBeNull();
    expect(shading(map)).toBe('none');
  });

  it('one failed request: asks again, and stands on the hills once they come', async () => {
    const warn = warnings();
    flags.retryMs = [600, 600, 600];
    const { props, asked } = failing(503, 1);
    const { handle, map } = await ready(props);
    // the map is up and flat underfoot: the grid, already in, is held back
    expect([handle.ground.state, handle.ground.grid, asked()]).toEqual(['loading', null, 1]);
    expect(map.getTerrain()).not.toBeNull();
    // The heights of the ground drawn at the centre are kept back: the first tile in is another.
    const heights = vi.spyOn(map.terrain, 'getDrawnElevationForLngLat').mockReturnValue(undefined);
    const states: string[] = [];
    const risen = new Promise<number | null>((resolve) =>
      handle.ground.subscribe(() => {
        states.push(handle.ground.state);
        resolve(map.queryTerrainElevation([...ON.center]));
      })
    );
    const tileIn = (e: { sourceId?: string; tile?: { dem?: unknown } }) => {
      if (e.sourceId !== 'terrain' || !e.tile?.dem) return;
      map.off('sourcedata', tileIn);
      states.push(`${handle.ground.state} at a tile`);
      map.once('render', () => {
        states.push(`${handle.ground.state} at a frame without heights`);
        heights.mockRestore();
        map.triggerRepaint();
      });
    };
    map.on('sourcedata', tileIn);
    // Then in one step, on the hills: a coarse tile's 27 m or the fine one's 30.
    expect(await risen).toBeGreaterThan(20);
    expect(states).toEqual(['loading at a tile', 'loading at a frame without heights', 'ready']);
    expect(shading(map)).not.toBe('none');
    expect(groundWarnings(warn)).toEqual([]);
  });

  it('one failed request with no terrain in view: lets the grid go once the archive answers', async () => {
    const warn = warnings();
    flags.retryMs = [600, 600, 600];
    let answer!: () => void;
    const answered = new Promise<void>((resolve) => (answer = resolve));
    const { props, asked } = failing(503, 1, answered);
    const { handle, map } = await ready({
      ...props,
      initialFrame: { ...OFF, center: [...OFF.center] }
    });
    const ground = handle.ground as MapGroundOwner;
    ground.arrive(hillGrid(() => 78, { spanM: 40 }));
    expect([ground.state, asked()]).toEqual(['loading', 1]);
    await expect.poll(asked).toBe(2);
    // still being asked for: no frame lets the grid go
    for (let i = 0; i < 5; i++)
      await new Promise<void>((r) => {
        map.once('render', () => r());
        map.triggerRepaint();
      });
    expect(ground.state).toBe('loading');
    answer();
    await expect.poll(() => ground.state).toBe('ready');
    expect(loadedTerrain(map)).toBe(0);
    expect(map.getTerrain()).not.toBeNull();
    expect(groundWarnings(warn)).toEqual([]);
  });

  it('asks three times more, then goes flat and asks no more', async () => {
    const warn = warnings();
    flags.retryMs = [20, 20, 20];
    const { props, asked } = failing(503, Infinity);
    const { handle, map } = await ready(props);
    await expect.poll(() => handle.ground.state).toBe('flat');
    expect([map.getTerrain(), shading(map), asked()]).toEqual([null, 'none', 4]);
    expect(groundWarnings(warn)).toHaveLength(1);
    const idle = new Promise((r) => map.once('idle', r));
    map.jumpTo({ center: [-122.415, 37.758], zoom: 14 });
    await idle;
    expect(asked()).toBe(4);
  });

  it('goes flat at once when the archive is missing', async () => {
    const warn = warnings();
    flags.retryMs = [60_000, 60_000, 60_000];
    const { props, asked } = failing(404, Infinity);
    const { handle, map } = await ready(props);
    expect([handle.ground.state, map.getTerrain(), asked()]).toEqual(['flat', null, 1]);
    expect(groundWarnings(warn)).toHaveLength(1);
  });

  it('a map that goes while it waits to ask again leaves no timer', async () => {
    warnings();
    flags.retryMs = [54_321, 54_321, 54_321];
    const { props } = failing(503, Infinity);
    const set = vi.spyOn(window, 'setTimeout');
    const clear = vi.spyOn(window, 'clearTimeout');
    const { screen, handle } = await ready(props);
    const waits = set.mock.results.filter((_, i) => set.mock.calls[i][1] === 54_321);
    expect([waits.length, handle.ground.state]).toEqual([1, 'loading']);
    await screen.unmount();
    expect(clear.mock.calls.map(([id]) => id)).toContain(waits[0].value);
  });

  it('a theme change leaves the flat map flat', async () => {
    warnings();
    const { screen, handle, map } = await ready({
      initialFrame: { ...ON, center: [...ON.center] }
    });
    (handle.ground as MapGroundOwner).fail('no grid');
    const shadow = () => map.getPaintProperty('hillshade', 'hillshade-shadow-color');
    for (const theme of ['dark', 'light'] as const) {
      await screen.rerender({ theme });
      await expect.poll(shadow).toBe(TOKENS[theme]['hillshade-shadow']);
      expect([map.getTerrain(), shading(map)]).toEqual([null, 'none']);
    }
  });

  it('a failure before the first style loads flattens it as it loads', async () => {
    const warn = warnings();
    const setTerrain = vi.spyOn(MapLibreMap.prototype, 'setTerrain');
    let before = -1;
    // The style is built with its terrain; the failure comes once its map is made.
    flags.onStyle = () =>
      queueMicrotask(() => {
        before = setTerrain.mock.calls.length;
        flags.grounds.at(-1)!.fail('no grid');
      });
    const { handle, map } = await ready({ initialFrame: { ...ON, center: [...ON.center] } });
    expect(before).toBe(0);
    expect(setTerrain.mock.calls.map(([t]) => t)).toEqual([
      { source: 'terrain', exaggeration: 1 },
      null
    ]);
    expect([map.getTerrain(), shading(map), handle.ground.state]).toEqual([null, 'none', 'flat']);
    expect(groundWarnings(warn)).toHaveLength(1);
  });

  it('a failure before there is a map is remembered by the map made again', async () => {
    const warn = warnings();
    const { screen, ready: isUp, onready } = await mount({ manifest });
    expect(onready).not.toHaveBeenCalled();
    flags.grounds.at(-1)!.fail('no grid');
    const handle = await isUp;
    expect(onready).toHaveBeenCalledTimes(1);
    expect(handle.getMap()!.getTerrain()).toBeNull();
    const first = handle.ground;
    await screen.rerender({ manifest: { ...manifest } });
    expect(handle.ground).not.toBe(first);
    expect(handle.ground.state).toBe('flat');
    expect(groundWarnings(warn)).toHaveLength(1);
  });

  it('the late failure of a map that is gone says nothing and is not remembered', async () => {
    const warn = warnings();
    const { screen, handle } = await ready({ initialFrame: { ...ON, center: [...ON.center] } });
    const gone = handle.ground as MapGroundOwner;
    await screen.rerender({ manifest: { ...manifest } });
    gone.fail('too late');
    await screen.rerender({ manifest: { ...manifest } });
    expect(handle.ground.state).toBe('loading');
    expect(groundWarnings(warn)).toEqual([]);
  });

  it('goes flat once when the grid fails', async () => {
    const warn = warnings();
    const { handle, map } = await ready({ initialFrame: { ...ON, center: [...ON.center] } });
    warn.mockClear();
    (handle.ground as MapGroundOwner).fail('no grid');
    fireError(map, 'terrain');
    expect([map.getTerrain(), shading(map)]).toEqual([null, 'none']);
    expect([handle.ground.state, warn.mock.calls.length]).toEqual(['flat', 1]);
  });

  it('a tile that fails once others have loaded leaves the hills', async () => {
    const warn = warnings();
    const { handle, map } = await ready({ initialFrame: { ...ON, center: [...ON.center] } });
    expect(loadedTerrain(map)).toBeGreaterThan(0);
    await expect.poll(() => handle.ground.state).toBe('ready');
    fireError(map, 'terrain');
    fireError(map, 'terrain');
    expect(handle.ground.state).toBe('ready');
    expect(map.getTerrain()).not.toBeNull();
    expect(groundWarnings(warn)).toEqual(['[map] source "terrain" failed: no answer']);
  });

  it('a missing archive is a flat map with one warning, on a map made again too', async () => {
    const warn = warnings();
    const { screen, handle, map, onready } = await ready({ manifest: missing });
    expect([map.getTerrain(), shading(map), handle.ground.state]).toEqual([null, 'none', 'flat']);
    expect(groundWarnings(warn)).toHaveLength(1);
    await screen.rerender({ manifest: { ...missing } });
    const second = await madeAgain(handle, map);
    expect(handle.getMap()!.getTerrain()).toBeNull();
    expect(handle.getMap()!.getLayer('hillshade')).toBeUndefined();
    expect(handle.ground.state).toBe('flat');
    expect(groundWarnings(warn)).toHaveLength(1);
    expect(onready).toHaveBeenCalledTimes(1);
    // Another dataset's files are tried afresh.
    await screen.rerender({ manifest });
    await madeAgain(handle, second);
    expect(handle.getMap()!.getTerrain()).not.toBeNull();
    await expect.poll(() => handle.ground.state).toBe('ready');
  });

  it('a failure while the context is lost flattens the restored style', async () => {
    const warn = warnings();
    const { handle, map } = await ready({ initialFrame: { ...ON, center: [...ON.center] } });
    const gl = map.painter.context.gl as WebGL2RenderingContext;
    const lose = gl.getExtension('WEBGL_lose_context')!;
    const lost = new Promise((r) => map.once('webglcontextlost', r));
    lose.loseContext();
    await lost;
    warn.mockClear();
    (handle.ground as MapGroundOwner).fail('no grid');
    expect(handle.ground.state).toBe('flat');
    const setTerrain = vi.spyOn(map, 'setTerrain');
    const restored = new Promise((r) => map.once('webglcontextrestored', r));
    const styled = new Promise((r) => map.once('style.load', r));
    // Chromium restores a lost context only once the loss has run its course: a frame later.
    await new Promise<void>((r) => requestAnimationFrame(() => r()));
    lose.restoreContext();
    await Promise.all([restored, styled]);
    // MapLibre brings back the style as it was lost, hills and all; then it is flattened.
    expect(setTerrain.mock.calls.map(([t]) => t)).toEqual([
      { source: 'terrain', exaggeration: 1 },
      null
    ]);
    expect([map.getTerrain(), shading(map)]).toEqual([null, 'none']);
    expect(groundWarnings(warn)).toHaveLength(1);
  });

  /** Loses the map's context, `whileLost` run then, and settles once the restored style is drawn. */
  async function loseAndRestore(map: MapLibreMap, whileLost?: () => void): Promise<void> {
    const lose = map.painter.context.gl.getExtension('WEBGL_lose_context')!;
    const lost = new Promise((r) => map.once('webglcontextlost', r));
    lose.loseContext();
    await lost;
    whileLost?.();
    const styled = new Promise((r) => map.once('style.load', r));
    // Chromium restores a lost context only once the loss has run its course: a frame later.
    await new Promise<void>((r) => requestAnimationFrame(() => r()));
    lose.restoreContext();
    await styled;
    await new Promise((r) => map.once('idle', r));
  }

  describe('the bridge decks', () => {
    /** Over the fixture's overpass (pipeline/test/fixtures/mini/mini-decks.ts). */
    const over = (): Partial<SimMapProps> => ({
      initialFrame: { center: [-122.4194995, 37.7611712], zoom: 17, pitch: 0, bearing: 0 }
    });
    const roads = bridgesBack(manifest);
    const filters = (map: MapLibreMap) =>
      roads.map(({ id }) => ({ id, filter: map.getFilter(id) ?? null }));
    /** The bridge roads the ground was last drawn with. */
    const onTheGround = (map: MapLibreMap) =>
      map
        .queryRenderedFeatures({ layers: roads.map((l) => l.id) })
        .filter((f) => f.properties.is_bridge).length;
    const decksDrawn = (map: MapLibreMap) =>
      (
        map.getLayer(MESH_LAYER_ID) as unknown as { implementation: MeshLotsLayer }
      ).implementation.stats().decks;
    /** Every tile in and drawn. */
    const idle = (map: MapLibreMap) =>
      new Promise<void>((r) => {
        map.once('idle', () => r());
        map.triggerRepaint();
      });
    const FAILED = { type: 'decksFailed', message: 'decks: HTTP 503' } as const;
    const WARNED = 'map decks: decks: HTTP 503; bridge roads are on the ground';
    const mapWarnings = (warn: ReturnType<typeof warnings>) =>
      warn.mock.calls.map((c) => String(c[0])).filter((m) => /^map |bridge/.test(m));

    /** The map with its overpass a deck, and no bridge on the ground. */
    async function decked() {
      const m = await ready(over());
      await expect.poll(() => decksDrawn(m.map)).toBe(1);
      await idle(m.map);
      expect(onTheGround(m.map)).toBe(0);
      expect(filters(m.map)).not.toEqual(roads);
      return m;
    }

    it('decks.bin still fails when asked again: the bridge is on the ground, one warning, hills up', async () => {
      const warn = warnings();
      flags.decksWithheld = true;
      const { handle, map } = await ready(over());
      await expect.poll(() => handle.ground.state).toBe('ready');
      await idle(map);
      // while the worker asks again
      expect([onTheGround(map), decksDrawn(map), mapWarnings(warn)]).toEqual([0, 0, []]);
      flags.reply!(FAILED);
      await idle(map);
      expect(filters(map)).toEqual(roads);
      expect(onTheGround(map)).toBeGreaterThan(0);
      expect([decksDrawn(map), mapWarnings(warn)]).toEqual([0, [WARNED]]);
      expect([handle.ground.state, map.getTerrain() === null, shading(map)]).toEqual([
        'ready',
        false,
        undefined
      ]);
    });

    it('the terrain fails: flat, no deck, and the bridge is on the ground', async () => {
      const warn = warnings();
      const { props } = failing(404, Infinity);
      const { handle, map } = await ready({ ...props, ...over() });
      await idle(map);
      expect([handle.ground.state, map.getTerrain(), decksDrawn(map)]).toEqual(['flat', null, 0]);
      expect(filters(map)).toEqual(roads);
      expect(onTheGround(map)).toBeGreaterThan(0);
      expect(mapWarnings(warn)).toEqual([expect.stringMatching(/^map ground: .*the map is flat$/)]);
    });

    it('the ground fails once the deck is drawn: the bridge is on the ground', async () => {
      warnings();
      const { handle, map } = await decked();
      (handle.ground as MapGroundOwner).fail('no grid');
      await idle(map);
      expect(filters(map)).toEqual(roads);
      expect(onTheGround(map)).toBeGreaterThan(0);
      expect(decksDrawn(map)).toBe(0);
    });

    it('the decks fail once drawn: the bridge is on the ground, one warning', async () => {
      const warn = warnings();
      const { handle, map } = await decked();
      flags.reply!(FAILED);
      await idle(map);
      expect(filters(map)).toEqual(roads);
      expect(onTheGround(map)).toBeGreaterThan(0);
      expect([decksDrawn(map), mapWarnings(warn)]).toEqual([0, [WARNED]]);
      expect(handle.ground.state).toBe('ready');
    });

    it('the mesh worker does not start: flat, the bridge on the ground, buildings missed until Retry', async () => {
      const warn = warnings();
      flags.workerMissing = true;
      const { handle, map, root } = await ready(over());
      await expect.poll(() => handle.ground.state).toBe('flat');
      await idle(map);
      expect(filters(map)).toEqual(roads);
      expect(onTheGround(map)).toBeGreaterThan(0);
      expect([map.getTerrain(), decksDrawn(map)]).toEqual([null, 0]);
      const said = warn.mock.calls.map((c) => String(c[0]));
      expect(said).toEqual([
        'map ground: the mesh worker failed; the map is flat',
        '[map] buildings failed: the mesh worker failed'
      ]);
      // nothing is waited for
      const layer = (map.getLayer(MESH_LAYER_ID) as unknown as { implementation: MeshLotsLayer })
        .implementation;
      expect(layer.stats().pending).toBe(0);
      expect(root.querySelector('.sim-map-bar')).toBeNull();
      const retry = page.getByRole('button', { name: 'Retry existing buildings' });
      const notice = page.getByRole('status').filter({ has: retry });
      await expect.element(notice.getByText(/^Existing/)).toMatchTextContent(/couldn't load\.$/);
      flags.workerMissing = false;
      await retry.click();
      await expect.poll(() => layer.stats().tilesDrawn).toBeGreaterThan(0);
      await expect.element(retry).not.toBeInTheDocument();
      await idle(map);
      expect(handle.ground.state).toBe('flat');
      expect(filters(map)).toEqual(roads);
      expect(onTheGround(map)).toBeGreaterThan(0);
      expect(decksDrawn(map)).toBe(0);
      expect(warn.mock.calls.map((c) => String(c[0]))).toEqual(said);
    });

    it('a map made flat again has its bridge on the ground from the start', async () => {
      const warn = warnings();
      const { screen, handle, map } = await ready({ ...over(), manifest: missing });
      await screen.rerender({ manifest: { ...missing } });
      const again = await madeAgain(handle, map);
      expect(filters(again)).toEqual(roads);
      expect([onTheGround(again) > 0, decksDrawn(again)]).toEqual([true, 0]);
      expect(mapWarnings(warn)).toHaveLength(1);
    });

    it('a style restored after a lost context keeps what was decided', async () => {
      const warn = warnings();
      const { map } = await decked();
      const without = filters(map);
      await loseAndRestore(map);
      await expect.poll(() => decksDrawn(map)).toBe(1);
      expect(filters(map)).toEqual(without);
      expect(onTheGround(map)).toBe(0);
      // the other way: out of use while the context is lost, and still so after another loss
      await loseAndRestore(map, () => flags.reply!(FAILED));
      for (let loss = 0; loss < 2; loss++) {
        await idle(map);
        expect(filters(map)).toEqual(roads);
        expect(onTheGround(map)).toBeGreaterThan(0);
        expect(decksDrawn(map)).toBe(0);
        if (loss === 0) await loseAndRestore(map);
      }
      expect(mapWarnings(warn)).toEqual([WARNED]);
    });
  });

  describe('the made bridge models', () => {
    const ON_OVERPASS: [number, number] = [-122.4194995, 37.7611712];
    const FAILED = { type: 'decksFailed', message: 'decks: HTTP 503' } as const;
    const held = () => [...flags.runtime!.models.models()].length;
    /** A map with a made model in its table; `answer` gives its file, and is done once it is read. */
    async function withModel(deckStructure: string | null = 'test-bridge') {
      flags.deckStructure = deckStructure;
      flags.structures.push({
        structure: 'test-bridge',
        load: () => loadGlb(twoBoxesUrl),
        generatedDecks: 'keep',
        at: ON_OVERPASS,
        baseM: 30,
        bearingDeg: 0,
        scale: 10
      });
      let send!: () => void;
      const sent = new Promise<void>((resolve) => (send = resolve));
      let isRead!: () => void;
      const read = new Promise<void>((resolve) => (isRead = resolve));
      const real = window.fetch;
      const asked = vi.fn();
      vi.spyOn(window, 'fetch').mockImplementation((input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        if (!url.endsWith(twoBoxesUrl)) return real(input, init);
        asked();
        return sent.then(async () => {
          const file = await real(input, init);
          const bytes = await file.arrayBuffer();
          file.arrayBuffer = async () => {
            isRead();
            return bytes;
          };
          return file;
        });
      });
      const answer = () => {
        send();
        return read;
      };
      const m = await ready({
        initialFrame: { center: ON_OVERPASS, zoom: 17, pitch: 0, bearing: 0 }
      });
      return { ...m, asked, answer };
    }
    const giveUp = {
      'the decks fail': () => flags.reply!(FAILED),
      'the map goes flat': (handle: SimMapHandle) => (handle.ground as MapGroundOwner).fail('gone')
    };
    const ways = Object.keys(giveUp) as (keyof typeof giveUp)[];

    it.each(ways)('one comes with the decks and goes when %s', async (way) => {
      warnings();
      const { handle, asked, answer } = await withModel();
      await expect.poll(() => asked.mock.calls.length).toBe(1);
      await answer();
      await expect.poll(held).toBe(1);
      giveUp[way](handle);
      expect(held()).toBe(0);
    });

    it('one is placed once when the decks come again', async () => {
      warnings();
      const { asked, answer } = await withModel();
      await expect.poll(() => asked.mock.calls.length).toBe(1);
      await answer();
      await expect.poll(held).toBe(1);
      // the layer tells of them again, as after MapLibre restarts its workers
      flags.reply!(flags.decks!);
      expect([asked.mock.calls.length, held()]).toEqual([1, 1]);
      flags.reply!(FAILED);
      expect(held()).toBe(0);
    });

    it.each(ways)('one still on its way does not come once %s', async (way) => {
      const warn = warnings();
      const { handle, map, asked, answer } = await withModel();
      await expect.poll(() => asked.mock.calls.length).toBe(1);
      giveUp[way](handle);
      await answer();
      await new Promise<void>((r) => {
        map.once('idle', () => r());
        map.triggerRepaint();
      });
      expect(held()).toBe(0);
      expect(warn.mock.calls.filter((c) => /structures/.test(String(c[0])))).toEqual([]);
    });

    it('none is asked for when the decks come to a map that is flat already', async () => {
      warnings();
      flags.decksWithheld = true;
      const { handle, map, asked } = await withModel();
      (handle.ground as MapGroundOwner).fail('gone');
      const mesh: DeckMesh = {
        vertices: new ArrayBuffer(0),
        body: new Uint32Array(),
        paint: new Uint32Array(),
        bodyRanges: [],
        paintRanges: [{ structure: 'test-bridge', from: 0, count: 0 }]
      };
      flags.reply!({ type: 'decks', mesh });
      await new Promise<void>((r) => {
        map.once('idle', () => r());
        map.triggerRepaint();
      });
      expect(asked).not.toHaveBeenCalled();
    });

    it('none is asked for when no deck is of its structure', async () => {
      const warn = warnings();
      const { map, asked } = await withModel(null);
      await expect.poll(() => flags.decks).not.toBeNull();
      await new Promise<void>((r) => {
        map.once('idle', () => r());
        map.triggerRepaint();
      });
      expect(asked).not.toHaveBeenCalled();
      expect(held()).toBe(0);
      expect(warn.mock.calls.filter((c) => /structures/.test(String(c[0])))).toEqual([]);
    });
  });

  /** The drawing buffer of the next frame. */
  const drawnPixels = (map: MapLibreMap) =>
    new Promise<Uint8Array>((resolve) => {
      map.once('render', () => {
        const gl = map.painter.context.gl as WebGL2RenderingContext;
        const { drawingBufferWidth: w, drawingBufferHeight: h } = gl;
        const pixels = new Uint8Array(w * h * 4);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
        gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        map.painter.context.setDirty();
        resolve(pixels);
      });
      map.triggerRepaint();
    });

  it('draws the ground again after a lost context, twice over', async () => {
    warnings();
    const { map } = await ready({ initialFrame: { ...ON, center: [...ON.center] } });
    await new Promise<void>((r) => {
      map.once('idle', () => r());
      map.triggerRepaint();
    });
    const before = await drawnPixels(map);
    const camera = () => [map.getZoom(), map.getPitch(), map.getCenterElevation()];
    const stood = camera();
    for (let loss = 0; loss < 2; loss++) {
      await loseAndRestore(map);
      const after = await drawnPixels(map);
      const off = after.reduce((n, v, i) => n + (Math.abs(v - before[i]) > 8 ? 1 : 0), 0);
      expect([after.length, off]).toEqual([before.length, 0]);
      expect(camera()).toEqual(stood);
    }
  });
});
