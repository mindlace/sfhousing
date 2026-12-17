// Time-driven demolish pump (spec §4.5). Hides existing buildings by feature-state `replaced`
// as the timeline day passes each parcel's demolish day. Pure TS with injected deps, like
// GeneratedController, so it tests without MapLibre.
//
// `setTarget` is called from `setTime` on every scrub tick: it must stay O(1) and
// allocation-free, so it only compares the target against two sorted days and schedules at
// most one frame. The frame body moves the cursor by at most SLICE_IDS entries.
import { SLICE_IDS } from '../hide';
import type { ParcelId } from '$lib/data/parcel';
import type { HideEntry } from '../types';
import type { Day } from '$lib/timelapse/time';

/** Same gate as generated-controller's `sfh-slice`: dev builds and e2e only. */
const MEASURE = import.meta.env.DEV || import.meta.env.VITE_E2E === '1';

type Entry = HideEntry;

/** (day, parcelId) order. */
function compare(dayA: Day, idA: ParcelId, dayB: Day, idB: ParcelId): number {
  if (dayA !== dayB) return dayA - dayB;
  return idA < idB ? -1 : idA > idB ? 1 : 0;
}
const byDayId = (x: Entry, y: Entry): number => compare(x.day, x.parcelId, y.day, y.parcelId);
/** An entry that ends on or before its start hides nothing. */
const hides = (e: Entry): boolean => e.until === undefined || e.until > e.day;

export interface PumpDeps {
  setReplaced(id: ParcelId): void;
  clearReplaced(id: ParcelId): void;
  clearAllReplaced(): void;
  raf(cb: (t: number) => void): number;
  cancelRaf(h: number): void;
}

export class DemolishPump {
  private readonly deps: PumpDeps;
  private days = new Float64Array(0);
  private ids: ParcelId[] = [];
  /** `until` per entry, in start order; Infinity when absent. */
  private untils = new Float64Array(0);
  /** The same entries by end day: (until, parcelId) order, the ones that end. */
  private endDays = new Float64Array(0);
  private endIds: ParcelId[] = [];
  /**
   * Per parcel: entries started less entries ended among the applied ones; a parcel is replaced
   * iff its count > 0. Only non-zero counts are kept.
   */
  private refs = new Map<ParcelId, number>();
  private cursor = 0;
  private endCursor = 0;
  /**
   * Feature-state calls still owed by a `swap`: true = set, false = clear. Applied in order, they
   * take feature-state to `refs`' keys. Empty outside a swap diff; a frame drains it first.
   */
  private diff = new Map<ParcelId, boolean>();
  private target = -Infinity;
  private handle: number | null = null;
  private destroyed = false;

  /** Feature-state calls made by the most recent frame (bench reporting). */
  lastFrameOps = 0;
  /** The largest `lastFrameOps` seen since construction. */
  maxFrameOps = 0;

  constructor(deps: PumpDeps) {
    this.deps = deps;
  }

  /** Entries hidden now: started (day ≤ target) and not ended, once converged. */
  get applied(): number {
    return this.cursor - this.endCursor;
  }
  get total(): number {
    return this.days.length;
  }
  /** True while a frame is scheduled. */
  get pending(): boolean {
    return this.handle !== null;
  }

  /** Revision 0: drop all feature-state, load the sorted list, and pump from 0 to the target. */
  replace(list: readonly Entry[]): void {
    if (this.destroyed) return;
    this.cancel();
    this.load(list);
    this.refs = new Map();
    this.cursor = 0;
    this.endCursor = 0;
    this.diff = new Map();
    this.deps.clearAllReplaced();
    this.schedule();
  }

  /**
   * A run swap's revision 0: load the sorted list without clearing feature-state. The logical
   * state (`has`, `appliedIds`, `applied`) is at once the new list's prefix at the target;
   * feature-state follows by a diff, `setReplaced` for parcels newly hidden and `clearReplaced`
   * for parcels no longer hidden, at most SLICE_IDS calls a frame (shared with cursor moves).
   * Mid-diff, the new diff is taken against the feature-state the owed calls leave unchanged.
   */
  swap(list: readonly Entry[]): void {
    if (this.destroyed) return;
    this.cancel();
    const oldRefs = this.refs;
    const owed = this.diff;
    this.load(list);
    this.rebase(oldRefs, owed);
  }

