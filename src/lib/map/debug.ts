// e2e and dev debug hook (spec §6). Compiled in under `npm run dev` and when VITE_E2E === '1';
// otherwise the body is a constant-false branch that Vite dead-code-eliminates.
import type { Map as MapLibreMap } from 'maplibre-gl';
import type { ControllerSnapshot, GeneratedController } from './generated-controller';
import type { TimelineController, TimelinePartLookup } from './timeline-controller';
import type { MapGround } from './ground/map-ground';
import type { TimelineLookups, TimelineSnapshot } from './timelapse/types';
import type {
  BarMode,
  GeneratedUpdate,
  LotLooks,
  SimMapHandle,
  Theme,
  TimedPackedCell,
  TimelineUpdate
} from './types';
import {
  SIM_UPLOAD_BYTES_PER_FRAME,
  type MeshLotsLayer,
  type MeshStats,
  type RenderedBox
} from './mesh/layer';
import type { SimStats } from './mesh/sim-buildings';
import type {
  ComposedLotState,
  LotControl,
  LotRuntime,
  ModelId,
  ModelMesh,
  ModelPlacement
} from './mesh/lot-control';
import type { ParcelId } from '$lib/data/parcel';
import type { Day } from '$lib/timelapse/time';
import { loadGlb } from './mesh/glb';
import { packCell } from './pack';
import type { ParcelRecord } from '$lib/data/parcel';
import type { MissingReport } from './mesh/test/missing-tally';
import type { HideFeed } from './test/synthetic-history';

/** SimMap's timeline handle functions: the hook calls them, so the lazy path runs as in FZP. */
export type TimelineHandleFns = Pick<
  SimMapHandle,
  | 'applyTimeline'
  | 'setTime'
  | 'setTimelineLookups'
  | 'setHalos'
  | 'setBarMode'
  | 'pulseBuilt'
  | 'setLotLooks'
  | 'setOverlayLayers'
>;

/** The dev hook for trying a model on a lot (docs/dev/mesh-lots.md). */
export interface SfhMapModels {
  /** Fetches a same-origin glb, reads it and registers it; each call registers afresh. */
  load(url: string): Promise<ModelId>;
  /** Draws the URL's model on the lot through the city layer; a URL is loaded once. */
  assign(id: ParcelId, url: string, placement?: ModelPlacement): Promise<ModelId>;
  /** The city layer's `removeModel`: the lot's box stands again. */
  remove(id: ParcelId): void;
}

/** The dev hook's stage models on the simulated buildings (SimBuildings). */
export interface SfhSimModels {
  /** Draws the URL's model in place of the timeline project's massing; it picks as the project. */
  assignProject(projectId: string, url: string, placement?: ModelPlacement): Promise<ModelId>;
  /** The URL's model on every constructing row while it constructs; null takes it off. */
  setConstruction(url: string | null): Promise<ModelId | null>;
}

