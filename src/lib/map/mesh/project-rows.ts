// Per-project rows: each project's stage dates in a float texture (spec tbl-row). The CPU twin is
// read back from the same texels, so what the shader sees is what `read` returns.
import { STATE_W } from './types';
import type { TimedPackedCell } from '../types';
import { FTF_M, GROUND_FTF_M } from '$lib/generator/constants';
import { OPEN_DAY } from '$lib/timelapse/time';
import type { PartAttrs } from '../timelapse/types';
import type { SlotDates } from '../timelapse/encode';

export const ROW_TEXELS = 4;
export const ROWS_PER_LINE = STATE_W / ROW_TEXELS; // 512 projects a texture line
export const NO_ROW = 0;
/** Bits of texel 2 G. zoning and money are SLOT_FLAG's; model: a project model stands in. */
export const ROW_FLAG = { zoning: 1, money: 2, model: 4 } as const;
export const NO_RISE = -1;

export interface RowValues extends SlotDates {
  flags: number;
  riseStartMs: number;
  stageModel: number; // reserved: always 0
}
/** [from, to); OPEN_DAY for an open end. */
export interface RevisionWindow {
  from: number;
  to: number;
}
export interface RowRecord {
  values: RowValues;
  revisions: RevisionWindow[];
}

const day = (d: number) => (Number.isNaN(d) ? OPEN_DAY : d);

interface Range {
  offset: number;
  count: number;
}

function span(lo: number, hi: number): [number, number] | null {
  return hi < 0 ? null : [lo, hi];
}

export class ProjectRowStore {
  #rows = new Map<string, number>();
  #keys = new Map<number, string>();
  #refs = new Map<string, number>();
  #free: number[] = [];
  #next = 1;
  #lines = 1;
  #texels = new Float32Array(STATE_W * 4);
  #dirtyLo = Infinity;
  #dirtyHi = -1;
  // Revision texels: RG per texel, STATE_W per line.
  #revLines = 1;
  #rev = new Float32Array(STATE_W * 2);
  #revFree: Range[] = [];
  #revEnd = 0;
  #revDirtyLo = Infinity;
  #revDirtyHi = -1;

  get size(): number {
    return this.#rows.size;
  }
  get lines(): number {
    return this.#lines;
  }
  get texels(): Float32Array {
    return this.#texels;
  }
  get revisionLines(): number {
    return this.#revLines;
  }
  get revisionTexels(): Float32Array {
    return this.#rev;
  }

  acquire(key: string): number {
    const have = this.#rows.get(key);
    if (have !== undefined) {
      this.#refs.set(key, (this.#refs.get(key) ?? 0) + 1);
      return have;
    }
    const row = this.#free.pop() ?? this.#next++;
    this.#growRows(row);
    this.#rows.set(key, row);
    this.#keys.set(row, key);
    this.#refs.set(key, 1);
    return row;
  }

  release(key: string): void {
    const n = this.#refs.get(key);
    if (n === undefined) return;
    if (n > 1) {
      this.#refs.set(key, n - 1);
      return;
    }
    const row = this.#rows.get(key)!;
    this.#freeRange(row);
    this.#texels.fill(0, row * ROW_TEXELS * 4, (row + 1) * ROW_TEXELS * 4);
    this.#markLine(Math.floor(row / ROWS_PER_LINE));
    this.#rows.delete(key);
    this.#keys.delete(row);
    this.#refs.delete(key);
    this.#free.push(row);
  }

  rowOf(key: string): number | undefined {
    return this.#rows.get(key);
  }
  keyOf(row: number): string | undefined {
    return this.#keys.get(row);
  }

  write(row: number, v: RowValues, revisions: readonly RevisionWindow[]): void {
    const o = row * ROW_TEXELS * 4;
    const t = this.#texels;
    // Free the old range first so a rewrite of any length reuses (or returns) its texels.
    this.#freeRange(row);
    const offset = revisions.length ? this.#allocRange(revisions.length) : 0;
    t.set(
      [
        day(v.ghostFrom),
        day(v.permitDay),
        day(v.readyDay),
        day(v.constructionDay),
        day(v.completeDay),
        day(v.endDay),
        v.endKind,
        v.constructionTypicalDays,
        v.stories,
        v.flags,
        v.riseStartMs,
        v.stageModel,
        revisions.length ? offset : 0,
        revisions.length,
        0,
        0
      ],
      o
    );
    for (let i = 0; i < revisions.length; i++) {
      this.#rev[2 * (offset + i)] = day(revisions[i].from);
      this.#rev[2 * (offset + i) + 1] = day(revisions[i].to);
    }
    if (revisions.length) this.#markRev(offset, offset + revisions.length - 1);
    this.#markLine(Math.floor(row / ROWS_PER_LINE));
  }

