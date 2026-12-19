// SimMap in timeline mode (timelapse-render spec §4.1 "Mode", §4.8, §6): the lazy timelapse
// module, the cells drawn by the mesh layer (mesh lots stage 2) and, behind the dev renderer
// switch, deck's two layers per cell; picking through `timelinePick`, unusual call orders (Review
// Focus 3), leaving a part (Review Focus 5), remounts and the shader error path.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { Deck, Layer } from '@deck.gl/core';
import { MapLibreOverlay } from '@deck.gl/maplibre';
import type { Map as MapLibreMap } from 'maplibre-gl';
import type { Manifest } from '$lib/data/manifest';
import '../../routes/layout.css';
import manifestJson from '../../../e2e/fixtures/data/fixture-0/manifest.json';
import SimMap from './SimMap.svelte';
import { DAYS, SLOT, timelineSmall } from './fixtures/timeline-small';
import { timelineLookups } from './fixtures/timeline-lookups';
import { packTimedCell } from './pack-timed';
import { encodeParts } from './timelapse/encode';
import type { TimelineClock } from './timelapse/types';
import { MESH_LAYER_ID, type MeshLotsLayer } from './mesh/layer';
import { TIMELINE_PART_LAYER } from './timeline-controller';
import { lotLooksOf, squareLot } from './test/lot-looks';
import { TAG_PILL_H_PX, TAG_STEM_PX } from './timelapse/lot-looks-layer';
import {
  LOT_LOOK,
  floorsTopM,
  SLOT_FLAG,
  type CityDelta,
  type SimMapHandle,
  type SimMapProps,
  type TimedPackedCell,
  type TimelinePick,
  type TimelineUpdate
} from './types';

// See SimMap.svelte.spec.ts: the committed fixture dataset is served by Vitest's dev server.
const FIXTURE = '/e2e/fixtures/data/fixture-0/';
const manifest = JSON.parse(
  JSON.stringify(manifestJson).replaceAll('/data/fixture-0/', FIXTURE)
) as Manifest;

// Room for every module fetch: the lazy-load assertions read the resource timing buffer.
performance.setResourceTimingBufferSize(100_000);
const lazyLoaded = () =>
  performance.getEntriesByType('resource').some((e) => e.name.includes('timelapse/deck'));

let hosts: HTMLElement[] = [];
let errors: unknown[] = [];
const onError = (e: ErrorEvent) => errors.push(e.error ?? e.message);
const onRejection = (e: PromiseRejectionEvent) => errors.push(e.reason);

beforeEach(() => {
  errors = [];
  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onRejection);
  vi.stubEnv('VITE_E2E', '1'); // installs window.__sfhMap (debug.ts)
});