export interface SfhMapDebug {
  readonly map: MapLibreMap | null;
  /** The page's lot state; null before the map's style has loaded. */
  readonly lots: LotControl | null;
  /**
   * The lot's composed state (what its texel holds), with its lot day at the playhead: `view`
   * 'cleared' and `modelHidden` when the lot days hide it on the clock's day and the sim layer set
   * no view (as the shader composes it); null before the map's style has loaded.
   */
  lotState(id: ParcelId): ComposedLotState | null;
  /** Every box of every lot with a parcel in the mesh tiles drawn last frame, each lot once; its
   * `view` as `lotState` gives it. */
  renderedLots(): RenderedBox[];
  meshStats(): MeshStats | null;
  /** `SIM_UPLOAD_BYTES_PER_FRAME`, for the bench lines that depend on it. */
  readonly simUploadBytesPerFrame: number;
  /** SimBuildings' counts; null before the map's style has loaded. */
  simStats(): SimStats | null;
  /** The paint preview: its opacity and whether its mesh is drawn; null before the style loads. */
  simPreview(): { opacity: number; drawn: boolean } | null;
  /** Drops every mesh tile and refetches the view. */
  reloadBuildings(): void;
  /** Parity measurement only (fog is on by default). */
  setMeshFog(on: boolean): void;
  /** bench:map only: fetches tiles ahead of the view (as it does by default) or not. */
  setMeshAhead(on: boolean): void;
  /**
   * Parity measurement only: draws house fronts (as it does by default), or the zoom 14 tiles'
   * plain shapes at every closer zoom.
   */
  setMeshFronts(on: boolean): void;
  /** bench:map only: draws the bridges' made models (as it does by default) or not. */
  setBridgeModels(on: boolean): void;
  /**
   * bench:map only: tallies the wanted tiles each frame is without from now on; `meshMissing` gives
   * the report and ends it.
   */
  watchMeshMissing(): Promise<void>;
  meshMissing(): MissingReport | null;
  /** bench:map only: registers `syntheticModel(triangles)`; null before the lot state exists. */
  loadSyntheticModel(triangles: number): Promise<ModelId | null>;
  readonly models: SfhMapModels & SfhSimModels;
  snapshot(): ControllerSnapshot | null;
  readonly hiddenSize: number;
  /** Parcel ids the controller currently hides (its `hidden` mirror), sorted. */
  hiddenIds(): string[];
  /** One entry per parcel with a generated building in the controller's cells, by id. */
  generatedParcels(): { parcelId: string; typology: string; units: number }[];
  /** Passthrough to the controller's `apply` (bypasses the worker host). No-op before ready. */
  applyGenerated(u: GeneratedUpdate): void;
  /**
   * bench:map only (docs/dev/map-perf.md): applies `makeSyntheticCity(seed, n, 1500, complexity)` as one settled
   * revision-0 snapshot covering the whole SF bbox. Resolves to the parcel and cell counts.
   */
  loadCompositionDistrict(
    seed: number,
    stories: number
  ): Promise<{ parcels: number; cells: number }>;
  loadSyntheticCity(
    seed?: number,
    n?: number,
    complexity?: 'representative' | 'worst'
  ): Promise<{ parcels: number; cells: number }>;
  /**
   * bench:map and timeline-perf only (docs/dev/map-perf.md): sets `SYNTHETIC_LOOKUPS`, then
   * applies `makeSyntheticTimeline(seed, n, 1500, city)` (revision 0, with one city marker per
   * project unless `city` is false) through SimMap's `applyTimeline`. Resolves to the project and
   * cell counts.
   */
  loadSyntheticTimeline(
    seed: number,
    n: number,
    city?: boolean
  ): Promise<{ projects: number; cells: number }>;
  /**
   * bench:map only (the run swap case): makes `makeSyntheticTimeline(seed, n, 1500, false)` as a
   * revision 0 with `swap: true` and `complete: true` (the whole run in one update) and resolves
   * to the function that applies it through SimMap's `applyTimeline` and returns the call's own
   * main-thread time in ms. The lookups are the ones `loadSyntheticTimeline` set.
   */
  prepareSyntheticSwap(seed: number, n: number): Promise<() => number>;
  /**
   * bench:map only (docs/dev/map-perf.md "Height limits case"): builds `makeSyntheticLimits(seed)`
   * (the whole-city contours and a downtown 3 km lid, on the main thread) and sets
   * `[heightLimitsLayer(…)]` in plain mode, in the map's theme, through SimMap's
   * `setOverlayLayers`. Resolves to the face, rim path and chain counts.
   */
  loadSyntheticLimits(seed?: number): Promise<{ faces: number; rimPaths: number; chains: number }>;
  /**
   * bench:map only (docs/dev/map-perf.md "History scale cases"): sets bar mode 'off', then applies
   * `makeSyntheticHistory(seed, cellM)`'s update (cells of `cellM` metres, `HISTORY_CELL_M` by
   * default) through SimMap's `applyTimeline` and its looks through `setLotLooks` in the same
   * task, as the history page does. With `dataset`, the lots are that version's own: every chunk
   * of `/data/<dataset>/manifest.json` is fetched and decoded, and the slots, looks and hides go
   * on its lots with a surveyed building. Resolves to its counts: slots, cells, parts and their
   * vertices, hide entries, look records, the tape's and the unbuilt outline's dashes and every
   * look vertex (`lookGeometryCounts`), the edges a 60 Hz frame crosses at 3 years/s
   * (`edgesPerFrame`), and the ruler's days. `hides` picks the hide feed: the record's mix times
   * 1.5 (`'record'`, the default and the gate), the 12,000-entry stress feed, or none.
   */
  loadSyntheticHistory(
    seed: number,
    cellM?: number,
    dataset?: string,
    hides?: HideFeed
  ): Promise<SyntheticHistoryCounts>;
  /**
   * bench:map only: `loadSyntheticHistory` in two steps, so a bench times the install alone. Makes
   * the history (fetching the dataset's chunks with `dataset`) and resolves to the function that
   * installs it as `loadSyntheticHistory` does, returning its counts and `applyMs`, the install
   * call's own main-thread time (bar mode, `applyTimeline` and `setLotLooks`).
   */
  prepareSyntheticHistory(
    seed: number,
    cellM?: number,
    dataset?: string,
    hides?: HideFeed
  ): Promise<() => SyntheticHistoryCounts & { applyMs: number }>;
  /**
   * The loaded synthetic history's hide edges (entry days and ends) after `from` and up to `to`,
   * either way round; 0 before `loadSyntheticHistory`. The bench counts each frame's crossings.
   */
  syntheticHistoryEdges(from: Day, to: Day): number;
  /**
   * What the loaded synthetic history shows on `day` in the map's view (`historyShownAt` with the
   * map's bounds: buildings and look records in time, no zoom gate; hidden lots citywide) and
   * `hiddenDrawn`, the lots hidden on `day` that the mesh layer's drawn tiles carry, with the lot's
   * centre in the view; null before `loadSyntheticHistory`.
   */
  syntheticHistoryShown(day: Day): {
    buildings: number;
    looks: number;
    hiddenLots: number;
    hiddenDrawn: number;
  } | null;
  /** SimMap's `applyTimeline` (enters timeline mode; queues until the map is ready). */
  applyTimeline(u: TimelineUpdate): void;
  /** SimMap's `setTime`. */
  setTime(day: Day): void;
  /** SimMap's `setTimelineLookups`. */
  setTimelineLookups(l: TimelineLookups): void;
  /** SimMap's `setHalos` (bench:map's "playback + halos" case). */
  setHalos(o: { from: Day } | null): void;
  /** SimMap's `setBarMode` (bench:map's "citywide playback" case; screenshots of far bars). */
  setBarMode(mode: BarMode): void;
  /** SimMap's `pulseBuilt` (bench:map's "playback + pulse" case; screenshots of the pulse). */
  pulseBuilt(o: { centre: [number, number]; durationMs: number }): void;
  /** SimMap's `setLotLooks` (bench:map's lot looks case; the history page's e2e). */
  setLotLooks(l: LotLooks | null): void;
  /** The TimelineController's snapshot; null outside timeline mode or while its module loads. */
  timelineSnapshot(): TimelineSnapshot | null;
  /**
   * The snapshot's `pending` alone, cheap enough for each frame of a bench (the controller's queued
   * steps plus SimBuildings' ops); null as `timelineSnapshot`.
   */
  timelinePending(): number | null;
  /**
   * The timeline part a tap or click at canvas point (`x`, `y`) would pick now, through the same
   * pick as the pointer handlers; null for anything else (no part drawn there yet, a transit stop,
   * an existing building). e2e gates a tap on it: a miss is not idempotent on /sim (it selects the
   * lot's plan, whose sheet on a phone covers the map).
   */
  timelinePartAt(x: number, y: number): TimelinePartLookup | null;
  /**
   * The lot look (the history page's) a tap or click at canvas point (`x`, `y`) would pick now,
   * through the same pick as the pointer handlers: its record's project and lot; null for anything
   * else.
   */
  lotAt(x: number, y: number): { projectId: string; parcelId: string } | null;
  /** What a tap or click at canvas point (`x`, `y`) would pick now, whatever it is; null for nothing. */
  pickAt(x: number, y: number): PickedAt | null;
  /** The drawn terrain's height at each point, metres (`queryTerrainElevation`); null on a flat map. */
  drawnGround(points: [number, number][]): (number | null)[];
  /**
   * Every solid part of the simulated, generated and previewed buildings whose revision is current
   * on the playhead's day, finished or not; none on a flat map.
   */
  simStands(): SimStand[];
  /** Generated updates SimMap holds for a GeneratedController that does not exist yet. */
  readonly pendingGenerated: number;
}

