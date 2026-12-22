// Orchestrates the timeline in FZP mode: revision ordering, the lot looks, the stage bars, the
// halos and marks and the overlay-layer slot (spec §4.1, §4.3, §4.4, §4.7; halos:
// docs/dev/map-interfaces.md "Halos and marks"; lot looks: "Lot looks"). The buildings are the mesh
// layer's: each cell goes to `SimBuildings` as it arrives, and the demolitions become its lot days
// (mesh lots stage 2, docs/dev/mesh-lots.md). deck draws the looks it keeps, the bars, the halos
// and the overlays; it is type-only here: the layer classes arrive through deps, so deck and the
// timelapse GPU code (timelapse/deck.ts) stay lazy.
import type { Layer } from '@deck.gl/core';
import type { ParcelId } from '$lib/data/parcel';
import { M_PER_DEG_LAT, M_PER_DEG_LNG } from '$lib/plan/geometry';
import type { Day } from '$lib/timelapse/time';
import { sliceByBytes } from './hide';
import {
  LOT_LOOK,
  type BarMode,
  type LotLookKind,
  type LotLooks,
  type Theme,
  type TimedPackedCell,
  type TimelineUpdate,
  validateLotLooks
} from './types';
import { validateCityDelta } from './city-delta';
import { barZoomAt, buildBars, evalBar } from './timelapse/bars';
import { buildHalos, evalHalo, type HaloAttrs } from './timelapse/halos';
import { CityStore } from './timelapse/city';
import { FAR_UNITS_PER_SLICE, FarDeclutter, declutter } from './timelapse/declutter';
import { validateTimedCell } from './timelapse/encode';
import { packChanceTexture, type ChanceTexture } from './timelapse/lookups';
import type { StageBarLayer } from './timelapse/stage-bar-layer';
import type { HaloLayer } from './timelapse/halo-layer';
import type { LotLooksLayer } from './timelapse/lot-looks-layer';
import { lookGeometry, type LookGeometry } from './timelapse/lot-looks';
import type { MapGround } from './ground/map-ground';
import type { PixelGround } from './ground/pixel';
import type { StandsOf } from './ground/stand';
import { FLAT_LOOKS, flatShown, lookShown, markShown } from './timelapse/look-state';
import type { BarAttrs, TimelineClock, TimelineLookups, TimelineSnapshot } from './timelapse/types';
import { fitsStandStep, type SimBuildings, type TimelinePartLookup } from './mesh/sim-buildings';

/** A point in clip space: [x, y, w]. */
export type Clip = [x: number, y: number, w: number];

/** The map's camera as the debug snapshot reads it (never per frame, never on a move). */
export interface DebugView {
  zoom: number;
  /** The view's centre on the ground. */
  centre: [lng: number, lat: number];
  /** The ground there, metres: the camera is raised by it. */
  centreM: number;
  /** A point's clip-space [x, y, w] in the map's camera, `alt` metres above sea level. */
  clip(lng: number, lat: number, alt?: number): Clip;
}

export interface TimelineDeps {
  setLayers(layers: Layer[]): void; // overlay.setProps({ layers })
  raf(cb: (t: number) => void): number;
  cancelRaf(h: number): void;
  /** The map's simulated buildings (its lot runtime's), or null before the lot state exists. */
  buildings(): SimBuildings | null;
  StageBarLayer: typeof StageBarLayer;
  HaloLayer: typeof HaloLayer;
  LotLooksLayer: typeof LotLooksLayer;
  /** What the map stands on; absent: a flat map. */
  ground?: MapGround;
  repaint(): void; // map.triggerRepaint()
  onResyncNeeded(): void;
  /** The pulse's clock in ms (default `performance.now`). */
  now?(): number;
  /** The map's camera, read by `debugSnapshot` only; absent or null: no map to count against. */
  debugView?(): DebugView | null;
  /** A test seam: the bytes a hand-over step closes at (default HANDOVER_BYTES_PER_STEP). */
  handOverBytesPerStep?: number;
}

export type { TimelinePartLookup };

/** A packed cell's bytes: the sum of its typed arrays, what a hand-over step's cost follows. */
export function handOverBytes(pack: TimedPackedCell): number {
  let n = 0;
  for (const v of Object.values(pack)) if (ArrayBuffer.isView(v)) n += v.byteLength;
  return n;
}

/** The lot looks layer's id (`lotLookup`). */
export const TIMELINE_LOTS_LAYER = 'timeline-lots';

/** What `SimBuildings.setHides` takes: a revision 0's list, or a later revision's changes. */
type Hides = Parameters<SimBuildings['setHides']>[0];

/**
 * The bytes of packed cells a hand-over step closes at (pre-flight S1, spec sec-slices): measured
 * so that no frame of a run swap passes 50 ms (docs/dev/map-perf.md "Sim mesh cases").
 */
export const HANDOVER_BYTES_PER_STEP = 8 * 1024 * 1024;

/**
 * A frame's step: a step of an update's hand-over to `SimBuildings`, a far declutter step, or
 * neither (the bars' rebuild after `setLookups`).
 */