afterEach(() => {
  window.removeEventListener('error', onError);
  window.removeEventListener('unhandledrejection', onRejection);
  for (const h of hosts) h.remove();
  hosts = [];
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function host(): HTMLElement {
  const el = document.createElement('div');
  el.style.cssText = 'width:600px;height:400px';
  document.body.appendChild(el);
  hosts.push(el);
  return el;
}

async function mount(props: Partial<SimMapProps> = {}) {
  const target = host();
  let resolveReady!: (h: SimMapHandle) => void;
  const ready = new Promise<SimMapHandle>((r) => (resolveReady = r));
  const onready = vi.fn((h: SimMapHandle) => resolveReady(h));
  const screen = await render(SimMap, { target, props: { manifest, onready, ...props } });
  const root = target.querySelector<HTMLElement>('[data-testid="map-root"]')!;
  const handle = screen.component as unknown as SimMapHandle;
  return { target, screen, ready, onready, root, handle };
}

async function mountReady(props: Partial<SimMapProps> = {}) {
  const m = await mount(props);
  await expect.poll(() => m.root.dataset.state, { timeout: 20_000 }).toBe('ready');
  const h = await m.ready;
  const map = h.getMap()!;
  // deck attaches its luma device asynchronously, and only then follows map moves: a jumpTo
  // before that leaves deck's picking viewport at the initial camera.
  await expect.poll(() => deckOf(map).isInitialized, { timeout: 10_000 }).toBe(true);
  return { ...m, h, map };
}

const dbg = () => window.__sfhMap!;
const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
const frames = async (n: number) => {
  for (let i = 0; i < n; i++) await nextFrame();
};

function overlayOf(map: MapLibreMap): MapLibreOverlay {
  const controls = (map as unknown as { _controls: unknown[] })._controls;
  return controls.find((c) => c instanceof MapLibreOverlay) as MapLibreOverlay;
}
const deckOf = (map: MapLibreMap) => (overlayOf(map) as unknown as { _deck: Deck })._deck;
const layerIds = (map: MapLibreMap) =>
  ((deckOf(map).props.layers ?? []) as Layer[]).map((l) => l.id);
/** The layers deck has matched and initialised (`layerManager` is protected in deck's types). */
const liveLayers = (map: MapLibreMap) =>
  (deckOf(map) as unknown as { layerManager: { getLayers(): Layer[] } }).layerManager.getLayers();

async function jumpIdle(map: MapLibreMap, center: [number, number], zoom: number) {
  map.jumpTo({ center, zoom, pitch: 0, bearing: 0 });
  await new Promise<void>((r) => {
    map.once('idle', () => r());
    map.triggerRepaint();
  });
}

/** The map's mesh layer, as MapLibre holds it. */
const meshOf = (map: MapLibreMap) =>
  (map.getLayer(MESH_LAYER_ID) as unknown as { implementation: MeshLotsLayer } | undefined)
    ?.implementation ?? null;
/** No mesh tile pending and some drawn, then a frame: the surveyed buildings show the view. */
async function meshDrawn(map: MapLibreMap) {
  await expect
    .poll(() => {
      map.triggerRepaint();
      const st = meshOf(map)?.stats();
      return !!st && st.pending === 0 && st.tilesDrawn > 0;
    })
    .toBe(true);
  await new Promise<void>((r) => {
    map.once('render', () => r());
    map.triggerRepaint();
  });
}
/** Whether a surveyed building is drawn at canvas point `p` (the mesh layer's pick). */
const surveyedAt = (map: MapLibreMap, p: { x: number; y: number }) =>
  meshOf(map)?.pick(p.x, p.y)?.kind === 'lot';

/** Deck layers and the mesh layer's sim cells have converged, and the map has drawn them. */
async function converged(map: MapLibreMap) {
  await expect.poll(() => dbg().timelineSnapshot()?.pending, { timeout: 10_000 }).toBe(0);
  await new Promise<void>((r) => {
    map.once('idle', () => r());
    map.triggerRepaint();
  });
}

const cellOf = (id: string) => timelineSmall.cells.find((c) => c.cellId === id)!;
/** The first part of a slot's project in a cell. */
function partOf(cell: TimedPackedCell, projectId: string): number {
  return [...cell.partSlot].indexOf(cell.slotProjectIds.indexOf(projectId));
}
/** A part's lng/lat bounding-box centre (a closing duplicate vertex cannot bias it). */
function centreOf(cell: TimedPackedCell, k: number): [number, number] {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (let v = cell.startIndices[k]; v < cell.startIndices[k + 1]; v++) {
    const [x, y] = [cell.positions[2 * v], cell.positions[2 * v + 1]];
    [x0, x1] = [Math.min(x0, x), Math.max(x1, x)];
    [y0, y1] = [Math.min(y0, y), Math.max(y1, y)];
  }
  return [(x0 + x1) / 2, (y0 + y1) / 2];
}

// A footprint-only project ~44 m east of fixture parcel 3512014's existing building, so one view
// holds a timeline part, an existing building and empty map (Review Focus 5).
const AT: [number, number] = [-122.4179679, 37.7601348]; // parcel 3512014, chunk 50_25
const P = '3512014';
const FP: [number, number] = [AT[0] + 0.0005, AT[1]];
const FP_DAY = 21000;
const pickTimeline: TimelineUpdate = {
  revision: 0,
  cells: [
    packTimedCell('tl-P', [
      {
        schedule: {
          projectId: 'fx-p',
          origin: 'pipeline',
          parcelIds: ['9100001'],
          pathway: 'discretionary',
          entered: { filed: 20800 },
          end: { kind: 'open' },
          revisions: [{ day: 20800, units: 10, stories: null }],
          existingUnits: 0,
          multiPhase: false,
          phase: null
        },
        massings: [
          {
            footprint: [
              [FP[0] - 0.0001, FP[1] - 0.00008],
              [FP[0] + 0.0001, FP[1] - 0.00008],
              [FP[0] + 0.0001, FP[1] + 0.00008],
              [FP[0] - 0.0001, FP[1] + 0.00008]
            ]
          }
        ],
        pickParcelId: '9100001'
      }
    ])
  ],
  removedCells: [],
  demolish: []
};

describe('SimMap timeline mode', { timeout: 60_000 }, () => {
  it('lazily installs the bars; the cells go to the mesh layer, with no deck cell layer', async () => {
    const { h, map } = await mountReady();
    expect(lazyLoaded()).toBe(false);
    h.applyTimeline(timelineSmall);
    h.setTimelineLookups(timelineLookups);
    h.setTime(DAYS.a.construction);
    await converged(map);
    expect(lazyLoaded()).toBe(true);
    const ids = layerIds(map);
    expect(ids).toContain('timeline-bars');
    expect(ids.some((id) => TIMELINE_PART_LAYER.test(id))).toBe(false);
    expect(ids.some((id) => /^(generated|rising)-/.test(id))).toBe(false);
    expect(dbg().timelineSnapshot()).toMatchObject({ revision: 0, cells: 2, day: 22000 });
    expect(dbg().snapshot()).toBeNull(); // the GeneratedController is gone
    const parts = timelineSmall.cells.reduce((a, c) => a + c.partCount, 0);
    expect(dbg().simStats()).toMatchObject({ cells: 2, parts, pending: 0 });
    expect(meshOf(map)!.stats().simCells).toBe(2);
    expect(errors).toEqual([]);
  });

  it('the renderer switch keeps exactly one system drawing the buildings', async () => {
    const { h, map } = await mountReady();
    h.setTimelineLookups(timelineLookups);
    h.applyTimeline(timelineSmall);
    h.setTime(DAYS.a.construction);
    await jumpIdle(map, centreOf(cellOf('tl-A'), 0), 16);
    await converged(map);
    const drawn = async () => {
      await new Promise<void>((r) => {
        map.once('render', () => r());
        map.triggerRepaint();
      });
      return {
        deck: layerIds(map).filter((id) => TIMELINE_PART_LAYER.test(id)).length,
        mesh: meshOf(map)!.stats().simCellsDrawn
      };
    };
    const mesh = await drawn();
    expect(mesh.deck).toBe(0);
    expect(mesh.mesh).toBeGreaterThan(0);
    dbg().setBuildingRenderer('deck');
    expect(await drawn()).toEqual({ deck: 4, mesh: 0 });
    dbg().setBuildingRenderer('none');
    expect(await drawn()).toEqual({ deck: 0, mesh: 0 });
    dbg().setBuildingRenderer('mesh');
    expect(await drawn()).toEqual(mesh);
    expect(errors).toEqual([]);
  });

  it('deck mode installs solid, ghost and bar layers, with tlA expanded per vertex', async () => {
    const { h, map } = await mountReady();
    dbg().setBuildingRenderer('deck');
    h.applyTimeline(timelineSmall);
    h.setTimelineLookups(timelineLookups);
    h.setTime(DAYS.a.construction);
    await converged(map);
    const ids = layerIds(map);
    expect(ids).toEqual(
      expect.arrayContaining([
        'timeline-solid-tl-A',
        'timeline-solid-tl-B',
        'timeline-ghost-tl-A',
        'timeline-ghost-tl-B',
        'timeline-bars'
      ])
    );

    const cell = cellOf('tl-A');
    const vertexCount = cell.startIndices[cell.partCount];
    await expect.poll(() => liveLayers(map).some((l) => l.id === 'timeline-ghost-tl-A')).toBe(true);
    const ghost = liveLayers(map).find((l) => l.id === 'timeline-ghost-tl-A')!;
    const tlA = ghost.getAttributeManager()!.getAttributes().tlA;
    // deck over-allocates attribute arrays (typedArrayManager overAlloc), so the vertex-indexed
    // range is the first 4 · vertexCount values; numInstances is the vertex count.
    expect((tlA as unknown as { numInstances: number }).numInstances).toBe(vertexCount);
    const value = tlA.value as Float32Array;
    expect(value.length).toBeGreaterThanOrEqual(4 * vertexCount);
    const enc = encodeParts(cell, timelineLookups).tlA;
    const expected: number[] = [];
    for (let k = 0; k < cell.partCount; k++)
      for (let v = cell.startIndices[k]; v < cell.startIndices[k + 1]; v++)
        expected.push(...enc.subarray(4 * k, 4 * k + 4));
    expect([...value.subarray(0, 4 * vertexCount)]).toEqual(expected);
    expect(errors).toEqual([]);
  });

  it('deck mode: pickObject finds a part from its ghostFrom on, and nothing before', async () => {
    const { h, map } = await mountReady();
    dbg().setBuildingRenderer('deck');
    h.setTimelineLookups(timelineLookups);
    h.applyTimeline(timelineSmall);
    const cell = cellOf('tl-A');
    const k = partOf(cell, SLOT.a.projectId);
    await jumpIdle(map, centreOf(cell, k), 18);
    h.setTime(DAYS.a.preApplication - 1);
    await converged(map);
    const { x, y } = map.project(centreOf(cell, k));
    const overlay = overlayOf(map);
    expect(overlay.pickObject({ x, y, radius: 2 })).toBeNull();
    h.setTime(DAYS.a.preApplication);
    await converged(map);
    const info = overlay.pickObject({ x, y, radius: 2 })!;
    expect(info.layer!.id).toMatch(TIMELINE_PART_LAYER);
    expect(info.layer!.id).toBe('timeline-ghost-tl-A');
    expect(cell.slotProjectIds[cell.partSlot[info.index]]).toBe(SLOT.a.projectId);
    expect(cell.parcelIds[cell.partSlot[info.index]]).toBe(SLOT.a.parcelId);
  });

  it('deck mode: a theme switch rebuilds the layers around the same extension instance', async () => {
    const { h, map, screen } = await mountReady({ theme: 'light' });
    dbg().setBuildingRenderer('deck');
    h.applyTimeline(timelineSmall);
    h.setTimelineLookups(timelineLookups);
    await converged(map);
    const ghost = () =>
      ((deckOf(map).props.layers ?? []) as Layer[]).find((l) => l.id === 'timeline-ghost-tl-A')!;
    const before = ghost();
    const ext = before.props.extensions[0];
    await screen.rerender({ theme: 'dark' });
    await expect.poll(() => ghost() !== before).toBe(true);
    expect(ghost().props.extensions[0]).toBe(ext);
  });

  it('ignores applyGenerated in timeline mode with one console.error', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { h, map } = await mountReady();
    h.setTimelineLookups(timelineLookups);
    h.applyTimeline(timelineSmall);
    await converged(map);
    const gen = { revision: 0, cells: [], removedCells: [], hide: { add: ['X'], remove: [] } };
    h.applyGenerated(gen);
    h.applyGenerated({ ...gen, revision: 1 });
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0][0])).toContain('applyGenerated');
    expect(window.__sfhMap!.lotState('X')?.view).toBe('standing');
    expect(layerIds(map).some((id) => id.startsWith('generated-'))).toBe(false);
  });

  it('reserves timeline- overlay ids', async () => {
    const { h } = await mountReady();
    const { ScatterplotLayer } = await import('@deck.gl/layers');
    expect(() =>
      h.setOverlayLayers([new ScatterplotLayer({ id: 'timeline-x', data: [] })])
    ).toThrow(/reserved/);
  });

  it('setTime throws RangeError on a non-finite day before any controller exists', async () => {
    const { handle } = await mount();
    expect(() => handle.setTime(NaN)).toThrow(RangeError);
    expect(() => handle.setTime(Infinity)).toThrow(RangeError);
  });

  it('setHalos before the timeline controller exists is kept and applied', async () => {
    const { handle, ready } = await mount();
    handle.setHalos({ from: DAYS.start });
    handle.setTimelineLookups(timelineLookups);
    handle.applyTimeline({
      ...timelineSmall,
      cells: timelineSmall.cells.map((c) => ({
        ...c,
        slotFlags: new Uint8Array(c.slotProjectIds.length).fill(SLOT_FLAG.zoning)
      }))
    });
    const h = await ready;
    const map = h.getMap()!;
    await converged(map);
    const ids = layerIds(map);
    expect(ids.indexOf('timeline-halos')).toBe(ids.indexOf('timeline-bars') + 1);
    expect(dbg().timelineSnapshot()!.marks).toBeGreaterThan(0);
    h.setHalos(null);
    expect(layerIds(map)).not.toContain('timeline-halos');
    expect(dbg().timelineSnapshot()!.marks).toBe(0);
    dbg().setHalos({ from: DAYS.start }); // the debug hook calls through to the handle
    expect(layerIds(map)).toContain('timeline-halos');
    expect(errors).toEqual([]);
  });

  it('setLotLooks before the timeline controller exists is kept and applied', async () => {
    const { handle, ready } = await mount();
    const looks = lotLooksOf([
      { kind: LOT_LOOK.cleared, ring: squareLot(AT, 20), from: DAYS.start, to: DAYS.start + 900 }
    ]);
    expect(() => handle.setLotLooks({ ...looks, to: new Float32Array(0) })).toThrow(RangeError);
    handle.setLotLooks(looks);
    handle.setTimelineLookups(timelineLookups);
    handle.applyTimeline(timelineSmall);
    const h = await ready;
    const map = h.getMap()!;
    await converged(map);
    const ids = layerIds(map);
    expect(ids.indexOf('timeline-lots')).toBe(ids.indexOf('timeline-bars') - 1);
    expect(
      ids.slice(0, ids.indexOf('timeline-lots')).every((id) => TIMELINE_PART_LAYER.test(id))
    ).toBe(true);
    expect(dbg().timelineSnapshot()!.looks).toBe(1);
    h.setLotLooks(null);
    expect(layerIds(map)).not.toContain('timeline-lots');
    expect(dbg().timelineSnapshot()!.looks).toBe(0);
    expect(errors).toEqual([]);
  });

  it('setBarMode before the timeline controller exists is kept and applied', async () => {
    const barLayer = (map: MapLibreMap) =>
      ((deckOf(map).props.layers ?? []) as Layer<{ far: boolean }>[]).find(
        (l) => l.id === 'timeline-bars'
      );
    const { handle, ready } = await mount();
    handle.setBarMode('far');
    handle.setTimelineLookups(timelineLookups);
    handle.applyTimeline(timelineSmall);
    const h = await ready;
    const map = h.getMap()!;
    await converged(map);
    expect(barLayer(map)!.props.far).toBe(true);
    expect(dbg().timelineSnapshot()!.barMode).toBe('far');
    h.setBarMode('street');
    expect(barLayer(map)!.props.far).toBe(false);
    dbg().setBarMode('far'); // the debug hook calls through to the handle
    // Far declutters in slices: the street layer stays until the far one swaps in.
    expect(barLayer(map)!.props.far).toBe(false);
    await converged(map);
    expect(barLayer(map)!.props.far).toBe(true);
    expect(dbg().timelineSnapshot()!.barMode).toBe('far');
    expect(errors).toEqual([]);
  });

  it('pulseBuilt before the timeline controller exists is not kept; after, it pulses', async () => {
    const clock = (map: MapLibreMap) => {
      const solid = ((deckOf(map).props.layers ?? []) as Layer[]).find((l) =>
        l.id.startsWith('timeline-solid-')
      )!;
      return (solid.props.extensions[0] as unknown as { opts: { clock: TimelineClock } }).opts
        .clock;
    };
    const { handle, ready } = await mount();
    // The clock is read off deck's cell layers: the mesh layer reads the same object.
    dbg().setBuildingRenderer('deck');
    handle.pulseBuilt({ centre: [-122.42, 37.77], durationMs: 1000 });
    handle.setTimelineLookups(timelineLookups);
    handle.applyTimeline(timelineSmall);
    const h = await ready;
    const map = h.getMap()!;
    await converged(map);
    expect(clock(map).pulse).toBeNull();
    const c = map.getCenter();
    dbg().pulseBuilt({ centre: [c.lng, c.lat], durationMs: 1000 }); // through to the handle
    expect(clock(map).pulse).toMatchObject({ centre: [c.lng, c.lat], durationMs: 1000 });
    expect(errors).toEqual([]);
  });

  it('a queued update keeps its city until the controller exists, and the controller holds it', async () => {
    // One marker in view of the camera below, one well off it to the west.
    const here: [number, number] = [-122.4194, 37.7599];
    const city: CityDelta = {
      rows: 2,
      row: Int32Array.from([0, 1]),
      lngLat: Float32Array.from([...here, -122.51, 37.77]),
      days: Float32Array.from([
        DAYS.a.entitled,
        DAYS.a.construction,
        NaN,
        DAYS.a.construction,
        NaN,
        NaN
      ]),
      homes: Uint16Array.from([40, 12]),
      existing: Uint16Array.from([0, 0]),
      flags: Uint8Array.from([0, 0])
    };
    const { handle, ready } = await mount();
    handle.setHalos({ from: DAYS.start });
    handle.setTimelineLookups(timelineLookups);
    handle.setTime(DAYS.a.construction);
    handle.applyTimeline({ ...timelineSmall, city });
    const h = await ready;
    const map = h.getMap()!;
    await converged(map);
    // The markers are held; no layer draws from them.
    expect(layerIds(map)).not.toContain('timeline-city');
    expect(dbg().timelineSnapshot()).toMatchObject({ cityMarkers: 2 });
    // A malformed city is refused at the handle, before anything is queued or applied.
    const bad = { ...city, homes: new Uint16Array(1) };
    expect(() => h.applyTimeline({ ...timelineSmall, revision: 1, cells: [], city: bad })).toThrow(
      RangeError
    );
    expect(errors).toEqual([]);
  });

  it('lotState reports a lot day at the playhead', async () => {
    const { h, map } = await mountReady();
    const first = timelineSmall.demolish[0];
    h.setTimelineLookups(timelineLookups);
    h.setTime(first.day - 1);
    h.applyTimeline(timelineSmall);
    await converged(map);
    const before = dbg().lotState(first.parcelId)!;
    expect(before).toMatchObject({ view: 'standing', modelHidden: false, simView: false });
    h.setTime(first.day);
    expect(dbg().lotState(first.parcelId)).toMatchObject({ view: 'cleared', modelHidden: true });
    expect(dbg().timelineSnapshot()!.demolish).toEqual({ total: 4, applied: 1 });
    // Scrubbing writes no lot state: the sim layer holds no say on the lot.
    expect(dbg().lots!.sim.get(first.parcelId)).toEqual({});
    h.setTime(first.day - 1);
    expect(dbg().lotState(first.parcelId)?.view).toBe('standing');
    expect(dbg().timelineSnapshot()!.demolish).toEqual({ total: 4, applied: 0 });
    expect(errors).toEqual([]);
  });
});

