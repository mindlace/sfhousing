import { describe, expect, it } from 'vitest';
import { capSlices, MAX_CELLS_PER_SLICE, MAX_PARTS_PER_SLICE } from './hide';

interface Unit {
  id: string;
  parts: number;
}
const units = (parts: number[]): Unit[] => parts.map((p, i) => ({ id: `c${i}`, parts: p }));
const plan = (parts: number[]) =>
  capSlices(units(parts), (u) => u.parts, MAX_CELLS_PER_SLICE, MAX_PARTS_PER_SLICE).map((s) =>
    s.map((u) => u.id)
  );

describe('capSlices', () => {
  it('the caps are 4 cells and 6,000 parts', () => {
    expect([MAX_CELLS_PER_SLICE, MAX_PARTS_PER_SLICE]).toEqual([4, 6000]);
  });

  it('the part cap closes a slice before the cell cap', () => {
    expect(plan([2500, 2500, 2500, 100, 100])).toEqual([
      ['c0', 'c1'],
      ['c2', 'c3', 'c4']
    ]);
  });

  it('a slice may reach the part cap exactly', () => {
    expect(plan([3000, 3000, 1])).toEqual([['c0', 'c1'], ['c2']]);
  });

  it('the cell cap still closes a slice of small cells', () => {
    expect(plan(Array(9).fill(10))).toEqual([
      ['c0', 'c1', 'c2', 'c3'],
      ['c4', 'c5', 'c6', 'c7'],
      ['c8']
    ]);
  });

  it('a cell over the part cap installs alone', () => {
    expect(plan([100, 9000, 100, 100])).toEqual([['c0'], ['c1'], ['c2', 'c3']]);
    expect(plan([9000])).toEqual([['c0']]);
  });

  it('keeps the units in order and loses none', () => {
    const parts = Array.from({ length: 50 }, (_, i) => (i * 1777) % 7001);
    const out = capSlices(units(parts), (u) => u.parts, 4, 6000);
    expect(out.flat().map((u) => u.id)).toEqual(units(parts).map((u) => u.id));
    for (const s of out) {
      expect(s.length).toBeGreaterThan(0);
      expect(s.length).toBeLessThanOrEqual(4);
      const sum = s.reduce((a, u) => a + u.parts, 0);
      expect(s.length === 1 || sum <= 6000).toBe(true);
    }
  });

  it('removals (no parts) ride with cells up to the cell cap', () => {
    expect(plan([5000, 0, 0, 0, 0])).toEqual([['c0', 'c1', 'c2', 'c3'], ['c4']]);
  });

  it('nothing in, nothing out', () => {
    expect(plan([])).toEqual([]);
  });
});
