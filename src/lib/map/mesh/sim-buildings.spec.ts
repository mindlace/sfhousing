import { afterEach, describe, expect, it, vi } from 'vitest';
import * as codec from '$lib/data/ground-codec';
import type { ParcelRecord } from '$lib/data/parcel';
import type { GeneratedBuilding } from '$lib/generator';
import { OPEN_DAY } from '$lib/timelapse/time';
import { STAGE_ORDER } from '$lib/timelapse/types';
import genJson from '../fixtures/generated-small.json';
import parcelsJson from '../fixtures/parcels-small.json';
import { timelineSmall, SLOT } from '../fixtures/timeline-small';
import { timelineLookups } from '../fixtures/timeline-lookups';
import { createMapGround, type MapGround, type MapGroundOwner } from '../ground/map-ground';
import { standOfModel, standsOf } from '../ground/stand';
import { concatPacks, packCell } from '../pack';
import { hillGrid } from '../test/hill-grid';
import { lotLooksOf, squareLot } from '../test/lot-looks';
import { makeSyntheticTimeline } from '../test/synthetic-timeline';
import { typicalDays } from '../timelapse/encode';
import { lookStands } from '../timelapse/lot-looks';
import { MARK_ZOOM, ZOOM_UNBOUNDED } from '../timelapse/look-state';
import { evalPart } from '../timelapse/state';
import {
  floorsTopM,
  LOT_LOOK,
  TYPOLOGY_ORDER,
  type PackedCell,
  type TimedPackedCell
} from '../types';
import type { ModelId } from './lot-control';
import { LotDays } from './lot-days';
import { INSTANCE_BYTES, ModelRegistry, placeInstance } from './models';
import { NO_RISE, ProjectRowStore, revisionsOf, ROW_FLAG, rowPartAttrs } from './project-rows';
import { LotRegistry } from './registry';
import { meshLooks, meshSimCell } from './sim-build';
import { RISE_MS } from '../generated-controller';
import {
  MODEL_BUILD_BIT,
  MODEL_ROW_BIT,
  shapeKeys,
  SimBuildings,
  STAND_PARTS_PER_STEP,
  type SimPort
} from './sim-buildings';
import { syntheticModel } from './test/synthetic-model';
import {
  MAPLIBRE_EXTENT,
  STATE_W,
  type LooksInput,
  type SimCellInput,
  type ToWorker
} from './types';

const NS = STAGE_ORDER.length;

const cellA = (): TimedPackedCell => structuredClone(timelineSmall.cells[0]);
const cellB = (): TimedPackedCell => structuredClone(timelineSmall.cells[1]);

class FakePort implements SimPort {
  posts: { m: ToWorker; transfer: Transferable[] }[] = [];
  repaints = 0;
  post(m: ToWorker, transfer: Transferable[]): void {
    this.posts.push({ m, transfer });
  }
  repaint(): void {
    this.repaints++;
  }
  /** The looks inputs posted, in order. */
  looks(): LooksInput[] {
    return this.posts.flatMap((p) => (p.m.type === 'looks' ? [p.m.looks] : []));
  }
  /** The simCell inputs posted, in order. */
  cells(): SimCellInput[] {
    return this.posts.flatMap((p) => (p.m.type === 'simCell' ? [p.m.cell] : []));
  }
}

function setup(ground: MapGround = createMapGround(null)) {
  const registry = new LotRegistry();
  const rows = new ProjectRowStore();
  const lotDays = new LotDays(registry);
  let now = 1000;
  const models = new ModelRegistry(ground);
  const centres = new Map<string, [number, number]>();
  const sim = new SimBuildings({
    registry,
    rows,
    lotDays,
    models,
    ground,
    centreOf: (k) => centres.get(k) ?? null,
    now: () => now
  });
  const port = new FakePort();
  sim.attach(port);
  /** Answers a posted cell with its real mesh. */
  const answer = (cell: SimCellInput) => sim.onWorker({ type: 'simCell', mesh: meshSimCell(cell) });
  const answerAll = () => port.cells().forEach(answer);
  const setNow = (ms: number) => (now = ms);
  /** Answers a posted looks op with its real mesh. */
  const answerLooks = (looks: LooksInput) =>
    sim.onWorker({ type: 'looks', mesh: meshLooks(looks) });
  return {
    registry,
    rows,
    lotDays,
    models,
    centres,
    sim,
    port,
    answer,
    answerAll,
    answerLooks,
    setNow
  };
}

const slotOf = (c: TimedPackedCell, projectId: string): number => {
  const s = c.slotProjectIds.indexOf(projectId);
  if (s < 0) throw new Error(`no slot ${projectId}`);
  return s;
};

/** Shifts every entered stage and the end of slot s by `days`. */
function shiftDates(c: TimedPackedCell, s: number, days: number): void {
  for (let j = 0; j < NS; j++) c.slotStages[NS * s + j] += days; // NaN stays NaN
  c.slotEnd[2 * s] += days;
}

/** Moves the first vertex ring of slot s's first part east a little (and its closing vertex). */
function editRing(c: TimedPackedCell, s: number, dLng = 1e-5): void {
  const k = c.partSlot.indexOf(s);
  for (let i = c.startIndices[k]; i < c.startIndices[k + 1]; i++) c.positions[2 * i] += dLng;
}

/** The same cell with its slot table in `perm` order (new slot i is old slot perm[i]). */
function reorder(c: TimedPackedCell, perm: number[]): TimedPackedCell {
  const inv = new Uint32Array(perm.length);
  perm.forEach((old, i) => (inv[old] = i));
  const pick = <T extends { length: number }>(a: T, w: number, make: (n: number) => T) => {
    const out = make(a.length) as unknown as number[];
    const src = a as unknown as number[];
    perm.forEach((old, i) => {
      for (let j = 0; j < w; j++) out[w * i + j] = src[w * old + j];
    });
    return out as unknown as T;
  };
  return {
    ...c,
    parcelIds: perm.map((o) => c.parcelIds[o]),
    slotProjectIds: perm.map((o) => c.slotProjectIds[o]),
    parcelMeta: pick(c.parcelMeta, 4, (n) => new Uint32Array(n)),
    slotStages: pick(c.slotStages, NS, (n) => new Float32Array(n)),
    slotEnd: pick(c.slotEnd, 2, (n) => new Float32Array(n)),
    slotPathway: pick(c.slotPathway, 1, (n) => new Uint8Array(n)),
    slotCohort: pick(c.slotCohort, 1, (n) => new Uint8Array(n)),
    slotFlags: c.slotFlags && pick(c.slotFlags, 1, (n) => new Uint8Array(n)),
    slotBuildDays: c.slotBuildDays && pick(c.slotBuildDays, 1, (n) => new Float32Array(n)),
    partSlot: c.partSlot.map((s) => inv[s])
  };
}

const rowOf = (rows: ProjectRowStore, projectId: string): number => {
  const r = rows.rowOf(projectId);
  if (r === undefined) throw new Error(`no row ${projectId}`);
  return r;
};

