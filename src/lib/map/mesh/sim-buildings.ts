// The receiving end of the simulated buildings (spec sec-sim, sec-diff, sec-rows, sec-lotdays,
// sec-looks, sec-models): each timeline cell is diffed per project against what is held. A
// project whose shape is unchanged is a row write; a changed, new or dropped project re-meshes its
// cell in the worker. /p's generated cells and the paint preview are always meshed, with rows
// complete from the start of time. Ops queue in request order and swap in `takeSwaps`, each with
// its deferred row writes, row releases, lot-day commits and onSwap hooks, so a cell's dates,
// shapes and demolitions change in one frame. The moved lot looks are one worker op of their own;
// project and construction models are instances keyed by row. A cell goes to the worker with each
// part's stand on the ground, once the map's ground has settled.
import { groundAt, type GroundGrid } from '$lib/data/ground-codec';
import type { ParcelId } from '$lib/data/parcel';
import type { TypologyId } from '$lib/generator';
import { OPEN_DAY } from '$lib/timelapse/time';
import { PATHWAYS } from '$lib/timelapse/types';
import {
  LOT_LOOK,
  TYPOLOGY_ORDER,
  type HideEntry,
  type LotLooks,
  type PackedCell,
  type TimedPackedCell
} from '../types';
import {
  slotDates,
  slotUsesLookups,
  TALL_GROUND,
  typicalDays,
  type SlotDates
} from '../timelapse/encode';
import type { MapGround } from '../ground/map-ground';
import { standsOf, type StandInput } from '../ground/stand';
import { gatePoint, lookStands } from '../timelapse/lot-looks';
import { lookZoomRange, ZOOM_UNBOUNDED } from '../timelapse/look-state';
import type { TimelineClock, TimelineLookups } from '../timelapse/types';
import { RISE_MS } from '../generated-controller';
import type { ModelId, ModelPlacement } from './lot-control';
import type { LotDays } from './lot-days';
import type { ModelRegistry, ModelUse } from './models';
import {
  NO_RISE,
  revisionsOf,
  ROW_FLAG,
  type ProjectRowStore,
  type RevisionWindow
} from './project-rows';
import type { LotRegistry } from './registry';
import { tileUnits } from './sim-frame';
import {
  STATE_W,
  type FromWorker,
  type LooksInput,
  type LooksMesh,
  type SimCellInput,
  type SimCellMesh,
  type ToWorker
} from './types';

/** An instance's lot field holds a project row (compare with `>>> 0`: the bit is the sign bit). */
export const MODEL_ROW_BIT = 0x8000_0000;
/** ... drawn only while the row constructs (the construction model). */
export const MODEL_BUILD_BIT = 0x4000_0000;
/** ... no row but a bridge's made model (map/structures.ts). */
export const MODEL_STRUCTURE_BIT = 0x2000_0000;

/** The moved lot looks: the worker's mesh and a texture of their records. */
export interface SimLooks {
  mesh: LooksMesh;
  /**
   * RGBA32F, 2 texels a record: [from, to, gate min zoom, gate max zoom], [gate x, gate y (z15 tile
   * units of the part frame's tile), lot registry index, the ground at the gate, metres (0 flat)].
   */
  records: Float32Array;
  recordLines: number;
}

/** Records a records-texture line holds (2 texels each). */
export const LOOK_RECORDS_PER_LINE = STATE_W / 2;

export interface SimPort {
  post(m: ToWorker, transfer: Transferable[]): void;
  repaint(): void;
}

export type SimKind = 'timeline' | 'generated' | 'preview';

export interface SimCell {
  key: string; // 't:' + cellId, 'g:' + cellId, 'preview'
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
  ground: MapGround;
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
  dates: SlotDates;
  flags: number;
  rise: number;
  revisions: readonly RevisionWindow[];
  pack: PackedCell;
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
  pack: PackedCell | null;
  /** The pack's `shapeKeys` (null for a removal). */
  keys: Uint32Array | null;
  slotRows: Uint32Array | null;
  /** The worker has its input. */
  sent: boolean;
  deferred: Map<string, Deferred>;
  /** Lot-day ids written when this op swaps. */
  commits: Set<ParcelId>;
  /** The lots the op's cell holds (a removal: the cell it removes). */
  parcels: Set<ParcelId>;
  /** Run, in order, in the takeSwaps that swaps this op (a superseded op's first). */
  onSwap: (() => void)[];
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
  pack: PackedCell | null;
  /** Projects this cell holds one row reference for. */
  refs: Set<string>;
}

/** Where a row's pick meta comes from: the last cell that wrote it. */
interface RowSource {
  kind: SimKind;
  pack: PackedCell;
  slot: number;
}

/** A project or construction model's instance, placed or waiting for an anchor. */
interface Instance extends ModelUse {
  /** The project model on its row: a construction model stands at its level. */
  project: ModelUse | undefined;
  row: number;
  bits: number;
  /** The row's pick parcel when placed. */
  pick: ParcelId | null;
  /** Placed at its placement anchor or its pick parcel's tile centre (else waiting, or at its footprint). */
  settled: boolean;
}

/** The looks op in flight: dropped by its reply, superseded by the next setLotLooks. */
interface LooksOp {
  seq: number;
  looks: LotLooks;
  input: LooksInput;
}

const MOVED_LOOKS: ReadonlySet<number> = new Set([
  LOT_LOOK.cleared,
  LOT_LOOK.slab,
  LOT_LOOK.stalledFloors
]);

