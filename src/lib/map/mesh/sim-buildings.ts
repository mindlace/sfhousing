// The receiving end of the simulated buildings (spec sec-sim, sec-diff, sec-rows, sec-lotdays):
// each timeline cell is diffed per project against what is held. A project whose shape is
// unchanged is a row write; a changed, new or dropped project re-meshes its cell in the worker.
// Ops queue in request order and swap in `takeSwaps`, each with its deferred row writes, row
// releases and lot-day commits, so a cell's dates, shapes and demolitions change in one frame.
import type { ParcelId } from '$lib/data/parcel';
import type { TypologyId } from '$lib/generator';
import { PATHWAYS } from '$lib/timelapse/types';
import { TYPOLOGY_ORDER, type HideEntry, type TimedPackedCell } from '../types';
import { slotDates, slotUsesLookups, TALL_GROUND, typicalDays } from '../timelapse/encode';
import type { TimelineClock, TimelineLookups } from '../timelapse/types';
import type { LotDays } from './lot-days';
import type { ModelRegistry } from './models';
import {
  NO_RISE,
  revisionsOf,
  type ProjectRowStore,
  type RevisionWindow,
  type RowValues
} from './project-rows';
import type { LotRegistry } from './registry';
import type { FromWorker, SimCellInput, SimCellMesh, ToWorker } from './types';

export interface SimPort {
  post(m: ToWorker, transfer: Transferable[]): void;
  repaint(): void;
}

export type SimKind = 'timeline' | 'generated' | 'preview';

export interface SimCell {
  key: string; // 't:' + cellId; Task 5: 'g:' + cellId, 'preview'
  kind: SimKind;
  mesh: SimCellMesh; // kept on the CPU for context restore
  slotRows: Uint32Array; // cell-local slot → project row
  bytes: number; // vertex + index bytes
}

/** null: the cell's mesh goes. */
export interface SimSwap {
  key: string;
  cell: SimCell | null;
}

export interface PartMeta {
  parcelId: ParcelId;
  typology: TypologyId;
  stories: number;
  units: number;
  existingUnits: number;
}

/** What a timeline pick returns (`timeline.lookup`'s shape). */
export interface TimelinePartLookup extends PartMeta {
  projectId: string;
}

export interface SimHit {
  row: number;
  kind: SimKind;
  projectId: string | null;
  meta: PartMeta;
}

export interface SimStats {
  cells: number;
  parts: number;
  rows: number;
  remeshes: number;
  rowOnly: number;
  pending: number;
  bytes: number;
}

export interface SimBuildingsDeps {
  registry: LotRegistry;
  rows: ProjectRowStore;
  lotDays: LotDays;
  models: ModelRegistry;
  centreOf(key: string): [number, number] | null;
  now(): number;
}

/** The worker replies SimBuildings takes. */
export type SimReply = Extract<
  FromWorker,
  { type: 'simCell' | 'looks' | 'simCellError' | 'looksError' }
>;

/** A project's shape key (two 32-bit hashes) and its slot in the mesh it belongs to. */
interface Shape {
  h1: number;
  h2: number;
  slot: number;
}
type Shapes = Map<string, Shape>;

/** A row write held for the swap of the op whose mesh matches it (ruling B1). */
interface Deferred {
  dates: ReturnType<typeof slotDates>;
  flags: number;
  revisions: RevisionWindow[];
  pack: TimedPackedCell;
  slot: number;
}

interface Op {
  key: string;
  kind: SimKind;
  seq: number;
  /** A removal: the key's mesh goes when this swaps. */
  remove: boolean;
  /** What the worker meshes; dropped once the reply comes. */
  input: SimCellInput | null;
  reply: SimCellMesh | null;
  /** The projects of the mesh this op swaps in (empty for a removal). */
  target: Shapes;
  pack: TimedPackedCell | null;
  slotRows: Uint32Array | null;
  deferred: Map<string, Deferred>;
  /** Lot-day ids written when this op swaps. */
  commits: Set<ParcelId>;
  /** The lots the op's cell holds (a removal: the cell it removes). */
  parcels: Set<ParcelId>;
}