describe('SimBuildings: timeline cells', () => {
  it('swapReady tells a frame over its byte budget that the next one has swaps to take', () => {
    const { sim, answerAll } = setup();
    expect(sim.swapReady).toBe(false);
    sim.setTimelineCell(cellA(), timelineLookups);
    sim.setTimelineCell(cellB(), timelineLookups);
    expect(sim.swapReady).toBe(false); // posted, no reply yet
    answerAll();
    expect(sim.swapReady).toBe(true);
    // A budget of 1 byte still takes the first op, and leaves the second ready.
    expect(sim.takeSwaps(1)).toHaveLength(1);
    expect(sim.swapReady).toBe(true);
    expect(sim.takeSwaps(1)).toHaveLength(1);
    expect(sim.swapReady).toBe(false);
  });

  it('a new cell posts once and swaps in when its mesh returns', () => {
    const { sim, port, answerAll, rows } = setup();
    const a = cellA();
    sim.setTimelineCell(a, timelineLookups);
    expect(port.cells()).toHaveLength(1);
    expect(port.cells()[0].key).toBe('t:tl-A');
    expect(sim.pending).toBe(1);
    expect(sim.takeSwaps(Infinity)).toEqual([]);
    answerAll();
    const swaps = sim.takeSwaps(Infinity);
    expect(swaps).toHaveLength(1);
    expect(swaps[0].key).toBe('t:tl-A');
    const cell = swaps[0].cell!;
    expect(cell.kind).toBe('timeline');
    expect(cell.bytes).toBe(cell.mesh.vertices.byteLength + cell.mesh.indices.byteLength);
    expect(Array.from(cell.slotRows)).toEqual(a.slotProjectIds.map((p) => rowOf(rows, p)));
    expect([...sim.cells()]).toEqual([cell]);
    expect(sim.pending).toBe(0);
    expect(sim.stats()).toMatchObject({ cells: 1, parts: a.partCount, remeshes: 1, rowOnly: 0 });
  });

  it('a date-only change writes the row and posts nothing', () => {
    const { sim, port, answerAll, rows } = setup();
    sim.setTimelineCell(cellA(), timelineLookups);
    answerAll();
    sim.takeSwaps(Infinity);
    const before = rows.read(rowOf(rows, SLOT.c.projectId)).values.constructionDay;
    const a = cellA();
    shiftDates(a, slotOf(a, SLOT.c.projectId), 30);
    sim.setTimelineCell(a, timelineLookups);
    expect(port.cells()).toHaveLength(1);
    expect(sim.pending).toBe(0);
    expect(rows.read(rowOf(rows, SLOT.c.projectId)).values.constructionDay).toBe(before + 30);
    expect(sim.stats().rowOnly).toBe(1);
  });

  it('a revision whose days move is a row write, not a re-mesh', () => {
    const { sim, port, answerAll, rows } = setup();
    sim.setTimelineCell(cellA(), timelineLookups);
    answerAll();
    sim.takeSwaps(Infinity);
    const a = cellA();
    const s = slotOf(a, SLOT.d.projectId);
    const row = rowOf(rows, SLOT.d.projectId);
    const revs = rows.read(row).revisions;
    expect(revs.length).toBeGreaterThan(1);
    // Move (d)'s second revision 10 days later: its window's from, and the first window's to.
    const from = revs[1].from;
    for (let k = 0; k < a.partCount; k++) {
      if (a.partSlot[k] !== s) continue;
      if (a.partWindow[2 * k] === from) a.partWindow[2 * k] += 10;
      if (a.partWindow[2 * k + 1] === from) a.partWindow[2 * k + 1] += 10;
    }
    sim.setTimelineCell(a, timelineLookups);
    expect(port.cells()).toHaveLength(1);
    expect(rows.read(row).revisions[1].from).toBe(from + 10);
    expect(rows.read(row).revisions[0].to).toBe(from + 10);
  });

  it('a changed ring re-meshes that cell only', () => {
    const { sim, port, answerAll } = setup();
    sim.setTimelineCell(cellA(), timelineLookups);
    sim.setTimelineCell(cellB(), timelineLookups);
    answerAll();
    sim.takeSwaps(Infinity);
    expect(port.cells()).toHaveLength(2);
    const a = cellA();
    editRing(a, slotOf(a, SLOT.a.projectId));
    sim.setTimelineCell(a, timelineLookups);
    sim.setTimelineCell(cellB(), timelineLookups);
    expect(port.cells()).toHaveLength(3);
    expect(port.cells()[2].key).toBe('t:tl-A');
    expect(sim.stats()).toMatchObject({ remeshes: 3, rowOnly: 1 });
  });

  it('a reordered slot table with equal shapes re-meshes nothing', () => {
    const { sim, port, answerAll, rows } = setup();
    sim.setTimelineCell(cellA(), timelineLookups);
    answerAll();
    const [swap] = sim.takeSwaps(Infinity);
    const a = cellA();
    const perm = a.slotProjectIds.map((_, i) => i).reverse();
    const r = reorder(a, perm);
    shiftDates(r, slotOf(r, SLOT.e.projectId), 7);
    sim.setTimelineCell(r, timelineLookups);
    expect(port.cells()).toHaveLength(1);
    expect(sim.pending).toBe(0);
    // The mesh on the GPU still maps its own slots to the same projects' rows.
    expect(Array.from(swap.cell!.slotRows)).toEqual(a.slotProjectIds.map((p) => rowOf(rows, p)));
    const e = slotOf(a, SLOT.e.projectId);
    expect(rows.read(rowOf(rows, SLOT.e.projectId)).values.constructionDay).toBe(
      a.slotStages[NS * e + STAGE_ORDER.indexOf('construction')] + 7
    );
  });

  it('a stale reply never swaps in', () => {
    const { sim, port, answer } = setup();
    sim.setTimelineCell(cellA(), timelineLookups);
    answer(port.cells()[0]);
    sim.takeSwaps(Infinity);
    const a1 = cellA();
    editRing(a1, 0);
    sim.setTimelineCell(a1, timelineLookups);
    const a2 = cellA();
    editRing(a2, 0, 2e-5);
    sim.setTimelineCell(a2, timelineLookups);
    const [, seq1, seq2] = port.cells();
    expect(seq2.seq).toBeGreaterThan(seq1.seq);
    answer(seq1);
    expect(sim.takeSwaps(Infinity)).toEqual([]);
    answer(seq2);
    const swaps = sim.takeSwaps(Infinity);
    expect(swaps).toHaveLength(1);
    expect(swaps[0].cell!.mesh.seq).toBe(seq2.seq);
  });

  it('a removal waits behind earlier meshes', () => {
    const { sim, port, answer } = setup();
    sim.setTimelineCell(cellB(), timelineLookups);
    answer(port.cells()[0]);
    sim.takeSwaps(Infinity);
    sim.setTimelineCell(cellA(), timelineLookups);
    sim.removeTimelineCell('tl-B');
    expect(sim.pending).toBe(2);
    expect(sim.takeSwaps(Infinity)).toEqual([]);
    answer(port.cells()[1]);
    const swaps = sim.takeSwaps(Infinity);
    expect(swaps.map((s) => [s.key, s.cell === null])).toEqual([
      ['t:tl-A', false],
      ['t:tl-B', true]
    ]);
    expect([...sim.cells()].map((c) => c.key)).toEqual(['t:tl-A']);
  });

  it('clearTimeline drops queued meshes; their replies are ignored', () => {
    const { sim, port, answer, rows } = setup();
    sim.setTimelineCell(cellB(), timelineLookups);
    answer(port.cells()[0]);
    sim.takeSwaps(Infinity);
    sim.setTimelineCell(cellA(), timelineLookups);
    expect(rows.rowOf(SLOT.a.projectId)).toBeDefined();
    sim.clearTimeline();
    // A's new rows go at once; B's stay until its removal swaps.
    expect(rows.rowOf(SLOT.a.projectId)).toBeUndefined();
    expect(rows.rowOf(SLOT.b.projectId)).toBeDefined();
    answer(port.cells()[1]);
    const swaps = sim.takeSwaps(Infinity);
    expect(swaps).toEqual([{ key: 't:tl-B', cell: null }]);
    expect([...sim.cells()]).toEqual([]);
    expect(rows.size).toBe(0);
    expect(sim.pending).toBe(0);
  });

  it('a dropped project frees its row at the swap, not before; the row is reused', () => {
    const { sim, port, answer, rows } = setup();
    const a = cellA();
    sim.setTimelineCell(a, timelineLookups);
    answer(port.cells()[0]);
    sim.takeSwaps(Infinity);
    const row = rowOf(rows, SLOT.e.projectId);
    // Rename (e): the old project drops out, a new one comes in.
    const renamed = cellA();
    renamed.slotProjectIds[slotOf(renamed, SLOT.e.projectId)] = 'fx-new';
    sim.setTimelineCell(renamed, timelineLookups);
    expect(rows.rowOf(SLOT.e.projectId)).toBe(row);
    expect(rows.rowOf('fx-new')).not.toBe(row);
    answer(port.cells()[1]);
    sim.takeSwaps(Infinity);
    expect(rows.rowOf(SLOT.e.projectId)).toBeUndefined();
    // The freed row goes to the next project seen.
    const b = cellB();
    sim.setTimelineCell(b, timelineLookups);
    expect(b.slotProjectIds.map((p) => rows.rowOf(p))).toContain(row);
  });

  it("hides for a parcel a pending cell holds commit with that cell's swap", () => {
    const { sim, port, answer, lotDays } = setup();
    const p = SLOT.c.parcelId;
    sim.setTimelineCell(cellA(), timelineLookups);
    sim.setHides({ replace: [{ parcelId: p, day: 0 }] });
    expect(lotDays.clearedAt(p, 1)).toBe(false);
    answer(port.cells()[0]);
    expect(lotDays.clearedAt(p, 1)).toBe(false);
    sim.takeSwaps(Infinity);
    expect(lotDays.clearedAt(p, 1)).toBe(true);
  });

  it('hides for a parcel no pending cell holds commit at once', () => {
    const { sim, lotDays } = setup();
    sim.setTimelineCell(cellA(), timelineLookups);
    const p = SLOT.f.parcelId; // tl-B's
    sim.setHides({ replace: [{ parcelId: p, day: 0 }] });
    expect(lotDays.clearedAt(p, 1)).toBe(true);
    sim.setHides({ add: [], restore: [p] });
    expect(lotDays.clearedAt(p, 1)).toBe(false);
  });

  it('held hides wait for the hand-over of the cell that holds the lot, and ride with its swap', () => {
    const { sim, port, answer, lotDays } = setup();
    const inB = SLOT.f.parcelId;
    sim.setHides({ replace: [{ parcelId: inB, day: 0 }] }, true);
    // No queued op holds the lot: it waits for tl-B's hand-over, not at once.
    expect(lotDays.clearedAt(inB, 1)).toBe(false);
    sim.setTimelineCell(cellB(), timelineLookups);
    expect(lotDays.clearedAt(inB, 1)).toBe(false);
    answer(port.cells()[0]);
    sim.takeSwaps(Infinity);
    expect(lotDays.clearedAt(inB, 1)).toBe(true);
  });

  it('held hides on a cell with no new mesh commit at its hand-over; releaseHeld places the rest', () => {
    const { sim, port, answer, lotDays } = setup();
    sim.setTimelineCell(cellB(), timelineLookups);
    answer(port.cells()[0]);
    sim.takeSwaps(Infinity);
    const inB = SLOT.f.parcelId;
    const inA = SLOT.c.parcelId;
    sim.setHides(
      {
        replace: [
          { parcelId: inB, day: 0 },
          { parcelId: inA, day: 0 }
        ]
      },
      true
    );
    sim.setTimelineCell(cellB(), timelineLookups); // the same shapes: a row write, no op
    expect(lotDays.clearedAt(inB, 1)).toBe(true);
    expect(lotDays.clearedAt(inA, 1)).toBe(false); // tl-A never came
    sim.releaseHeld();
    expect(lotDays.clearedAt(inA, 1)).toBe(true);
  });

  it('hides for a parcel a pending removal holds commit with the removal', () => {
    const { sim, port, answer, lotDays } = setup();
    sim.setTimelineCell(cellB(), timelineLookups);
    answer(port.cells()[0]);
    sim.takeSwaps(Infinity);
    sim.setTimelineCell(cellA(), timelineLookups);
    sim.removeTimelineCell('tl-B');
    const p = SLOT.f.parcelId;
    sim.setHides({ replace: [{ parcelId: p, day: 0 }] });
    expect(lotDays.clearedAt(p, 1)).toBe(false);
    answer(port.cells()[1]);
    sim.takeSwaps(Infinity);
    expect(lotDays.clearedAt(p, 1)).toBe(true);
  });

  it('a restore for a lot only the live mesh holds waits for the swap', () => {
    const { sim, port, answer, lotDays } = setup();
    const p = SLOT.e.parcelId;
    sim.setHides({ replace: [{ parcelId: p, day: 0 }] });
    expect(lotDays.clearedAt(p, 1)).toBe(true);
    sim.setTimelineCell(cellA(), timelineLookups);
    answer(port.cells()[0]);
    sim.takeSwaps(Infinity);
    // The re-mesh drops (e) and its lot: the old mesh still draws (e) until the swap.
    const a = cellA();
    const e = slotOf(a, SLOT.e.projectId);
    a.parcelIds[e] = SLOT.a.parcelId;
    a.slotProjectIds[e] = 'fx-moved';
    sim.setTimelineCell(a, timelineLookups);
    sim.setHides({ add: [], restore: [p] });
    expect(lotDays.clearedAt(p, 1)).toBe(true);
    answer(port.cells()[1]);
    sim.takeSwaps(Infinity);
    expect(lotDays.clearedAt(p, 1)).toBe(false);
  });

  it("clearTimeline then a set keeps the old cell's lots hidden until the swap", () => {
    const { sim, port, answer, lotDays } = setup();
    const p = SLOT.f.parcelId; // tl-B's only
    sim.setTimelineCell(cellB(), timelineLookups);
    sim.setHides({ replace: [{ parcelId: p, day: 0 }] });
    answer(port.cells()[0]);
    sim.takeSwaps(Infinity);
    expect(lotDays.clearedAt(p, 1)).toBe(true);
    sim.clearTimeline();
    // A snapshot that no longer holds (f): its cell comes back without (f)'s lot.
    const b = cellB();
    const f = slotOf(b, SLOT.f.projectId);
    b.parcelIds[f] = SLOT.g.parcelId;
    b.slotProjectIds[f] = 'fx-moved';
    sim.setTimelineCell(b, timelineLookups);
    sim.setHides({ replace: [] });
    expect(lotDays.clearedAt(p, 1)).toBe(true);
    answer(port.cells()[1]);
    sim.takeSwaps(Infinity);
    expect(lotDays.clearedAt(p, 1)).toBe(false);
  });

  it('setLookups leaves the live row of a deferred shape until its swap', () => {
    const { sim, port, answer, rows } = setup();
    sim.setTimelineCell(cellA(), timelineLookups);
    answer(port.cells()[0]);
    sim.takeSwaps(Infinity);
    const row = rowOf(rows, SLOT.a.projectId);
    const before = rows.read(row);
    const a = cellA();
    editRing(a, slotOf(a, SLOT.a.projectId));
    sim.setTimelineCell(a, timelineLookups);
    const lookups = structuredClone(timelineLookups);
    for (const p of Object.values(lookups.typicalMonths))
      if (p.construction !== undefined) p.construction *= 2;
    sim.setLookups(lookups);
    expect(rows.read(row)).toEqual(before);
    answer(port.cells()[1]);
    sim.takeSwaps(Infinity);
    expect(rows.read(row).values.constructionTypicalDays).not.toBe(
      before.values.constructionTypicalDays
    );
  });

  it('setLookups rewrites typical days only where slotBuildDays has none; posts nothing', () => {
    const { sim, port, answerAll, rows } = setup();
    const a = cellA();
    const fixed = slotOf(a, SLOT.c.projectId);
    a.slotBuildDays = new Float32Array(a.parcelIds.length).fill(NaN);
    a.slotBuildDays[fixed] = 123;
    sim.setTimelineCell(a, timelineLookups);
    answerAll();
    sim.takeSwaps(Infinity);
    const lookups = structuredClone(timelineLookups);
    for (const p of Object.values(lookups.typicalMonths))
      if (p.construction !== undefined) p.construction *= 2;
    const posts = port.posts.length;
    sim.setLookups(lookups);
    expect(port.posts.length).toBe(posts);
    expect(rows.read(rowOf(rows, SLOT.c.projectId)).values.constructionTypicalDays).toBe(123);
    const e = slotOf(a, SLOT.e.projectId);
    const want = typicalDays(lookups, 'discretionary', 'construction', a.slotCohort[e] as 0 | 1);
    expect(a.slotPathway[e]).toBe(0); // (e) is discretionary
    expect(rows.read(rowOf(rows, SLOT.e.projectId)).values.constructionTypicalDays).toBe(
      Math.fround(want)
    );
  });

  it('takeSwaps stops before the byte budget, but always takes one', () => {
    const { sim, answerAll } = setup();
    sim.setTimelineCell(cellA(), timelineLookups);
    sim.setTimelineCell(cellB(), timelineLookups);
    answerAll();
    const first = sim.takeSwaps(1);
    expect(first).toHaveLength(1);
    expect(first[0].key).toBe('t:tl-A');
    expect(sim.takeSwaps(1).map((s) => s.key)).toEqual(['t:tl-B']);
    expect(sim.takeSwaps(1)).toEqual([]);
  });

  it('takeSwaps takes as many as fit the budget', () => {
    const { sim, answerAll } = setup();
    sim.setTimelineCell(cellA(), timelineLookups);
    sim.setTimelineCell(cellB(), timelineLookups);
    answerAll();
    const all = sim.takeSwaps(Infinity);
    sim.clearTimeline();
    sim.takeSwaps(Infinity);
    sim.setTimelineCell(cellA(), timelineLookups);
    sim.setTimelineCell(cellB(), timelineLookups);
    answerAll();
    const budget = all[0].cell!.bytes + all[1].cell!.bytes;
    expect(sim.takeSwaps(budget - 1)).toHaveLength(1);
    expect(sim.takeSwaps(budget)).toHaveLength(1);
  });

  it("rowHit returns the slot's project, pick parcel and meta", () => {
    const { sim, rows } = setup();
    const a = cellA();
    sim.setTimelineCell(a, timelineLookups);
    const s = slotOf(a, SLOT.d.projectId);
    const row = rowOf(rows, SLOT.d.projectId);
    const m = a.parcelMeta;
    expect(sim.rowHit(row)).toEqual({
      row,
      kind: 'timeline',
      projectId: SLOT.d.projectId,
      meta: {
        parcelId: SLOT.d.parcelId,
        typology: TYPOLOGY_ORDER[m[4 * s + 3]],
        stories: m[4 * s + 2],
        units: m[4 * s],
        existingUnits: m[4 * s + 1]
      }
    });
    expect(sim.rowHit(9999)).toBeNull();
  });

  it('posts before attach are sent on attach', () => {
    const { sim, port } = setup();
    sim.attach(null);
    const later = new FakePort();
    sim.setTimelineCell(cellA(), timelineLookups);
    expect(port.posts).toHaveLength(0);
    sim.attach(later);
    expect(later.cells().map((c) => c.key)).toEqual(['t:tl-A']);
  });

  it('attach(null) then attach(port) re-posts unanswered ops', () => {
    const { sim, port, answer } = setup();
    sim.setTimelineCell(cellA(), timelineLookups);
    sim.setTimelineCell(cellB(), timelineLookups);
    answer(port.cells()[0]);
    sim.attach(null);
    const next = new FakePort();
    sim.attach(next);
    expect(next.cells().map((c) => c.key)).toEqual(['t:tl-B']);
    next.cells().forEach((c) => sim.onWorker({ type: 'simCell', mesh: meshSimCell(c) }));
    expect(sim.takeSwaps(Infinity).map((s) => s.key)).toEqual(['t:tl-A', 't:tl-B']);
  });

  it("posts copies of the cell's arrays and transfers nothing", () => {
    const { sim, port } = setup();
    const a = cellA();
    sim.setTimelineCell(a, timelineLookups);
    const [{ m, transfer }] = port.posts;
    expect(transfer).toEqual([]);
    const input = (m as Extract<ToWorker, { type: 'simCell' }>).cell;
    expect(input.positions).not.toBe(a.positions);
    expect(input.positions.buffer).not.toBe(a.positions.buffer);
    expect(Array.from(input.positions)).toEqual(Array.from(a.positions));
    expect(input.partSlot.buffer).not.toBe(a.partSlot.buffer);
  });

  it('a failed mesh drops its op and pending returns to 0', () => {
    const { sim, port, rows } = setup();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    sim.setTimelineCell(cellA(), timelineLookups);
    const [c] = port.cells();
    sim.onWorker({ type: 'simCellError', key: c.key, seq: c.seq, message: 'boom' });
    expect(sim.pending).toBe(0);
    expect(sim.takeSwaps(Infinity)).toEqual([]);
    expect(rows.size).toBe(0);
    // The same cell again is posted again.
    sim.setTimelineCell(cellA(), timelineLookups);
    expect(port.cells()).toHaveLength(2);
    warn.mockRestore();
  });

  it("a changed shape's row changes only at its swap", () => {
    const { sim, port, answer, rows } = setup();
    sim.setTimelineCell(cellA(), timelineLookups);
    answer(port.cells()[0]);
    sim.takeSwaps(Infinity);
    const row = rowOf(rows, SLOT.a.projectId);
    const before = rows.read(row);
    const a = cellA();
    const s = slotOf(a, SLOT.a.projectId);
    editRing(a, s);
    shiftDates(a, s, 30);
    sim.setTimelineCell(a, timelineLookups);
    expect(port.cells()).toHaveLength(2);
    expect(rows.read(row)).toEqual(before);
    answer(port.cells()[1]);
    expect(rows.read(row)).toEqual(before);
    sim.takeSwaps(Infinity);
    expect(rows.read(row).values.constructionDay).toBe(before.values.constructionDay + 30);
  });

  it('a date-only edit during a re-mesh lands with the swap', () => {
    const { sim, port, answer, rows } = setup();
    sim.setTimelineCell(cellA(), timelineLookups);
    answer(port.cells()[0]);
    sim.takeSwaps(Infinity);
    const row = rowOf(rows, SLOT.a.projectId);
    const before = rows.read(row);
    const a1 = cellA();
    const s = slotOf(a1, SLOT.a.projectId);
    editRing(a1, s);
    sim.setTimelineCell(a1, timelineLookups);
    const a2 = cellA();
    editRing(a2, s);
    shiftDates(a2, s, 30);
    sim.setTimelineCell(a2, timelineLookups);
    expect(port.cells()).toHaveLength(2);
    expect(sim.stats()).toMatchObject({ remeshes: 2, rowOnly: 1 });
    expect(rows.read(row)).toEqual(before);
    answer(port.cells()[1]);
    sim.takeSwaps(Infinity);
    expect(rows.read(row).values.constructionDay).toBe(before.values.constructionDay + 30);
  });

  it('nowMs reads the clock it was given; the clock is shared by setClock', () => {
    const { sim, setNow } = setup();
    setNow(42);
    expect(sim.nowMs()).toBe(42);
    expect(sim.clock).toEqual({ day: 0, theme: 'light', pulse: null });
    const c = { day: 5, theme: 'dark' as const, pulse: null };
    sim.setClock(c);
    expect(sim.clock).toBe(c);
  });
});