  /**
   * After revision 0: removes every entry of each `restore` parcel, then adds `add`. As in `swap`,
   * the applied set is at once the new list's prefix at the target, and feature-state follows by
   * the same diff. An amend that removes and adds nothing changes nothing.
   */
  amend(add: readonly Entry[], restore: readonly ParcelId[]): void {
    if (this.destroyed) return;
    const gone = new Set(restore);
    const { days, ids, untils, endDays, endIds } = this;
    let kept = 0;
    for (const id of ids) if (!gone.has(id)) kept++;
    const more = add.filter(hides).sort(byDayId);
    if (add.length === 0 && kept === ids.length) return;
    this.cancel();
    const oldRefs = this.refs;
    const owed = this.diff;
    // Starts: the kept entries merged with the sorted additions, (day, parcelId) order.
    const n = kept + more.length;
    const outDays = new Float64Array(n);
    const outIds = new Array<ParcelId>(n);
    const outUntils = new Float64Array(n);
    let i = 0;
    let j = 0;
    for (let k = 0; k < n; k++) {
      while (i < ids.length && gone.has(ids[i])) i++;
      const old =
        j >= more.length ||
        (i < ids.length && compare(days[i], ids[i], more[j].day, more[j].parcelId) <= 0);
      if (old) {
        outDays[k] = days[i];
        outUntils[k] = untils[i];
        outIds[k] = ids[i++];
      } else {
        outDays[k] = more[j].day;
        outUntils[k] = more[j].until ?? Infinity;
        outIds[k] = more[j++].parcelId;
      }
    }
    // Ends: the same merge over the entries that end.
    const ending = more
      .filter((e) => e.until !== undefined)
      .map((e) => ({ parcelId: e.parcelId, day: e.until! }))
      .sort(byDayId);
    let keptEnds = 0;
    for (const id of endIds) if (!gone.has(id)) keptEnds++;
    const m = keptEnds + ending.length;
    const outEndDays = new Float64Array(m);
    const outEndIds = new Array<ParcelId>(m);
    i = 0;
    j = 0;
    for (let k = 0; k < m; k++) {
      while (i < endIds.length && gone.has(endIds[i])) i++;
      const old =
        j >= ending.length ||
        (i < endIds.length &&
          compare(endDays[i], endIds[i], ending[j].day, ending[j].parcelId) <= 0);
      if (old) {
        outEndDays[k] = endDays[i];
        outEndIds[k] = endIds[i++];
      } else {
        outEndDays[k] = ending[j].day;
        outEndIds[k] = ending[j++].parcelId;
      }
    }
    this.days = outDays;
    this.ids = outIds;
    this.untils = outUntils;
    this.endDays = outEndDays;
    this.endIds = outEndIds;
    this.rebase(oldRefs, owed);
  }

  /**
   * After the lists changed under the current target (`swap`, `amend`): the applied set is at
   * once the list's prefix at the target, and `diff` holds the feature-state calls that take what
   * is shown to it. Mid-diff, the new diff is taken against the feature-state the owed calls leave
   * unchanged.
   */
  private rebase(oldRefs: Map<ParcelId, number>, owed: Map<ParcelId, boolean>): void {
    const { days, ids, target } = this;
    const { endDays, endIds } = this;
    const refs = new Map<ParcelId, number>();
    let cursor = 0;
    while (cursor < days.length && days[cursor] <= target) {
      const id = ids[cursor++];
      refs.set(id, (refs.get(id) ?? 0) + 1);
    }
    let endCursor = 0;
    while (endCursor < endDays.length && endDays[endCursor] <= target) {
      const id = endIds[endCursor++];
      refs.set(id, (refs.get(id) ?? 0) - 1);
    }
    for (const [id, n] of refs) if (n === 0) refs.delete(id);
    const on = (id: ParcelId) => (refs.get(id) ?? 0) > 0;
    // Feature-state now: the old refs' replaced parcels, less the owed sets, plus the owed clears.
    const shown = (id: ParcelId) => {
      const op = owed.get(id);
      return op === undefined ? (oldRefs.get(id) ?? 0) > 0 : !op;
    };
    const diff = new Map<ParcelId, boolean>();
    for (const id of owed.keys()) if (shown(id) !== on(id)) diff.set(id, on(id));
    for (const [id, n] of oldRefs) if (n > 0 && shown(id) && !on(id)) diff.set(id, false);
    for (const id of refs.keys()) if (on(id) && !shown(id)) diff.set(id, true);
    this.refs = refs;
    this.cursor = cursor;
    this.endCursor = endCursor;
    this.diff = diff;
    this.schedule();
  }

  /** O(1): records the target and schedules one frame only when it crosses the cursor. */
  setTarget(day: Day): void {
    if (this.destroyed) return;
    this.target = day;
    this.schedule();
  }

  /** Whether the parcel's existing building is currently hidden (applied set, O(1)). */
  has(id: ParcelId): boolean {
    return (this.refs.get(id) ?? 0) > 0;
  }

  /** The parcels currently replaced, for re-applying after a buildings tile reload. */
  *appliedIds(): Iterable<ParcelId> {
    for (const [id, n] of this.refs) if (n > 0) yield id;
  }