/** Generated and preview rows: one revision over all time. */
const OPEN_REVISIONS: readonly RevisionWindow[] = [{ from: -OPEN_DAY, to: OPEN_DAY }];

/** A row complete from the start of time (generated buildings, the preview). */
function completeDates(c: PackedCell, s: number): SlotDates {
  return {
    ghostFrom: -OPEN_DAY,
    permitDay: -OPEN_DAY,
    readyDay: -OPEN_DAY,
    constructionDay: -OPEN_DAY,
    completeDay: -OPEN_DAY,
    endDay: OPEN_DAY,
    endKind: 0,
    constructionTypicalDays: 1,
    stories: Math.max(1, c.parcelMeta[4 * s + 2])
  };
}

/** The vertex mean of slot s's rings (each ring's closing vertex left out), or null with none. */
function footprintCentroid(c: PackedCell, s: number): [number, number] | null {
  let x = 0;
  let y = 0;
  let n = 0;
  for (let k = 0; k < c.partCount; k++) {
    if (c.partSlot[k] !== s) continue;
    for (let i = c.startIndices[k]; i < c.startIndices[k + 1] - 1; i++) {
      x += c.positions[2 * i];
      y += c.positions[2 * i + 1];
      n++;
    }
  }
  return n ? [x / n, y / n] : null;
}

function inputOf(key: string, seq: number, c: PackedCell, partRevision: Uint16Array): SimCellInput {
  // Copies of the pack's arrays (ruling S7): nothing of the pack is transferred.
  return {
    key,
    seq,
    positions: c.positions.slice(),
    startIndices: c.startIndices.slice(),
    partTopM: c.partTopM.slice(),
    partSlot: c.partSlot.slice(),
    partAppearance: c.partAppearance.slice(),
    partTypology: c.partTypology.slice(),
    partRevision,
    partStand: null
  };
}

/** Some of a cell's parts (ascending), as `standsOf` reads them. */
function partsOf(c: PackedCell & StandInput, parts: readonly number[]): StandInput {
  if (parts.length === c.partCount) return c;
  const two = (values: Float32Array | undefined) =>
    values &&
    Float32Array.from({ length: 2 * parts.length }, (_, i) => values[2 * parts[i >> 1] + (i & 1)]);
  const startIndices = new Uint32Array(parts.length + 1);
  parts.forEach(
    (k, i) => (startIndices[i + 1] = startIndices[i] + c.startIndices[k + 1] - c.startIndices[k])
  );
  const positions = new Float64Array(2 * startIndices[parts.length]);
  parts.forEach((k, i) =>
    positions.set(
      c.positions.subarray(2 * c.startIndices[k], 2 * c.startIndices[k + 1]),
      2 * startIndices[i]
    )
  );
  return {
    partCount: parts.length,
    startIndices,
    positions,
    partTopM: Float32Array.from(parts, (k) => c.partTopM[k]),
    partSlot: Uint32Array.from(parts, (k) => c.partSlot[k]),
    partWindow: two(c.partWindow),
    partGroundM: two(c.partGroundM)
  };
}

/** The moved records' rings and attributes, each with its global record index. */
function looksInputOf(seq: number, l: LotLooks): LooksInput {
  const moved: number[] = [];
  let verts = 0;
  for (let r = 0; r < l.kind.length; r++) {
    if (!MOVED_LOOKS.has(l.kind[r])) continue;
    moved.push(r);
    verts += l.startIndices[r + 1] - l.startIndices[r];
  }
  const n = moved.length;
  const input: LooksInput = {
    seq,
    positions: new Float64Array(2 * verts),
    startIndices: new Uint32Array(n + 1),
    record: new Uint32Array(n),
    kind: new Uint8Array(n),
    baseM: new Float32Array(n),
    topM: new Float32Array(n),
    stand: null
  };
  let v = 0;
  moved.forEach((r, i) => {
    const a = l.startIndices[r];
    const b = l.startIndices[r + 1];
    input.startIndices[i] = v;
    input.positions.set(l.positions.subarray(2 * a, 2 * b), 2 * v);
    v += b - a;
    input.record[i] = r;
    input.kind[i] = l.kind[r];
    input.baseM[i] = l.baseM[r];
    input.topM[i] = l.topM[r];
  });
  input.startIndices[n] = v;
  return input;
}

/** The moved records' stands, in the input's order. */
function looksStandOf(input: LooksInput, l: LotLooks, grid: GroundGrid): Float32Array {
  const stands = lookStands(l, grid);
  const out = new Float32Array(2 * input.record.length);
  input.record.forEach((r, i) => out.set(stands.subarray(2 * r, 2 * r + 2), 2 * i));
  return out;
}

const clampZoom = (z: number) => Math.max(-ZOOM_UNBOUNDED, Math.min(ZOOM_UNBOUNDED, z));

const FNV_BASIS = 0x811c9dc5;
const FNV_PRIME = 0x01000193;
const SEED_2 = 0x9e3779b9;
const PRIME_2 = 0x5bd1e995;

/**
 * The parts whose ground is read in one frame, by a hand-over step (TimelineController) and by the
 * cells that waited for the ground alike. Measured: a step of 30,000 projects stays under 25 ms
 * (docs/dev/map-perf.md, "The ground under a hand-over"). A cell with more goes alone.
 */
export const STAND_PARTS_PER_STEP = 5000;

/** Whether `own` more parts' ground can be read in a step that has read `parts`. */
export const fitsStandStep = (parts: number, own: number): boolean =>
  own === 0 || parts === 0 || parts + own <= STAND_PARTS_PER_STEP;

