import { describe, expect, it, vi } from 'vitest';
import { OPEN_DAY } from '$lib/timelapse/time';
import { LotRegistry } from './registry';
import { STATE_W } from './types';
import { LotDays, MAX_LOT_WINDOWS, maxWindowsOf, mergeWindows } from './lot-days';

const make = () => {
  const registry = new LotRegistry();
  return { registry, days: new LotDays(registry) };
};

describe('mergeWindows', () => {
  it('merges overlapping and touching spans and drops empty ones', () => {
    expect(
      mergeWindows([
        { day: 10, until: 20 },
        { day: 20, until: 30 },
        { day: 5, until: 5 },
        { day: 40 }
      ])
    ).toEqual([
      [10, 30],
      [40, OPEN_DAY]
    ]);
  });
});

describe('LotDays', () => {
  it('replace sets targets but draws nothing until commit', () => {
    const { days } = make();
    expect(days.replace([{ parcelId: 'a', day: 10 }])).toEqual(new Set(['a']));
    expect(days.clearedAt('a', 11)).toBe(false);
    days.commit(['a']);
    expect(days.clearedAt('a', 11)).toBe(true);
    expect(days.clearedAt('a', 9)).toBe(false);
  });

  it('until ends the window: cleared on [day, until)', () => {
    const { days } = make();
    days.replace([{ parcelId: 'a', day: 10, until: 20 }]);
    days.commit(['a']);
    expect([9, 10, 19, 20].map((d) => days.clearedAt('a', d))).toEqual([false, true, true, false]);
  });

  it("amend: restore drops a lot's entries before add, as the pump did", () => {
    const { days } = make();
    days.replace([
      { parcelId: 'a', day: 10 },
      { parcelId: 'b', day: 10 }
    ]);
    days.commit(['a', 'b']);
    const changed = days.amend([{ parcelId: 'a', day: 50 }], ['a']);
    expect(changed).toEqual(new Set(['a']));
    days.commit(changed);
    expect(days.windows('a')).toEqual([[50, OPEN_DAY]]);
    expect(days.windows('b')).toEqual([[10, OPEN_DAY]]);
    expect(days.amend([], ['zzz'])).toEqual(new Set());
  });

  it('replace returns only lots whose target changed', () => {
    const { days } = make();
    days.replace([
      { parcelId: 'a', day: 10 },
      { parcelId: 'b', day: 10 }
    ]);
    const changed = days.replace([
      { parcelId: 'a', day: 10 },
      { parcelId: 'b', day: 11 },
      { parcelId: 'c', day: 5, until: 5 }
    ]);
    expect(changed).toEqual(new Set(['b']));
    expect(days.replace([{ parcelId: 'a', day: 10 }])).toEqual(new Set(['b']));
  });

  it('counts at a day: raw entries that hide and the ones covering it', () => {
    const { days } = make();
    days.replace([
      { parcelId: 'a', day: 10, until: 20 },
      { parcelId: 'b', day: 15 },
      { parcelId: 'c', day: 30, until: 30 }
    ]);
    expect(days.counts(16)).toEqual({ total: 0, applied: 0 });
    days.commit(['a', 'b', 'c']);
    expect(days.counts(16)).toEqual({ total: 2, applied: 2 });
    expect(days.counts(25)).toEqual({ total: 2, applied: 1 });
  });

  it('counts raw entries, not merged windows', () => {
    const { days } = make();
    days.replace([
      { parcelId: 'a', day: 10, until: 20 },
      { parcelId: 'a', day: 15, until: 30 }
    ]);
    days.commit(['a']);
    expect(days.windows('a')).toEqual([[10, 30]]);
    expect(days.counts(16)).toEqual({ total: 2, applied: 2 });
  });

  it('a lot past MAX_LOT_WINDOWS keeps its first and last spans, merging the shortest gaps; warns once', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { days } = make();
    const n = MAX_LOT_WINDOWS + 3;
    // Windows [10i, 10i+5): gaps of 5 apart from one of 1 after window 2.
    const entries = Array.from({ length: n }, (_, i) => ({
      parcelId: 'a',
      day: 10 * i + (i > 2 ? 4 : 0),
      until: 10 * i + 5
    }));
    days.replace(entries);
    days.commit(['a']);
    const w = days.windows('a');
    expect(w.length).toBe(MAX_LOT_WINDOWS);
    expect(w[0][0]).toBe(entries[0].day);
    expect(w[w.length - 1][1]).toBe(entries[n - 1].until);
    // Never shows a building over a span the record hides it.
    for (const e of entries) expect(days.clearedAt('a', e.day)).toBe(true);
    days.commit(['a']);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toBe(
      `[map] lot days: a has ${n} windows, cap ${MAX_LOT_WINDOWS}`
    );
    warn.mockRestore();
  });

  it("texels: offset and count at the lot's registry index; one line dirty", () => {
    const { days, registry } = make();
    const a = registry.indexOf('a');
    const b = registry.indexOf('b');
    days.replace([
      { parcelId: 'a', day: 10, until: 20 },
      { parcelId: 'b', day: 5 },
      { parcelId: 'b', day: 30, until: 40 }
    ]);
    days.commit(['a', 'b']);
    const t = days.texels;
    expect(t[2 * a + 1]).toBe(1);
    const wt = days.windowTexels;
    const off = t[2 * b];
    // 5..OPEN_DAY swallows 30..40, so one window.
    expect(t[2 * b + 1]).toBe(1);
    expect([wt[2 * off], wt[2 * off + 1]]).toEqual([5, OPEN_DAY]);
    expect(days.takeDirtyLines()).toEqual([0, 0]);
    expect(days.takeDirtyLines()).toBeNull();
    expect(days.takeDirtyWindowLines()).toEqual([0, 0]);
    expect(days.takeDirtyWindowLines()).toBeNull();
    days.markAllDirty();
    expect(days.takeDirtyLines()).toEqual([0, days.lines - 1]);
  });

  it('a rewrite frees the old range; emptied lots read count 0', () => {
    const { days, registry } = make();
    const a = registry.indexOf('a');
    days.replace([{ parcelId: 'a', day: 10, until: 20 }]);
    days.commit(['a']);
    days.replace([]);
    days.commit(['a']);
    expect(days.texels[2 * a + 1]).toBe(0);
    expect(days.windows('a')).toEqual([]);
    expect(days.clearedAt('a', 15)).toBe(false);
  });

  it('fits texels and lines to the registry, so later lots read inside the texture', () => {
    const { days, registry } = make();
    days.replace([{ parcelId: 'a', day: 10 }]);
    days.commit(['a']);
    expect(days.lines).toBe(1);
    for (let i = 0; i < STATE_W + 5; i++) registry.indexOf(`lot${i}`);
    expect(days.lines).toBeGreaterThanOrEqual(Math.ceil(registry.size / STATE_W));
    expect(days.texels.length).toBe(days.lines * STATE_W * 2);
    expect(days.takeDirtyLines()).not.toBeNull();
  });

  it('maxWindowsOf counts merged windows per lot', () => {
    expect(
      maxWindowsOf([
        { parcelId: 'a', day: 1, until: 5 },
        { parcelId: 'a', day: 5, until: 8 },
        { parcelId: 'b', day: 1, until: 2 },
        { parcelId: 'b', day: 4, until: 6 },
        { parcelId: 'b', day: 9 }
      ])
    ).toBe(3);
    expect(maxWindowsOf([])).toBe(0);
  });
});