  destroy(): void {
    this.cancel();
    this.destroyed = true;
    this.days = new Float64Array(0);
    this.ids = [];
    this.untils = new Float64Array(0);
    this.endDays = new Float64Array(0);
    this.endIds = [];
    this.refs = new Map();
    this.diff = new Map();
    this.cursor = 0;
    this.endCursor = 0;
  }

  /**
   * Sorts the list by (day, parcelId) into `days`, `ids` and `untils`, and the entries that end
   * by (until, parcelId) into `endDays` and `endIds`. An entry whose until is not after its day
   * is dropped.
   */
  private load(list: readonly Entry[]): void {
    const sorted = list.filter(hides).sort(byDayId);
    const n = sorted.length;
    this.days = new Float64Array(n);
    this.ids = new Array<ParcelId>(n);
    this.untils = new Float64Array(n);
    const ending: { parcelId: ParcelId; day: Day }[] = [];
    for (let i = 0; i < n; i++) {
      const e = sorted[i];
      this.days[i] = e.day;
      this.ids[i] = e.parcelId;
      this.untils[i] = e.until ?? Infinity;
      if (e.until !== undefined) ending.push({ parcelId: e.parcelId, day: e.until });
    }
    ending.sort(byDayId);
    this.endDays = new Float64Array(ending.length);
    this.endIds = new Array<ParcelId>(ending.length);
    for (let i = 0; i < ending.length; i++) {
      this.endDays[i] = ending[i].day;
      this.endIds[i] = ending[i].parcelId;
    }
  }

  private crossing(): boolean {
    const { cursor, days, endCursor, endDays, target } = this;
    return (
      (cursor < days.length && days[cursor] <= target) ||
      (cursor > 0 && days[cursor - 1] > target) ||
      (endCursor < endDays.length && endDays[endCursor] <= target) ||
      (endCursor > 0 && endDays[endCursor - 1] > target)
    );
  }

  private schedule(): void {
    if (this.handle === null && (this.diff.size > 0 || this.crossing())) {
      this.handle = this.deps.raf(this.frame);
    }
  }

  private cancel(): void {
    if (this.handle !== null) {
      this.deps.cancelRaf(this.handle);
      this.handle = null;
    }
  }

  /** The frame's running counts: feature-state calls made, entries moved. */
  private ops = 0;
  private moved = 0;

  /** One count change; the feature-state call is made when the parcel crosses 0. */
  private bump(id: ParcelId, by: 1 | -1): void {
    const refs = this.refs;
    const before = refs.get(id) ?? 0;
    const after = before + by;
    if (after === 0) refs.delete(id);
    else refs.set(id, after);
    if (before <= 0 && after > 0) {
      this.deps.setReplaced(id);
      this.ops++;
    } else if (before > 0 && after <= 0) {
      this.deps.clearReplaced(id);
      this.ops++;
    }
    this.moved++;
  }

  /**
   * One frame: first the calls a swap still owes, then moves the cursor toward the target, at
   * most SLICE_IDS between them. The cursor moves only once the diff has drained, so a cursor
   * call never races an owed one for the same parcel. An arrow field,
   * bound once, so scheduling from `setTarget` allocates no closure. Emits the `sfh-pump`
   * measure under MEASURE (the §4.5 pass bar, timed by timeline.perf.svelte.spec.ts).
   */
  private readonly frame = (): void => {
    this.handle = null;
    if (this.destroyed) return;
    const t0 = MEASURE ? performance.now() : 0;
    const { days, ids, endDays, endIds, deps, target } = this;
    let cursor = this.cursor;
    let endCursor = this.endCursor;
    let ops = 0;
    let moved = 0;
    if (this.diff.size > 0) {
      const diff = this.diff;
      for (const [id, set] of diff) {
        if (moved >= SLICE_IDS) break;
        diff.delete(id);
        if (set) deps.setReplaced(id);
        else deps.clearReplaced(id);
        ops++;
        moved++;
      }
    }
    this.ops = ops;
    this.moved = moved;
    // Going back, ends come off before starts; going forward, starts go on before ends, so an
    // entry's end never counts without its start.
    while (this.moved < SLICE_IDS && endCursor > 0 && endDays[endCursor - 1] > target)
      this.bump(endIds[--endCursor], 1);
    while (this.moved < SLICE_IDS && cursor > 0 && days[cursor - 1] > target)
      this.bump(ids[--cursor], -1);
    while (this.moved < SLICE_IDS && cursor < days.length && days[cursor] <= target)
      this.bump(ids[cursor++], 1);
    while (this.moved < SLICE_IDS && endCursor < endDays.length && endDays[endCursor] <= target)
      this.bump(endIds[endCursor++], -1);
    this.endCursor = endCursor;
    this.cursor = cursor;
    this.lastFrameOps = this.ops;
    if (this.ops > this.maxFrameOps) this.maxFrameOps = this.ops;
    if (MEASURE) performance.measure('sfh-pump', { start: t0, end: performance.now() });
    this.schedule();
  };
}