interface Live {
  cell: SimCell;
  projects: Shapes;
  partCount: number;
  /** The lots its pack holds (a removal of it holds them). */
  parcels: readonly ParcelId[];
}

interface Entry {
  key: string;
  kind: SimKind;
  /** The mesh on the GPU, or null before the first swap. */
  live: Live | null;
  /** The key's one queued op: later ops supersede it. */
  op: Op | null;
  /** The newest pack given (null once a removal is queued): setLookups reads it. */
  pack: TimedPackedCell | null;
  /** Projects this cell holds one row reference for. */
  refs: Set<string>;
}

/** Where a row's pick meta comes from: the last cell that wrote it. */
interface RowSource {
  kind: SimKind;
  pack: TimedPackedCell;
  slot: number;
}

const FNV_BASIS = 0x811c9dc5;
const FNV_PRIME = 0x01000193;
const SEED_2 = 0x9e3779b9;
const PRIME_2 = 0x5bd1e995;

const EMPTY: Shapes = new Map();

/**
 * Per slot, two 32-bit FNV-1a-style hashes over 32-bit words (ruling S1) of its parts in part
 * order: vertex count, ring coordinates, top, appearance, typology, tall ground and revision
 * index. Returns 2 words a slot.
 */
export function shapeKeys(c: TimedPackedCell, partRevision: Uint16Array): Uint32Array {
  const slots = c.parcelIds.length;
  const h = new Uint32Array(2 * slots);
  for (let s = 0; s < slots; s++) {
    h[2 * s] = FNV_BASIS;
    h[2 * s + 1] = SEED_2;
  }
  const pos = new Uint32Array(c.positions.buffer, c.positions.byteOffset, 2 * c.positions.length);
  const top = new Uint32Array(c.partTopM.buffer, c.partTopM.byteOffset, c.partTopM.length);
  for (let k = 0; k < c.partCount; k++) {
    const s = c.partSlot[k];
    const from = c.startIndices[k];
    const to = c.startIndices[k + 1];
    const t = c.partTypology[k];
    let a = Math.imul(h[2 * s] ^ (to - from), FNV_PRIME);
    let b = Math.imul(h[2 * s + 1] ^ (to - from), PRIME_2);
    for (let i = 4 * from; i < 4 * to; i++) {
      a = Math.imul(a ^ pos[i], FNV_PRIME);
      b = Math.imul(b ^ pos[i], PRIME_2);
    }
    const look = c.partAppearance[k] | (t << 8) | ((TALL_GROUND.has(t) ? 1 : 0) << 16);
    a = Math.imul(
      Math.imul(Math.imul(a ^ top[k], FNV_PRIME) ^ look, FNV_PRIME) ^ partRevision[k],
      FNV_PRIME
    );
    b = Math.imul(
      Math.imul(Math.imul(b ^ top[k], PRIME_2) ^ look, PRIME_2) ^ partRevision[k],
      PRIME_2
    );
    h[2 * s] = a;
    h[2 * s + 1] = b;
  }
  return h;
}

const sameShape = (a: Shape | undefined, b: Shape | undefined): boolean =>
  a !== undefined && b !== undefined && a.h1 === b.h1 && a.h2 === b.h2;

export class SimBuildings {
  readonly lotDays: LotDays;
  readonly #deps: SimBuildingsDeps;
  readonly #rows: ProjectRowStore;
  #clock: TimelineClock = { day: 0, theme: 'light', pulse: null };
  #port: SimPort | null = null;
  readonly #entries = new Map<string, Entry>();
  #queue: Op[] = [];
  #seq = 0;
  readonly #src = new Map<number, RowSource>();
  #remeshes = 0;
  #rowOnly = 0;
  #warned = false;

  constructor(deps: SimBuildingsDeps) {
    this.#deps = deps;
    this.#rows = deps.rows;
    this.lotDays = deps.lotDays;
  }

  get clock(): TimelineClock {
    return this.#clock;
  }

  nowMs(): number {
    return this.#deps.now();
  }

  setClock(c: TimelineClock): void {
    this.#clock = c;
  }

