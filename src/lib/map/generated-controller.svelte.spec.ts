import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Layer } from '@deck.gl/core';
import { PathLayer, ScatterplotLayer } from '@deck.gl/layers';
import { generateDetailed } from '$lib/generator/generate';
import { compositionParcel } from '$lib/generator/fixtures/composition-parcel';
import { drawVariety } from '$lib/generator/variety';
import { drawComposition } from '$lib/generator/composition-variety';
import type { GeneratedBuilding } from '$lib/generator';
import type { ParcelRecord } from '$lib/data/parcel';
import { GeneratedController, RISE_MS } from './generated-controller';
import { NO_RISE } from './mesh/project-rows';
import { emptyPack, packCell } from './pack';
import { appearanceColor } from './appearance';
import { TYPOLOGY_ORDER, type GeneratedUpdate, type PackedCell } from './types';
import { makeFakeDeps, type FakeDeps } from './test/fake-deps';
import { makeSyntheticCity } from './test/synthetic-city';
import { BG_STYLE, harness, idle, nextFrame, type Harness } from './test/real-deck';
import genJson from './fixtures/generated-small.json';
import parcelsJson from './fixtures/parcels-small.json';

const gen = genJson as unknown as GeneratedBuilding[];
const parcels = parcelsJson as unknown as ParcelRecord[];

function packOf(cellId: string, from: number, to: number): PackedCell {
  return packCell(
    cellId,
    gen
      .slice(from, to)
      .map((b, i) => ({ building: b, existingUnits: parcels[from + i].existingUnits }))
  );
}
const ids = (p: PackedCell) => p.parcelIds;
const layerIds = (f: FakeDeps) => f.lastLayers.map((l) => l.id);
const layerById = (f: FakeDeps, id: string) => f.lastLayers.find((l) => l.id === id);
const beforeIdOf = (l: Layer) => (l.props as { beforeId?: string }).beforeId;

function upd(revision: number, partial: Partial<GeneratedUpdate> = {}): GeneratedUpdate {
  return { revision, cells: [], removedCells: [], hide: { add: [], remove: [] }, ...partial };
}

/** Rev 0: cell A holds fixtures 0-5 settled; cell B holds 6-11 settled. */
function snapshot0(): GeneratedUpdate {
  const a = packOf('A', 0, 6),
    b = packOf('B', 6, 12);
  return upd(0, {
    cells: [
      { settled: a, rising: null },
      { settled: b, rising: null }
    ],
    hide: { add: [...ids(a), ...ids(b)], remove: [] }
  });
}

/** Rev n: cell A = fixtures 0-2 settled + 3-5 rising. */
function riseA(revision: number): GeneratedUpdate {
  const s = packOf('A', 0, 3),
    r = packOf('A', 3, 6);
  return upd(revision, { cells: [{ settled: s, rising: r }] });
}

/** Turn every cell of a synthetic snapshot into a rising cell of an incremental update. */
function asIncremental(u: GeneratedUpdate, revision: number): GeneratedUpdate {
  return {
    revision,
    cells: u.cells.map((c) => ({ settled: emptyPack(c.settled.cellId), rising: c.settled })),
    removedCells: [],
    hide: { add: [...u.hide.add], remove: [] }
  };
}

/** A generated row's rise start (NO_RISE when it does not rise). */
const riseOf = (f: FakeDeps, parcelId: string) =>
  f.runtime.rows.read(f.runtime.rows.rowOf('gen:' + parcelId)!).values.riseStartMs;
const drawnIds = (f: FakeDeps) => [...f.drawn()].sort();
const sorted = (xs: Iterable<string>) => [...xs].sort();

