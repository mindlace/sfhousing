// The e2e debug hook's synthetic limits take the theme SimMap resolved (its `theme` prop, else the
// system theme), which SimMap hands the hook as `theme`; /sim sets no prop, so a dark system gives
// the dark tokens.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Layer } from '@deck.gl/core';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { installDebug } from './debug';
import { timelineSmall } from './fixtures/timeline-small';
import { createMapGround, type MapGround } from './ground/map-ground';
import { hillGrid } from './test/hill-grid';
import type { Theme } from './types';
import type { ParcelId } from '$lib/data/parcel';
import type { MeshLotsLayer } from './mesh/layer';
import type { TimelineController } from './timeline-controller';
import { createLotRuntime, type LotRuntime } from './mesh/lot-control';
import twoBoxesUrl from './mesh/fixtures/two-boxes.glb?url';

const lot = (id: string) => id as ParcelId;

describe('installDebug loadSyntheticLimits', () => {
  afterEach(() => vi.unstubAllEnvs());

  for (const theme of ['light', 'dark'] as Theme[]) {
    it(`draws sim-height-limits in the resolved theme (${theme})`, async () => {
      vi.stubEnv('VITE_E2E', '1');
      const setOverlayLayers = vi.fn<(l: Layer[]) => void>();
      const ground = createMapGround(null);
      const uninstall = installDebug(
        () => ({
          map: null,
          controller: null,
          timeline: null,
          runtime: null,
          mesh: null,
          pendingGenerated: 0,
          theme,
          ground
        }),
        {
          applyTimeline: vi.fn(),
          setTime: vi.fn(),
          setTimelineLookups: vi.fn(),
          setHalos: vi.fn(),
          setBarMode: vi.fn(),
          pulseBuilt: vi.fn(),
          setLotLooks: vi.fn(),
          setOverlayLayers
        },
        () => null
      );
      try {
        const counts = await window.__sfhMap!.loadSyntheticLimits(1);
        expect(counts.rimPaths).toBeGreaterThan(10_000);
        const layer = setOverlayLayers.mock.calls[0][0][0] as Layer<{
          theme: Theme;
          ground: MapGround;
        }>;
        expect(layer.id).toBe('sim-height-limits');
        expect(layer.props.theme).toBe(theme);
        expect(layer.props.ground).toBe(ground);
      } finally {
        uninstall();
      }
    }, 60_000);
  }
});

describe('installDebug timeline handle functions', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('passes each timeline call through to SimMap', () => {
    vi.stubEnv('VITE_E2E', '1');
    const fns = {
      applyTimeline: vi.fn(),
      setTime: vi.fn(),
      setTimelineLookups: vi.fn(),
      setHalos: vi.fn(),
      setBarMode: vi.fn(),
      pulseBuilt: vi.fn(),
      setLotLooks: vi.fn(),
      setOverlayLayers: vi.fn()
    };
    const uninstall = installDebug(
      () => ({
        map: null,
        controller: null,
        timeline: null,
        runtime: null,
        mesh: null,
        pendingGenerated: 0,
        theme: 'light'
      }),
      fns,
      () => null
    );
    try {
      const hook = window.__sfhMap!;
      hook.setTime(21000);
      hook.setHalos({ from: 20742 });
      hook.setHalos(null);
      expect(fns.setTime).toHaveBeenCalledWith(21000);
      expect(fns.setHalos.mock.calls).toEqual([[{ from: 20742 }], [null]]);
      hook.setBarMode('far');
      hook.setBarMode('street');
      expect(fns.setBarMode.mock.calls).toEqual([['far'], ['street']]);
      hook.pulseBuilt({ centre: [-122.42, 37.77], durationMs: 1000 });
      expect(fns.pulseBuilt.mock.calls).toEqual([[{ centre: [-122.42, 37.77], durationMs: 1000 }]]);
      hook.setLotLooks(null);
      expect(fns.setLotLooks.mock.calls).toEqual([[null]]);
      expect(hook.timelineSnapshot()).toBeNull();
    } finally {
      uninstall();
    }
  });
});

