// SimMap in timeline mode (timelapse-render spec §4.1 "Mode", §4.8, §6): the lazy timelapse
// module, the cells drawn by the mesh layer (mesh lots stage 2); picking through `timelinePick`,
// unusual call orders (Review Focus 3), leaving a part (Review Focus 5), remounts and the shader
// error path.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { Deck, Layer } from '@deck.gl/core';
import { MapLibreOverlay } from '@deck.gl/maplibre';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { groundAt, groundUnder } from '$lib/data/ground-codec';
import type { Manifest } from '$lib/data/manifest';
import '../../routes/layout.css';
import manifestJson from '../../../e2e/fixtures/data/fixture-0/manifest.json';
import SimMap from './SimMap.svelte';
import { DAYS, timelineSmall } from './fixtures/timeline-small';
import { timelineLookups } from './fixtures/timeline-lookups';
import { packTimedCell } from './pack-timed';
import type { TimelineClock } from './timelapse/types';
import { MESH_LAYER_ID, type MeshLotsLayer } from './mesh/layer';
import { groundBody } from './mesh/test/ground-vertices';
import { terrainSourceOf } from './mesh/test/terrain-tiles';
import { hillGrid, offset, square } from './test/hill-grid';
import { lotLooksOf, squareLot } from './test/lot-looks';
import { TAG_PILL_H_PX, TAG_STEM_PX } from './timelapse/lot-looks-layer';
import {
  LOT_LOOK,
  SHARED_BUILDING_MARK,
  floorsTopM,
  SLOT_FLAG,
  type CityDelta,
  type SimMapHandle,
  type SimMapProps,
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

/**
 * Labels appear at once (the map's `fadeDuration` option, which SimMap leaves at 300 ms): MapLibre
 * sends no `idle` while one fades, and most tests here wait for several. None is about labels.
 */
function noLabelFade(map: MapLibreMap): void {
  (map as unknown as { _fadeDuration: number })._fadeDuration = 0;
}

async function mount(props: Partial<SimMapProps> = {}) {
  const target = host();
  let resolveReady!: (h: SimMapHandle) => void;
  const ready = new Promise<SimMapHandle>((r) => (resolveReady = r));
  const onready = vi.fn((h: SimMapHandle) => {
    noLabelFade(h.getMap()!);
    resolveReady(h);
  });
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
  meshOf(map)?.pick(p.x, p.y, null)?.kind === 'lot';

/** Deck layers and the mesh layer's sim cells have converged, and the map has drawn them. */
async function converged(map: MapLibreMap) {
  await expect.poll(() => dbg().timelineSnapshot()?.pending, { timeout: 10_000 }).toBe(0);
  await new Promise<void>((r) => {
    map.once('idle', () => r());
    map.triggerRepaint();
  });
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

/** A timeline layer id other than deck's lots, bars and halos: a per-cell building layer. */
const cellLayerId = (id: string) =>
  id.startsWith('timeline-') && !['timeline-lots', 'timeline-bars', 'timeline-halos'].includes(id);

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
    expect(ids.filter(cellLayerId)).toEqual([]);
    expect(ids.some((id) => /^(generated|rising)-/.test(id))).toBe(false);
    expect(dbg().timelineSnapshot()).toMatchObject({ revision: 0, cells: 2, day: 22000 });
    expect(dbg().snapshot()).toBeNull(); // the GeneratedController is gone
    const parts = timelineSmall.cells.reduce((a, c) => a + c.partCount, 0);
    expect(dbg().simStats()).toMatchObject({ cells: 2, parts, pending: 0 });
    expect(meshOf(map)!.stats().simCells).toBe(2);
    expect(errors).toEqual([]);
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
    expect(ids.indexOf('timeline-lots')).toBe(0);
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
    // The clock is read off the bar layer: the mesh layer reads the same object.
    const clock = (map: MapLibreMap) =>
      (
        ((deckOf(map).props.layers ?? []) as Layer[]).find((l) => l.id === 'timeline-bars')!
          .props as unknown as { clock: TimelineClock }
      ).clock;
    const { handle, ready } = await mount();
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
    await expect.poll(() => h.ground.state).toBe('ready');
    await converged(map);
    await frames(3);
    await meshDrawn(map);
    const deck = deckOf(map);
    // Heights are above the stalled building's base: the median ground under its ring.
    const base = groundUnder(h.ground.grid!, [ring]).medianM;
    const screen = (lng: number, lat: number, z: number) => {
      const [x, y] = deck.getViewports()[0].project([lng, lat, base + z]);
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
      const m = meshOf(map)?.pick(p.x, p.y, null);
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

  it('loses an outline behind the hill and keeps a mark', async () => {
    // 60 m high at AT, down to 10 m in 80 m either side; seen low from the south.
    const ridge = hillGrid((_, n) => 10 + 50 * Math.max(0, 1 - Math.abs(n) / 80), { at: AT });
    const ground = URL.createObjectURL(new Blob([await groundBody(ridge)]));
    const { h, map } = await readyOverPart({ manifest: { ...manifest, ground } });
    map.addSource('ridge', terrainSourceOf(ridge));
    map.setTerrain({ source: 'ridge', exaggeration: 1 });
    map.jumpTo({ center: AT, zoom: 16.8, pitch: 70, bearing: 0 });
    type Lot = 'nearOutline' | 'farOutline' | 'farTape' | 'farWire' | 'tallWire' | 'farMark';
    /** Each lot's middle, metres east and north of AT. */
    const lots: Record<Lot, [number, number]> = {
      nearOutline: [-60, -40],
      farOutline: [-60, 60],
      farTape: [-20, 60],
      farWire: [20, 60],
      tallWire: [60, 60],
      farMark: [100, 60]
    };
    const ringOf = (id: Lot) => square(...lots[id], 24, AT);
    const days = { from: FP_DAY - 10, to: FP_DAY + 10 };
    const of = (id: Lot) => ({ ...days, ring: ringOf(id), projectId: id });
    h.setLotLooks(
      lotLooksOf([
        { ...of('nearOutline'), kind: LOT_LOOK.before },
        { ...of('farOutline'), kind: LOT_LOOK.before },
        { ...of('farTape'), kind: LOT_LOOK.demolition },
        { ...of('farWire'), kind: LOT_LOOK.unbuilt, topM: 12 },
        { ...of('tallWire'), kind: LOT_LOOK.unbuilt, topM: 70 },
        { ...of('farMark'), kind: LOT_LOOK.mark, markOf: SHARED_BUILDING_MARK }
      ])
    );
    await expect.poll(() => h.ground.state).toBe('ready');
    await converged(map);
    await frames(3);
    const deck = deckOf(map);
    /** Canvas points along the south side of a lot's ring, upM over its ground. */
    const along = (id: Lot, upM = 0) =>
      Array.from({ length: 21 }, (_, k) => {
        const at = offset(lots[id][0] - 12 + (24 * k) / 20, lots[id][1] - 12, AT);
        const [x, y] = deck.getViewports()[0].project([...at, groundAt(ridge, ...at) + upM]);
        return { x, y };
      });
    /** The projects deck finds along those points, and the ones a press there opens. */
    const found = (points: { x: number; y: number }[]) => ({
      deck: points.filter(
        (p) => deck.pickObject({ ...p, radius: 2 })?.layer?.id === 'timeline-lots'
      ).length,
      pressed: [...new Set(points.map((p) => dbg().lotAt(p.x, p.y)?.projectId ?? null))]
    });
    expect(found(along('nearOutline')).pressed).toEqual(['nearOutline']);
    for (const id of ['farOutline', 'farTape', 'farWire'] as const) {
      const { deck: hits, pressed } = found(along(id));
      expect(hits, `${id}: deck finds it through the hill`).toBeGreaterThan(5);
      expect(pressed, id).toEqual([null]);
    }
    // a line in the air over the ridge, up from the same ground, stays
    const { medianM } = groundUnder(ridge, [ringOf('tallWire')]);
    const south = offset(lots.tallWire[0], lots.tallWire[1] - 12, AT);
    const top = along('tallWire', medianM + 70 - groundAt(ridge, ...south));
    expect(found(top).pressed).toContain('tallWire');
    // a mark is drawn over hills
    const anchor = offset(...lots.farMark, AT);
    const [x, y] = deck.getViewports()[0].project([...anchor, groundAt(ridge, ...anchor)]);
    expect(dbg().lotAt(x, y)?.projectId).toBe('farMark');
    // and the hill is the ground a page is told of there
    const middle = along('farOutline')[10];
    const seen = h.groundAtPixel(middle.x, middle.y)!;
    expect(seen[1]).toBeLessThan(offset(0, 10, AT)[1]);
    // the crest shows, and the ground behind it does not
    expect(h.groundInSight(...offset(0, 0, AT))).toBe(true);
    expect(h.groundInSight(...offset(...lots.farOutline, AT))).toBe(false);
    // a big lot over the crest: its near side is seen and pressed, its far side is neither
    h.setLotLooks(
      lotLooksOf([
        { ...days, ring: square(0, 0, 60, AT), projectId: 'crossing', kind: LOT_LOOK.before }
      ])
    );
    await converged(map);
    await frames(3);
    const side = (northM: number) =>
      Array.from({ length: 21 }, (_, k) => {
        const at = offset(-20 + 2 * k, northM, AT);
        const [x, y] = deck.getViewports()[0].project([...at, groundAt(ridge, ...at)]);
        return { x, y };
      });
    expect(found(side(-30))).toEqual({ deck: 21, pressed: ['crossing'] });
    expect(found(side(30))).toEqual({ deck: 21, pressed: [null] });
    URL.revokeObjectURL(ground);
    expect(errors).toEqual([]);
  });

  it('a hover or a press on a hill finds no building or project behind it', async () => {
    // The surveyed building and the project stand at 30 m; a ridge 95 m higher, 150 m south.
    const ridge = hillGrid((_, n) => 30 + 95 * Math.max(0, 1 - Math.abs(n + 150) / 100), {
      at: AT
    });
    const ground = URL.createObjectURL(new Blob([await groundBody(ridge)]));
    const timelinePick = vi.fn<(p: TimelinePick) => void>();
    const { h, map, fire } = await readyOverPart({
      manifest: { ...manifest, ground },
      timelinePick,
      tapCards: true
    });
    await expect.poll(() => h.ground.state).toBe('ready');
    const point = ([lng, lat]: [number, number], heightM: number) => {
      const [x, y] = deckOf(map).getViewports()[0].project([lng, lat, heightM]);
      return { x, y };
    };
    const look = async (heightOf: typeof ridge, id: string) => {
      map.addSource(id, terrainSourceOf(heightOf));
      map.setTerrain({ source: id, exaggeration: 1 });
      map.jumpTo({ center: AT, zoom: 17, pitch: 70, bearing: 0 });
      await converged(map);
      await meshDrawn(map);
    };
    const press = (type: string, p: { x: number; y: number }) => {
      fire('pointerdown', type, p);
      fire('pointerup', type, p);
    };
    await look(ridge, 'ridge');
    const [building, project] = [point(AT, 70), point(FP, 30.5)];
    // both are at those points, behind the hill
    expect(meshOf(map)?.pick(building.x, building.y, null)).toMatchObject({ key: P });
    expect(meshOf(map)?.pick(project.x, project.y, null)?.kind).toBe('sim');
    fire('pointermove', 'mouse', building);
    await frames(3);
    expect(tooltip()).toBeNull();
    press('touch', building);
    const taps = () => timelinePick.mock.calls.map(([p]) => p).filter((p) => p.kind === 'tap');
    await expect.poll(taps).toEqual([TAP_MISS]);
    await frames(3);
    expect(card()).toBeNull();
    fire('pointermove', 'mouse', project);
    await frames(3);
    press('mouse', project);
    await expect.poll(taps).toEqual([TAP_MISS, TAP_MISS]);
    expect(timelinePick).toHaveBeenCalledTimes(2); // no hover hit
    // with the hill gone the same hover and press find them
    await look(
      hillGrid(() => 30, { at: AT }),
      'plain'
    );
    fire('pointermove', 'mouse', point(AT, 70));
    await expect.poll(() => tooltip()?.textContent ?? '').toContain(`Parcel ${P}`);
    press('mouse', point(FP, 30.5));
    await expect.poll(() => taps().length).toBe(3);
    expect(taps()[2]).toMatchObject({ projectId: 'fx-p' });
    URL.revokeObjectURL(ground);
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
      const centre = (): [number, number] => {
        const now = map.project(ll);
        const c = map.project(map.getCenter());
        const at = map.unproject([c.x + now.x - p.x, c.y + now.y - p.y]);
        return [at.lng, at.lat];
      };
      // The ground at the new centre is at another height, which moves `ll` again: correct for it,
      // in the same task, so one pick follows.
      const camera = { zoom: map.getZoom(), pitch: 0, bearing: 0 };
      for (let i = 0; i < 3; i++) map.jumpTo({ center: centre(), ...camera });
      await jumpIdle(map, centre(), camera.zoom);
    }
    /** Whether the picture shows the lot at canvas point `p`: the pixel changes when it is hidden. */
    async function shows(map: MapLibreMap, lot: string, p: { x: number; y: number }) {
      const gl = map.getCanvas().getContext('webgl2')!;
      const dpr = gl.drawingBufferWidth / map.getCanvas().clientWidth;
      const pixel = () =>
        new Promise<string>((r) => {
          map.once('render', () => {
            const px = new Uint8Array(4);
            const row = gl.drawingBufferHeight - 1 - Math.floor(p.y * dpr);
            gl.readPixels(Math.floor(p.x * dpr), row, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
            r(px.join());
          });
          map.triggerRepaint();
        });
      const { sim } = dbg().lots!;
      const whole = await pixel();
      sim.set(lot, { view: 'hidden' });
      const without = await pixel();
      sim.reset(lot);
      return whole !== without;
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
      expect(await shows(map, P, REST), 'the building is drawn under the mouse').toBe(true);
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

    it('ground that rises under a resting mouse is picked again', async () => {
      const { fire, map } = await readyOverPart();
      const plateau = (heightM: number) =>
        terrainSourceOf(hillGrid(() => heightM, { at: AT, spanM: 400 }));
      map.jumpTo({ center: AT, zoom: 17, pitch: 60, bearing: 0 });
      await converged(map);
      const roof = map.project(AT);
      fire('pointermove', 'mouse', roof);
      await expect.poll(() => tooltip()?.textContent ?? '').toContain(`Parcel ${P}`);
      // a hill's worth of ground over the building, as a late terrain tile brings
      map.addSource('plateau', plateau(300));
      map.setTerrain({ source: 'plateau', exaggeration: 1 });
      // the pick waits for the idle after the tiles, which a busy machine brings seconds later
      await new Promise<void>((r) => map.once('idle', () => r()));
      expect(map.getCenterElevation()).toBeCloseTo(300, 0);
      await expect.poll(tooltip).toBeNull();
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
    expect(layerIds(map).filter(cellLayerId)).toEqual([]);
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