interface Slice {
  /**
   * A step of an update's hand-over (pre-flight S1): cells removed and the update's lot days (the
   * first step), cells installed (up to HANDOVER_BYTES_PER_STEP bytes and STAND_PARTS_PER_STEP
   * parts read off the ground), and on the last step the update's `complete`. The lot days go in
   * before the first step's cells, held in SimBuildings: a lot goes with the hand-over of a cell
   * that holds it, on that cell's new op or with its rows when its shapes are unchanged, so each
   * lot's days change with what draws it. The last step releases what is left (`release`: lots in
   * no new cell, on a leftover's removal or at once).
   */
  handOver?: {
    removed: readonly string[];
    cells: readonly TimedPackedCell[];
    complete: boolean;
    hides: Hides | null;
    release: boolean;
  };
  /**
   * A step of this far declutter: FAR_UNITS_PER_SLICE units, or its setup. Dropping the job
   * removes its step; one that is not `barJob` all the same runs as an empty slice.
   */
  bars?: BarJob;
}

/** A far declutter in flight: the bars it was built from, and its state once set up. */
interface BarJob {
  bars: BarAttrs[];
  job: FarDeclutter | null;
}

const RESERVED = /^(generated|rising|timeline)-/;

const byKey = <T>(a: [string, T], b: [string, T]) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);

export class TimelineController {
  private lastRevision = -1;
  /** Installed cells by cellId. */
  private cells = new Map<string, TimedPackedCell>();
  private queue: Slice[] = [];
  /** Cells installed since construction (cumulative; the sim-timeline bench and the debug
   * snapshot read it). */
  private installs = 0;
  private overlay: Layer[] = [];
  private rafHandle: number | null = null;
  /** The pulse's frame loop (`pulseBuilt`), apart from the slice queue's. */
  private pulseHandle: number | null = null;
  private current: Layer[] = [];
  private destroyed = false;
  private readonly clock: TimelineClock;
  /** The SimBuildings the clock was handed to (`sim()`). */
  private bound: SimBuildings | null = null;
  private unsubscribeSent: (() => void) | undefined;
  private lookups: TimelineLookups | null = null;
  private chance: ChanceTexture | null = null;
  private bars: BarAttrs[] = [];
  private barsLayer: Layer | null = null;
  /** Cells changed since the bars were last built, or their ground did. */
  private barsDirty = false;
  /** `setBarMode`: how the bars declutter and draw ('street', the default, is today's). */
  private barMode: BarMode = 'street';
  /**
   * The far declutter in flight, run in `bars` slices; the bar layer on the map stays until it
   * ends and swaps in once. Cell updates do not stop it (it is newer than the layer on the map;
   * they mark the bars dirty, so one more run follows). Dropped, never swapped in, on a revision
   * 0, `setLookups`, a bar mode change and `destroy`.
   */
  private barJob: BarJob | null = null;
  /** `setHalos`: policy marks show for events after this day; null (the default) emits no halo layer. */
  private haloFrom: Day | null = null;
  private halos: HaloAttrs[] = [];
  private halosLayer: Layer | null = null;
  /**
   * Cells installed or removed since the halos were last built, or their ground changed (new
   * lookups do not count).
   */
  private halosDirty = false;
  /** `setLotLooks`: the records, or null (the default: no layer). */
  private looks: LotLooks | null = null;
  /** The geometry `lotsLayer` draws; both null while the looks wait for the ground. */
  private lookGeometry: LookGeometry | null = null;
  private lotsLayer: Layer | null = null;
  /** The looks are to be built on the ground, in a frame of their own (`frame`). */
  private looksDue = false;
  private readonly unsubscribeGround: (() => void) | undefined;
  /** The citywide feed's markers (`TimelineUpdate.city`), by world row. */
  private city = new CityStore();
  private warnedNoLookups = false;
  private warnedLooks = false;
  /**
   * Cells of earlier runs a swap has not yet installed over. They stay on the map until an
   * update with `complete: true` has installed, then go in that frame. Carried across swaps.
   */
  private leftover = new Set<string>();
  /** From a swap's revision 0 until its leftovers go. */
  private swapping = false;

  /**
   * `labelBeforeId`: the basemap's first label layer. Every layer this controller emits carries
   * it as deck's `beforeId` (§4.3).
   */
  constructor(
    private deps: TimelineDeps,
    private theme: Theme,
    private labelBeforeId?: string
  ) {
    this.clock = { day: 0, theme, pulse: null };
    this.sim();
    // A frame of its own: what else the ground settles reads it in this one.
    this.unsubscribeGround = deps.ground?.subscribe(() => {
      if (this.destroyed) return;
      if (this.looks) this.looksDue = true;
      if (deps.ground!.state === 'flat' && this.lastRevision >= 0) {
        this.cancelBars();
        this.barsDirty = this.halosDirty = true;
      }
      this.standBars();
      this.schedule();
    });
  }

  /**
   * Whether bars and halos can be built: the map is flat, or every cell has gone out on the ground,
   * so SimBuildings holds each one's stands and building reads no ground.
   */
  private get stood(): boolean {
    const { ground } = this.deps;
    if (!ground || ground.state === 'flat') return true;
    return ground.state === 'ready' && this.sim()?.waiting === false;
  }

