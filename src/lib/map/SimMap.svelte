<script module lang="ts">
  import type { PMTiles, Protocol as PmtilesProtocol } from 'pmtiles';
  import { TOKENS as THEME_TOKENS, tokenCss, type TokenName } from './palette';
  import { creditHtml } from './attribution';

  type MapLibreModule = typeof import('maplibre-gl');

  /** How long the credit stays open once the map has loaded, ms. */
  export const CREDIT_SHOW_MS = 5000;

  // CSS defaults for the --map-* tokens, so the SSR frame follows prefers-color-scheme before
  // JS resolves a theme (an explicit or JS-resolved theme overrides them inline).
  const DEFAULT_TOKENS_CSS = `<style>${tokenCss(
    '.sim-map',
    Object.keys(THEME_TOKENS.light) as TokenName[]
  )}</style>`;

  // One pmtiles protocol per page (spec §4.1). Removed only on a real unload, never when the
  // page enters the back/forward cache (a restored page keeps its live map).
  let protocol: PmtilesProtocol | null = null;
  let Archive: typeof PMTiles | null = null;

  // MapLibre v6 derives its worker URL from import.meta.url + './maplibre-gl-worker.mjs'.
  // Bundlers (Vite's dep pre-bundling in dev, Rollup in build) move maplibre-gl.mjs away from
  // that sibling, so the worker 404s. Pass Vite's emitted asset URL explicitly instead.
  function setupLibraries(
    ml: MapLibreModule,
    P: typeof PmtilesProtocol,
    workerUrl: string
  ): PmtilesProtocol {
    if (protocol) return protocol;
    ml.setWorkerUrl(workerUrl);
    const p = new P();
    ml.addProtocol('pmtiles', p.tile);
    protocol = p;
    addEventListener('pagehide', (e) => {
      if (e.persisted || protocol !== p) return;
      ml.removeProtocol('pmtiles');
      protocol = null;
    });
    return p;
  }
</script>

