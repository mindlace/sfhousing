// Per-lot hidden-day windows as texels (spec: lot days). Replaces DemolishPump: a lot's
// surveyed building is hidden on each merged [from, until) span, and the shader reads the spans
// instead of a pump writing lot state as the day passes. Targets are set by `replace`/`amend`
// and drawn only once `commit` writes them, the frame their cells swap in.
import type { ParcelId } from '$lib/data/parcel';
import { OPEN_DAY } from '$lib/timelapse/time';
import type { HideEntry } from '../types';
import type { LotRegistry } from './registry';
import { STATE_W } from './types';

/** The next power of two at or above 1.5 x the largest merged count on the history file (2), at least 4. */
export const MAX_LOT_WINDOWS = 4;

type Span = [number, number];
type Entry = Pick<HideEntry, 'day' | 'until'>;

/** An entry that ends on or before its start hides nothing (as the pump's `hides`). */
const hides = (e: Entry): boolean => e.until === undefined || e.until > e.day;

/** Sorted [from, until) spans, empty ones dropped, overlapping and touching ones merged; OPEN_DAY for no until. */
export function mergeWindows(entries: readonly Entry[]): Span[] {
  return mergeSpans(entries.filter(hides).map((e): Span => [e.day, e.until ?? OPEN_DAY]));
}

/** Sorts the spans, overlapping and touching ones merged. */
export function mergeSpans(spans: Span[]): Span[] {
  spans.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out: Span[] = [];
  for (const s of spans) {
    const last = out[out.length - 1];
    if (last && s[0] <= last[1]) {
      if (s[1] > last[1]) last[1] = s[1];
    } else out.push([s[0], s[1]]);
  }
  return out;
}

/** The largest merged window count of any one lot in the list. */
export function maxWindowsOf(list: readonly HideEntry[]): number {
  const by = new Map<ParcelId, Entry[]>();
  for (const e of list) {
    const a = by.get(e.parcelId);
    if (a) a.push(e);
    else by.set(e.parcelId, [e]);
  }
  let max = 0;
  for (const a of by.values()) max = Math.max(max, mergeWindows(a).length);
  return max;
}

/** Merges the shortest gaps until at most `cap` spans remain; the outer bounds stay. */
function capWindows(w: Span[], cap: number): Span[] {
  const out = w.map((s): Span => [s[0], s[1]]);
  while (out.length > cap) {
    let at = 0;
    let gap = Infinity;
    for (let i = 0; i + 1 < out.length; i++) {
      const g = out[i + 1][0] - out[i][1];
      if (g < gap) {
        gap = g;
        at = i;
      }
    }
    out[at][1] = out[at + 1][1];
    out.splice(at + 1, 1);
  }
  return out;
}

const sameEntries = (a: readonly Entry[] | undefined, b: readonly Entry[] | undefined): boolean => {
  const x = a ?? [];
  const y = b ?? [];
  if (x.length !== y.length) return false;
  for (let i = 0; i < x.length; i++) {
    if (x[i].day !== y[i].day || (x[i].until ?? OPEN_DAY) !== (y[i].until ?? OPEN_DAY))
      return false;
  }
  return true;
};

const byDayUntil = (a: Entry, b: Entry): number =>
  a.day - b.day || (a.until ?? OPEN_DAY) - (b.until ?? OPEN_DAY);

interface Committed {
  entries: Entry[];
  windows: Span[];
}

interface Range {
  offset: number;
  count: number;
}

const span = (lo: number, hi: number): [number, number] | null => (hi < 0 ? null : [lo, hi]);

export class LotDays {
  readonly #registry: LotRegistry;
  /** Raw entries that hide, sorted, per lot: what the next commit writes. */
  #target = new Map<ParcelId, Entry[]>();
  #committed = new Map<ParcelId, Committed>();
  #warned = false;
  // Lot texels: RG per registry index (offset, count), STATE_W per line.
  #lines = 1;
  #texels = new Float32Array(STATE_W * 2);
  #dirtyLo = Infinity;
  #dirtyHi = -1;
  // Window texels: RG per texel (from, until), STATE_W per line.
  #winLines = 1;
  #win = new Float32Array(STATE_W * 2);
  #winFree: Range[] = [];
  #winEnd = 0;
  #winDirtyLo = Infinity;
  #winDirtyHi = -1;
  #commits = 0;

  constructor(registry: LotRegistry) {
    this.#registry = registry;
  }