describe('SimMap timeline call order (Review Focus 3)', { timeout: 60_000 }, () => {
  it('setTime, setTimelineLookups, applyTimeline before ready = the normal order', async () => {
    const early = await mount();
    early.handle.setTime(DAYS.a.construction);
    early.handle.setTimelineLookups(timelineLookups);
    early.handle.applyTimeline(timelineSmall);
    await expect.poll(() => early.root.dataset.state, { timeout: 20_000 }).toBe('ready');
    const eh = await early.ready;
    await converged(eh.getMap()!);
    const a = dbg().timelineSnapshot();
    await early.screen.unmount();

    const { h, map } = await mountReady();
    h.applyTimeline(timelineSmall);
    h.setTimelineLookups(timelineLookups);
    h.setTime(DAYS.a.construction);
    await converged(map);
    const b = dbg().timelineSnapshot();
    expect(a).not.toBeNull();
    expect(a).toEqual(b);
    // (a), (c) and (e) are demolished by day 22000; (h) is later.
    expect(b!.demolish).toEqual({ total: 4, applied: 3 });
    expect(b!.bars).toBeGreaterThan(0);
  });

  it('a remount with a new manifest re-creates the controller and asks for a resync', async () => {
    const { h, map, root, screen } = await mountReady();
    const resync = vi.fn();
    h.onResyncNeeded(resync);
    h.applyTimeline(timelineSmall);
    h.setTimelineLookups(timelineLookups);
    h.setTime(DAYS.a.construction);
    await converged(map);
    expect(resync).not.toHaveBeenCalled();

    await screen.rerender({ manifest: structuredClone(manifest) });
    await expect
      .poll(() => h.getMap() !== map && root.dataset.state === 'ready', { timeout: 20_000 })
      .toBe(true);
    await expect.poll(() => resync.mock.calls.length, { timeout: 10_000 }).toBe(1);
    const second = h.getMap()!;
    // A new, empty controller with the stored day.
    expect(dbg().timelineSnapshot()).toMatchObject({ revision: -1, cells: 0, day: 22000 });
    h.applyTimeline(timelineSmall);
    await converged(second);
    expect(layerIds(second)).toContain('timeline-bars');
    expect(dbg().simStats()).toMatchObject({ cells: 2, pending: 0 });
    expect(dbg().timelineSnapshot()!.demolish).toEqual({ total: 4, applied: 3 });
    expect(resync).toHaveBeenCalledTimes(1);
  });
});