  /** Bars and halos that waited to stand, in a frame of their own. */
  private standBars(): void {
    if (this.destroyed || !(this.barsDirty || this.halosDirty) || !this.stood) return;
    if (this.drained()) this.queue.push({});
    this.schedule();
  }

  /**
   * Queued steps, looks, bars and halos not yet built and SimBuildings' ops not yet swapped (the
   * snapshot's `pending`, O(1)).
   */
  get pending(): number {
    const waits = this.looksDue || this.deps.ground?.state === 'loading';
    const looks = this.looks && waits ? 1 : 0;
    const bars = (this.barsDirty || this.halosDirty) && !this.stood ? 1 : 0;
    return this.queue.length + looks + bars + (this.sim()?.pending ?? 0);
  }

  /** Parcels whose existing building is hidden on the clock's day: the lot days (O(windows)). */
  get demolished(): { has(id: ParcelId): boolean } {
    return { has: (id) => this.sim()?.lotDays.clearedAt(id, this.clock.day) ?? false };
  }

  /** The map's SimBuildings, sharing this controller's clock; null before the lot state exists. */
  private sim(): SimBuildings | null {
    const b = this.deps.buildings();
    if (b && b !== this.bound) {
      b.setClock(this.clock);
      this.bound = b;
      this.unsubscribeSent?.();
      this.unsubscribeSent = b.onSent(() => this.standBars());
      // Looks sent before this SimBuildings existed (or to an earlier one).
      if (this.looks) b.setLotLooks(this.looks);
    }
    return b;
  }

  apply(u: TimelineUpdate): void {
    if (this.destroyed) return;
    if (u.revision !== 0 && u.revision !== this.lastRevision + 1) {
      this.deps.onResyncNeeded();
      return;
    }
    for (const c of u.cells) validateTimedCell(c);
    if (u.city) validateCityDelta(u.city);
    if (u.revision === 0) return u.swap ? this.swap(u) : this.snapshot(u);
    this.lastRevision = u.revision;
    if (u.city) this.city.apply(u.city, false);
    const changes =
      u.cells.length > 0 || u.removedCells.length > 0 || (u.complete && this.swapping);
    const hides =
      u.restore?.length || u.demolish.length ? { add: u.demolish, restore: u.restore ?? [] } : null;
    // Behind the steps of an earlier update still queued, in order.
    if (this.handingOver()) {
      if (changes || hides) this.handOver(u, hides, false);
      return;
    }
    // City-only (a `from` with no rows included): the markers are stored; nothing is drawn from
    // them. Band-only: nothing at all.
    if (!changes) {
      if (hides) this.sim()?.setHides(hides);
      return;
    }
    // Cells changed. A far declutter in flight carries on and swaps in (it is newer than the bars
    // on the map); the installs mark the bars dirty, so one more run starts after it.
    this.handOver(u, hides, true);
  }

  /**
   * O(1) and allocation-free (§4.7): the clock the shaders read (the mesh layer's and deck's), one
   * repaint. No lot state is written: the lot days are on the GPU. Calls before the first `apply`
   * are kept and used.
   */
  setTime(day: Day): void {
    if (!Number.isFinite(day)) throw new RangeError(`setTime: day must be finite, got ${day}`);
    if (this.destroyed) return;
    this.clock.day = day;
    this.deps.repaint();
  }

  /**
   * The win's pulse (docs/dev/map-interfaces.md "The win pulse"): the built parts rise and settle
   * as a sweep out from `centre` over `durationMs`. Uniforms only: each frame sets the clock's
   * `nowMs` and repaints; no layer is rebuilt. A second call restarts it.
   */
  pulseBuilt(o: { centre: [number, number]; durationMs: number }): void {
    const [lng, lat] = o.centre;
    if (!Number.isFinite(lng) || !Number.isFinite(lat))
      throw new RangeError(`pulseBuilt: centre must be finite, got ${o.centre}`);
    if (!(o.durationMs > 0) || !Number.isFinite(o.durationMs))
      throw new RangeError(`pulseBuilt: durationMs must be positive, got ${o.durationMs}`);
    if (this.destroyed) return;
    const now = this.now();
    this.clock.pulse = { centre: [lng, lat], startMs: now, durationMs: o.durationMs, nowMs: now };
    this.deps.repaint();
    if (this.pulseHandle === null) this.pulseHandle = this.deps.raf(this.pulseFrame);
  }

  private now(): number {
    return this.deps.now ? this.deps.now() : performance.now();
  }

  private pulseFrame = (): void => {
    this.pulseHandle = null;
    const pulse = this.clock.pulse;
    if (this.destroyed || !pulse) return;
    pulse.nowMs = this.now();
    if (pulse.nowMs >= pulse.startMs + pulse.durationMs) this.clock.pulse = null;
    else this.pulseHandle = this.deps.raf(this.pulseFrame);
    this.deps.repaint();
  };

