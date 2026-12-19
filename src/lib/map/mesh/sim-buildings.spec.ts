import { describe, expect, it, vi } from 'vitest';
import { timelineSmall, SLOT } from '../fixtures/timeline-small';
import { timelineLookups } from '../fixtures/timeline-lookups';
import { TYPOLOGY_ORDER, type TimedPackedCell } from '../types';
import { STAGE_ORDER } from '$lib/timelapse/types';
import { typicalDays } from '../timelapse/encode';
import { LotDays } from './lot-days';
import { ModelRegistry } from './models';
import { ProjectRowStore } from './project-rows';
import { LotRegistry } from './registry';
import { meshSimCell } from './sim-build';
import { shapeKeys, SimBuildings, type SimPort } from './sim-buildings';
import { revisionsOf } from './project-rows';
import type { SimCellInput, ToWorker } from './types';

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
  /** The simCell inputs posted, in order. */
  cells(): SimCellInput[] {
    return this.posts.flatMap((p) => (p.m.type === 'simCell' ? [p.m.cell] : []));
  }
}

function setup() {
  const registry = new LotRegistry();
  const rows = new ProjectRowStore();
  const lotDays = new LotDays(registry);
  let now = 1000;
  const sim = new SimBuildings({
    registry,
    rows,
    lotDays,
    models: new ModelRegistry(),
    centreOf: () => null,
    now: () => now
  });
  const port = new FakePort();
  sim.attach(port);
  /** Answers a posted cell with its real mesh. */
  const answer = (cell: SimCellInput) => sim.onWorker({ type: 'simCell', mesh: meshSimCell(cell) });
  const answerAll = () => port.cells().forEach(answer);
  const setNow = (ms: number) => (now = ms);
  return { registry, rows, lotDays, sim, port, answer, answerAll, setNow };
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