describe('installDebug timelinePartAt', () => {
  afterEach(() => vi.unstubAllEnvs());

  it("answers with SimMap's pick at the canvas point", () => {
    vi.stubEnv('VITE_E2E', '1');
    const part = {
      projectId: 'PRJ:1',
      parcelId: '3512011',
      typology: 'midrise',
      stories: 6,
      units: 24,
      existingUnits: 3
    } as const;
    const partAt = vi.fn((x: number) => (x === 10 ? part : null));
    const uninstall = installDebug(
      () => ({
        map: null,
        controller: null,
        timeline: null,
        runtime: null,
        mesh: null,
        pendingGenerated: 0,
        theme: 'light'
      }),
      {
        applyTimeline: vi.fn(),
        setTime: vi.fn(),
        setTimelineLookups: vi.fn(),
        setHalos: vi.fn(),
        setBarMode: vi.fn(),
        pulseBuilt: vi.fn(),
        setLotLooks: vi.fn(),
        setOverlayLayers: vi.fn()
      },
      partAt
    );
    try {
      expect(window.__sfhMap!.timelinePartAt(10, 20)).toEqual(part);
      expect(window.__sfhMap!.timelinePartAt(11, 20)).toBeNull();
      expect(partAt.mock.calls).toEqual([
        [10, 20],
        [11, 20]
      ]);
    } finally {
      uninstall();
    }
  });
});

describe('installDebug models (the dev hook for trying a glb)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const fns = () => ({
    applyTimeline: vi.fn(),
    setTime: vi.fn(),
    setTimelineLookups: vi.fn(),
    setHalos: vi.fn(),
    setBarMode: vi.fn(),
    pulseBuilt: vi.fn(),
    setLotLooks: vi.fn(),
    setOverlayLayers: vi.fn()
  });
  const getWith = (runtime: LotRuntime | null, mesh: MeshLotsLayer | null) => () => ({
    map: null,
    controller: null,
    timeline: null,
    runtime,
    mesh,
    pendingGenerated: 0,
    theme: 'light' as Theme
  });

  it('installs under DEV without VITE_E2E and exposes models', () => {
    vi.stubEnv('VITE_E2E', '');
    const off = installDebug(getWith(createLotRuntime(), null), fns(), () => null);
    try {
      expect(import.meta.env.DEV).toBe(true);
      expect(window.__sfhMap?.models).toBeDefined();
      expect(window.__sfhMap?.lots).not.toBeNull();
    } finally {
      off();
    }
  });

  it('models.assign loads a glb once per URL and assigns it through the city layer', async () => {
    vi.stubEnv('VITE_E2E', '1');
    const bytes = await (await fetch(twoBoxesUrl)).arrayBuffer();
    const fetchSpy = vi
      .spyOn(window, 'fetch')
      .mockImplementation(async () => new Response(bytes.slice(0)));
    const runtime = createLotRuntime();
    const off = installDebug(getWith(runtime, null), fns(), () => null);
    try {
      const models = window.__sfhMap!.models;
      const a = await models.assign(lot('3512014'), '/models/t.glb', { bearingDeg: 30 });
      const b = await models.assign(lot('3512011'), '/models/t.glb');
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(String(fetchSpy.mock.calls[0][0])).toBe(`${location.origin}/models/t.glb`);
      expect(b).toBe(a);
      expect(runtime.control.city.modelOf(lot('3512014'))).toBe(a);
      expect(runtime.control.city.modelOf(lot('3512011'))).toBe(a);
      expect(window.__sfhMap!.lotState(lot('3512014'))).toMatchObject({ view: 'hidden', model: a });
      models.remove(lot('3512014'));
      expect(runtime.control.city.modelOf(lot('3512014'))).toBeNull();
      expect(window.__sfhMap!.lotState(lot('3512014'))).toMatchObject({
        view: 'standing',
        model: null
      });
    } finally {
      off();
    }
  });

  it('models.load refuses another origin', async () => {
    vi.stubEnv('VITE_E2E', '1');
    const fetchSpy = vi.spyOn(window, 'fetch');
    const off = installDebug(getWith(createLotRuntime(), null), fns(), () => null);
    try {
      await expect(window.__sfhMap!.models.load('https://example.com/x.glb')).rejects.toThrow(
        'models: same-origin URLs only'
      );
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      off();
    }
  });

  it('models.load names the URL when the file is missing or not a glb', async () => {
    vi.stubEnv('VITE_E2E', '1');
    vi.spyOn(window, 'fetch').mockImplementation(async (input) =>
      String(input).endsWith('/missing.glb')
        ? new Response('', { status: 404 })
        : new Response(new Uint8Array([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0, 200, 0, 0, 0, 1, 2]))
    );
    const off = installDebug(getWith(createLotRuntime(), null), fns(), () => null);
    try {
      const models = window.__sfhMap!.models;
      await expect(models.load('/missing.glb')).rejects.toThrow(
        `models: ${location.origin}/missing.glb: HTTP 404`
      );
      await expect(models.load('/broken.glb')).rejects.toThrow(
        new RegExp(`^models: ${location.origin}/broken\\.glb: .+`)
      );
    } finally {
      off();
    }
  });

  it('models reject before the map has lot state', async () => {
    vi.stubEnv('VITE_E2E', '1');
    const off = installDebug(getWith(null, null), fns(), () => null);
    try {
      await expect(window.__sfhMap!.models.load('/x.glb')).rejects.toThrow('models: no lot state');
      expect(window.__sfhMap!.lots).toBeNull();
      expect(window.__sfhMap!.meshStats()).toBeNull();
      expect(window.__sfhMap!.renderedLots()).toEqual([]);
    } finally {
      off();
    }
  });

  it('tallies the wanted tiles each drawn frame is without, until asked', async () => {
    vi.stubEnv('VITE_E2E', '1');
    const draws = new Set<() => void>();
    const map = {
      on: (_: string, f: () => void) => draws.add(f),
      off: (_: string, f: () => void) => draws.delete(f)
    };
    const mesh = {
      missingTiles: () => ({ wanted: 2, missing: [{ key: 'a', bare: true }] }),
      emptyTile: (key: string) => key === 'a'
    };
    const get = getWith(null, null);
    const off = installDebug(
      () => ({ ...get(), map, mesh }) as never,
      fns(),
      () => null
    );
    try {
      const hook = window.__sfhMap!;
      expect(hook.meshMissing()).toBeNull();
      await hook.watchMeshMissing();
      for (const draw of draws) draw();
      expect(hook.meshMissing()).toMatchObject({
        frames: 1,
        meanShare: 0.5,
        missed: 1,
        missedEmpty: 1
      });
      expect(draws.size).toBe(0);
      expect(hook.meshMissing()).toBeNull();
    } finally {
      off();
    }
  });

  it('setBridgeModels hands the switch to the mesh layer', () => {
    vi.stubEnv('VITE_E2E', '1');
    const setStructures = vi.fn<(on: boolean) => void>();
    const mesh = { setStructures } as unknown as MeshLotsLayer;
    const off = installDebug(getWith(null, mesh), fns(), () => null);
    try {
      window.__sfhMap!.setBridgeModels(false);
      window.__sfhMap!.setBridgeModels(true);
      expect(setStructures.mock.calls).toEqual([[false], [true]]);
    } finally {
      off();
    }
  });

  it('loadSyntheticModel registers a model of at least the triangles asked for', async () => {
    vi.stubEnv('VITE_E2E', '1');
    const runtime = createLotRuntime();
    const off = installDebug(getWith(runtime, null), fns(), () => null);
    try {
      const id = await window.__sfhMap!.loadSyntheticModel(500);
      expect(id).not.toBeNull();
      expect(runtime.models.mesh(id!)!.indices.length / 3).toBeGreaterThanOrEqual(500);
    } finally {
      off();
    }
  });
});