  /**
   * Stores the lookups and packs a new chance texture, and rewrites the rows' typical
   * construction days in SimBuildings (a row write each, no re-mesh). The bars are rebuilt in the
   * next frame (at once with no cell installed), so a revision 0 that follows in the same task
   * drops the work. `packChanceTexture` throws a `RangeError` on a row longer than 2048; nothing
   * changes then.
   */
  setLookups(l: TimelineLookups): void {
    if (this.destroyed) return;
    const chance = packChanceTexture(l.chance, l.inFlight?.chance);
    this.lookups = l;
    this.chance = chance;
    if (this.lastRevision < 0) return;
    this.sim()?.setLookups(l);
    this.cancelBars();
    this.barsDirty = true;
    if (this.queue.length === 0 && this.cells.size > 0) this.queue.push({});
    if (this.queue.length > 0) return this.schedule();
    this.rebuildBars(); // no cells: only the bars depend on the lookups
    if (!this.barJob) this.emit(); // far: the last declutter slice emits
    this.schedule();
  }

  setTheme(t: Theme): void {
    if (t === this.theme) return;
    this.theme = t;
    this.clock.theme = t;
    if (this.destroyed) return;
    // Colours only: a new lots layer over the same geometry.
    if (this.lotsLayer) this.lotsLayer = this.lotsLayer.clone({ theme: t } as object);
    if (this.lastRevision >= 0) this.emit();
  }

  /**
   * The lots' looks between two days (docs/dev/map-interfaces.md "Lot looks"), or none (`null`,
   * the default: no layer). Validates first (`RangeError`: nothing changes), then builds the
   * geometry once, in a frame after the ground is in; `setTime` never touches it. Before the first
   * `apply` it is only kept. `checked`: the caller has run `validateLotLooks` on `l` already
   * (SimMap does), so skip it.
   */
  setLotLooks(l: LotLooks | null, checked = false): void {
    if (l && !checked) validateLotLooks(l);
    if (this.destroyed) return;
    this.looks = l;
    // Cleared, slab and stalled floors are the mesh layer's; deck draws the rest. A SimBuildings
    // bound just now took them from `sim()` already.
    const held = this.bound;
    const b = this.sim();
    if (b && b === held) b.setLotLooks(l);
    this.looksDue = l !== null && this.deps.ground?.state === 'ready';
    if (this.looksDue) {
      this.lookGeometry = this.lotsLayer = null;
      this.schedule();
    } else this.buildLooks();
    if (this.lastRevision >= 0) this.emit();
  }

  /**
   * The looks' geometry and layer on the ground as it is; neither while it is on the way, nor for
   * looks that cannot be laid on it (warned of once), so the frame they are built in goes on.
   */
  private buildLooks(): void {
    const { ground } = this.deps;
    this.lookGeometry = this.lotsLayer = null;
    if (!this.looks || ground?.state === 'loading') return;
    try {
      this.lookGeometry = lookGeometry(this.looks, ground?.grid);
    } catch (e) {
      if (import.meta.env.DEV && !this.warnedLooks) {
        this.warnedLooks = true;
        console.warn(`[map] lot looks not drawn: ${e instanceof Error ? e.message : String(e)}`);
      }
      return;
    }
    this.lotsLayer = new this.deps.LotLooksLayer({
      geometry: this.lookGeometry,
      clock: this.clock,
      theme: this.theme,
      ...(ground ? { view: ground.view } : {}),
      ...(this.labelBeforeId ? { beforeId: this.labelBeforeId } : {})
    } as ConstructorParameters<TimelineDeps['LotLooksLayer']>[0]) as unknown as Layer;
  }

  /**
   * Halos and marks for the events after `from` (the dataset date), or none (`null`, the default).
   * Rebuilds them once when the value changes; before the first `apply` it is only kept.
   */
  setHalos(o: { from: Day } | null): void {
    const from = o === null ? null : o.from;
    if (from !== null && !Number.isFinite(from))
      throw new RangeError(`setHalos: from must be finite, got ${from}`);
    if (this.destroyed || from === this.haloFrom) return;
    this.haloFrom = from;
    if (this.lastRevision < 0) return;
    this.rebuildHalos();
    this.emit();
  }

  /**
   * How the bars draw: 'street' (the default), 'far' or 'off', no bars (docs/dev/map-interfaces.md
   * "Bar modes").
   * A change rebuilds the bars once (declutter in the mode, a new layer with `far`); the same
   * mode again does nothing; before the first `apply` it is only kept.
   */
  setBarMode(mode: BarMode): void {
    if (mode !== 'street' && mode !== 'far' && mode !== 'off')
      throw new RangeError(
        `setBarMode: mode must be 'street', 'far' or 'off', got ${String(mode)}`
      );
    if (this.destroyed || mode === this.barMode) return;
    this.barMode = mode;
    if (this.lastRevision < 0) return;
    // Queued slices end in a rebuild that reads the mode; otherwise rebuild now.
    this.cancelBars();
    if (this.queue.length > 0) {
      this.barsDirty = true;
      return;
    }
    this.rebuildBars();
    if (!this.barJob) this.emit(); // far: the last declutter slice emits
    this.schedule();
  }