/** Slots’ stands held before the older half can go. */
const STANDS_KEPT = 65_536;

const EMPTY: Shapes = new Map();

/**
 * Per slot, two 32-bit FNV-1a-style hashes over 32-bit words (ruling S1) of its parts in part
 * order: vertex count, ring coordinates, top, appearance, typology, tall ground, revision index
 * and stored ground. Returns 2 words a slot.
 */
export function shapeKeys(c: PackedCell, partRevision: Uint16Array): Uint32Array {
  const slots = c.parcelIds.length;
  const h = new Uint32Array(2 * slots);
  for (let s = 0; s < slots; s++) {
    h[2 * s] = FNV_BASIS;
    h[2 * s + 1] = SEED_2;
  }
  const pos = new Uint32Array(c.positions.buffer, c.positions.byteOffset, 2 * c.positions.length);
  const top = new Uint32Array(c.partTopM.buffer, c.partTopM.byteOffset, c.partTopM.length);
  const { partGroundM } = c;
  const ground =
    partGroundM && new Uint32Array(partGroundM.buffer, partGroundM.byteOffset, partGroundM.length);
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
    if (ground)
      for (const word of [ground[2 * k], ground[2 * k + 1]]) {
        a = Math.imul(a ^ word, FNV_PRIME);
        b = Math.imul(b ^ word, PRIME_2);
      }
    h[2 * s] = a;
    h[2 * s + 1] = b;
  }
  return h;
}