describe('SimMap timeline picking', { timeout: 60_000 }, () => {
  async function readyOverPart(props: Partial<SimMapProps> = {}, center = AT) {
    const m = await mountReady(props);
    const { h, map } = m;
    h.setTimelineLookups(timelineLookups);
    h.applyTimeline(pickTimeline);
    h.setTime(FP_DAY);
    await jumpIdle(map, center, 18);
    await converged(map);
    const at = (ll: [number, number]) => map.project(ll);
    const fire = (
      type: string,
      pointerType: string,
      p: { x: number; y: number },
      init: PointerEventInit = {}
    ) => {
      const r = map.getCanvas().getBoundingClientRect();
      map.getCanvas().dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          clientX: r.left + p.x,
          clientY: r.top + p.y,
          pointerType,
          pointerId: 7,
          isPrimary: true,
          ...init
        })
      );
    };
    return { ...m, at, fire };
  }
  const tooltip = () => document.querySelector('[role="tooltip"]');

  const HOVER_MISS = { projectId: null, kind: 'hover' } as const;
  const TAP_MISS = { projectId: null, kind: 'tap' } as const;
  const card = () => document.querySelector('.sim-map-card');

  it("reports a lot look's record as its project", async () => {
    const timelinePick = vi.fn<(p: TimelinePick) => void>();
    const { h, at, fire } = await readyOverPart({ timelinePick });
    // A cleared lot 40 m south of the building, shown on the playhead's day, at zoom 18.
    const ring = squareLot(AT, 16, -8, -48);
    const centre: [number, number] = [(ring[0][0] + ring[2][0]) / 2, (ring[0][1] + ring[2][1]) / 2];
    h.setLotLooks(
      lotLooksOf([
        {
          kind: LOT_LOOK.cleared,
          ring,
          from: FP_DAY - 10,
          to: FP_DAY + 10,
          projectId: 'lot-p',
          parcelId: '9100009'
        }
      ])
    );
    await frames(3);
    const p = at(centre);
    fire('pointerdown', 'mouse', p);
    fire('pointerup', 'mouse', p);
    await expect.poll(() => timelinePick.mock.calls.length).toBe(1);
    expect(timelinePick).toHaveBeenLastCalledWith({
      projectId: 'lot-p',
      parcelId: '9100009',
      x: p.x,
      y: p.y,
      kind: 'tap'
    });
    // Out of its days it is neither drawn nor picked: a click there is a miss.
    h.setTime(FP_DAY + 10);
    await frames(3);
    fire('pointerdown', 'mouse', p);
    fire('pointerup', 'mouse', p);
    await expect.poll(() => timelinePick.mock.calls.length).toBe(2);
    expect(timelinePick).toHaveBeenLastCalledWith(TAP_MISS);
    expect(errors).toEqual([]);
  });

  it('a flat lot look under a standing building yields to it; a mark wins over it', async () => {
    const timelinePick = vi.fn<(p: TimelinePick) => void>();
    const { h, map, at, fire } = await readyOverPart({ timelinePick });
    // A cleared lot around the surveyed building at AT, and its mark at AT for far zooms.
    const ring = squareLot(AT, 40, -20, -20);
    const record = { ring, from: FP_DAY - 10, to: FP_DAY + 10, anchor: AT };
    h.setLotLooks(
      lotLooksOf([
        { ...record, kind: LOT_LOOK.cleared, projectId: 'lot-p', parcelId: P },
        {
          ...record,
          kind: LOT_LOOK.mark,
          markOf: LOT_LOOK.cleared,
          projectId: 'lot-p',
          parcelId: P
        }
      ])
    );
    await frames(3);
    await meshDrawn(map);
    const building = at(AT);
    expect(surveyedAt(map, building)).toBe(true);
    // At z18 the building stands in front of the flat look: its own tooltip, nothing reported.
    fire('pointermove', 'mouse', building);
    await expect.poll(() => tooltip()?.textContent ?? '').toContain(`Parcel ${P}`);
    expect(timelinePick).not.toHaveBeenCalled();
    // Off the building, the flat look still picks.
    const ground = at([ring[0][0] + 2 / 87_000, ring[0][1] + 2 / 111_000]);
    expect(surveyedAt(map, ground)).toBe(false);
    fire('pointerdown', 'mouse', ground);
    fire('pointerup', 'mouse', ground);
    await expect.poll(() => timelinePick.mock.calls.length).toBe(1);
    expect(timelinePick).toHaveBeenLastCalledWith(
      expect.objectContaining({ projectId: 'lot-p', parcelId: P, kind: 'tap' })
    );
    // Zoomed out the mark stands in, drawn over the building, and wins.
    await jumpIdle(map, AT, 15);
    await converged(map);
    await meshDrawn(map);
    const far = at(AT);
    expect(surveyedAt(map, far)).toBe(true);
    fire('pointerdown', 'mouse', far);
    fire('pointerup', 'mouse', far);
    await expect.poll(() => timelinePick.mock.calls.length).toBe(2);
    expect(timelinePick).toHaveBeenLastCalledWith(
      expect.objectContaining({ projectId: 'lot-p', parcelId: P, kind: 'tap' })
    );
    expect(errors).toEqual([]);
  });

  it('a press on stalled floors or their outline opens the stalled project over a building behind', async () => {
    const timelinePick = vi.fn<(p: TimelinePick) => void>();
    const { h, map, fire } = await readyOverPart({ timelinePick });
    // Pitched, looking north at the surveyed building at AT: a stalled site 30 m south of it, 8
    // floors standing under an outline to 45 m, stands between the camera and the building.
    map.jumpTo({ center: AT, zoom: 18, pitch: 60, bearing: 0 });
    const ring = squareLot(AT, 12, -6, -36);
    const top8 = floorsTopM(8);
    const days = { from: FP_DAY - 10, to: FP_DAY + 10, anchor: AT };
    h.setLotLooks(
      lotLooksOf([
        {
          ...days,
          kind: LOT_LOOK.stalledFloors,
          ring,
          baseM: 0,
          topM: top8,
          floors: 8,
          projectId: 'stall-p',
          parcelId: P
        },
        {
          ...days,
          kind: LOT_LOOK.unbuilt,
          ring,
          baseM: top8,
          topM: 45,
          projectId: 'wire-p',
          parcelId: P
        }
      ])
    );
    await converged(map);
    await frames(3);
    await meshDrawn(map);
    const deck = deckOf(map);
    const screen = (lng: number, lat: number, z: number) => {
      const [x, y] = deck.getViewports()[0].project([lng, lat, z]);
      return { x, y };
    };
    const buildingAt = (p: { x: number; y: number }) => surveyedAt(map, p);
    /** The record deck picks at `p` (0 floors, 1 outline), or -1. */
    const looked = (p: { x: number; y: number }) => {
      const hit = deck.pickObject({ x: p.x, y: p.y, radius: 0 });
      return hit?.layer?.id === 'timeline-lots' ? hit.index : -1;
    };
    const [w, e] = [ring[0][0], ring[3][0]];
    const south = ring[0][1];
    // The stalled floors are the mesh layer's (deck draws their lines): deck has no floors to
    // pick, and the mesh's nearest fragment at a wall point is the floors, not what stands behind.
    await expect.poll(() => dbg().simStats()?.pending).toBe(0);
    const onWall: { x: number; y: number }[] = [];
    for (let z = top8 - 1; z > 1; z -= 1)
      for (let k = 1; k < 8; k++) onWall.push(screen(w + ((e - w) * k) / 8, south, z));
    // Off the look's days the floors are gone: the wall points with the surveyed building behind.
    h.setTime(FP_DAY + 20);
    await frames(3);
    const behind = onWall.filter(buildingAt);
    h.setTime(FP_DAY);
    await frames(3);
    const isFloors = (p: { x: number; y: number }) => {
      const m = meshOf(map)?.pick(p.x, p.y);
      return m?.kind === 'look' && m.record === 0;
    };
    // A point on the south wall in front of the surveyed building.
    const wall = behind.find(isFloors) ?? null;
    expect(wall, 'a stalled wall in front of the surveyed building').not.toBeNull();
    fire('pointerdown', 'mouse', wall!);
    fire('pointerup', 'mouse', wall!);
    await expect.poll(() => timelinePick.mock.calls.length).toBe(1);
    expect(timelinePick).toHaveBeenLastCalledWith(
      expect.objectContaining({ projectId: 'stall-p', parcelId: P, kind: 'tap' })
    );
    // A dash of the outline (the middle of a 2.5 m dash up the south-west or south-east corner, or
    // along the top ring) with the building behind it.
    const candidates: { x: number; y: number }[] = [];
    for (let z = top8 + 1.25; z < 45; z += 4.5)
      for (const x of [w, e]) candidates.push(screen(x, south, z));
    for (let k = 0; k < 12; k++) candidates.push(screen(w + ((e - w) * (k + 0.5)) / 12, south, 45));
    const dash = candidates.find((p) => buildingAt(p) && looked(p) === 1) ?? null;
    expect(dash, 'a dash of the outline in front of the surveyed building').not.toBeNull();
    fire('pointerdown', 'mouse', dash!);
    fire('pointerup', 'mouse', dash!);
    await expect.poll(() => timelinePick.mock.calls.length).toBe(2);
    expect(timelinePick).toHaveBeenLastCalledWith(
      expect.objectContaining({ projectId: 'wire-p', parcelId: P, kind: 'tap' })
    );
    expect(errors).toEqual([]);
  });

  it('a homes tag over a standing building wins the press, as a mark does', async () => {
    const timelinePick = vi.fn<(p: TimelinePick) => void>();
    const { h, map, at, fire } = await readyOverPart({ timelinePick });
    const ring = squareLot(AT, 40, -20, -20);
    // On the ground at AT, so its pill stands the stem and half a pill above the building's foot.
    h.setLotLooks(
      lotLooksOf([
        {
          kind: LOT_LOOK.tag,
          ring,
          from: FP_DAY - 10,
          to: FP_DAY + 10,
          anchor: AT,
          topM: 0,
          homes: 4,
          projectId: 'alt-p',
          parcelId: P
        }
      ])
    );
    await frames(3);
    await meshDrawn(map);
    const foot = at(AT);
    const pill = { x: foot.x, y: foot.y - TAG_STEM_PX - TAG_PILL_H_PX / 2 };
    expect(surveyedAt(map, pill)).toBe(true);
    fire('pointerdown', 'mouse', pill);
    fire('pointerup', 'mouse', pill);
    await expect.poll(() => timelinePick.mock.calls.length).toBe(1);
    expect(timelinePick).toHaveBeenLastCalledWith(
      expect.objectContaining({ projectId: 'alt-p', parcelId: P, kind: 'tap' })
    );
    expect(errors).toEqual([]);
  });

  it('reports hits, and misses with their kind, never null (§4.8.1)', async () => {
    const consoleError = vi.spyOn(console, 'error');
    const timelinePick = vi.fn<(p: TimelinePick) => void>();
    const { at, fire } = await readyOverPart({ timelinePick });
    const part = at(FP);
    const building = at(AT);
    const empty = { x: 8, y: 8 };
    const calls = () => timelinePick.mock.calls.length;
    const click = (p: { x: number; y: number }, pointerType = 'mouse') => {
      fire('pointerdown', pointerType, p);
      fire('pointerup', pointerType, p);
    };
    /**
     * Moves the mouse to `p` until `timelinePick` has `count` calls. A single move is one-shot:
     * SimMap drops a move that arrives while the map moves, and nothing sends it again. The move
     * is re-sent only while the call is missing, and a pending pick frame absorbs a re-send, so at
     * most one pick reports.
     */
    const moveUntil = async (p: { x: number; y: number }, count: number) => {
      await expect
        .poll(() => {
          if (calls() < count) fire('pointermove', 'mouse', p);
          return calls();
        })
        .toBe(count);
    };
    /** A mouse hover hit on the part: exactly one more call, the hit. */
    const hoverPart = async () => {
      await moveUntil(part, calls() + 1);
      expect(timelinePick).toHaveBeenLastCalledWith(
        expect.objectContaining({ projectId: 'fx-p', kind: 'hover' })
      );
    };

    // An existing building first: SimMap's own tooltip, nothing reported.
    fire('pointermove', 'mouse', building);
    await expect.poll(() => tooltip()?.textContent ?? '').toContain(`Parcel ${P}`);
    expect(timelinePick).not.toHaveBeenCalled();

    // Hits: a hover with x and y, the tooltip suppressed, then a click.
    await moveUntil(part, 1);
    expect(timelinePick).toHaveBeenLastCalledWith({
      projectId: 'fx-p',
      parcelId: '9100001',
      x: part.x,
      y: part.y,
      kind: 'hover'
    });
    await expect.poll(tooltip).toBeNull();
    click(part);
    await expect.poll(calls).toBe(2);
    expect(timelinePick).toHaveBeenLastCalledWith(
      expect.objectContaining({ projectId: 'fx-p', parcelId: '9100001', kind: 'tap' })
    );
    expect(tooltip()).toBeNull();

    // Part → existing building (hover): exactly one hover miss, and the building's tooltip still
    // shows; further moves over the building and onto empty map add no call.
    fire('pointermove', 'mouse', building);
    await expect.poll(() => tooltip()?.textContent ?? '').toContain(`Parcel ${P}`);
    expect(timelinePick).toHaveBeenCalledTimes(3);
    expect(timelinePick).toHaveBeenLastCalledWith(HOVER_MISS);
    fire('pointermove', 'mouse', { x: building.x + 1, y: building.y });
    await frames(3);
    fire('pointermove', 'mouse', empty);
    await expect.poll(tooltip).toBeNull();
    await frames(3);
    expect(timelinePick).toHaveBeenCalledTimes(3);

    // Part → empty map (hover): one hover miss; two further misses add nothing.
    await hoverPart();
    await moveUntil(empty, 5);
    expect(timelinePick).toHaveBeenLastCalledWith(HOVER_MISS);
    fire('pointermove', 'mouse', { x: empty.x + 1, y: empty.y });
    await frames(3);
    fire('pointermove', 'mouse', { x: empty.x + 2, y: empty.y });
    await frames(3);
    expect(timelinePick).toHaveBeenCalledTimes(5);

    // pointerleave after a hover hit: one hover miss; a second pointerleave adds nothing.
    await hoverPart();
    fire('pointerleave', 'mouse', part);
    expect(timelinePick).toHaveBeenCalledTimes(7);
    expect(timelinePick).toHaveBeenLastCalledWith(HOVER_MISS);
    fire('pointerleave', 'mouse', part);
    await frames(3);
    expect(timelinePick).toHaveBeenCalledTimes(7);

    // A suppressed move (button down) after a hover hit: one hover miss.
    await hoverPart();
    fire('pointermove', 'mouse', part, { buttons: 1 });
    expect(timelinePick).toHaveBeenCalledTimes(9);
    expect(timelinePick).toHaveBeenLastCalledWith(HOVER_MISS);
    await frames(3);
    expect(timelinePick).toHaveBeenCalledTimes(9);

    // A mouse click on empty map: a tap miss; a second click: a second tap miss.
    click(empty);
    await expect.poll(calls).toBe(10);
    expect(timelinePick).toHaveBeenLastCalledWith(TAP_MISS);
    click(empty);
    await expect.poll(calls).toBe(11);
    expect(timelinePick).toHaveBeenLastCalledWith(TAP_MISS);

    // A mouse click on an existing building: a tap miss, and no card.
    click(building);
    await expect.poll(calls).toBe(12);
    expect(timelinePick).toHaveBeenLastCalledWith(TAP_MISS);
    await frames(3);
    expect(card()).toBeNull();

    // A touch tap on an existing building: a tap miss, and SimMap's existing card still shows.
    click(building, 'touch');
    await expect.poll(calls).toBe(13);
    expect(timelinePick).toHaveBeenLastCalledWith(TAP_MISS);
    await expect.poll(() => card()?.textContent ?? '').toContain(`Parcel ${P}`);

    // A touch tap on empty map while a mouse hover hit is reported: a tap miss that does not
    // consume the hover miss, so the mouse leaving afterwards still sends one hover miss.
    await hoverPart();
    click(empty, 'touch');
    await expect.poll(calls).toBe(15);
    expect(timelinePick).toHaveBeenLastCalledWith(TAP_MISS);
    await moveUntil(empty, 16);
    expect(timelinePick).toHaveBeenLastCalledWith(HOVER_MISS);
    await frames(3);
    expect(timelinePick).toHaveBeenCalledTimes(16);

    // Over the whole test: never null, and every miss has exactly the keys projectId and kind.
    expect(timelinePick.mock.calls.every(([p]) => p !== null)).toBe(true);
    const misses = timelinePick.mock.calls.map(([p]) => p).filter((p) => p.projectId === null);
    expect(misses.map((m) => m.kind)).toEqual([
      'hover',
      'hover',
      'hover',
      'hover',
      'tap',
      'tap',
      'tap',
      'tap',
      'tap',
      'hover'
    ]);
    for (const m of misses) expect(Object.keys(m).sort()).toEqual(['kind', 'projectId']);
    expect(consoleError).not.toHaveBeenCalled();
    expect(errors).toEqual([]);
  });

  it('movestart and teardown after a hover hit each send one hover miss', async () => {
    const timelinePick = vi.fn<(p: TimelinePick) => void>();
    const { at, fire, map, screen } = await readyOverPart({ timelinePick });
    fire('pointermove', 'mouse', at(FP));
    await expect.poll(() => timelinePick.mock.calls.length).toBe(1);
    map.jumpTo({ center: [AT[0] + 0.00001, AT[1]] });
    expect(timelinePick).toHaveBeenCalledTimes(2);
    expect(timelinePick).toHaveBeenLastCalledWith(HOVER_MISS);
    // The mouse rests where it was, still over the part: the move's end picks again on its own.
    await expect.poll(() => timelinePick.mock.calls.length).toBe(3);
    expect(timelinePick).toHaveBeenLastCalledWith(expect.objectContaining({ projectId: 'fx-p' }));
    await frames(3);
    expect(timelinePick).toHaveBeenCalledTimes(3);
    await screen.unmount();
    expect(timelinePick).toHaveBeenCalledTimes(4);
    expect(timelinePick).toHaveBeenLastCalledWith(HOVER_MISS);
    expect(timelinePick.mock.calls.every(([p]) => p !== null)).toBe(true);
  });

  describe('a camera move under a resting mouse picks again when it ends', () => {
    const REST = { x: 8, y: 8 }; // empty map in the starting view
    /** Jumps the camera so `ll` lands under canvas point `p`, and waits for the map to draw. */
    async function bring(map: MapLibreMap, ll: [number, number], p: { x: number; y: number }) {
      const now = map.project(ll);
      const c = map.project(map.getCenter());
      const at = map.unproject([c.x + now.x - p.x, c.y + now.y - p.y]);
      await jumpIdle(map, [at.lng, at.lat], map.getZoom());
    }

    it('(a) a part moved under the mouse is reported as a hover hit, with no new move', async () => {
      const timelinePick = vi.fn<(p: TimelinePick) => void>();
      const { fire, map } = await readyOverPart({ timelinePick });
      fire('pointermove', 'mouse', REST);
      await frames(3);
      expect(timelinePick).not.toHaveBeenCalled();
      await bring(map, FP, REST);
      await expect.poll(() => timelinePick.mock.calls.length).toBe(1);
      expect(timelinePick).toHaveBeenLastCalledWith({
        projectId: 'fx-p',
        parcelId: '9100001',
        x: REST.x,
        y: REST.y,
        kind: 'hover'
      });
      await frames(3);
      expect(timelinePick).toHaveBeenCalledTimes(1);
    });

    it('(b) a building moved under the mouse shows its tooltip, with no new move', async () => {
      const { fire, map } = await readyOverPart();
      fire('pointermove', 'mouse', REST);
      await frames(3);
      expect(tooltip()).toBeNull();
      await bring(map, AT, REST);
      await expect.poll(() => tooltip()?.textContent ?? '').toContain(`Parcel ${P}`);
    });

    it('(c) moving a part away from the mouse sends one hover miss, and the tooltip follows', async () => {
      const timelinePick = vi.fn<(p: TimelinePick) => void>();
      const { at, fire, map } = await readyOverPart({ timelinePick });
      const part = at(FP);
      fire('pointermove', 'mouse', part);
      await expect.poll(() => timelinePick.mock.calls.length).toBe(1);
      // The existing building now under the resting mouse: one miss, and its tooltip.
      await bring(map, AT, part);
      await expect.poll(() => tooltip()?.textContent ?? '').toContain(`Parcel ${P}`);
      await frames(3);
      expect(timelinePick).toHaveBeenCalledTimes(2);
      expect(timelinePick).toHaveBeenLastCalledWith(HOVER_MISS);
      // Then empty map under it: the tooltip clears, and no second miss.
      await bring(map, [AT[0] - 0.01, AT[1]], part);
      await expect.poll(tooltip).toBeNull();
      await frames(3);
      expect(timelinePick).toHaveBeenCalledTimes(2);
    });

    it('a drag-pan picks under the released mouse when the move ends', async () => {
      const timelinePick = vi.fn<(p: TimelinePick) => void>();
      const { fire, map } = await readyOverPart({ timelinePick });
      fire('pointerdown', 'mouse', REST, { buttons: 1 });
      fire('pointermove', 'mouse', REST, { buttons: 1 });
      fire('pointerup', 'mouse', REST);
      await frames(3);
      timelinePick.mockClear(); // the click's own tap miss
      await bring(map, FP, REST);
      await expect.poll(() => timelinePick.mock.calls.length).toBe(1);
      expect(timelinePick).toHaveBeenLastCalledWith(
        expect.objectContaining({ projectId: 'fx-p', kind: 'hover' })
      );
    });

    it('(d) no pick after touch only, off the canvas, after leaving, or during a stroke', async () => {
      const timelinePick = vi.fn<(p: TimelinePick) => void>();
      const { fire, h, map, root } = await readyOverPart({ timelinePick });
      const home = map.getCenter().toArray() as [number, number];
      const hovers = () => timelinePick.mock.calls.filter(([p]) => p.kind === 'hover').length;
      const partComesAndGoes = async () => {
        await bring(map, FP, REST);
        await frames(3);
        expect(hovers()).toBe(0);
        await jumpIdle(map, home, 18);
      };
      // A touch tap only.
      fire('pointerdown', 'touch', REST);
      fire('pointerup', 'touch', REST);
      await expect.poll(() => timelinePick.mock.calls.length).toBe(1);
      await partComesAndGoes();
      // A mouse on another element than the canvas.
      root.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' }));
      await partComesAndGoes();
      // A mouse that rested, then left the map.
      fire('pointermove', 'mouse', REST);
      await frames(3);
      fire('pointerleave', 'mouse', REST);
      await partComesAndGoes();
      // A brush stroke (pan off, button held) while the camera moves.
      h.setPanEnabled(false);
      fire('pointermove', 'mouse', REST);
      await frames(3);
      fire('pointerdown', 'mouse', REST, { buttons: 1 });
      fire('pointermove', 'mouse', REST, { buttons: 1 });
      await partComesAndGoes();
    });
  });

  it('a hover on a timeline part reports its project through the mesh pick', async () => {
    const timelinePick = vi.fn<(p: TimelinePick) => void>();
    const { at, fire, map } = await readyOverPart({ timelinePick });
    const pick = vi.spyOn(meshOf(map)!, 'pick');
    const part = at(FP);
    expect(layerIds(map).some((id) => TIMELINE_PART_LAYER.test(id))).toBe(false);
    await expect
      .poll(() => {
        if (timelinePick.mock.calls.length === 0) fire('pointermove', 'mouse', part);
        return timelinePick.mock.calls.length;
      })
      .toBe(1);
    expect(timelinePick).toHaveBeenLastCalledWith({
      projectId: 'fx-p',
      parcelId: '9100001',
      x: part.x,
      y: part.y,
      kind: 'hover'
    });
    expect(pick.mock.results.some((r) => r.value?.kind === 'sim')).toBe(true);
    expect(dbg().timelinePartAt(part.x, part.y)).toMatchObject({
      projectId: 'fx-p',
      parcelId: '9100001',
      units: 10
    });
    expect(errors).toEqual([]);
  });

  it('a touch tap on a part reports a tap and shows no card', async () => {
    const timelinePick = vi.fn();
    const { at, fire } = await readyOverPart({ timelinePick });
    fire('pointerdown', 'touch', at(FP));
    fire('pointerup', 'touch', at(FP));
    await expect.poll(() => timelinePick.mock.calls.length).toBe(1);
    expect(timelinePick).toHaveBeenLastCalledWith(
      expect.objectContaining({ projectId: 'fx-p', kind: 'tap' })
    );
    await frames(3);
    expect(document.body.textContent).not.toContain('Parcel 9100001');
  });

  it('with tapCards off a touch tap on a building opens no card (turning it off closes one); hover tooltips stay', async () => {
    const timelinePick = vi.fn<(p: TimelinePick) => void>();
    const { at, fire, screen } = await readyOverPart({ timelinePick });
    const building = at(AT);
    const tap = () => {
      fire('pointerdown', 'touch', building);
      fire('pointerup', 'touch', building);
    };
    tap();
    await expect.poll(() => card()?.textContent ?? '').toContain(`Parcel ${P}`);
    await screen.rerender({ tapCards: false });
    await expect.poll(card).toBeNull();
    // The tap is still reported (the page decides what a tap does), but SimMap shows no card.
    tap();
    await expect.poll(() => timelinePick.mock.calls.length).toBe(2);
    expect(timelinePick).toHaveBeenLastCalledWith(TAP_MISS);
    await frames(3);
    expect(card()).toBeNull();
    fire('pointermove', 'mouse', building);
    await expect.poll(() => tooltip()?.textContent ?? '').toContain(`Parcel ${P}`);
  });

  it('painting and card picking are exclusive: with pan off (a stroke tool), clicks pick nothing', async () => {
    // /sim's BrushController turns pan off for Paint, Erase, Protect and Unprotect; a press on
    // the map is then a stroke, never a card (Task 8 review).
    const timelinePick = vi.fn();
    const { at, fire, h } = await readyOverPart({ timelinePick });
    h.setPanEnabled(false);
    const taps = () => timelinePick.mock.calls.filter(([p]) => p.kind === 'tap').length;
    for (const type of ['mouse', 'touch']) {
      fire('pointerdown', type, at(FP));
      fire('pointerup', type, at(FP));
    }
    await frames(3);
    expect(taps()).toBe(0);
    // Back to Move: a click picks again.
    h.setPanEnabled(true);
    fire('pointerdown', 'mouse', at(FP));
    fire('pointerup', 'mouse', at(FP));
    await expect.poll(taps).toBe(1);
  });

  it('without timelinePick a part shows the generated tooltip; clicks pick nothing', async () => {
    // The part left of centre, so the long generated tooltip fits beside the pointer.
    const { at, fire } = await readyOverPart({}, [FP[0] + 0.0006, FP[1]]);
    fire('pointermove', 'mouse', at(FP));
    await expect.poll(() => tooltip()?.textContent ?? '').toContain('Parcel 9100001');
    expect(tooltip()!.textContent).toContain('10 units');
    fire('pointerdown', 'mouse', at(FP));
    fire('pointerup', 'mouse', at(FP));
    await frames(3);
    expect(document.querySelector('.sim-map-card')).toBeNull(); // the editor's mouse: no card
    fire('pointerleave', 'mouse', at(FP));
    await expect.poll(tooltip).toBeNull();
    expect(errors).toEqual([]);
  });
});