  setOverlayLayers(layers: Layer[]): void {
    for (const l of layers)
      if (RESERVED.test(l.id)) throw new Error(`setOverlayLayers: reserved layer id ${l.id}`);
    const beforeId = this.labelBeforeId;
    this.overlay = beforeId
      ? layers.map((l) => l.clone({ beforeId } as Partial<Layer['props']>))
      : [...layers];
    this.emit();
  }

  /** A pick on `timeline-lots`: the record's project and lot; anything else, null. */
  lotLookup(layerId: string, index: number): { projectId: string; parcelId: ParcelId } | null {
    const l = this.looks;
    if (layerId !== TIMELINE_LOTS_LAYER || !l) return null;
    if (!Number.isInteger(index) || index < 0 || index >= l.kind.length) return null;
    return { projectId: l.projectId[index], parcelId: l.parcelId[index] };
  }

  /**
   * Whether a press on lot look record `index` wins over a surveyed building MapLibre reports at
   * the pixel: everything but the flat looks on the ground (before, demolition, cleared, slab).
   * Marks and tags are drawn over buildings; the stalled floors and the unbuilt outline are solids
   * and lines in the air, and win as the timeline's own building parts do.
   */
  lotWinsOverBuildings(index: number): boolean {
    const kind = this.looks?.kind[index];
    return kind !== undefined && !FLAT_LOOKS.has(kind as LotLookKind);
  }

  /**
   * Whether the ground at a pixel stands in front of lot look record `index` deck found there: the
   * record's gate point is farther than it by more than the ring reaches. A mark or tag never is:
   * they are drawn over hills. `clipW`: how far from the eye a point is, in metres.
   */
  lookBehind(
    index: number,
    ground: PixelGround,
    clipW: (point: [lng: number, lat: number, heightM: number]) => number
  ): boolean {
    const l = this.looks;
    const g = this.lookGeometry;
    const kind = l?.kind[index];
    if (!l || !g || kind === undefined || kind === LOT_LOOK.mark || kind === LOT_LOOK.tag)
      return false;
    const [lng, lat] = [g.point[2 * index], g.point[2 * index + 1]];
    let radiusM = 0;
    for (let k = l.startIndices[index]; k < l.startIndices[index + 1]; k++)
      radiusM = Math.max(
        radiusM,
        Math.hypot(
          (l.positions[2 * k] - lng) * M_PER_DEG_LNG,
          (l.positions[2 * k + 1] - lat) * M_PER_DEG_LAT
        )
      );
    return (
      clipW([lng, lat, g.gateGroundM[index]]) > clipW([...ground.lngLat, ground.groundM]) + radiusM
    );
  }

  /**
   * Counts for e2e and the bench. Debug only, O(parts + records): never called per frame. The
   * shown counts read the map's camera through `deps.debugView` (zoom Infinity without one).
   */
  debugSnapshot(): TimelineSnapshot {
    let parts = 0;
    let flagged = 0;
    let projects = 0;
    for (const p of this.cells.values()) {
      parts += p.partCount;
      const drawn = new Set<number>();
      for (let k = 0; k < p.partCount; k++) drawn.add(p.partSlot[k]);
      projects += drawn.size;
      if (!p.slotFlags) continue;
      for (const s of drawn) if (p.slotFlags[s] !== 0) flagged++;
    }
    const view = this.deps.debugView?.() ?? null;
    const gateShift = this.deps.ground?.view.gateShift ?? 0;
    const zoom = view ? view.zoom : Infinity;
    const shown = this.halosLayer ? this.halos : [];
    let marksShown = 0;
    for (const h of shown) if (evalHalo(h, this.clock.day, zoom, gateShift)) marksShown++;
    const barsShown = this.barsShown(view, gateShift);
    const looks = this.looks?.kind.length ?? 0;
    return {
      revision: this.lastRevision,
      cells: this.cells.size,
      parts,
      bars: this.barsLayer ? this.bars.length : 0,
      day: this.clock.day,
      // The lot days on the clock's day (O(entries): a snapshot, never a scrub tick).
      demolish: this.sim()?.lotDays.counts(this.clock.day) ?? { total: 0, applied: 0 },
      // Queued steps + SimBuildings' ops not yet swapped. 0 = layers and meshes have converged.
      pending: this.pending,
      installs: this.installs,
      layerIds: this.current.map((l) => l.id),
      marks: shown.length,
      marksShown,
      flagged,
      projects,
      cityMarkers: this.city.size,
      cityFlagged: this.city.flagged,
      barMode: this.barMode,
      barsShown,
      looks,
      looksShown: this.looksShown(view)
    };
  }

