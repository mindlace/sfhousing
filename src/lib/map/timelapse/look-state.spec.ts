import { describe, expect, it } from 'vitest';
import { MARK_ZOOM, TAG_MIN_ZOOM, flatShown, lookShown, markShown } from './look-state';
import { LOT_LOOK } from '../types';
import { OPEN_DAY } from '$lib/timelapse/time';

describe('look state', () => {
  it('lookShown is from-inclusive and to-exclusive and open at OPEN_DAY', () => {
    expect(lookShown(100, 200, 99)).toBe(false);
    expect(lookShown(100, 200, 100)).toBe(true);
    expect(lookShown(100, 200, 199.5)).toBe(true);
    expect(lookShown(100, 200, 200)).toBe(false);
    expect(lookShown(100, OPEN_DAY, 1e7)).toBe(true);
    expect(lookShown(100, 100, 100)).toBe(false);
  });

  it("markShown below 15.5 at the anchor's zoom and not at 15.5", () => {
    expect(MARK_ZOOM).toBe(15.5);
    expect(markShown(15.49)).toBe(true);
    expect(markShown(12)).toBe(true);
    expect(markShown(15.5)).toBe(false);
    expect(markShown(18)).toBe(false);
  });

  it('flatShown: the flat looks from MARK_ZOOM, the tag from TAG_MIN_ZOOM, the rest always', () => {
    expect(TAG_MIN_ZOOM).toBe(15);
    for (const k of [LOT_LOOK.before, LOT_LOOK.demolition, LOT_LOOK.cleared, LOT_LOOK.slab]) {
      expect(flatShown(k, 15.49), String(k)).toBe(false);
      expect(flatShown(k, 15.5), String(k)).toBe(true);
    }
    expect(flatShown(LOT_LOOK.tag, 14.99)).toBe(false);
    expect(flatShown(LOT_LOOK.tag, 15)).toBe(true);
    for (const k of [LOT_LOOK.stalledFloors, LOT_LOOK.unbuilt]) {
      expect(flatShown(k, 3), String(k)).toBe(true);
      expect(flatShown(k, 18), String(k)).toBe(true);
    }
    // A mark is never a flat look: markShown gates it.
    expect(flatShown(LOT_LOOK.mark, 12)).toBe(false);
    expect(flatShown(LOT_LOOK.mark, 18)).toBe(false);
  });
});
