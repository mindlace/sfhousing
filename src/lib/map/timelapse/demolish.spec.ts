import { describe, expect, it } from 'vitest';
import { DemolishPump, type PumpDeps } from './demolish';
import { SLICE_IDS } from '../hide';
import { DAYS, SLOT, timelineSmall } from '../fixtures/timeline-small';
import type { ParcelId } from '$lib/data/parcel';

type Entry = { parcelId: ParcelId; day: number };

interface FakePump extends PumpDeps {
  /** One list per flushed frame (index 0 = before any frame). */
  setCalls: ParcelId[][];
  clearCalls: ParcelId[][];
  clearAllCount: number;
  replaced: Set<ParcelId>;
  ran: number[];
  cancelled: number[];
  pendingFrames(): number;
  /** Runs the callbacks queued before this call; ones queued meanwhile wait for the next. */
  flushFrame(): void;
}

function fake(): FakePump {
  let next = 1;
  const queue = new Map<number, () => void>();
  const f: FakePump = {
    setCalls: [[]],
    clearCalls: [[]],
    clearAllCount: 0,
    replaced: new Set(),
    ran: [],
    cancelled: [],
    setReplaced(id) {
      f.replaced.add(id);
      f.setCalls[f.setCalls.length - 1].push(id);
    },
    clearReplaced(id) {
      f.replaced.delete(id);
      f.clearCalls[f.clearCalls.length - 1].push(id);
    },
    clearAllReplaced() {
      f.clearAllCount++;
      f.replaced.clear();
    },
    raf(cb) {
      const h = next++;
      queue.set(h, () => cb(0));
      return h;
    },
    cancelRaf(h) {
      f.cancelled.push(h);
      queue.delete(h);
    },
    pendingFrames: () => queue.size,
    flushFrame() {
      f.setCalls.push([]);
      f.clearCalls.push([]);
      for (const [h, cb] of [...queue]) {
        if (!queue.delete(h)) continue;
        f.ran.push(h);
        cb();
      }
    }
  };
  return f;
}

/** n entries on distinct parcels, days 1000, 1001, … */
function entries(n: number): Entry[] {
  return Array.from({ length: n }, (_, i) => ({ parcelId: `p${i}`, day: 1000 + i }));
}
const lastCall = <T>(a: T[][]) => a[a.length - 1];