  replace(list: readonly HideEntry[]): Set<ParcelId> {
    const next = new Map<ParcelId, Entry[]>();
    for (const e of list) {
      if (!hides(e)) continue;
      const a = next.get(e.parcelId);
      if (a) a.push({ day: e.day, until: e.until });
      else next.set(e.parcelId, [{ day: e.day, until: e.until }]);
    }
    for (const a of next.values()) a.sort(byDayUntil);
    const changed = new Set<ParcelId>();
    for (const [id, a] of next) if (!sameEntries(a, this.#target.get(id))) changed.add(id);
    for (const id of this.#target.keys()) if (!next.has(id)) changed.add(id);
    this.#target = next;
    return changed;
  }

  amend(add: readonly HideEntry[], restore: readonly ParcelId[]): Set<ParcelId> {
    const before = new Map<ParcelId, Entry[] | undefined>();
    const touch = (id: ParcelId) => {
      if (!before.has(id)) before.set(id, this.#target.get(id));
    };
    for (const id of restore) {
      touch(id);
      this.#target.delete(id);
    }
    for (const e of add) {
      if (!hides(e)) continue;
      touch(e.parcelId);
      // Copy on write: `before` keeps the old array.
      const a = [...(this.#target.get(e.parcelId) ?? []), { day: e.day, until: e.until }];
      a.sort(byDayUntil);
      this.#target.set(e.parcelId, a);
    }
    const changed = new Set<ParcelId>();
    for (const [id, old] of before) if (!sameEntries(this.#target.get(id), old)) changed.add(id);
    return changed;
  }

  /** Counts the lots written: what was read from the texels holds while it stays the same. */
  get commits(): number {
    return this.#commits;
  }

  commit(ids: Iterable<ParcelId>): void {
    for (const id of ids) {
      this.#commits++;
      const index = this.#registry.indexOf(id);
      this.#fit();
      const old = this.#rangeAt(index);
      if (old.count > 0) this.#freeRange(old);
      const entries = this.#target.get(id);
      let windows = entries ? mergeWindows(entries) : [];
      if (windows.length > MAX_LOT_WINDOWS) {
        if (import.meta.env.DEV && !this.#warned) {
          this.#warned = true;
          console.warn(
            `[map] lot days: ${id} has ${windows.length} windows, cap ${MAX_LOT_WINDOWS}`
          );
        }
        windows = capWindows(windows, MAX_LOT_WINDOWS);
      }
      const offset = windows.length ? this.#allocRange(windows.length) : 0;
      this.#texels[2 * index] = offset;
      this.#texels[2 * index + 1] = windows.length;
      for (let i = 0; i < windows.length; i++) {
        this.#win[2 * (offset + i)] = windows[i][0];
        this.#win[2 * (offset + i) + 1] = windows[i][1];
      }
      if (windows.length) this.#markWin(offset, offset + windows.length - 1);
      const line = Math.floor(index / STATE_W);
      this.#dirtyLo = Math.min(this.#dirtyLo, line);
      this.#dirtyHi = Math.max(this.#dirtyHi, line);
      if (entries) this.#committed.set(id, { entries: entries.slice(), windows });
      else this.#committed.delete(id);
    }
  }

  windows(id: ParcelId): readonly [number, number][] {
    return this.#committed.get(id)?.windows ?? [];
  }

  clearedAt(id: ParcelId, day: number): boolean {
    const w = this.#committed.get(id)?.windows;
    if (!w) return false;
    for (const [from, until] of w) if (from <= day && day < until) return true;
    return false;
  }

  counts(day: number): { total: number; applied: number } {
    let total = 0;
    let applied = 0;
    for (const { entries } of this.#committed.values()) {
      total += entries.length;
      for (const e of entries)
        if (e.day <= day && (e.until === undefined || day < e.until)) applied++;
    }
    return { total, applied };
  }

  get texels(): Float32Array {
    this.#fit();
    return this.#texels;
  }
  get lines(): number {
    this.#fit();
    return this.#lines;
  }
  get windowTexels(): Float32Array {
    return this.#win;
  }
  get windowLines(): number {
    return this.#winLines;
  }

  takeDirtyLines(): [number, number] | null {
    this.#fit();
    const r = span(this.#dirtyLo, this.#dirtyHi);
    this.#dirtyLo = Infinity;
    this.#dirtyHi = -1;
    return r;
  }
  takeDirtyWindowLines(): [number, number] | null {
    const r = span(this.#winDirtyLo, this.#winDirtyHi);
    this.#winDirtyLo = Infinity;
    this.#winDirtyHi = -1;
    return r;
  }

  markAllDirty(): void {
    this.#fit();
    this.#dirtyLo = 0;
    this.#dirtyHi = this.#lines - 1;
    this.#winDirtyLo = 0;
    this.#winDirtyHi = this.#winLines - 1;
  }

  /** Doubles lines until every registered index has a texel; the new lines are dirty. */
  #fit(): void {
    const need = Math.ceil(this.#registry.size / STATE_W);
    if (need <= this.#lines) return;
    let lines = this.#lines;
    while (lines < need) lines *= 2;
    const grown = new Float32Array(STATE_W * lines * 2);
    grown.set(this.#texels);
    this.#dirtyLo = Math.min(this.#dirtyLo, this.#lines);
    this.#dirtyHi = lines - 1;
    this.#texels = grown;
    this.#lines = lines;
  }

  #rangeAt(index: number): Range {
    return { offset: this.#texels[2 * index], count: this.#texels[2 * index + 1] };
  }

  #markWin(from: number, to: number): void {
    this.#winDirtyLo = Math.min(this.#winDirtyLo, Math.floor(from / STATE_W));
    this.#winDirtyHi = Math.max(this.#winDirtyHi, Math.floor(to / STATE_W));
  }

  #freeRange(r: Range): void {
    this.#winFree.push({ ...r });
    this.#winFree.sort((a, b) => a.offset - b.offset);
    const merged: Range[] = [];
    for (const f of this.#winFree) {
      const last = merged[merged.length - 1];
      if (last && last.offset + last.count === f.offset) last.count += f.count;
      else merged.push({ ...f });
    }
    this.#winFree = merged;
  }

  /** First fit from the free list, else the end of the used texels (growing the texture). */
  #allocRange(count: number): number {
    for (let i = 0; i < this.#winFree.length; i++) {
      const f = this.#winFree[i];
      if (f.count < count) continue;
      const offset = f.offset;
      if (f.count === count) this.#winFree.splice(i, 1);
      else this.#winFree[i] = { offset: f.offset + count, count: f.count - count };
      return offset;
    }
    const offset = this.#winEnd;
    this.#winEnd += count;
    const need = Math.ceil(this.#winEnd / STATE_W);
    if (need > this.#winLines) {
      let lines = this.#winLines;
      while (lines < need) lines *= 2;
      const grown = new Float32Array(STATE_W * lines * 2);
      grown.set(this.#win);
      this.#win = grown;
      this.#winLines = lines;
      this.#winDirtyLo = 0;
      this.#winDirtyHi = lines - 1;
    }
    return offset;
  }
}