describe('shapeKeys', () => {
  const keys = (c: TimedPackedCell) => shapeKeys(c, revisionsOf(c).partRevision);
  const slotKey = (h: Uint32Array, s: number) => [h[2 * s], h[2 * s + 1]];

  it("changes with a slot's top, appearance, typology or revision mapping, and only that slot's", () => {
    const base = cellA();
    const h0 = keys(base);
    const s = 0;
    const k = base.partSlot.indexOf(s);
    const edits: ((c: TimedPackedCell) => void)[] = [
      (c) => (c.partTopM[k] += 1),
      (c) => (c.partAppearance[k] ^= 1),
      (c) => (c.partTypology[k] = (c.partTypology[k] + 1) % TYPOLOGY_ORDER.length),
      (c) => (c.partWindow[2 * k] -= 5000) // a new window: the part's revision index changes
    ];
    for (const edit of edits) {
      const c = cellA();
      edit(c);
      const h = keys(c);
      expect(slotKey(h, s)).not.toEqual(slotKey(h0, s));
      for (let o = 1; o < base.parcelIds.length; o++) expect(slotKey(h, o)).toEqual(slotKey(h0, o));
    }
  });

  it('ignores dates: stages, ends and window days', () => {
    const c = cellA();
    shiftDates(c, 0, 30);
    expect(keys(c)).toEqual(keys(cellA()));
  });
});