  /** Sends every op with no reply yet (never posted, or posted to a worker that is gone). */
  attach(port: SimPort | null): void {
    this.#port = port;
    if (!port) return;
    for (const op of this.#queue) if (op.input) this.#post(op);
  }

  get pending(): number {
    return this.#queue.length;
  }

  setTimelineCell(cell: TimedPackedCell, lookups: TimelineLookups | null): void {
    const key = 't:' + cell.cellId;
    let entry = this.#entries.get(key);
    if (!entry) {
      entry = { key, kind: 'timeline', live: null, op: null, pack: null, refs: new Set() };
      this.#entries.set(key, entry);
    }
    const { partRevision, bySlot } = revisionsOf(cell);
    const h = shapeKeys(cell, partRevision);
    const slots = cell.parcelIds.length;
    const next: Shapes = new Map();
    for (let s = 0; s < slots; s++)
      next.set(cell.slotProjectIds[s], { h1: h[2 * s], h2: h[2 * s + 1], slot: s });

    const prev = entry.op ? entry.op.target : (entry.live?.projects ?? EMPTY);
    let equal = next.size === prev.size;
    if (equal) for (const [p, sh] of next) if (!sameShape(sh, prev.get(p))) equal = false;

    let superseded: Op | null = null;
    if (!equal) {
      superseded = entry.op;
      if (superseded) this.#unqueue(superseded);
      const op: Op = {
        key,
        kind: 'timeline',
        seq: ++this.#seq,
        remove: false,
        input: null,
        reply: null,
        target: next,
        pack: cell,
        slotRows: new Uint32Array(slots),
        deferred: new Map(),
        commits: new Set(),
        // The lots the swap changes: the new pack's, the live mesh's (projects it drops stay drawn
        // until the swap) and the replaced op's.
        parcels: new Set([
          ...cell.parcelIds,
          ...(entry.live?.parcels ?? []),
          ...(superseded?.parcels ?? [])
        ])
      };
      entry.op = op;
      this.#queue.push(op);
    }
    entry.pack = cell;

    const live = entry.live?.projects;
    for (let s = 0; s < slots; s++) {
      const p = cell.slotProjectIds[s];
      if (!entry.refs.has(p)) {
        this.#rows.acquire(p);
        entry.refs.add(p);
      }
      const row = this.#rows.rowOf(p)!;
      const dates = slotDates(cell, s, lookups);
      const flags = cell.slotFlags?.[s] ?? 0;
      const revisions = bySlot[s];
      const held = live?.get(p);
      if (held && !sameShape(held, next.get(p))) {
        // The mesh on the GPU has another shape for this project: its row waits for the swap.
        entry.op!.deferred.set(p, { dates, flags, revisions, pack: cell, slot: s });
      } else {
        entry.op?.deferred.delete(p);
        this.#writeRow(row, dates, flags, NO_RISE, revisions);
        this.#src.set(row, { kind: 'timeline', pack: cell, slot: s });
      }
    }

    if (!equal) {
      const op = entry.op!;
      for (let s = 0; s < slots; s++) op.slotRows![s] = this.#rows.rowOf(cell.slotProjectIds[s])!;
      op.input = {
        key,
        seq: op.seq,
        positions: cell.positions.slice(),
        startIndices: cell.startIndices.slice(),
        partTopM: cell.partTopM.slice(),
        partSlot: cell.partSlot.slice(),
        partAppearance: cell.partAppearance.slice(),
        partTypology: cell.partTypology.slice(),
        partRevision
      };
      this.#remeshes++;
      this.#post(op);
    } else this.#rowOnly++;
    this.#reconcile(entry);
    if (superseded) this.#placeCommits(superseded.commits);
    this.#port?.repaint();
  }

  removeTimelineCell(cellId: string): void {
    const entry = this.#entries.get('t:' + cellId);
    if (!entry) return;
    this.#queueRemoval(entry, this.#dropOp(entry));
    this.#port?.repaint();
  }

  clearTimeline(): void {
    const commits: ParcelId[] = [];
    for (const entry of [...this.#entries.values()]) {
      if (entry.kind !== 'timeline') continue;
      const old = this.#dropOp(entry);
      if (old) commits.push(...old.commits);
      this.#queueRemoval(entry, null);
    }
    this.#placeCommits(commits);
    this.#port?.repaint();
  }

  setHides(
    h:
      | { replace: readonly HideEntry[] }
      | { add: readonly HideEntry[]; restore: readonly ParcelId[] }
  ): void {
    const changed =
      'replace' in h ? this.lotDays.replace(h.replace) : this.lotDays.amend(h.add, h.restore);
    this.#placeCommits(changed);
    this.#port?.repaint();
  }

  setLookups(l: TimelineLookups | null): void {
    for (const entry of this.#entries.values()) {
      const c = entry.pack;
      if (entry.kind !== 'timeline' || !c) continue;
      for (let s = 0; s < c.parcelIds.length; s++) {
        if (!slotUsesLookups(c, s)) continue;
        const p = c.slotProjectIds[s];
        const days = typicalDays(
          l,
          PATHWAYS[c.slotPathway[s]],
          'construction',
          c.slotCohort[s] as 0 | 1
        );
        const d = entry.op?.deferred.get(p);
        // A deferred shape's row changes with its swap (ruling B1); the live mesh keeps the old.
        if (d) {
          d.dates.constructionTypicalDays = days;
          continue;
        }
        const row = this.#rows.rowOf(p);
        if (row !== undefined) this.#rows.setTypicalDays(row, days);
      }
    }
    this.#port?.repaint();
  }

  onWorker(m: SimReply): void {
    switch (m.type) {
      case 'simCell': {
        const op = this.#find(m.mesh.key, m.mesh.seq);
        if (!op) return; // stale, superseded or dropped
        op.reply = m.mesh;
        op.input = null;
        this.#port?.repaint();
        return;
      }
      case 'simCellError': {
        const op = this.#find(m.key, m.seq);
        if (!op) return;
        if (import.meta.env.DEV && !this.#warned) {
          this.#warned = true;
          console.warn(`[map] sim cell ${m.key} failed to mesh: ${m.message}`);
        }
        const entry = this.#entries.get(op.key)!;
        this.#unqueue(op);
        entry.op = null;
        this.#reconcile(entry);
        this.#placeCommits(op.commits);
        this.#port?.repaint();
        return;
      }
      case 'looks':
      case 'looksError':
        return; // Task 5
    }
  }

  takeSwaps(maxBytes: number): SimSwap[] {
    const out: SimSwap[] = [];
    let bytes = 0;
    while (this.#queue.length) {
      const op = this.#queue[0];
      if (!op.remove && !op.reply) break;
      const b = op.reply ? op.reply.vertices.byteLength + op.reply.indices.byteLength : 0;
      if (out.length && bytes + b > maxBytes) break;
      this.#queue.shift();
      bytes += b;
      out.push(this.#swap(op, b));
    }
    return out;
  }

  *cells(): IterableIterator<SimCell> {
    for (const e of this.#entries.values()) if (e.live) yield e.live.cell;
  }

  rowHit(row: number): SimHit | null {
    const src = this.#src.get(row);
    const projectId = this.#rows.keyOf(row);
    if (!src || projectId === undefined) return null;
    const { pack: c, slot: s } = src;
    const m = c.parcelMeta;
    return {
      row,
      kind: src.kind,
      projectId,
      meta: {
        parcelId: c.parcelIds[s],
        typology: TYPOLOGY_ORDER[m[4 * s + 3]],
        stories: m[4 * s + 2],
        units: m[4 * s],
        existingUnits: m[4 * s + 1]
      }
    };
  }

  stats(): SimStats {
    let cells = 0;
    let parts = 0;
    let bytes = 0;
    for (const e of this.#entries.values()) {
      if (!e.live) continue;
      cells++;
      parts += e.live.partCount;
      bytes += e.live.cell.bytes;
    }
    return {
      cells,
      parts,
      rows: this.#rows.size,
      remeshes: this.#remeshes,
      rowOnly: this.#rowOnly,
      pending: this.#queue.length,
      bytes
    };
  }

  // ---- internals -----------------------------------------------------------------------------

  /** Every row write goes through here (Task 5 keeps the model bit in this one place). */
  #writeRow(
    row: number,
    dates: ReturnType<typeof slotDates>,
    flags: number,
    riseStartMs: number,
    revisions: readonly RevisionWindow[]
  ): void {
    const v: RowValues = { ...dates, flags, riseStartMs, stageModel: 0 };
    this.#rows.write(row, v, revisions);
  }

  #post(op: Op): void {
    if (!this.#port || !op.input) return;
    // The input holds copies of the pack's arrays (ruling S7): nothing of the pack is transferred.
    this.#port.post({ type: 'simCell', cell: op.input }, []);
  }

  #find(key: string, seq: number): Op | undefined {
    const op = this.#entries.get(key)?.op;
    return op && !op.remove && op.seq === seq ? op : undefined;
  }

  #unqueue(op: Op): void {
    const i = this.#queue.indexOf(op);
    if (i >= 0) this.#queue.splice(i, 1);
  }

  /** Takes the entry's queued op off the queue (its reply will be ignored) and returns it. */
  #dropOp(entry: Entry): Op | null {
    const old = entry.op;
    if (!old) return null;
    this.#unqueue(old);
    entry.op = null;
    return old;
  }