  /**
   * Lot look records shown on the clock's day at the zoom at each gate point (the record's anchor,
   * else its ring's mean, as `lookGeometry` takes it), in the view; zoom Infinity without one.
   */
  private looksShown(view: DebugView | null): number {
    const l = this.looks;
    if (!l || !this.lookGeometry) return 0;
    const { gate, gateGroundM } = this.lookGeometry;
    const t = this.clock.day;
    const focalW = view ? view.clip(...view.centre, view.centreM)[2] : 1;
    let n = 0;
    for (let i = 0; i < l.kind.length; i++) {
      if (!lookShown(l.from[i], l.to[i], t)) continue;
      let zoom = Infinity;
      if (view) {
        const [x, y, w] = view.clip(gate[4 * i], gate[4 * i + 1], gateGroundM[i]);
        if (!(w > 0 && Math.abs(x) <= w && Math.abs(y) <= w)) continue;
        zoom = barZoomAt(view.zoom, focalW, w, 'far');
      }
      const kind = l.kind[i] as LotLookKind;
      if (kind === LOT_LOOK.mark ? markShown(zoom, l.markOf[i]) : flatShown(kind, zoom)) n++;
    }
    return n;
  }

  /**
   * Bars `evalBar` shows on the clock's day at the zoom at each anchor, anchors in the view (the
   * raised anchor the shader projects; the bar's px offset above it is ignored). Debug only.
   */
  private barsShown(view: DebugView | null, gateShift: number): number {
    const l = this.lookups;
    if (!this.barsLayer || !l) return 0;
    const mode = this.barMode;
    const focalW = view ? view.clip(...view.centre, view.centreM)[2] : 1;
    let n = 0;
    for (const b of this.bars) {
      let zoom = Infinity;
      if (view) {
        // At the bar's raised anchor, as the shader projects it.
        const [x, y, w] = view.clip(b.anchor[0], b.anchor[1], b.anchor[2]);
        if (!(w > 0 && Math.abs(x) <= w && Math.abs(y) <= w)) continue;
        zoom = barZoomAt(view.zoom, focalW, w, mode, gateShift);
      }
      if (evalBar(b, l, this.clock.day, zoom, mode).visible) n++;
    }
    return n;
  }

  destroy(): void {
    this.destroyed = true;
    this.unsubscribeGround?.();
    this.unsubscribeSent?.();
    this.cancelFrame();
    if (this.pulseHandle !== null) this.deps.cancelRaf(this.pulseHandle);
    this.pulseHandle = null;
    this.clock.pulse = null;
    // Nothing of a stopped timeline stays drawn.
    const sim = this.sim();
    sim?.clearTimeline();
    sim?.setHides({ replace: [] });
    if (this.looks) sim?.setLotLooks(null);
    this.queue = [];
    this.cells.clear();
    this.leftover.clear();
    this.bars = [];
    this.barsLayer = null;
    this.barJob = null;
    this.halos = [];
    this.halosLayer = null;
    this.looks = null;
    this.looksDue = false;
    this.lookGeometry = null;
    this.lotsLayer = null;
    this.city.clear();
    this.current = [];
  }

  // -------------------------------------------------------------------------------------------

  /**
   * Revision 0: drop queued steps, cells and bars, then hand the new cells over; SimBuildings drops
   * its timeline and takes the new demolish list as its lot days.
   */
  private snapshot(u: TimelineUpdate): void {
    this.cancelFrame();
    this.queue = [];
    this.barJob = null;
    this.cells.clear();
    this.leftover.clear();
    this.swapping = false;
    this.bars = [];
    this.barsLayer = null;
    this.barsDirty = true;
    this.halos = [];
    this.halosLayer = null;
    this.halosDirty = true;
    this.replaceCity(u);
    this.sim()?.clearTimeline();
    this.lastRevision = 0;
    // Each lot's days ride with the swap of the mesh that holds it (`handOver`).
    this.handOver(u, { replace: u.demolish }, true);
  }

  /**
   * A swap's revision 0: install the new run over the one on the map, which never blanks. Every
   * installed cell and the bars stay; the cells become leftovers until a `complete` update has
   * installed. The lot days are replaced by the new list.
   */
  private swap(u: TimelineUpdate): void {
    this.cancelFrame();
    this.cancelBars();
    for (const id of this.cells.keys()) this.leftover.add(id);
    this.swapping = true;
    this.replaceCity(u);
    this.lastRevision = 0;
    // Queued steps of a superseded update go; its cells already handed over stay as leftovers.
    this.queue = [];
    this.handOver(u, { replace: u.demolish }, true);
  }

  /** Some step of an update's hand-over is still queued. */
  private handingOver(): boolean {
    return this.queue.some((s) => s.handOver);
  }

  /**
   * Hands an update's cells to SimBuildings in steps (pre-flight S1): one step a frame, each up to
   * HANDOVER_BYTES_PER_STEP bytes of packed cells and STAND_PARTS_PER_STEP parts whose ground is
   * still to be read (`runHandOver`; a cell over either alone), so a run's hand-over is never one
   * long task. The lot days go in before the first step's cells; a lot no queued mesh holds waits
   * in SimBuildings for its cell's hand-over (`Slice.handOver`). `now`: the first step runs in this
   * call and the rest go to the front of the queue; otherwise every step queues behind the steps
   * already there.
   */
  private handOver(u: TimelineUpdate, hides: Hides | null, now: boolean): void {
    const budget = this.deps.handOverBytesPerStep ?? HANDOVER_BYTES_PER_STEP;
    const groups = sliceByBytes(u.cells, handOverBytes, budget);
    if (groups.length === 0) groups.push([]);
    const last = groups.length - 1;
    const steps: Slice[] = groups.map((cells, i) => ({
      handOver: {
        removed: i === 0 ? u.removedCells : [],
        cells,
        complete: i === last && u.complete === true,
        hides: i === 0 ? hides : null,
        release: i === last
      }
    }));
    if (!now) {
      this.queue.push(...steps);
      this.schedule();
      return;
    }
    const first = steps.shift()!;
    this.queue.unshift(...steps);
    this.runHandOver(first.handOver!);
    this.settle();
  }

