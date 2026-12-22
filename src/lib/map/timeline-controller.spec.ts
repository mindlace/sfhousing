import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Layer } from '@deck.gl/core';
import { SolidPolygonLayer } from '@deck.gl/layers';
import {
  TimelineController,
  HANDOVER_BYTES_PER_STEP,
  handOverBytes,
  type DebugView
} from './timeline-controller';
import { WebMercatorViewport } from '@deck.gl/core';
import * as codec from '$lib/data/ground-codec';
import { createMapGround } from './ground/map-ground';
import { debugViewOf } from './timelapse/debug-view';
import { STAND_PARTS_PER_STEP } from './mesh/sim-buildings';
import { hillGrid } from './test/hill-grid';
import { M_PER_DEG_LAT } from '$lib/plan/geometry';
import { makeFakeTimelineDeps, type FakeTimelineDeps } from './test/fake-timeline-deps';
import { DAYS, SLOT, timelineSmall, timelineSmallRev1 } from './fixtures/timeline-small';
import { timelineLookups } from './fixtures/timeline-lookups';
import { packTimedCell } from './pack-timed';
import type { TimedPackedCell, TimelineUpdate } from './types';
import type { BarAttrs, TimelineClock } from './timelapse/types';
import { buildHalos, evalHalo, type HaloAttrs } from './timelapse/halos';
import { SLOT_FLAG, type CityDelta } from './types';
import { cityGroup } from './timelapse/city-grid';
import { buildBars, evalBar } from './timelapse/bars';
import { FAR_UNITS_PER_SLICE, FarDeclutter, declutter } from './timelapse/declutter';
import { SYNTHETIC_LOOKUPS, makeSyntheticTimeline } from './test/synthetic-timeline';
import { PATHWAYS, STAGE_ORDER } from '$lib/timelapse/types';
import { slotUsesLookups, typicalDays } from './timelapse/encode';
import { LOT_LOOK, SHARED_BUILDING_MARK, floorsTopM } from './types';
import { lotLooksOf, squareLot } from './test/lot-looks';
import { LOOK_FLAT_Z, type LookGeometry } from './timelapse/lot-looks';

interface Props {
  id: string;
  data: unknown;
  beforeId?: string;
  pickable: boolean;
  chance: unknown;
  clock: unknown;
}
const props = (l: Layer) => l.props as unknown as Props;
const ids = (f: FakeTimelineDeps) => f.lastLayers.map((l) => l.id);
const byId = (f: FakeTimelineDeps, id: string) => f.lastLayers.find((l) => l.id === id)!;
const A = SLOT.a.cellId;
const B = SLOT.b.cellId;
const cellOf = (cellId: string) => timelineSmall.cells.find((c) => c.cellId === cellId)!;
const projectsIn = (cellId: string) =>
  Object.values(SLOT)
    .filter((s) => s.cellId === cellId)
    .map((s) => s.projectId);
const barsOf = (f: FakeTimelineDeps) => props(byId(f, 'timeline-bars')).data as BarAttrs[];
const halosOf = (f: FakeTimelineDeps) => props(byId(f, 'timeline-halos')).data as HaloAttrs[];

function update(revision: number, partial: Partial<TimelineUpdate> = {}): TimelineUpdate {
  return { revision, cells: [], removedCells: [], demolish: [], ...partial };
}
/** `n` distinct cells sharing the fixture's buffers. */
function manyCells(n: number): TimedPackedCell[] {
  return Array.from({ length: n }, (_, i) => ({
    ...timelineSmall.cells[i % 2],
    cellId: `n${String(i).padStart(2, '0')}`
  }));
}

/** A copy of the small fixture's first cell whose first part is repeated to make `parts` parts. */
function cellWithParts(cellId: string, parts: number): TimedPackedCell {
  const base = timelineSmall.cells[0];
  const [v0, v1] = [base.startIndices[0], base.startIndices[1]];
  const ring = base.positions.subarray(2 * v0, 2 * v1);
  const n = v1 - v0;
  const startIndices = Uint32Array.from({ length: parts + 1 }, (_, k) => k * n);
  const positions = new Float64Array(2 * n * parts);
  for (let k = 0; k < parts; k++) positions.set(ring, 2 * n * k);
  const each = <T extends Float32Array | Uint8Array | Uint32Array>(a: T, w = 1): T => {
    const out = new (a.constructor as new (len: number) => T)(w * parts);
    for (let k = 0; k < parts; k++) out.set(a.subarray(0, w), w * k);
    return out;
  };
  return {
    ...base,
    cellId,
    partCount: parts,
    startIndices,
    positions,
    partTopM: each(base.partTopM),
    partSlot: each(base.partSlot),
    partAppearance: each(base.partAppearance),
    partTypology: each(base.partTypology),
    partWindow: each(base.partWindow, 2)
  };
}