  /** Queues the removal of the entry's live mesh (if any), then re-places `old`'s commits. */
  #queueRemoval(entry: Entry, old: Op | null): void {
    entry.pack = null;
    if (entry.live) {
      const op: Op = {
        key: entry.key,
        kind: entry.kind,
        seq: ++this.#seq,
        remove: true,
        input: null,
        reply: null,
        target: EMPTY,
        pack: null,
        slotRows: null,
        deferred: new Map(),
        commits: new Set(),
        parcels: new Set(entry.live.parcels)
      };
      entry.op = op;
      this.#queue.push(op);
    }
    this.#reconcile(entry);
    if (old) this.#placeCommits(old.commits);
  }

  #swap(op: Op, bytes: number): SimSwap {
    const entry = this.#entries.get(op.key)!;
    if (entry.op === op) entry.op = null;
    let cell: SimCell | null = null;
    if (op.remove) {
      entry.live = null;
    } else {
      cell = { key: op.key, kind: op.kind, mesh: op.reply!, slotRows: op.slotRows!, bytes };
      const pack = op.pack!;
      entry.live = {
        cell,
        projects: op.target,
        partCount: pack.partCount,
        parcels: pack.parcelIds
      };
      for (const [p, d] of op.deferred) {
        const row = this.#rows.rowOf(p);
        if (row === undefined) continue;
        this.#writeRow(row, d.dates, d.flags, NO_RISE, d.revisions);
        this.#src.set(row, { kind: op.kind, pack: d.pack, slot: d.slot });
      }
    }
    this.#reconcile(entry);
    this.lotDays.commit(op.commits);
    return { key: op.key, cell };
  }

  /**
   * Releases the rows the entry no longer needs: those neither the live mesh nor the queued op's
   * mesh holds. Forgets the entry once it holds nothing.
   */
  #reconcile(entry: Entry): void {
    const target = entry.op?.target ?? EMPTY;
    const live = entry.live?.projects ?? EMPTY;
    for (const p of entry.refs) {
      if (target.has(p) || live.has(p)) continue;
      const row = this.#rows.rowOf(p);
      this.#rows.release(p);
      entry.refs.delete(p);
      if (row !== undefined && this.#rows.rowOf(p) === undefined) this.#src.delete(row);
    }
    if (!entry.live && !entry.op && entry.refs.size === 0) this.#entries.delete(entry.key);
  }

  /** Each id commits with the last queued op whose cell holds it, else at once. */
  #placeCommits(ids: Iterable<ParcelId>): void {
    const now: ParcelId[] = [];
    outer: for (const id of ids) {
      for (let i = this.#queue.length - 1; i >= 0; i--) {
        if (this.#queue[i].parcels.has(id)) {
          this.#queue[i].commits.add(id);
          continue outer;
        }
      }
      now.push(id);
    }
    if (now.length) this.lotDays.commit(now);
  }
}