describe('GeneratedController (fake deps)', () => {
  it('a generated cell goes to SimBuildings; its hide adds apply when its mesh swaps', () => {
    const f = makeFakeDeps();
    f.hold = true;
    const c = new GeneratedController(f, 'light');
    const snap = snapshot0();
    c.apply(snap);
    expect(f.posted.map((p) => p.key)).toEqual(['g:A', 'g:B']);
    expect(f.replaced.size).toBe(0);
    expect(c.hidden.size).toBe(0);
    // No deck building layers: the mesh draws them.
    expect(layerIds(f)).toEqual([]);
    // A swaps in; the slice's hides ride with its last cell, B, still meshing.
    f.answer((p) => p.key === 'g:A');
    f.swap();
    expect(drawnIds(f)).toEqual(['A']);
    expect(f.replaced.size).toBe(0);
    expect(c.debugSnapshot().pending).toBe(1);
    f.answer();
    f.swap();
    expect(drawnIds(f)).toEqual(['A', 'B']);
    expect(sorted(f.replaced)).toEqual(sorted(snap.hide.add));
    expect(sorted(c.hidden)).toEqual(sorted(snap.hide.add));
    expect(c.debugSnapshot()).toMatchObject({
      revision: 0,
      cells: 2,
      parts: snap.cells[0].settled.partCount + snap.cells[1].settled.partCount,
      pending: 0,
      rising: 0,
      layerIds: []
    });
  });

  it('a rise stamps its rising slots and repaints until RISE_MS, with no layer clone', () => {
    const f = makeFakeDeps();
    const c = new GeneratedController(f, 'light');
    c.apply(snapshot0());
    f.swap();
    f.time = 1000;
    const u = riseA(1);
    c.apply(u);
    // Marked rising, not drawn yet: its rise has not started.
    expect(c.debugSnapshot().rising).toBe(1);
    expect(f.sim.rising).toBe(false);
    const emits = f.layerHistory.length;
    f.time = 1050;
    f.swap();
    for (const p of u.cells[0].settled.parcelIds) expect(riseOf(f, p)).toBe(NO_RISE);
    // The rise starts at the swap, where it is first drawn.
    for (const p of u.cells[0].rising!.parcelIds) expect(riseOf(f, p)).toBe(1050);
    expect(f.sim.rising).toBe(true);
    f.time = 1050 + RISE_MS - 1;
    expect(c.debugSnapshot().rising).toBe(1);
    expect(f.sim.rising).toBe(true);
    f.time = 1050 + RISE_MS;
    expect(c.debugSnapshot().rising).toBe(0);
    expect(f.sim.rising).toBe(false);
    // The mesh layer repaints while SimBuildings is rising; the controller asks for no frames and
    // emits no layer.
    expect(f.pendingFrames()).toBe(0);
    expect(f.layerHistory.length).toBe(emits);
    expect(c.debugSnapshot().parts).toBe(
      packOf('A', 0, 6).partCount + packOf('B', 6, 12).partCount
    );
  });

  it('reduced motion stamps no rise', () => {
    const f = makeFakeDeps();
    f.reduced = true;
    const c = new GeneratedController(f, 'light');
    c.apply(snapshot0());
    f.swap();
    const u = riseA(1);
    c.apply(u);
    expect(c.debugSnapshot().rising).toBe(0);
    f.swap();
    for (const p of [...u.cells[0].settled.parcelIds, ...u.cells[0].rising!.parcelIds])
      expect(riseOf(f, p)).toBe(NO_RISE);
    expect(f.sim.rising).toBe(false);
    expect(f.pendingFrames()).toBe(0);
  });

  it('mid-rise touch: the next revision draws the old rise at full height and starts its own', () => {
    const f = makeFakeDeps();
    const c = new GeneratedController(f, 'light');
    c.apply(snapshot0());
    f.swap();
    f.time = 0;
    c.apply(riseA(1));
    f.swap();
    f.time = 100;
    const s2 = packOf('A', 0, 4);
    const r2 = packOf('A', 4, 6);
    c.apply(upd(2, { cells: [{ settled: s2, rising: r2 }] }));
    f.swap();
    for (const p of s2.parcelIds) expect(riseOf(f, p)).toBe(NO_RISE);
    for (const p of r2.parcelIds) expect(riseOf(f, p)).toBe(100);
    expect(c.debugSnapshot().rising).toBe(1);
    f.time = 100 + RISE_MS;
    expect(c.debugSnapshot().rising).toBe(0);
    expect(c.debugSnapshot().parts).toBe(
      packOf('A', 0, 6).partCount + packOf('B', 6, 12).partCount
    );
  });

  it('mid-rise removal: removedCells drops a rising cell', () => {
    const f = makeFakeDeps();
    const c = new GeneratedController(f, 'light');
    c.apply(snapshot0());
    f.swap();
    c.apply(riseA(1));
    f.time = 100;
    f.swap();
    c.apply(upd(2, { removedCells: ['A'] }));
    f.swap();
    expect(drawnIds(f)).toEqual(['B']);
    expect(c.debugSnapshot()).toMatchObject({ cells: 1, rising: 0, pending: 0 });
  });

  it('reduced motion is checked live per update', () => {
    const f = makeFakeDeps();
    const c = new GeneratedController(f, 'light');
    c.apply(snapshot0());
    f.reduced = true;
    c.apply(riseA(1));
    expect(c.debugSnapshot().rising).toBe(0);
    f.reduced = false;
    c.apply(riseA(2));
    expect(c.debugSnapshot().rising).toBe(1);
    f.reduced = true;
    c.apply(riseA(3)); // replaces rev 2's cell without a rise
    expect(c.debugSnapshot().rising).toBe(0);
    f.swap();
    for (const p of packOf('A', 0, 6).parcelIds) expect(riseOf(f, p)).toBe(NO_RISE);
  });

  it('C6: a revision gap resyncs; revision 0 replaces everything', () => {
    const f = makeFakeDeps();
    const c = new GeneratedController(f, 'light');
    c.apply(snapshot0());
    f.swap();
    const posts = f.posted.length;
    c.apply(riseA(2));
    expect(f.resyncCount).toBe(1);
    expect(f.posted.length).toBe(posts);
    c.apply(riseA(1)); // starts a rise
    const p = packOf('C', 0, 2);
    c.apply(
      upd(0, {
        cells: [{ settled: p, rising: packOf('C', 2, 3) }],
        hide: { add: ids(p), remove: [] }
      })
    );
    f.swap();
    expect(drawnIds(f)).toEqual(['C']);
    expect(sorted(c.hidden)).toEqual(sorted(ids(p)));
    expect(sorted(f.replaced)).toEqual(sorted(ids(p)));
    expect(c.debugSnapshot()).toMatchObject({ revision: 0, rising: 0, pending: 0 });

    const g = makeFakeDeps();
    new GeneratedController(g, 'light').apply(riseA(5));
    expect(g.resyncCount).toBe(1);
    expect(g.posted).toHaveLength(0);
  });

  it("a snapshot keeps the lots it still hides and voids the old revisions' swap hooks", () => {
    const f = makeFakeDeps();
    const c = new GeneratedController(f, 'light');
    const snap = snapshot0();
    c.apply(snap);
    f.swap();
    f.hold = true;
    // Rev 1 erases B, but its mesh has not swapped when the snapshot comes.
    const bIds = ids(snap.cells[1].settled);
    c.apply(upd(1, { removedCells: ['B'], hide: { add: [], remove: bIds } }));
    expect(sorted(f.replaced)).toEqual(sorted(snap.hide.add));
    f.events.length = 0;
    const a = packOf('A', 0, 6);
    c.apply(upd(0, { cells: [{ settled: a, rising: null }], hide: { add: ids(a), remove: [] } }));
    // B's lots are restored now (B's removal goes in the same frames); A's stay hidden throughout.
    expect(f.events.filter((e) => e[0] === 'clearReplaced').map((e) => e[1])).toEqual(
      [...bIds].filter((id) => !ids(a).includes(id))
    );
    f.answer();
    f.swap();
    expect(drawnIds(f)).toEqual(['A']);
    expect(sorted(f.replaced)).toEqual(sorted(ids(a)));
    expect(sorted(c.hidden)).toEqual(sorted(ids(a)));
  });

  it('snapshot mid-slice drops pending slices', () => {
    const f = makeFakeDeps();
    const c = new GeneratedController(f, 'light');
    c.apply(upd(0));
    const big = asIncremental(makeSyntheticCity(3, 5000, 1000)[0], 1);
    c.apply(big);
    expect(f.pendingFrames()).toBe(1);
    const snap = snapshot0();
    c.apply(snap);
    for (let t = 16; t < 2000; t += 16) f.flushFrame(t);
    expect(sorted(c.hidden)).toEqual(sorted(snap.hide.add));
    expect(sorted(f.replaced)).toEqual(sorted(snap.hide.add));
    expect(drawnIds(f)).toEqual(['A', 'B']);
  });

  it('slicing: one slice per frame; never hides before its mesh is drawn', () => {
    const f = makeFakeDeps();
    const c = new GeneratedController(f, 'light');
    c.apply(upd(0));
    const big = asIncremental(makeSyntheticCity(4, 5000, 1000)[0], 1);
    expect(big.cells).toHaveLength(5);
    const cellOf = new Map<string, string>();
    for (const x of big.cells)
      for (const id of x.rising!.parcelIds) cellOf.set(id, x.rising!.cellId);
    const check = () => {
      const drawn = f.drawn();
      for (const id of f.replaced) expect(drawn.has(cellOf.get(id) ?? 'A')).toBe(true);
    };
    f.events.length = 0;
    c.apply(big);
    expect(f.replaced.size).toBe(0);
    f.swap();
    expect(f.replaced.size).toBe(2000);
    check();
    // rev 2 arrives mid-drain: it must queue behind rev 1's slices
    const r2 = riseA(2);
    r2.hide.add = ids(r2.cells[0].settled);
    c.apply(r2);
    expect(f.posted.map((p) => p.key)).not.toContain('g:A');
    f.flushFrame(16);
    expect(f.replaced.size).toBe(4000);
    check();
    f.flushFrame(32);
    expect(f.replaced.size).toBe(5000);
    expect(f.drawn().has('A')).toBe(false);
    check();
    f.flushFrame(48);
    expect(f.replaced.size).toBe(5000 + r2.hide.add.length);
    expect(f.drawn().has('A')).toBe(true);
    const setOrder = f.events.filter((e) => e[0] === 'setReplaced').map((e) => e[1]);
    expect(setOrder.slice(-r2.hide.add.length)).toEqual(r2.hide.add);
  });

  /** Every drawn cell's replacing parcels are hidden, and no undrawn cell's parcels are. */
  function checkCoLocated(f: FakeDeps, cellOf: Map<string, string>) {
    const drawn = f.drawn();
    for (const [id, cellId] of cellOf) expect(f.replaced.has(id)).toBe(drawn.has(cellId));
  }

  it('F1: a whole-city erase restores each building in the frame its cell disappears', () => {
    const f = makeFakeDeps();
    const c = new GeneratedController(f, 'light');
    const snap = makeSyntheticCity(11, 15_000, 1500)[0];
    expect(snap.cells).toHaveLength(10);
    const cellOf = new Map<string, string>();
    for (const x of snap.cells)
      for (const id of x.settled.parcelIds) cellOf.set(id, x.settled.cellId);
    c.apply(snap);
    f.swap();
    for (let t = 16; f.pendingFrames() > 0; t += 16) f.flushFrame(t);
    checkCoLocated(f, cellOf);
    c.apply(
      upd(1, {
        removedCells: snap.cells.map((x) => x.settled.cellId),
        hide: { add: [], remove: [...snap.hide.add] }
      })
    );
    checkCoLocated(f, cellOf);
    f.swap();
    let frames = 0;
    checkCoLocated(f, cellOf);
    for (let t = 1000; f.pendingFrames() > 0; t += 16, frames++) {
      f.flushFrame(t);
      checkCoLocated(f, cellOf);
    }
    expect(frames).toBeGreaterThanOrEqual(4); // 10 cells, 2 per slice (3000 ids ≥ SLICE_IDS)
    expect(drawnIds(f)).toEqual([]);
    expect(f.replaced.size).toBe(0);
    expect(c.hidden.size).toBe(0);
  });

  it('F1: a typology repaint (no hide ids) sends at most 4 cells per frame', () => {
    const f = makeFakeDeps();
    const c = new GeneratedController(f, 'light');
    const snap = makeSyntheticCity(12, 15_000, 1500)[0];
    c.apply(snap);
    for (let t = 16; f.pendingFrames() > 0; t += 16) f.flushFrame(t);
    const before = f.posted.length;
    const repaint = makeSyntheticCity(12, 15_000, 1500)[0];
    c.apply({ ...repaint, revision: 1, hide: { add: [], remove: [] } });
    const counts = [f.posted.length - before];
    for (let t = 1000; f.pendingFrames() > 0; t += 16) {
      f.flushFrame(t);
      counts.push(f.posted.length - before);
    }
    expect(counts).toEqual([4, 8, 10]);
    f.swap();
    expect(f.replaced.size).toBe(15_000);
  });

  it('F1: an erase queued behind its own unapplied install still restores with the cell', () => {
    const f = makeFakeDeps();
    const c = new GeneratedController(f, 'light');
    c.apply(upd(0));
    const big = asIncremental(makeSyntheticCity(13, 15_000, 1500)[0], 1);
    const cellOf = new Map<string, string>();
    for (const x of big.cells)
      for (const id of x.rising!.parcelIds) cellOf.set(id, x.rising!.cellId);
    c.apply(big);
    // rev 2 arrives before rev 1 has drained: membership comes from rev 1, not the drawn cells.
    c.apply(
      upd(2, {
        removedCells: big.cells.map((x) => x.rising!.cellId),
        hide: { add: [], remove: [...big.hide.add] }
      })
    );
    f.swap();
    checkCoLocated(f, cellOf);
    for (let t = 16; f.pendingFrames() > 0 && t < 10_000; t += 16) {
      f.flushFrame(t);
      checkCoLocated(f, cellOf);
    }
    expect(drawnIds(f)).toEqual([]);
    expect(f.replaced.size).toBe(0);
  });

  it("removal: removedCells and hide.remove apply with the removal's swap", () => {
    const f = makeFakeDeps();
    const c = new GeneratedController(f, 'light');
    const snap = snapshot0();
    c.apply(snap);
    f.swap();
    const removeIds = ids(snap.cells[1].settled);
    c.apply(upd(1, { removedCells: ['B'], hide: { add: [], remove: removeIds } }));
    // Until the removal swaps, B is drawn and its lots stay cleared.
    expect(drawnIds(f)).toEqual(['A', 'B']);
    for (const id of removeIds) expect(f.replaced.has(id)).toBe(true);
    f.events.length = 0;
    f.swap();
    // The lots come back in the takeSwaps that removes B.
    expect(f.events.map((e) => e[0])).toEqual([...removeIds.map(() => 'clearReplaced'), 'swap']);
    expect(f.events.at(-1)).toEqual(['swap', 'g:B']);
    expect(drawnIds(f)).toEqual(['A']);
    for (const id of removeIds) {
      expect(f.replaced.has(id)).toBe(false);
      expect(c.hidden.has(id)).toBe(false);
    }
    expect(f.pendingFrames()).toBe(0);
    expect(c.debugSnapshot().cells).toBe(1);
  });

  it('a failed mesh still applies its hides, in their place', () => {
    const f = makeFakeDeps();
    f.hold = true;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const c = new GeneratedController(f, 'light');
    const snap = snapshot0();
    c.apply(snap);
    // B carries the slice's hides; it fails while A meshes: they apply with A's swap.
    f.fail((p) => p.key === 'g:B');
    expect(f.replaced.size).toBe(0);
    f.answer();
    f.swap();
    expect(drawnIds(f)).toEqual(['A']);
    expect(sorted(f.replaced)).toEqual(sorted(snap.hide.add));
    expect(c.debugSnapshot().pending).toBe(0);
    // A rise whose mesh fails ends: nothing is left rising.
    c.apply(riseA(1));
    f.fail(() => true);
    f.time += RISE_MS;
    expect(c.debugSnapshot()).toMatchObject({ rising: 0, pending: 0 });
    warn.mockRestore();
  });

  it('with no SimBuildings the hides apply at once', () => {
    const f = makeFakeDeps();
    f.detached = true;
    const c = new GeneratedController(f, 'light');
    const snap = snapshot0();
    c.apply(snap);
    expect(sorted(f.replaced)).toEqual(sorted(snap.hide.add));
    expect(f.posted).toHaveLength(0);
    expect(c.debugSnapshot()).toMatchObject({ cells: 2, pending: 0 });
  });

  it('destroy removes the generated cells from the mesh', () => {
    const f = makeFakeDeps();
    const c = new GeneratedController(f, 'light');
    c.apply(snapshot0());
    f.swap();
    c.destroy();
    f.swap();
    expect(drawnIds(f)).toEqual([]);
  });

  it('C7: overlay layers are the only deck layers, replaceable; reserved ids throw', () => {
    const f = makeFakeDeps();
    const c = new GeneratedController(f, 'light');
    c.apply(snapshot0());
    const ring = new ScatterplotLayer({ id: 'brush-ring', data: [] });
    const swath = new PathLayer({ id: 'brush-swath', data: [] });
    c.setOverlayLayers([ring, swath]);
    expect(layerIds(f)).toEqual(['brush-ring', 'brush-swath']);
    expect(c.debugSnapshot().layerIds).toEqual(['brush-ring', 'brush-swath']);
    const ring2 = new ScatterplotLayer({ id: 'brush-ring', data: [] });
    c.setOverlayLayers([ring2]);
    expect(f.lastLayers.at(-1)).toBe(ring2);
    c.setOverlayLayers([]);
    expect(layerIds(f)).toEqual([]);
    expect(() =>
      c.setOverlayLayers([new ScatterplotLayer({ id: 'generated-x', data: [] })])
    ).toThrow();
    expect(() =>
      c.setOverlayLayers([new ScatterplotLayer({ id: 'rising-x', data: [] })])
    ).toThrow();
  });

  it('the dev renderer switch: deck draws every cell at full height before the overlays', () => {
    const f = makeFakeDeps();
    const c = new GeneratedController(f, 'light');
    c.apply(snapshot0());
    const ring = new ScatterplotLayer({ id: 'brush-ring', data: [] });
    c.setOverlayLayers([ring]);
    c.setDeckBuildings(true);
    expect(layerIds(f)).toEqual(['generated-A', 'generated-B', 'brush-ring']);
    const before = layerById(f, 'generated-A');
    f.time = 1000;
    c.apply(riseA(1));
    expect(layerIds(f)).toEqual(['generated-A', 'generated-B', 'brush-ring']);
    const a = layerById(f, 'generated-A')!;
    expect(a).not.toBe(before);
    expect((a.props.data as { length: number }).length).toBe(packOf('A', 0, 6).partCount);
    expect((a.props as unknown as { elevationScale: number }).elevationScale).toBe(1);
    // The mesh still has every cell, for the switch back.
    f.swap();
    expect(drawnIds(f)).toEqual(['A', 'B']);
    c.setDeckBuildings(false);
    expect(layerIds(f)).toEqual(['brush-ring']);
  });

  it('labelBeforeId: overlay layers, and deck buildings under the switch, draw before the labels', () => {
    const f = makeFakeDeps();
    const c = new GeneratedController(f, 'light', 'x');
    c.apply(snapshot0());
    const ring = new ScatterplotLayer({ id: 'brush-ring', data: [] });
    const swath = new PathLayer({ id: 'brush-swath', data: [] });
    c.setOverlayLayers([ring, swath]);
    c.setDeckBuildings(true);
    expect(layerIds(f)).toEqual(['generated-A', 'generated-B', 'brush-ring', 'brush-swath']);
    for (const l of f.lastLayers) expect(beforeIdOf(l)).toBe('x');
    // The caller's overlay instances are not mutated: they are cloned with the beforeId.
    expect(beforeIdOf(ring)).toBeUndefined();
    c.setTheme('dark');
    for (const l of f.lastLayers) expect(beforeIdOf(l)).toBe('x');
  });

  it('labelBeforeId unset: layers carry no beforeId and overlay instances pass through', () => {
    const f = makeFakeDeps();
    const c = new GeneratedController(f, 'light');
    c.apply(snapshot0());
    const ring = new ScatterplotLayer({ id: 'brush-ring', data: [] });
    c.setOverlayLayers([ring]);
    c.setDeckBuildings(true);
    for (const l of f.lastLayers) expect(beforeIdOf(l)).toBeFalsy();
    expect(f.lastLayers.at(-1)).toBe(ring);
  });

  it('theme under the switch: setTheme bumps the fill colour trigger and leaves the mirror alone', () => {
    const f = makeFakeDeps();
    const c = new GeneratedController(f, 'light');
    c.apply(snapshot0());
    f.swap();
    c.setDeckBuildings(true);
    const hiddenBefore = [...c.hidden];
    const before = layerById(f, 'generated-A')!;
    c.setTheme('dark');
    const gens = f.lastLayers.filter((l) => l.id.startsWith('generated-'));
    expect(gens).toHaveLength(2);
    for (const l of gens) expect(l.props.updateTriggers.getFillColor).toBe('dark');
    const after = layerById(f, 'generated-A')!;
    expect(after).not.toBe(before);
    expect(after.props.data).toBe(before.props.data);
    expect([...c.hidden]).toEqual(hiddenBefore);
  });

  it("lookup resolves a deck layer's part through the pack; none without the switch", () => {
    const f = makeFakeDeps();
    const c = new GeneratedController(f, 'light');
    const snap = snapshot0();
    c.apply(snap);
    expect(c.lookup('generated-A', 0)).toBeNull();
    c.setDeckBuildings(true);
    const p = snap.cells[0].settled;
    const slot = p.partSlot[0];
    const hit = c.lookup('generated-A', 0)!;
    expect(hit.parcelId).toBe(p.parcelIds[slot]);
    expect(hit.units).toBe(p.parcelMeta[4 * slot]);
    expect(hit.existingUnits).toBe(p.parcelMeta[4 * slot + 1]);
    expect(hit.stories).toBe(p.parcelMeta[4 * slot + 2]);
    expect(c.lookup('generated-Z', 0)).toBeNull();
    expect(c.lookup('generated-A', 9999)).toBeNull();
  });

  it("parcels lists each parcel's part over every cell, rising ones included, with typology", () => {
    const f = makeFakeDeps();
    const c = new GeneratedController(f, 'light');
    c.apply(snapshot0());
    c.apply(riseA(1));
    const got = c.parcels();
    expect(sorted(got.map((p) => p.parcelId))).toEqual(
      sorted(gen.slice(0, 12).map((b) => b.parcelId))
    );
    for (const p of got)
      expect(p.typology).toBe(gen.find((g) => g.parcelId === p.parcelId)!.typology);
  });
});