/** What a press found: `kind` is SimMap's own (a tooltip's, 'timeline' or 'lot'). */
export interface PickedAt {
  kind: string;
  parcelId: string | null;
  projectId?: string;
}

/** A part as it stands: `topM` is above `baseM`; a generated building's project is its parcel. */
export interface SimStand {
  projectId: string;
  baseM: number;
  footM: number;
  topM: number;
  ring: [number, number][];
}

export interface SyntheticHistoryCounts {
  slots: number;
  cells: number;
  parts: number;
  partVertices: number;
  hides: number;
  looks: number;
  tapeDashes: number;
  unbuiltDashes: number;
  lookVertices: number;
  /** Hide edges on the ruler, and a 60 Hz frame's at 3 years/s (mean, p95, max). */
  edges: number;
  edgesMean: number;
  edgesP95: number;
  edgesMax: number;
  from: Day;
  to: Day;
}

declare global {
  interface Window {
    __sfhMap?: SfhMapDebug;
  }
}

export function installDebug(
  get: () => {
    map: MapLibreMap | null;
    controller: GeneratedController | null;
    timeline: TimelineController | null;
    runtime: LotRuntime | null;
    mesh: MeshLotsLayer | null;
    pendingGenerated: number;
    theme: Theme;
    /** The map's; none is flat. */
    ground?: MapGround | null;
  },
  timeline: TimelineHandleFns,
  partAt: (x: number, y: number) => TimelinePartLookup | null,
  lotAt: (x: number, y: number) => { projectId: string; parcelId: string } | null = () => null,
  pickAt: (x: number, y: number) => PickedAt | null = () => null
): () => void {
  if (!import.meta.env.DEV && import.meta.env.VITE_E2E !== '1') return () => {};
  /** The synthetic history `loadSyntheticHistory` applied, and its `historyShownAt`. */
  let history: {
    data: { update: TimelineUpdate; looks: LotLooks };
    shownAt: typeof import('./test/synthetic-history').historyShownAt;
    hiddenAt: typeof import('./test/synthetic-history').hiddenLotsAt;
    edgeDays: Float64Array;
  } | null = null;
  let endWatch: (() => MissingReport) | null = null;
  const hook: SfhMapDebug = {
    get map() {
      return get().map;
    },
    get lots() {
      return get().runtime?.control ?? null;
    },
    lotState: (id) => {
      const runtime = get().runtime;
      return runtime ? withLotDay(runtime, id) : null;
    },
    renderedLots: () => {
      const runtime = get().runtime;
      const boxes = get().mesh?.renderedBoxes() ?? [];
      if (!runtime) return boxes;
      const views = new Map<string, ComposedLotState['view']>();
      return boxes.map((b) => {
        let view = views.get(b.parcelId);
        if (view === undefined)
          views.set(b.parcelId, (view = withLotDay(runtime, b.parcelId).view));
        return view === b.view ? b : { ...b, view };
      });
    },
    meshStats: () => get().mesh?.stats() ?? null,
    simUploadBytesPerFrame: SIM_UPLOAD_BYTES_PER_FRAME,
    simStats: () => get().runtime?.simBuildings.stats() ?? null,
    simPreview: () => {
      const sim = get().runtime?.simBuildings;
      if (!sim) return null;
      return {
        opacity: sim.previewOpacity,
        drawn: [...sim.cells()].some((c) => c.kind === 'preview')
      };
    },
    reloadBuildings: () => get().mesh?.reload(),
    setMeshFog: (on) => get().mesh?.setFog(on),
    setMeshAhead: (on) => get().mesh?.setAhead(on),
    setMeshFronts: (on) => get().mesh?.setFronts(on),
    setBridgeModels: (on) => get().mesh?.setStructures(on),
    watchMeshMissing: async () => {
      const { MissingTally } = await import('./mesh/test/missing-tally');
      const { map, mesh } = get();
      endWatch?.();
      if (!map || !mesh) return;
      const tally = new MissingTally();
      const onRender = () => tally.frame(mesh.missingTiles(), performance.now());
      map.on('render', onRender);
      endWatch = () => {
        map.off('render', onRender);
        endWatch = null;
        return tally.report((key) => mesh.emptyTile(key));
      };
    },
    meshMissing: () => endWatch?.() ?? null,
    loadSyntheticModel: async (triangles) => {
      const { syntheticModel } = await import('./mesh/test/synthetic-model');
      return get().runtime?.control.registerModel(syntheticModel(triangles)) ?? null;
    },
    models: modelHook(() => get().runtime),
    applyTimeline: (u) => timeline.applyTimeline(u),
    setTime: (day) => timeline.setTime(day),
    setTimelineLookups: (l) => timeline.setTimelineLookups(l),
    setHalos: (o) => timeline.setHalos(o),
    setBarMode: (mode) => timeline.setBarMode(mode),
    pulseBuilt: (o) => timeline.pulseBuilt(o),
    setLotLooks: (l) => timeline.setLotLooks(l),
    timelineSnapshot: () => get().timeline?.debugSnapshot() ?? null,
    timelinePending: () => get().timeline?.pending ?? null,
    timelinePartAt: (x, y) => partAt(x, y),
    lotAt: (x, y) => lotAt(x, y),
    pickAt: (x, y) => pickAt(x, y),
    drawnGround: (points) => {
      const { map } = get();
      return points.map((p) => map?.queryTerrainElevation(p) ?? null);
    },
    simStands: () => simStandsOf(get().runtime),
    get pendingGenerated() {
      return get().pendingGenerated;
    },
    snapshot: () => get().controller?.debugSnapshot() ?? null,
    get hiddenSize() {
      return get().controller?.hidden.size ?? 0;
    },
    hiddenIds: () => [...(get().controller?.hidden ?? [])].sort(),
    generatedParcels: () =>
      (get().controller?.parcels() ?? [])
        .map(({ parcelId, typology, units }) => ({ parcelId, typology, units }))
        .sort((a, b) => (a.parcelId < b.parcelId ? -1 : 1)),
    applyGenerated: (u) => get().controller?.apply(u),
    loadCompositionDistrict: async (seed, stories) => {
      const { compositionDistrict } = await import('./fixtures/composition-district');
      const { toLngLat } = await import('../generator/geo');
      const district = compositionDistrict(seed, stories);
      const pack = packCell(
        'composition-district',
        district.buildings.map((building) => ({ building, existingUnits: 0 }))
      );
      get().controller?.apply({
        revision: 0,
        cells: [{ settled: pack, rising: null }],
        removedCells: [],
        hide: { add: [], remove: [] }
      });
      const map = get().map;
      if (map) {
        if (map.getLayer('composition-boundaries')) map.removeLayer('composition-boundaries');
        if (map.getSource('composition-boundaries')) map.removeSource('composition-boundaries');
        map.addSource('composition-boundaries', {
          type: 'geojson',
          data: {
            type: 'FeatureCollection',
            features: district.parcels.map((p) => ({
              type: 'Feature',
              properties: { id: p.id },
              geometry: {
                type: 'Polygon',
                coordinates: p.polygon.map((r) => {
                  const ll = toLngLat(r, p.labelPoint);
                  return [...ll, ll[0]];
                })
              }
            }))
          }
        });
        map.addLayer({
          id: 'composition-boundaries',
          type: 'line',
          source: 'composition-boundaries',
          paint: { 'line-color': '#858099', 'line-width': 1 }
        });
      }
      return { parcels: district.buildings.length, cells: 1 };
    },
    loadSyntheticCity: async (seed = 1, n = 150_000, complexity = 'representative') => {
      const { makeSyntheticCity } = await import('./test/synthetic-city');
      const updates = makeSyntheticCity(seed, n, 1500, complexity);
      const cells = updates.flatMap((u) =>
        u.cells.map((c) => ({ settled: c.rising ?? c.settled, rising: null }))
      );
      const add = updates.flatMap((u) => u.hide.add);
      get().controller?.apply({ revision: 0, cells, removedCells: [], hide: { add, remove: [] } });
      return { parcels: add.length, cells: cells.length };
    },
    loadSyntheticTimeline: async (seed, n, city = true) => {
      const { makeSyntheticTimeline, SYNTHETIC_LOOKUPS } =
        await import('./test/synthetic-timeline');
      const u = makeSyntheticTimeline(seed, n, 1500, city);
      timeline.setTimelineLookups(SYNTHETIC_LOOKUPS);
      timeline.applyTimeline(u);
      const projects = u.cells.reduce((a, c) => a + c.slotProjectIds.length, 0);
      return { projects, cells: u.cells.length };
    },
    prepareSyntheticSwap: async (seed, n) => {
      const { makeSyntheticTimeline } = await import('./test/synthetic-timeline');
      const u: TimelineUpdate = {
        ...makeSyntheticTimeline(seed, n, 1500, false),
        swap: true,
        complete: true
      };
      return () => {
        const t0 = performance.now();
        timeline.applyTimeline(u);
        return performance.now() - t0;
      };
    },
    loadSyntheticHistory: async (seed, cellM, dataset, hides) =>
      (await hook.prepareSyntheticHistory(seed, cellM, dataset, hides))(),
    prepareSyntheticHistory: async (seed, cellM, dataset, hides = 'record') => {
      const {
        makeSyntheticHistory,
        historyShownAt,
        hiddenLotsAt,
        lookGeometryCounts,
        edgesPerFrame,
        hideEdgeDays
      } = await import('./test/synthetic-history');
      let parcels: ParcelRecord[] | undefined;
      if (dataset) {
        const { decodeParcelChunk } = await import('../data/parcel-chunk');
        const manifest = (await (await fetch(`/data/${dataset}/manifest.json`)).json()) as {
          chunks: { url: string }[];
        };
        const chunks = await Promise.all(
          manifest.chunks.map(async (c) => decodeParcelChunk(await (await fetch(c.url)).json()))
        );
        parcels = chunks.flat();
      }
      const h = makeSyntheticHistory(seed, cellM, parcels, hides);
      const cells = h.update.cells;
      const perFrame = edgesPerFrame(h.update.demolish);
      const geometry = lookGeometryCounts(h.looks);
      const edgeDays = hideEdgeDays(h.update);
      return () => {
        const t0 = performance.now();
        timeline.setBarMode('off');
        timeline.applyTimeline(h.update);
        timeline.setLotLooks(h.looks);
        const applyMs = performance.now() - t0;
        history = { data: h, shownAt: historyShownAt, hiddenAt: hiddenLotsAt, edgeDays };
        return {
          applyMs,
          slots: cells.reduce((a, c) => a + c.slotProjectIds.length, 0),
          cells: cells.length,
          parts: cells.reduce((a, c) => a + c.partCount, 0),
          partVertices: cells.reduce((a, c) => a + c.positions.length / 2, 0),
          hides: h.update.demolish.length,
          looks: h.looks.kind.length,
          tapeDashes: geometry.tapeDashes,
          unbuiltDashes: geometry.unbuiltDashes,
          lookVertices: geometry.vertices,
          edges: perFrame.edges,
          edgesMean: perFrame.mean,
          edgesP95: perFrame.p95,
          edgesMax: perFrame.max,
          from: h.from,
          to: h.to
        };
      };
    },
    syntheticHistoryEdges: (from, to) => {
      if (!history) return 0;
      const days = history.edgeDays;
      // The first index whose day is above `x`.
      const above = (x: number) => {
        let lo = 0;
        let hi = days.length;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (days[mid] <= x) lo = mid + 1;
          else hi = mid;
        }
        return lo;
      };
      return above(Math.max(from, to)) - above(Math.min(from, to));
    },
    syntheticHistoryShown: (day) => {
      if (!history) return null;
      const map = get().map;
      const b = map?.getBounds();
      const bounds = b
        ? ([b.getWest(), b.getSouth(), b.getEast(), b.getNorth()] as const)
        : undefined;
      const hidden = history.hiddenAt(history.data.update, day);
      const drawn = new Set<string>();
      const runtime = get().runtime;
      for (const box of get().mesh?.renderedBoxes() ?? []) {
        const id = box.parcelId;
        if (!hidden.has(id) || drawn.has(id)) continue;
        const c = runtime?.centreOf(id);
        if (
          c &&
          bounds &&
          c[0] >= bounds[0] &&
          c[0] <= bounds[2] &&
          c[1] >= bounds[1] &&
          c[1] <= bounds[3]
        )
          drawn.add(id);
      }
      return {
        ...history.shownAt(history.data, day, bounds ? [...bounds] : undefined),
        hiddenDrawn: drawn.size
      };
    },
    loadSyntheticLimits: async (seed = 1) => {
      const [{ heightLimitsLayer }, { makeSyntheticLimits }] = await Promise.all([
        import('./height/limits-layer'),
        import('./test/synthetic-limits')
      ]);
      const { city, lids } = makeSyntheticLimits(seed);
      const { theme, ground = null } = get();
      timeline.setOverlayLayers([
        heightLimitsLayer({ city, lids, mode: { kind: 'plain' }, theme, ground })
      ]);
      return {
        faces: lids.faces.length,
        rimPaths: lids.rims.starts.length - 1,
        chains: city.chains.starts.length - 1
      };
    }
  };
  window.__sfhMap = hook;
  return () => {
    if (window.__sfhMap === hook) delete window.__sfhMap;
  };
}