  private runHandOver(step: NonNullable<Slice['handOver']>): void {
    const fits = this.cellsThatFit(step.cells);
    let h = step;
    if (fits < step.cells.length) {
      // The cells left are the next step, which then closes the update if this one would have.
      const rest = { ...step, removed: [], hides: null, cells: step.cells.slice(fits) };
      this.queue.unshift({ handOver: rest });
      h = { ...step, cells: step.cells.slice(0, fits), complete: false, release: false };
    }
    this.removeCells(h.removed);
    // After the removals (a lot they hold rides with them) and before the step's cells: each
    // held lot then goes with its cell's hand-over, on the cell's new op, or at once with its
    // rows when the cell's shapes are the same (no op).
    if (h.hides) this.sim()?.setHides(h.hides, true);
    this.installCells(h.cells, h.complete);
    // After the leftovers' removals (`complete`): lots in no new cell.
    if (h.release) this.sim()?.releaseHeld();
  }

  /** The first cells whose ground can be read in one step: one at least. */
  private cellsThatFit(cells: readonly TimedPackedCell[]): number {
    const sim = this.sim();
    let parts = 0;
    const over = cells.findIndex((cell) => {
      const own = sim?.partsToStand(cell) ?? 0;
      if (!fitsStandStep(parts, own)) return true;
      parts += own;
      return false;
    });
    return over < 0 ? cells.length : over;
  }

  /**
   * A step's cells: removals (during a swap a removed cell stays as a leftover, so the map never
   * thins mid-switch), then installs; a `complete` update during a swap ends it, and the swap's
   * leftovers go.
   */
  private removeCells(removed: readonly string[]): void {
    const sim = this.sim();
    for (const id of removed) {
      if (this.swapping) {
        if (this.cells.has(id)) this.leftover.add(id);
      } else if (this.cells.delete(id)) {
        sim?.removeTimelineCell(id);
        this.barsDirty = this.halosDirty = true;
      }
    }
  }

  private installCells(cells: readonly TimedPackedCell[], complete: boolean): void {
    const sim = this.sim();
    for (const pack of cells) this.install(pack);
    if (complete && this.swapping) {
      for (const id of this.leftover) {
        if (!this.cells.delete(id)) continue;
        sim?.removeTimelineCell(id);
        this.barsDirty = this.halosDirty = true;
      }
      this.leftover.clear();
      this.swapping = false;
    }
  }

  /** After the cells changed: bars and halos rebuilt once no hand-over step waits, an emit. */
  private settle(): void {
    if (this.drained()) {
      if (this.barsDirty && !this.barJob) this.rebuildBars();
      if (this.halosDirty) this.rebuildHalos();
    }
    this.emit();
    this.schedule();
  }

  private runSlice(slice: Slice): void {
    // A far declutter step that does not finish changes nothing on the map: no emit.
    if (slice.bars && !this.stepBars(slice.bars)) return;
    if (slice.handOver) this.runHandOver(slice.handOver);
    // Dirty bars wait for the run in flight to swap in, then rebuild.
    if (this.drained()) {
      if (this.barsDirty && !this.barJob) this.rebuildBars();
      if (this.halosDirty) this.rebuildHalos();
    }
    this.emit();
  }

  private install(pack: TimedPackedCell): void {
    const l = this.lookups;
    if (!l && !this.warnedNoLookups && this.barMode !== 'off' && import.meta.env.DEV) {
      this.warnedNoLookups = true;
      console.warn(
        '[map] timeline installed before setTimelineLookups: no bars, and construction shows ' +
          'no solid floors until completion'
      );
    }
    this.cells.set(pack.cellId, pack);
    this.leftover.delete(pack.cellId);
    this.installs++;
    this.barsDirty = this.halosDirty = true;
    this.sim()?.setTimelineCell(pack, l);
  }

  /**
   * Street: builds, declutters and lays out the bars now. Far: builds the bars now and queues
   * the declutter (`bars` slices: its setup, then FAR_UNITS_PER_SLICE units a slice); the bar
   * layer on the map stays until the last step swaps the new one in. While the cells wait for the
   * ground the bars wait too, dirty (`standBars`).
   */
  private rebuildBars(): void {
    this.barsDirty = false;
    this.barJob = null;
    const l = this.lookups;
    if (!l || !this.chance || this.barMode === 'off') {
      this.bars = [];
      this.barsLayer = null;
      return;
    }
    if (!this.stood) {
      this.barsDirty = true;
      return;
    }
    const { cells, stands } = this.standing();
    const bars = buildBars(cells, l, stands);
    if (this.barMode === 'far') {
      const job: BarJob = { bars, job: null };
      this.barJob = job;
      this.queue.push({ bars: job });
      return;
    }
    this.layBars(declutter(bars));
  }

