// Owns /p's generated buildings: revision ordering, rise-in, hide batching and the overlay-layer
// slot (spec §4.5, §4.6, §4.12). The mesh layer draws the buildings (SimBuildings' generated
// cells); a slice's hide changes ride with the swap of the last mesh it asked for, so a lot is
// never cleared before its replacement draws. deck draws the overlay layers only; it is type-only
// here, so deck stays lazy.
import type { Layer } from '@deck.gl/core';
import type { ParcelId } from '$lib/data/parcel';
import type { TypologyId } from '$lib/generator';
import { applyHideDiff, planSlices, type Slice } from './hide';
import { concatPacks } from './pack';
import type { SimBuildings } from './mesh/sim-buildings';
import { TYPOLOGY_ORDER, type GeneratedUpdate, type PackedCell } from './types';

export interface ControllerDeps {
  setLayers(layers: Layer[]): void; // overlay.setProps({ layers })
  setReplaced(id: ParcelId): void; // lots.sim.set(id, { view: 'cleared' })
  clearReplaced(id: ParcelId): void; // lots.sim.reset(id)
  raf(cb: (t: number) => void): number;
  cancelRaf(h: number): void;
  now(): number;
  reducedMotion(): boolean; // live matchMedia check
  onResyncNeeded(): void;
  /** The mesh layer's sim buildings; null before the mesh exists (hides then apply at once). */
  buildings(): SimBuildings | null;
}

export const RISE_MS = 400;
export const easeOutCubic = (t: number) => 1 - (1 - t) ** 3;

export interface PartLookup {
  parcelId: ParcelId;
  typology: TypologyId;
  stories: number;
  units: number;
  existingUnits: number;
}

export interface ControllerSnapshot {
  revision: number;
  cells: number;
  parts: number;
  hidden: number;
  /** deck's layers: the overlays. */
  layerIds: string[];
  /** Queued slices + SimBuildings' queued generated ops. 0 = fully drained. */
  pending: number;
  /** Cells whose rise has not finished (not yet swapped in, or under RISE_MS since). */
  rising: number;
}

interface Cell {
  /** Settled and rising parts together: the mesh draws the rising slots growing. */
  pack: PackedCell;
  /** A rise: its start is null until its mesh swaps in (the rise starts there). */
  rise: { start: number | null } | null;
}

interface Job {
  rev: number;
  slice: Slice;
  animate: boolean;
}

const RESERVED = /^(generated|rising|timeline)-/;

// sfh-slice measures feed the C5 budget tests (dev) and e2e builds; production builds skip
// them so they never accumulate in the performance timeline.
const MEASURE = import.meta.env.DEV || import.meta.env.VITE_E2E === '1';

const idsOf = (c: GeneratedUpdate['cells'][number]): ParcelId[][] =>
  c.rising ? [c.settled.parcelIds, c.rising.parcelIds] : [c.settled.parcelIds];

export class GeneratedController {
  private lastRevision = -1;
  private cells = new Map<string, Cell>();
  /** Parcel ids per cell as of the latest accepted revision (queued slices included). */
  private membership = new Map<string, ParcelId[][]>();
  /** The lots this controller has cleared, as its hide changes have applied. */
  private mirror = new Set<ParcelId>();
  private queue: Job[] = [];
  private overlay: Layer[] = [];
  private rafHandle: number | null = null;
  private current: Layer[] = [];
  /** Bumped by a snapshot and by destroy: an older generation's swap hooks do nothing. */
  private generation = 0;
  private destroyed = false;

  /**
   * `labelBeforeId`: the basemap's first label layer. Every layer this controller emits carries
   * it as deck's `beforeId`, so the overlay draws beneath the labels (§4.4).
   */
  constructor(
    private deps: ControllerDeps,
    private labelBeforeId?: string
  ) {}

  get hidden(): ReadonlySet<ParcelId> {
    return this.mirror;
  }