// ---- Task 5: generated cells, the preview, lot looks, stage models ---------------------------

const gen = genJson as unknown as GeneratedBuilding[];
const parcels = parcelsJson as unknown as ParcelRecord[];

/** A generated pack of fixtures [from, to) in cell `cellId`. */
function genPack(cellId: string, from: number, to: number): PackedCell {
  return packCell(
    cellId,
    gen
      .slice(from, to)
      .map((b, i) => ({ building: b, existingUnits: parcels[from + i].existingUnits }))
  );
}

const genRow = (rows: ProjectRowStore, parcelId: string) => rowOf(rows, 'gen:' + parcelId);

function instancesOf(models: ModelRegistry, model: ModelId) {
  const { data, count } = models.instances(model);
  const dv = new DataView(data);
  return Array.from({ length: count }, (_, i) => ({
    u: dv.getFloat32(i * INSTANCE_BYTES, true),
    v: dv.getFloat32(i * INSTANCE_BYTES + 4, true),
    lot: dv.getUint32(i * INSTANCE_BYTES + 24, true),
    baseM: dv.getFloat32(i * INSTANCE_BYTES + 28, true),
    footM: dv.getFloat32(i * INSTANCE_BYTES + 32, true)
  }));
}

/** The vertex mean of slot s's rings, each ring's closing vertex left out. */
function footprintMean(c: PackedCell, s: number): [number, number] {
  let x = 0;
  let y = 0;
  let n = 0;
  for (let k = 0; k < c.partCount; k++) {
    if (c.partSlot[k] !== s) continue;
    for (let i = c.startIndices[k]; i < c.startIndices[k + 1] - 1; i++) {
      x += c.positions[2 * i];
      y += c.positions[2 * i + 1];
      n++;
    }
  }
  return [x / n, y / n];
}

const SF: [number, number] = [-122.42, 37.77];
const FLAT = { baseM: 0, footM: 0 };

/** Every timeline row's current construction day is finite. */
const constructing = (rows: ProjectRowStore, ids: string[]) =>
  ids.filter((p) => rows.read(rowOf(rows, p)).values.constructionDay < OPEN_DAY);

describe('SimBuildings: generated cells and the preview', () => {
  it('generated rows are complete from the start of time', () => {
    const { sim, rows, answerAll } = setup();
    const pack = genPack('g1', 0, 4);
    sim.setGeneratedCell(pack, null);
    answerAll();
    const [swap] = sim.takeSwaps(Infinity);
    expect(swap.key).toBe('g:g1');
    expect(swap.cell!.kind).toBe('generated');
    expect(Array.from(swap.cell!.slotRows)).toEqual(pack.parcelIds.map((p) => genRow(rows, p)));
    for (let s = 0; s < pack.parcelIds.length; s++) {
      const r = rows.read(genRow(rows, pack.parcelIds[s]));
      expect(r.revisions).toEqual([{ from: -OPEN_DAY, to: OPEN_DAY }]);
      expect(r.values.endDay).toBe(OPEN_DAY);
      expect(r.values.endKind).toBe(0);
      expect(r.values.riseStartMs).toBe(NO_RISE);
      expect(r.values.stories).toBe(Math.max(1, pack.parcelMeta[4 * s + 2]));
      for (const t of [0, -1e6, 1e6])
        expect(evalPart(rowPartAttrs(r, 0, false), t).state).toBe('complete');
    }
  });

  it('every generated cell is meshed, even an unchanged one', () => {
    const { sim, port } = setup();
    sim.setGeneratedCell(genPack('g1', 0, 4), null);
    sim.setGeneratedCell(genPack('g1', 0, 4), null);
    expect(port.cells().map((c) => c.key)).toEqual(['g:g1', 'g:g1']);
    expect(sim.pending).toBe(1);
  });

  it('a rising cell stamps its swap time as riseStartMs on its rising slots only', () => {
    const { sim, rows, answerAll, setNow } = setup();
    const settled = genPack('g1', 0, 3);
    const rising = genPack('g1', 3, 5);
    const pack = concatPacks(settled, rising);
    sim.setGeneratedCell(pack, { fromSlot: settled.parcelIds.length, startMs: 1234.5 });
    answerAll();
    // The rise is first drawn at the swap: it starts there, so none of its frames go unseen.
    setNow(2000);
    sim.takeSwaps(Infinity);
    for (const p of settled.parcelIds)
      expect(rows.read(genRow(rows, p)).values.riseStartMs).toBe(NO_RISE);
    for (const p of rising.parcelIds)
      expect(rows.read(genRow(rows, p)).values.riseStartMs).toBe(2000);
  });

  it('rising holds from a rise swap until RISE_MS after it', () => {
    const { sim, answerAll, setNow } = setup();
    expect(sim.rising).toBe(false);
    const settled = genPack('g1', 0, 3);
    const pack = concatPacks(settled, genPack('g1', 3, 5));
    sim.setGeneratedCell(pack, { fromSlot: settled.parcelIds.length, startMs: 1000 });
    answerAll();
    setNow(5000);
    expect(sim.rising).toBe(false); // nothing drawn rises before the swap
    sim.takeSwaps(Infinity);
    expect(sim.rising).toBe(true);
    setNow(5000 + RISE_MS - 1);
    expect(sim.rising).toBe(true);
    setNow(5000 + RISE_MS);
    expect(sim.rising).toBe(false);
    // A cell with no rise never sets it.
    sim.setGeneratedCell(genPack('g2', 5, 7), null);
    answerAll();
    sim.takeSwaps(Infinity);
    expect(sim.rising).toBe(false);
  });

  it('pendingOf counts the queued ops of one kind', () => {
    const { sim } = setup();
    sim.setGeneratedCell(genPack('g1', 0, 3), null);
    sim.setPreview({ pack: genPack('pv', 3, 5), opacity: 1 });
    sim.setTimelineCell(cellA(), timelineLookups);
    expect(sim.pendingOf('generated')).toBe(1);
    expect(sim.pendingOf('preview')).toBe(1);
    expect(sim.pendingOf('timeline')).toBe(1);
    expect(sim.pending).toBe(3);
  });

  it("a failed mesh's onSwap hooks keep their place: with the op before it, else at once", () => {
    const { sim, port, answer, answerAll } = setup();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const calls: string[] = [];
    sim.setGeneratedCell(genPack('g1', 0, 3), null, () => calls.push('g1'));
    sim.setGeneratedCell(genPack('g2', 3, 6), null, () => calls.push('g2'));
    sim.setGeneratedCell(genPack('g3', 6, 8), null, () => calls.push('g3'));
    const [c1, c2, c3] = port.cells();
    // g2 fails while g1 is still meshing: its hook waits for g1's swap, before g3's.
    sim.onWorker({ type: 'simCellError', key: c2.key, seq: c2.seq, message: 'boom' });
    expect(calls).toEqual([]);
    answer(c3);
    answer(c1);
    sim.takeSwaps(Infinity);
    expect(calls).toEqual(['g1', 'g2', 'g3']);
    // A failed op at the head of the queue: nothing is before it, so its hook runs at once.
    sim.setGeneratedCell(genPack('g4', 0, 2), null, () => calls.push('g4'));
    const c4 = port.cells().at(-1)!;
    sim.onWorker({ type: 'simCellError', key: c4.key, seq: c4.seq, message: 'boom' });
    expect(calls).toEqual(['g1', 'g2', 'g3', 'g4']);
    expect(sim.pending).toBe(0);
    answerAll();
    expect(sim.takeSwaps(Infinity)).toEqual([]);
    warn.mockRestore();
  });

  it('onSwap runs in the takeSwaps that swaps the generated op', () => {
    const { sim, port, answer } = setup();
    const calls: string[] = [];
    sim.setGeneratedCell(genPack('g1', 0, 3), null, () => calls.push('first'));
    expect(calls).toEqual([]);
    answer(port.cells()[0]);
    expect(calls).toEqual([]);
    sim.takeSwaps(Infinity);
    expect(calls).toEqual(['first']);
    // A superseded op's onSwap runs, in order, with the op that replaces it.
    sim.setGeneratedCell(genPack('g1', 0, 4), null, () => calls.push('second'));
    sim.setGeneratedCell(genPack('g1', 0, 5), null, () => calls.push('third'));
    answer(port.cells()[1]);
    expect(sim.takeSwaps(Infinity)).toEqual([]);
    answer(port.cells()[2]);
    sim.takeSwaps(Infinity);
    expect(calls).toEqual(['first', 'second', 'third']);
    // A removal's onSwap runs with the removal.
    sim.removeGeneratedCell('g1', () => calls.push('removed'));
    expect(calls).toHaveLength(3);
    expect(sim.takeSwaps(Infinity)).toEqual([{ key: 'g:g1', cell: null }]);
    expect(calls).toEqual(['first', 'second', 'third', 'removed']);
  });

  it('removing a cell that never swapped runs both onSwaps at once', () => {
    const { sim, port, rows } = setup();
    const calls: string[] = [];
    sim.setGeneratedCell(genPack('g1', 0, 3), null, () => calls.push('set'));
    sim.removeGeneratedCell('g1', () => calls.push('removed'));
    expect(calls).toEqual(['set', 'removed']);
    expect(sim.pending).toBe(0);
    expect(rows.size).toBe(0);
    sim.onWorker({ type: 'simCell', mesh: meshSimCell(port.cells()[0]) });
    expect(sim.takeSwaps(Infinity)).toEqual([]);
    sim.removeGeneratedCell('nothing', () => calls.push('none'));
    expect(calls).toEqual(['set', 'removed', 'none']);
  });

  it('clearGenerated drops queued generated ops and removes every held one; timeline stays', () => {
    const { sim, port, answer, answerAll, rows } = setup();
    sim.setGeneratedCell(genPack('g1', 0, 3), null);
    sim.setTimelineCell(cellA(), timelineLookups);
    answerAll();
    sim.takeSwaps(Infinity);
    const calls: string[] = [];
    sim.setGeneratedCell(genPack('g2', 3, 6), null, () => calls.push('g2'));
    sim.clearGenerated();
    expect(sim.pending).toBe(1);
    answer(port.cells()[2]); // g2's reply is ignored
    expect(sim.takeSwaps(Infinity)).toEqual([{ key: 'g:g1', cell: null }]);
    expect(calls).toEqual([]);
    expect([...sim.cells()].map((c) => c.key)).toEqual(['t:tl-A']);
    expect(rows.rowOf('gen:' + genPack('g1', 0, 3).parcelIds[0])).toBeUndefined();
  });

  it("rowHit for a generated row: no project, the slot's meta; preview rows never hit", () => {
    const { sim, rows, answerAll } = setup();
    const pack = genPack('g1', 0, 3);
    sim.setGeneratedCell(pack, null);
    sim.setPreview({ pack: genPack('pv', 3, 5), opacity: 0.5 });
    answerAll();
    sim.takeSwaps(Infinity);
    const s = 1;
    const row = genRow(rows, pack.parcelIds[s]);
    const m = pack.parcelMeta;
    expect(sim.rowHit(row)).toEqual({
      row,
      kind: 'generated',
      projectId: null,
      meta: {
        parcelId: pack.parcelIds[s],
        typology: TYPOLOGY_ORDER[m[4 * s + 3]],
        stories: m[4 * s + 2],
        units: m[4 * s],
        existingUnits: m[4 * s + 1]
      }
    });
    const pv = rowOf(rows, 'preview:' + genPack('pv', 3, 5).parcelIds[0]);
    expect(evalPart(rowPartAttrs(rows.read(pv), 0, false), 0).state).toBe('complete');
    expect(sim.rowHit(pv)).toBeNull();
  });

  it('an opacity-only preview change posts nothing', () => {
    const { sim, port, answerAll } = setup();
    const pack = genPack('pv', 0, 3);
    sim.setPreview({ pack, opacity: 0.5 });
    expect(port.cells().map((c) => c.key)).toEqual(['preview']);
    expect(sim.previewOpacity).toBe(0.5);
    sim.setPreview({ pack, opacity: 0.8 });
    expect(port.cells()).toHaveLength(1);
    expect(sim.previewOpacity).toBe(0.8);
    answerAll();
    expect(sim.takeSwaps(Infinity).map((s) => [s.key, s.cell?.kind])).toEqual([
      ['preview', 'preview']
    ]);
    // A new pack replaces the old through the queue.
    sim.setPreview({ pack: genPack('pv', 0, 4), opacity: 0.8 });
    expect(port.cells()).toHaveLength(2);
    expect([...sim.cells()]).toHaveLength(1);
    sim.setPreview(null);
    expect(sim.takeSwaps(Infinity)).toEqual([{ key: 'preview', cell: null }]);
    expect([...sim.cells()]).toEqual([]);
  });
});