  /** The bar layer over `bars` (decluttered records), in the current mode. */
  private layBars(bars: BarAttrs[]): void {
    this.bars = bars;
    this.barsLayer = new this.deps.StageBarLayer({
      data: bars,
      chance: this.chance,
      clock: this.clock,
      far: this.barMode === 'far',
      ...(this.deps.ground ? { view: this.deps.ground.view } : {}),
      ...(this.labelBeforeId ? { beforeId: this.labelBeforeId } : {})
    } as ConstructorParameters<TimelineDeps['StageBarLayer']>[0]) as unknown as Layer;
  }

  /**
   * One `bars` slice: the far declutter's setup, or its next FAR_UNITS_PER_SLICE units. Queues
   * the next slice, or lays the records out once every unit is visited. True when this slice
   * changed the map (the swap) or its job is no longer the one in flight (a dropped one): the
   * slice then runs as any.
   */
  private stepBars(b: BarJob): boolean {
    if (b !== this.barJob) return true;
    const more = () => this.queue.push({ bars: b });
    if (!b.job) {
      b.job = new FarDeclutter(b.bars);
      more();
      return false;
    }
    if (!b.job.step(FAR_UNITS_PER_SLICE)) {
      more();
      return false;
    }
    this.barJob = null;
    this.layBars(b.job.result());
    return true;
  }

  /**
   * Drops a far declutter in flight (a revision 0, new lookups, a mode change): its queued step
   * goes and it never swaps in; the bars rebuild when the cell slices drain.
   */
  private cancelBars(): void {
    if (!this.barJob) return;
    this.barJob = null;
    this.barsDirty = true;
    this.queue = this.queue.filter((s) => !s.bars);
  }

  /** No hand-over or rebuild step is queued: only far declutter steps, or nothing. */
  private drained(): boolean {
    return this.queue.every((s) => s.bars);
  }

  /**
   * The installed cells in cellId order and their stands, held by SimBuildings since each went out
   * (`stood`). A cell that cannot stand is left out: SimBuildings, which has warned, draws none of it.
   */
  private standing(): { cells: TimedPackedCell[]; stands: StandsOf } {
    const sim = this.sim();
    const held = new Map<TimedPackedCell, Float32Array | null>();
    for (const [, cell] of [...this.cells].sort(byKey)) {
      try {
        held.set(cell, sim?.standsOf(cell) ?? null);
      } catch {
        continue;
      }
    }
    return { cells: [...held.keys()], stands: (cell) => held.get(cell) ?? null };
  }

  /**
   * Halo records from the installed cells, in cellId order; no lookups needed. They wait for the
   * ground as the bars do.
   */
  private rebuildHalos(): void {
    this.halosDirty = false;
    const from = this.haloFrom;
    if (from === null) {
      this.halos = [];
      this.halosLayer = null;
      return;
    }
    if (!this.stood) {
      this.halosDirty = true;
      return;
    }
    const { cells, stands } = this.standing();
    const halos = buildHalos(cells, from, stands);
    this.halos = halos;
    this.halosLayer = new this.deps.HaloLayer({
      data: halos,
      clock: this.clock,
      ...(this.deps.ground ? { view: this.deps.ground.view } : {}),
      ...(this.labelBeforeId ? { beforeId: this.labelBeforeId } : {})
    } as ConstructorParameters<TimelineDeps['HaloLayer']>[0]) as unknown as Layer;
  }

  /** A revision 0's city replaces the store whole; without one (no feed) the store empties. */
  private replaceCity(u: TimelineUpdate): void {
    if (u.city) this.city.apply(u.city, true);
    else this.city.clear();
  }

  private frame = (): void => {
    this.rafHandle = null;
    if (this.destroyed) return;
    // On the ground the looks are most of a frame's budget: no step runs beside them.
    if (this.looksDue) {
      this.looksDue = false;
      this.buildLooks();
      if (this.lastRevision >= 0) this.emit();
    } else if (this.queue.length > 0) this.runSlice(this.queue.shift()!);
    this.schedule();
  };

  private schedule(): void {
    if (this.rafHandle !== null || this.destroyed) return;
    if (this.queue.length > 0 || this.looksDue) this.rafHandle = this.deps.raf(this.frame);
  }

  private cancelFrame(): void {
    if (this.rafHandle !== null) this.deps.cancelRaf(this.rafHandle);
    this.rafHandle = null;
  }

  /** `timeline-lots`, then `timeline-bars`, then `timeline-halos`, then the overlay. */
  private emit(): void {
    if (this.destroyed) return;
    this.current = [
      ...(this.lotsLayer ? [this.lotsLayer] : []),
      ...(this.barsLayer ? [this.barsLayer] : []),
      ...(this.halosLayer ? [this.halosLayer] : []),
      ...this.overlay
    ];
    this.deps.setLayers(this.current);
  }
}