  apply(u: GeneratedUpdate): void {
    if (this.destroyed) return;
    if (u.revision === 0) return this.snapshot(u);
    if (u.revision !== this.lastRevision + 1) {
      this.deps.onResyncNeeded();
      return;
    }
    this.lastRevision = u.revision;
    const jobs = planSlices(u, this.prevCellLookup(u)).map((slice): Job => ({
      rev: u.revision,
      slice,
      animate: true
    }));
    for (const c of u.cells) this.membership.set(c.settled.cellId, idsOf(c));
    for (const id of u.removedCells) this.membership.delete(id);
    const idle = this.queue.length === 0;
    this.queue.push(...jobs);
    if (idle) this.runJob(this.queue.shift()!);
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

  /** One entry per parcel with a part, over every cell. */
  parcels(): PartLookup[] {
    const out = new Map<ParcelId, PartLookup>();
    for (const { pack } of this.cells.values())
      for (let k = 0; k < pack.partCount; k++) {
        const part = partOf(pack, k);
        out.set(part.parcelId, part);
      }
    return [...out.values()];
  }

  debugSnapshot(): ControllerSnapshot {
    let parts = 0;
    let rising = 0;
    const now = this.deps.now();
    for (const cell of this.cells.values()) {
      parts += cell.pack.partCount;
      const r = cell.rise;
      if (r && (r.start === null || now - r.start < RISE_MS)) rising++;
    }
    return {
      revision: this.lastRevision,
      cells: this.cells.size,
      parts,
      hidden: this.mirror.size,
      layerIds: this.current.map((l) => l.id),
      pending: this.queue.length + (this.deps.buildings()?.pendingOf('generated') ?? 0),
      rising
    };
  }

  /** Stops, and the mesh's generated cells go (whoever takes over resets the lots). */
  destroy(): void {
    this.destroyed = true;
    this.generation++;
    this.cancelFrame();
    this.queue = [];
    this.cells.clear();
    this.membership.clear();
    this.current = [];
    this.deps.buildings()?.clearGenerated();
  }

  // -------------------------------------------------------------------------------------------

  /**
   * Revision 0. The old generation's swap hooks are void. A lot the new snapshot does not hide is
   * restored now (the cell that held it goes or is replaced in the same frames); a lot it hides
   * stays hidden. Cells it drops go now; the others are replaced as their slices mesh, the old
   * mesh drawn until then.
   */
  private snapshot(u: GeneratedUpdate): void {
    this.cancelFrame();
    this.generation++;
    this.queue = [];
    this.lastRevision = 0;
    const keep = new Set(u.hide.add);
    for (const id of [...this.mirror])
      if (!keep.has(id)) {
        this.deps.clearReplaced(id);
        this.mirror.delete(id);
      }
    const next = new Set(u.cells.map((c) => c.settled.cellId));
    const b = this.deps.buildings();
    for (const id of this.cells.keys()) if (!next.has(id)) b?.removeGeneratedCell(id);
    this.cells.clear();
    this.membership.clear();
    // Never animated: rising installs as settled. Cells still ride with their hide slice.
    const cells = u.cells.map((c) => ({
      settled: c.rising ? concatPacks(c.settled, c.rising) : c.settled,
      rising: null
    }));
    for (const c of cells) this.membership.set(c.settled.cellId, idsOf(c));
    const slices = planSlices({
      ...u,
      cells,
      removedCells: [],
      hide: { add: u.hide.add.filter((id) => !this.mirror.has(id)), remove: [] }
    });
    this.queue = slices.map((slice) => ({ rev: 0, slice, animate: false }));
    this.runJob(this.queue.shift()!);
    this.schedule();
  }

  /**
   * One slice: its cells go to SimBuildings (removals first), and its hide changes run in the
   * swap hook of the last of them, so they apply with the last mesh the slice asked for (at once
   * for a slice with no cells, or with no SimBuildings).
   */
  private runJob(job: Job): void {
    const t0 = MEASURE ? performance.now() : 0;
    const { slice } = job;
    const b = this.deps.buildings();
    const gen = this.generation;
    const sends: ((hook: (() => void) | undefined) => void)[] = [];
    for (const id of slice.removed) {
      this.cells.delete(id);
      sends.push((hook) => (b ? b.removeGeneratedCell(id, hook) : hook?.()));
    }
    for (const c of slice.cells) sends.push(this.install(c.settled, c.rising, job, b, gen));
    const hides = () => {
      if (gen !== this.generation) return;
      for (const id of slice.remove) this.deps.clearReplaced(id);
      for (const id of slice.add) this.deps.setReplaced(id);
      applyHideDiff(this.mirror, slice);
    };
    sends.forEach((send, i) => send(i === sends.length - 1 ? hides : undefined));
    if (sends.length === 0) hides();
    if (MEASURE) performance.measure('sfh-slice', { start: t0, end: performance.now() });
  }

  /**
   * Previous cell of a parcel, among the cells this update touches. Built lazily: planSlices
   * asks only when the update is sliced and has removes.
   */
  private prevCellLookup(u: GeneratedUpdate): (id: ParcelId) => string | undefined {
    let index: Map<ParcelId, string> | null = null;
    return (id) => {
      if (!index) {
        index = new Map();
        const touched = [...u.cells.map((c) => c.settled.cellId), ...u.removedCells];
        for (const cellId of touched)
          for (const ids of this.membership.get(cellId) ?? [])
            for (const p of ids) index.set(p, cellId);
      }
      return index.get(id);
    };
  }

  /**
   * Records the cell and returns its send: the cell to SimBuildings with its rising slots marked
   * (none under reduced motion, so it is full height on its first frame) and a swap hook that
   * starts the rise, then runs the slice's hook when it carries it.
   */
  private install(
    settled: PackedCell,
    rising: PackedCell | null,
    job: Job,
    b: SimBuildings | null,
    gen: number
  ): (hook: (() => void) | undefined) => void {
    const id = settled.cellId;
    const hasRise = !!rising && rising.partCount > 0;
    const animate = hasRise && job.animate && !this.deps.reducedMotion();
    const pack = hasRise ? concatPacks(settled, rising!) : settled;
    const cell: Cell = { pack, rise: animate ? { start: null } : null };
    this.cells.set(id, cell);
    return (hook) => {
      const onSwap = () => {
        if (gen === this.generation && cell.rise && cell.rise.start === null)
          cell.rise.start = this.deps.now();
        hook?.();
      };
      if (!b) return onSwap();
      if (pack.partCount === 0) return b.removeGeneratedCell(id, onSwap);
      const marks = animate
        ? { fromSlot: settled.parcelIds.length, startMs: this.deps.now() }
        : null;
      b.setGeneratedCell(pack, marks, onSwap);
    };
  }

  /** One slice a frame while slices wait. */
  private frame = (): void => {
    this.rafHandle = null;
    if (this.destroyed) return;
    if (this.queue.length > 0) this.runJob(this.queue.shift()!);
    this.schedule();
  };

  private schedule(): void {
    if (this.rafHandle !== null || this.destroyed) return;
    if (this.queue.length > 0) this.rafHandle = this.deps.raf(this.frame);
  }

  private cancelFrame(): void {
    if (this.rafHandle !== null) this.deps.cancelRaf(this.rafHandle);
    this.rafHandle = null;
  }

  /** The overlay layers, in one call. */
  private emit(): void {
    this.current = [...this.overlay];
    this.deps.setLayers(this.current);
  }
}

function partOf(p: PackedCell, index: number): PartLookup {
  const s = p.partSlot[index];
  const m = p.parcelMeta;
  return {
    parcelId: p.parcelIds[s],
    typology: TYPOLOGY_ORDER[m[4 * s + 3]],
    stories: m[4 * s + 2],
    units: m[4 * s],
    existingUnits: m[4 * s + 1]
  };
}