function simStandsOf(runtime: LotRuntime | null): SimStand[] {
  const out: SimStand[] = [];
  if (!runtime) return out;
  const { simBuildings } = runtime;
  const { day } = simBuildings.clock;
  for (const cell of simBuildings.packs()) {
    const stands = simBuildings.standsOf(cell);
    if (!stands) return out;
    const { slotProjectIds, partWindow } = cell as Partial<TimedPackedCell>;
    for (let k = 0; k < cell.partCount; k++) {
      const [baseM, footM] = stands.subarray(2 * k, 2 * k + 2);
      if (Number.isNaN(footM)) continue; // a flat footprint, on the ground
      if (partWindow && !(partWindow[2 * k] <= day && day < partWindow[2 * k + 1])) continue;
      const ring: [number, number][] = [];
      for (let v = cell.startIndices[k]; v < cell.startIndices[k + 1]; v++)
        ring.push([cell.positions[2 * v], cell.positions[2 * v + 1]]);
      const slot = cell.partSlot[k];
      const projectId = (slotProjectIds ?? cell.parcelIds)[slot];
      out.push({ projectId, baseM, footM, topM: cell.partTopM[k], ring });
    }
  }
  return out;
}

/** The lot's composed state with its lot day on the sim clock's day (the shader's composition). */
function withLotDay(runtime: LotRuntime, id: ParcelId): ComposedLotState {
  const c = { ...runtime.control.composed(id) };
  const sim = runtime.simBuildings;
  if (!c.simView && sim.lotDays.clearedAt(id, sim.clock.day)) {
    c.view = 'cleared';
    c.modelHidden = true;
  }
  return c;
}