describe('installDebug lotAt', () => {
  afterEach(() => vi.unstubAllEnvs());

  it("answers with the lot look SimMap's pick finds at the canvas point; null without one", () => {
    vi.stubEnv('VITE_E2E', '1');
    const fns = {
      applyTimeline: vi.fn(),
      setTime: vi.fn(),
      setTimelineLookups: vi.fn(),
      setHalos: vi.fn(),
      setBarMode: vi.fn(),
      pulseBuilt: vi.fn(),
      setLotLooks: vi.fn(),
      setOverlayLayers: vi.fn()
    };
    const get = () =>
      ({
        map: null,
        controller: null,
        timeline: null,
        runtime: null,
        mesh: null,
        pendingGenerated: 0,
        theme: 'light'
      }) as const;
    const lot = { projectId: 'stalled-floors', parcelId: '3512008' };
    const lotAt = vi.fn((x: number) => (x === 10 ? lot : null));
    let uninstall = installDebug(get, fns, () => null, lotAt);
    try {
      expect(window.__sfhMap!.lotAt(10, 20)).toEqual(lot);
      expect(window.__sfhMap!.lotAt(11, 20)).toBeNull();
      expect(lotAt.mock.calls).toEqual([
        [10, 20],
        [11, 20]
      ]);
    } finally {
      uninstall();
    }
    uninstall = installDebug(get, fns, () => null);
    try {
      expect(window.__sfhMap!.lotAt(10, 20)).toBeNull();
    } finally {
      uninstall();
    }
  });
});

