import { describe, expect, it } from 'vitest';
import { timelineSmall, timelineSmallRev1 } from '../fixtures/timeline-small';
import { timelineLookups } from '../fixtures/timeline-lookups';
import { TYPOLOGY_ORDER } from '../types';
import { encodeParts, partAttrs, slotDates } from '../timelapse/encode';
import { OPEN_DAY } from '$lib/timelapse/time';
import { STATE_W } from './types';
import {
  NO_RISE,
  ProjectRowStore,
  ROWS_PER_LINE,
  revisionsOf,
  rowPartAttrs,
  type RowValues
} from './project-rows';

const TALL = (t: number) =>
  (['podium', 'midrise', 'tower'] as const).some((n) => TYPOLOGY_ORDER.indexOf(n) === t);

const values = (over: Partial<RowValues> = {}): RowValues => ({
  ghostFrom: 1,
  permitDay: 2,
  readyDay: 3,
  constructionDay: 4,
  completeDay: 5,
  endDay: 6,
  endKind: 1,
  constructionTypicalDays: 7,
  stories: 8,
  flags: 0,
  riseStartMs: NO_RISE,
  stageModel: 0,
  ...over
});
const win = (from: number, to: number) => ({ from, to });

describe('project rows', () => {
  it('rowPartAttrs from rows equals encodeParts for every part of timelineSmall', () => {
    let parts = 0;
    for (const c of timelineSmall.cells) {
      const rows = new ProjectRowStore();
      const e = encodeParts(c, timelineLookups);
      const { partRevision, bySlot } = revisionsOf(c);
      for (let s = 0; s < c.slotProjectIds.length; s++) {
        const v = {
          ...slotDates(c, s, timelineLookups),
          flags: c.slotFlags?.[s] ?? 0,
          riseStartMs: NO_RISE,
          stageModel: 0
        };
        rows.write(rows.acquire(c.slotProjectIds[s]), v, bySlot[s]);
      }
      for (let k = 0; k < c.partCount; k++) {
        const row = rows.rowOf(c.slotProjectIds[c.partSlot[k]])!;
        expect(rowPartAttrs(rows.read(row), partRevision[k], TALL(c.partTypology[k]))).toEqual(
          partAttrs(e, k)
        );
        parts++;
      }
    }
    expect(parts).toBeGreaterThan(0);
  });

  it('revisionsOf: parts of one window share an index; first-seen order', () => {
    const c = timelineSmallRev1.cells.find((x) => revisionsOf(x).bySlot.some((w) => w.length >= 3));
    expect(c).toBeDefined();
    const { partRevision, bySlot } = revisionsOf(c!);
    const s = bySlot.findIndex((w) => w.length >= 3);
    const seen: number[] = [];
    for (let k = 0; k < c!.partCount; k++) if (c!.partSlot[k] === s) seen.push(partRevision[k]);
    expect(seen[0]).toBe(0);
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
    expect(new Set(seen).size).toBe(bySlot[s].length);
  });

  it('row 0 is never assigned; ids grow from 1', () => {
    const rows = new ProjectRowStore();
    expect(rows.acquire('a')).toBe(1);
    expect(rows.acquire('b')).toBe(2);
    expect(rows.keyOf(2)).toBe('b');
  });

  it('a freed row is reused, its revision range too', () => {
    const rows = new ProjectRowStore();
    const a = rows.acquire('a');
    const b = rows.acquire('b');
    rows.write(a, values(), [win(0, 5), win(5, OPEN_DAY)]);
    rows.write(b, values(), [win(0, OPEN_DAY)]);
    const offA = rows.texels[a * 16 + 12];
    rows.release('a');
    expect(rows.rowOf('a')).toBeUndefined();
    const c = rows.acquire('c');
    expect(c).toBe(a);
    rows.write(c, values(), [win(1, 2)]);
    expect(rows.texels[c * 16 + 12]).toBe(offA);
    expect(rows.read(c).revisions).toEqual([win(1, 2)]);
  });

  it('a row is freed only at its last release', () => {
    const rows = new ProjectRowStore();
    rows.acquire('a');
    expect(rows.acquire('a')).toBe(1);
    rows.release('a');
    expect(rows.rowOf('a')).toBe(1);
    rows.release('a');
    expect(rows.rowOf('a')).toBeUndefined();
    expect(rows.size).toBe(0);
  });

  it('write puts the spec table in the texels and marks one line dirty', () => {
    const rows = new ProjectRowStore();
    let row = 0;
    for (let i = 0; i < 513; i++) row = rows.acquire(`k${i}`);
    expect(row).toBe(513);
    rows.takeDirtyLines();
    rows.write(row, values({ flags: 5 }), [win(9, 10)]);
    const o = 513 * 4 * 4;
    expect(Array.from(rows.texels.subarray(o, o + 12))).toEqual([
      1, 2, 3, 4, 5, 6, 1, 7, 8, 5, -1, 0
    ]);
    expect(rows.texels[o + 13]).toBe(1);
    expect(rows.takeDirtyLines()).toEqual([1, 1]);
    expect(rows.takeDirtyLines()).toBeNull();
    expect(Array.from(rows.takeDirtyRevisionLines()!)).toEqual([0, 0]);
  });

  it('lines double as rows grow; new lines are dirty', () => {
    const rows = new ProjectRowStore();
    for (let i = 0; i < ROWS_PER_LINE - 1; i++) rows.acquire(`k${i}`);
    expect(rows.lines).toBe(1);
    rows.acquire('x');
    expect(rows.lines).toBe(2);
    expect(rows.texels.length).toBe(STATE_W * 2 * 4);
    expect(rows.takeDirtyLines()).toEqual([0, 1]);
  });

  it('setTypicalDays touches texel 1 A only', () => {
    const rows = new ProjectRowStore();
    const r = rows.acquire('a');
    rows.write(r, values(), [win(0, OPEN_DAY)]);
    const before = Array.from(rows.texels.subarray(r * 16, r * 16 + 16));
    rows.setTypicalDays(r, 99);
    const after = Array.from(rows.texels.subarray(r * 16, r * 16 + 16));
    before[7] = 99;
    expect(after).toEqual(before);
  });

  it('setFlag sets and clears one bit', () => {
    const rows = new ProjectRowStore();
    const r = rows.acquire('a');
    rows.write(r, values({ flags: 1 }), []);
    rows.setFlag(r, 4, true);
    expect(rows.read(r).values.flags).toBe(5);
    rows.setFlag(r, 1, false);
    expect(rows.read(r).values.flags).toBe(4);
  });

  it('NaN days are OPEN_DAY; days need 32 bits: day 20742.5 reads back exact', () => {
    const rows = new ProjectRowStore();
    const r = rows.acquire('a');
    rows.write(r, values({ permitDay: NaN, constructionDay: 20742.5 }), [win(NaN, 20742.5)]);
    const rec = rows.read(r);
    expect(rec.values.permitDay).toBe(OPEN_DAY);
    expect(rec.values.constructionDay).toBe(20742.5);
    expect(rec.revisions).toEqual([win(OPEN_DAY, 20742.5)]);
  });

  it('rewriting with varying revision counts does not leak revision texels', () => {
    const rows = new ProjectRowStore();
    const r = rows.acquire('a');
    const five = [0, 1, 2, 3, 4].map((i) => win(i, i + 1));
    for (let i = 0; i < 1000; i++) rows.write(r, values(), i % 2 ? [win(0, 1)] : five);
    expect(rows.revisionLines).toBe(1);
    expect(rows.read(r).revisions).toEqual([win(0, 1)]);
  });

  it('an empty rewrite frees the range for the next row', () => {
    const rows = new ProjectRowStore();
    const a = rows.acquire('a');
    rows.write(a, values(), [win(0, 1), win(1, 2), win(2, 3)]);
    const off = rows.texels[a * 16 + 12];
    rows.write(a, values(), []);
    expect(rows.read(a).revisions).toEqual([]);
    const b = rows.acquire('b');
    rows.write(b, values(), [win(5, 6), win(6, 7), win(7, 8)]);
    expect(rows.texels[b * 16 + 12]).toBe(off);
  });
});