<script lang="ts">
  import 'maplibre-gl/dist/maplibre-gl.css';
  import { untrack } from 'svelte';
  import { SvelteMap } from 'svelte/reactivity';
  import type { Layer } from '@deck.gl/core';
  import type { MapLibreOverlay } from '@deck.gl/maplibre';
  import type {
    ErrorEvent as MapErrorEvent,
    GeoJSONSource,
    Map as MapLibreMap,
    RasterDEMTileSource
  } from 'maplibre-gl';
  import type { ParcelId } from '$lib/data/parcel';
  import type { Manifest } from '$lib/data/manifest';
  import type { Day } from '$lib/timelapse/time';
  import { DEFAULT_TRANSIT_PARAMS, SF_GRID_BBOX, buildAccessGrid } from '$lib/transit';
  import { DEFAULT_VIEW } from '$lib/view/prefs';
  import { CONSTRAINTS, defaultFrame, initialCamera, pixelRatio } from './camera';
  import { loadDeck } from './deck-loader';
  import { loadTimelapse } from './timelapse-loader';
  import { bridgesBack, mapDecks } from './decks/bridges';
  import { controlsFootprint } from './footprint';
  import { installDebug } from './debug';
  import { debugViewOf } from './timelapse/debug-view';
  import { createMapGround, groundFiles, type MapGroundOwner } from './ground/map-ground';
  import { terrainWaitMs } from './ground/terrain-retry';
  import {
    groundAtPixel as drawnGroundAt,
    groundInSight as drawnInSight,
    type PixelGround
  } from './ground/pixel';
  import { sightLiftM } from './ground/depth';
  import { repaintGround } from './ground/repaint';
  import { groundAt } from '$lib/data/ground-codec';
  import { GeneratedController, type ControllerDeps } from './generated-controller';
  import type { TimelineController, TimelinePartLookup } from './timeline-controller';
  import type { TimelineLookups } from './timelapse/types';
  // Pure (no deck or luma): the handle validates before it stores or queues (ruling R18).
  import { validateTimedCell } from './timelapse/encode';
  import { validateCityDelta } from './city-delta';
  import { packChanceTexture } from './timelapse/lookups';
  import { TOKENS } from './palette';
  import { useSystemTheme } from './system-theme.svelte';
  import { cellAt, chunkStatusCollection, resolveExistingHit, tooltipPosition } from './pick';
  import { MESH_LAYER_ID, MeshLotsLayer, type MeshHit } from './mesh/layer';
  import { loadGlb } from './mesh/glb';
  import { createLotRuntime, type LotRuntime } from './mesh/lot-control';
  import {
    CARS_LAYER,
    CARS_SOURCE,
    CHUNK_LAYERS,
    CHUNK_SOURCE,
    HILLSHADE_LAYER,
    TERRAIN_SOURCES,
    TRANSIT_ACCESS_LAYER,
    TRANSIT_ACCESS_SOURCE,
    TRANSIT_STOP_LAYERS,
    TRANSIT_STOPS_SOURCE,
    buildStyle,
    firstSymbolLayerId,
    skySpec,
    themePaintDiff,
    type PaintSet
  } from './style';
  import { placeStructures, STRUCTURE_MODELS } from './structures';
  import { tooltipLines, type TooltipHit } from './tooltip';
  import { loadCarZones, zonesCollection } from './cars-layer';
  import type { FeatureCollection } from 'geojson';
  import {
    accessCollection,
    loadTransitNetwork,
    stopTooltipLines,
    stopsCollection,
    transitView,
    type TransitView
  } from './transit-layer';
  import {
    validateLotLooks,
    type BarMode,
    type ChunkStatus,
    type GeneratedUpdate,
    type LotLooks,
    type PackedCell,
    type ParcelSummaryLike,
    type SimMapHandle,
    type SimMapProps,
    type Theme,
    type TimelineUpdate
  } from './types';
  import { hasWebGL2 } from './webgl';

  let {
    manifest,
    theme: themeProp = undefined,
    initialFrame = undefined,
    planBBox = undefined,
    requestParcelSummary = undefined,
    onRetryChunks = undefined,
    onready = undefined,
    onfailed = undefined,
    view = undefined,
    fetchTransit = undefined,
    carZones = undefined,
    fetchCarZones = undefined,
    timelinePick = undefined,
    tapCards = true,
    // e2e builds start collapsed: a five-second timer would race every step that reads the corner.
    creditShowMs = import.meta.env.VITE_E2E === '1' ? 0 : CREDIT_SHOW_MS
  }: SimMapProps = $props();

  type PaintProp = Parameters<MapLibreMap['setPaintProperty']>[1];
  type PaintValue = Parameters<MapLibreMap['setPaintProperty']>[2];
  type MapState = 'loading' | 'ready' | 'unsupported' | 'error' | 'context-lost';
  type Surface = 'tooltip' | 'card';
  /** hover: fine-pointer move; tap: touch tap; click: mouse/pen tap (only with `timelinePick`). */
  type PickKind = 'hover' | 'tap' | 'click';
  type PickResult =
    | { hit: TooltipHit; cell: string | null }
    | { timeline: TimelinePartLookup }
    | { lot: { projectId: string; parcelId: ParcelId } }
    | null;

  /** The key `l.warned` holds once the buildings archive's failure has been warned. */
  const BUILDINGS_WARNED = 'buildings';
  const NO_HIDDEN: ReadonlySet<ParcelId> = new Set();
  const RESERVED = /^(generated|rising|timeline)-/;
  const TIMELINE = /^timeline-/;
  const TAP_PX = 6;
  const TAP_MS = 300;
  /** Half-size of the square hit box around the pointer for stop markers (transit spec §6.1). */
  const STOP_HIT_PX = 6;
  /** Stop tooltips from this zoom up (transit spec §6.1). */
  const STOP_TOOLTIP_MIN_ZOOM = 14;

  let root = $state<HTMLElement>();
  let container = $state<HTMLDivElement>();
  let mapState = $state<MapState>('loading');
  // A page with its own loading line ends it here (onfailed).
  $effect(() => {
    if (mapState === 'unsupported' || mapState === 'error' || mapState === 'context-lost')
      untrack(() => onfailed?.());
  });
  const systemTheme = useSystemTheme();
  const theme = $derived<Theme>(themeProp ?? systemTheme.current);
  let bottomInset = $state(0);
  const chunkStatuses = new SvelteMap<string, ChunkStatus>();
  const chunkError = $derived([...chunkStatuses.values()].includes('error'));
  let loadingBar = $state(false);
  let loadingSlow = $state(false);
  let buildingsFailed = $state(false);
  let coarse = $state(false);
  let shown = $state<{ surface: Surface; x: number; y: number; hit: TooltipHit } | null>(null);
  let vw = $state(0);
  let vh = $state(0);
  let tw = $state(0);
  let th = $state(0);

  const lines = $derived(shown ? tooltipLines(shown.hit) : null);
  const tipPos = $derived(shown ? tooltipPosition(shown.x, shown.y, tw, th, vw, vh) : null);

  const kebab = (k: string) => k.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase());
  // Unset theme before the client resolves it (SSR, first paint): the CSS defaults apply.
  const rootStyle = $derived(
    [
      ...(themeProp !== undefined || systemTheme.resolved
        ? Object.entries(TOKENS[theme]).map(([k, v]) => `--map-${kebab(k)}: ${v}`)
        : []),
      `--map-bottom-inset: ${bottomInset}px`
    ].join('; ')
  );

  // ---- per-mount (per manifest) state; never reactive ------------------------------------------

  interface Live {
    dead: boolean;
    loaded: boolean;
    map: MapLibreMap | null;
    overlay: MapLibreOverlay | null;
    controller: GeneratedController | null; // null in timeline mode
    timeline: TimelineController | null; // timeline mode only, once its lazy module has loaded
    timelineLoading: boolean;
    timelineFailed: boolean; // a timelapse shader error: the error state is final for this map
    generatedFailed: boolean; // /p's generated buildings cannot draw (the sim programs failed): final
    simProgramError: Error | null; // the mesh layer's sim programs failed: the timeline's failure
    onRejection: ((e: PromiseRejectionEvent) => void) | null; // timeline mode's compile watch
    appliedTheme: Theme;
    paintDiff: Record<Theme, PaintSet[]> | null;
    runtime: LotRuntime | null; // the page's lot state, from the style's load
    mesh: MeshLotsLayer | null; // the existing buildings, drawn from `runtime`
    ground: MapGroundOwner;
    styleReady: boolean; // a style is in the map: false until it loads and while the context is lost
    terrainTileLoaded: boolean; // the terrain archive has given heights
    terrainAsked: number; // how often the terrain was asked for again
    terrainTimer: ReturnType<typeof setTimeout> | null; // until it is asked again
    decksOut: boolean; // the bridge decks failed: their roads are on the ground
    undoStructures: (() => void) | null; // takes the made bridge models off, once they are asked for
    movedAtM: number; // the centre's height at the last `move`, where deck's viewport stands
    timers: Set<ReturnType<typeof setTimeout>>;
    loadTimer: ReturnType<typeof setTimeout> | null;
    pickRaf: number | null;
    chunkRaf: number | null;
    pointer: { x: number; y: number } | null;
    /** The ground's height changed since the last idle frame: terrain came, or the grid or its loss. */
    groundChanged: boolean;
    touches: number; // active touch pointers (a tap needs exactly one)
    tap: { id: number; x: number; y: number; t: number } | null;
    click: { id: number; x: number; y: number; t: number } | null; // mouse/pen, timelinePick only
    moving: boolean;
    buildingsTileLoaded: boolean;
    warned: Set<string>;
    transit: TransitView | null;
    transitIdle: (() => void) | null; // cancels the pending access-grid build
    carGeo: FeatureCollection | null; // car-zones.json, once the cars layer was first turned on
    carsRequested: boolean; // its fetch has started or succeeded (a failure clears it, to retry)
    carsShown: boolean; // the cars layer is visible
    carsPushed: Float32Array | null | undefined; // the values in the source (undefined: none yet)
    deckLayers: Layer[]; // the generated controller's latest deck layers
    deckGroupsPending: boolean; // set while deck skipped adding its MapLibre layer groups
    credit: Credit | null; // the credit's control and its one self-collapse
  }

  /**
   * The credit's state (docs/dev/map-interfaces.md). `auto` holds until it collapses once by
   * itself (the timer, the first user zoom, rotate or pitch, `collapseCredit`) or the person presses
   * its toggle, focuses inside it or puts the pointer on it; then only the person (and MapLibre's
   * drag rule, and `collapseCredit`) opens and closes it.
   */
  interface Credit {
    el: HTMLElement; // MapLibre's <details>
    toggle: HTMLElement; // its <summary>
    auto: boolean;
    timer: ReturnType<typeof setTimeout> | null; // the creditShowMs timer, while it runs
    over: boolean; // a pointer is on it: the timer is paused
    sync: () => void; // the toggle's aria-expanded from the class
    offMoves: () => void; // removes the first-move listeners
    stop: () => void; // removes its listeners and observer
  }

  let live: Live | null = null;
  const noGround = createMapGround(null);
  /** The terrain file of a map whose ground failed: a map made again on it starts flat. */
  let failedTerrain: string | null = null;

  // ---- handle state that outlives a remount -----------------------------------------------------

  let pendingApplies: GeneratedUpdate[] = [];
  let overlayLayers: Layer[] = [];
  let panEnabled = true;
  let resyncCb: (() => void) | null = null;
  let readyFired = false;
  let unsupportedFired = false;

  // Timeline mode (timelapse-render §4.1 "Mode"): set by the first applyTimeline, kept until
  // unmount. The day and lookups are kept so a new controller (remount) starts with them.
  let timelineMode = false;
  let pendingTimeline: TimelineUpdate[] = [];
  let pendingDay: Day | null = null;
  let pendingLookups: TimelineLookups | null = null;
  let pendingHalos: { from: Day } | null = null;
  let pendingBarMode: BarMode = 'street';
  let pendingLotLooks: LotLooks | null = null;
  let pendingSlotProjects: ReadonlyMap<string, string> | null = null;
  let warnedGenerated = false;
  /** The last hover report to `timelinePick` was a part: the next hover miss is sent once. */
  let hoverReported = false;

  // Hovered/tapped existing parcel: summary requests are latest-wins.
  let hovered: {
    parcelId: ParcelId;
    cell: string | null;
    summary: ParcelSummaryLike | null;
  } | null = null;
  let reqSeq = 0;

  // ---- SimMapHandle (I17) -----------------------------------------------------------------------

  export function applyGenerated(u: GeneratedUpdate): void {
    if (timelineMode) {
      if (!warnedGenerated) console.error('[map] applyGenerated ignored in timeline mode');
      warnedGenerated = true;
      return;
    }
    const c = live?.controller;
    if (c) {
      generatedFailed(live!);
      return c.apply(u);
    }
    if (mapState === 'error' || mapState === 'unsupported') return; // nothing will drain them
    if (u.revision === 0) pendingApplies = [];
    pendingApplies.push(u);
  }

  export function setChunkStatus(cellId: string, s: ChunkStatus): void {
    const prev = chunkStatuses.get(cellId);
    chunkStatuses.set(cellId, s);
    pushChunkData();
    if (hovered && hovered.cell === cellId) {
      if (shown?.hit.kind === 'existing' && shown.hit.parcelId === hovered.parcelId) {
        shown = { ...shown, hit: { ...shown.hit, chunk: s } };
      }
      if (s === 'ready' && prev !== 'ready') requestSummary(hovered.parcelId);
    }
  }

  export function setPanEnabled(enabled: boolean): void {
    panEnabled = enabled;
    if (!enabled) clearShown();
    applyInteraction();
  }

  export function setBottomInset(px: number): void {
    bottomInset = px;
    const map = live?.map;
    map?.setPadding({ top: 0, left: 0, right: 0, bottom: px });
    // The inset lifts the control container. Apply it to the root now (the style attribute
    // follows on the next update) and measure in this task, so no frame sees the old footprint.
    root?.style.setProperty('--map-bottom-inset', `${px}px`);
    measureFootprint();
  }

  // ---- bottom-right controls footprint (docs/dev/map-interfaces.md) -----------------------------
  const FP_INLINE = '--map-controls-br-inline-size';
  const FP_BLOCK = '--map-controls-br-block-size';
  let fpObserver: ResizeObserver | null = null;
  let footprintGone = false;

  function publishFootprint(inline: number, block: number): void {
    if (footprintGone) return;
    // :root, not the map root: BrushEditor's toolbar and sheets are siblings of SimMap's root.
    for (const el of [document.documentElement, root]) {
      el?.style.setProperty(FP_INLINE, `${inline}px`);
      el?.style.setProperty(FP_BLOCK, `${block}px`);
    }
  }

  function clearFootprint(): void {
    for (const el of [document.documentElement, root]) {
      el?.style.removeProperty(FP_INLINE);
      el?.style.removeProperty(FP_BLOCK);
    }
  }

  /**
   * Publishes the bottom-right footprint, measured now (one forced layout). Never below the
   * bottom inset: with no controls (before the map exists, unsupported, failed, torn down) the
   * block is the inset, which is what the controls would rest on.
   */
  function measureFootprint(): void {
    const controls = live?.map?.getContainer().querySelector('.maplibregl-ctrl-bottom-right');
    if (!root || !controls) return publishFootprint(0, bottomInset);
    const box = root.getBoundingClientRect();
    const f = controlsFootprint(box, controls.getBoundingClientRect());
    const block = Math.max(f.block, bottomInset);
    publishFootprint(f.inline, block);
  }

  function observeFootprint(map: MapLibreMap): void {
    unobserveFootprint();
    const controls = map.getContainer().querySelector('.maplibregl-ctrl-bottom-right');
    if (!controls || !root) return;
    // In the same task as addControl: no task or frame sees the attribution with the old block.
    measureFootprint();
    if (typeof ResizeObserver === 'undefined') return;
    // Its callback runs after layout and before paint: measure there, not a frame later.
    fpObserver = new ResizeObserver(() => measureFootprint());
    fpObserver.observe(controls);
    fpObserver.observe(root);
  }

  function unobserveFootprint(): void {
    fpObserver?.disconnect();
    fpObserver = null;
  }

  // ---- the failure column's bottom (docs/dev/map-interfaces.md) ---------------------------------
  const CHIPS_BOTTOM = '--map-chips-bottom';
  let chipsCol = $state<HTMLElement>();

  /**
   * Publishes `--map-chips-bottom` on :root and the map root: integer px from the map root's top
   * to the failure column's bottom, `0px` while neither failure shows. A ResizeObserver on the
   * column's border box measures it: its top offset is padding, so a move with the notices
   * resizes it too. Never measured on map move.
   */
  $effect(() => {
    const col = chipsCol;
    const r = root;
    if (!col || !r) return;
    const publish = () => {
      const shown = col.childElementCount > 0;
      const px = shown
        ? Math.ceil(col.getBoundingClientRect().bottom - r.getBoundingClientRect().top)
        : 0;
      for (const el of [document.documentElement, r]) el.style.setProperty(CHIPS_BOTTOM, `${px}px`);
    };
    publish();
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(publish);
    ro?.observe(col, { box: 'border-box' });
    return () => {
      ro?.disconnect();
      for (const el of [document.documentElement, r]) el.style.removeProperty(CHIPS_BOTTOM);
    };
  });

  export function getMap(): MapLibreMap | null {
    return live?.map ?? null;
  }

  export function setOverlayLayers(layers: Layer[]): void {
    for (const l of layers)
      if (RESERVED.test(l.id)) throw new Error(`setOverlayLayers: reserved layer id ${l.id}`);
    overlayLayers = [...layers];
    live?.controller?.setOverlayLayers(overlayLayers);
    live?.timeline?.setOverlayLayers(overlayLayers);
  }

  export function onResyncNeeded(cb: () => void): void {
    resyncCb = cb;
  }

  /**
   * Enters timeline mode on the first call; queues (revision 0 drops the queue) until ready.
   * Every cell is validated first (§4.1 "Validation"), so a malformed cell throws its TypeError
   * whether or not the controller exists yet, and nothing is stored.
   */
  export function applyTimeline(u: TimelineUpdate): void {
    for (const c of u.cells) validateTimedCell(c);
    if (u.city) validateCityDelta(u.city);
    const t = live?.timeline;
    if (t) return t.apply(u);
    // Generated updates queued for a GeneratedController will never drain in timeline mode.
    if (!timelineMode) pendingApplies = [];
    timelineMode = true;
    if (mapState === 'error' || mapState === 'unsupported') return; // nothing will drain them
    if (u.revision === 0) pendingTimeline = [];
    pendingTimeline.push(u);
    if (live) void enterTimeline(live, false);
  }

  /** O(1) (§4.7). Kept for the controller when there is none yet, or for the next one. */
  export function setTime(day: Day): void {
    if (!Number.isFinite(day)) throw new RangeError(`setTime: day must be finite, got ${day}`);
    pendingDay = day;
    live?.timeline?.setTime(day);
  }

  /**
   * Kept like the day. A chance row longer than 2048 throws a RangeError (§4.4.3) before
   * anything is kept, with or without a controller.
   */
  export function setTimelineLookups(l: TimelineLookups): void {
    packChanceTexture(l.chance, l.inFlight?.chance);
    live?.timeline?.setLookups(l);
    pendingLookups = l;
  }

  /** Halos and marks from `from` on, or none (null, the default). Kept like the day. */
  export function setHalos(o: { from: Day } | null): void {
    if (o !== null && !Number.isFinite(o.from))
      throw new RangeError(`setHalos: from must be finite, got ${o.from}`);
    pendingHalos = o === null ? null : { from: o.from };
    live?.timeline?.setHalos(pendingHalos);
  }

  /** 'street' (the default) or 'far' bars (docs/dev/map-interfaces.md). Kept like the day. */
  export function setBarMode(mode: BarMode): void {
    if (mode !== 'street' && mode !== 'far' && mode !== 'off')
      throw new RangeError(
        `setBarMode: mode must be 'street', 'far' or 'off', got ${String(mode)}`
      );
    pendingBarMode = mode;
    live?.timeline?.setBarMode(mode);
  }

  /**
   * The lots' looks, or none (null, the default). Validated first: a RangeError keeps nothing.
   * Kept like the day.
   */
  export function setLotLooks(l: LotLooks | null): void {
    if (l) validateLotLooks(l);
    pendingLotLooks = l;
    live?.timeline?.setLotLooks(l, true);
  }

  /**
   * Map slot id → project id (the history feed's `slotOf`), so a project model stands in for every
   * slot; null: slot ids are project ids. Kept like the looks, for a later lot state.
   */
  export function setSlotProjects(m: ReadonlyMap<string, string> | null): void {
    pendingSlotProjects = m;
    live?.runtime?.simBuildings.setSlotProjects(m);
  }

  /** The win's pulse on the timeline controller; nothing before it exists, and nothing kept. */
  export function pulseBuilt(o: { centre: [number, number]; durationMs: number }): void {
    live?.timeline?.pulseBuilt(o);
  }

  /**
   * The paint preview: the mesh layer draws the pack at the opacity and never picks it; null
   * clears. Not kept: without a map there is nothing to preview on.
   */
  export function setPreview(p: { pack: PackedCell; opacity: number } | null): void {
    live?.runtime?.simBuildings.setPreview(p);
  }

  export function groundAtPixel(x: number, y: number): [number, number] | null {
    return (live && groundOf(live, x, y)?.lngLat) ?? null;
  }

  export function groundInSight(lng: number, lat: number): boolean {
    const { map, mesh, ground } = live ?? {};
    if (!map || !ground?.grid) return true;
    const { clientWidth: width, clientHeight: height } = map.getCanvas();
    const heightM = groundAt(ground.grid, lng, lat) + sightLiftM(map.getZoom());
    return drawnInSight(
      map,
      { width, height },
      [lng, lat, heightM],
      (p) => mesh?.clipOf(p) ?? null
    );
  }

  const handle: SimMapHandle = {
    get ground() {
      return live?.ground ?? noGround;
    },
    applyGenerated,
    setChunkStatus,
    setPanEnabled,
    setBottomInset,
    getMap,
    groundAtPixel,
    groundInSight,
    setOverlayLayers,
    onResyncNeeded,
    applyTimeline,
    setTime,
    setTimelineLookups,
    setHalos,
    setBarMode,
    pulseBuilt,
    setLotLooks,
    setSlotProjects,
    setPreview,
    collapseCredit
  };

  // ---- effects ----------------------------------------------------------------------------------

  // Mount per manifest: a different manifest tears the map down and builds a new one. Read via a
  // $derived so an unrelated prop change (which re-signals every prop) with the same manifest
  // object is equality-checked away instead of remounting the map.
  const mounted = $derived(manifest);
  $effect(() => {
    const m = mounted;
    const l = newLive(m);
    untrack(() => {
      live = l;
      mapState = 'loading';
      publishFootprint(0, bottomInset); // no controls until the map exists: the inset only
      void start(m, l);
    });
    return () => teardown(l);
  });

  // Unmount only: remove the :root vars. `footprintGone` makes this independent of whether
  // teardown()'s 0px publish runs before or after this cleanup.
  $effect(() => () => {
    footprintGone = true;
    clearFootprint();
  });

  $effect(() => {
    const t = theme;
    untrack(() => applyTheme(t));
  });

  // Tap cards turned off (/sim's Set Policy): an open card closes.
  $effect(() => {
    if (tapCards) return;
    untrack(() => {
      if (shown?.surface === 'card') clearShown();
    });
  });

  $effect(() => {
    void [view?.transitStops, view?.transitAccess, view?.carsPerHousehold, carZones === undefined];
    untrack(() => applyView());
  });

  // The playhead's month changed the zones' values: rebuild the cars source's `v`.
  $effect(() => {
    void carZones;
    untrack(() => pushCarZones());
  });

  $effect(() =>
    installDebug(
      () => ({
        map: live?.map ?? null,
        controller: live?.controller ?? null,
        timeline: live?.timeline ?? null,
        runtime: live?.runtime ?? null,
        mesh: live?.mesh ?? null,
        pendingGenerated: pendingApplies.length,
        theme,
        ground: live?.ground ?? null
      }),
      {
        applyTimeline,
        setTime,
        setTimelineLookups,
        setHalos,
        setBarMode,
        pulseBuilt,
        setLotLooks,
        setOverlayLayers
      },
      (x, y) => {
        const r = live ? pickAt(live, x, y) : null;
        return r && 'timeline' in r ? r.timeline : null;
      },
      (x, y) => {
        const r = live ? pickAt(live, x, y) : null;
        return r && 'lot' in r ? r.lot : null;
      },
      (x, y) => {
        const r = live ? pickAt(live, x, y) : null;
        if (!r) return null;
        if ('hit' in r) {
          const { hit } = r;
          return { kind: hit.kind, parcelId: 'parcelId' in hit ? hit.parcelId : null };
        }
        const kind = 'timeline' in r ? 'timeline' : 'lot';
        const { projectId, parcelId } = 'timeline' in r ? r.timeline : r.lot;
        return { kind, parcelId, projectId };
      }
    )
  );

  // ---- lifecycle --------------------------------------------------------------------------------

  function newLive(m: Manifest): Live {
    const files = groundFiles(m);
    const l: Live = {
      dead: false,
      loaded: false,
      map: null,
      overlay: null,
      controller: null,
      timeline: null,
      timelineLoading: false,
      timelineFailed: false,
      generatedFailed: false,
      simProgramError: null,
      onRejection: null,
      appliedTheme: 'light',
      paintDiff: null,
      runtime: null,
      mesh: null,
      ground: createMapGround(files && files.terrain !== failedTerrain ? files : null),
      styleReady: false,
      terrainTileLoaded: false,
      terrainAsked: 0,
      terrainTimer: null,
      decksOut: false,
      undoStructures: null,
      movedAtM: 0,
      timers: new Set(),
      loadTimer: null,
      pickRaf: null,
      chunkRaf: null,
      pointer: null,
      groundChanged: false,
      touches: 0,
      tap: null,
      click: null,
      moving: false,
      buildingsTileLoaded: false,
      warned: new Set(),
      transit: null,
      transitIdle: null,
      carGeo: null,
      carsRequested: false,
      carsShown: false,
      carsPushed: undefined,
      deckLayers: [],
      deckGroupsPending: false,
      credit: null
    };
    // Nothing stands on the hills before they are drawn.
    l.ground.hold();
    l.ground.subscribe(() => {
      l.groundChanged = true;
      if (l.ground.state !== 'flat') return;
      stopTerrainTimer(l);
      failedTerrain = m.terrain ?? null;
      flatten(l);
    });
    return l;
  }

  async function start(m: Manifest, l: Live): Promise<void> {
    if (!hasWebGL2()) return unsupported(l);
    let ml: MapLibreModule;
    let Protocol: typeof PmtilesProtocol;
    let workerUrl: string;
    try {
      ml = await import('maplibre-gl');
      if (l.dead) return;
      ({ Protocol, PMTiles: Archive } = await import('pmtiles'));
      if (l.dead) return;
      ({ default: workerUrl } = await import('maplibre-gl/dist/maplibre-gl-worker.mjs?url'));
      if (l.dead) return;
    } catch (e) {
      if (!l.dead) fail(l, e);
      return;
    }
    setupLibraries(ml, Protocol, workerUrl);
    if (!container) return;
    coarse = matchMedia('(pointer: coarse)').matches;
    const width = container.clientWidth;
    const cam = initialCamera(width, initialFrame, planBBox, bottomInset);
    const dpr = devicePixelRatio;
    l.appliedTheme = theme;
    // Root-relative URLs (glyphs, pmtiles://) resolve without a transformRequest: glyphs are
    // fetched on the main thread and the pmtiles protocol fetches on the main thread too
    // (verified by SimMap.svelte.spec.ts "ready", which fails on any map error).
    let style: ReturnType<typeof buildStyle>;
    try {
      const flat = l.ground.state === 'flat';
      style = buildStyle(flat ? { ...m, terrain: undefined } : m, l.appliedTheme);
    } catch (e) {
      return fail(l, e);
    }
    let map: MapLibreMap;
    try {
      map = new ml.Map({
        container,
        style,
        ...CONSTRAINTS,
        pixelRatio: pixelRatio(dpr),
        // at every pixel ratio: a tower's ribs and ledges are under a pixel wide from afar, and flicker
        // as the map moves without it (docs/dev/map-perf.md, "Hand-made towers: speed")
        canvasContextAttributes: { antialias: true },
        attributionControl: false,
        locale: { 'AttributionControl.ToggleAttribution': 'Map credits' },
        hash: false,
        cooperativeGestures: false,
        ...(cam.kind === 'jump' ? cam.frame : { bounds: cam.bounds, fitBoundsOptions: cam.options })
      });
    } catch (e) {
      // Only a failed WebGL context means "needs WebGL 2"; anything else is a load error.
      const GPUError = ml.GPUInitializationError;
      const gpu = GPUError ? e instanceof GPUError : /webgl/i.test(String(e));
      return gpu ? unsupported(l) : fail(l, e);
    }
    l.map = map;
    if (bottomInset > 0) map.setPadding({ top: 0, left: 0, right: 0, bottom: bottomInset });
    applyInteraction();

    map.on('error', (e) => onMapError(l, e));
    map.on('dataloading', () => onDataLoading(l));
    map.on('idle', () => {
      // MapLibre's idle does not see the mesh worker's tiles.
      if (!l.mesh?.stats().pending) clearLoading(l);
      flushDeckGroups(l);
      // The ground rose or fell under a resting mouse: pick again, as after a camera move.
      if (l.groundChanged && l.pointer) hoverSoon(l);
      l.groundChanged = false;
      letGroundGo(l);
    });
    map.on('sourcedata', (e) => {
      if (e.tile?.dem) l.groundChanged = true;
      if (e.sourceId === TERRAIN_SOURCES[0] && e.tile?.dem) l.terrainTileLoaded = true;
      flushDeckGroups(l);
    });
    map.on('move', () => {
      l.movedAtM = map.getCenterElevation();
    });
    map.on('render', () => {
      // Not at the first tile that loads: MapLibre may draw the ground from another, still to come.
      if (
        l.terrainTileLoaded &&
        map.terrain?.getDrawnElevationForLngLat(map.getCenter()) !== undefined
      )
        l.ground.release();
      followHeight(l, map);
    });
    // Every load: a style restored after a context loss has the terrain it was saved with.
    map.on('style.load', () => {
      l.styleReady = true;
      flatten(l);
      if (l.decksOut) returnBridges(l);
    });
    // The style's load, not the map's: `load` waits for the basemap's tiles, which would hold back
    // the first buildings request.
    map.once('style.load', () => addMesh(l, map, m));
    map.on('movestart', () => {
      l.moving = true;
      if (shown?.surface === 'tooltip') clearShown();
      unreportHover();
    });
    map.on('moveend', () => {
      l.moving = false;
      // The mouse rests while the camera moves: pick what is under it now, as a 1 px move would.
      if (l.pointer) hoverSoon(l);
    });
    map.on('webglcontextlost', () => {
      l.styleReady = false;
      dropDrapes(map);
      if (!l.dead) mapState = 'context-lost';
    });
    map.on('webglcontextrestored', () => {
      if (l.dead) return;
      // A timelapse shader failure stays an error: the restored context would fail the same way.
      mapState = l.timelineFailed || l.generatedFailed ? 'error' : l.loaded ? 'ready' : 'loading';
      restoreMesh(l, map);
    });
    map.once('load', () => {
      letGroundGo(l);
      void onLoad(l, map);
    });

    if (!coarse) map.addControl(new ml.NavigationControl({ showCompass: true }), 'bottom-left');
    map.addControl(
      new ml.AttributionControl({ compact: true, customAttribution: creditHtml() }),
      'bottom-right'
    );
    installCredit(l, map);
    observeFootprint(map);
  }

  // ---- the ground (docs/dev/ground.md) -----------------------------------------------------------

  /**
   * Lets go of a grid that no drawn ground let go: none in view, and none still to come. Called as
   * the map loads and at each idle: neither comes while a source is being asked for, and a retry
   * not yet made holds it here.
   */
  function letGroundGo(l: Live): void {
    if (l.terrainTimer === null) l.ground.release();
  }

  /** The one path to flat, on the ground's failure and again as each later style loads. */
  function flatten(l: Live): void {
    const map = l.map;
    if (l.dead || !map || !l.styleReady || l.ground.state !== 'flat') return;
    if (map.getTerrain()) map.setTerrain(null);
    if (map.getLayer(HILLSHADE_LAYER)) map.setLayoutProperty(HILLSHADE_LAYER, 'visibility', 'none');
    returnBridges(l);
  }

  /** Bridge roads back on the ground, the decks being out for good: they failed, or the map is flat. */
  function returnBridges(l: Live): void {
    dropStructures(l);
    if (l.dead || !l.map || !l.styleReady) return;
    for (const { id, filter } of bridgesBack(manifest)) l.map.setFilter(id, filter);
  }

  /** The made bridge models go with the decks; one still loading never comes. */
  function dropStructures(l: Live): void {
    l.undoStructures?.();
    l.undoStructures = null;
  }

  /**
   * On a lost context: MapLibre 6.22 keeps the lost terrain until the restored style sets its own,
   * then hands its tiles' textures to the new painter, which draws the ground into them, and it
   * comes out black. Handed back now, they go with the old painter. (MapLibre fires the same event
   * when its workers restart, with the painter alive: harmless there.)
   */
  function dropDrapes(map: MapLibreMap): void {
    map.terrain?.tileManager.releaseAllRTT();
  }

  /**
   * The centre's height changes as terrain tiles arrive or the terrain goes, and MapLibre fires no
   * `move` for it, which is all deck's picking viewport follows. One `move` a change: its own
   * listener notes the height, so the frame it asks for fires no other.
   */
  function followHeight(l: Live, map: MapLibreMap): void {
    if (l.dead || !l.overlay || map.getCenterElevation() === l.movedAtM) return;
    map.fire('move');
  }

  function isTerrainSource(id: string | undefined): boolean {
    return (TERRAIN_SOURCES as readonly (string | undefined)[]).includes(id);
  }

  // ---- the existing buildings (docs/dev/mesh-lots.md) -------------------------------------------

  /** The lot state and the mesh layer, once per map, beneath the chunk layers. */
  function addMesh(l: Live, map: MapLibreMap, m: Manifest): void {
    if (l.dead || l.map !== map || l.mesh) return;
    const runtime = createLotRuntime({ ground: l.ground });
    const mesh = new MeshLotsLayer({
      archiveUrl: m.buildingsTiles,
      meshArchiveUrl: m.meshTiles ?? null,
      ground: l.ground,
      groundUrl: m.ground ?? null,
      decksUrl: mapDecks(m)?.file ?? null,
      runtime,
      theme: l.appliedTheme,
      coarse,
      onTileLoaded: () => {
        l.buildingsTileLoaded = true;
      },
      onArchiveError: (msg) => onBuildingsError(l, msg),
      onPendingChange: (n) => {
        if (l.dead) return;
        if (n > 0) onDataLoading(l);
        else if (l.map && tilesLoaded(l.map)) clearLoading(l);
      },
      onDecks: () => {
        // a layer added again after MapLibre restarts its workers tells it again
        if (l.dead || l.ground.state === 'flat' || l.undoStructures) return;
        l.undoStructures = placeStructures({
          models: STRUCTURE_MODELS,
          runtime,
          layer: mesh,
          load: loadGlb
        });
      },
      onDecksFailed: (msg) => {
        if (l.dead) return;
        console.warn(`map decks: ${msg}; bridge roads are on the ground`);
        l.decksOut = true;
        returnBridges(l);
      },
      // The sim programs draw the timeline's buildings and /p's: their failure is the timelapse's,
      // or /p's once it has buildings to draw. They compile as the layer is added, before the
      // map's load: held until the timeline exists.
      onSimProgramError: (e) => {
        l.simProgramError = e;
        if (l.timeline) timelapseFailed(l, e);
        else if (!timelineMode) {
          console.error('[map] mesh sim programs', e);
          if (l.controller && l.controller.debugSnapshot().revision >= 0) generatedFailed(l);
        }
      }
    });
    l.runtime = runtime;
    l.mesh = mesh;
    if (pendingSlotProjects) runtime.simBuildings.setSlotProjects(pendingSlotProjects);
    map.addLayer(mesh, CHUNK_LAYERS[0]);
  }

  /**
   * After a context restore. A real context loss drops the layer with the style and the layer adds
   * itself back on the restored style's load; MapLibre's worker restart rebuilds the style the same
   * way but removes the layer as an ordinary removal, which tears it down. Either way the layer is
   * back before the chunk layers once the style has loaded (adding it again restarts its worker),
   * and deck's layer groups after it.
   */
  function restoreMesh(l: Live, map: MapLibreMap): void {
    const ensure = () => {
      if (l.dead || l.map !== map) return;
      const mesh = l.mesh;
      if (mesh && !map.getLayer(MESH_LAYER_ID)) map.addLayer(mesh, CHUNK_LAYERS[0]);
      // The rebuilt style dropped deck's layer groups too: re-sending the layers adds them back,
      // beneath the labels and so above the mesh layer.
      l.deckGroupsPending = l.deckLayers.length > 0;
      flushDeckGroups(l);
    };
    if (map.isStyleLoaded()) ensure();
    else map.once('style.load', ensure);
  }

  /** The archive or a tile failed: warned once; the message shows while no tile has loaded. */
  function onBuildingsError(l: Live, msg: string): void {
    if (l.dead) return;
    if (!l.warned.has(BUILDINGS_WARNED)) {
      l.warned.add(BUILDINGS_WARNED);
      console.warn(`[map] buildings failed: ${msg}`);
    }
    if (!l.buildingsTileLoaded) buildingsFailed = true;
  }

  // ---- the credit (docs/dev/map-interfaces.md, "The credit") ------------------------------------
  const CREDIT_OPEN = 'maplibregl-compact-show';
  const USER_MOVES = ['zoomstart', 'rotatestart', 'pitchstart'] as const;

  /**
   * MapLibre's compact control is a <details> whose <summary> is the (i); it starts open
   * (`maplibregl-compact-show`) and collapses on every `drag`. SimMap adds the rest: the toggle's
   * `aria-expanded`, the timer (from the map's load), the first user zoom, rotate or pitch,
   * `collapseCredit` and Escape.
   */
  function installCredit(l: Live, map: MapLibreMap): void {
    const el = map.getContainer().querySelector<HTMLElement>('.maplibregl-ctrl-attrib');
    const toggle = el?.querySelector<HTMLElement>('.maplibregl-ctrl-attrib-button');
    if (!el || !toggle) return;
    const isOpen = () => el.classList.contains(CREDIT_OPEN);
    const sync = () => toggle.setAttribute('aria-expanded', String(isOpen()));
    sync();
    // The class is what shows the line. The handlers below sync the toggle in the same task; this
    // catches any other change of it MapLibre makes.
    const classes = new MutationObserver(sync);
    classes.observe(el, { attributes: true, attributeFilter: ['class'] });
    const onUserMove = (e: { originalEvent?: unknown }) => {
      if (e.originalEvent) autoCollapse(l);
    };
    // MapLibre drops the class on a drag but leaves the details open: close it for real.
    const onDrag = () => {
      autoCollapse(l);
      if (!isOpen()) el.removeAttribute('open');
      sync();
    };
    // A press (pointer, Enter or Space) on the toggle, after MapLibre's own listener has toggled
    // the class: from now on only the person decides.
    const onPress = () => {
      endAuto(l);
      sync();
    };
    // A reader who has Tabbed into it is using it: it stays open.
    const onEngage = () => endAuto(l);
    // A pointer on it pauses the timer; leaving starts it again, in full (once the map has loaded).
    const onOver = () => {
      credit.over = true;
      if (credit.timer !== null) clearTimeout(credit.timer);
      credit.timer = null;
    };
    const onOut = () => {
      credit.over = false;
      if (l.loaded) startCreditTimer(l);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || !isOpen()) return;
      e.preventDefault();
      endAuto(l);
      closeCredit(l.credit);
      toggle.focus();
    };
    for (const t of USER_MOVES) map.on(t, onUserMove);
    map.on('drag', onDrag);
    toggle.addEventListener('click', onPress);
    el.addEventListener('keydown', onKey);
    el.addEventListener('focusin', onEngage);
    el.addEventListener('pointerenter', onOver);
    el.addEventListener('pointerleave', onOut);
    const credit: Credit = {
      el,
      toggle,
      auto: true,
      timer: null,
      over: false,
      sync,
      stop: () => {
        if (credit.timer !== null) clearTimeout(credit.timer);
        credit.timer = null;
        classes.disconnect();
        for (const t of USER_MOVES) map.off(t, onUserMove);
        map.off('drag', onDrag);
        toggle.removeEventListener('click', onPress);
        el.removeEventListener('keydown', onKey);
        el.removeEventListener('focusin', onEngage);
        el.removeEventListener('pointerenter', onOver);
        el.removeEventListener('pointerleave', onOut);
      },
      offMoves: () => {
        for (const t of USER_MOVES) map.off(t, onUserMove);
      }
    };
    l.credit = credit;
    // The timer starts on the map's load (startCreditTimer), so the credit shows with the map.
    if (creditShowMs <= 0) autoCollapse(l);
  }

  /**
   * On the map's load, and when a pointer leaves it: the credit's `creditShowMs`, unless it has
   * already stopped by itself or a pointer is on it.
   */
  function startCreditTimer(l: Live): void {
    const c = l.credit;
    if (!c?.auto || c.over || c.timer !== null) return;
    // Not in `l.timers`: clearLoading clears those on every idle.
    c.timer = setTimeout(() => autoCollapse(l), creditShowMs);
  }

  function closeCredit(c: Credit | null): void {
    if (!c) return;
    c.el.classList.remove(CREDIT_OPEN);
    c.el.removeAttribute('open');
    c.sync();
  }

  /** The credit no longer collapses by itself: the timer and the first-move rule end. */
  function endAuto(l: Live): void {
    const c = l.credit;
    if (!c?.auto) return;
    c.auto = false;
    c.offMoves();
    if (c.timer !== null) clearTimeout(c.timer);
    c.timer = null;
  }

  /** The one collapse by itself, unless the person has pressed the toggle first. */
  function autoCollapse(l: Live): void {
    const c = l.credit;
    if (!c?.auto) return;
    endAuto(l);
    closeCredit(c);
  }

  /**
   * Paint's strip appearing: the credit collapses even if the person opened it earlier (it would
   * cover the strip's end), unless focus is inside it. They can open it again.
   */
  export function collapseCredit(): void {
    const c = live && !live.dead ? live.credit : null;
    if (!c || c.el.contains(document.activeElement)) return;
    endAuto(live!);
    closeCredit(c);
  }

  async function onLoad(l: Live, map: MapLibreMap): Promise<void> {
    if (l.dead) return;
    l.loaded = true;
    mapState = 'ready';
    startCreditTimer(l);
    pushChunkData();
    applyTheme(theme);
    applyView();
    void startTransit(l, map);
    let MapLibreOverlay: Awaited<ReturnType<typeof loadDeck>>['MapLibreOverlay'];
    try {
      ({ MapLibreOverlay } = await loadDeck());
    } catch (e) {
      // No generated layers without deck: show the error state, drop queued updates, and
      // never fire onready.
      if (!l.dead) fail(l, e);
      return;
    }
    if (l.dead) return;
    const overlay = new MapLibreOverlay({
      interleaved: true,
      layers: [],
      // luma reports shader compile/link failures here, not to deck's onError (ruling R10).
      deviceProps: { onError: (e: Error) => onDeviceError(l, e) },
      // deck seeds its view state from the camera at addControl, then creates its luma device
      // asynchronously and follows map `move` only from its onLoad. onready (below) runs in
      // between, so a camera change there (setBottomInset, a consumer's jumpTo, a drag) left
      // deck's picking viewport behind until the next move. onDeviceInitialized runs in the same
      // synchronous turn as deck's onLoad, so one `move` after that turn resyncs deck. (Not
      // onLoad: the overlay wraps it, and a later setProps would replace the wrapper.)
      onDeviceInitialized: () =>
        queueMicrotask(() => {
          if (!l.dead && l.map === map) map.fire('move');
        })
    });
    map.addControl(overlay);
    l.overlay = overlay;
    const remount = readyFired;
    if (timelineMode) {
      // Timeline mode outlives a remount: no GeneratedController; the timeline one replaces it.
      void enterTimeline(l, remount);
    } else {
      const controller = new GeneratedController(
        {
          ...controllerDeps(l, map, overlay),
          now: () => performance.now(),
          reducedMotion: () => matchMedia('(prefers-reduced-motion: reduce)').matches,
          buildings: () => l.runtime?.simBuildings ?? null
        },
        // Generated and overlay layers draw beneath the basemap labels (§4.4, ruling 2026-10-11).
        firstSymbolLayerId(map.getStyle())
      );
      l.controller = controller;
      const queued = pendingApplies;
      pendingApplies = [];
      if (overlayLayers.length > 0) controller.setOverlayLayers(overlayLayers);
      if (queued.length > 0) generatedFailed(l);
      for (const u of queued) controller.apply(u);
      // Remount (new manifest): the old generated state went with the old map.
      if (remount && queued.length === 0) resyncCb?.();
    }
    if (remount) return;
    readyFired = true;
    onready?.(handle);
  }

  /** The deps both controllers share. Demolition writes the simulation's say in the lot state. */
  function controllerDeps(
    l: Live,
    map: MapLibreMap,
    overlay: MapLibreOverlay
  ): Omit<ControllerDeps, 'now' | 'reducedMotion' | 'buildings'> {
    return {
      setLayers: (layers) => {
        l.deckLayers = layers;
        overlay.setProps({ layers });
        // Deck adds a new layer group only while the style reports loaded; any loading tile or
        // GeoJSON setData (transit, chunk status) makes it report not loaded. Retry on load.
        l.deckGroupsPending = !map.isStyleLoaded();
      },
      setReplaced: (id) => l.runtime?.control.sim.set(id, { view: 'cleared' }),
      clearReplaced: (id) => l.runtime?.control.sim.reset(id),
      raf: (cb) => requestAnimationFrame(cb),
      cancelRaf: (h) => cancelAnimationFrame(h),
      onResyncNeeded: () => resyncCb?.()
    };
  }

  /**
   * Timeline mode, once the overlay exists (§4.1 "Mode"): loads the timelapse module, replaces the
   * GeneratedController with a TimelineController and hands it the stored day, lookups, overlay
   * layers and queued updates. `remount`: a new map in timeline mode, which asks for a resync
   * when nothing is queued, as the generated path does.
   */
  async function enterTimeline(l: Live, remount: boolean): Promise<void> {
    const { map, overlay } = l;
    if (l.dead || l.timeline || l.timelineLoading || !map || !overlay) return;
    l.timelineLoading = true;
    let mods: Awaited<ReturnType<typeof loadTimelapse>>;
    try {
      mods = await loadTimelapse();
    } catch (e) {
      l.timelineLoading = false;
      if (l.dead) return;
      // fail() removes the map: stop a GeneratedController still running from editor use.
      l.controller?.destroy();
      l.controller = null;
      fail(l, e); // drops the queued timelines
      return;
    }
    l.timelineLoading = false;
    if (l.dead || l.map !== map) return;
    const [{ StageBarLayer, HaloLayer, LotLooksLayer }, { TimelineController }] = mods;
    const { log, WebMercatorViewport } = mods[2];
    // Only one controller emits to the overlay. The generated one's hides go with it: the
    // timeline hides lots by its lot days and writes no lot state.
    if (l.controller) l.runtime?.control.sim.resetAll();
    l.controller?.destroy();
    l.controller = null;
    const timeline = new TimelineController(
      {
        ...controllerDeps(l, map, overlay),
        StageBarLayer,
        HaloLayer,
        LotLooksLayer,
        ground: l.ground,
        buildings: () => l.runtime?.simBuildings ?? null,
        repaint: () => map.triggerRepaint(),
        // The debug snapshot's camera, read on demand only.
        debugView: () => debugViewOf(map, WebMercatorViewport)
      },
      l.appliedTheme,
      firstSymbolLayerId(map.getStyle())
    );
    l.timeline = timeline;
    if (l.simProgramError) return timelapseFailed(l, l.simProgramError);
    watchCompileErrors(l);
    overlay.setProps({
      // Other layers keep deck's default (deck.ts defaultProps.onError).
      onError: (e: Error, layer?: Layer) => {
        if (layer && TIMELINE.test(layer.id)) timelapseFailed(l, e);
        else log.error(e.message, e.cause)();
      }
    });
    if (pendingDay !== null) timeline.setTime(pendingDay);
    timeline.setHalos(pendingHalos);
    timeline.setBarMode(pendingBarMode);
    if (pendingLotLooks) timeline.setLotLooks(pendingLotLooks, true);
    if (pendingLookups) {
      try {
        timeline.setLookups(pendingLookups);
      } catch (e) {
        console.error('[map] timeline lookups rejected', e);
        pendingLookups = null;
      }
    }
    timeline.setOverlayLayers(overlayLayers); // also replaces any generated layers
    const queued = pendingTimeline;
    pendingTimeline = [];
    for (const u of queued) {
      try {
        timeline.apply(u);
      } catch (e) {
        console.error('[map] queued timeline update rejected', e);
      }
    }
    if (remount && queued.length === 0) resyncCb?.();
  }

  /** luma device errors: logged as before, except in timeline mode (§4.8 "Errors"). */
  function onDeviceError(l: Live, e: Error): boolean {
    if (!timelineMode || l.dead) return false;
    timelapseFailed(l, e);
    return true;
  }

  /**
   * luma 9.4.2 throws a shader compile error inside its un-awaited link-status check
   * (webgl-shared-render-pipeline.ts:89, :101), so it surfaces only as an unhandled rejection
   * (ruling R13). Installed in timeline mode only; removed in teardown.
   */
  function watchCompileErrors(l: Live): void {
    if (l.onRejection) return;
    l.onRejection = (e: PromiseRejectionEvent) => {
      const r: unknown = e.reason;
      if (!(r instanceof Error) || !/during compilation of/.test(r.message)) return;
      e.preventDefault();
      timelapseFailed(l, r);
    };
    addEventListener('unhandledrejection', l.onRejection);
  }

  /**
   * /p (no timeline) once it has generated buildings to draw: when the mesh's sim programs failed
   * (logged as they fail) they cannot draw, so the error state shows, as the timeline's failure
   * does (M11). A page that goes on to a timeline before that fails as the timeline.
   */
  function generatedFailed(l: Live): void {
    if (l.dead || !l.simProgramError || timelineMode || !l.loaded) return;
    l.generatedFailed = true;
    mapState = 'error';
  }

  /** The timelapse shader failed: log once, stop the timeline and keep the error state. */
  function timelapseFailed(l: Live, e: unknown): void {
    if (l.dead || l.timelineFailed) return;
    l.timelineFailed = true;
    console.error('[map] timelapse shader', e);
    // The destroyed controller stays in place, so later handle calls are no-ops.
    l.timeline?.destroy();
    l.deckLayers = [];
    l.overlay?.setProps({ layers: [] });
    mapState = 'error';
  }

  function teardown(l: Live): void {
    l.dead = true;
    l.ground.close();
    stopTerrainTimer(l);
    unobserveFootprint();
    // A remount or error state has no controls until the next map exists: the inset only.
    publishFootprint(0, bottomInset);
    for (const t of l.timers) clearTimeout(t);
    l.timers.clear();
    l.credit?.stop(); // its timer too
    l.credit = null;
    if (l.pickRaf !== null) cancelAnimationFrame(l.pickRaf);
    if (l.chunkRaf !== null) cancelAnimationFrame(l.chunkRaf);
    l.transitIdle?.();
    l.transitIdle = null;
    l.transit = null;
    l.carGeo = null;
    l.controller?.destroy();
    l.timeline?.destroy();
    if (l.onRejection) removeEventListener('unhandledrejection', l.onRejection);
    l.onRejection = null;
    l.overlay?.finalize();
    dropStructures(l);
    // Before the map goes: a layer waiting to add itself back after a context loss never does.
    l.mesh?.dispose();
    l.map?.remove();
    l.controller = null;
    l.timeline = null;
    l.overlay = null;
    l.mesh = null;
    l.runtime = null;
    l.map = null;
    if (live === l) live = null;
    chunkStatuses.clear(); // statuses belong to this manifest's chunks; a remount starts clean
    hovered = null;
    reqSeq++;
    shown = null;
    unreportHover();
    loadingBar = false;
    loadingSlow = false;
    buildingsFailed = false;
  }

  function unsupported(l: Live): void {
    if (l.dead) return;
    l.ground.close();
    stopTerrainTimer(l);
    l.map?.remove();
    l.map = null;
    mapState = 'unsupported';
    publishFootprint(0, bottomInset);
    if (unsupportedFired) return;
    unsupportedFired = true;
    root?.dispatchEvent(new CustomEvent('mapunsupported', { bubbles: true }));
  }

  function fail(l: Live, e: unknown): void {
    console.error('[map] failed to start', e);
    l.ground.close();
    stopTerrainTimer(l);
    if (l.chunkRaf !== null) cancelAnimationFrame(l.chunkRaf);
    l.chunkRaf = null;
    dropStructures(l);
    l.mesh?.dispose();
    l.mesh = null;
    l.map?.remove();
    l.map = null;
    pendingApplies = [];
    pendingTimeline = [];
    unobserveFootprint();
    publishFootprint(0, bottomInset);
    mapState = 'error';
  }

  function later(l: Live, ms: number, fn: () => void): ReturnType<typeof setTimeout> {
    const t = setTimeout(() => {
      l.timers.delete(t);
      if (!l.dead) fn();
    }, ms);
    l.timers.add(t);
    return t;
  }

  // ---- map state --------------------------------------------------------------------------------

  /** Sets MapLibre's handlers from panEnabled; the only place that does. */
  function applyInteraction(): void {
    const m = live?.map;
    if (!m) return;
    m.scrollZoom.enable();
    m.boxZoom.enable();
    m.doubleClickZoom.enable();
    m.keyboard.enable();
    m.touchZoomRotate.enable();
    m.touchPitch.enable();
    if (panEnabled) {
      m.dragPan.enable();
      m.dragRotate.enable();
      m.touchZoomRotate.enableRotation();
    } else {
      m.dragPan.disable();
      m.dragRotate.disable();
      m.touchZoomRotate.disableRotation();
    }
  }

  function applyTheme(t: Theme): void {
    const l = live;
    const map = l?.map;
    if (!l || !map || !l.loaded) return;
    if (l.appliedTheme !== t) {
      l.paintDiff ??= themePaintDiff(manifest);
      for (const [id, prop, v] of l.paintDiff[t]) {
        if (map.getLayer(id)) map.setPaintProperty(id, prop as PaintProp, v as PaintValue);
      }
      if (map.getTerrain()) repaintGround(map);
      l.mesh?.setTheme(t);
      map.setSky(skySpec(t));
      l.appliedTheme = t;
    }
    l.timeline?.setTheme(t);
  }

  /** Coalesced: at most one chunk-status setData per animation frame. */
  function pushChunkData(): void {
    const l = live;
    if (!l?.loaded || !l.map || l.chunkRaf !== null) return;
    l.chunkRaf = requestAnimationFrame(() => {
      l.chunkRaf = null;
      if (l.dead || !l.map) return;
      const src = l.map.getSource(CHUNK_SOURCE) as GeoJSONSource | undefined;
      src?.setData(chunkStatusCollection(manifest.chunks, chunkStatuses));
    });
  }

  /** Transit spec §6.3: layer visibility from the view prefs; re-run after every (re)load. */
  function applyView(): void {
    const l = live;
    const map = l?.loaded ? l.map : null;
    if (!map) return;
    const v = view ?? DEFAULT_VIEW;
    const set = (id: string, on: boolean) => {
      if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
    };
    set(TRANSIT_ACCESS_LAYER, v.transitAccess);
    for (const id of TRANSIT_STOP_LAYERS) set(id, v.transitStops);
    // Only a page that feeds the zones' values (/sim) shows the cars layer: the prefs record is
    // shared, so Paint gets the choice too.
    const cars = v.carsPerHousehold === true && carZones !== undefined;
    set(CARS_LAYER, cars);
    l!.carsShown = cars;
    if (cars && !l!.carsRequested) void startCars(l!, map);
    else if (cars) pushCarZones();
    if (!v.transitStops && shown?.hit.kind === 'stop') clearShown();
  }

  /**
   * Car-ownership Task 12: the zones' polygons load the first time the layer is turned on, then the
   * source follows `carZones`. Warning-only, like transit: a failure leaves the layer empty.
   */
  async function startCars(l: Live, map: MapLibreMap): Promise<void> {
    const url = manifest.scenarios?.fzp.carZones;
    if (!url || !map.getSource(CARS_SOURCE)) return;
    l.carsRequested = true;
    let geo: FeatureCollection;
    try {
      geo = await (fetchCarZones ?? loadCarZones)(url);
    } catch (e) {
      console.warn('[map] car zones unavailable', e);
      // The next turn-on tries again.
      if (l.map === map) l.carsRequested = false;
      return;
    }
    if (l.dead || l.map !== map) return;
    l.carGeo = geo;
    l.carsPushed = undefined;
    pushCarZones();
  }

  /**
   * The cars source from the zones and `carZones` (the playhead month's); empty without values.
   * Nothing while the layer is off (turning it on pushes), nor for the values already there.
   */
  function pushCarZones(): void {
    const l = live;
    const map = l?.loaded ? l.map : null;
    if (!l || !map || !l.carGeo || !l.carsShown || l.carsPushed === carZones) return;
    l.carsPushed = carZones;
    const src = map.getSource(CARS_SOURCE) as GeoJSONSource | undefined;
    src?.setData(
      carZones ? zonesCollection(l.carGeo, carZones) : { type: 'FeatureCollection', features: [] }
    );
  }

  function onIdle(fn: () => void): () => void {
    if (typeof requestIdleCallback === 'function') {
      const h = requestIdleCallback(fn, { timeout: 2000 });
      return () => cancelIdleCallback(h);
    }
    const h = setTimeout(fn, 0);
    return () => clearTimeout(h);
  }

  /** Transit spec §5.3/§6.1: stops right away, the access grid in an idle callback. */
  async function startTransit(l: Live, map: MapLibreMap): Promise<void> {
    const url = manifest.transit;
    if (!url) return;
    let t: TransitView;
    try {
      t = transitView(await (fetchTransit ?? loadTransitNetwork)(url));
    } catch (e) {
      console.warn('[map] transit data unavailable', e);
      return;
    }
    // A teardown or start-up failure (fail() drops the map) while the network loaded.
    if (l.dead || l.map !== map) return;
    // Transit is warning-only: a failure here leaves that layer empty and the map ready.
    try {
      (map.getSource(TRANSIT_STOPS_SOURCE) as GeoJSONSource | undefined)?.setData(
        stopsCollection(t)
      );
      l.transit = t;
    } catch (e) {
      console.warn('[map] transit data unavailable', e);
      return;
    }
    l.transitIdle = onIdle(() => {
      l.transitIdle = null;
      if (l.dead || l.map !== map) return;
      try {
        const grid = buildAccessGrid(t.net, DEFAULT_TRANSIT_PARAMS, SF_GRID_BBOX, t.service);
        (map.getSource(TRANSIT_ACCESS_SOURCE) as GeoJSONSource | undefined)?.setData(
          accessCollection(grid)
        );
      } catch (e) {
        console.warn('[map] transit data unavailable', e);
      }
    });
  }

  /** Re-sends the deck layers once the style is loaded, so deck adds the groups it skipped. */
  function flushDeckGroups(l: Live): void {
    if (!l.deckGroupsPending || l.dead || !l.overlay || !l.map?.isStyleLoaded()) return;
    l.deckGroupsPending = false;
    l.overlay.setProps({ layers: l.deckLayers });
  }

  /**
   * MapLibre's areTilesLoaded, false while the style is gone (a context loss destroys it until the
   * restored style loads; areTilesLoaded then throws).
   */
  function tilesLoaded(map: MapLibreMap): boolean {
    return (
      !!(map as unknown as { style?: { tileManagers?: object } }).style?.tileManagers &&
      map.areTilesLoaded()
    );
  }

  function onDataLoading(l: Live): void {
    if (l.loadTimer !== null || loadingBar) return;
    l.loadTimer = later(l, 300, () => {
      l.loadTimer = null;
      if (!l.map || (tilesLoaded(l.map) && !l.mesh?.stats().pending)) return;
      loadingBar = true;
      later(l, 1700, () => {
        if (loadingBar) loadingSlow = true;
      });
    });
  }

  /**
   * The terrain failed with no heights yet: ask again in a while, or go flat. Both sources and every
   * tile of theirs report the same failure, so the first starts the wait and the rest say nothing.
   */
  function onTerrainFailure(l: Live, msg: string): void {
    if (l.terrainTimer !== null) return;
    const waitMs = terrainWaitMs(l.terrainAsked, msg);
    if (waitMs === null) return l.ground.fail(`terrain failed: ${msg}`);
    l.terrainTimer = setTimeout(() => {
      l.terrainTimer = null;
      l.terrainAsked++;
      askTerrainAgain(l);
    }, waitMs);
  }

  /** From the archive's header on: pmtiles keeps a failed read of it for as long as the archive. */
  function askTerrainAgain(l: Live): void {
    for (const id of TERRAIN_SOURCES) {
      const source = l.map?.getSource<RasterDEMTileSource>(id);
      if (!source?.url || !Archive) continue;
      if (id === TERRAIN_SOURCES[0])
        protocol?.add(new Archive(source.url.slice('pmtiles://'.length)));
      source.setUrl(source.url);
    }
  }

  function stopTerrainTimer(l: Live): void {
    if (l.terrainTimer !== null) clearTimeout(l.terrainTimer);
    l.terrainTimer = null;
  }

  function clearLoading(l: Live): void {
    for (const t of l.timers) clearTimeout(t);
    l.timers.clear();
    l.loadTimer = null;
    loadingBar = false;
    loadingSlow = false;
  }

  function onMapError(l: Live, e: MapErrorEvent): void {
    if (l.dead) return;
    const err = e.error as Error | undefined;
    const msg = err?.message ?? '';
    if (!l.loaded && /webgl/i.test(msg)) return unsupported(l);
    const sourceId = (e as { sourceId?: string }).sourceId;
    if (isTerrainSource(sourceId)) {
      if (l.ground.state === 'flat') return;
      // Once a tile has given heights the archive is good: a tile that fails is only a warning.
      if (!l.terrainTileLoaded) return onTerrainFailure(l, msg);
    }
    if (sourceId) {
      if (!l.warned.has(sourceId)) {
        l.warned.add(sourceId);
        console.warn(`[map] source "${sourceId}" failed: ${msg}`);
      }
      return;
    }
    console.error('[map]', err ?? e);
  }

  /**
   * The worker opens the archive afresh and asks again for the tiles that failed. The lot state is
   * the layer's, not the tiles': every cleared lot and assigned model stays as it is.
   */
  function retryBuildings(): void {
    const l = live;
    if (!l?.mesh) return;
    buildingsFailed = false;
    l.warned.delete(BUILDINGS_WARNED);
    l.buildingsTileLoaded = false;
    l.mesh.retry();
  }

  function resetView(): void {
    const m = live?.map;
    if (m && container) m.jumpTo(defaultFrame(container.clientWidth));
  }

  // ---- picking (spec §4.7) ----------------------------------------------------------------------

  /** The drawn ground at a canvas point; no frame of the mesh layer yet: none, on a lifted map. */
  function groundOf(l: Live, x: number, y: number): PixelGround | null {
    return l.map && drawnGroundAt(l.map, x, y, (p) => l.mesh?.clipOf(p) ?? null);
  }

  /** Deck's pick, the ground under the pixel in front of what it hides. */
  function deckPick(l: Live, x: number, y: number, ground: PixelGround | null) {
    const { view } = l.ground;
    view.pressed = ground ?? undefined;
    try {
      return l.overlay?.pickObject({ x, y, radius: 2 });
    } finally {
      view.pressed = undefined;
    }
  }

  function pickAt(l: Live, x: number, y: number): PickResult {
    const map = l.map;
    if (!map || !l.loaded) return null;
    // On a flat map no ground hides anything.
    const ground = l.ground.state === 'flat' ? null : groundOf(l, x, y);
    // The mesh layer's one pick: the nearest of a surveyed lot, a sim part, a project model, a moved
    // lot look or a bridge deck, which hides what is under it and is nothing to press itself.
    let picked: MeshHit | null | undefined;
    const inMesh = () =>
      picked === undefined ? (picked = l.mesh?.pick(x, y, ground) ?? null) : picked;
    const onBridge = () => inMesh()?.kind === 'deck';
    // A stop wins over all but a bridge deck. queryRenderedFeatures skips hidden layers.
    if (l.transit && map.getZoom() >= STOP_TOOLTIP_MIN_ZOOM) {
      const layers = TRANSIT_STOP_LAYERS.filter((id) => map.getLayer(id));
      const f = layers.length
        ? map.queryRenderedFeatures(
            [
              [x - STOP_HIT_PX, y - STOP_HIT_PX],
              [x + STOP_HIT_PX, y + STOP_HIT_PX]
            ],
            { layers }
          )[0]
        : undefined;
      const i = f?.properties?.i;
      if (typeof i === 'number' && !onBridge())
        return { hit: { kind: 'stop', lines: stopTooltipLines(l.transit, i) }, cell: null };
    }
    const info = deckPick(l, x, y, ground);
    const fromMesh = (): PickResult => {
      const m = inMesh();
      if (m?.kind === 'sim') {
        const row = l.runtime?.simBuildings.rowHit(m.row) ?? null;
        // /p's generated building: the generated card. A timeline row: its project.
        if (row?.kind === 'generated')
          return { hit: { kind: 'generated', ...row.meta }, cell: null };
        return l.timeline && row?.projectId
          ? { timeline: { projectId: row.projectId, ...row.meta } }
          : null;
      }
      // A moved lot look (sand, slab, stalled floors): the nearest fragment won, so it stands in
      // front of anything else at the pixel.
      if (m?.kind === 'look') {
        const lot = l.runtime?.simBuildings.lookHit(m.record) ?? null;
        return lot ? { lot } : null;
      }
      if (m?.kind !== 'lot') return null;
      const at = ground?.lngLat ?? (map.unproject([x, y]).toArray() as [number, number]);
      const cell = cellAt(manifest.chunks, at);
      const status = cell === null ? 'unknown' : (chunkStatuses.get(cell) ?? 'unknown');
      // No hidden set: the mesh never picks a cleared or hidden lot (the lot days and the
      // controller's hides are cleared lots, §4.5 "Picking").
      const feature = { properties: { parcelId: m.parcelId ?? '', heightM: m.heightM, hs: m.hs } };
      const hit = resolveExistingHit([feature], NO_HIDDEN, () => status);
      return hit ? { hit, cell } : null;
    };
    // A deck lot look (the history page): its record's project and lot. Deck draws the marks, tags,
    // lines and the wire (the mesh the sand, slabs and stalled floors). The overlay's pick has no
    // MapLibre depth but the ground's at this pixel (PressedGroundLayer), so a flat look on the
    // ground (an outline, the tape) loses to whatever the mesh draws at the pixel; marks and tags
    // (drawn over buildings), the floor lines and the unbuilt outline (lines in the air) win.
    if (info?.layer && l.timeline) {
      const lot = l.timeline.lotLookup(info.layer.id, info.index);
      if (lot) {
        if (l.timeline.lotWinsOverBuildings(info.index)) return { lot };
        return onBridge() ? null : (fromMesh() ?? { lot });
      }
    }
    return fromMesh();
  }

  /**
   * Routes a pick (§4.8): with `timelinePick` set, timeline parts go to it and suppress SimMap's
   * own surface. A miss reports `{ projectId: null, kind }` (§4.8.1): every tap or click miss
   * sends a tap miss and leaves `hoverReported` alone; a hover miss is sent once, only after a
   * hover hit. Without it, a part shows the generated tooltip or card. Everything else presents as
   * in the editor. With `tapCards` off a tap presents nothing (it is still reported).
   */
  function deliver(kind: PickKind, x: number, y: number, r: PickResult): void {
    const surface: Surface = kind === 'hover' ? 'tooltip' : 'card';
    // Without tap cards a tap shows nothing of SimMap's own; it is still reported.
    const show = kind === 'hover' || (kind === 'tap' && tapCards);
    const report = timelinePick;
    if (r && 'lot' in r) {
      // Only `timelinePick` reads a lot look; SimMap has no card of its own for one.
      if (report) {
        if (shown?.surface === surface) clearShown();
        if (kind === 'hover') hoverReported = true;
        report({ ...r.lot, x, y, kind: kind === 'hover' ? 'hover' : 'tap' });
      } else if (show || kind === 'click') present(surface, x, y, null);
      return;
    }
    if (r && 'timeline' in r) {
      const { projectId, parcelId, typology, stories, units, existingUnits } = r.timeline;
      if (report) {
        if (shown?.surface === surface) clearShown();
        if (kind === 'hover') hoverReported = true;
        report({ projectId, parcelId, x, y, kind: kind === 'hover' ? 'hover' : 'tap' });
        return;
      }
      const hit = { kind: 'generated', parcelId, typology, stories, units, existingUnits } as const;
      if (show || kind === 'click') present(surface, x, y, { hit, cell: null });
      return;
    }
    if (report) {
      if (kind !== 'hover') report({ projectId: null, kind: 'tap' });
      else if (hoverReported) {
        hoverReported = false;
        report({ projectId: null, kind: 'hover' });
      }
    }
    if (show) present(surface, x, y, r);
  }

  /** A pointer left the parts with nothing new under it (leave, suppression, movestart, teardown):
   *  one hover miss. */
  function unreportHover(): void {
    if (!hoverReported) return;
    hoverReported = false;
    timelinePick?.({ projectId: null, kind: 'hover' });
  }

  function present(
    surface: Surface,
    x: number,
    y: number,
    r: { hit: TooltipHit; cell: string | null } | null
  ): void {
    if (!r) {
      hovered = null;
      reqSeq++;
      if (shown?.surface === surface) shown = null;
      return;
    }
    let hit = r.hit;
    if (hit.kind === 'existing' && hit.parcelId !== null) {
      if (hovered?.parcelId !== hit.parcelId) {
        hovered = { parcelId: hit.parcelId, cell: r.cell, summary: null };
        requestSummary(hit.parcelId);
      }
      hit = { ...hit, summary: hovered.summary };
    } else {
      hovered = null;
      reqSeq++;
    }
    shown = { surface, x, y, hit };
  }

  function requestSummary(parcelId: ParcelId): void {
    const seq = ++reqSeq;
    const req = requestParcelSummary;
    if (!req) return;
    req(parcelId).then(
      (summary) => {
        if (seq !== reqSeq || hovered?.parcelId !== parcelId) return;
        hovered.summary = summary;
        if (shown?.hit.kind === 'existing' && shown.hit.parcelId === parcelId) {
          shown = { ...shown, hit: { ...shown.hit, summary } };
        }
      },
      () => {}
    );
  }

  function clearShown(): void {
    hovered = null;
    reqSeq++;
    shown = null;
  }

  function canvasPoint(map: MapLibreMap, e: PointerEvent): { x: number; y: number } {
    const r = map.getCanvas().getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  function onPointerMove(e: PointerEvent): void {
    const l = live;
    const map = l?.map;
    if (!l || !map || e.pointerType === 'touch') return;
    // `e.buttons` is live per event, so it covers a brush stroke (pan disabled + pointer down)
    // without trusting a down-counter that a release outside the map would leave stale.
    const off = e.target !== map.getCanvas() || e.buttons !== 0;
    l.pointer = off ? null : canvasPoint(map, e);
    // While the camera moves the point is only kept: moveend picks there.
    if (off || l.moving) {
      if (shown?.surface === 'tooltip') clearShown();
      unreportHover();
      return;
    }
    hoverSoon(l);
  }

  /** A hover pick at `l.pointer` on the next frame; requests within one frame share it. */
  function hoverSoon(l: Live): void {
    if (l.pickRaf !== null) return;
    l.pickRaf = requestAnimationFrame(() => {
      l.pickRaf = null;
      const p = l.pointer;
      if (l.dead || l.moving || !p) return;
      deliver('hover', p.x, p.y, pickAt(l, p.x, p.y));
    });
  }

  function onPointerLeave(): void {
    if (live) live.pointer = null;
    if (shown?.surface === 'tooltip') clearShown();
    unreportHover();
  }

  /** A tap: under TAP_PX of movement and TAP_MS of time since its pointerdown (§4.7). */
  function isTap(from: { x: number; y: number; t: number }, p: { x: number; y: number }): boolean {
    return Math.hypot(p.x - from.x, p.y - from.y) < TAP_PX && performance.now() - from.t < TAP_MS;
  }

  function onPointerDown(e: PointerEvent): void {
    const l = live;
    const map = l?.map;
    if (!l || !map) return;
    l.pointer = null; // a press (a drag, a stroke, a touch) is no resting mouse
    if (e.pointerType !== 'touch') {
      // Mouse/pen clicks pick only for timelinePick (§4.8); the editor ignores them.
      if (!timelinePick || e.button !== 0 || e.target !== map.getCanvas()) {
        l.click = null;
      } else l.click = { id: e.pointerId, ...canvasPoint(map, e), t: performance.now() };
      return;
    }
    l.touches++;
    const p = canvasPoint(map, e);
    l.tap =
      l.touches === 1 && e.target === map.getCanvas()
        ? { id: e.pointerId, x: p.x, y: p.y, t: performance.now() }
        : null;
  }

  function onPointerUp(e: PointerEvent): void {
    const l = live;
    const map = l?.map;
    if (!l || !map) return;
    if (e.pointerType !== 'touch') {
      // Released on the canvas, the mouse rests there: a drag-pan's moveend picks under it.
      if (e.target === map.getCanvas() && e.buttons === 0) l.pointer = canvasPoint(map, e);
      const click = l.click;
      l.click = null;
      if (!click || click.id !== e.pointerId || !timelinePick || !panEnabled) return;
      const p = canvasPoint(map, e);
      if (isTap(click, p)) deliver('click', p.x, p.y, pickAt(l, p.x, p.y));
      return;
    }
    l.touches = Math.max(0, l.touches - 1);
    const tap = l.tap;
    if (!tap || tap.id !== e.pointerId) return;
    l.tap = null;
    if (!panEnabled) return;
    const p = canvasPoint(map, e);
    if (!isTap(tap, p)) return;
    deliver('tap', p.x, p.y, pickAt(l, p.x, p.y));
  }

  function onPointerCancel(e: PointerEvent): void {
    const l = live;
    if (l && e.pointerType !== 'touch') l.click = null;
    if (!l || e.pointerType !== 'touch') return;
    l.touches = Math.max(0, l.touches - 1);
    l.tap = null;
  }
</script>

<svelte:head>
  <!-- eslint-disable-next-line svelte/no-at-html-tags -- constant CSS built from TOKENS -->
  {@html DEFAULT_TOKENS_CSS}
</svelte:head>

<!-- The brief and spec §4.1 require the explicit role. -->
<!-- svelte-ignore a11y_no_redundant_roles -->
<section
  bind:this={root}
  bind:clientWidth={vw}
  bind:clientHeight={vh}
  role="region"
  aria-label="3D map of San Francisco"
  data-testid="map-root"
  data-state={mapState}
  class="sim-map relative h-full w-full overflow-hidden"
  style={rootStyle}
>
  <!-- Passive pointer observers for picking; MapLibre's canvas owns the interaction. -->
  <!-- Sized with h-full/w-full, not absolute+inset-0: MapLibre adds .maplibregl-map
       (position: relative, unlayered CSS), which beats Tailwind's layered .absolute and would
       collapse the container to 0 px high (the canvas then falls back to 300 px). -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    bind:this={container}
    class="h-full w-full"
    onpointermove={onPointerMove}
    onpointerleave={onPointerLeave}
    onpointerdown={onPointerDown}
    onpointerup={onPointerUp}
    onpointercancel={onPointerCancel}
  ></div>

  {#if mapState === 'loading'}
    <p
      aria-live="polite"
      class="pointer-events-none absolute inset-0 flex items-center justify-center text-sm"
      style="color: var(--map-label)"
    >
      Loading map…
    </p>
  {/if}
  <noscript>
    <p class="absolute inset-x-0 top-1/2 mt-6 text-center text-sm" style="color: var(--map-label)">
      The map needs JavaScript and WebGL 2.
    </p>
  </noscript>

  {#if loadingBar}
    <div aria-hidden="true" class="sim-map-bar pointer-events-none absolute inset-x-0 top-0 z-10">
      <div class="sim-map-bar-fill"></div>
    </div>
  {/if}
  <p class="sr-only" aria-live="polite">{loadingSlow ? 'Loading buildings…' : ''}</p>

  <!-- The failure messages: one column at the top centre of the map the dock leaves uncovered
       (`--dock-w`, published by the Dock from md, as the notice stack centres), below the page's
       notices when they overlay the map (`--notice-pills-bottom`, published by NoticePills from
       md), so neither covers the other. Parcels' one line is a chip, buildings' sentence a card;
       both keep the map palette. The column's top offset is its padding,
       so its border box (which publishes `--map-chips-bottom`) moves with the notices; see
       map-interfaces.md. -->
  <div
    bind:this={chipsCol}
    data-testid="sim-map-chips"
    class="sim-map-chip pointer-events-none absolute top-0 z-10 flex w-max -translate-x-1/2 flex-col items-center gap-2"
    style:padding-top="calc(var(--notice-pills-bottom, 0px) + 0.5rem)"
  >
    {#if chunkError && mapState === 'ready'}
      <div
        role="status"
        class="sim-map-panel pointer-events-auto flex w-max max-w-full items-center gap-1 rounded-full pl-4 text-sm"
      >
        <span>Some parcels didn't load —</span>
        <button
          type="button"
          class="min-h-6 min-w-6 rounded-full px-3 font-semibold underline"
          onclick={() => onRetryChunks?.()}
        >
          Retry
        </button>
      </div>
    {/if}

    {#if buildingsFailed && mapState === 'ready'}
      <div
        role="status"
        class="sim-map-panel pointer-events-auto flex w-max max-w-full items-center gap-1 rounded-lg pl-4 text-sm"
      >
        <span>Existing buildings couldn't load.</span>
        <button
          type="button"
          class="min-h-6 min-w-6 shrink-0 rounded-lg px-3 font-semibold underline"
          aria-label="Retry existing buildings"
          onclick={retryBuildings}
        >
          Retry
        </button>
      </div>
    {/if}
  </div>

  {#if coarse && mapState === 'ready'}
    <button
      type="button"
      aria-label="Reset view"
      class="sim-map-reset absolute z-10 flex size-[29px] items-center justify-center rounded-md"
      onclick={resetView}
    >
      <svg aria-hidden="true" viewBox="0 0 24 24" width="22" height="22" fill="none">
        <circle cx="12" cy="12" r="7" stroke="currentColor" stroke-width="2" />
        <circle cx="12" cy="12" r="2" fill="currentColor" />
        <path d="M12 2v3M12 19v3M2 12h3M19 12h3" stroke="currentColor" stroke-width="2" />
      </svg>
    </button>
  {/if}

  {#if shown && lines && tipPos && shown.surface === 'tooltip'}
    <div
      role="tooltip"
      bind:offsetWidth={tw}
      bind:offsetHeight={th}
      class="sim-map-panel pointer-events-none absolute z-20 max-w-xs rounded-md px-3 py-2 text-xs"
      style="left: {tipPos.left}px; top: {tipPos.top}px"
    >
      <p class="font-semibold">{lines[0]}</p>
      <p>{lines[1]}</p>
      {#if lines[2]}<p>{lines[2]}</p>{/if}
    </div>
  {/if}

  {#if shown && lines && shown.surface === 'card'}
    <div
      aria-live="polite"
      class="sim-map-panel sim-map-card absolute z-20 flex items-center gap-2 rounded-lg py-2 pl-4 text-sm"
    >
      <div class="min-w-0 flex-1">
        <p class="font-semibold">{lines[0]}</p>
        <p>{lines[1]}</p>
        {#if lines[2]}<p>{lines[2]}</p>{/if}
      </div>
      <button
        type="button"
        class="min-h-6 min-w-6 shrink-0 rounded-lg px-3 font-semibold"
        onclick={clearShown}
      >
        Close
      </button>
    </div>
  {/if}

  {#if mapState === 'unsupported'}
    <div role="alert" class="absolute inset-0 z-30 flex items-center justify-center p-4">
      <div class="sim-map-panel max-w-md rounded-lg p-6">
        <h2 class="mb-2 text-lg font-semibold">This map needs WebGL 2</h2>
        <p class="text-sm">
          Your browser or device has WebGL turned off or unavailable. You can still read the
          scoreboard and share links. Try a current version of Firefox, Chrome, Safari or Edge with
          hardware acceleration enabled.
        </p>
      </div>
    </div>
  {/if}

  {#if mapState === 'context-lost' || mapState === 'error'}
    <div role="alert" class="absolute inset-0 z-30 flex items-center justify-center p-4">
      <div class="sim-map-panel flex max-w-md flex-col items-center gap-3 rounded-lg p-6">
        <p class="text-sm">
          {mapState === 'context-lost'
            ? "The map's graphics stopped. Reload the page to continue."
            : "The map couldn't load. Reload the page to try again."}
        </p>
        <button
          type="button"
          class="min-h-6 min-w-6 rounded-lg px-4 font-semibold underline"
          onclick={() => location.reload()}
        >
          Reload
        </button>
      </div>
    </div>
  {/if}
</section>

<style>
  .sim-map {
    background: var(--map-land);
  }
  .sim-map-panel {
    background: var(--map-land);
    color: var(--map-label);
    border: 1px solid var(--map-existing);
    box-shadow: 0 1px 4px rgb(0 0 0 / 0.2);
  }
  /* Centred right of the dock (0 without one), within 16 px of the map's edges either side. */
  .sim-map-chip {
    left: calc(50% + var(--dock-w, 0px) / 2);
    max-width: calc(100% - 32px - var(--dock-w, 0px));
  }
  .sim-map-card {
    left: 16px;
    right: 16px;
    bottom: calc(var(--map-bottom-inset, 0px) + 16px);
    padding-right: 4px;
  }
  /* Its size (29 px) is MapLibre's control button's, which it stands in for on a phone. */
  .sim-map-reset {
    left: 10px;
    bottom: calc(var(--map-bottom-inset, 0px) + 10px);
    background: #fff;
    color: #333;
    box-shadow: 0 0 0 2px rgb(0 0 0 / 0.1);
  }
  .sim-map-bar {
    height: 2px;
    overflow: hidden;
  }
  .sim-map-bar-fill {
    height: 100%;
    width: 30%;
    background: var(--map-chunk-loading);
    animation: sim-map-bar 1.2s ease-in-out infinite;
  }
  @keyframes sim-map-bar {
    from {
      transform: translateX(-100%);
    }
    to {
      transform: translateX(340%);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .sim-map-bar-fill {
      animation: none;
      width: 100%;
      opacity: 0.6;
    }
  }

  /* MapLibre controls, lifted by the bottom inset: its own 29 px buttons and the credit's 24 px
     (i), at least 24 by 24 px on every pointer (SC 2.5.8). The credit is one 24 px line open or
     collapsed (2 px padding around a 20 px line), so nothing above it moves when it collapses. */
  .sim-map :global(.maplibregl-ctrl-attrib-button) {
    width: 24px;
    height: 24px;
    border-radius: 12px;
    /* The glyph is the ::before below, in currentColor, so forced colours can recolour it. */
    background-image: none;
    color: rgb(0 0 0);
  }
  /* MapLibre's (i), drawn as a mask over currentColor: the same 24 px glyph its background-image
     drew, centred in the button. */
  .sim-map :global(.maplibregl-ctrl-attrib-button::before) {
    content: '';
    position: absolute;
    inset: 0;
    background-color: currentColor;
    mask: url('data:image/svg+xml;charset=utf-8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2224%22%20height%3D%2224%22%20fill-rule%3D%22evenodd%22%20viewBox%3D%220%200%2020%2020%22%3E%3Cpath%20d%3D%22M4%2010a6%206%200%201%200%2012%200%206%206%200%201%200-12%200m5-3a1%201%200%201%200%202%200%201%201%200%201%200-2%200m0%203a1%201%200%201%201%202%200v3a1%201%200%201%201-2%200%22%2F%3E%3C%2Fsvg%3E')
      center / 24px 24px no-repeat;
  }
  /* The project's ring (FOCUS_RING, src/lib/shell/ui.ts) in place of MapLibre's box-shadow, which
     forced colours drop: for the keyboard only. Inset, since the (i) is flush in the map's corner
     and the map clips its overflow. */
  .sim-map :global(.maplibregl-ctrl-attrib-button:focus) {
    box-shadow: none;
  }
  .sim-map :global(.maplibregl-ctrl-attrib-button:focus-visible) {
    outline: 2px solid var(--color-accent);
    outline-offset: -2px;
  }
  @media (prefers-color-scheme: dark) {
    .sim-map :global(.maplibregl-ctrl-attrib-button:focus-visible) {
      outline-color: var(--color-accent-dark);
    }
  }
  /* Forced colours: the (i) in ButtonText on ButtonFace, the ring in Highlight, and the control
     outlined in CanvasText (an outline, so its box keeps its 24 px). */
  @media (forced-colors: active) {
    .sim-map :global(.maplibregl-ctrl-attrib-button) {
      forced-color-adjust: none;
      color: ButtonText;
      background-color: ButtonFace;
    }
    .sim-map :global(.maplibregl-ctrl-attrib-button:focus-visible) {
      outline-color: Highlight;
    }
    .sim-map :global(.maplibregl-ctrl-attrib.maplibregl-compact) {
      outline: 1px solid CanvasText;
      outline-offset: -1px;
    }
  }
  /* Flush in the corner, as the old strip was (MapLibre's compact control has a 10 px margin all
     round): the footprint's block is 24 px, which the map key's room needs. Only the corner
     facing the map is rounded. */
  .sim-map :global(.maplibregl-ctrl-attrib.maplibregl-compact) {
    min-height: 24px;
    margin: 0;
    padding: 0 24px 0 0;
    border-radius: 12px 0 0 0;
  }
  .sim-map :global(.maplibregl-ctrl-attrib.maplibregl-compact-show) {
    min-height: 20px;
    padding: 2px 28px 2px 8px;
    line-height: 20px;
    white-space: nowrap;
    border-radius: 12px 0 0 0;
  }
  .sim-map :global(.maplibregl-ctrl-bottom-left),
  .sim-map :global(.maplibregl-ctrl-bottom-right) {
    bottom: var(--map-bottom-inset, 0px);
  }
</style>