  read(row: number): RowRecord {
    const t = this.#texels;
    const o = row * ROW_TEXELS * 4;
    const values: RowValues = {
      ghostFrom: t[o],
      permitDay: t[o + 1],
      readyDay: t[o + 2],
      constructionDay: t[o + 3],
      completeDay: t[o + 4],
      endDay: t[o + 5],
      endKind: t[o + 6],
      constructionTypicalDays: t[o + 7],
      stories: t[o + 8],
      flags: t[o + 9],
      riseStartMs: t[o + 10],
      stageModel: t[o + 11]
    };
    const { offset, count } = this.#rangeOf(row);
    const revisions: RevisionWindow[] = [];
    for (let i = 0; i < count; i++)
      revisions.push({ from: this.#rev[2 * (offset + i)], to: this.#rev[2 * (offset + i) + 1] });
    return { values, revisions };
  }

  setTypicalDays(row: number, days: number): void {
    this.#texels[row * ROW_TEXELS * 4 + 7] = days;
    this.#markLine(Math.floor(row / ROWS_PER_LINE));
  }

  setFlag(row: number, flag: number, on: boolean): void {
    const i = row * ROW_TEXELS * 4 + 9;
    const f = this.#texels[i];
    this.#texels[i] = on ? f | flag : f & ~flag;
    this.#markLine(Math.floor(row / ROWS_PER_LINE));
  }

  takeDirtyLines(): [number, number] | null {
    const r = span(this.#dirtyLo, this.#dirtyHi);
    this.#dirtyLo = Infinity;
    this.#dirtyHi = -1;
    return r;
  }
  takeDirtyRevisionLines(): [number, number] | null {
    const r = span(this.#revDirtyLo, this.#revDirtyHi);
    this.#revDirtyLo = Infinity;
    this.#revDirtyHi = -1;
    return r;
  }

  markAllDirty(): void {
    this.#dirtyLo = 0;
    this.#dirtyHi = this.#lines - 1;
    this.#revDirtyLo = 0;
    this.#revDirtyHi = this.#revLines - 1;
  }

  #markLine(line: number): void {
    this.#dirtyLo = Math.min(this.#dirtyLo, line);
    this.#dirtyHi = Math.max(this.#dirtyHi, line);
  }
  #markRev(from: number, to: number): void {
    this.#revDirtyLo = Math.min(this.#revDirtyLo, Math.floor(from / STATE_W));
    this.#revDirtyHi = Math.max(this.#revDirtyHi, Math.floor(to / STATE_W));
  }

  #growRows(row: number): void {
    const need = Math.floor(row / ROWS_PER_LINE) + 1;
    if (need <= this.#lines) return;
    let lines = this.#lines;
    while (lines < need) lines *= 2;
    const t = new Float32Array(STATE_W * lines * 4);
    t.set(this.#texels);
    this.#texels = t;
    this.#lines = lines;
    this.markAllDirty();
  }

  #rangeOf(row: number): Range {
    const o = row * ROW_TEXELS * 4 + 12;
    return { offset: this.#texels[o], count: this.#texels[o + 1] };
  }

  #freeRange(row: number): void {
    const r = this.#rangeOf(row);
    if (r.count === 0) return;
    this.#revFree.push(r);
    this.#revFree.sort((a, b) => a.offset - b.offset);
    const merged: Range[] = [];
    for (const f of this.#revFree) {
      const last = merged[merged.length - 1];
      if (last && last.offset + last.count === f.offset) last.count += f.count;
      else merged.push({ ...f });
    }
    this.#revFree = merged;
    const o = row * ROW_TEXELS * 4 + 12;
    this.#texels[o] = 0;
    this.#texels[o + 1] = 0;
  }

  /** First fit from the free list, else the end of the used texels (growing the texture). */
  #allocRange(count: number): number {
    for (let i = 0; i < this.#revFree.length; i++) {
      const f = this.#revFree[i];
      if (f.count < count) continue;
      const offset = f.offset;
      if (f.count === count) this.#revFree.splice(i, 1);
      else this.#revFree[i] = { offset: f.offset + count, count: f.count - count };
      return offset;
    }
    const offset = this.#revEnd;
    this.#revEnd += count;
    const need = Math.ceil(this.#revEnd / STATE_W);
    if (need > this.#revLines) {
      let lines = this.#revLines;
      while (lines < need) lines *= 2;
      const r = new Float32Array(STATE_W * lines * 2);
      r.set(this.#rev);
      this.#rev = r;
      this.#revLines = lines;
      this.#revDirtyLo = 0;
      this.#revDirtyHi = lines - 1;
    }
    return offset;
  }
}

/** Per part: its revision index in its slot (first-seen order of distinct windows); per slot: the windows. */
export function revisionsOf(c: TimedPackedCell): {
  partRevision: Uint16Array;
  bySlot: RevisionWindow[][];
} {
  const bySlot: RevisionWindow[][] = Array.from({ length: c.parcelIds.length }, () => []);
  const partRevision = new Uint16Array(c.partCount);
  for (let k = 0; k < c.partCount; k++) {
    const w = bySlot[c.partSlot[k]];
    const from = Math.fround(day(c.partWindow[2 * k]));
    const to = Math.fround(day(c.partWindow[2 * k + 1]));
    let i = w.findIndex((x) => x.from === from && x.to === to);
    if (i < 0) i = w.push({ from, to }) - 1;
    partRevision[k] = i;
  }
  return { partRevision, bySlot };
}

/** What the shader builds for a part from its row, its revision index and its tall-ground flag. */
export function rowPartAttrs(r: RowRecord, revision: number, tallGround: boolean): PartAttrs {
  const v = r.values;
  const w = r.revisions[revision];
  return {
    partFrom: w.from,
    partTo: w.to,
    ghostFrom: v.ghostFrom,
    endDay: v.endDay,
    permitDay: v.permitDay,
    readyDay: v.readyDay,
    constructionDay: v.constructionDay,
    completeDay: v.completeDay,
    endKind: v.endKind,
    constructionTypicalDays: v.constructionTypicalDays,
    stories: v.stories,
    groundFtfM: Math.fround(tallGround ? GROUND_FTF_M : FTF_M)
  };
}