describe('installDebug sim buildings (plan Task 9)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const fns = () => ({
    applyTimeline: vi.fn(),
    setTime: vi.fn(),
    setTimelineLookups: vi.fn(),
    setHalos: vi.fn(),
    setBarMode: vi.fn(),
    pulseBuilt: vi.fn(),
    setLotLooks: vi.fn(),
    setOverlayLayers: vi.fn()
  });
  const getWith =
    (runtime: LotRuntime | null, timeline: unknown = null, mesh: unknown = null) =>
    () => ({
      map: null,
      controller: null,
      timeline: timeline as TimelineController | null,
      runtime,
      mesh: mesh as MeshLotsLayer | null,
      pendingGenerated: 0,
      theme: 'light' as Theme
    });

  it("simStats reads SimBuildings' counts; null before the lot state exists", () => {
    vi.stubEnv('VITE_E2E', '1');
    const runtime = createLotRuntime();
    let off = installDebug(getWith(runtime), fns(), () => null);
    try {
      expect(window.__sfhMap!.simStats()).toEqual(runtime.simBuildings.stats());
      expect(window.__sfhMap!.simStats()).toMatchObject({ cells: 0, pending: 0 });
    } finally {
      off();
    }
    off = installDebug(getWith(null), fns(), () => null);
    try {
      expect(window.__sfhMap!.simStats()).toBeNull();
    } finally {
      off();
    }
  });

  it('lotState and renderedLots read the lot day on the sim clock', () => {
    vi.stubEnv('VITE_E2E', '1');
    const runtime = createLotRuntime();
    const id = lot('3512014');
    runtime.simBuildings.setHides({ replace: [{ parcelId: id, day: 100, until: 200 }] });
    const clock = { day: 50, theme: 'light' as Theme, pulse: null };
    runtime.simBuildings.setClock(clock);
    const mesh = {
      renderedBoxes: () => [{ parcelId: id, heightM: 10, baseM: 0, view: 'standing' as const }]
    };
    const off = installDebug(getWith(runtime, null, mesh), fns(), () => null);
    try {
      const hook = window.__sfhMap!;
      expect(hook.lotState(id)).toMatchObject({ view: 'standing', modelHidden: false });
      clock.day = 150;
      expect(hook.lotState(id)).toMatchObject({ view: 'cleared', modelHidden: true });
      expect(hook.renderedLots().map((b) => b.view)).toEqual(['cleared']);
      clock.day = 200;
      expect(hook.lotState(id)?.view).toBe('standing');
      // The sim layer's own view wins over the lot days.
      clock.day = 150;
      runtime.control.sim.set(id, { view: 'hidden' });
      expect(hook.lotState(id)).toMatchObject({ view: 'hidden', simView: true });
    } finally {
      off();
    }
  });

  it('models.assignProject and models.setConstruction load a URL once and hand it to SimBuildings', async () => {
    vi.stubEnv('VITE_E2E', '1');
    const bytes = await (await fetch(twoBoxesUrl)).arrayBuffer();
    const fetchSpy = vi
      .spyOn(window, 'fetch')
      .mockImplementation(async () => new Response(bytes.slice(0)));
    const runtime = createLotRuntime();
    const assign = vi.spyOn(runtime.simBuildings, 'assignProjectModel');
    const construction = vi.spyOn(runtime.simBuildings, 'setConstructionModel');
    const off = installDebug(getWith(runtime), fns(), () => null);
    try {
      const models = window.__sfhMap!.models;
      const a = await models.assignProject('PRJ:1', '/models/t.glb', { bearingDeg: 30 });
      expect(assign).toHaveBeenCalledWith('PRJ:1', a, { bearingDeg: 30 });
      expect(runtime.models.mesh(a)).toBeDefined();
      const b = await models.setConstruction('/models/t.glb');
      expect(b).toBe(a);
      expect(construction).toHaveBeenLastCalledWith(a);
      expect(await models.setConstruction(null)).toBeNull();
      expect(construction).toHaveBeenLastCalledWith(null);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      off();
    }
  });
});