describe('SimBuildings: lot looks', () => {
  /** One record of every kind, on its own lot east of SF. */
  const allKinds = () =>
    lotLooksOf(
      (Object.values(LOT_LOOK) as number[]).map((kind, i) => ({
        kind: kind as (typeof LOT_LOOK)[keyof typeof LOT_LOOK],
        ring: squareLot(SF, 20, 30 * i),
        from: 100 + i,
        to: 200 + i,
        topM: kind === LOT_LOOK.stalledFloors ? floorsTopM(1) : kind === LOT_LOOK.unbuilt ? 10 : 0,
        floors: kind === LOT_LOOK.stalledFloors ? 1 : 0,
        homes: kind === LOT_LOOK.tag ? 3 : 0,
        projectId: `proj-${i}`,
        parcelId: `lot-${i}`
      }))
    );

  it('looks: only cleared, slab and stalled floors are posted; the gate is lookZoomRange', () => {
    const { sim, port, registry, answerLooks } = setup();
    const l = allKinds();
    sim.setLotLooks(l);
    const [input] = port.looks();
    expect(port.looks()).toHaveLength(1);
    expect(Array.from(input.kind)).toEqual([
      LOT_LOOK.cleared,
      LOT_LOOK.slab,
      LOT_LOOK.stalledFloors
    ]);
    expect(Array.from(input.record)).toEqual([2, 3, 4]);
    expect(input.startIndices).toHaveLength(4);
    expect(sim.looks()).toBeNull();
    expect(sim.pending).toBe(1);
    answerLooks(input);
    expect(sim.pending).toBe(0);
    const looks = sim.looks()!;
    expect(looks.recordLines).toBe(1);
    expect(looks.records).toHaveLength(STATE_W * 4);
    const z15 = 2 ** 15;
    for (const r of [2, 3, 4]) {
      const part = looks.mesh.parts.find((p) => Array.from(p.records).includes(r))!;
      const f = part.frame;
      const t = looks.records.subarray(8 * r, 8 * r + 8);
      const [min, max] = r === 4 ? [-ZOOM_UNBOUNDED, ZOOM_UNBOUNDED] : [MARK_ZOOM, ZOOM_UNBOUNDED];
      expect(Array.from(t.subarray(0, 4))).toEqual([100 + r, 200 + r, min, Math.fround(max)]);
      const [lng, lat] = [l.anchor[2 * r], l.anchor[2 * r + 1]];
      const rad = (lat * Math.PI) / 180;
      const mx = ((lng + 180) / 360) * z15;
      const my = ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * z15;
      expect(t[4]).toBeCloseTo((mx - f.tile.x) * MAPLIBRE_EXTENT, 1);
      expect(t[5]).toBeCloseTo((my - f.tile.y) * MAPLIBRE_EXTENT, 1);
      expect(t[6]).toBe(registry.peek(`lot-${r}`));
      expect(t[7]).toBe(0); // a flat map's ground
    }
    // Records that stay on deck have no texels.
    expect(Array.from(looks.records.subarray(0, 16)).every((x) => x === 0)).toBe(true);
  });

  it('a newer setLotLooks supersedes the looks op in flight', () => {
    const { sim, port, answerLooks } = setup();
    sim.setLotLooks(allKinds());
    const l2 = lotLooksOf([{ kind: LOT_LOOK.slab, ring: squareLot(SF, 10), parcelId: 'lot-x' }]);
    sim.setLotLooks(l2);
    const [first, second] = port.looks();
    expect(second.seq).toBeGreaterThan(first.seq);
    expect(sim.pending).toBe(1);
    answerLooks(first);
    expect(sim.looks()).toBeNull();
    answerLooks(second);
    expect(sim.lookHit(0)).toEqual({ projectId: 'p0', parcelId: 'lot-x' });
    // The old looks stay until the new ones arrive; null clears at once.
    const held = sim.looks();
    sim.setLotLooks(allKinds());
    expect(sim.looks()).toBe(held);
    sim.setLotLooks(null);
    expect(sim.looks()).toBeNull();
    expect(sim.pending).toBe(0);
    answerLooks(port.looks()[2]);
    expect(sim.looks()).toBeNull();
  });

  it("lookHit returns the record's project and lot", () => {
    const { sim, port, answerLooks } = setup();
    sim.setLotLooks(allKinds());
    expect(sim.lookHit(2)).toBeNull();
    answerLooks(port.looks()[0]);
    expect(sim.lookHit(2)).toEqual({ projectId: 'proj-2', parcelId: 'lot-2' });
    expect(sim.lookHit(4)).toEqual({ projectId: 'proj-4', parcelId: 'lot-4' });
    expect(sim.lookHit(0)).toBeNull(); // a look deck draws
    expect(sim.lookHit(99)).toBeNull();
  });

  it('attach re-posts an unanswered looks op; a failed one clears pending', () => {
    const { sim } = setup();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    sim.attach(null);
    sim.setLotLooks(allKinds());
    const next = new FakePort();
    sim.attach(next);
    const [input] = next.looks();
    expect(input).toBeDefined();
    sim.onWorker({ type: 'looksError', seq: input.seq, message: 'boom' });
    expect(sim.pending).toBe(0);
    expect(sim.looks()).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});

describe('SimBuildings: stage models', () => {
  function withA() {
    const t = setup();
    const M = t.models.register(syntheticModel(100));
    const a = cellA();
    return { ...t, M, a };
  }

  it('assignProjectModel puts one instance per row of the project and sets ROW_FLAG.model', () => {
    const { sim, rows, models, centres, M, a } = withA();
    centres.set(SLOT.a.parcelId, SF);
    sim.setTimelineCell(a, timelineLookups);
    sim.assignProjectModel(SLOT.a.projectId, M);
    const row = rowOf(rows, SLOT.a.projectId);
    const inst = instancesOf(models, M);
    expect(inst).toHaveLength(1);
    expect(inst[0].lot).toBe((row | MODEL_ROW_BIT) >>> 0);
    const want = placeInstance(SF, {}, 0, FLAT);
    expect(inst[0].u).toBeCloseTo(want.u, 2);
    expect(inst[0].v).toBeCloseTo(want.v, 2);
    expect(rows.read(row).values.flags & ROW_FLAG.model).toBe(ROW_FLAG.model);
    // Other rows draw their massing.
    expect(rows.read(rowOf(rows, SLOT.c.projectId)).values.flags & ROW_FLAG.model).toBe(0);
    // A placement anchor wins.
    const anchor: [number, number] = [-122.4, 37.78];
    sim.assignProjectModel(SLOT.a.projectId, M, { anchor });
    expect(instancesOf(models, M)[0].u).toBeCloseTo(placeInstance(anchor, {}, 0, FLAT).u, 2);
    sim.removeProjectModel(SLOT.a.projectId);
    expect(models.instances(M).count).toBe(0);
    expect(rows.read(row).values.flags & ROW_FLAG.model).toBe(0);
  });

  it('a date-only change keeps the model standing in', () => {
    const { sim, rows, M, a, answerAll } = withA();
    sim.setTimelineCell(a, timelineLookups);
    answerAll();
    sim.takeSwaps(Infinity);
    sim.assignProjectModel(SLOT.a.projectId, M);
    const b = cellA();
    shiftDates(b, slotOf(b, SLOT.a.projectId), 30);
    sim.setTimelineCell(b, timelineLookups);
    expect(sim.stats().rowOnly).toBe(1);
    expect(rows.read(rowOf(rows, SLOT.a.projectId)).values.flags & ROW_FLAG.model).toBe(
      ROW_FLAG.model
    );
  });

  it('rows that arrive later get instances; a released row loses its own', () => {
    const { sim, models, M, a, answerAll, rows } = withA();
    sim.assignProjectModel(SLOT.a.projectId, M);
    expect(models.instances(M).count).toBe(0);
    sim.setTimelineCell(a, timelineLookups);
    expect(models.instances(M).count).toBe(1);
    expect(rows.read(rowOf(rows, SLOT.a.projectId)).values.flags & ROW_FLAG.model).toBe(
      ROW_FLAG.model
    );
    answerAll();
    sim.takeSwaps(Infinity);
    sim.removeTimelineCell('tl-A');
    sim.takeSwaps(Infinity);
    expect(rows.rowOf(SLOT.a.projectId)).toBeUndefined();
    expect(models.instances(M).count).toBe(0);
  });

  it('history: a project model stands in for every slot setSlotProjects maps to it', () => {
    const { sim, rows, models, M, a } = withA();
    const s1 = slotOf(a, SLOT.a.projectId);
    const s2 = slotOf(a, SLOT.c.projectId);
    a.slotProjectIds[s1] = 'thing-1';
    a.slotProjectIds[s2] = 'thing-1#2';
    sim.setTimelineCell(a, timelineLookups);
    sim.assignProjectModel('P', M);
    expect(models.instances(M).count).toBe(0);
    sim.setSlotProjects(
      new Map([
        ['thing-1', 'P'],
        ['thing-1#2', 'P']
      ])
    );
    const want = [rowOf(rows, 'thing-1'), rowOf(rows, 'thing-1#2')].map(
      (r) => (r | MODEL_ROW_BIT) >>> 0
    );
    expect(
      instancesOf(models, M)
        .map((i) => i.lot)
        .sort()
    ).toEqual(want.sort());
    for (const k of ['thing-1', 'thing-1#2'])
      expect(rows.read(rowOf(rows, k)).values.flags & ROW_FLAG.model).toBe(ROW_FLAG.model);
    sim.setSlotProjects(null);
    expect(models.instances(M).count).toBe(0);
    expect(rows.read(rowOf(rows, 'thing-1')).values.flags & ROW_FLAG.model).toBe(0);
  });

  it("a project model waits for its pick parcel's centre", () => {
    const { sim, models, M, a } = withA();
    // (a)'s parts go to (c): the slot has no footprint, and no tile has reported its lot.
    const sa = slotOf(a, SLOT.a.projectId);
    const sc = slotOf(a, SLOT.c.projectId);
    for (let k = 0; k < a.partCount; k++) if (a.partSlot[k] === sa) a.partSlot[k] = sc;
    sim.setTimelineCell(a, timelineLookups);
    sim.assignProjectModel(SLOT.a.projectId, M);
    expect(models.instances(M).count).toBe(0);
    sim.noteCentre(SLOT.a.parcelId, SF);
    const inst = instancesOf(models, M);
    expect(inst).toHaveLength(1);
    expect(inst[0].u).toBeCloseTo(placeInstance(SF, {}, 0, FLAT).u, 2);
  });

  it("with no tile centre a model stands at its slot's footprint centroid until one comes (S4)", () => {
    const { sim, models, M, a } = withA();
    sim.setTimelineCell(a, timelineLookups);
    sim.assignProjectModel(SLOT.a.projectId, M);
    const mean = footprintMean(a, slotOf(a, SLOT.a.projectId));
    let inst = instancesOf(models, M);
    expect(inst).toHaveLength(1);
    expect(inst[0].u).toBeCloseTo(placeInstance(mean, {}, 0, FLAT).u, 2);
    expect(inst[0].v).toBeCloseTo(placeInstance(mean, {}, 0, FLAT).v, 2);
    sim.noteCentre(SLOT.a.parcelId, SF);
    inst = instancesOf(models, M);
    expect(inst).toHaveLength(1);
    expect(inst[0].u).toBeCloseTo(placeInstance(SF, {}, 0, FLAT).u, 2);
  });

  it('setConstructionModel instances every timeline row with a construction day', () => {
    const { sim, rows, models, M, a } = withA();
    sim.setTimelineCell(a, timelineLookups);
    sim.setTimelineCell(cellB(), timelineLookups);
    sim.setGeneratedCell(genPack('g1', 0, 3), null);
    const ids = [...a.slotProjectIds, ...cellB().slotProjectIds];
    const want = constructing(rows, ids);
    expect(want.length).toBeGreaterThan(0);
    expect(want.length).toBeLessThan(ids.length);
    sim.setConstructionModel(M);
    const lots = instancesOf(models, M).map((i) => i.lot);
    expect(lots.sort()).toEqual(
      want.map((p) => (rowOf(rows, p) | MODEL_ROW_BIT | MODEL_BUILD_BIT) >>> 0).sort()
    );
    // A row whose construction day goes open loses its instance; one that gains it gets one.
    const c = cellA();
    const s = slotOf(c, SLOT.a.projectId);
    c.slotStages[NS * s + STAGE_ORDER.indexOf('construction')] = NaN;
    sim.setTimelineCell(c, timelineLookups);
    expect(models.instances(M).count).toBe(want.length - 1);
    sim.setTimelineCell(cellA(), timelineLookups);
    expect(models.instances(M).count).toBe(want.length);
    sim.setConstructionModel(null);
    expect(models.instances(M).count).toBe(0);
  });

  it('forgetModel drops its project and construction instances and clears the flag', () => {
    const { sim, rows, models, M, a } = withA();
    sim.setTimelineCell(a, timelineLookups);
    sim.assignProjectModel(SLOT.a.projectId, M);
    sim.setConstructionModel(M);
    models.unregister(M);
    sim.forgetModel(M);
    expect(rows.read(rowOf(rows, SLOT.a.projectId)).values.flags & ROW_FLAG.model).toBe(0);
    // Nothing comes back with later rows or centres.
    sim.setTimelineCell(cellB(), timelineLookups);
    sim.noteCentre(SLOT.a.parcelId, SF);
    expect(models.instances(M).count).toBe(0);
    expect(() => sim.assignProjectModel(SLOT.a.projectId, M)).toThrow(/not registered/);
  });
});

describe('SimBuildings on the ground', () => {
  const files = { terrain: 't', ground: 'g' };
  /** Rises east, 1 in 5, over the fixtures' lots. */
  const grid = hillGrid((e) => 90 + e / 5, {
    at: [cellA().positions[0], cellA().positions[1]],
    spanM: 6000
  });
  const setupReady = () => {
    const ground = createMapGround(files);
    ground.arrive(grid);
    return setup(ground);
  };
  afterEach(() => vi.restoreAllMocks());

  it('holds a cell until the ground settles, then sends it once', () => {
    const ground = createMapGround(files);
    const { sim, port } = setup(ground);
    const cell = cellA();
    sim.setTimelineCell(cell, null);
    expect(port.posts).toHaveLength(0);
    expect(sim.pending).toBe(1);
    // a worker made again meanwhile gets none either
    sim.attach(port);
    expect(port.posts).toHaveLength(0);
    const repaints = port.repaints;
    ground.arrive(grid);
    expect(port.repaints).toBeGreaterThan(repaints);
    sim.takeSwaps(Infinity);
    expect(port.posts).toHaveLength(1);
    expect(port.cells()[0].partStand).toEqual(standsOf(grid, cell));
    // the ground going later sends nothing again
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    ground.fail('terrain failed');
    sim.takeSwaps(Infinity);
    expect(port.posts).toHaveLength(1);
  });

  it('sends only what is still wanted when the ground settles', () => {
    const ground = createMapGround(files);
    const { sim, port } = setup(ground);
    sim.setTimelineCell(cellA(), null);
    const moved = cellA();
    editRing(moved, 0);
    sim.setTimelineCell(moved, null);
    sim.setTimelineCell(cellB(), null);
    sim.removeTimelineCell('tl-B');
    ground.arrive(grid);
    sim.takeSwaps(Infinity);
    expect(port.cells().map((c) => c.key)).toEqual(['t:tl-A']);
    expect(port.cells()[0].positions).toEqual(moved.positions);
  });

  it('sends it flat when the ground fails', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const ground = createMapGround(files);
    const { sim, port } = setup(ground);
    sim.setTimelineCell(cellA(), null);
    ground.fail('ground: HTTP 404');
    sim.takeSwaps(Infinity);
    expect(port.cells()).toHaveLength(1);
    expect(port.cells()[0].partStand).toBeNull();
  });

  describe('a large queue held for the ground', () => {
    /** Cells of 0.3 to 0.5 of a step's parts each. */
    const many = makeSyntheticTimeline(
      3,
      Math.round(STAND_PARTS_PER_STEP * 1.2),
      Math.round(STAND_PARTS_PER_STEP / 10),
      false
    ).cells;
    const keys = many.map((c) => 't:' + c.cellId);
    const partsOf = new Map(many.map((c) => ['t:' + c.cellId, c.partCount]));
    const setupHeld = () => {
      const ground = createMapGround(files);
      const held = setup(ground);
      for (const cell of many) held.sim.setTimelineCell(cell, null);
      expect(held.port.posts).toHaveLength(0);
      return { ground, ...held };
    };
    /** Runs frames until none is asked for: what each sent. */
    const frames = (sim: SimBuildings, port: FakePort): string[][] => {
      const sent: string[][] = [];
      for (let asked = -1; asked !== port.repaints && sent.length < 100;) {
        asked = port.repaints;
        const before = port.cells().length;
        sim.takeSwaps(Infinity);
        const share = port.cells().slice(before);
        if (share.length) sent.push(share.map((c) => c.key));
      }
      return sent;
    };

    it('goes out a share a frame, in order, each cell once', () => {
      const { sim, port, ground } = setupHeld();
      ground.arrive(grid);
      expect(port.posts).toHaveLength(0);
      const sent = frames(sim, port);
      expect(sent.length).toBeGreaterThan(3);
      expect(sent.flat()).toEqual(keys);
      for (const share of sent)
        expect(share.reduce((n, key) => n + partsOf.get(key)!, 0)).toBeLessThanOrEqual(
          STAND_PARTS_PER_STEP
        );
      const asked = port.repaints;
      sim.takeSwaps(Infinity);
      expect(port.repaints).toBe(asked);
    });

    it('sends a cell replaced or removed meanwhile only as it is now', () => {
      const { sim, port, ground } = setupHeld();
      ground.arrive(grid);
      sim.takeSwaps(Infinity);
      expect(port.cells().length).toBeLessThan(many.length - 2);
      const moved = structuredClone(many.at(-1)!);
      editRing(moved, 0);
      sim.setTimelineCell(moved, null);
      sim.removeTimelineCell(many.at(-2)!.cellId);
      frames(sim, port);
      expect(port.cells().map((c) => c.key)).toEqual([...keys.slice(0, -2), keys.at(-1)]);
      expect(port.cells().at(-1)!.positions).toEqual(moved.positions);
    });

    it('sends a preview made while it waits, as last given', () => {
      const { sim, port, ground } = setupHeld();
      sim.setPreview({ pack: genPack('p', 0, 2), opacity: 0.5 });
      ground.arrive(grid);
      sim.takeSwaps(Infinity);
      const pack = genPack('p', 0, 4);
      sim.setPreview({ pack, opacity: 0.5 });
      frames(sim, port);
      expect(port.cells().map((c) => c.key)).toEqual([...keys, 'preview']);
      const previews = port.cells().filter((c) => c.key === 'preview');
      expect(previews.map((c) => c.partStand)).toEqual([standsOf(grid, pack)]);
    });

    it('goes to a worker made while it goes out whole, a share a frame', () => {
      const { sim, port, ground } = setupHeld();
      ground.arrive(grid);
      sim.takeSwaps(Infinity);
      const first = port.cells().length;
      // the map is gone, and nothing is measured for no one
      sim.attach(null);
      sim.takeSwaps(Infinity);
      const next = new FakePort();
      sim.attach(next);
      expect(next.repaints).toBeGreaterThan(0);
      const sent = frames(sim, next);
      expect(port.cells()).toHaveLength(first);
      expect(sent.length).toBeGreaterThan(2);
      expect(sent.flat()).toEqual(keys);
    });
  });

  it('counts the parts of a cell whose ground is still to be read', () => {
    const ground = createMapGround(files);
    const { sim } = setup(ground);
    const cell = cellA();
    expect(sim.partsToStand(cell)).toBe(0);
    ground.arrive(grid);
    sim.takeSwaps(Infinity);
    expect(sim.partsToStand(cell)).toBe(cell.partCount);
    sim.setTimelineCell(cell, null);
    expect(sim.partsToStand(cellA())).toBe(0);
    const next = cellA();
    editRing(next, 0);
    expect(sim.partsToStand(next)).toBe(next.partSlot.filter((s) => s === 0).length);
    // a part with its ground stored reads none
    const stored = cellB();
    stored.partGroundM = new Float32Array(2 * stored.partCount).fill(NaN);
    stored.partGroundM.set([50, 46]);
    expect(sim.partsToStand(stored)).toBe(stored.partCount - 1);
    expect(setup().sim.partsToStand(cell)).toBe(0);
  });

  it('drops a cell whose stands cannot be worked out, and sends the ones after it', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const bad = cellA();
    bad.positions[0] = NaN;
    const after = cellB();
    const ground = createMapGround(files);
    const { sim, port, rows, answerAll } = setup(ground);
    const calls: string[] = [];
    sim.setTimelineCell(bad, null);
    sim.setGeneratedCell(genPack('g1', 0, 2), null, () => calls.push('g1'));
    sim.setTimelineCell(after, null);
    ground.arrive(grid);
    sim.takeSwaps(Infinity);
    expect(port.cells().map((c) => c.key)).toEqual(['g:g1', 't:tl-B']);
    expect(sim.pending).toBe(2);
    expect(rows.rowOf(SLOT.a.projectId)).toBeUndefined();
    expect(warn.mock.calls).toEqual([[expect.stringContaining('sim cell t:tl-A failed to mesh')]]);
    answerAll();
    sim.takeSwaps(Infinity);
    expect(calls).toEqual(['g1']);
    // and with the ground in: the call that gives it does not throw
    expect(() => sim.setTimelineCell(bad, null)).not.toThrow();
    expect(sim.pending).toBe(0);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('stands /p’s cells and the preview too, and sends a new worker the same', () => {
    const { sim, port } = setupReady();
    const pack = genPack('g1', 0, 4);
    sim.setGeneratedCell(pack, null);
    sim.setPreview({ pack, opacity: 0.5 });
    const want = standsOf(grid, pack);
    expect(port.cells().map((c) => c.partStand)).toEqual([want, want]);
    sim.attach(port);
    expect(port.cells().map((c) => c.partStand)).toEqual([want, want, want, want]);
  });

  it('does not measure an unchanged slot again', () => {
    const { sim, port } = setupReady();
    const under = vi.spyOn(codec, 'groundUnder');
    const cell = cellA();
    sim.setTimelineCell(cell, null);
    expect(under).toHaveBeenCalledTimes(cell.partCount);
    under.mockClear();
    // the next revision: one slot has another shape, and the table another order
    const next = reorder(
      cellA(),
      cellA()
        .parcelIds.map((_, s) => s)
        .reverse()
    );
    const s = slotOf(next, SLOT.a.projectId);
    editRing(next, s);
    sim.setTimelineCell(next, null);
    expect(under).toHaveBeenCalledTimes(next.partSlot.filter((of) => of === s).length);
    under.mockRestore();
    expect(port.cells()[1].partStand).toEqual(standsOf(grid, next));
    // nor what the preview showed when it is built
    const pack = genPack('g1', 0, 4);
    sim.setPreview({ pack, opacity: 0.5 });
    const again = vi.spyOn(codec, 'groundUnder');
    sim.setPreview(null);
    sim.setGeneratedCell(genPack('g1', 0, 4), null);
    expect(again).not.toHaveBeenCalled();
  });

  it('standsOf is null while the map is flat or the ground on its way', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const ground = createMapGround(files);
    const { sim } = setup(ground);
    const cell = cellA();
    expect(sim.standsOf(cell)).toBeNull();
    ground.arrive(grid);
    expect(sim.standsOf(cell)).toEqual(standsOf(grid, cell));
    expect(sim.standsOf(genPack('g1', 0, 4))).toEqual(standsOf(grid, genPack('g1', 0, 4)));
    ground.fail('terrain failed');
    expect(sim.standsOf(cell)).toBeNull();
    expect(setup().sim.standsOf(cell)).toBeNull();
  });

  it('tells once when the last cell that waited has gone out', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(setup().sim.waiting).toBe(false);
    for (const settle of [
      (g: MapGroundOwner) => g.arrive(grid),
      (g: MapGroundOwner) => g.fail('ground: HTTP 404')
    ]) {
      const ground = createMapGround(files);
      const { sim, port } = setup(ground);
      const calls: string[] = [];
      sim.onSent(() => calls.push(`a ${port.cells().length} ${sim.waiting}`));
      sim.onSent(() => calls.push('b'))();
      sim.setTimelineCell(cellA(), null);
      expect(sim.waiting).toBe(true);
      settle(ground);
      expect(calls).toEqual([]);
      for (let i = 0; i < 3; i++) sim.takeSwaps(Infinity);
      expect(calls).toEqual(['a 1 false']);
    }
  });

  it('keeps the stands of a cell it holds', () => {
    const { sim } = setupReady();
    const cell = cellA();
    sim.setTimelineCell(cell, null);
    expect(sim.standsOf(cell)).toBe(sim.standsOf(cell));
    // the same shapes given again are stood in the call that gives them
    const again = cellA();
    sim.setTimelineCell(again, null);
    expect(sim.standsOf(again)).toEqual(sim.standsOf(cell));
  });

  it('re-meshes a project whose stored ground changes, and only that', () => {
    const { sim, port, answerAll } = setupReady();
    const stored = (m: number): TimedPackedCell => {
      const c = cellA();
      c.partGroundM = new Float32Array(2 * c.partCount).fill(NaN);
      c.partGroundM.set([m, m - 4]);
      return c;
    };
    sim.setTimelineCell(stored(50), null);
    expect([...port.cells()[0].partStand!.subarray(0, 2)]).toEqual([50, 36]);
    answerAll();
    sim.takeSwaps(Infinity);
    sim.setTimelineCell(stored(50), null);
    expect(port.cells()).toHaveLength(1);
    sim.setTimelineCell(stored(51), null);
    expect(port.cells()).toHaveLength(2);
    expect([...port.cells()[1].partStand!.subarray(0, 2)]).toEqual([51, 37]);
  });

  describe('stage models', () => {
    /** The project's model is 4 m across; the crane reaches 60 m further downhill. */
    const small = scaled(syntheticModel(100), 0.1, 0);
    const crane = scaled(syntheticModel(100), 0.1, -60);
    function scaled(mesh: ReturnType<typeof syntheticModel>, by: number, eastM: number) {
      const positions = mesh.positions.map((v, i) => v * by + (i % 3 === 0 ? eastM : 0));
      return { ...mesh, positions };
    }
    const stand = (mesh: typeof small, at: [number, number], bearingDeg = 0) => {
      const s = standOfModel(grid, mesh, at, { bearingDeg });
      return { baseM: Math.fround(s.baseM), footM: Math.fround(s.footM) };
    };
    const of = (t: ReturnType<typeof setup>, model: ModelId, row: number) =>
      instancesOf(t.models, model).find((i) => (i.lot & 0xffff) === row)!;

    it('gives a project model and its construction model one base', () => {
      const t = setupReady();
      const a = cellA();
      t.sim.setTimelineCell(a, timelineLookups);
      const P = t.models.register(small);
      const C = t.models.register(crane);
      t.sim.setConstructionModel(C);
      const mean = footprintMean(a, slotOf(a, SLOT.a.projectId));
      const row = rowOf(t.rows, SLOT.a.projectId);
      const alone = stand(crane, mean);
      expect(of(t, C, row)).toMatchObject(alone);

      t.sim.assignProjectModel(SLOT.a.projectId, P, { bearingDeg: 30 });
      const project = stand(small, mean, 30);
      expect(project.baseM - alone.baseM).toBeGreaterThan(5);
      expect(of(t, P, row)).toMatchObject(project);
      // one base, and no gap under the crane, which reaches lower ground
      expect(of(t, C, row)).toMatchObject({ baseM: project.baseM, footM: alone.footM });

      // the lot's tile centre moves both
      const centre: [number, number] = [mean[0] + 5e-4, mean[1]];
      t.sim.noteCentre(SLOT.a.parcelId, centre);
      const moved = stand(small, centre, 30);
      expect(moved.baseM).toBeGreaterThan(project.baseM + 5);
      expect(of(t, P, row)).toMatchObject(moved);
      expect(of(t, C, row)).toMatchObject({
        baseM: moved.baseM,
        footM: stand(crane, centre).footM
      });

      t.centres.set(SLOT.a.parcelId, centre);
      t.sim.removeProjectModel(SLOT.a.projectId);
      expect(of(t, C, row)).toMatchObject(stand(crane, centre));
    });

    it('puts the construction model back at its own anchor when the project’s model goes', () => {
      const t = setupReady();
      const a = cellA();
      t.sim.setTimelineCell(a, timelineLookups);
      // its lowest vertices 2 m over its origin, 3 m wide of it
      const raised = {
        ...small,
        positions: small.positions.map((v, i) => v + [3, 0, 2][i % 3])
      };
      const P = t.models.register(raised);
      const C = t.models.register(crane);
      t.sim.setConstructionModel(C);
      const row = rowOf(t.rows, SLOT.a.projectId);
      const before = of(t, C, row);
      const mean = footprintMean(a, slotOf(a, SLOT.a.projectId));
      const anchor: [number, number] = [mean[0] + 5e-4, mean[1]];
      t.sim.assignProjectModel(SLOT.a.projectId, P, { anchor });
      expect(of(t, P, row)).toMatchObject(stand(raised, anchor));
      expect(of(t, C, row).u).toBeCloseTo(placeInstance(anchor, {}, 0, FLAT).u, 2);
      expect(of(t, C, row).u).not.toBeCloseTo(before.u, 0);
      t.sim.removeProjectModel(SLOT.a.projectId);
      expect(t.models.instances(P).count).toBe(0);
      expect(of(t, C, row)).toEqual(before);
    });

    it('stands models placed before the ground came, and none taken back', () => {
      const ground = createMapGround(files);
      const t = setup(ground);
      t.sim.setTimelineCell(cellA(), timelineLookups);
      const M = t.models.register(small);
      t.sim.assignProjectModel(SLOT.a.projectId, M);
      t.sim.assignProjectModel(SLOT.c.projectId, M);
      t.sim.removeProjectModel(SLOT.c.projectId);
      expect(t.models.instances(M).count).toBe(0);
      ground.arrive(grid);
      t.models.placeShare();
      const [only, ...rest] = instancesOf(t.models, M);
      expect(rest).toEqual([]);
      const a = cellA();
      expect(only).toMatchObject(stand(small, footprintMean(a, slotOf(a, SLOT.a.projectId))));
    });

    it('a date change reads no ground for the models', () => {
      const t = setupReady();
      const a = cellA();
      t.sim.setTimelineCell(a, timelineLookups);
      t.sim.assignProjectModel(SLOT.a.projectId, t.models.register(small));
      const under = vi.spyOn(codec, 'groundUnder');
      shiftDates(a, slotOf(a, SLOT.a.projectId), 5);
      t.sim.setTimelineCell(a, timelineLookups);
      t.models.placeShare();
      expect(under).not.toHaveBeenCalled();
    });
  });

  describe('lot looks', () => {
    const at: [number, number] = [cellA().positions[0], cellA().positions[1]];
    const looks = () =>
      lotLooksOf([
        { kind: LOT_LOOK.before, ring: squareLot(at, 20) },
        { kind: LOT_LOOK.cleared, ring: squareLot(at, 20, 30) },
        { kind: LOT_LOOK.stalledFloors, ring: squareLot(at, 20, 60), topM: floorsTopM(2) }
      ]);

    it('waits for the ground, then goes out on it once', () => {
      const ground = createMapGround(files);
      const { sim, port } = setup(ground);
      sim.setLotLooks(looks());
      expect(sim.pending).toBe(1);
      sim.attach(port);
      expect(port.posts).toHaveLength(0);
      ground.arrive(grid);
      expect(port.posts).toHaveLength(0);
      sim.takeSwaps(Infinity);
      sim.takeSwaps(Infinity);
      expect(port.looks()).toHaveLength(1);
      const want = lookStands(looks(), grid);
      expect([...port.looks()[0].stand!]).toEqual([...want.subarray(2, 6)]);
    });

    it('sends only the last ones given while it waits, and none once cleared', () => {
      const ground = createMapGround(files);
      const { sim, port } = setup(ground);
      sim.setLotLooks(looks());
      const last = lotLooksOf([{ kind: LOT_LOOK.slab, ring: squareLot(at, 10) }]);
      sim.setLotLooks(last);
      ground.arrive(grid);
      sim.takeSwaps(Infinity);
      expect(port.looks().map((l) => [...l.kind])).toEqual([[LOT_LOOK.slab]]);

      const other = createMapGround(files);
      const cleared = setup(other);
      cleared.sim.setLotLooks(looks());
      cleared.sim.setLotLooks(null);
      other.arrive(grid);
      cleared.sim.takeSwaps(Infinity);
      expect(cleared.port.posts).toHaveLength(0);
    });

    it('takes a frame of its own after the cells held with it', () => {
      const ground = createMapGround(files);
      const { sim, port } = setup(ground);
      const { cells } = makeSyntheticTimeline(3, STAND_PARTS_PER_STEP, 500, false);
      for (const cell of cells) sim.setTimelineCell(cell, null);
      sim.setLotLooks(looks());
      ground.arrive(grid);
      const sent: string[][] = [];
      for (let i = 0; i < 20 && port.looks().length === 0; i++) {
        const before = port.posts.length;
        sim.takeSwaps(Infinity);
        sent.push(port.posts.slice(before).map((p) => p.m.type));
      }
      expect(port.cells()).toHaveLength(cells.length);
      expect(sent.at(-1)).toEqual(['looks']);
    });

    it('sends them flat when the ground fails, and with no ground at all', () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const ground = createMapGround(files);
      const { sim, port } = setup(ground);
      sim.setLotLooks(looks());
      ground.fail('ground: HTTP 404');
      sim.takeSwaps(Infinity);
      expect(port.looks().map((l) => l.stand)).toEqual([null]);
      const flat = setup();
      flat.sim.setLotLooks(looks());
      expect(flat.port.looks()[0].stand).toBeNull();
    });

    it('gives each record’s texels the ground at its gate point', () => {
      const { sim, port, answerLooks } = setupReady();
      const l = looks();
      sim.setLotLooks(l);
      answerLooks(port.looks()[0]);
      const { records } = sim.looks()!;
      for (const r of [1, 2])
        expect(records[8 * r + 7]).toBeCloseTo(
          codec.groundAt(grid, l.anchor[2 * r], l.anchor[2 * r + 1]),
          4
        );
    });

    it('drops looks whose stands cannot be worked out', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { sim, port } = setupReady();
      const bad = looks();
      bad.positions[2 * bad.startIndices[2]] = NaN;
      expect(() => sim.setLotLooks(bad)).not.toThrow();
      expect(port.looks()).toHaveLength(0);
      expect(sim.pending).toBe(0);
      expect(warn).toHaveBeenCalledTimes(1);
    });
  });
});
