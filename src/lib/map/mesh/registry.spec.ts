import { describe, expect, it } from 'vitest';
import { LotRegistry } from './registry';
import { PICK_LOOK_BIT } from './types';

describe('LotRegistry', () => {
  it('assigns from 1, stably, and never reuses', () => {
    const r = new LotRegistry();
    expect([r.indexOf('a'), r.indexOf('b'), r.indexOf('a')]).toEqual([1, 2, 1]);
    expect(r.keyOf(2)).toBe('b');
    expect(r.peek('c')).toBeUndefined();
    expect(r.size).toBe(3);
  });

  it('starts empty: index 0 is no lot', () => {
    const r = new LotRegistry();
    expect(r.size).toBe(1);
    expect(r.keyOf(0)).toBeUndefined();
    expect(r.keyOf(1)).toBeUndefined();
  });

  it("keeps every index below the pick id's look bit", () => {
    expect(new LotRegistry().limit).toBe(PICK_LOOK_BIT);
    const r = new LotRegistry(3);
    expect([r.indexOf('a'), r.indexOf('b')]).toEqual([1, 2]);
    expect(() => r.indexOf('c')).toThrow(/more than 2 lots/);
    // A key it holds still answers; the refused one was not assigned.
    expect(r.indexOf('a')).toBe(1);
    expect(r.size).toBe(3);
  });
});