describe('installDebug on the ground (what stands where, and what a press finds)', () => {
  afterEach(() => vi.unstubAllEnvs());

  const fns = () => ({
    applyTimeline: vi.fn(),
    setTime: vi.fn(),
    setTimelineLookups: vi.fn(),
    setHalos: vi.fn(),
    setBarMode: vi.fn(),
    pulseBuilt: vi.fn(),
    setLotLooks: vi.fn(),
    setOverlayLayers: vi.fn()
  });
  const cell = timelineSmall.cells[0];
  const getWith =
    (runtime: LotRuntime | null, map: unknown = null) =>
    () => ({
      map: map as MapLibreMap | null,
      controller: null,
      timeline: null,
      runtime,
      mesh: null,
      pendingGenerated: 0,
      theme: 'light' as Theme
    });

  it("drawnGround asks the map for the drawn terrain's height at each point; null with none", () => {
    vi.stubEnv('VITE_E2E', '1');
    const queryTerrainElevation = vi.fn(([lng]: [number, number]) => (lng < -122.4 ? 12.5 : null));
    let off = installDebug(getWith(null, { queryTerrainElevation }), fns(), () => null);
    try {
      const points: [number, number][] = [
        [-122.41, 37.77],
        [-122.39, 37.78]
      ];
      expect(window.__sfhMap!.drawnGround(points)).toEqual([12.5, null]);
      expect(queryTerrainElevation.mock.calls).toEqual([[points[0]], [points[1]]]);
    } finally {
      off();
    }
    off = installDebug(getWith(null), fns(), () => null);
    try {
      expect(window.__sfhMap!.drawnGround([[-122.41, 37.77]])).toEqual([null]);
    } finally {
      off();
    }
  });

  it('simStands gives each solid part of the revision on show: its project, level, foot, top and ring', () => {
    vi.stubEnv('VITE_E2E', '1');
    const ground = createMapGround({ terrain: 't', ground: 'g' });
    const { positions } = cell;
    const at: [number, number] = [positions[0], positions[1]];
    ground.arrive(hillGrid((east, north) => 60 + east / 5 + north / 8, { at }));
    const runtime = createLotRuntime({ ground });
    const { simBuildings } = runtime;
    simBuildings.setTimelineCell(cell, null);
    const day = cell.partWindow[0];
    simBuildings.setClock({ day, theme: 'light', pulse: null });
    const stands = simBuildings.standsOf(cell)!;
    const shown = [...cell.partTopM.keys()].filter(
      (k) =>
        cell.partWindow[2 * k] <= day &&
        day < cell.partWindow[2 * k + 1] &&
        Number.isFinite(stands[2 * k + 1])
    );
    const off = installDebug(getWith(runtime), fns(), () => null);
    try {
      const got = window.__sfhMap!.simStands();
      expect(shown.length).toBeGreaterThan(0);
      expect(shown.length).toBeLessThan(cell.partCount);
      expect(got).toHaveLength(shown.length);
      const k = shown[0];
      expect(got[0]).toEqual({
        projectId: cell.slotProjectIds[cell.partSlot[k]],
        baseM: stands[2 * k],
        footM: stands[2 * k + 1],
        topM: cell.partTopM[k],
        ring: Array.from({ length: cell.startIndices[k + 1] - cell.startIndices[k] }, (_, i) => [
          cell.positions[2 * (cell.startIndices[k] + i)],
          cell.positions[2 * (cell.startIndices[k] + i) + 1]
        ])
      });
    } finally {
      off();
    }
  });

  it('simStands is empty on a flat map and before the lot state exists', () => {
    vi.stubEnv('VITE_E2E', '1');
    for (const runtime of [createLotRuntime(), null]) {
      runtime?.simBuildings.setTimelineCell(cell, null);
      const off = installDebug(getWith(runtime), fns(), () => null);
      try {
        expect(window.__sfhMap!.simStands()).toEqual([]);
      } finally {
        off();
      }
    }
  });

  it("pickAt answers with what SimMap's pick finds at the canvas point", () => {
    vi.stubEnv('VITE_E2E', '1');
    const found = { kind: 'existing', parcelId: '3512011' };
    const pickAt = vi.fn((x: number) => (x === 10 ? found : null));
    let off = installDebug(getWith(null), fns(), () => null, undefined, pickAt);
    try {
      expect(window.__sfhMap!.pickAt(10, 20)).toEqual(found);
      expect(window.__sfhMap!.pickAt(11, 20)).toBeNull();
      expect(pickAt.mock.calls).toEqual([
        [10, 20],
        [11, 20]
      ]);
    } finally {
      off();
    }
    off = installDebug(getWith(null), fns(), () => null);
    try {
      expect(window.__sfhMap!.pickAt(10, 20)).toBeNull();
    } finally {
      off();
    }
  });
});