describe('DemolishPump', () => {
  it('moves at most SLICE_IDS per frame forward and converges in ceil(n/SLICE_IDS) frames', () => {
    const d = fake();
    const pump = new DemolishPump(d);
    pump.replace(entries(5000));
    expect(d.clearAllCount).toBe(1);
    pump.setTarget(1000 + 4999);
    expect(pump.pending).toBe(true);
    expect(d.pendingFrames()).toBe(1);
    d.flushFrame();
    expect(lastCall(d.setCalls)).toHaveLength(SLICE_IDS);
    expect(pump.applied).toBe(2000);
    expect(pump.lastFrameOps).toBe(2000);
    d.flushFrame();
    expect(lastCall(d.setCalls)).toHaveLength(SLICE_IDS);
    expect(pump.pending).toBe(true);
    d.flushFrame();
    expect(lastCall(d.setCalls)).toHaveLength(1000);
    expect(pump.applied).toBe(5000);
    expect(pump.total).toBe(5000);
    expect(pump.pending).toBe(false);
    expect(pump.maxFrameOps).toBe(2000);
    expect(d.replaced.size).toBe(5000);
  });

  it('moves at most SLICE_IDS per frame backward', () => {
    const d = fake();
    const pump = new DemolishPump(d);
    pump.replace(entries(5000));
    pump.setTarget(1e9);
    d.flushFrame();
    d.flushFrame();
    d.flushFrame();
    expect(pump.applied).toBe(5000);
    pump.setTarget(999);
    expect(pump.pending).toBe(true);
    d.flushFrame();
    expect(lastCall(d.clearCalls)).toHaveLength(SLICE_IDS);
    expect(pump.applied).toBe(3000);
    d.flushFrame();
    expect(lastCall(d.clearCalls)).toHaveLength(SLICE_IDS);
    expect(pump.pending).toBe(true);
    d.flushFrame();
    expect(lastCall(d.clearCalls)).toHaveLength(1000);
    expect(pump.applied).toBe(0);
    expect(pump.pending).toBe(false);
    expect(d.replaced.size).toBe(0);
    expect(pump.lastFrameOps).toBe(1000);
  });

  it('schedules no frame inside a gap between entry days and one frame per crossing', () => {
    const d = fake();
    const pump = new DemolishPump(d);
    pump.replace([
      { parcelId: 'a', day: 100 },
      { parcelId: 'b', day: 200 }
    ]);
    pump.setTarget(150);
    expect(d.pendingFrames()).toBe(1); // crosses day 100 from the initial (before-all) target
    d.flushFrame();
    expect(pump.applied).toBe(1);
    for (const t of [101, 150, 199, 120, 100]) {
      pump.setTarget(t);
      expect(d.pendingFrames()).toBe(0);
    }
    pump.setTarget(200);
    expect(d.pendingFrames()).toBe(1);
    pump.setTarget(201);
    pump.setTarget(250);
    expect(d.pendingFrames()).toBe(1); // a second call while one is queued does not queue more
    d.flushFrame();
    expect(pump.applied).toBe(2);
    pump.setTarget(199);
    expect(d.pendingFrames()).toBe(1); // crossing back over day 200
    d.flushFrame();
    expect(pump.applied).toBe(1);
    expect(pump.has('a')).toBe(true);
    expect(pump.has('b')).toBe(false);
  });

  it('keeps a parcel in two entries replaced until both are unapplied', () => {
    const d = fake();
    const pump = new DemolishPump(d);
    pump.replace([
      { parcelId: 'x', day: 100 },
      { parcelId: 'y', day: 150 },
      { parcelId: 'x', day: 200 }
    ]);
    pump.setTarget(120);
    d.flushFrame();
    expect(pump.has('x')).toBe(true);
    pump.setTarget(300);
    d.flushFrame();
    expect(pump.applied).toBe(3);
    expect(d.setCalls.flat().filter((id) => id === 'x')).toHaveLength(1); // set on 0 to 1 only
    pump.setTarget(160); // between the two days: second x unapplied, first remains
    d.flushFrame();
    expect(pump.applied).toBe(2);
    expect(pump.has('x')).toBe(true);
    expect(d.replaced.has('x')).toBe(true);
    expect(d.clearCalls.flat()).toEqual([]);
    pump.setTarget(99);
    d.flushFrame();
    expect(pump.has('x')).toBe(false);
    expect(d.replaced.has('x')).toBe(false);
    expect(d.clearCalls.flat().filter((id) => id === 'x')).toHaveLength(1);
  });

  it('handles the fixture parcel shared by slots a and h', () => {
    expect(SLOT.h.parcelId).toBe(SLOT.a.parcelId);
    const d = fake();
    const pump = new DemolishPump(d);
    pump.replace(timelineSmall.demolish);
    expect(pump.total).toBe(4);
    pump.setTarget(DAYS.h.construction);
    d.flushFrame();
    expect(pump.applied).toBe(4);
    expect([...pump.appliedIds()].sort()).toEqual(
      [SLOT.a.parcelId, SLOT.c.parcelId, SLOT.e.parcelId].sort()
    );
    pump.setTarget(DAYS.h.construction - 1); // only h unapplied; a's entry still holds the parcel
    d.flushFrame();
    expect(pump.applied).toBe(3);
    expect(pump.has(SLOT.a.parcelId)).toBe(true);
    expect(d.replaced.has(SLOT.a.parcelId)).toBe(true);
    pump.setTarget(DAYS.a.construction - 1); // below both a and h
    d.flushFrame();
    expect(pump.has(SLOT.a.parcelId)).toBe(false);
    expect(d.replaced.has(SLOT.a.parcelId)).toBe(false);
    expect(pump.has(SLOT.e.parcelId)).toBe(true);
  });

  it('sorts by (day, parcelId) and does not mutate the input', () => {
    const d = fake();
    const pump = new DemolishPump(d);
    const list: Entry[] = [
      { parcelId: 'b', day: 10 },
      { parcelId: 'c', day: 5 },
      { parcelId: 'a', day: 10 }
    ];
    pump.replace(list);
    pump.setTarget(10);
    d.flushFrame();
    expect(d.setCalls.flat()).toEqual(['c', 'a', 'b']);
    expect(list.map((e) => e.parcelId)).toEqual(['b', 'c', 'a']);
  });

  it('replace mid-flight cancels the pending frame and converges from 0 to the target', () => {
    const d = fake();
    const pump = new DemolishPump(d);
    pump.replace(entries(5000));
    expect(d.clearAllCount).toBe(1);
    pump.setTarget(1000 + 4999);
    d.flushFrame();
    expect(pump.applied).toBe(2000);
    const oldHandle = d.ran[d.ran.length - 1] + 1; // the frame rescheduled by that flush
    expect(pump.pending).toBe(true);
    pump.replace(entries(3000));
    expect(d.cancelled).toEqual([oldHandle]);
    expect(d.clearAllCount).toBe(2);
    expect(d.replaced.size).toBe(0);
    expect(pump.applied).toBe(0);
    expect(pump.total).toBe(3000);
    expect(pump.pending).toBe(true); // the retained target still lies beyond the new cursor
    d.flushFrame();
    d.flushFrame();
    expect(d.ran).not.toContain(oldHandle);
    expect(pump.applied).toBe(3000);
    expect(pump.pending).toBe(false);
    expect(d.replaced.size).toBe(3000);
    expect(d.clearAllCount).toBe(2);
  });

  it('replace with a target before every entry schedules nothing', () => {
    const d = fake();
    const pump = new DemolishPump(d);
    pump.setTarget(0);
    pump.replace(entries(10));
    expect(d.pendingFrames()).toBe(0);
    expect(pump.pending).toBe(false);
    expect(pump.applied).toBe(0);
  });

  it('has and appliedIds reflect the applied set', () => {
    const d = fake();
    const pump = new DemolishPump(d);
    pump.replace(entries(5));
    expect(pump.has('p0')).toBe(false);
    pump.setTarget(1002);
    expect(pump.has('p0')).toBe(false); // not applied until the frame runs
    d.flushFrame();
    expect(pump.has('p0')).toBe(true);
    expect(pump.has('p2')).toBe(true);
    expect(pump.has('p3')).toBe(false);
    expect([...pump.appliedIds()]).toEqual(['p0', 'p1', 'p2']);
    pump.setTarget(1000);
    d.flushFrame();
    expect([...pump.appliedIds()]).toEqual(['p0']);
  });

  it('destroy cancels the pending frame and ignores later calls', () => {
    const d = fake();
    const pump = new DemolishPump(d);
    pump.replace(entries(10));
    pump.setTarget(2000);
    expect(pump.pending).toBe(true);
    pump.destroy();
    expect(pump.pending).toBe(false);
    expect(d.pendingFrames()).toBe(0);
    pump.setTarget(0);
    pump.setTarget(2000);
    pump.replace(entries(3));
    expect(d.pendingFrames()).toBe(0);
    expect(pump.has('p0')).toBe(false);
  });

  it('schedules one bound frame callback, so setTarget allocates no closure (§4.7)', () => {
    const d = fake();
    const callbacks: ((t: number) => void)[] = [];
    const raf = d.raf;
    d.raf = (cb) => {
      callbacks.push(cb);
      return raf(cb);
    };
    const pump = new DemolishPump(d);
    pump.replace(entries(3));
    pump.setTarget(1000);
    d.flushFrame();
    pump.setTarget(1001);
    d.flushFrame();
    pump.setTarget(999);
    d.flushFrame();
    expect(callbacks.length).toBe(3);
    expect(new Set(callbacks).size).toBe(1);
  });
});

