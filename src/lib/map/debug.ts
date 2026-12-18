// e2e and dev debug hook (spec §6). Compiled in under `npm run dev` and when VITE_E2E === '1';
// otherwise the body is a constant-false branch that Vite dead-code-eliminates.
import type { Map as MapLibreMap } from 'maplibre-gl';
import type { ControllerSnapshot, GeneratedController } from './generated-controller';
import type { TimelineController, TimelinePartLookup } from './timeline-controller';
import type { TimelineLookups, TimelineSnapshot } from './timelapse/types';
import type { BarMode, GeneratedUpdate, SimMapHandle, Theme, TimelineUpdate } from './types';
import type { ComposedLotState, LotRuntime } from './mesh/lot-control';
import type { ParcelId } from '$lib/data/parcel';
import type { Day } from '$lib/timelapse/time';
import { packCell } from './pack';

/** SimMap's timeline handle functions: the hook calls them, so the lazy path runs as in FZP. */
export type TimelineHandleFns = Pick<
  SimMapHandle,
  | 'applyTimeline'
  | 'setTime'
  | 'setTimelineLookups'
  | 'setHalos'
  | 'setBarMode'
  | 'pulseBuilt'
  | 'setOverlayLayers'
>;

export interface SfhMapDebug {
  readonly map: MapLibreMap | null;
  /** The lot's composed state (what its texel holds); null before the map's style has loaded. */
  lotState(id: ParcelId): ComposedLotState | null;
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
  /** The TimelineController's snapshot; null outside timeline mode or while its module loads. */
  timelineSnapshot(): TimelineSnapshot | null;
  /**
   * The timeline part a tap or click at canvas point (`x`, `y`) would pick now, through the same
   * pick as the pointer handlers; null for anything else (no part drawn there yet, a transit stop,
   * an existing building). e2e gates a tap on it: a miss is not idempotent on /sim (it selects the
   * lot's plan, whose sheet on a phone covers the map).
   */
  timelinePartAt(x: number, y: number): TimelinePartLookup | null;
  /** The demolish pump's largest lot state write count in one frame; 0 without a timeline. */
  readonly demolishMaxFrameOps: number;
  /** Generated updates SimMap holds for a GeneratedController that does not exist yet. */
  readonly pendingGenerated: number;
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
    pendingGenerated: number;
    theme: Theme;
  },
  timeline: TimelineHandleFns,
  partAt: (x: number, y: number) => TimelinePartLookup | null
): () => void {
  if (!import.meta.env.DEV && import.meta.env.VITE_E2E !== '1') return () => {};
  const hook: SfhMapDebug = {
    get map() {
      return get().map;
    },
    lotState: (id) => {
      const runtime = get().runtime;
      return runtime ? { ...runtime.control.composed(id) } : null;
    },
    applyTimeline: (u) => timeline.applyTimeline(u),
    setTime: (day) => timeline.setTime(day),
    setTimelineLookups: (l) => timeline.setTimelineLookups(l),
    setHalos: (o) => timeline.setHalos(o),
    setBarMode: (mode) => timeline.setBarMode(mode),
    pulseBuilt: (o) => timeline.pulseBuilt(o),
    timelineSnapshot: () => get().timeline?.debugSnapshot() ?? null,
    timelinePartAt: (x, y) => partAt(x, y),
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