/**
 * The models hook: same-origin glb URLs only (the CSP's connect-src is 'self'), each error named
 * with its URL. A URL's model is kept per lot state, so a new map loads it again.
 */
function modelHook(runtimeOf: () => LotRuntime | null): SfhMapModels & SfhSimModels {
  const byRuntime = new WeakMap<LotRuntime, Map<string, Promise<ModelId>>>();

  function target(url: string): { runtime: LotRuntime; key: string } {
    const runtime = runtimeOf();
    if (!runtime) throw new Error('models: no lot state yet (the map is loading)');
    const href = new URL(url, location.href);
    if (href.origin !== location.origin) throw new Error('models: same-origin URLs only');
    return { runtime, key: href.href };
  }

  async function fetchModel(runtime: LotRuntime, key: string): Promise<ModelId> {
    let mesh: ModelMesh;
    try {
      mesh = await loadGlb(key);
    } catch (e) {
      throw new Error(`models: ${key}: ${e instanceof Error ? e.message : String(e)}`, {
        cause: e
      });
    }
    return runtime.control.registerModel(mesh);
  }

  function loadInto(runtime: LotRuntime, key: string): Promise<ModelId> {
    let cache = byRuntime.get(runtime);
    if (!cache) byRuntime.set(runtime, (cache = new Map()));
    const loading = fetchModel(runtime, key);
    cache.set(key, loading);
    // A failed load is not kept: the next assign tries the URL again.
    loading.catch(() => {
      if (cache.get(key) === loading) cache.delete(key);
    });
    return loading;
  }

  /** The URL's model, loaded once per lot state. */
  async function modelOf(url: string): Promise<{ runtime: LotRuntime; model: ModelId }> {
    const { runtime, key } = target(url);
    const model = await (byRuntime.get(runtime)?.get(key) ?? loadInto(runtime, key));
    return { runtime, model };
  }

  return {
    async load(url) {
      const { runtime, key } = target(url);
      return loadInto(runtime, key);
    },
    async assign(id, url, placement) {
      const { runtime, model } = await modelOf(url);
      runtime.control.city.assignModel(id, model, placement);
      return model;
    },
    remove: (id) => runtimeOf()?.control.city.removeModel(id),
    async assignProject(projectId, url, placement) {
      const { runtime, model } = await modelOf(url);
      runtime.simBuildings.assignProjectModel(projectId, model, placement);
      return model;
    },
    async setConstruction(url) {
      if (url === null) {
        runtimeOf()?.simBuildings.setConstructionModel(null);
        return null;
      }
      const { runtime, model } = await modelOf(url);
      runtime.simBuildings.setConstructionModel(model);
      return model;
    }
  };
}