/** n entries on parcels `${prefix}${i}`, days 1000, 1001, … */
function named(prefix: string, n: number, from = 0): Entry[] {
  return Array.from({ length: n }, (_, i) => ({ parcelId: `${prefix}${from + i}`, day: 1000 + i }));
}
/** Runs frames until the pump has nothing scheduled; returns the frames run. */
function drain(d: FakePump, pump: DemolishPump, frameOps?: number[]): number {
  let frames = 0;
  while (pump.pending) {
    d.flushFrame();
    frames++;
    frameOps?.push(pump.lastFrameOps);
    if (frames > 1000) throw new Error('pump did not converge');
  }
  return frames;
}
/** The parcels with an entry at or before `target`. */
function prefixIds(list: Entry[], target: number): Set<ParcelId> {
  return new Set(list.filter((e) => e.day <= target).map((e) => e.parcelId));
}
const sorted = (xs: Iterable<ParcelId>) => [...xs].sort();

describe('DemolishPump.swap', () => {
  it('swap reaches the same feature-state as replace', () => {
    const A = [...named('a', 30), ...named('s', 20)];
    const B = [...named('b', 25), ...named('s', 20, 10)];
    const target = 1015;
    const one = fake();
    const two = fake();
    const p1 = new DemolishPump(one);
    const p2 = new DemolishPump(two);
    for (const [d, p] of [
      [one, p1],
      [two, p2]
    ] as const) {
      p.replace(A);
      p.setTarget(target);
      drain(d, p);
    }
    p1.swap(B);
    drain(one, p1);
    p2.replace(B);
    drain(two, p2);
    expect(sorted(one.replaced)).toEqual(sorted(two.replaced));
    expect(sorted(one.replaced)).toEqual(sorted(prefixIds(B, target)));
    expect(sorted(p1.appliedIds())).toEqual(sorted(p2.appliedIds()));
    expect(p1.applied).toBe(p2.applied);
    expect(p1.total).toBe(B.length);
  });

  it('swap never clears all and touches only parcels whose state changes', () => {
    const A = [...named('a', 30), ...named('s', 20)];
    const B = [...named('b', 25), ...named('s', 20, 10)];
    const target = 1015;
    const d = fake();
    const pump = new DemolishPump(d);
    pump.replace(A);
    pump.setTarget(target);
    drain(d, pump);
    const clears = d.clearAllCount;
    const calls = () => d.setCalls.flat().length + d.clearCalls.flat().length;
    const before = calls();
    pump.swap(B);
    // The logical state is the new list's prefix at once.
    expect(sorted(pump.appliedIds())).toEqual(sorted(prefixIds(B, target)));
    expect(pump.has('b0')).toBe(true);
    expect(pump.has('a0')).toBe(false);
    drain(d, pump);
    expect(d.clearAllCount).toBe(clears);
    const a = prefixIds(A, target);
    const b = prefixIds(B, target);
    const sym = [...a].filter((id) => !b.has(id)).length + [...b].filter((id) => !a.has(id)).length;
    expect(calls() - before).toBe(sym);
    expect(sorted(d.replaced)).toEqual(sorted(b));
  });

  it('swap issues at most SLICE_IDS feature-state calls per frame', () => {
    const A = named('a', 5000);
    const B = named('b', 5000);
    const d = fake();
    const pump = new DemolishPump(d);
    pump.replace(A);
    pump.setTarget(1e9);
    drain(d, pump);
    const ops: number[] = [];
    pump.swap(B);
    const frames = drain(d, pump, ops);
    expect(frames).toBe(5); // 10,000 calls at 2,000 a frame
    for (const n of ops) expect(n).toBeLessThanOrEqual(SLICE_IDS);
    for (let i = 1; i < d.setCalls.length; i++)
      expect(d.setCalls[i].length + d.clearCalls[i].length).toBeLessThanOrEqual(SLICE_IDS);
    expect(sorted(d.replaced)).toEqual(sorted(prefixIds(B, 1e9)));
    expect(pump.applied).toBe(5000);
  });

  it('swap during a pending swap diff converges to the last list', () => {
    const A = named('a', 5000);
    const B = named('b', 5000);
    const C = [...named('c', 3000), ...named('a', 1000, 2000), ...named('b', 1000)];
    const d = fake();
    const pump = new DemolishPump(d);
    pump.replace(A);
    pump.setTarget(1e9);
    drain(d, pump);
    pump.swap(B);
    d.flushFrame();
    expect(pump.pending).toBe(true);
    pump.swap(C);
    drain(d, pump);
    expect(d.clearAllCount).toBe(1);
    expect(sorted(d.replaced)).toEqual(sorted(prefixIds(C, 1e9)));
    expect(sorted(pump.appliedIds())).toEqual(sorted(prefixIds(C, 1e9)));
  });

  it('replace during a pending swap diff converges to the new list', () => {
    const d = fake();
    const pump = new DemolishPump(d);
    pump.replace(named('a', 5000));
    pump.setTarget(1e9);
    drain(d, pump);
    pump.swap(named('b', 5000));
    d.flushFrame();
    pump.replace(named('c', 10));
    drain(d, pump);
    expect(sorted(d.replaced)).toEqual(sorted(prefixIds(named('c', 10), 1e9)));
  });

  it('setTarget during a swap diff converges to the new list at the new target', () => {
    const A = named('a', 5000);
    const B = [...named('b', 5000), ...named('a', 500)];
    const d = fake();
    const pump = new DemolishPump(d);
    pump.replace(A);
    pump.setTarget(1e9);
    drain(d, pump);
    pump.swap(B);
    d.flushFrame();
    pump.setTarget(1100);
    drain(d, pump);
    expect(sorted(d.replaced)).toEqual(sorted(prefixIds(B, 1100)));
    expect(sorted(pump.appliedIds())).toEqual(sorted(prefixIds(B, 1100)));
    pump.setTarget(4000);
    drain(d, pump);
    expect(sorted(d.replaced)).toEqual(sorted(prefixIds(B, 4000)));
  });
});