// Real deck harness (src/lib/map/test/real-deck.ts): C3 here, C5 in generated-controller.perf.svelte.spec.ts.

describe('GeneratedController (real deck)', () => {
  let h: Harness | null = null;
  afterEach(() => {
    h?.done();
    h = null;
  });

  /** deck's live layer of the id, once the overlay has rendered. */
  const liveLayer = (id: string) =>
    (
      h!.overlay as unknown as { _deck: { layerManager: { getLayers(): Layer[] } } }
    )._deck.layerManager
      .getLayers()
      .find((l) => l.id === id);

  it('C3: per-object accessors expand per vertex (the dev renderer switch)', async () => {
    h = await harness(BG_STYLE);
    const c = h.controller();
    c.setDeckBuildings(true);
    const p = packOf('A', 0, 12);
    c.apply(upd(0, { cells: [{ settled: p, rising: null }] }));
    await idle(h.map);
    await nextFrame();
    const live = liveLayer('generated-A') as unknown as Layer & {
      state: { polygonTesselator: { instanceCount: number } };
    };
    const colors = live.getAttributeManager()!.getAttributes().fillColors.value!;
    expect(live.state.polygonTesselator.instanceCount).toBeGreaterThanOrEqual(
      p.positions.length / 2
    );
    expect([0, 1, 2, 3].map((i) => colors[i])).toEqual(
      appearanceColor('light', TYPOLOGY_ORDER[p.partTypology[0]], p.partAppearance[0])
    );
  });

  it('C3b: deck draws a side wall on every edge of every packed ring', async () => {
    h = await harness(BG_STYLE);
    const c = h.controller();
    c.setDeckBuildings(true);
    const p = packOf('A', 0, 12);
    c.apply(upd(0, { cells: [{ settled: p, rising: null }] }));
    await idle(h.map);
    await nextFrame();
    type Tess = {
      vertexStarts: ArrayLike<number>;
      get(name: 'positions' | 'vertexValid'): ArrayLike<number>;
    };
    const live = liveLayer('generated-A') as unknown as {
      state: { polygonTesselator: Tess };
    };
    const tess = live.state.polygonTesselator;
    const pos = tess.get('positions');
    const valid = tess.get('vertexValid');
    // The side model draws one quad from vertex i to vertex i + 1 wherever vertexValid[i] is set.
    const key = (x: number, y: number) => `${Math.fround(x)},${Math.fround(y)}`;
    let missing = 0;
    for (let k = 0; k < p.partCount; k++) {
      const drawn = new Set<string>();
      for (let i = tess.vertexStarts[k]; i < tess.vertexStarts[k + 1] - 1; i++)
        if (valid[i])
          drawn.add(`${key(pos[3 * i], pos[3 * i + 1])}>${key(pos[3 * i + 3], pos[3 * i + 4])}`);
      // Expected walls: every edge of the footprint, closing edge included.
      const ring: string[] = [];
      for (let v = p.startIndices[k]; v < p.startIndices[k + 1]; v++)
        ring.push(key(p.positions[2 * v], p.positions[2 * v + 1]));
      if (ring.length > 1 && ring[0] === ring[ring.length - 1]) ring.pop();
      for (let i = 0; i < ring.length; i++)
        if (!drawn.has(`${ring[i]}>${ring[(i + 1) % ring.length]}`)) missing++;
    }
    expect(p.partCount).toBeGreaterThan(0);
    expect({ parts: p.partCount, missing }).toEqual({ parts: p.partCount, missing: 0 });
  });
});

for (const theme of ['light', 'dark'] as const)
  it(`${theme}: sibling towers and caps rise together and pick one parcel total`, () => {
    const building = generateDetailed(
      compositionParcel('paired', 60, 50),
      { maxStories: 40 },
      drawVariety(1),
      'max',
      { ...drawComposition(1), familyOrder: ['paired'], capEnabled: true }
    )!.building;
    const pack = packCell('a', [{ building, existingUnits: 0 }]);
    const f = makeFakeDeps(),
      c = new GeneratedController(f, theme);
    c.apply(upd(0));
    c.apply(upd(1, { cells: [{ settled: emptyPack('a'), rising: pack }] }));
    f.flushFrame(RISE_MS / 2);
    // One row for the parcel: every part of it rises from the same start.
    expect(riseOf(f, 'paired')).toBe(RISE_MS / 2);
    expect(c.debugSnapshot().rising).toBe(1);
    expect(c.parcels()).toEqual([
      expect.objectContaining({ parcelId: 'paired', units: building.units })
    ]);
    f.time = RISE_MS * 1.5;
    expect(c.debugSnapshot()).toMatchObject({ rising: 0, parts: pack.partCount, pending: 0 });
    c.destroy();
  });
