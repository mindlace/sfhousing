// Pure, worker-safe hide mirror and slice planning.
import type { ParcelId } from '$lib/data/parcel';
import type { GeneratedUpdate } from './types';

export function applyHideDiff(
  mirror: Set<ParcelId>,
  d: { add: readonly ParcelId[]; remove: readonly ParcelId[] }
): void {
  for (const id of d.remove) mirror.delete(id);
  for (const id of d.add) mirror.add(id);
}

export interface Slice {
  cells: GeneratedUpdate['cells'];
  /** removedCells that drop in this slice; their `remove` ids ride in the same slice. */
  removed: string[];
  add: ParcelId[];
  remove: ParcelId[];
}

/** A slice closes once it holds this many hide ids (spec §4.5). */
export const SLICE_IDS = 2000;
/**
 * A slice closes once it holds this many cells (cells + removedCells). deck tessellates a
 * repacked cell on its next render at ~4.5 ms per 1500-parcel cell (measured, C5), so 4 cells
 * keep the per-frame tessellation around ≤ 20 ms and the frame gap within §4.12's 50 ms. The
 * timeline controller's install and re-encode slices also close at MAX_PARTS_PER_SLICE parts
 * (`capSlices`), whichever comes first; the generated controller's (`planSlices`) close at this
 * many cells or SLICE_IDS hide ids.
 */
export const MAX_CELLS_PER_SLICE = 4;
/**
 * The timeline's per-frame cell budget while a run swap installs over the old run (run slider
 * spec). Count-based like MAX_CELLS_PER_SLICE: deck tessellates at the next render, not in
 * `install`, so a JS time budget would miss the cost. Provisional: not yet tuned on the live
 * run-switch bench (docs/dev/map-perf.md "Run slider switch"; the run was deferred). At ~4.5 ms
 * per cell, 16 cells is an estimated 70-80 ms frame, over §4.12's 50 ms long-task budget: an
 * owner decision once measured.
 */
export const SWAP_CELLS_PER_SLICE = 16;
/**
 * A timeline install or re-encode slice also closes once its cells hold this many parts
 * (`capSlices`). The history's 3 km cells hold 130 to 4,700 parts, so 4 of them could overrun
 * the 50 ms frame gap (52 ms measured); at this cap they go about 2 a frame (34 ms). A cell over
 * the cap installs alone. Run swaps keep their own cell budget (SWAP_CELLS_PER_SLICE).
 */
export const MAX_PARTS_PER_SLICE = 6000;

/**
 * Groups units into slices in order: a slice closes at `maxCells` units, or before a unit whose
 * parts would take it over `maxParts`. A unit over `maxParts` goes alone; a unit of 0 parts (a
 * removed cell) counts against the cell cap only.
 */
export function capSlices<T>(
  units: readonly T[],
  partsOf: (u: T) => number,
  maxCells: number,
  maxParts: number
): T[][] {
  const out: T[][] = [];
  let cur: T[] = [];
  let parts = 0;
  for (const u of units) {
    const p = partsOf(u);
    if (cur.length >= maxCells || (cur.length > 0 && parts + p > maxParts)) {
      out.push(cur);
      cur = [];
      parts = 0;
    }
    cur.push(u);
    parts += p;
  }
  if (cur.length > 0) out.push(cur);
  return out;
}

/**
 * Splits an update into slices applied one per frame. A slice closes when it reaches
 * SLICE_IDS ids or MAX_CELLS_PER_SLICE cells; a cell is never split. Each `add` rides with the
 * first cell whose packs hold it; each `remove` rides with the cell that held the parcel before
 * this update (`prevCellOf`), whether that cell is repacked (`cells`) or dropped
 * (`removedCells`). So a building is never hidden before its replacement layer exists, and an
 * existing building is restored in the same slice its generated replacement disappears.
 * Orphan adds and removes whose previous cell is unknown or untouched go in slice 0.
 */
export function planSlices(
  u: GeneratedUpdate,
  prevCellOf: (id: ParcelId) => string | undefined = () => undefined
): Slice[] {
  const { add, remove } = u.hide;
  if (
    add.length + remove.length <= SLICE_IDS &&
    u.cells.length + u.removedCells.length <= MAX_CELLS_PER_SLICE
  ) {
    return [{ cells: u.cells, removed: [...u.removedCells], add: [...add], remove: [...remove] }];
  }

  // One unit per touched cell, in update order: repacked cells, then removed cells.
  interface Unit {
    cell: GeneratedUpdate['cells'][number] | null;
    removed: string | null;
    add: ParcelId[];
    remove: ParcelId[];
  }
  const units: Unit[] = [];
  const unitOf = new Map<string, Unit>();
  for (const c of u.cells) {
    const unit: Unit = { cell: c, removed: null, add: [], remove: [] };
    units.push(unit);
    if (!unitOf.has(c.settled.cellId)) unitOf.set(c.settled.cellId, unit);
  }
  for (const id of u.removedCells) {
    const unit: Unit = { cell: null, removed: id, add: [], remove: [] };
    units.push(unit);
    if (!unitOf.has(id)) unitOf.set(id, unit);
  }

  const head: Slice = { cells: [], removed: [], add: [], remove: [] };
  if (add.length > 0) {
    const addSet = new Set(add);
    const placed = new Set<ParcelId>();
    for (const unit of units) {
      const c = unit.cell;
      if (!c) continue;
      for (const p of [c.settled, ...(c.rising ? [c.rising] : [])]) {
        for (const id of p.parcelIds) {
          if (addSet.has(id) && !placed.has(id)) {
            placed.add(id);
            unit.add.push(id);
          }
        }
      }
    }
    for (const id of add) if (!placed.has(id)) head.add.push(id);
  }
  for (const id of remove) {
    const prev = prevCellOf(id);
    const unit = prev === undefined ? undefined : unitOf.get(prev);
    (unit ? unit.remove : head.remove).push(id);
  }

  const ids = (s: Slice) => s.add.length + s.remove.length;
  const cellCount = (s: Slice) => s.cells.length + s.removed.length;
  const slices: Slice[] = [head];
  let cur = head;
  for (const unit of units) {
    if (ids(cur) >= SLICE_IDS || cellCount(cur) >= MAX_CELLS_PER_SLICE) {
      cur = { cells: [], removed: [], add: [], remove: [] };
      slices.push(cur);
    }
    if (unit.cell) cur.cells.push(unit.cell);
    if (unit.removed !== null) cur.removed.push(unit.removed);
    cur.add.push(...unit.add);
    cur.remove.push(...unit.remove);
  }
  return slices;
}
