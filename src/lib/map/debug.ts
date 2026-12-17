// e2e debug hook (spec §6). Compiled in only when VITE_E2E === '1'; otherwise the body is a
// constant-false branch that Vite dead-code-eliminates.
import type { Map as MapLibreMap } from 'maplibre-gl';
import type { ControllerSnapshot, GeneratedController } from './generated-controller';
import type { TimelineController, TimelinePartLookup } from './timeline-controller';
import type { TimelineLookups, TimelineSnapshot } from './timelapse/types';
import type {
  BarMode,
  GeneratedUpdate,
  LotLooks,
  SimMapHandle,
  Theme,
  TimelineUpdate
} from './types';
import type { Day } from '$lib/timelapse/time';
import { packCell } from './pack';
import { BUILDINGS_SOURCE } from './style';
import type { ParcelRecord } from '$lib/data/parcel';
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

export interface SfhMapDebug {
  readonly map: MapLibreMap | null;
  snapshot(): ControllerSnapshot | null;
  readonly hiddenSize: number;
  /** Parcel ids the controller currently hides (its `hidden` mirror), sorted. */
  hiddenIds(): string[];
  /** One entry per parcel with a generated building in a generated-/rising- layer, by id. */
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
   * bench:map only (docs/dev/map-perf.md "Height limits case"): builds `makeSyntheticLimits(seed)`
   * (the whole-city contours and a downtown 3 km lid, on the main thread) and sets
   * `[heightLimitsLayer(…)]` in plain mode, in the map's theme, through SimMap's
   * `setOverlayLayers`. Resolves to the face, rim path and chain counts.
   */
  loadSyntheticLimits(seed?: number): Promise<{ faces: number; rimPaths: number; chains: number }>;
  /**
   * bench:map only (docs/dev/map-perf.md "History scale cases"): sets bar mode 'off' and SimMap's
   * `historyLots` to the update's hide lots, then applies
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
   * The loaded synthetic history's hide edges (entry days and ends) after `from` and up to `to`,
   * either way round; 0 before `loadSyntheticHistory`. The bench counts each frame's crossings.
   */
  syntheticHistoryEdges(from: Day, to: Day): number;
  /**
   * What the loaded synthetic history shows on `day` in the map's view (`historyShownAt` with the
   * map's bounds: buildings and look records in time, no zoom gate; hidden lots citywide) and
   * `hiddenDrawn`, the lots hidden on `day` that have a feature in the buildings source's loaded
   * tiles with its first vertex in the view; null before `loadSyntheticHistory`.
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
  /** The demolish pump's largest feature-state call count in one frame; 0 without a timeline. */
  readonly demolishMaxFrameOps: number;
  /** Generated updates SimMap holds for a GeneratedController that does not exist yet. */
  readonly pendingGenerated: number;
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
    pendingGenerated: number;
    theme: Theme;
  },
  timeline: TimelineHandleFns & {
    /** SimMap's `historyLots` input, as the history page would send it. */
    setHistoryLots(lots: readonly string[] | undefined): void;
  },
  partAt: (x: number, y: number) => TimelinePartLookup | null,
  lotAt: (x: number, y: number) => { projectId: string; parcelId: string } | null = () => null
): () => void {
  if (import.meta.env.VITE_E2E !== '1') return () => {};
  /** The synthetic history `loadSyntheticHistory` applied, and its `historyShownAt`. */
  let history: {
    data: { update: TimelineUpdate; looks: LotLooks };
    shownAt: typeof import('./test/synthetic-history').historyShownAt;
    hiddenAt: typeof import('./test/synthetic-history').hiddenLotsAt;
    edgeDays: Float64Array;
  } | null = null;
  const hook: SfhMapDebug = {
    get map() {
      return get().map;
    },
    applyTimeline: (u) => timeline.applyTimeline(u),
    setTime: (day) => timeline.setTime(day),
    setTimelineLookups: (l) => timeline.setTimelineLookups(l),
    setHalos: (o) => timeline.setHalos(o),
    setBarMode: (mode) => timeline.setBarMode(mode),
    pulseBuilt: (o) => timeline.pulseBuilt(o),
    setLotLooks: (l) => timeline.setLotLooks(l),
    timelineSnapshot: () => get().timeline?.debugSnapshot() ?? null,
    timelinePartAt: (x, y) => partAt(x, y),
    lotAt: (x, y) => lotAt(x, y),
    get demolishMaxFrameOps() {
      return get().timeline?.demolishMaxFrameOps ?? 0;
    },
    get pendingGenerated() {
      return get().pendingGenerated;
    },
    snapshot: () => get().controller?.debugSnapshot() ?? null,
    get hiddenSize() {
      return get().controller?.hidden.size ?? 0;
    },
    hiddenIds: () => [...(get().controller?.hidden ?? [])].sort(),
    generatedParcels: () => {
      const c = get().controller;
      if (!c) return [];
      const out = new Map<string, { parcelId: string; typology: string; units: number }>();
      for (const id of c.debugSnapshot().layerIds) {
        if (!/^(generated|rising)-/.test(id)) continue;
        for (let i = 0, p = c.lookup(id, 0); p; p = c.lookup(id, ++i)) {
          out.set(p.parcelId, { parcelId: p.parcelId, typology: p.typology, units: p.units });
        }
      }
      return [...out.values()].sort((a, b) => (a.parcelId < b.parcelId ? -1 : 1));
    },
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
    loadSyntheticHistory: async (seed, cellM, dataset, hides = 'record') => {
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
      timeline.setBarMode('off');
      // The hide lots, as the page sends them (SimMap's `historyLots`).
      timeline.setHistoryLots([...new Set(h.update.demolish.map((e) => e.parcelId))]);
      timeline.applyTimeline(h.update);
      timeline.setLotLooks(h.looks);
      history = {
        data: h,
        shownAt: historyShownAt,
        hiddenAt: hiddenLotsAt,
        edgeDays: hideEdgeDays(h.update)
      };
      const cells = h.update.cells;
      const perFrame = edgesPerFrame(h.update.demolish);
      return {
        slots: cells.reduce((a, c) => a + c.slotProjectIds.length, 0),
        cells: cells.length,
        parts: cells.reduce((a, c) => a + c.partCount, 0),
        partVertices: cells.reduce((a, c) => a + c.positions.length / 2, 0),
        hides: h.update.demolish.length,
        looks: h.looks.kind.length,
        ...(({ tapeDashes, unbuiltDashes, vertices }) => ({
          tapeDashes,
          unbuiltDashes,
          lookVertices: vertices
        }))(lookGeometryCounts(h.looks)),
        edges: perFrame.edges,
        edgesMean: perFrame.mean,
        edgesP95: perFrame.p95,
        edgesMax: perFrame.max,
        from: h.from,
        to: h.to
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
      for (const f of map?.querySourceFeatures(BUILDINGS_SOURCE, { sourceLayer: 'buildings' }) ??
        []) {
        const id = String(f.id ?? f.properties?.parcelId ?? '');
        if (!hidden.has(id) || drawn.has(id)) continue;
        const g = f.geometry;
        const first =
          g.type === 'Polygon'
            ? g.coordinates[0]?.[0]
            : g.type === 'MultiPolygon'
              ? g.coordinates[0]?.[0]?.[0]
              : undefined;
        if (
          first &&
          bounds &&
          first[0] >= bounds[0] &&
          first[0] <= bounds[2] &&
          first[1] >= bounds[1] &&
          first[1] <= bounds[3]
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
      timeline.setOverlayLayers([
        heightLimitsLayer({ city, lids, mode: { kind: 'plain' }, theme: get().theme })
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