describe('DemolishPump.amend', () => {
  it('amend adds entries that apply as revision-0 entries do', () => {
    const d = fake();
    const pump = new DemolishPump(d);
    pump.replace(entries(5));
    pump.amend([{ parcelId: 'x', day: 2000 }], []);
    expect(pump.total).toBe(6);
    pump.setTarget(1999);
    drain(d, pump);
    expect(pump.has('x')).toBe(false);
    expect(d.replaced.has('x')).toBe(false);
    pump.setTarget(2000);
    drain(d, pump);
    expect(pump.has('x')).toBe(true);
    expect(d.setCalls.flat().filter((id) => id === 'x')).toHaveLength(1);
    expect(d.replaced.has('x')).toBe(true);
  });

  it('amend keeps the (day, parcelId) order with the entries already loaded', () => {
    const d = fake();
    const pump = new DemolishPump(d);
    pump.replace([
      { parcelId: 'b', day: 10 },
      { parcelId: 'd', day: 20 }
    ]);
    pump.amend(
      [
        { parcelId: 'e', day: 20 },
        { parcelId: 'a', day: 10 },
        { parcelId: 'c', day: 15 }
      ],
      []
    );
    pump.setTarget(20);
    drain(d, pump);
    expect(d.setCalls.flat()).toEqual(['a', 'b', 'c', 'd', 'e']);
    pump.setTarget(14);
    drain(d, pump);
    expect(sorted(pump.appliedIds())).toEqual(['a', 'b']);
  });

  it('amend restore removes every entry of a parcel', () => {
    const d = fake();
    const pump = new DemolishPump(d);
    pump.replace([
      { parcelId: 'x', day: 100 },
      { parcelId: 'y', day: 150 },
      { parcelId: 'x', day: 200 }
    ]);
    pump.setTarget(300);
    drain(d, pump);
    expect(d.replaced.has('x')).toBe(true);
    pump.amend([], ['x']);
    expect(pump.has('x')).toBe(false);
    expect(pump.total).toBe(1);
    d.flushFrame();
    expect(d.replaced.has('x')).toBe(false);
    expect(lastCall(d.clearCalls)).toEqual(['x']);
    expect(pump.has('y')).toBe(true);
    expect(pump.applied).toBe(1);
    expect(pump.pending).toBe(false);
  });

  it('restore and add of one parcel hides it from the new day only', () => {
    const d = fake();
    const pump = new DemolishPump(d);
    pump.replace([{ parcelId: 'x', day: 100 }]);
    pump.setTarget(300);
    drain(d, pump);
    pump.amend([{ parcelId: 'x', day: 200 }], ['x']);
    expect(pump.total).toBe(1);
    pump.setTarget(150);
    drain(d, pump);
    expect(pump.has('x')).toBe(false);
    expect(d.replaced.has('x')).toBe(false);
    pump.setTarget(200);
    drain(d, pump);
    expect(pump.has('x')).toBe(true);
    expect(d.replaced.has('x')).toBe(true);
  });

  it('amend while a swap diff is owed converges', () => {
    const A = named('a', 5000);
    const B = named('b', 5000);
    const d = fake();
    const pump = new DemolishPump(d);
    pump.replace(A);
    pump.setTarget(1e9);
    drain(d, pump);
    pump.swap(B);
    d.flushFrame();
    expect(pump.pending).toBe(true);
    const add = [...named('c', 10), { parcelId: 'a7', day: 1500 }];
    const restore = ['b0', 'b4000', 'a1'];
    pump.amend(add, restore);
    drain(d, pump);
    const want = new Set([...prefixIds(B, 1e9), ...prefixIds(add, 1e9)]);
    for (const id of restore) want.delete(id);
    expect(sorted(d.replaced)).toEqual(sorted(want));
    expect(sorted(pump.appliedIds())).toEqual(sorted(want));
    expect(pump.total).toBe(5000 - 2 + 11);
  });

  it('amend with nothing to add or restore changes nothing', () => {
    const d = fake();
    const pump = new DemolishPump(d);
    pump.replace(entries(3));
    pump.setTarget(1001);
    drain(d, pump);
    const calls = d.setCalls.flat().length + d.clearCalls.flat().length;
    pump.amend([], ['nope']);
    expect(pump.pending).toBe(false);
    expect(pump.total).toBe(3);
    expect(d.setCalls.flat().length + d.clearCalls.flat().length).toBe(calls);
  });
});