/** `shapeKeys` with the cell's own revisions. */
function keysOf(c: PackedCell): Uint32Array {
  return shapeKeys(
    c,
    'partWindow' in c
      ? revisionsOf(c as TimedPackedCell).partRevision
      : new Uint16Array(c.partCount)
  );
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
  /** When the last /p rise to swap in ends (its swap + RISE_MS). */
  #riseEndMs = -Infinity;
  // The preview.
  #previewPack: PackedCell | null = null;
  #previewOpacity = 0;
  // The moved lot looks: what is live, and the op in flight.
  #looks: { looks: LotLooks; out: SimLooks } | null = null;
  #looksOp: LooksOp | null = null;
  /**
   * Lots whose new days wait for a timeline cell not yet handed over (`setHides`' `hold`): the
   * next `setTimelineCell` that holds the lot places its commit on that cell's op; `releaseHeld`
   * places the rest.
   */
  #held = new Set<ParcelId>();
  // Stage models.
  readonly #projectModels = new Map<string, ModelUse>();
  #slotProjects: ReadonlyMap<string, string> | null = null;
  #construction: ModelId | null = null;
  /** Keyed 'p:' + row key (project model) or 'c:' + row key (construction model). */
  readonly #instances = new Map<string, Instance>();
  /** Instance keys with no placement anchor and no tile centre yet, by pick parcel. */
  readonly #awaiting = new Map<ParcelId, Set<string>>();
  /** Slots' stands by shape key, and the ones before them: read again they move up, else they go. */
  #stands = new Map<string, Float32Array>();
  #olderStands = new Map<string, Float32Array>();
  /** The stands of the cells themselves, for as long as each is held. */
  #cellStands = new WeakMap<PackedCell, Float32Array>();

  /** Cells and looks wait for the ground, or for their share once it is in (`#sendShare`). */
  #waiting: boolean;
  #sentListeners = new Set<() => void>();

  constructor(deps: SimBuildingsDeps) {
    this.#deps = deps;
    this.#rows = deps.rows;
    this.lotDays = deps.lotDays;
    this.#waiting = deps.ground.state === 'loading';
    if (!this.#waiting) return;
    const settled = deps.ground.subscribe(() => {
      settled();
      this.#port?.repaint();
    });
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
    for (const op of this.#queue) op.sent = false;
    if (!port) return;
    for (const op of [...this.#queue]) this.#post(op);
    if (this.#waiting) port.repaint();
    if (this.#looksOp) this.#postLooks(this.#looksOp);
  }

  /** Queued ops plus the looks op in flight. */
  get pending(): number {
    return this.#queue.length + (this.#looksOp ? 1 : 0);
  }

  /** The queued ops of one kind (the generated controller's `pending` reads its own). */
  pendingOf(kind: SimKind): number {
    let n = 0;
    for (const op of this.#queue) if (op.kind === kind) n++;
    return n;
  }

  /** Some /p rise drawn is still growing: the mesh layer repaints until it ends. */
  get rising(): boolean {
    return this.#deps.now() < this.#riseEndMs;
  }

  get previewOpacity(): number {
    return this.#previewOpacity;
  }

  /** Cells wait for the ground, or for their share once it is in. */
  get waiting(): boolean {
    return this.#waiting;
  }

  /** Calls `fn` once the last cell that waited has gone out; returns the unsubscribe. */
  onSent(fn: () => void): () => void {
    this.#sentListeners.add(fn);
    return () => this.#sentListeners.delete(fn);
  }

  /**
   * Two floats a part, baseM and footM (ground/stand.ts), or null while the map is flat or its
   * ground on the way. A slot whose shape was measured before is not measured again, and a cell that
   * has gone out is only looked up; while cells wait, any other is measured here, however many.
   */
  standsOf(cell: PackedCell): Float32Array | null {
    if (!this.#deps.ground.grid) return null;
    return this.#cellStands.get(cell) ?? this.#standsOf(cell, keysOf(cell));
  }

  /**
   * The parts whose ground `setTimelineCell` would read for the cell: none for a shape measured
   * before, on a flat map, or while cells wait for the ground.
   */
  partsToStand(cell: PackedCell): number {
    if (this.#waiting || !this.#deps.ground.grid) return 0;
    return this.#partsToStand(cell, keysOf(cell));
  }

  setTimelineCell(cell: TimedPackedCell, lookups: TimelineLookups | null): void {
    const key = 't:' + cell.cellId;
    const entry = this.#entry(key, 'timeline');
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
      superseded = this.#dropOp(entry);
      this.#newOp(entry, cell, h, next, superseded);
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
        entry.op!.deferred.set(p, { dates, flags, rise: NO_RISE, revisions, pack: cell, slot: s });
      } else {
        entry.op?.deferred.delete(p);
        this.#writeRow(
          row,
          p,
          { kind: 'timeline', pack: cell, slot: s },
          dates,
          flags,
          NO_RISE,
          revisions
        );
      }
    }

    if (!equal) {
      const op = entry.op!;
      for (let s = 0; s < slots; s++) op.slotRows![s] = this.#rows.rowOf(cell.slotProjectIds[s])!;
      op.input = inputOf(key, op.seq, cell, partRevision);
      this.#remeshes++;
      this.#post(op);
    } else {
      this.#rowOnly++;
      // read in the step that counted it (`partsToStand`)
      if (!this.#waiting) this.#standsOf(cell, h);
    }
    this.#reconcile(entry);
    if (superseded) this.#placeCommits(superseded.commits);
    // Lots of this cell whose days waited for it: they ride with its op (at once with no op).
    if (this.#held.size > 0) {
      const mine: ParcelId[] = [];
      for (const id of cell.parcelIds) if (this.#held.delete(id)) mine.push(id);
      if (mine.length > 0) this.#placeCommits(mine);
    }
    this.#port?.repaint();
  }

  removeTimelineCell(cellId: string): void {
    const entry = this.#entries.get('t:' + cellId);
    if (!entry) return;
    this.#queueRemoval(entry, this.#dropOp(entry));
    this.#port?.repaint();
  }

  clearTimeline(): void {
    this.#clearKind('timeline');
  }

  /**
   * /p's cell: rows `gen:<parcelId>`, complete from the start of time; slots at or after
   * `rising.fromSlot` rise over RISE_MS from the op's swap (`startMs`, the request time, only
   * marks them rising: the rise is first drawn at the swap). Always meshed (no diff). `onSwap` runs in the
   * takeSwaps that swaps it (with a superseded op's hooks first), so hide changes ride with it.
   */
  setGeneratedCell(
    pack: PackedCell,
    rising: { fromSlot: number; startMs: number } | null,
    onSwap?: () => void
  ): void {
    this.#setComplete('g:' + pack.cellId, 'generated', 'gen:', pack, rising, onSwap);
  }

  /**
   * Queues the removal of the cell; `onSwap` (after any superseded op's hooks) runs with it, or at
   * once when nothing of the cell is drawn.
   */
  removeGeneratedCell(cellId: string, onSwap?: () => void): void {
    const entry = this.#entries.get('g:' + cellId);
    const hooks: (() => void)[] = [];
    if (entry) {
      const old = this.#dropOp(entry);
      if (old) hooks.push(...old.onSwap);
      this.#queueRemoval(entry, old);
    }
    if (onSwap) hooks.push(onSwap);
    if (entry?.op) entry.op.onSwap.push(...hooks);
    else for (const f of hooks) f();
    this.#port?.repaint();
  }

  /** Drops queued generated ops (and their hooks) and queues the removal of every held one. */
  clearGenerated(): void {
    this.#clearKind('generated');
  }

  /** The paint preview: a new pack replaces the old through the queue; an opacity change posts nothing. */
  setPreview(p: { pack: PackedCell; opacity: number } | null): void {
    if (!p) {
      this.#previewPack = null;
      this.#previewOpacity = 0;
      const entry = this.#entries.get('preview');
      if (entry) this.#queueRemoval(entry, this.#dropOp(entry));
      this.#port?.repaint();
      return;
    }
    this.#previewOpacity = p.opacity;
    if (p.pack !== this.#previewPack) {
      this.#previewPack = p.pack;
      this.#setComplete('preview', 'preview', 'preview:', p.pack, null);
    }
    this.#port?.repaint();
  }

  /**
   * The history's lot looks: cleared, slab and stalled floors go to the worker as one op (the
   * other kinds stay on deck). The live looks stay until the new ones arrive; null clears at once.
   */
  setLotLooks(l: LotLooks | null): void {
    if (!l) {
      this.#looksOp = null;
      this.#looks = null;
    } else {
      const seq = ++this.#seq;
      this.#looksOp = { seq, looks: l, input: looksInputOf(seq, l) };
      this.#postLooks(this.#looksOp);
    }
    this.#port?.repaint();
  }

  /** The live moved looks; a new object whenever they change. */
  looks(): SimLooks | null {
    return this.#looks?.out ?? null;
  }

  /** A moved look's project and lot, as `lotLookup` returns them. */
  lookHit(record: number): { projectId: string; parcelId: ParcelId } | null {
    const l = this.#looks?.looks;
    if (!l || !(record >= 0 && record < l.kind.length) || !MOVED_LOOKS.has(l.kind[record]))
      return null;
    return { projectId: l.projectId[record], parcelId: l.parcelId[record] };
  }

  /**
   * A model stands in for the project's every row (on the history page, every slot
   * `setSlotProjects` maps to it), placed at `placement.anchor`, else the pick parcel's tile
   * centre, else its slot's footprint centroid until a tile centre comes (ruling S4). The rows'
   * massing draws nothing (ROW_FLAG.model). It picks as its row.
   */
  assignProjectModel(projectId: string, model: ModelId, placement: ModelPlacement = {}): void {
    if (!this.#deps.models.mesh(model))
      throw new Error(`assignProjectModel: ${model} is not registered`);
    this.#projectModels.set(projectId, { model, placement });
    this.#resyncModels((key) => this.#projectOf(key) === projectId);
    this.#port?.repaint();
  }

  removeProjectModel(projectId: string): void {
    if (!this.#projectModels.delete(projectId)) return;
    this.#resyncModels((key) => this.#projectOf(key) === projectId);
    this.#port?.repaint();
  }

  /**
   * One instance of `model` on every timeline row with a finite construction day, drawn while the
   * row constructs; it picks as its row. Null drops them all.
   */
  setConstructionModel(model: ModelId | null): void {
    if (model === this.#construction) return;
    if (model && !this.#deps.models.mesh(model))
      throw new Error(`setConstructionModel: ${model} is not registered`);
    this.#construction = model;
    this.#resyncModels(null);
    this.#port?.repaint();
  }

  /** The history feed's `slotOf`: slot id (a row key) → project id. */
  setSlotProjects(m: ReadonlyMap<string, string> | null): void {
    this.#slotProjects = m;
    this.#resyncModels(null);
    this.#port?.repaint();
  }

  /** A lot's first tile centre: instances waiting on it as their pick parcel are placed there. */
  noteCentre(key: string, lngLat: [number, number]): void {
    const waiting = this.#awaiting.get(key as ParcelId);
    if (!waiting) return;
    this.#awaiting.delete(key as ParcelId);
    for (const ik of waiting) {
      const inst = this.#instances.get(ik);
      if (!inst || inst.pick !== key) continue;
      inst.settled = true;
      this.#placeInstance(ik, inst, lngLat);
    }
    this.#port?.repaint();
  }

  /** After `ModelRegistry.unregister(model)`: forgets every project and construction use of it. */
  forgetModel(model: ModelId): void {
    for (const [projectId, pm] of [...this.#projectModels])
      if (pm.model === model) this.#projectModels.delete(projectId);
    if (this.#construction === model) this.#construction = null;
    this.#resyncModels(null);
    for (const [ik, inst] of [...this.#instances]) if (inst.model === model) this.#dropInstance(ik);
    this.#port?.repaint();
  }

  /**
   * `hold`: the update's cells are still being handed over (TimelineController's steps). A changed
   * lot that no queued op holds waits for the `setTimelineCell` of a cell that holds it, or for
   * `releaseHeld`. A `replace` first places what an earlier update left held.
   */
  setHides(
    h:
      | { replace: readonly HideEntry[] }
      | { add: readonly HideEntry[]; restore: readonly ParcelId[] },
    hold = false
  ): void {
    if ('replace' in h) this.releaseHeld();
    const changed =
      'replace' in h ? this.lotDays.replace(h.replace) : this.lotDays.amend(h.add, h.restore);
    if (hold) {
      const place: ParcelId[] = [];
      for (const id of changed) {
        if (this.#held.has(id) || this.#queuedOpHolds(id)) place.push(id);
        else this.#held.add(id);
      }
      // A lot already held stays held (#placeCommits keeps it there).
      this.#placeCommits(place);
    } else this.#placeCommits(changed);
    this.#port?.repaint();
  }

  /** Places every held lot's commit: on a queued op that holds it, else at once. */
  releaseHeld(): void {
    if (this.#held.size === 0) return;
    const ids = [...this.#held];
    this.#held.clear();
    this.#placeCommits(ids);
  }

  #queuedOpHolds(id: ParcelId): boolean {
    for (const op of this.#queue) if (op.parcels.has(id)) return true;
    return false;
  }

  setLookups(l: TimelineLookups | null): void {
    for (const entry of this.#entries.values()) {
      if (entry.kind !== 'timeline' || !entry.pack) continue;
      const c = entry.pack as TimedPackedCell;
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
        if (op) this.#fail(op, m.message);
        return;
      }
      case 'looks': {
        const op = this.#looksOp;
        if (!op || m.mesh.seq !== op.seq) return;
        this.#looksOp = null;
        this.#looks = { looks: op.looks, out: this.#looksOf(op.looks, m.mesh) };
        this.#port?.repaint();
        return;
      }
      case 'looksError':
        if (this.#looksOp?.seq === m.seq) this.#failLooks(m.message);
        return;
    }
  }

  /** Whether the next op in the queue could swap now (a takeSwaps over budget left it). */
  get swapReady(): boolean {
    const op = this.#queue[0];
    return !!op && (op.remove || !!op.reply);
  }

  /** Once a frame: the swaps that are ready, and a share of what waited for the ground. */
  takeSwaps(maxBytes: number): SimSwap[] {
    this.#sendShare();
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

  /** The newest pack of every cell held; a queued one is drawn from its swap on. */
  *packs(): IterableIterator<PackedCell> {
    for (const e of this.#entries.values()) if (e.pack) yield e.pack;
  }

  /** A timeline row's project, a generated row's slot (no project); null for preview rows. */
  rowHit(row: number): SimHit | null {
    const src = this.#src.get(row);
    const key = this.#rows.keyOf(row);
    if (!src || key === undefined || src.kind === 'preview') return null;
    const { pack: c, slot: s } = src;
    const m = c.parcelMeta;
    return {
      row,
      kind: src.kind,
      projectId: src.kind === 'timeline' ? key : null,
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
      pending: this.pending,
      bytes
    };
  }

  // ---- internals -----------------------------------------------------------------------------

  /**
   * Every row write goes through here: it keeps ROW_FLAG.model on a row a project model stands in
   * for (ruling B2), records the row's source for rowHit and anchors, and follows the row's models.
   */
  #writeRow(
    row: number,
    key: string,
    src: RowSource,
    dates: SlotDates,
    flags: number,
    riseStartMs: number,
    revisions: readonly RevisionWindow[]
  ): void {
    const timeline = src.kind === 'timeline';
    const model = timeline && this.#modelOf(key) ? ROW_FLAG.model : 0;
    this.#rows.write(
      row,
      { ...dates, flags: flags | model, riseStartMs, stageModel: 0 },
      revisions
    );
    this.#src.set(row, src);
    if (timeline) this.#syncModels(row, key, dates.constructionDay);
  }

  /** A cell's stands by slot, as far as they are held (`keys`: its `shapeKeys`). */
  #heldStands(cell: PackedCell, keys: Uint32Array) {
    const names = cell.parcelIds.map((_, s) => `${keys[2 * s]} ${keys[2 * s + 1]}`);
    const held = names.map((name) => this.#stands.get(name) ?? this.#olderStands.get(name));
    return { names, held };
  }

  #partsToStand(cell: PackedCell & StandInput, keys: Uint32Array): number {
    const { held } = this.#heldStands(cell, keys);
    let parts = 0;
    for (let k = 0; k < cell.partCount; k++)
      if (!held[cell.partSlot[k]] && !Number.isFinite(cell.partGroundM?.[2 * k])) parts++;
    return parts;
  }

  /** `standsOf` with the cell's `shapeKeys` in hand. */
  #standsOf(cell: PackedCell, keys: Uint32Array): Float32Array | null {
    const { grid } = this.#deps.ground;
    if (!grid) return null;
    const slots = cell.parcelIds.length;
    const { names, held } = this.#heldStands(cell, keys);
    const missing: number[] = [];
    for (let k = 0; k < cell.partCount; k++) if (!held[cell.partSlot[k]]) missing.push(k);
    if (missing.length) {
      const measured = standsOf(grid, partsOf(cell, missing));
      const bySlot = new Map<number, number[]>();
      missing.forEach((k, i) => {
        const stands = bySlot.get(cell.partSlot[k]);
        const own = [measured[2 * i], measured[2 * i + 1]];
        if (stands) stands.push(...own);
        else bySlot.set(cell.partSlot[k], own);
      });
      for (const [s, stands] of bySlot) held[s] = Float32Array.from(stands);
    }
    held.forEach((stands, s) => stands && this.#stands.set(names[s], stands));
    if (this.#stands.size > STANDS_KEPT) {
      this.#olderStands = this.#stands;
      this.#stands = new Map();
    }
    const out = new Float32Array(2 * cell.partCount);
    const read = new Uint32Array(slots);
    for (let k = 0; k < cell.partCount; k++) {
      const s = cell.partSlot[k];
      const at = 2 * read[s]++;
      out.set(held[s]!.subarray(at, at + 2), 2 * k);
    }
    this.#cellStands.set(cell, out);
    return out;
  }

  /** Sends the op's cell on its stand, unless it has its reply or waits (`#waiting`). */
  #post(op: Op): void {
    if (this.#port && op.input && !this.#waiting) this.#send(op, this.#port);
  }

  #send(op: Op, port: SimPort): void {
    const input = op.input!;
    try {
      input.partStand ??= this.#standsOf(op.pack!, op.keys!);
    } catch (e) {
      this.#fail(op, e instanceof Error ? e.message : String(e));
      return;
    }
    op.sent = true;
    // The input holds copies of the pack's arrays (ruling S7): nothing of the pack is transferred.
    port.post({ type: 'simCell', cell: input }, []);
  }

  /**
   * The cells that waited for the ground, in queue order: a frame sends as many as read the ground
   * under STAND_PARTS_PER_STEP parts, and asks for the next frame while any are left. A cell given
   * meanwhile waits behind them, and the lot looks go in a frame after the last; once none is left,
   * both go as they are given.
   */
  #sendShare(): void {
    const port = this.#port;
    if (!this.#waiting || !port || this.#deps.ground.state === 'loading') return;
    const flat = !this.#deps.ground.grid;
    let parts = 0;
    for (const op of [...this.#queue]) {
      // a failed cell's hooks may have dropped it
      if (!op.input || op.sent || this.#entries.get(op.key)?.op !== op) continue;
      const own = flat || op.input.partStand ? 0 : this.#partsToStand(op.pack!, op.keys!);
      if (!fitsStandStep(parts, own)) {
        port.repaint();
        return;
      }
      parts += own;
      this.#send(op, port);
    }
    if (this.#looksOp && !flat && parts > 0) {
      port.repaint();
      return;
    }
    this.#waiting = false;
    if (this.#looksOp) this.#postLooks(this.#looksOp);
    for (const fn of [...this.#sentListeners]) fn();
  }

  /** Drops an op whose cell cannot be meshed. */
  #fail(op: Op, message: string): void {
    if (import.meta.env.DEV && !this.#warned) {
      this.#warned = true;
      console.warn(`[map] sim cell ${op.key} failed to mesh: ${message}`);
    }
    const entry = this.#entries.get(op.key)!;
    // Its hooks keep their place in the queue's order: they run with the op before it, or
    // now when nothing is before it. The cell is not drawn, but what rode with it still happens.
    const i = this.#queue.indexOf(op);
    this.#unqueue(op);
    entry.op = null;
    this.#reconcile(entry);
    this.#placeCommits(op.commits);
    if (i > 0) this.#queue[i - 1].onSwap.push(...op.onSwap);
    else for (const f of op.onSwap) f();
    this.#port?.repaint();
  }

  /** Sends the looks on their stands, unless they wait (`#waiting`). */
  #postLooks(op: LooksOp): void {
    if (!this.#port || this.#waiting) return;
    const { grid } = this.#deps.ground;
    try {
      if (grid) op.input.stand ??= looksStandOf(op.input, op.looks, grid);
    } catch (e) {
      this.#failLooks(e instanceof Error ? e.message : String(e));
      return;
    }
    // Kept (not transferred) so attach can post it again to a new worker.
    this.#port.post({ type: 'looks', looks: op.input }, []);
  }

  /** Drops the looks op: looks that cannot be meshed are not drawn. */
  #failLooks(message: string): void {
    if (import.meta.env.DEV && !this.#warned) {
      this.#warned = true;
      console.warn(`[map] lot looks failed to mesh: ${message}`);
    }
    this.#looksOp = null;
    this.#looks = null;
    this.#port?.repaint();
  }

  #entry(key: string, kind: SimKind): Entry {
    let entry = this.#entries.get(key);
    if (!entry) {
      entry = { key, kind, live: null, op: null, pack: null, refs: new Set() };
      this.#entries.set(key, entry);
    }
    return entry;
  }

  /** Queues a mesh op for the entry (the caller fills slotRows and input), after `superseded`. */
  #newOp(
    entry: Entry,
    pack: PackedCell,
    keys: Uint32Array,
    target: Shapes,
    superseded: Op | null
  ): Op {
    const op: Op = {
      key: entry.key,
      kind: entry.kind,
      seq: ++this.#seq,
      remove: false,
      input: null,
      reply: null,
      target,
      pack,
      keys,
      slotRows: new Uint32Array(pack.parcelIds.length),
      sent: false,
      deferred: new Map(),
      commits: new Set(),
      // The lots the swap changes: the new pack's, the live mesh's (projects it drops stay drawn
      // until the swap) and the replaced op's.
      parcels: new Set([
        ...pack.parcelIds,
        ...(entry.live?.parcels ?? []),
        ...(superseded?.parcels ?? [])
      ]),
      onSwap: superseded ? [...superseded.onSwap] : []
    };
    entry.op = op;
    this.#queue.push(op);
    return op;
  }

  /** A generated or preview cell: every row complete, written at the op's swap. */
  #setComplete(
    key: string,
    kind: 'generated' | 'preview',
    prefix: string,
    pack: PackedCell,
    rising: { fromSlot: number; startMs: number } | null,
    onSwap?: () => void
  ): void {
    const entry = this.#entry(key, kind);
    const superseded = this.#dropOp(entry);
    const slots = pack.parcelIds.length;
    const target: Shapes = new Map();
    for (let s = 0; s < slots; s++)
      target.set(prefix + pack.parcelIds[s], { h1: 0, h2: 0, slot: s });
    const partRevision = new Uint16Array(pack.partCount);
    const op = this.#newOp(entry, pack, shapeKeys(pack, partRevision), target, superseded);
    if (onSwap) op.onSwap.push(onSwap);
    entry.pack = pack;
    for (let s = 0; s < slots; s++) {
      const k = prefix + pack.parcelIds[s];
      if (!entry.refs.has(k)) {
        this.#rows.acquire(k);
        entry.refs.add(k);
      }
      op.slotRows![s] = this.#rows.rowOf(k)!;
      const rise = rising && s >= rising.fromSlot ? rising.startMs : NO_RISE;
      op.deferred.set(k, {
        dates: completeDates(pack, s),
        flags: 0,
        rise,
        revisions: OPEN_REVISIONS,
        pack,
        slot: s
      });
    }
    op.input = inputOf(key, op.seq, pack, partRevision);
    this.#remeshes++;
    this.#post(op);
    this.#reconcile(entry);
    if (superseded) this.#placeCommits(superseded.commits);
    this.#port?.repaint();
  }

  /** Drops every queued op of the kind (hooks included) and queues the removal of each held mesh. */
  #clearKind(kind: SimKind): void {
    const commits: ParcelId[] = [];
    for (const entry of [...this.#entries.values()]) {
      if (entry.kind !== kind) continue;
      const old = this.#dropOp(entry);
      if (old) commits.push(...old.commits);
      this.#queueRemoval(entry, null);
    }
    this.#placeCommits(commits);
    this.#port?.repaint();
  }

  /** The records texture for the looks' mesh: each moved record's days, gate, lot and ground. */
  #looksOf(l: LotLooks, mesh: LooksMesh): SimLooks {
    const n = l.kind.length;
    const recordLines = Math.max(1, Math.ceil(n / LOOK_RECORDS_PER_LINE));
    const records = new Float32Array(recordLines * STATE_W * 4);
    const point = new Float64Array(2 * n);
    const { grid } = this.#deps.ground;
    for (const part of mesh.parts) {
      for (const r of part.records) {
        gatePoint(l, r, l.startIndices[r], l.startIndices[r + 1], point);
        const [gx, gy] = tileUnits(part.frame, point[2 * r], point[2 * r + 1]);
        const [min, max] = lookZoomRange(l.kind[r] as (typeof LOT_LOOK)[keyof typeof LOT_LOOK]);
        records.set(
          [
            l.from[r],
            l.to[r],
            clampZoom(min),
            clampZoom(max),
            gx,
            gy,
            this.#deps.registry.indexOf(l.parcelId[r]),
            grid ? groundAt(grid, point[2 * r], point[2 * r + 1]) : 0
          ],
          8 * r
        );
      }
    }
    return { mesh, records, recordLines };
  }

  // ---- stage models ----------------------------------------------------------------------------

  #projectOf(key: string): string {
    return this.#slotProjects?.get(key) ?? key;
  }

  #modelOf(key: string): ModelUse | undefined {
    return this.#projectModels.size ? this.#projectModels.get(this.#projectOf(key)) : undefined;
  }

  /** Re-follows the models of every timeline row (or those whose key `only` takes). */
  #resyncModels(only: ((key: string) => boolean) | null): void {
    for (const [row, src] of this.#src) {
      if (src.kind !== 'timeline') continue;
      const key = this.#rows.keyOf(row);
      if (key === undefined || (only && !only(key))) continue;
      this.#rows.setFlag(row, ROW_FLAG.model, this.#modelOf(key) !== undefined);
      this.#syncModels(row, key, this.#rows.read(row).values.constructionDay);
    }
  }

  /** The row's project-model and construction-model instances, as they should be now. */
  #syncModels(row: number, key: string, constructionDay: number): void {
    if (!this.#projectModels.size && !this.#construction && !this.#instances.size) return;
    const project = this.#modelOf(key);
    this.#syncInstance('p:' + key, project ?? null, row, MODEL_ROW_BIT, project);
    const model = constructionDay < OPEN_DAY ? this.#construction : null;
    const anchor = project?.placement.anchor;
    this.#syncInstance(
      'c:' + key,
      model && { model, placement: anchor ? { anchor } : {} },
      row,
      MODEL_ROW_BIT | MODEL_BUILD_BIT,
      project
    );
  }

  #syncInstance(
    ik: string,
    use: ModelUse | null,
    row: number,
    bits: number,
    project: ModelUse | undefined
  ): void {
    const have = this.#instances.get(ik);
    if (!use) {
      if (have) this.#dropInstance(ik);
      return;
    }
    const { model, placement } = use;
    const src = this.#src.get(row);
    const pick = src ? src.pack.parcelIds[src.slot] : null;
    // An assigned project model is a new object, so one assigned again is placed again.
    if (have?.model === model && have.project === project && have.row === row && have.pick === pick)
      return;
    if (have) this.#unawait(ik, have.pick);
    let anchor = placement.anchor ?? (pick !== null ? this.#deps.centreOf(pick) : null);
    const settled = anchor !== null;
    const inst: Instance = { model, placement, project, row, bits, pick, settled };
    // Ruling S4: a lot no tile carries (vacant, parking) never reports a centre; the slot's own
    // footprint stands in until one does.
    if (!anchor && src) anchor = footprintCentroid(src.pack, src.slot);
    this.#instances.set(ik, inst);
    if (!inst.settled && pick !== null) {
      let set = this.#awaiting.get(pick);
      if (!set) this.#awaiting.set(pick, (set = new Set()));
      set.add(ik);
    }
    if (anchor) this.#placeInstance(ik, inst, anchor);
    else this.#deps.models.drop(ik);
  }

  #placeInstance(ik: string, inst: Instance, anchor: [number, number]): void {
    const { model, placement, row, bits, project } = inst;
    const on = bits & MODEL_BUILD_BIT ? project : undefined;
    this.#deps.models.place(model, ik, anchor, placement, (row | bits) >>> 0, on);
  }

  #dropInstance(ik: string): void {
    const have = this.#instances.get(ik);
    if (!have) return;
    this.#deps.models.drop(ik);
    this.#unawait(ik, have.pick);
    this.#instances.delete(ik);
  }

  #unawait(ik: string, pick: ParcelId | null): void {
    if (pick === null) return;
    const set = this.#awaiting.get(pick);
    if (!set) return;
    set.delete(ik);
    if (!set.size) this.#awaiting.delete(pick);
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
        keys: null,
        slotRows: null,
        sent: false,
        deferred: new Map(),
        commits: new Set(),
        parcels: new Set(entry.live.parcels),
        onSwap: []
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
      // A rise starts at its swap, where it is first drawn (the request's start would lose the
      // frames spent meshing).
      const now = this.#deps.now();
      for (const [p, d] of op.deferred) {
        const row = this.#rows.rowOf(p);
        if (row === undefined) continue;
        const src = { kind: op.kind, pack: d.pack, slot: d.slot };
        const rise = d.rise === NO_RISE ? NO_RISE : now;
        if (rise !== NO_RISE) this.#riseEndMs = now + RISE_MS;
        this.#writeRow(row, p, src, d.dates, d.flags, rise, d.revisions);
      }
    }
    this.#reconcile(entry);
    this.lotDays.commit(op.commits);
    for (const f of op.onSwap) f();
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
      if (row !== undefined && this.#rows.rowOf(p) === undefined) {
        this.#src.delete(row);
        // A released row loses its model instances.
        this.#dropInstance('p:' + p);
        this.#dropInstance('c:' + p);
      }
    }
    if (!entry.live && !entry.op && entry.refs.size === 0) this.#entries.delete(entry.key);
  }

  /** Each id commits with the last queued op whose cell holds it, else at once. */
  #placeCommits(ids: Iterable<ParcelId>): void {
    const now: ParcelId[] = [];
    outer: for (const id of ids) {
      if (this.#held.has(id)) continue; // waits for its cell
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