describe('SimMap timeline errors', { timeout: 60_000 }, () => {
  it('luma device errors log as before in the editor, fail the map in timeline mode', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { h, map, root } = await mountReady();
    // `device` is protected in deck's types.
    const device = (
      deckOf(map) as unknown as { device: { props: { onError: (e: Error) => unknown } } }
    ).device;
    expect(device.props.onError(new Error('editor'))).toBe(false);
    expect(root.dataset.state).toBe('ready');

    h.setTimelineLookups(timelineLookups);
    h.applyTimeline(timelineSmall);
    await converged(map);
    const e = new Error('link failed');
    expect(device.props.onError(e)).toBe(true);
    expect(error).toHaveBeenCalledWith('[map] timelapse shader', e);
    await expect.poll(() => root.dataset.state).toBe('error');
    // Once: a second error is swallowed, the controller is stopped, and a restored context
    // does not flip the state back to ready.
    expect(device.props.onError(new Error('again'))).toBe(true);
    expect(error.mock.calls.filter((c) => c[0] === '[map] timelapse shader')).toHaveLength(1);
    expect(dbg().timelineSnapshot()).toMatchObject({ cells: 0, layerIds: [] });
    expect(layerIds(map)).toEqual([]);
    map.fire('webglcontextrestored');
    await frames(2);
    expect(root.dataset.state).toBe('error');
  });

  it("deck's onError for a timeline- layer fails the map", async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { h, map, root } = await mountReady();
    h.setTimelineLookups(timelineLookups);
    h.applyTimeline(timelineSmall);
    await converged(map);
    const e = new Error('layer failed');
    const layer = liveLayers(map).find((l) => l.id === 'timeline-bars')!;
    deckOf(map).props.onError!(e, layer);
    deckOf(map).props.onError!(new Error('ghost failed'), layer);
    expect(error).toHaveBeenCalledWith('[map] timelapse shader', e);
    expect(error.mock.calls.filter((c) => c[0] === '[map] timelapse shader')).toHaveLength(1);
    await expect.poll(() => root.dataset.state).toBe('error');
  });

  // luma throws a compile error in an un-awaited async check (ruling R13). This Chromium
  // reports the fixture's broken shader through the link path instead
  // (SimMap.timeline-shader.svelte.spec.ts), so the rejection listener is driven directly.
  // The listener is called rather than a synthetic event dispatched: Vite's dev client forwards
  // every `unhandledrejection` to the terminal, which would make the test output noisy.
  const watched = (spy: { mock: { calls: unknown[][] } }) =>
    spy.mock.calls.filter((c) => c[0] === 'unhandledrejection').map((c) => c[1]);
  const rejection = (message: string) => ({
    reason: new Error(message),
    preventDefault: vi.fn()
  });
  const COMPILE = 'RenderPipeline Link error during compilation of Shader vs';

  it('the editor installs no unhandledrejection listener', async () => {
    const add = vi.spyOn(window, 'addEventListener');
    const { h, map } = await mountReady();
    h.applyGenerated({ revision: 0, cells: [], removedCells: [], hide: { add: [], remove: [] } });
    await frames(2);
    expect(watched(add)).toEqual([]);
    expect(map).toBeTruthy();
  });

  it('a compile rejection fails the map in timeline mode, once; unmount removes it', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const add = vi.spyOn(window, 'addEventListener');
    const remove = vi.spyOn(window, 'removeEventListener');
    const { h, map, root, screen } = await mountReady();
    h.setTimelineLookups(timelineLookups);
    h.applyTimeline(timelineSmall);
    await converged(map);
    const listeners = watched(add) as ((e: unknown) => void)[];
    expect(listeners).toHaveLength(1);
    const onRejection = listeners[0];

    const other = rejection('unrelated');
    onRejection(other);
    expect(other.preventDefault).not.toHaveBeenCalled(); // other rejections are left alone
    expect(root.dataset.state).toBe('ready');

    const compile = rejection(COMPILE);
    onRejection(compile);
    expect(compile.preventDefault).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledWith('[map] timelapse shader', compile.reason);
    await expect.poll(() => root.dataset.state).toBe('error');
    onRejection(rejection(COMPILE));
    expect(error.mock.calls.filter((c) => c[0] === '[map] timelapse shader')).toHaveLength(1);

    await screen.unmount();
    expect(watched(remove)).toContain(onRejection);
  });
});