type Hide = { parcelId: ParcelId; day: number; until?: number };

/** The parcels hidden at `day` by the entries' rule: started, not ended (count above 0). */
function hiddenAt(list: Hide[], day: number): ParcelId[] {
  const count = new Map<ParcelId, number>();
  for (const e of list) {
    if (e.day <= day) count.set(e.parcelId, (count.get(e.parcelId) ?? 0) + 1);
    if (e.until !== undefined && e.until <= day) count.set(e.parcelId, count.get(e.parcelId)! - 1);
  }
  return [...count].filter(([, n]) => n > 0).map(([id]) => id);
}

describe('DemolishPump hide intervals', () => {
  it('hides a lot on [day, until) and shows it again at until', () => {
    const d = fake();
    const pump = new DemolishPump(d);
    pump.replace([{ parcelId: 'p', day: 100, until: 200 }]);
    const at = (day: number) => {
      pump.setTarget(day);
      drain(d, pump);
      return [pump.has('p'), d.replaced.has('p')];
    };
    expect(at(99)).toEqual([false, false]);
    expect(at(100)).toEqual([true, true]);
    expect(at(199)).toEqual([true, true]);
    expect(at(200)).toEqual([false, false]);
    expect(at(150)).toEqual([true, true]);
    expect(at(99)).toEqual([false, false]);
  });

  it('the applied set at a target is the same reached forward, backward or by a jump', () => {
    let seed = 7;
    const rand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 2 ** 32;
    };
    const list: Hide[] = Array.from({ length: 300 }, () => {
      const day = Math.floor(rand() * 1000);
      return {
        parcelId: `p${Math.floor(rand() * 50)}`,
        day,
        ...(rand() < 0.8 ? { until: day + 1 + Math.floor(rand() * 300) } : {})
      };
    });
    const targets = [-5, 120, 333, 480, 720, 999, 1500];
    const orders = [targets, [...targets].reverse(), [480, 1500, 120, 999, -5, 720, 333]];
    for (const order of orders) {
      const d = fake();
      const pump = new DemolishPump(d);
      pump.replace(list);
      for (const t of order) {
        pump.setTarget(t);
        drain(d, pump);
        expect(sorted(pump.appliedIds())).toEqual(sorted(hiddenAt(list, t)));
        expect(sorted(d.replaced)).toEqual(sorted(hiddenAt(list, t)));
      }
    }
  });

  it('an entry without until behaves as today', () => {
    const d = fake();
    const pump = new DemolishPump(d);
    const list = [...named('a', 30), ...named('s', 20)];
    pump.replace(list);
    pump.setTarget(1015);
    drain(d, pump);
    expect(sorted(d.replaced)).toEqual(sorted(prefixIds(list, 1015)));
    pump.setTarget(5000);
    drain(d, pump);
    expect(sorted(d.replaced)).toEqual(sorted(prefixIds(list, 5000)));
    pump.setTarget(0);
    drain(d, pump);
    expect(d.replaced.size).toBe(0);
  });

  it('amend and swap keep intervals', () => {
    const d = fake();
    const pump = new DemolishPump(d);
    pump.replace([{ parcelId: 'a', day: 100, until: 200 }]);
    pump.setTarget(250);
    drain(d, pump);
    expect(pump.has('a')).toBe(false);
    pump.amend([{ parcelId: 'b', day: 150, until: 300 }], []);
    drain(d, pump);
    expect(sorted(d.replaced)).toEqual(['b']);
    pump.setTarget(160);
    drain(d, pump);
    expect(sorted(d.replaced)).toEqual(['a', 'b']);
    pump.amend([], ['a']);
    drain(d, pump);
    expect(sorted(d.replaced)).toEqual(['b']);
    pump.swap([{ parcelId: 'c', day: 100, until: 170 }]);
    drain(d, pump);
    expect(sorted(d.replaced)).toEqual(['c']);
    pump.setTarget(170);
    drain(d, pump);
    expect(d.replaced.size).toBe(0);
    pump.setTarget(169);
    drain(d, pump);
    expect(sorted(d.replaced)).toEqual(['c']);
  });
});