let deps: FakeTimelineDeps;
let warn: ReturnType<typeof vi.spyOn>;
let error: ReturnType<typeof vi.spyOn>;
/** Cells a hand-over step holds in this file: four of `manyCells`' (its two cells, twice). */
const STEP_CELLS = 4;
beforeEach(() => {
  deps = makeFakeTimelineDeps();
  // Small steps, so the fixture's few small cells still take several (the default is MBs).
  deps.handOverBytesPerStep = 2 * (handOverBytes(manyCells(2)[0]) + handOverBytes(manyCells(2)[1]));
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  error = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

function controller(beforeId?: string, lookups = true) {
  const c = new TimelineController(deps, 'light', beforeId);
  if (lookups) c.setLookups(timelineLookups);
  return c;
}

/** Frames until the controller's queue and SimBuildings' have drained. */
function settle(c: TimelineController) {
  for (let i = 0; i < 1000 && (c.debugSnapshot().pending > 0 || deps.pendingFrames() > 0); i++)
    deps.flushFrame();
}

const totalParts = (u: TimelineUpdate) => u.cells.reduce((a, c) => a + c.partCount, 0);

describe('TimelineController mesh buildings', () => {
  it('install hands each cell to SimBuildings; no deck building layer is emitted', () => {
    const c = controller();
    c.apply(timelineSmall);
    expect(ids(deps)).toEqual(['timeline-bars']);
    expect(deps.posted.map((p) => p.key)).toEqual(['t:tl-A', 't:tl-B']);
    expect(c.debugSnapshot()).toMatchObject({ cells: 2, installs: 2 });
    deps.flushFrame();
    expect(deps.sim.stats()).toMatchObject({
      cells: 2,
      parts: totalParts(timelineSmall),
      pending: 0
    });
    // The controller shares its clock: setTime is what the sim shader reads.
    c.setTime(DAYS.a.construction);
    expect(deps.sim.clock.day).toBe(DAYS.a.construction);
    // A removal goes to SimBuildings; the mesh leaves at its swap.
    c.apply(update(1, { removedCells: [B] }));
    expect(c.debugSnapshot().cells).toBe(1);
    deps.flushFrame();
    expect(deps.sim.stats().cells).toBe(1);
  });

  it('demolitions become lot days; setTime writes no lot state', () => {
    const c = controller();
    c.setTime(DAYS.horizon);
    c.apply(timelineSmall);
    const lot = SLOT.c.parcelId;
    // The lot days ride with the swap of the cell that holds the lot.
    expect(c.demolished.has(lot)).toBe(false);
    deps.flushFrame();
    expect(c.demolished.has(lot)).toBe(true);
    expect(c.debugSnapshot().demolish).toEqual({ total: 4, applied: 4 });
    deps.runtime.store.takeDirtyRows();
    deps.runtime.lotDays.takeDirtyLines();
    for (const day of [DAYS.start, DAYS.a.construction, DAYS.horizon, DAYS.c.construction - 1]) {
      c.setTime(day);
      expect(c.demolished.has(lot)).toBe(day >= DAYS.c.construction);
    }
    // No pump: nothing scheduled, no lot state or lot-day write while scrubbing.
    expect(deps.pendingFrames()).toBe(0);
    expect(deps.runtime.store.takeDirtyRows()).toBeNull();
    expect(deps.runtime.lotDays.takeDirtyLines()).toBeNull();
    expect(deps.runtime.control.sim.get(lot)).toEqual({});
    expect(c.debugSnapshot().demolish).toEqual({ total: 4, applied: 0 });
  });

  it('setLookups rewrites rows; no re-encode slice is queued', () => {
    const c = controller(undefined, false);
    c.apply(timelineSmall);
    settle(c);
    const posts = deps.posted.length;
    const rows = deps.runtime.rows;
    const using: { row: number; days: number }[] = [];
    for (const cell of timelineSmall.cells)
      for (let s = 0; s < cell.parcelIds.length; s++) {
        if (!slotUsesLookups(cell, s)) continue;
        const p = PATHWAYS[cell.slotPathway[s]];
        const days = typicalDays(timelineLookups, p, 'construction', cell.slotCohort[s] as 0 | 1);
        using.push({ row: rows.rowOf(cell.slotProjectIds[s])!, days });
      }
    expect(using.length).toBeGreaterThan(0);
    c.setLookups(timelineLookups);
    for (const u of using)
      expect(rows.read(u.row).values.constructionTypicalDays).toBe(Math.fround(u.days));
    // A row write, never a re-mesh; at most the bars' rebuild waits for one frame.
    expect(deps.posted.length).toBe(posts);
    deps.flushFrame();
    expect(c.debugSnapshot().pending).toBe(0);
    expect(deps.pendingFrames()).toBe(0);
    expect(ids(deps)).toContain('timeline-bars');
  });

  it("pending counts SimBuildings' queue until every mesh has swapped", () => {
    const c = controller();
    c.apply(timelineSmall);
    expect(deps.sim.pending).toBe(2);
    expect(c.debugSnapshot().pending).toBe(2);
    deps.flushFrame();
    expect(c.debugSnapshot().pending).toBe(0);
  });
});

describe('TimelineController stepped hand-over', () => {
  it('a revision 0 hands a step of cells a frame to SimBuildings: 9 as 4, 4, 1', () => {
    const c = controller();
    c.apply(update(0, { cells: manyCells(9) }));
    // Two steps queued and the first step's four meshes; `pending` is the snapshot's, O(1).
    expect(c.pending).toBe(2 + 4);
    expect(c.debugSnapshot().pending).toBe(c.pending);
    const counts = [[c.debugSnapshot().cells, deps.posted.length]];
    deps.flushFrame();
    counts.push([c.debugSnapshot().cells, deps.posted.length]);
    deps.flushFrame();
    counts.push([c.debugSnapshot().cells, deps.posted.length]);
    expect(counts).toEqual([
      [4, 4],
      [8, 8],
      [9, 9]
    ]);
    drain(c);
    expect(c.debugSnapshot().pending).toBe(0);
    expect(deps.pendingFrames()).toBe(0);
  });

  it('steps close at HANDOVER_BYTES_PER_STEP by default', () => {
    expect(HANDOVER_BYTES_PER_STEP).toBe(8 * 1024 * 1024);
    delete deps.handOverBytesPerStep;
    deps.detached = true; // no SimBuildings: the step split alone, no meshing of MBs
    const bpp =
      (handOverBytes(cellWithParts('x', 1001)) - handOverBytes(cellWithParts('x', 1))) / 1000;
    const fixed = handOverBytes(cellWithParts('x', 1)) - bpp;
    /** Parts for a cell of about `bytes`. */
    const partsFor = (bytes: number) => Math.round((bytes - fixed) / bpp);
    const half = HANDOVER_BYTES_PER_STEP / 2;
    const c = controller();
    // Two cells just under half the budget: one step.
    const under = ['u0', 'u1'].map((id) => cellWithParts(id, partsFor(half - 4096)));
    c.apply(update(0, { cells: under }));
    expect(c.debugSnapshot().cells).toBe(2);
    // Two just over: two steps.
    const over = ['o0', 'o1'].map((id) => cellWithParts(id, partsFor(half + 4096)));
    c.apply(update(0, { cells: over }));
    expect(c.debugSnapshot().cells).toBe(1);
    deps.flushFrame();
    expect(c.debugSnapshot().cells).toBe(2);
  });

  it('closes a step at handOverBytesPerStep bytes, a cell over it alone', () => {
    const cells = [
      cellWithParts('p0', 40),
      cellWithParts('p1', 40),
      cellWithParts('p2', 40), // a third would pass the budget: closes the first step
      cellWithParts('p3', 400), // over the budget: alone
      cellWithParts('p4', 1),
      cellWithParts('p5', 1)
    ];
    deps.handOverBytesPerStep = 2.5 * handOverBytes(cells[0]);
    expect(handOverBytes(cells[3])).toBeGreaterThan(deps.handOverBytesPerStep);
    const c = controller();
    c.apply(update(0, { cells }));
    const counts = [c.debugSnapshot().cells];
    while (c.debugSnapshot().cells < cells.length) {
      deps.flushFrame();
      counts.push(c.debugSnapshot().cells);
    }
    expect(counts).toEqual([2, 3, 4, 6]);
  });

  it('closes a step at STAND_PARTS_PER_STEP parts still to stand on the ground', () => {
    const ground = createMapGround({ terrain: 't', ground: 'g' });
    ground.arrive(hillGrid((e) => 90 + e / 20));
    deps = makeFakeTimelineDeps(ground);
    // six cells of 0.4 to 0.5 of a step's parts, 2 MB in all
    const { cells } = makeSyntheticTimeline(
      3,
      Math.round(STAND_PARTS_PER_STEP * 0.6),
      Math.round(STAND_PARTS_PER_STEP / 10),
      false
    );
    const c = controller();
    const countsOf = (u: TimelineUpdate) => {
      c.apply(u);
      const counts = [c.debugSnapshot().cells];
      while (counts.at(-1)! < cells.length) {
        deps.flushFrame();
        counts.push(c.debugSnapshot().cells);
      }
      return counts;
    };
    expect(countsOf(update(0, { cells, demolish: [{ parcelId: 'last', day: 1 }] }))).toEqual([
      2, 4, 6
    ]);
    drain(c);
    expect(onMap(deps)).toEqual(idsOf(cells));
    expect(deps.posted.map((p) => p.key)).toEqual(cells.map((x) => 't:' + x.cellId));
    expect(deps.sim.lotDays.clearedAt('last', 1)).toBe(true);
    // the same shapes in other cells stand where they did: one step takes them all
    const renamed = cells.map((x) => ({ ...x, cellId: 'again-' + x.cellId }));
    expect(countsOf(update(0, { cells: renamed, swap: true, complete: true }))).toEqual([6]);
    drain(c);
    expect(onMap(deps)).toEqual(idsOf(renamed));
  });

  it('builds the bars once, after the last step', () => {
    const c = controller();
    c.apply(update(0, { cells: manyCells(9) }));
    expect(ids(deps)).not.toContain('timeline-bars');
    deps.flushFrame();
    expect(ids(deps)).not.toContain('timeline-bars');
    deps.flushFrame();
    expect(ids(deps)).toContain('timeline-bars');
    expect(c.debugSnapshot().bars).toBeGreaterThan(0);
  });

  it('queues a later revision behind the steps of an earlier one', () => {
    const c = controller();
    c.apply(update(0, { cells: manyCells(9) }));
    c.apply(update(1, { removedCells: ['n00'] }));
    expect(c.debugSnapshot()).toMatchObject({ revision: 1, cells: 4 });
    deps.flushFrame();
    deps.flushFrame();
    expect(c.debugSnapshot().cells).toBe(9);
    deps.flushFrame();
    expect(c.debugSnapshot().cells).toBe(8);
    drain(c);
    expect(onMap(deps)).toEqual(idsOf(manyCells(9)).filter((id) => id !== 'n00'));
  });

  it('a revision 0 drops the steps of the one before; its lot days wait for its last step', () => {
    const c = controller();
    c.setTime(DAYS.horizon);
    c.apply(update(0, { cells: manyCells(9) }));
    c.apply(update(0, { cells: named('p', 5), demolish: timelineSmall.demolish }));
    expect(c.demolished.has(SLOT.c.parcelId)).toBe(false);
    drain(c);
    expect(onMap(deps)).toEqual(idsOf(named('p', 5)));
    expect(deps.posted.filter((p) => p.key.startsWith('t:n')).length).toBe(STEP_CELLS);
    expect(c.demolished.has(SLOT.c.parcelId)).toBe(true);
  });
});

describe('TimelineController lot days with the stepped hand-over', () => {
  const inA = SLOT.c.parcelId;
  const inB = SLOT.f.parcelId;
  const demolish = [
    { parcelId: inA, day: DAYS.start },
    { parcelId: inB, day: DAYS.start }
  ];
  /** Tl-A made heavy (its lots, 6,001 parts) and a step budget that holds it alone. */
  function heavyA(): TimedPackedCell {
    const a = cellWithParts(A, 6001);
    deps.handOverBytesPerStep = handOverBytes(a);
    return a;
  }

  it("a snapshot's lot in an early step takes its new days in the swap of its cell", () => {
    const c = controller();
    c.setTime(DAYS.horizon);
    c.apply(update(0, { cells: [heavyA(), cellOf(B)], demolish }));
    expect(c.debugSnapshot().cells).toBe(1); // tl-B is the next step
    expect(c.demolished.has(inA)).toBe(false); // tl-A's mesh has not swapped in
    deps.sim.takeSwaps(Infinity);
    expect(c.demolished.has(inA)).toBe(true);
    expect(c.demolished.has(inB)).toBe(false);
    deps.flushFrame();
    expect(c.demolished.has(inB)).toBe(true);
  });

  it("a run swap's lot in an early step takes its new days in the swap of its cell", () => {
    const c = controller();
    c.setTime(DAYS.horizon);
    c.apply(update(0, { cells: [cellOf(A), cellOf(B)] }));
    drain(c);
    c.apply(update(0, { cells: [heavyA(), cellOf(B)], demolish, swap: true, complete: true }));
    expect(c.demolished.has(inA)).toBe(false);
    deps.sim.takeSwaps(Infinity);
    expect(c.demolished.has(inA)).toBe(true);
    expect(c.demolished.has(inB)).toBe(false);
    deps.flushFrame(); // tl-B unchanged: no new mesh, its lot's days change with its step
    expect(c.demolished.has(inB)).toBe(true);
    drain(c);
    expect(onMap(deps)).toEqual([A, B].sort());
  });

  it("an unchanged cell in the first step: its lot's days change in the task its rows do", () => {
    const c = controller();
    c.setTime(DAYS.horizon);
    c.apply(update(0, { cells: [cellOf(A), cellOf(B)] }));
    drain(c);
    deps.handOverBytesPerStep = handOverBytes(cellOf(A)); // tl-A alone, then tl-B
    const posts = deps.posted.length;
    c.apply(update(0, { cells: [cellOf(A), cellOf(B)], demolish, swap: true, complete: true }));
    // tl-A's shapes are the same: no new mesh, its rows are written now, and so are its lot days.
    expect(deps.posted.length).toBe(posts);
    expect(c.debugSnapshot().cells).toBe(2);
    expect(c.demolished.has(inA)).toBe(true);
    expect(c.demolished.has(inB)).toBe(false);
    deps.flushFrame();
    expect(c.demolished.has(inB)).toBe(true);
  });

  it('a lot in no new cell takes its days with the old cell it leaves (snapshot)', () => {
    const c = controller();
    c.setTime(DAYS.horizon);
    c.apply(update(0, { cells: [cellOf(A), cellOf(B)], demolish }));
    drain(c);
    expect(c.demolished.has(inB)).toBe(true);
    // tl-B goes; its lot is in no cell of the new run, whose steps are tl-A twice over.
    const a = heavyA();
    c.apply(update(0, { cells: [a, { ...a, cellId: 'tl-A2' }], demolish: [] }));
    expect(c.demolished.has(inB)).toBe(true); // tl-B's removal has not swapped
    deps.sim.takeSwaps(Infinity);
    expect(c.demolished.has(inB)).toBe(false);
  });
});

describe('TimelineController ordering', () => {
  it('discards an out-of-order revision and asks for a resync', () => {
    const c = controller();
    c.apply(timelineSmall);
    const layers = deps.layerHistory.length;
    const posts = deps.posted.length;
    c.apply({ ...timelineSmallRev1, revision: 2 });
    expect(deps.resyncCount).toBe(1);
    expect(deps.layerHistory).toHaveLength(layers);
    expect(deps.posted).toHaveLength(posts);
    expect(c.debugSnapshot()).toMatchObject({ revision: 0, cells: 2 });
  });

  it('asks for a resync on a revision before any snapshot', () => {
    const c = controller();
    c.apply(timelineSmallRev1);
    expect(deps.resyncCount).toBe(1);
    expect(deps.layerHistory).toHaveLength(0);
    expect(c.debugSnapshot().revision).toBe(-1);
  });

  it('accepts a band-only update with no emit, lot state write or resync', () => {
    const c = controller();
    c.apply(timelineSmall);
    deps.flushFrame();
    const layers = deps.layerHistory.length;
    const posts = deps.posted.length;
    deps.runtime.lotDays.takeDirtyLines();
    c.apply(update(1));
    expect(c.debugSnapshot().revision).toBe(1);
    expect(deps.layerHistory).toHaveLength(layers);
    expect(deps.posted).toHaveLength(posts);
    expect(deps.runtime.lotDays.takeDirtyLines()).toBeNull();
    expect(deps.resyncCount).toBe(0);
    expect(deps.pendingFrames()).toBe(0);
    c.apply({ ...timelineSmallRev1, revision: 2 });
    expect(c.debugSnapshot()).toMatchObject({ revision: 2, cells: 1 });
    expect(deps.resyncCount).toBe(0);
  });

  it("revision 0 drops SimBuildings' timeline and replaces the lot days", () => {
    const c = controller();
    c.setTime(DAYS.horizon);
    const extra = { parcelId: SLOT.b.parcelId, day: DAYS.start };
    c.apply(update(0, { cells: manyCells(9), demolish: [extra] }));
    settle(c);
    expect(c.demolished.has(SLOT.b.parcelId)).toBe(true);
    c.apply(timelineSmall);
    expect(c.debugSnapshot().cells).toBe(2);
    settle(c);
    expect(deps.sim.stats().cells).toBe(2);
    expect(c.demolished.has(SLOT.b.parcelId)).toBe(false);
    expect(c.debugSnapshot().demolish).toEqual({ total: 4, applied: 4 });
    expect(ids(deps)).toEqual(['timeline-bars']);
  });

  it('throws a TypeError naming the cell before applying anything', () => {
    const c = controller();
    const bad = { ...cellOf(B), slotProjectIds: [] };
    expect(() => c.apply({ ...timelineSmall, cells: [cellOf(A), bad] })).toThrow(TypeError);
    expect(() => c.apply({ ...timelineSmall, cells: [cellOf(A), bad] })).toThrow(B);
    expect(deps.layerHistory).toHaveLength(0);
    expect(deps.posted).toHaveLength(0);
    expect(c.debugSnapshot().revision).toBe(-1);
    c.apply(timelineSmall);
    expect(() => c.apply(update(1, { cells: [bad] }))).toThrow(TypeError);
    expect(c.debugSnapshot().revision).toBe(0);
  });

  it('applies demolish after revision 0 like revision-0 entries', () => {
    const c = controller();
    c.apply(timelineSmall);
    c.apply({
      ...timelineSmallRev1,
      demolish: [{ parcelId: SLOT.b.parcelId, day: DAYS.start }]
    });
    expect(c.debugSnapshot().revision).toBe(1);
    settle(c);
    expect(c.debugSnapshot().demolish.total).toBe(timelineSmall.demolish.length + 1);
    c.setTime(DAYS.horizon);
    expect(c.demolished.has(SLOT.b.parcelId)).toBe(true);
    expect(deps.runtime.lotDays.clearedAt(SLOT.b.parcelId, DAYS.horizon)).toBe(true);
    expect(error).not.toHaveBeenCalled();
  });

  it('restore shows the existing building again on every day', () => {
    const lot = SLOT.c.parcelId;
    expect(timelineSmall.demolish.some((e) => e.parcelId === lot)).toBe(true);
    const c = controller();
    c.apply(timelineSmall);
    c.setTime(DAYS.horizon);
    deps.flushFrame();
    expect(c.demolished.has(lot)).toBe(true);
    c.apply({ ...timelineSmallRev1, restore: [lot] });
    settle(c);
    expect(deps.runtime.lotDays.windows(lot)).toEqual([]);
    for (const day of [DAYS.start, DAYS.horizon]) {
      c.setTime(day);
      expect(c.demolished.has(lot)).toBe(false);
    }
    expect(error).not.toHaveBeenCalled();
  });

  it('an update with no restore and empty demolish leaves the lot days as they were', () => {
    const c = controller();
    c.apply(timelineSmall);
    c.setTime(DAYS.horizon);
    deps.flushFrame();
    const lots = timelineSmall.demolish.map((e) => e.parcelId);
    const windows = () => lots.map((id) => deps.runtime.lotDays.windows(id));
    const before = { demolish: c.debugSnapshot().demolish, windows: structuredClone(windows()) };
    c.apply(timelineSmallRev1);
    settle(c);
    expect(c.debugSnapshot().demolish).toEqual(before.demolish);
    expect(windows()).toEqual(before.windows);
    expect(error).not.toHaveBeenCalled();
  });

  it('a revision gap with demolish changes nothing and asks for resync', () => {
    const c = controller();
    c.apply(timelineSmall);
    deps.flushFrame();
    c.apply({
      ...timelineSmallRev1,
      revision: 2,
      demolish: [{ parcelId: SLOT.b.parcelId, day: DAYS.start }],
      restore: [SLOT.c.parcelId]
    });
    settle(c);
    expect(deps.resyncCount).toBe(1);
    expect(c.debugSnapshot().revision).toBe(0);
    expect(c.debugSnapshot().demolish.total).toBe(timelineSmall.demolish.length);
  });

  it('without lot state yet (no SimBuildings) it still orders, bars and halos as before', () => {
    deps.detached = true;
    const c = controller();
    c.apply(timelineSmall);
    expect(c.debugSnapshot()).toMatchObject({ cells: 2, pending: 0 });
    expect(c.debugSnapshot().demolish).toEqual({ total: 0, applied: 0 });
    expect(ids(deps)).toContain('timeline-bars');
    expect(deps.posted).toHaveLength(0);
    expect(c.demolished.has(SLOT.c.parcelId)).toBe(false);
  });

  it('ignores an unknown removed cell and emits no layers for a cell with zero parts', () => {
    const c = controller();
    const empty = packTimedCell('tl-Z', []);
    expect(empty.partCount).toBe(0);
    c.apply({ ...timelineSmall, cells: [...timelineSmall.cells, empty] });
    expect(ids(deps).some((id) => id.endsWith('tl-Z'))).toBe(false);
    expect(c.debugSnapshot().cells).toBe(3);
    const before = ids(deps);
    expect(() => c.apply(update(1, { removedCells: ['no-such-cell'] }))).not.toThrow();
    expect(c.debugSnapshot().revision).toBe(1);
    expect(ids(deps)).toEqual(before);
    c.apply(update(2, { removedCells: ['tl-Z'] }));
    expect(c.debugSnapshot().cells).toBe(2);
  });
});

describe('TimelineController layers', () => {
  it('emits timeline-bars, then the overlay, each with the label beforeId', () => {
    const c = controller('label-1');
    c.apply({ ...timelineSmall, cells: [cellOf(B), cellOf(A)] });
    c.setOverlayLayers([new SolidPolygonLayer({ id: 'brush', data: [] })]);
    expect(ids(deps)).toEqual(['timeline-bars', 'brush']);
    for (const l of deps.lastLayers) expect(props(l).beforeId).toBe('label-1');
  });

  it('omits beforeId when none is given', () => {
    const c = controller();
    c.apply(timelineSmall);
    for (const l of deps.lastLayers) expect(props(l).beforeId).toBeUndefined();
  });

  it('keeps the bar layer referentially stable across emits', () => {
    const c = controller();
    c.apply(timelineSmall);
    const first = byId(deps, 'timeline-bars');
    c.setOverlayLayers([new SolidPolygonLayer({ id: 'brush', data: [] })]);
    c.apply(update(1, { removedCells: ['no-such-cell'] }));
    expect(byId(deps, 'timeline-bars')).toBe(first);
  });

  it('repacks one cell and removes another, with its bars (timelineSmallRev1)', () => {
    const c = controller();
    c.apply(timelineSmall);
    const oldB = projectsIn(B);
    expect(barsOf(deps).some((b) => oldB.includes(b.projectId))).toBe(true);
    c.apply(timelineSmallRev1);
    expect(ids(deps)).toEqual(['timeline-bars']);
    const bars = barsOf(deps);
    expect(bars.some((b) => oldB.includes(b.projectId))).toBe(false);
    expect(bars.some((b) => projectsIn(A).includes(b.projectId))).toBe(true);
    expect(c.debugSnapshot().bars).toBe(bars.length);
  });

  it('declutters the bars it emits', () => {
    const c = controller();
    c.apply(timelineSmall);
    const bars = barsOf(deps);
    expect(bars.length).toBeGreaterThan(0);
    expect(bars.every((b) => b.minZoom >= 15 && b.minZoom <= 18)).toBe(true);
    expect(props(byId(deps, 'timeline-bars')).clock).toBeDefined();
    expect(props(byId(deps, 'timeline-bars')).chance).toBeDefined();
  });

  it('rejects reserved overlay ids', () => {
    const c = controller();
    for (const id of ['timeline-x', 'generated-x', 'rising-x'])
      expect(() => c.setOverlayLayers([new SolidPolygonLayer({ id, data: [] })])).toThrow(
        /reserved/
      );
  });

  it("setTheme keeps the bar layer and sets the shared clock's theme", () => {
    const c = controller();
    c.apply(timelineSmall);
    const bars = byId(deps, 'timeline-bars');
    const emits = deps.layerHistory.length;
    c.setTheme('light');
    expect(deps.layerHistory).toHaveLength(emits);
    c.setTheme('dark');
    expect(deps.sim.clock.theme).toBe('dark');
    expect(byId(deps, 'timeline-bars')).toBe(bars);
  });
});

describe('TimelineController lookups', () => {
  it('emits no timeline-bars without lookups, and warns once in dev', () => {
    const c = controller(undefined, false);
    c.apply(timelineSmall);
    expect(ids(deps)).toEqual([]);
    c.apply(timelineSmallRev1);
    expect(ids(deps)).not.toContain('timeline-bars');
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('bar mode off builds no bar layer and does not warn without lookups', () => {
    const c = controller(undefined, false);
    c.setBarMode('off');
    c.apply(timelineSmall);
    expect(warn).not.toHaveBeenCalled();
    expect(c.debugSnapshot().layerIds).not.toContain('timeline-bars');
    expect(c.debugSnapshot().barMode).toBe('off');
    c.setLookups(timelineLookups);
    deps.flushFrame();
    expect(c.debugSnapshot().layerIds).not.toContain('timeline-bars');
    c.setBarMode('street');
    expect(c.debugSnapshot().layerIds).toContain('timeline-bars');
  });

  it('setLookups after install adds timeline-bars without a re-send', () => {
    const c = controller(undefined, false);
    c.apply(timelineSmall);
    expect(ids(deps)).toEqual([]);
    const posts = deps.posted.length;
    c.setLookups(timelineLookups);
    deps.flushFrame(); // the bars' rebuild
    expect(ids(deps)).toEqual(['timeline-bars']);
    expect(deps.posted).toHaveLength(posts);
    expect(c.debugSnapshot().revision).toBe(0);
    expect(c.debugSnapshot().bars).toBeGreaterThan(0);
  });

  it('a revision 0 right after setLookups drops the queued bar rebuild', () => {
    const c = controller();
    c.apply(timelineSmall);
    settle(c);
    c.setLookups({ ...timelineLookups });
    expect(deps.pendingFrames()).toBe(1);
    c.apply(timelineSmall);
    expect(deps.pendingFrames()).toBe(0);
    expect(ids(deps)).toContain('timeline-bars');
  });

  it('setLookups with no cells installed rebuilds the bars at once', () => {
    const c = controller();
    c.apply(update(0));
    const emits = deps.layerHistory.length;
    c.setLookups({ ...timelineLookups });
    expect(deps.layerHistory).toHaveLength(emits + 1);
    expect(c.debugSnapshot().pending).toBe(0);
  });

  it('stores lookups set before the first apply without emitting', () => {
    const c = controller();
    expect(deps.layerHistory).toHaveLength(0);
    c.apply(timelineSmall);
    expect(ids(deps)).toContain('timeline-bars');
    expect(warn).not.toHaveBeenCalled();
  });

  it('lets the RangeError of a chance row longer than 2048 propagate, changing nothing', () => {
    const c = controller(undefined, false);
    c.apply(timelineSmall);
    const emits = deps.layerHistory.length;
    const long = {
      ...timelineLookups,
      chance: {
        ...timelineLookups.chance,
        discretionary: { ...timelineLookups.chance.discretionary, filed: new Float32Array(2049) }
      }
    };
    expect(() => c.setLookups(long)).toThrow(RangeError);
    expect(deps.layerHistory).toHaveLength(emits);
    expect(ids(deps)).not.toContain('timeline-bars');
  });

  it('replaces the chance texture object on each setLookups', () => {
    const c = controller();
    c.apply(timelineSmall);
    const before = props(byId(deps, 'timeline-bars')).chance;
    c.setLookups(timelineLookups);
    deps.flushFrame(); // the bars' rebuild
    expect(props(byId(deps, 'timeline-bars')).chance).not.toBe(before);
  });
});

describe('TimelineController time', () => {
  it('setTime touches no layer or lot state, in the call or after a frame', () => {
    const c = controller();
    c.apply(timelineSmall);
    deps.flushFrame();
    deps.runtime.store.takeDirtyRows();
    deps.runtime.lotDays.takeDirtyLines();
    const emits = deps.layerHistory.length;
    for (let i = 0; i < 1000; i++) c.setTime(DAYS.start + i * 9);
    expect(deps.repaintCount).toBe(1000);
    expect(deps.layerHistory).toHaveLength(emits);
    expect(c.debugSnapshot().day).toBe(DAYS.start + 999 * 9);
    expect(deps.pendingFrames()).toBe(0);
    deps.flushFrame();
    expect(deps.layerHistory).toHaveLength(emits);
    expect(deps.runtime.store.takeDirtyRows()).toBeNull();
    expect(deps.runtime.lotDays.takeDirtyLines()).toBeNull();
    expect(c.demolished.has(SLOT.a.parcelId)).toBe(true);
  });

  it('throws a RangeError on a non-finite day', () => {
    const c = controller();
    expect(() => c.setTime(NaN)).toThrow(RangeError);
    expect(() => c.setTime(Infinity)).toThrow(RangeError);
    expect(() => c.setTime(-Infinity)).toThrow(RangeError);
    expect(deps.repaintCount).toBe(0);
  });

  it('reads the lot days on the clock day and exposes the demolished set', () => {
    const c = controller();
    c.setTime(DAYS.a.construction); // before the first apply: stored and used
    c.apply(timelineSmall);
    deps.flushFrame();
    expect(c.demolished.has(SLOT.a.parcelId)).toBe(true);
    expect(c.demolished.has(SLOT.c.parcelId)).toBe(true);
    expect(c.demolished.has(SLOT.e.parcelId)).toBe(true);
    expect(c.debugSnapshot().demolish).toEqual({ total: 4, applied: 3 });
    c.setTime(DAYS.h.construction);
    expect(c.debugSnapshot().demolish.applied).toBe(4);
    c.setTime(DAYS.start);
    expect(c.debugSnapshot().demolish.applied).toBe(0);
    for (const e of timelineSmall.demolish) expect(c.demolished.has(e.parcelId)).toBe(false);
  });
});

describe('TimelineController snapshot and destroy', () => {
  it('debugSnapshot().installs counts every installed cell across revisions', () => {
    const c = controller();
    c.apply(timelineSmall);
    for (let i = 0; i < 4; i++) deps.flushFrame();
    expect(c.debugSnapshot().installs).toBe(timelineSmall.cells.length);
    c.apply(timelineSmallRev1);
    for (let i = 0; i < 4; i++) deps.flushFrame();
    const total = timelineSmall.cells.length + timelineSmallRev1.cells.length;
    expect(c.debugSnapshot().installs).toBe(total);
    c.setLookups(timelineLookups); // a row write installs nothing
    for (let i = 0; i < 4; i++) deps.flushFrame();
    expect(c.debugSnapshot().installs).toBe(total);
  });

  it('reports a debug snapshot', () => {
    const c = controller();
    c.apply(timelineSmall);
    c.setTime(DAYS.a.construction);
    const snap = c.debugSnapshot();
    expect(snap).toMatchObject({
      revision: 0,
      cells: 2,
      parts: cellOf(A).partCount + cellOf(B).partCount,
      day: DAYS.a.construction,
      // The lot days commit with their cells' swaps.
      demolish: { total: 0, applied: 0 },
      layerIds: ids(deps)
    });
    expect(snap.bars).toBeGreaterThan(0);
    expect(snap.pending).toBe(2); // SimBuildings' two meshes
    deps.flushFrame();
    expect(c.debugSnapshot()).toMatchObject({ pending: 0, demolish: { total: 4, applied: 3 } });
  });

  it('destroy cancels frames, drops the sim timeline and ignores later calls', () => {
    const c = controller();
    c.apply(update(0, { cells: manyCells(9), demolish: timelineSmall.demolish }));
    deps.flushFrame();
    c.setLookups({ ...timelineLookups }); // the bars' rebuild waits a frame
    expect(deps.pendingFrames()).toBeGreaterThan(0);
    c.destroy();
    expect(deps.pendingFrames()).toBe(0);
    const emits = deps.layerHistory.length;
    const posts = deps.posted.length;
    c.apply(timelineSmall);
    c.setTime(DAYS.start);
    deps.flushFrame();
    expect(deps.layerHistory).toHaveLength(emits);
    expect(deps.posted).toHaveLength(posts);
    expect(deps.sim.stats().cells).toBe(0);
    expect(deps.runtime.lotDays.counts(DAYS.horizon).total).toBe(0);
  });
});

/** `n` distinct cells `${prefix}NN` sharing the fixture's buffers. */
function named(prefix: string, n: number): TimedPackedCell[] {
  return manyCells(n).map((c, i) => ({ ...c, cellId: `${prefix}${String(i).padStart(2, '0')}` }));
}
/** The timeline cells SimBuildings has on the GPU. */
const onMap = (f: FakeTimelineDeps) =>
  [...f.sim.cells()]
    .filter((c) => c.kind === 'timeline')
    .map((c) => c.key.slice(2))
    .sort();
/** Frames until settled, the map's timeline cells after each. */
function drain(c: TimelineController): string[][] {
  const seen: string[][] = [];
  for (let i = 0; c.debugSnapshot().pending > 0 || deps.pendingFrames() > 0; i++) {
    if (i > 1000) throw new Error('controller did not converge');
    deps.flushFrame();
    seen.push(onMap(deps));
  }
  return seen;
}
const idsOf = (cells: TimedPackedCell[]) => cells.map((x) => x.cellId).sort();

describe('TimelineController swap', () => {
  it('a swap revision 0 never empties the map', () => {
    const c = controller();
    c.apply(update(0, { cells: named('o', 8) }));
    drain(c);
    c.apply(update(0, { cells: named('s', 8), swap: true }));
    for (const cells of drain(c)) expect(cells.length).toBeGreaterThanOrEqual(8);
    expect(onMap(deps)).toEqual(idsOf([...named('o', 8), ...named('s', 8)]));
    c.apply(update(1, { complete: true }));
    for (const cells of drain(c)) expect(cells.length).toBeGreaterThanOrEqual(8);
    expect(onMap(deps)).toEqual(idsOf(named('s', 8)));
  });

  it('a swap hands its cells over in steps; a later revision of its run waits behind them', () => {
    const c = controller();
    c.apply(update(0, { cells: named('o', 8) }));
    drain(c);
    c.apply(update(0, { cells: named('s', 9), swap: true }));
    // The first step in the call, then one a frame (ruling S1: the hand-over is not one task).
    expect(c.debugSnapshot().installs).toBe(8 + STEP_CELLS);
    c.apply(update(1, { cells: named('t', 2), complete: true }));
    expect(c.debugSnapshot()).toMatchObject({ revision: 1, installs: 8 + STEP_CELLS });
    const installs = [c.debugSnapshot().installs];
    while (c.debugSnapshot().installs < 8 + 9 + 2) {
      deps.flushFrame();
      installs.push(c.debugSnapshot().installs);
    }
    expect(installs).toEqual([12, 16, 17, 19]);
    drain(c);
    expect(onMap(deps)).toEqual(idsOf([...named('s', 9), ...named('t', 2)]));
  });

  it("a swap's leftovers stay until its last step, and the new lot days are in at its end", () => {
    const c = controller();
    c.setTime(DAYS.horizon);
    c.apply(update(0, { cells: named('o', 2), demolish: timelineSmall.demolish }));
    drain(c);
    const gone = timelineSmall.demolish[1];
    expect(c.demolished.has(gone.parcelId)).toBe(true);
    c.apply(update(0, { cells: named('s', 9), demolish: [], swap: true, complete: true }));
    // Three steps: the first in the call, the second here, the last (complete) after.
    deps.flushFrame();
    expect(onMap(deps)).toEqual(expect.arrayContaining(idsOf(named('o', 2))));
    drain(c);
    expect(onMap(deps)).toEqual(idsOf(named('s', 9)));
    expect(c.demolished.has(gone.parcelId)).toBe(false);
  });
  it('leftover cells go once a complete update has installed', () => {
    const c = controller();
    const [a, b, cc, d, e] = named('x', 5);
    c.apply(update(0, { cells: [a, b, cc] }));
    drain(c);
    c.apply(update(0, { cells: [b, d], swap: true, complete: false }));
    drain(c);
    expect(onMap(deps)).toEqual(idsOf([a, b, cc, d]));
    c.apply(update(1, { cells: [e], complete: true }));
    drain(c);
    expect(onMap(deps)).toEqual(idsOf([b, d, e]));
    expect(c.debugSnapshot().cells).toBe(3);
    expect(ids(deps)).toContain('timeline-bars');
  });

  it("a second swap before complete keeps both runs' leftovers until its own complete", () => {
    const c = controller();
    const [a, b, cc, d] = named('x', 4);
    c.apply(update(0, { cells: [a, b] }));
    drain(c);
    c.apply(update(0, { cells: [cc], swap: true, complete: false }));
    drain(c);
    c.apply(update(0, { cells: [d], swap: true, complete: false }));
    drain(c);
    expect(onMap(deps)).toEqual(idsOf([a, b, cc, d]));
    c.apply(update(1, { complete: true })); // band-only, but it completes the run
    drain(c);
    expect(onMap(deps)).toEqual([d.cellId]);
  });

  it("a superseded swap's meshes not yet swapped in never draw", () => {
    const c = controller();
    c.apply(update(0, { cells: named('o', 8) }));
    drain(c);
    c.apply(update(0, { cells: named('s', 40), swap: true, complete: true }));
    c.apply(update(0, { cells: named('t', 4), swap: true, complete: true }));
    for (const cells of drain(c)) for (const id of cells) expect(id.startsWith('s')).toBe(false);
    // The superseded swap's first step installed; its later steps never ran.
    expect(c.debugSnapshot().installs).toBe(8 + STEP_CELLS + 4);
    expect(onMap(deps)).toEqual(idsOf(named('t', 4)));
  });

  it('a cell removed during a swap stays until leftovers go', () => {
    const c = controller();
    c.apply(update(0, { cells: named('o', 2) }));
    drain(c);
    c.apply(update(0, { cells: named('s', 2), swap: true }));
    drain(c);
    c.apply(update(1, { removedCells: ['s01', 'o00'] }));
    expect(c.debugSnapshot().cells).toBe(4);
    for (const cells of drain(c)) expect(cells.length).toBe(4);
    c.apply(update(2, { complete: true }));
    drain(c);
    expect(onMap(deps)).toEqual(['s00']);
  });

  it('a plain revision 0 still clears (snapshot)', () => {
    const c = controller();
    c.apply(update(0, { cells: named('o', 8) }));
    drain(c);
    c.apply(update(0, { cells: named('s', 4), swap: true }));
    drain(c);
    expect(onMap(deps)).toHaveLength(12);
    c.apply(update(0, { cells: named('p', 9) }));
    expect(c.debugSnapshot().cells).toBe(STEP_CELLS);
    drain(c);
    expect(c.debugSnapshot().cells).toBe(9);
    expect(onMap(deps)).toEqual(idsOf(named('p', 9)));
    c.apply(update(1, { complete: true }));
    drain(c);
    expect(onMap(deps)).toEqual(idsOf(named('p', 9)));
  });

  it('a swap revision 0 replaces the lot days with its list', () => {
    const c = controller();
    c.setTime(DAYS.horizon);
    c.apply(update(0, { cells: named('o', 2), demolish: timelineSmall.demolish }));
    drain(c);
    const kept = timelineSmall.demolish[0];
    const gone = timelineSmall.demolish[1];
    expect(c.demolished.has(gone.parcelId)).toBe(true);
    const next = [kept, { parcelId: 'new-parcel' as typeof kept.parcelId, day: DAYS.start }];
    c.apply(update(0, { cells: named('s', 2), demolish: next, swap: true, complete: true }));
    drain(c);
    expect(c.demolished.has(kept.parcelId)).toBe(true);
    expect(c.demolished.has(next[1].parcelId)).toBe(true);
    expect(c.demolished.has(gone.parcelId)).toBe(false);
    expect(c.debugSnapshot().demolish).toEqual({ total: 2, applied: 2 });
  });
});

describe('TimelineController halos', () => {
  const FROM = DAYS.start;
  /** Cell A with slot (a) flagged. */
  function flaggedA(): TimedPackedCell {
    const a = cellOf(A);
    const flags = new Uint8Array(a.slotProjectIds.length);
    flags[a.slotProjectIds.indexOf(SLOT.a.projectId)] = SLOT_FLAG.zoning;
    return { ...a, slotFlags: flags };
  }

  /** Every slot of a cell under the policy: only flagged slots have a mark. */
  const flagAll = (cell: TimedPackedCell): TimedPackedCell => ({
    ...cell,
    slotFlags: new Uint8Array(cell.slotProjectIds.length).fill(SLOT_FLAG.zoning)
  });
  const allFlagged = () => ({ ...timelineSmall, cells: timelineSmall.cells.map(flagAll) });

  it('emits no timeline-halos until setHalos, then after timeline-bars and before the overlay', () => {
    const c = controller('label-1');
    c.apply({ ...timelineSmall, cells: [cellOf(B), cellOf(A)] });
    c.setOverlayLayers([new SolidPolygonLayer({ id: 'brush', data: [] })]);
    expect(ids(deps)).not.toContain('timeline-halos');
    expect(deps.haloLayers).toHaveLength(0);
    c.setHalos({ from: FROM });
    expect(ids(deps)).toEqual(['timeline-bars', 'timeline-halos', 'brush']);
    const halo = props(byId(deps, 'timeline-halos'));
    expect(halo.beforeId).toBe('label-1');
    expect(halo.pickable).toBe(false);
    expect(halo.clock).toBe(props(byId(deps, 'timeline-bars')).clock);
  });

  it('builds halo records once per update, after its last step', () => {
    const c = controller();
    c.setHalos({ from: FROM }); // before the first apply: kept, nothing emitted
    expect(deps.layerHistory).toHaveLength(0);
    c.apply(update(0, { cells: manyCells(9).map(flagAll) }));
    expect(deps.haloLayers).toHaveLength(0);
    drain(c);
    expect(deps.haloLayers).toHaveLength(1);
    expect(ids(deps)).toContain('timeline-halos');
    expect(halosOf(deps).length).toBeGreaterThan(0);
    // New lookups change no cell: the halos stay as they are.
    c.setLookups({ ...timelineLookups });
    drain(c);
    expect(deps.haloLayers).toHaveLength(1);
    // A band-only update changes no cell either.
    c.apply(update(1));
    expect(deps.haloLayers).toHaveLength(1);
  });

  it('setTime constructs no layer and calls setLayers none', () => {
    const c = controller();
    c.setHalos({ from: FROM });
    c.apply(timelineSmall);
    const emits = deps.layerHistory.length;
    const halos = deps.haloLayers.length;
    const layer = byId(deps, 'timeline-halos');
    for (let i = 0; i < 100; i++) c.setTime(DAYS.start + i * 90);
    expect(deps.layerHistory.length - emits).toBe(0);
    expect(deps.haloLayers.length - halos).toBe(0);
    expect(byId(deps, 'timeline-halos')).toBe(layer);
    expect(c.debugSnapshot().day).toBe(DAYS.start + 99 * 90);
  });

  it('setHalos(null) removes the layer; setHalos({ from }) rebuilds the records once', () => {
    const c = controller();
    c.apply(allFlagged());
    c.setHalos({ from: FROM });
    expect(deps.haloLayers).toHaveLength(1);
    const all = halosOf(deps).length;
    const emits = deps.layerHistory.length;
    c.setHalos({ from: FROM }); // unchanged: nothing to do
    expect(deps.haloLayers).toHaveLength(1);
    expect(deps.layerHistory).toHaveLength(emits);
    c.setHalos(null);
    expect(ids(deps)).not.toContain('timeline-halos');
    expect(c.debugSnapshot()).toMatchObject({ marks: 0, marksShown: 0 });
    c.setHalos(null);
    expect(deps.layerHistory).toHaveLength(emits + 1);
    c.setHalos({ from: DAYS.a.construction });
    expect(deps.haloLayers).toHaveLength(2);
    expect(halosOf(deps).length).toBeLessThan(all);
  });

  it('records leave out events on or before from', () => {
    const c = controller();
    c.apply(allFlagged());
    c.setHalos({ from: DAYS.a.construction });
    const hs = halosOf(deps);
    expect(hs.length).toBeGreaterThan(0);
    for (const h of hs) expect(h.day).toBeGreaterThan(DAYS.a.construction);
  });

  it("a replaced cell's marks follow its new schedule; a removed cell's go", () => {
    const c = controller();
    c.apply({ ...timelineSmall, cells: [flagAll(cellOf(A)), flagAll(cellOf(B))] });
    c.setHalos({ from: FROM });
    const first = (hs: HaloAttrs[]) => hs.find((h) => h.projectId === SLOT.a.projectId)!.day;
    expect(first(halosOf(deps))).toBe(DAYS.a.preApplication);
    expect(halosOf(deps).some((h) => projectsIn(B).includes(h.projectId))).toBe(true);
    const a = flagAll(cellOf(A));
    const stages = a.slotStages.slice();
    const at =
      STAGE_ORDER.length * a.slotProjectIds.indexOf(SLOT.a.projectId) +
      STAGE_ORDER.indexOf('preApplication');
    stages[at] += 100;
    c.apply(update(1, { cells: [{ ...a, slotStages: stages }], removedCells: [B] }));
    const hs = halosOf(deps);
    expect(first(hs)).toBe(DAYS.a.preApplication + 100);
    expect(hs.some((h) => projectsIn(B).includes(h.projectId))).toBe(false);
    expect(hs.every((h) => projectsIn(A).includes(h.projectId))).toBe(true);
  });

  it('builds halos without lookups (bars need them, halos do not)', () => {
    const c = controller(undefined, false);
    c.apply(allFlagged());
    c.setHalos({ from: FROM });
    expect(ids(deps)).toContain('timeline-halos');
    expect(ids(deps)).not.toContain('timeline-bars');
    expect(halosOf(deps).length).toBeGreaterThan(0);
  });

  it('setTheme keeps the halo layer; destroy ignores later halo calls', () => {
    const c = controller();
    c.apply(timelineSmall);
    c.setHalos({ from: FROM });
    const layer = byId(deps, 'timeline-halos');
    c.setTheme('dark');
    expect(byId(deps, 'timeline-halos')).toBe(layer);
    c.destroy();
    const emits = deps.layerHistory.length;
    c.setHalos({ from: DAYS.a.construction });
    expect(deps.layerHistory).toHaveLength(emits);
  });

  it('reports marks and marksShown in the debug snapshot', () => {
    const c = controller();
    c.apply({ ...timelineSmall, cells: [flaggedA(), cellOf(B)] });
    expect(c.debugSnapshot()).toMatchObject({ marks: 0, marksShown: 0 });
    c.setHalos({ from: FROM });
    c.setTime(DAYS.a.construction);
    const recs = buildHalos([flaggedA(), cellOf(B)], FROM);
    expect(recs).toHaveLength(1);
    expect(halosOf(deps)).toEqual(recs);
    expect(c.debugSnapshot()).toMatchObject({ marks: 1, marksShown: 1 });
    expect(c.debugSnapshot()).not.toHaveProperty('halos');
    expect(c.debugSnapshot()).not.toHaveProperty('ringMinZoom');
    c.setTime(DAYS.start - 1);
    expect(c.debugSnapshot()).toMatchObject({ marks: 1, marksShown: 0 });
  });

  it('counts the drawn slots with a flag in the debug snapshot, halos on or off', () => {
    const c = controller();
    expect(c.debugSnapshot().flagged).toBe(0);
    c.apply({ ...timelineSmall, cells: [flaggedA(), cellOf(B)] });
    expect(c.debugSnapshot().flagged).toBe(1);
    c.setHalos({ from: FROM });
    expect(c.debugSnapshot()).toMatchObject({ flagged: 1, marks: 1 });
    c.setHalos(null);
    expect(c.debugSnapshot()).toMatchObject({ flagged: 1, marks: 0 });
  });
});

describe('TimelineController city', () => {
  const FROM = DAYS.start;
  interface Marker {
    row: number;
    lngLat: [number, number];
    days: [number, number, number];
    homes: number;
    flags?: number;
  }
  function cityDelta(rows: number, ms: Marker[], from?: number): CityDelta {
    return {
      rows,
      ...(from === undefined ? {} : { from }),
      row: Int32Array.from(ms.map((m) => m.row)),
      lngLat: Float32Array.from(ms.flatMap((m) => m.lngLat)),
      days: Float32Array.from(ms.flatMap((m) => m.days)),
      homes: Uint16Array.from(ms.map((m) => m.homes)),
      existing: new Uint16Array(ms.length),
      flags: Uint8Array.from(ms.map((m) => m.flags ?? 0))
    };
  }
  /** The fake map's view: ±0.02° around the Mission, as clip space with w = 1. */
  const MISSION: [number, number] = [-122.4194, 37.7599];
  function viewAt(zoom: number): DebugView {
    return {
      zoom,
      centre: MISSION,
      centreM: 0,
      clip: (lng, lat) => [(lng - MISSION[0]) / 0.02, (lat - MISSION[1]) / 0.02, 1]
    };
  }
  // Two in the Mission (one flagged), one to the west (4.5 km), off the fake view and in reach.
  const MARKERS: Marker[] = [
    {
      row: 0,
      lngLat: MISSION,
      days: [DAYS.a.entitled, DAYS.a.construction, DAYS.a.complete],
      homes: 40
    },
    {
      row: 1,
      lngLat: [-122.419, 37.7601],
      days: [DAYS.b.entitled, NaN, NaN],
      homes: 12,
      flags: SLOT_FLAG.zoning
    },
    {
      row: 2,
      lngLat: [-122.47, 37.78],
      days: [DAYS.a.permitIssued, DAYS.a.construction, NaN],
      homes: 8
    }
  ];
  const CITY = cityDelta(3, MARKERS);

  it('stores the city from a revision 0 and replaces it on the next revision 0; a revision 0 without city clears it', () => {
    const c = controller();
    c.setHalos({ from: FROM });
    c.apply({ ...timelineSmall, city: CITY });
    expect(c.debugSnapshot()).toMatchObject({ cityMarkers: 3, cityFlagged: 1 });
    // The next revision 0 replaces the store whole, never merges.
    const one = cityDelta(1, [{ ...MARKERS[2], row: 0 }]);
    c.apply({ ...timelineSmall, city: one });
    expect(c.debugSnapshot()).toMatchObject({ cityMarkers: 1, cityFlagged: 0 });
    // A swap's revision 0 replaces it too.
    c.apply({ ...timelineSmall, swap: true, complete: true, city: CITY });
    drain(c);
    expect(c.debugSnapshot()).toMatchObject({ cityMarkers: 3, cityFlagged: 1 });
    // A revision 0 with no city (no feed) clears it.
    c.apply(timelineSmall);
    expect(c.debugSnapshot()).toMatchObject({ cityMarkers: 0, cityFlagged: 0 });
    expect(ids(deps)).not.toContain('timeline-city');
  });

  it('a later delta overwrites rows and drops those at or past rows', () => {
    const c = controller();
    c.setHalos({ from: FROM });
    c.apply({ ...timelineSmall, city: CITY });
    const later = cityDelta(2, [{ ...MARKERS[0], homes: 99 }]);
    c.apply(update(1, { city: later }));
    expect(c.debugSnapshot()).toMatchObject({ cityMarkers: 2, cityFlagged: 1 });
    // A revision gap carrying city changes nothing and asks for a resync.
    c.apply(update(3, { city: CITY }));
    expect(deps.resyncCount).toBe(1);
    expect(c.debugSnapshot().cityMarkers).toBe(2);
  });

  it('a later delta with from forgets the markers at or past it first', () => {
    const c = controller();
    c.setHalos({ from: FROM });
    c.apply({ ...timelineSmall, city: CITY });
    // Row 1 withdrawn by an edit; row 2 re-created with other days.
    const moved: Marker = { ...MARKERS[2], days: [DAYS.d.permitIssued, NaN, NaN] };
    const edit = cityDelta(3, [moved], 1);
    c.apply(update(1, { city: edit }));
    expect(c.debugSnapshot()).toMatchObject({ cityMarkers: 2, cityFlagged: 0 });
    // A delta with from and no rows forgets markers too.
    c.apply(update(2, { city: cityDelta(1, [], 1) }));
    expect(c.debugSnapshot().cityMarkers).toBe(1);
  });

  it('emits no timeline-city, with halos on and markers held', () => {
    const c = controller('label-1');
    c.apply({ ...timelineSmall, cells: [cellOf(B), cellOf(A)], city: CITY });
    c.setOverlayLayers([new SolidPolygonLayer({ id: 'brush', data: [] })]);
    c.setHalos({ from: FROM });
    expect(ids(deps)).toEqual(['timeline-bars', 'timeline-halos', 'brush']);
    expect(c.debugSnapshot().layerIds).not.toContain('timeline-city');
    expect(c.debugSnapshot().cityMarkers).toBeGreaterThan(0);
  });

  it('a city-only update stores the markers and emits nothing', () => {
    const c = controller();
    c.setHalos({ from: FROM });
    c.apply({ ...timelineSmall, city: CITY });
    drain(c);
    const emits = deps.layerHistory.length;
    const events = deps.events.length;
    const halos = deps.haloLayers.length;
    c.apply(update(1, { city: cityDelta(3, [{ ...MARKERS[1], homes: 30 }]) }));
    expect(deps.layerHistory.length).toBe(emits);
    expect(deps.events.length).toBe(events);
    expect(deps.haloLayers.length).toBe(halos);
    expect(deps.pendingFrames()).toBe(0);
    expect(c.debugSnapshot()).toMatchObject({ cityMarkers: 3, cityFlagged: 1 });
  });

  it('marksShown follows the gate: one diamond a square below zoom 14, every one from 14', () => {
    const c = controller();
    c.setHalos({ from: FROM });
    // Every slot of both cells under the policy.
    const flagAll = (cell: TimedPackedCell) => ({
      ...cell,
      slotFlags: new Uint8Array(cell.slotProjectIds.length).fill(SLOT_FLAG.zoning)
    });
    c.apply({ ...timelineSmall, cells: [flagAll(cellOf(A)), flagAll(cellOf(B))], city: CITY });
    const marks = halosOf(deps);
    for (const t of [DAYS.start, DAYS.a.construction, DAYS.horizon - 1]) {
      c.setTime(t);
      const standing = marks.filter((h) => evalHalo(h, t));
      const squares = new Set(standing.map((h) => cityGroup(h.anchor[0], h.anchor[1]))).size;
      deps.view = viewAt(13);
      expect(c.debugSnapshot()).toMatchObject({ marks: marks.length, marksShown: squares });
      deps.view = viewAt(14);
      expect(c.debugSnapshot().marksShown).toBe(standing.length);
    }
    // The fixture's marks share squares, so below 14 there are fewer diamonds than projects.
    c.setTime(DAYS.a.construction);
    deps.view = viewAt(13);
    const below = c.debugSnapshot().marksShown;
    deps.view = viewAt(14);
    expect(below).toBeGreaterThan(0);
    expect(below).toBeLessThan(c.debugSnapshot().marksShown);
  });

  it('rejects a malformed city delta before installing anything', () => {
    const c = controller();
    c.setHalos({ from: FROM });
    c.apply({ ...timelineSmall, city: CITY });
    const emits = deps.layerHistory.length;
    const bad = cityDelta(3, [MARKERS[1], MARKERS[0]]); // rows not ascending
    expect(() => c.apply(update(1, { cells: [cellOf(A)], city: bad }))).toThrow(RangeError);
    expect(() => c.apply({ ...timelineSmall, city: bad })).toThrow(RangeError);
    const short = { ...CITY, homes: new Uint16Array(1) };
    expect(() => c.apply(update(1, { city: short }))).toThrow(RangeError);
    expect(deps.layerHistory).toHaveLength(emits);
    expect(c.debugSnapshot()).toMatchObject({ revision: 0, cityMarkers: 3, installs: 2 });
    // The stream goes on from where it was.
    c.apply(update(1, { city: cityDelta(3, [MARKERS[0]]) }));
    expect(c.debugSnapshot().revision).toBe(1);
  });

  it('reports cityMarkers, cityFlagged and projects in the debug snapshot', () => {
    const c = controller();
    const projects = timelineSmall.cells.reduce((n, p) => n + new Set(p.partSlot).size, 0);
    expect(c.debugSnapshot()).toMatchObject({ cityMarkers: 0, cityFlagged: 0, projects: 0 });
    c.apply({ ...timelineSmall, city: CITY });
    expect(c.debugSnapshot()).toMatchObject({ cityMarkers: 3, cityFlagged: 1, projects });
    c.setHalos({ from: FROM });
    expect(c.debugSnapshot()).toMatchObject({ cityMarkers: 3, cityFlagged: 1, projects });
  });

  it('destroy drops the city', () => {
    const c = controller();
    c.setHalos({ from: FROM });
    c.apply({ ...timelineSmall, city: CITY });
    c.destroy();
    expect(c.debugSnapshot()).toMatchObject({ cityMarkers: 0, layerIds: [] });
  });
});

describe('TimelineController bar modes', () => {
  const barLayer = () => byId(deps, 'timeline-bars');
  const far = () => (barLayer().props as unknown as { far?: boolean }).far;
  /** A flat fake view around the fixture (w = 1 everywhere: the zoom at every anchor is `zoom`). */
  const CENTRE: [number, number] = [-122.4194, 37.7599];
  function viewAt(zoom: number, half = 0.02): DebugView {
    return {
      zoom,
      centre: CENTRE,
      centreM: 0,
      clip: (lng, lat) => [(lng - CENTRE[0]) / half, (lat - CENTRE[1]) / half, 1]
    };
  }

  it('a controller that never calls setBarMode builds the same bars as before', () => {
    const c = controller();
    c.apply(timelineSmall);
    const want = buildBars(
      [...timelineSmall.cells].sort((a, b) => (a.cellId < b.cellId ? -1 : 1)),
      timelineLookups
    );
    declutter(want);
    expect(barsOf(deps)).toEqual(want);
    expect(barsOf(deps).every((b) => b.minZoom >= 15)).toBe(true);
    expect(far()).toBe(false);
    expect(c.debugSnapshot().barMode).toBe('street');
  });

  it('setBarMode rebuilds the bars once with far and reports barMode; the same mode again does nothing', () => {
    const c = controller();
    c.apply(timelineSmall);
    const street = barLayer();
    const emits = deps.layerHistory.length;
    c.setBarMode('far');
    // The street layer stays up while the far declutter runs in slices, then swaps in once.
    expect(deps.layerHistory).toHaveLength(emits);
    expect(c.debugSnapshot().pending).toBeGreaterThan(0);
    drain(c);
    expect(deps.layerHistory).toHaveLength(emits + 1);
    expect(barLayer()).not.toBe(street);
    expect(far()).toBe(true);
    expect(barsOf(deps).every((b) => b.minZoom >= 12 && b.minZoom <= 18)).toBe(true);
    expect(barsOf(deps).some((b) => b.minZoom < 15)).toBe(true);
    expect(c.debugSnapshot().barMode).toBe('far');
    const farLayer = barLayer();
    c.setBarMode('far');
    expect(deps.layerHistory).toHaveLength(emits + 1);
    expect(barLayer()).toBe(farLayer);
    // Back to street: today's bars again, at once.
    c.setBarMode('street');
    expect(deps.layerHistory).toHaveLength(emits + 2);
    expect(far()).toBe(false);
    expect(barsOf(deps).every((b) => b.minZoom >= 15)).toBe(true);
  });

  it('setBarMode before the first apply is kept: the first bars are far, built once', () => {
    const c = controller();
    c.setBarMode('far');
    expect(deps.layerHistory).toHaveLength(0);
    c.apply(timelineSmall);
    expect(ids(deps)).not.toContain('timeline-bars');
    drain(c);
    expect(far()).toBe(true);
    expect(c.debugSnapshot().barMode).toBe('far');
    // Without lookups there are no bars; the mode is kept for when they come.
    const d = makeFakeTimelineDeps();
    const bare = new TimelineController(d, 'light');
    bare.setBarMode('far');
    bare.apply(timelineSmall);
    expect(d.lastLayers.map((l) => l.id)).not.toContain('timeline-bars');
    bare.setLookups(timelineLookups);
    drainWith(d, bare);
    expect(
      (d.lastLayers.find((l) => l.id === 'timeline-bars')!.props as unknown as { far: boolean }).far
    ).toBe(true);
  });

  it('far: setTime and camera reads build no bars and move no gate (no declutter per frame or pan)', () => {
    const c = controller();
    c.setBarMode('far');
    c.apply(timelineSmall);
    drain(c);
    const layer = barLayer();
    const gates = barsOf(deps).map((b) => b.minZoom);
    const emits = deps.layerHistory.length;
    for (let i = 0; i < 200; i++) {
      c.setTime(DAYS.start + i * 40);
      // A pan or zoom: the controller hears of the camera only through the debug snapshot.
      if (i % 20 === 0) {
        deps.view = viewAt(12 + (i % 7), 0.01 + i / 10_000);
        c.debugSnapshot();
      }
    }
    expect(deps.layerHistory).toHaveLength(emits);
    expect(barLayer()).toBe(layer);
    expect(barsOf(deps).map((b) => b.minZoom)).toEqual(gates);
  });

  it('a flagged slot wins its collision in far mode', () => {
    const c = controller();
    c.setBarMode('far');
    // (a)'s cell twice over at the same place: one flagged copy, one not, as two projects.
    const a = cellOf(A);
    const s = a.slotProjectIds.indexOf(SLOT.a.projectId);
    const mine = {
      ...a,
      cellId: 'mine',
      slotProjectIds: a.slotProjectIds.map((p) => `mine-${p}`),
      slotFlags: Uint8Array.from(a.slotProjectIds, (_, i) => (i === s ? SLOT_FLAG.zoning : 0))
    };
    c.apply(update(0, { cells: [a, mine] }));
    drain(c);
    const bars = barsOf(deps);
    const gate = (id: string) => bars.find((b) => b.projectId === id)!.minZoom;
    expect(bars.find((b) => b.projectId === `mine-${SLOT.a.projectId}`)!.policy).toBe(true);
    expect(gate(`mine-${SLOT.a.projectId}`)).toBeLessThan(gate(SLOT.a.projectId));
  });

  it('far: the declutter runs FAR_UNITS_PER_SLICE units a frame; the old layer stays until one swap', () => {
    const u = makeSyntheticTimeline(3, 2_000, 1500, false);
    const c = new TimelineController(deps, 'light');
    c.setLookups(SYNTHETIC_LOOKUPS);
    c.apply(u);
    drain(c);
    const street = barLayer();
    const units = new FarDeclutter(barsOf(deps)).units;
    expect(units).toBeGreaterThan(FAR_UNITS_PER_SLICE);
    const emits = deps.layerHistory.length;
    c.setBarMode('far');
    // One frame for the setup, then one per FAR_UNITS_PER_SLICE units; nothing emitted till the
    // last, and the street layer stays drawn.
    let frames = 0;
    while (c.debugSnapshot().pending > 0) {
      expect(barLayer()).toBe(street);
      expect(deps.layerHistory).toHaveLength(emits);
      deps.flushFrame();
      frames++;
    }
    expect(frames).toBe(1 + Math.ceil(units / FAR_UNITS_PER_SLICE));
    expect(deps.layerHistory).toHaveLength(emits + 1);
    expect(far()).toBe(true);
    expect(barsOf(deps).length).toBeGreaterThan(units / 2);
  });

  /** Far bars a fresh controller lays for `cells` at revision 0 (what the map should end on). */
  function farBarsFor(cells: TimedPackedCell[]): BarAttrs[] {
    const d = makeFakeTimelineDeps();
    const fresh = new TimelineController(d, 'light');
    fresh.setLookups(SYNTHETIC_LOOKUPS);
    fresh.setBarMode('far');
    fresh.apply(update(0, { cells }));
    drainWith(d, fresh);
    return (props(d.lastLayers.find((l) => l.id === 'timeline-bars')!).data as BarAttrs[]).slice();
  }
  /** Far bar layers swapped in after `from` emits (the one on the map then not counted). */
  const farLayers = (from: number) => {
    const barsIn = (ls: Layer[] | undefined) => ls?.find((l) => l.id === 'timeline-bars');
    const onMap = barsIn(deps.layerHistory[from - 1]);
    return new Set(
      deps.layerHistory
        .slice(from)
        .map(barsIn)
        .filter((l) => l && l !== onMap && (l.props as unknown as { far?: boolean }).far)
    );
  };

  it('far: an update mid-declutter lets the run swap in, then one more run drops what it withdrew', () => {
    const u = makeSyntheticTimeline(3, 2_000, 1500, false);
    const c = new TimelineController(deps, 'light');
    c.setLookups(SYNTHETIC_LOOKUPS);
    c.setBarMode('far');
    c.apply(u);
    deps.flushFrame(); // the declutter's setup; its steps are still to come
    expect(c.debugSnapshot().pending).toBeGreaterThan(0);
    // A later revision removes the first cell while the declutter is under way.
    const gone = u.cells[0];
    const before = deps.layerHistory.length;
    c.apply(update(1, { removedCells: [gone.cellId] }));
    drain(c);
    // The run in flight was newer than the map (no bars at all): it swapped in, then one more.
    expect(farLayers(before).size).toBe(2);
    expect(barsOf(deps).some((b) => gone.slotProjectIds.includes(b.projectId))).toBe(false);
    expect(barsOf(deps)).toEqual(farBarsFor(u.cells.slice(1)));
  });

  it('far: updates every few frames for longer than one run still swap bars in, and the last run reflects the last update', () => {
    const u = makeSyntheticTimeline(5, 6_000, 500, false);
    const c = new TimelineController(deps, 'light');
    c.setLookups(SYNTHETIC_LOOKUPS);
    c.setBarMode('far');
    c.apply(u);
    drain(c);
    const run =
      1 +
      Math.ceil(
        new FarDeclutter(buildBars(u.cells, SYNTHETIC_LOOKUPS)).units / FAR_UNITS_PER_SLICE
      );
    expect(run).toBeGreaterThan(3);
    // A fill: an update with cells every 2 frames for 4 run lengths (each one would restart a run
    // that was dropped on update, so none would ever swap in).
    const before = deps.layerHistory.length;
    const cells = new Map(u.cells.map((cell) => [cell.cellId, cell]));
    let rev = 0;
    let frame = 0;
    const emitsBySetTime: number[] = [];
    for (; frame < 4 * run; frame++) {
      if (frame % 2 === 0) {
        const cell = u.cells[(frame / 2) % u.cells.length];
        cells.set(cell.cellId, cell);
        c.apply(update(++rev, { cells: [cell] }));
      }
      const emits = deps.layerHistory.length;
      c.setTime(DAYS.start + frame);
      emitsBySetTime.push(deps.layerHistory.length - emits);
      deps.flushFrame();
    }
    expect(emitsBySetTime.every((n) => n === 0)).toBe(true); // setTime builds nothing
    // Bars progressed during the fill: at least one run swapped in while updates kept coming.
    expect(farLayers(before).size).toBeGreaterThanOrEqual(1);
    // The last update withdraws a cell; once the stream ends the last run reflects it.
    const gone = u.cells[3];
    cells.delete(gone.cellId);
    c.apply(update(rev + 1, { removedCells: [gone.cellId] }));
    drain(c);
    expect(barsOf(deps).some((b) => gone.slotProjectIds.includes(b.projectId))).toBe(false);
    expect(barsOf(deps)).toEqual(farBarsFor([...cells.values()]));
  });

  it('far: new lookups, a mode change or destroy mid-declutter drop the run; it never swaps in', () => {
    const u = makeSyntheticTimeline(3, 2_000, 1500, false);
    const start = (): TimelineController => {
      const c = new TimelineController(deps, 'light');
      c.setLookups(SYNTHETIC_LOOKUPS);
      c.setBarMode('far');
      c.apply(u);
      deps.flushFrame(); // the setup
      expect(c.debugSnapshot().pending).toBeGreaterThan(0);
      return c;
    };
    // New lookups: one run swaps in, the one started after them.
    let c = start();
    let before = deps.layerHistory.length;
    const later = { ...SYNTHETIC_LOOKUPS };
    c.setLookups(later);
    drain(c);
    expect(farLayers(before).size).toBe(1);
    expect(barsOf(deps)).toEqual(farBarsFor(u.cells));
    c.destroy();
    // Street mid-run: the street bars at once, and no far layer ever after.
    c = start();
    before = deps.layerHistory.length;
    c.setBarMode('street');
    drain(c);
    expect(farLayers(before).size).toBe(0);
    expect(far()).toBe(false);
    c.destroy();
    // destroy: nothing more is emitted.
    c = start();
    before = deps.layerHistory.length;
    c.destroy();
    for (let i = 0; i < 20; i++) deps.flushFrame();
    expect(deps.layerHistory).toHaveLength(before);
  });

  it('far: a revision 0 mid-declutter drops the run; the new bars swap in once', () => {
    const u = makeSyntheticTimeline(3, 2_000, 1500, false);
    const c = new TimelineController(deps, 'light');
    c.setLookups(SYNTHETIC_LOOKUPS);
    c.setBarMode('far');
    c.apply(u);
    deps.flushFrame();
    expect(c.debugSnapshot().pending).toBeGreaterThan(0);
    c.apply(timelineSmall);
    drain(c);
    const ids = new Set(barsOf(deps).map((b) => b.projectId));
    for (const s of Object.values(SLOT)) expect(ids.has(s.projectId)).toBe(true);
    expect(barsOf(deps).every((b) => !b.projectId.startsWith('syn-'))).toBe(true);
  });

  it('counts the bars shown on the clock day at the zoom at each anchor, in view', () => {
    const c = controller();
    c.apply(timelineSmall);
    const t = DAYS.a.construction;
    c.setTime(t);
    const inTime = barsOf(deps).filter((b) => b.from <= t && t < b.to).length;
    expect(inTime).toBeGreaterThan(0);
    // No map: every bar in time (as marksShown without a view).
    expect(c.debugSnapshot().barsShown).toBe(inTime);
    // A view that holds the whole fixture (its clip is flat: every anchor's zoom is 13).
    deps.view = viewAt(13, 1);
    expect(c.debugSnapshot().barsShown).toBe(0); // street: below 15
    c.setBarMode('far');
    drain(c);
    const shown = barsOf(deps).filter(
      (b) => evalBar(b, timelineLookups, t, 13, 'far').visible
    ).length;
    expect(shown).toBeGreaterThan(0);
    expect(c.debugSnapshot().barsShown).toBe(shown);
    // Every anchor 8 times deeper than the view's centre: zoom 10 there, below the ramp to 12.
    deps.view = {
      ...viewAt(13),
      clip: (lng, lat) => (lng === CENTRE[0] && lat === CENTRE[1] ? [0, 0, 1] : [0, 0, 8])
    };
    expect(c.debugSnapshot().barsShown).toBe(0);
    // The anchor's zoom is read at its raised anchor (anchor[2], roof plus 2 m), as the shader's.
    const byAlt = (raised: number, ground: number): DebugView => ({
      ...viewAt(13, 1),
      clip: (lng, lat, alt = 0) => [
        (lng - CENTRE[0]) / 1,
        (lat - CENTRE[1]) / 1,
        lng === CENTRE[0] && lat === CENTRE[1] ? 1 : alt > 0 ? raised : ground
      ]
    });
    expect(barsOf(deps).every((b) => b.anchor[2] > 0)).toBe(true);
    deps.view = byAlt(1, 8);
    expect(c.debugSnapshot().barsShown).toBe(shown);
    deps.view = byAlt(8, 1);
    expect(c.debugSnapshot().barsShown).toBe(0);
    // A view that holds none of the fixture.
    deps.view = { ...viewAt(13), clip: () => [5, 5, 1] };
    expect(c.debugSnapshot().barsShown).toBe(0);
  });
});

function drainWith(d: FakeTimelineDeps, c: TimelineController): void {
  for (let i = 0; i < 1000 && c.debugSnapshot().pending > 0; i++) d.flushFrame();
  expect(c.debugSnapshot().pending).toBe(0);
}

describe('TimelineController pulse', () => {
  /** The clock the mesh layer's sim draw reads (SimBuildings shares the controller's). */
  const clockOf = (f: FakeTimelineDeps): TimelineClock => f.sim.clock;
  const CENTRE: [number, number] = [-122.42, 37.77];

  it('pulseBuilt repaints each frame until the pulse ends, then clears it', () => {
    const c = controller();
    c.apply(timelineSmall);
    drainWith(deps, c);
    const emits = deps.layerHistory.length;
    deps.nowMs = 100;
    c.pulseBuilt({ centre: CENTRE, durationMs: 1000 });
    expect(clockOf(deps).pulse).toEqual({
      centre: CENTRE,
      startMs: 100,
      durationMs: 1000,
      nowMs: 100
    });
    const before = deps.repaintCount;
    deps.nowMs = 600;
    deps.flushFrame();
    expect(deps.repaintCount).toBeGreaterThan(before);
    expect(clockOf(deps).pulse?.nowMs).toBe(600);
    const mid = deps.repaintCount;
    deps.nowMs = 1000;
    deps.flushFrame();
    expect(deps.repaintCount).toBeGreaterThan(mid);
    deps.nowMs = 1200;
    deps.flushFrame();
    expect(clockOf(deps).pulse).toBeNull();
    // One last repaint draws the map at rest; then no frame is asked for.
    const end = deps.repaintCount;
    expect(deps.pendingFrames()).toBe(0);
    deps.flushFrame();
    expect(deps.repaintCount).toBe(end);
    // A uniform pulse: no layer was rebuilt or re-emitted.
    expect(deps.layerHistory).toHaveLength(emits);
  });

  it('a second pulse restarts it; destroy stops it', () => {
    const c = controller();
    c.apply(timelineSmall);
    drainWith(deps, c);
    const clock = clockOf(deps);
    c.pulseBuilt({ centre: CENTRE, durationMs: 1000 });
    deps.nowMs = 800;
    deps.flushFrame();
    c.pulseBuilt({ centre: [-122.4, 37.79], durationMs: 1000 });
    expect(clock.pulse).toMatchObject({ centre: [-122.4, 37.79], startMs: 800 });
    deps.nowMs = 1500;
    deps.flushFrame();
    expect(clock.pulse?.nowMs).toBe(1500);
    expect(deps.pendingFrames()).toBe(1);
    c.destroy();
    expect(clock.pulse).toBeNull();
    expect(deps.pendingFrames()).toBe(0);
    const repaints = deps.repaintCount;
    c.pulseBuilt({ centre: CENTRE, durationMs: 1000 });
    expect(clock.pulse).toBeNull();
    expect(deps.repaintCount).toBe(repaints);
  });

  it('throws a RangeError on a non-finite centre or a duration that is not positive', () => {
    const c = controller();
    expect(() => c.pulseBuilt({ centre: [NaN, 37.77], durationMs: 1000 })).toThrow(RangeError);
    expect(() => c.pulseBuilt({ centre: CENTRE, durationMs: 0 })).toThrow(RangeError);
    expect(deps.repaintCount).toBe(0);
  });
});

describe('TimelineController lot looks', () => {
  const CENTRE: [number, number] = [-122.42, 37.77];
  const ring = (dxM: number) => squareLot(CENTRE, 10, dxM);
  const looks = () =>
    lotLooksOf([
      { kind: LOT_LOOK.before, ring: ring(0), from: 0, to: 100, projectId: 'p0', parcelId: 'L0' },
      {
        kind: LOT_LOOK.cleared,
        ring: ring(30),
        from: 100,
        to: 200,
        projectId: 'p1',
        parcelId: 'L1'
      },
      {
        kind: LOT_LOOK.mark,
        ring: ring(30),
        from: 100,
        to: 200,
        markOf: LOT_LOOK.cleared,
        projectId: 'p1',
        parcelId: 'L1'
      }
    ]);
  const lots = (f: FakeTimelineDeps) => f.lastLayers.find((l) => l.id === 'timeline-lots');
  const viewAt = (zoom: number): DebugView => ({
    zoom,
    centre: CENTRE,
    centreM: 0,
    clip: (lng, lat) => [(lng - CENTRE[0]) / 0.02, (lat - CENTRE[1]) / 0.02, 1]
  });

  it('with no lot looks sent adds no layer and counts none', () => {
    const c = controller();
    c.apply(timelineSmall);
    drain(c);
    expect(ids(deps).some((id) => id.startsWith('timeline-lots'))).toBe(false);
    expect(c.debugSnapshot().looks).toBe(0);
    expect(c.debugSnapshot().looksShown).toBe(0);
    expect(c.lotLookup('timeline-lots', 0)).toBeNull();
  });

  it('draws timeline-lots first, before the bars and halos', () => {
    const c = controller();
    c.setHalos({ from: 0 });
    c.apply(timelineSmall);
    drain(c);
    c.setLotLooks(looks());
    const order = ids(deps);
    const at = order.indexOf('timeline-lots');
    expect(at).toBe(0);
    expect(order.slice(at + 1, at + 3)).toEqual(['timeline-bars', 'timeline-halos']);
    c.setLotLooks(null);
    expect(ids(deps)).not.toContain('timeline-lots');
  });

  it('setLotLooks hands the looks to SimBuildings and builds the deck layer', () => {
    const handed = vi.spyOn(deps.sim, 'setLotLooks');
    const c = controller();
    c.apply(timelineSmall);
    drain(c);
    const l = looks();
    c.setLotLooks(l);
    expect(handed).toHaveBeenLastCalledWith(l);
    expect(lots(deps)).toBeDefined();
    c.setLotLooks(null);
    expect(handed).toHaveBeenLastCalledWith(null);
    expect(lots(deps)).toBeUndefined();
  });

  it('looks sent before SimBuildings exists reach it once it does', () => {
    deps.detached = true;
    const handed = vi.spyOn(deps.sim, 'setLotLooks');
    const c = controller();
    const l = looks();
    c.setLotLooks(l);
    expect(handed).not.toHaveBeenCalled();
    deps.detached = false;
    c.apply(timelineSmall);
    expect(handed).toHaveBeenLastCalledWith(l);
  });

  it('kept before the first apply and drawn with it, with the label beforeId', () => {
    const c = controller('label-1');
    c.setLotLooks(looks());
    expect(deps.layerHistory).toHaveLength(0);
    c.apply(timelineSmall);
    expect(props(lots(deps)!).beforeId).toBe('label-1');
  });

  it('setTime sets no prop; the theme rebuilds the layer over the same geometry', () => {
    const c = controller();
    c.apply(timelineSmall);
    drain(c);
    c.setLotLooks(looks());
    const first = lots(deps)!;
    const emits = deps.layerHistory.length;
    c.setTime(150);
    c.setTime(50);
    expect(deps.layerHistory).toHaveLength(emits);
    expect(lots(deps)).toBe(first);
    c.setTheme('dark');
    const dark = lots(deps)!;
    expect(dark).not.toBe(first);
    const p = (l: Layer) => l.props as unknown as { geometry: unknown; theme: string };
    expect(p(dark).geometry).toBe(p(first).geometry);
    expect(p(dark).theme).toBe('dark');
  });

  it('a pick on timeline-lots names the record’s project and lot', () => {
    const c = controller();
    c.apply(timelineSmall);
    c.setLotLooks(looks());
    expect(c.lotLookup('timeline-lots', 1)).toEqual({ projectId: 'p1', parcelId: 'L1' });
    expect(c.lotLookup('timeline-lots', 3)).toBeNull();
    expect(c.lotLookup('timeline-lots', -1)).toBeNull();
    expect(c.lotLookup('timeline-bars', 0)).toBeNull();
    // Record 2 is a mark: it wins a press over a surveyed building; the flat looks give way.
    expect([0, 1, 2].map((i) => c.lotWinsOverBuildings(i))).toEqual([false, false, true]);
    const ring = squareLot([-122.42, 37.77], 10);
    c.setLotLooks(
      lotLooksOf([
        { kind: LOT_LOOK.tag, ring, topM: 10, homes: 4 },
        { kind: LOT_LOOK.stalledFloors, ring, topM: 4.5 + 2 * 3.1, floors: 3 },
        { kind: LOT_LOOK.unbuilt, ring, baseM: 10.7, topM: 30 },
        { kind: LOT_LOOK.slab, ring }
      ])
    );
    expect([0, 1, 2, 3].map((i) => c.lotWinsOverBuildings(i))).toEqual([true, true, true, false]);
    expect(c.lotWinsOverBuildings(4)).toBe(false);
  });

  it('rejects malformed looks with a RangeError and keeps what it had', () => {
    const c = controller();
    c.apply(timelineSmall);
    c.setLotLooks(looks());
    const before = lots(deps);
    const bad = { ...looks(), to: new Float32Array(1) };
    expect(() => c.setLotLooks(bad)).toThrow(RangeError);
    expect(lots(deps)).toBe(before);
    expect(c.debugSnapshot().looks).toBe(3);
  });

  describe('on the ground', () => {
    const files = { terrain: 't', ground: 'g' };
    const grid = hillGrid((_, n) => 90 + n / 4, { at: CENTRE });
    const geometryOf = (f: FakeTimelineDeps) =>
      (lots(f)!.props as unknown as { geometry: LookGeometry }).geometry;
    const lowest = (g: LookGeometry) =>
      Math.min(...g.outlines.positions.filter((_, i) => i % 3 === 2));
    const setup = () => {
      const ground = createMapGround(files);
      deps = makeFakeTimelineDeps(ground);
      const c = controller();
      c.apply(timelineSmall);
      return { ground, c };
    };

    it('draws the looks once the ground is in, built once', () => {
      const { ground, c } = setup();
      c.setLotLooks(looks());
      expect(lots(deps)).toBeUndefined();
      expect(c.debugSnapshot()).toMatchObject({ looks: 3, looksShown: 0 });
      expect(c.pending).toBeGreaterThan(0);
      ground.arrive(grid);
      // not in the call that brings the ground: its frame is full
      expect(lots(deps)).toBeUndefined();
      deps.flushFrame();
      const first = lots(deps)!;
      expect(lowest(geometryOf(deps))).toBeGreaterThan(80);
      expect((first.props as unknown as { view: unknown }).view).toBe(ground.view);
      deps.flushFrame();
      deps.flushFrame();
      expect(lots(deps)).toBe(first);
    });

    it('with the ground in, builds them in the next frame; without files, flat at once', () => {
      const { ground, c } = setup();
      ground.arrive(grid);
      c.setLotLooks(looks());
      // the file's first cells stand in the call that brings its looks
      expect(lots(deps)).toBeUndefined();
      expect(c.pending).toBeGreaterThan(0);
      deps.flushFrame();
      expect(lowest(geometryOf(deps))).toBeGreaterThan(80);
      // looks taken away before their frame are never built
      c.setLotLooks(looks());
      c.setLotLooks(null);
      deps.flushFrame();
      expect(lots(deps)).toBeUndefined();
      deps = makeFakeTimelineDeps();
      const flat = controller();
      flat.apply(timelineSmall);
      flat.setLotLooks(looks());
      expect(lowest(geometryOf(deps))).toBe(LOOK_FLAT_Z);
    });

    it('finds a look behind the ground at a pixel by its ring’s radius, never a mark or tag', () => {
      const { ground, c } = setup();
      ground.arrive(grid);
      // rings 20 m a side, 14.14 m to a corner; the eye is south, a point's distance its northing
      const ring = squareLot(CENTRE, 20, -10, 90);
      const kinds = [
        LOT_LOOK.before,
        LOT_LOOK.demolition,
        LOT_LOOK.slab,
        LOT_LOOK.stalledFloors,
        LOT_LOOK.unbuilt,
        LOT_LOOK.mark,
        LOT_LOOK.tag
      ];
      c.setLotLooks(
        lotLooksOf(
          kinds.map((kind) => ({
            kind,
            ring,
            homes: 4,
            floors: 2,
            topM: floorsTopM(2)
          }))
        )
      );
      const heights: number[] = [];
      const eyeM = ([, lat, heightM]: [number, number, number]) => {
        heights.push(heightM);
        return 1000 + (lat - CENTRE[1]) * M_PER_DEG_LAT;
      };
      /** Which records are behind ground that many metres north. */
      const behind = (northM: number) => {
        const lngLat: [number, number] = [CENTRE[0], CENTRE[1] + northM / M_PER_DEG_LAT];
        const at = { lngLat, groundM: 7 };
        return kinds.map((_, i) => c.lookBehind(i, at, eyeM));
      };
      // not before the looks are built
      expect(behind(0)).toEqual(kinds.map(() => false));
      deps.flushFrame();
      expect(behind(87)).toEqual(kinds.map(() => false));
      heights.length = 0;
      expect(behind(84)).toEqual([true, true, true, true, true, false, false]);
      // the ground at the gate point, the lot's middle 100 m up the slope, and at the pixel
      const [gateM, pixelM] = [...new Set(heights)].sort((a, b) => b - a);
      expect(gateM).toBeCloseTo(90 + 100 / 4, 0);
      expect(pixelM).toBe(7);
      expect(c.lookBehind(99, { lngLat: CENTRE, groundM: 0 }, eyeM)).toBe(false);
    });

    it('gives the looks a frame with no step in it', () => {
      const ground = createMapGround(files);
      ground.arrive(grid);
      deps = makeFakeTimelineDeps(ground);
      deps.handOverBytesPerStep = 4.5 * handOverBytes(manyCells(1)[0]);
      const c = controller();
      c.setLotLooks(looks());
      c.apply(update(0, { cells: manyCells(9) }));
      expect(c.debugSnapshot().cells).toBe(4);
      deps.flushFrame();
      expect(lots(deps)).toBeDefined();
      expect(c.debugSnapshot().cells).toBe(4);
      deps.flushFrame();
      expect(c.debugSnapshot().cells).toBe(8);
      deps.flushFrame();
      expect(c.debugSnapshot().cells).toBe(9);
      expect(deps.pendingFrames()).toBe(0);
    });

    it('draws no deck looks for a set that cannot stand, warns once, and goes on', () => {
      const ground = createMapGround(files);
      ground.arrive(grid);
      deps = makeFakeTimelineDeps(ground);
      deps.handOverBytesPerStep = 4.5 * handOverBytes(manyCells(1)[0]);
      const c = controller();
      const bad = () => {
        const l = lotLooksOf([
          {
            kind: LOT_LOOK.stalledFloors,
            ring: squareLot(CENTRE, 10),
            topM: floorsTopM(2),
            floors: 2
          }
        ]);
        l.positions[0] = NaN;
        return l;
      };
      const said = () =>
        warn.mock.calls.filter((c: unknown[]) => String(c[0]).includes('lot looks')).length;
      c.setLotLooks(bad());
      const before = said(); // SimBuildings' own
      c.apply(update(0, { cells: manyCells(9) }));
      expect(() => deps.flushFrame()).not.toThrow();
      expect(lots(deps)).toBeUndefined();
      expect(said()).toBe(before + 1);
      for (let i = 0; i < 2; i++) deps.flushFrame();
      expect(c.debugSnapshot()).toMatchObject({ cells: 9, looksShown: 0, pending: 0 });
      expect(deps.pendingFrames()).toBe(0);
      c.setLotLooks(bad());
      deps.flushFrame();
      expect(said()).toBe(before + 1);
      // the next set is drawn
      c.setLotLooks(looks());
      deps.flushFrame();
      expect(lots(deps)).toBeDefined();
    });

    it('draws them flat when the ground fails, before it came or after', () => {
      const { ground, c } = setup();
      c.setLotLooks(looks());
      ground.fail('ground: HTTP 404');
      deps.flushFrame();
      expect(lowest(geometryOf(deps))).toBe(LOOK_FLAT_Z);
      const later = setup();
      later.ground.arrive(grid);
      later.c.setLotLooks(looks());
      later.ground.fail('terrain failed');
      deps.flushFrame();
      expect(lowest(geometryOf(deps))).toBe(LOOK_FLAT_Z);
    });

    it('draws nothing for looks cleared, or a controller stopped, while it waits', () => {
      const { ground, c } = setup();
      c.setLotLooks(looks());
      c.setLotLooks(null);
      ground.arrive(grid);
      deps.flushFrame();
      expect(lots(deps)).toBeUndefined();
      const stopped = setup();
      stopped.c.setLotLooks(looks());
      stopped.c.destroy();
      const emits = deps.layerHistory.length;
      stopped.ground.arrive(grid);
      expect(deps.pendingFrames()).toBe(0);
      expect(deps.layerHistory).toHaveLength(emits);
    });
  });

  it('counts the looks shown on the clock day at the zoom at each anchor', () => {
    const c = controller();
    c.apply(timelineSmall);
    c.setLotLooks(looks());
    c.setTime(50);
    // No map: zoom Infinity, so flat looks in time and no marks.
    expect(c.debugSnapshot().looks).toBe(3);
    expect(c.debugSnapshot().looksShown).toBe(1);
    c.setTime(150);
    expect(c.debugSnapshot().looksShown).toBe(1); // the cleared lot, not its mark
    deps.view = viewAt(15);
    expect(c.debugSnapshot().looksShown).toBe(1); // its mark, not the lot
    deps.view = viewAt(16);
    expect(c.debugSnapshot().looksShown).toBe(1);
    deps.view = { ...viewAt(15), clip: () => [5, 5, 1] }; // nothing in view
    expect(c.debugSnapshot().looksShown).toBe(0);
    c.setTime(250);
    deps.view = viewAt(15);
    expect(c.debugSnapshot().looksShown).toBe(0);
  });
  it("counts a shared lot's building mark at every zoom", () => {
    const c = controller();
    c.apply(timelineSmall);
    c.setLotLooks(
      lotLooksOf([
        { kind: LOT_LOOK.mark, ring: ring(0), from: 0, to: 100, markOf: SHARED_BUILDING_MARK }
      ])
    );
    c.setTime(50);
    expect(c.debugSnapshot().looksShown).toBe(1);
    deps.view = viewAt(15);
    expect(c.debugSnapshot().looksShown).toBe(1);
    deps.view = viewAt(18);
    expect(c.debugSnapshot().looksShown).toBe(1);
  });
});

describe('TimelineController bars and halos on the ground', () => {
  const files = { terrain: 't', ground: 'g' };
  /** The fixture's bbox centre. */
  const CENTRE: [number, number] = [-122.4194, 37.7599];
  /** Rises north over the fixture. */
  const grid = hillGrid((_, n) => 120 + n / 50, { at: CENTRE, spanM: 3000 });
  const FROM = DAYS.start - 10_000;
  const flagged: TimelineUpdate = {
    ...timelineSmall,
    cells: timelineSmall.cells.map((cell) => ({
      ...cell,
      slotFlags: new Uint8Array(cell.slotProjectIds.length).fill(SLOT_FLAG.zoning)
    }))
  };
  const looks = () => lotLooksOf([{ kind: LOT_LOOK.before, ring: squareLot(CENTRE, 10) }]);
  /** A controller on its own ground, halos on, before or after the ground is in. */
  const setup = (ready = false) => {
    const ground = createMapGround(files);
    if (ready) ground.arrive(grid);
    deps = makeFakeTimelineDeps(ground);
    const c = controller();
    c.setHalos({ from: FROM });
    return { ground, c };
  };
  /** Frames until none is asked for (the fake worker answers no looks, so `drain` would not end). */
  const settleFrames = () => {
    for (let i = 0; i < 100 && (i < 3 || deps.pendingFrames() > 0); i++) deps.flushFrame();
    expect(deps.pendingFrames()).toBe(0);
  };
  /** Each layer emitted under an id, once. */
  const built = (id: string) => new Set(deps.layerHistory.flat().filter((l) => l.id === id)).size;
  const bySlot = (cells: readonly TimedPackedCell[]) => {
    const l = timelineLookups;
    const stands = (cell: TimedPackedCell) => deps.sim.standsOf(cell);
    return { bars: declutter(buildBars(cells, l, stands)), halos: buildHalos(cells, FROM, stands) };
  };

  it('rebuilds bars, halos and looks once when the ground arrives', () => {
    const { ground, c } = setup();
    c.apply(flagged);
    c.setLotLooks(looks());
    deps.flushFrame();
    // as the buildings, they wait for it
    expect(ids(deps)).toEqual([]);
    expect(c.debugSnapshot()).toMatchObject({ bars: 0, marks: 0 });
    expect(c.pending).toBeGreaterThan(0);
    ground.arrive(grid);
    expect(ids(deps)).toEqual([]); // not in the call that brings the ground
    settleFrames();
    expect(ids(deps)).toEqual(['timeline-lots', 'timeline-bars', 'timeline-halos']);
    for (const id of ids(deps)) expect(built(id), id).toBe(1);
    const want = bySlot(flagged.cells);
    expect(barsOf(deps)).toEqual(want.bars);
    expect(halosOf(deps)).toEqual(want.halos);
    // the ground is far above the sea here: nothing is left at a height of its own
    expect(Math.min(...barsOf(deps).map((b) => b.anchor[2]))).toBeGreaterThan(50);
    expect(Math.min(...halosOf(deps).map((h) => h.anchor[2]))).toBeGreaterThan(50);
  });

  it('reads no more ground in a frame than a share, and builds bars after the last', () => {
    const { ground, c } = setup();
    const { cells } = makeSyntheticTimeline(
      3,
      Math.round(STAND_PARTS_PER_STEP * 1.2),
      Math.round(STAND_PARTS_PER_STEP / 10),
      false
    );
    c.apply(update(0, { cells }));
    for (let i = 0; c.debugSnapshot().cells < cells.length && i < 100; i++) deps.flushFrame();
    const reads = vi.spyOn(codec, 'groundUnder');
    ground.arrive(grid);
    expect(reads).not.toHaveBeenCalled();
    const frames: number[] = [];
    while (c.pending > 0 && frames.length < 100) {
      reads.mockClear();
      deps.flushFrame();
      frames.push(reads.mock.calls.length);
      if (deps.posted.length < cells.length) expect(built('timeline-bars')).toBe(0);
    }
    const parts = cells.reduce((n, cell) => n + cell.partCount, 0);
    expect(Math.max(...frames)).toBeLessThanOrEqual(STAND_PARTS_PER_STEP);
    expect(frames.reduce((a, b) => a + b, 0)).toBe(parts);
    expect(built('timeline-bars')).toBe(1);
    expect(built('timeline-halos')).toBe(1);
    // nor again: the same shapes in new cells, new lookups, a mode and back
    reads.mockClear();
    const again = cells.map((x) => ({ ...x }));
    c.apply(update(1, { cells: again }));
    c.setLookups({ ...timelineLookups });
    c.setBarMode('off');
    c.setBarMode('street');
    drain(c);
    expect(reads).not.toHaveBeenCalled();
  });

  it('with the ground in, stands them in the call that brings the last cells', () => {
    const { c } = setup(true);
    c.apply(flagged);
    expect(barsOf(deps)).toEqual(bySlot(flagged.cells).bars);
    expect(halosOf(deps)).toEqual(bySlot(flagged.cells).halos);
  });

  it('draws the flat map’s bars and halos when the ground fails, before it came or after', () => {
    deps = makeFakeTimelineDeps();
    const flat = controller();
    flat.setHalos({ from: FROM });
    flat.apply(flagged);
    const want = { bars: barsOf(deps), halos: halosOf(deps) };
    expect(want.halos.every((h) => h.anchor[2] === 0)).toBe(true);
    for (const arrives of [false, true])
      for (const mode of ['street', 'far'] as const) {
        const { ground, c } = setup();
        c.apply(flagged);
        if (arrives) ground.arrive(grid);
        if (arrives) drain(c);
        // far: a declutter in flight on the ground is dropped with it
        c.setBarMode(mode);
        ground.fail('terrain failed');
        drain(c);
        const bars =
          mode === 'street'
            ? want.bars
            : declutter(buildBars(flagged.cells, timelineLookups), 'far');
        expect(barsOf(deps), `${mode} ${arrives}`).toEqual(bars);
        expect(halosOf(deps), `${mode} ${arrives}`).toEqual(want.halos);
      }
  });

  it('draws no bar or halo of a cell that cannot stand, and goes on', () => {
    const { c } = setup(true);
    const bad = structuredClone(flagged.cells[0]);
    bad.positions[0] = NaN;
    expect(() => c.apply({ ...flagged, cells: [bad, flagged.cells[1]] })).not.toThrow();
    expect(barsOf(deps)).toEqual(bySlot([flagged.cells[1]]).bars);
    expect(halosOf(deps)).toEqual(bySlot([flagged.cells[1]]).halos);
  });

  it('draws nothing for a controller stopped while it waits', () => {
    const { ground, c } = setup();
    c.apply(flagged);
    c.destroy();
    const emits = deps.layerHistory.length;
    ground.arrive(grid);
    for (let i = 0; i < 5; i++) deps.flushFrame();
    expect(deps.layerHistory).toHaveLength(emits);
  });

  it('gives both layers the ground’s view, which the counts read too', () => {
    const { ground, c } = setup(true);
    c.apply(flagged);
    for (const id of ids(deps))
      expect((byId(deps, id).props as unknown as { view: unknown }).view, id).toBe(ground.view);
    c.setTime(DAYS.a.construction);
    const at = (zoom: number): DebugView => ({
      zoom,
      centre: CENTRE,
      centreM: 0,
      clip: () => [0, 0, 1]
    });
    deps.view = at(15);
    const steady = c.debugSnapshot();
    expect(steady.barsShown).toBeGreaterThan(0);
    // the most a drag's drift is held
    deps.view = at(14.4);
    expect(c.debugSnapshot().barsShown).toBe(0);
    ground.view.gateShift = 0.6;
    expect(c.debugSnapshot().barsShown).toBe(steady.barsShown);
    deps.view = at(14);
    ground.view.gateShift = 0;
    const marks = c.debugSnapshot().marksShown;
    deps.view = at(13.9);
    expect(c.debugSnapshot().marksShown).toBeLessThan(marks);
    ground.view.gateShift = 0.1;
    expect(c.debugSnapshot().marksShown).toBe(marks);
    // far reads the zoom at each bar's own distance, which does not drift
    c.setBarMode('far');
    drain(c);
    deps.view = at(11.4);
    ground.view.gateShift = 0.6;
    expect(c.debugSnapshot().barsShown).toBe(0);
  });

  it('counts bars in view from the raised camera', () => {
    const level = hillGrid(() => 200, { at: CENTRE, spanM: 3000 });
    const ground = createMapGround(files);
    ground.arrive(level);
    deps = makeFakeTimelineDeps(ground);
    const c = controller();
    c.apply(timelineSmall);
    c.setBarMode('far');
    drain(c);
    c.setTime(DAYS.a.construction);
    c.setLotLooks(looks());
    settleFrames();
    const [bar] = barsOf(deps).filter(
      (b) => evalBar(b, timelineLookups, DAYS.a.construction, 17, 'far').visible
    );
    // a close look at one bar: 200 m of height is out of the view
    const view = (centreM: number) =>
      debugViewOf(
        {
          getCanvas: () => ({ clientWidth: 400, clientHeight: 300 }),
          getCenter: () => ({ lng: bar.anchor[0], lat: bar.anchor[1] }),
          getZoom: () => 17,
          getPitch: () => 60,
          getBearing: () => 0,
          getCenterElevation: () => centreM
        },
        WebMercatorViewport
      );
    deps.view = view(200);
    const raised = c.debugSnapshot().barsShown;
    expect(raised).toBeGreaterThan(0);
    // the centre is where the camera looks, one zoom unit from it
    const [x, y, w] = view(200).clip(bar.anchor[0], bar.anchor[1], 200);
    expect([x / w, y / w].map((v) => Math.abs(v) < 1e-6)).toEqual([true, true]);
    expect(view(200).centreM).toBe(200);
    deps.view = view(0);
    expect(c.debugSnapshot().barsShown).toBe(0);
    // what a flat map at sea level counts: the same bars, 200 m lower
    deps = makeFakeTimelineDeps();
    const flat = controller();
    flat.apply(timelineSmall);
    flat.setBarMode('far');
    drain(flat);
    flat.setTime(DAYS.a.construction);
    deps.view = view(0);
    expect(flat.debugSnapshot().barsShown).toBe(raised);
  });

  it('counts the looks at the ground under their gate points', () => {
    const ground = createMapGround(files);
    ground.arrive(hillGrid(() => 200, { at: CENTRE, spanM: 3000 }));
    deps = makeFakeTimelineDeps(ground);
    const c = controller();
    c.apply(timelineSmall);
    c.setLotLooks(lotLooksOf([{ kind: LOT_LOOK.before, ring: squareLot(CENTRE, 10), to: 10 }]));
    settleFrames();
    c.setTime(5);
    const heights: (number | undefined)[] = [];
    deps.view = {
      zoom: 17,
      centre: CENTRE,
      centreM: 200,
      clip: (_lng, _lat, alt) => {
        heights.push(alt);
        return [0, 0, 1];
      }
    };
    expect(c.debugSnapshot().looksShown).toBe(1);
    expect(heights.slice(-2)).toEqual([200, 200]); // the centre, then the look
  });
});