describe('DemolishPump.applied', () => {
  it('counts the entries hidden now: started and not ended', () => {
    const d = fake();
    const pump = new DemolishPump(d);
    pump.replace([
      { parcelId: 'a', day: 100, until: 200 },
      { parcelId: 'b', day: 150 },
      { parcelId: 'c', day: 300, until: 400 }
    ]);
    const at = (day: number) => {
      pump.setTarget(day);
      drain(d, pump);
      return pump.applied;
    };
    expect(at(99)).toBe(0);
    expect(at(160)).toBe(2);
    expect(at(250)).toBe(1);
    expect(at(350)).toBe(2);
    expect(at(450)).toBe(1);
    expect(at(160)).toBe(2);
    // no until: today's count
    const pd = fake();
    const plain = new DemolishPump(pd);
    plain.replace(entries(10));
    plain.setTarget(1004);
    drain(pd, plain);
    expect(plain.applied).toBe(5);
  });

  it('amend merges intervals in order with those already loaded', () => {
    const d = fake();
    const pump = new DemolishPump(d);
    pump.replace([
      { parcelId: 'a', day: 100, until: 300 },
      { parcelId: 'z', day: 500, until: 600 }
    ]);
    pump.amend(
      [
        { parcelId: 'm', day: 50, until: 400 },
        { parcelId: 'n', day: 100, until: 250 }
      ],
      []
    );
    for (const [t, want] of [
      [49, []],
      [120, ['a', 'm', 'n']],
      [260, ['a', 'm']],
      [350, ['m']],
      [450, []],
      [550, ['z']],
      [700, []],
      [120, ['a', 'm', 'n']]
    ] as const) {
      pump.setTarget(t);
      drain(d, pump);
      expect(sorted(d.replaced)).toEqual([...want]);
      expect(sorted(pump.appliedIds())).toEqual([...want]);
    }
  });
});
