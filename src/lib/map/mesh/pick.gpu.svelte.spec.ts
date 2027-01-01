// GPU tests of MeshLotsLayer.pick and its recovery from a lost WebGL context, on the fixture's
// buildings.pmtiles around parcel 3512014 (a 60 m tower in 8 stacked boxes, nothing north of it),
// and of the one pick pass over tiles, sim parts, the moved looks and models (spec sec-pick): the
// nearest fragment wins, hidden parts, the preview and parts past the draw distance never pick. On
// the ground, a hill hides what is behind it, and a bridge deck what is under it.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { groundAt, type GroundGrid } from '$lib/data/ground-codec';
import type { ParcelId } from '$lib/data/parcel';
import { localFrame } from '$lib/generator/geo';
import { LOT_LOOK, type CameraFrame, type TimedPackedCell } from '../types';
import { timelineLookups } from '../fixtures/timeline-lookups';
import { DeckBatch } from '../decks/batch';
import { lit, mountDecks, UP, type DeckMap } from '../decks/test/deck-map';
import { createMapGround } from '../ground/map-ground';
import { metersPerPixel } from '../height/labels';
import { groundAtPixel } from '../ground/pixel';
import { packTimedCell } from '../pack-timed';
import { deckThrough } from '../test/decks';
import { hillGrid, offset, square } from '../test/hill-grid';
import { lotLooksOf, ringMean, squareLot } from '../test/lot-looks';
import {
  MeshLotsLayer,
  PICK_DECK_ID,
  PICK_LOOK_BIT,
  PICK_PROJECT_BIT,
  type MeshHit
} from './layer';
import { createLotRuntime, type LotRuntime } from './lot-control';
import { coreWorker, type Building } from './test/core-worker';
import { FIXTURE_BUILDINGS, MAP_PX, mountMeshMap, type MeshMap } from './test/gpu-map';
import { groundBody } from './test/ground-vertices';
import { B, SIM_CENTRE, STATE_CELL, bigCell, building, item } from './test/sim-cells';
import { syntheticModel } from './test/synthetic-model';

const LOT = '3512014';
const AT: [number, number] = [-122.4179679, 37.7601348];
const TOP: CameraFrame = { center: AT, zoom: 17, pitch: 0, bearing: 0 };
/** z16 so a point 80 m up stays on the 256 px canvas. */
const PITCHED: CameraFrame = { center: AT, zoom: 16, pitch: 60, bearing: 0 };

/** The hit's parcel when it is a lot, else null. */
const lotOf = (h: MeshHit | null): ParcelId | null => (h?.kind === 'lot' ? h.parcelId : null);

let open: MeshMap[] = [];
async function mount(o: Parameters<typeof mountMeshMap>[0]): Promise<MeshMap> {
  const m = await mountMeshMap({ fog: false, ...o });
  open.push(m);
  await m.settle();
  return m;
}
afterEach(() => {
  for (const m of open) m.destroy();
  open = [];
});

/** A parcel other than LOT whose centre is on the canvas and picks as itself. */
function visibleParcel(m: MeshMap): ParcelId {
  const ids = [...new Set(m.layer!.renderedBoxes().map((b) => b.parcelId))].sort();
  for (const id of ids) {
    const centre = m.runtime.centreOf(id);
    if (id === LOT || !centre) continue;
    const [x, y] = m.screen(centre);
    if (x < 16 || x > 240 || y < 16 || y > 240) continue;
    if (lotOf(m.layer!.pick(x, y, null)) === id) return id;
  }
  throw new Error('no other parcel picks at its centre');
}

const waitFor = (m: MeshMap, event: 'webglcontextlost' | 'webglcontextrestored') =>
  new Promise<void>((r) => m.map.once(event, () => r()));

describe('MeshLotsLayer.pick', () => {
  it('pick returns the parcel at its label point', async () => {
    const m = await mount({ camera: TOP });
    expect(m.layer!.pick(...m.screen(AT), null)).toMatchObject({
      kind: 'lot',
      key: LOT,
      parcelId: LOT
    });
    const hit = m.layer!.pick(...m.screen(AT), null);
    expect(hit?.kind === 'lot' && hit.heightM).toBeGreaterThan(50);
  });

  it.each([13.5, 14.5, 16, 17])('picks a tower at zoom %d', async (zoom) => {
    const at = offset(50, 0, AT);
    const m = await mount({
      camera: { ...TOP, zoom },
      layerOptions: {
        meshArchiveUrl: 'mesh',
        createWorker: coreWorker([{ key: 'tower', ring: square(50, 0, 40, AT), tower: true }])
      }
    });
    expect(lotOf(m.layer!.pick(...m.screen(at), null))).toBe('tower');
    expect(m.layer!.pick(...m.screen(AT), null)).toBeNull();
  });

  it('a cleared lot does not pick; nor does a hidden one', async () => {
    const m = await mount({ camera: TOP });
    m.runtime.control.sim.set(LOT, { view: 'cleared' });
    await m.settle();
    expect(lotOf(m.layer!.pick(...m.screen(AT), null))).not.toBe(LOT);
    m.runtime.control.sim.set(LOT, { view: 'hidden' });
    await m.settle();
    expect(lotOf(m.layer!.pick(...m.screen(AT), null))).not.toBe(LOT);
  });

  it('a model instance picks as its lot', async () => {
    const m = await mount({ camera: PITCHED });
    // Nothing stands 80 m up over the 60 m tower until the 120 m model does.
    expect(m.layer!.pick(...m.screen(AT, 80), null)).toBeNull();
    const model = m.runtime.control.registerModel(syntheticModel(500, 120));
    m.runtime.control.city.assignModel(LOT, model, { anchor: AT });
    await m.settle();
    expect(m.layer!.pick(...m.screen(AT, 80), null)).toMatchObject({ kind: 'lot', parcelId: LOT });
  });

  it('the z12 fade: a dithered-out fragment never picks', async () => {
    const m = await mount({ camera: { ...TOP, zoom: 12 } });
    expect(m.layer!.stats().tilesDrawn).toBeGreaterThan(0);
    expect(m.layer!.pick(...m.screen(AT), null)).toBeNull();
  });

  it('past the draw distance nothing picks', async () => {
    // As layer.gpu's draw-distance case: the tower stands past D, in a tile straddling it. From
    // there its 4 m are 1.5 px, so the view is centred on its middle, 0.94 m east of the label
    // point: it then covers the centres of the pixels on both sides of the canvas's middle.
    const tower = offset(0.94, 0, AT);
    const camera: CameraFrame = {
      center: [tower[0], tower[1] - 0.0075],
      zoom: 17,
      pitch: 80,
      bearing: 0
    };
    const off = await mount({ camera, fog: false });
    expect(lotOf(off.layer!.pick(...off.screen(tower, 30), null))).toBe(LOT);
    const on = await mount({ camera, fog: true });
    expect(on.layer!.pick(...on.screen(tower, 30), null)).toBeNull();
  });

  it('in the fog band a dropped fragment never picks and a kept one does', async () => {
    // As layer.gpu's band case: the tower stands inside the fog band.
    const camera: CameraFrame = { center: [AT[0], AT[1] - 0.005], zoom: 17, pitch: 80, bearing: 0 };
    const ground = await mount({ camera, withMesh: false });
    const groundPx = ground.pixels();
    const on = await mount({ camera, fog: true });
    const onPx = on.pixels();
    const w = Math.sqrt(onPx.length / 4);
    const dpr = w / MAP_PX;
    const near = (i: number) =>
      Math.max(...[0, 1, 2].map((c) => Math.abs(onPx[i + c] - groundPx[i + c]))) <= 3;
    const off = await mount({ camera, fog: false });
    const offPx = off.pixels();
    const result = { dropped: 0, droppedPicked: 0, kept: 0, keptPicked: 0 };
    for (let i = 0; i < onPx.length; i += 4 * 3) {
      const building = [0, 1, 2].some((c) => Math.abs(offPx[i + c] - groundPx[i + c]) > 8);
      if (!building) continue;
      // readPixels rows run bottom-up; pick takes CSS px from the top left.
      const x = (((i / 4) % w) + 0.5) / dpr;
      const y = (w - 1 - Math.floor(i / 4 / w) + 0.5) / dpr;
      const hit = on.layer!.pick(x, y, null);
      if (near(i)) {
        result.dropped++;
        if (hit) result.droppedPicked++;
      } else {
        result.kept++;
        if (hit) result.keptPicked++;
      }
    }
    expect(result.dropped).toBeGreaterThan(10);
    expect(result.kept).toBeGreaterThan(10);
    expect(result.droppedPicked).toBe(0);
    expect(result.keptPicked).toBe(result.kept);
  });

  it('a pick leaves the next frame unchanged', async () => {
    const other: CameraFrame = { ...TOP, zoom: 17.3 };
    const m = await mount({ camera: other });
    const before = m.pixels();
    m.map.jumpTo(TOP);
    await m.settle();
    expect(lotOf(m.layer!.pick(...m.screen(AT), null))).toBe(LOT);
    // The next frame draws a different view: a pick that left its target, scissor or viewport
    // bound would leave the canvas as it was, or draw only part of it.
    m.map.jumpTo(other);
    await m.frame();
    expect(m.pixels()).toEqual(before);
  });

  it('context loss and restore: state, models and picking come back', async () => {
    /** Clears a second parcel and puts the model on LOT; tints LOT if asked. */
    const apply = (runtime: LotRuntime, other: ParcelId, tint: boolean) => {
      runtime.control.sim.set(other, { view: 'cleared' });
      const model = runtime.control.registerModel(syntheticModel(500, 120));
      runtime.control.city.assignModel(LOT, model, { anchor: AT });
      if (tint) runtime.control.sim.set(LOT, { tint: 'highlight' });
    };

    // The expected picture: the same state on a map that never lost its context.
    const probe = await mount({ camera: TOP });
    const other = visibleParcel(probe);
    const otherAt = probe.runtime.centreOf(other)!;
    const expectedRuntime = createLotRuntime();
    apply(expectedRuntime, other, true);
    const expected = await mount({ camera: TOP, runtime: expectedRuntime });
    const want = expected.pixels();
    expect(lotOf(expected.layer!.pick(...expected.screen(AT, 120), null))).toBe(LOT);
    expect(lotOf(expected.layer!.pick(...expected.screen(otherAt), null))).not.toBe(other);

    const m = await mount({ camera: TOP });
    apply(m.runtime, other, false);
    await m.settle();
    // The tint row is dirty when the context goes.
    m.runtime.control.sim.set(LOT, { tint: 'highlight' });
    // MapLibre drops custom layers with its style on a loss and says so; the layer adds itself back.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const lose = m.map.getCanvas().getContext('webgl2')!.getExtension('WEBGL_lose_context')!;
    const lost = waitFor(m, 'webglcontextlost');
    lose.loseContext();
    await lost;
    const restored = waitFor(m, 'webglcontextrestored');
    // Chromium restores a lost context only once the loss has run its course: a frame later.
    await new Promise<void>((r) => requestAnimationFrame(() => r()));
    lose.restoreContext();
    await restored;
    await m.settle();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("id 'mesh-lots' cannot be restored"));
    warn.mockRestore();

    expect(m.layer!.stats().tilesDrawn).toBeGreaterThan(0);
    expect(m.pixels()).toEqual(want);
    expect(lotOf(m.layer!.pick(...m.screen(AT, 120), null))).toBe(LOT);
    expect(lotOf(m.layer!.pick(...m.screen(otherAt), null))).not.toBe(other);
  });

  /** A mesh layer on a map mounted without one, its real worker's terminate watched. */
  async function ownLayer(m: MeshMap) {
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    const terminate = vi.spyOn(worker, 'terminate');
    const layer = new MeshLotsLayer({
      archiveUrl: FIXTURE_BUILDINGS,
      runtime: m.runtime,
      theme: 'light',
      coarse: false,
      fog: false,
      createWorker: () => worker
    });
    m.map.addLayer(layer);
    await m.settle();
    return { layer, terminate };
  }
  const CONTEXT_EVENTS = ['webglcontextlost', 'webglcontextrestored', 'remove'];
  /** The map's listener counts for the events the layer follows. */
  const listenerCounts = (m: MeshMap) =>
    CONTEXT_EVENTS.map(
      (e) =>
        (m.map as unknown as { _listeners?: Record<string, unknown[]> })._listeners?.[e]?.length ??
        0
    );

  it('a layer a caller removes on a lost context is gone for good', async () => {
    const m = await mount({ camera: TOP, withMesh: false });
    const baseline = listenerCounts(m);
    const { layer, terminate } = await ownLayer(m);
    expect(listenerCounts(m)).toEqual(baseline.map((n) => n + 1));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const lose = m.map.getCanvas().getContext('webgl2')!.getExtension('WEBGL_lose_context')!;
    const lost = waitFor(m, 'webglcontextlost');
    lose.loseContext();
    // The context is lost; MapLibre has not heard yet.
    m.map.removeLayer(layer.id);
    await lost;
    const restored = waitFor(m, 'webglcontextrestored');
    await new Promise<void>((r) => requestAnimationFrame(() => r()));
    lose.restoreContext();
    await restored;
    await m.settle();
    warn.mockRestore();
    expect(m.map.getLayer(layer.id)).toBeUndefined();
    expect(terminate).toHaveBeenCalled();
    expect(listenerCounts(m)).toEqual(baseline);
  });

  it('map.remove() while the layer waits to be added back tears it down', async () => {
    const m = await mount({ camera: TOP, withMesh: false });
    const baseline = listenerCounts(m);
    const { terminate } = await ownLayer(m);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const lose = m.map.getCanvas().getContext('webgl2')!.getExtension('WEBGL_lose_context')!;
    const lost = waitFor(m, 'webglcontextlost');
    lose.loseContext();
    await lost;
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("id 'mesh-lots' cannot be restored"));
    warn.mockRestore();
    expect(terminate).not.toHaveBeenCalled();
    open = open.filter((o) => o !== m);
    m.destroy();
    expect(terminate).toHaveBeenCalled();
    expect(listenerCounts(m)).toEqual(baseline);
  });

  it('dispose between the restore and the restored style loading: never added back', async () => {
    const m = await mount({ camera: TOP, withMesh: false });
    const baseline = listenerCounts(m);
    const { layer, terminate } = await ownLayer(m);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const lose = m.map.getCanvas().getContext('webgl2')!.getExtension('WEBGL_lose_context')!;
    const lost = waitFor(m, 'webglcontextlost');
    lose.loseContext();
    await lost;
    const restored = waitFor(m, 'webglcontextrestored');
    await new Promise<void>((r) => requestAnimationFrame(() => r()));
    lose.restoreContext();
    await restored;
    // The snapshot style is still loading: MapLibre's removeLayer would fail here.
    expect(m.map.isStyleLoaded()).toBe(false);
    layer.dispose();
    expect(terminate).toHaveBeenCalled();
    await new Promise<void>((r) => m.map.once('style.load', () => r()));
    await m.settle();
    warn.mockRestore();
    expect(m.map.getLayer(layer.id)).toBeUndefined();
    expect(listenerCounts(m)).toEqual(baseline);
  });

  it('dispose of a layer in the style removes it and tears it down', async () => {
    const m = await mount({ camera: TOP, withMesh: false });
    const baseline = listenerCounts(m);
    const { layer, terminate } = await ownLayer(m);
    layer.dispose();
    expect(m.map.getLayer(layer.id)).toBeUndefined();
    expect(terminate).toHaveBeenCalled();
    expect(listenerCounts(m)).toEqual(baseline);
    // Twice is harmless.
    expect(() => layer.dispose()).not.toThrow();
  });
});

// ---- one pass over sim parts, looks and models (spec sec-pick) ----

/** The sim grid's top-down camera (test/sim-cells.ts: about 1 km north of the fixture). */
const SIM_TOP: CameraFrame = { center: SIM_CENTRE, zoom: 16, pitch: 0, bearing: 0 };
const SIM = localFrame(SIM_CENTRE);

/** Frames until no sim op waits (every cell swapped in), then the map settles. */
async function simSettled(m: MeshMap): Promise<void> {
  for (let i = 0; i < 400 && m.runtime.simBuildings.pending > 0; i++) await m.frame();
  expect(m.runtime.simBuildings.pending).toBe(0);
  await m.settle();
}

async function mountSim(o: {
  camera?: CameraFrame;
  fog?: boolean;
  cell?: TimedPackedCell | null;
  runtime?: LotRuntime;
  layerOptions?: Parameters<typeof mountMeshMap>[0]['layerOptions'];
}): Promise<MeshMap> {
  const m = await mount({
    camera: o.camera ?? SIM_TOP,
    fog: o.fog ?? false,
    runtime: o.runtime ?? createLotRuntime(),
    layerOptions: o.layerOptions
  });
  const cell = o.cell === undefined ? STATE_CELL : o.cell;
  if (cell) {
    m.runtime.simBuildings.setTimelineCell(cell, timelineLookups);
    await simSettled(m);
  }
  return m;
}

function onDay(m: MeshMap, day: number): Promise<void> {
  m.runtime.simBuildings.setClock({ day, theme: 'light', pulse: null });
  return m.frame();
}

const simHit = (m: MeshMap, projectId: string): MeshHit => ({
  kind: 'sim',
  row: m.runtime.rows.rowOf(projectId)!
});

/** A tower planned from B + 100 (a ghost from then on), 20 m square, y metres north of `at`. */
function plannedTower(id: string, at: [number, number], y: number) {
  const local = localFrame(at);
  const ring = [
    [-10, y - 10],
    [-10, y + 10],
    [10, y + 10],
    [10, y - 10]
  ].map(([x, yy]) => local.to(x, yy));
  return item(id, 'discretionary', { filed: B + 100, entitled: B + 200 }, { kind: 'open' }, [
    building('tower', 23, ring, id)
  ]);
}

/** A walkup complete from B + 4, 20 m square, (x, y) metres from `at`. */
function completeWalkup(id: string, at: [number, number], x: number, y: number) {
  const local = localFrame(at);
  const ring = [
    [x - 10, y - 10],
    [x - 10, y + 10],
    [x + 10, y + 10],
    [x + 10, y - 10]
  ].map(([px, py]) => local.to(px, py));
  return item(
    id,
    'discretionary',
    { filed: B, entitled: B + 1, permitIssued: B + 2, construction: B + 3, complete: B + 4 },
    { kind: 'complete', day: B + 4 },
    [building('walkup', 5, ring, id)]
  );
}

describe('MeshLotsLayer.pick over sim cells, looks and models', () => {
  it('the id bits leave every lot index below the look bit', () => {
    expect(PICK_PROJECT_BIT).toBe(1 << 23);
    expect(PICK_LOOK_BIT).toBe(1 << 22);
    expect(PICK_DECK_ID).toBe(PICK_PROJECT_BIT + PICK_LOOK_BIT);
  });

  it('a sim part picks as its row; a hidden one does not', async () => {
    const m = await mountSim({});
    // fx-1 (south-west) completes on B + 1200; fx-3 (north-west) died in construction on B + 750.
    const fx1 = SIM.to(-14, -14);
    const fx3 = SIM.to(-14, 14);
    await onDay(m, B + 1250);
    const hit = m.layer!.pick(...m.screen(fx1, STATE_CELL.partTopM[0]), null);
    expect(hit).toEqual(simHit(m, 'fx-1'));
    expect(m.runtime.simBuildings.rowHit((hit as { row: number }).row)?.projectId).toBe('fx-1');
    // fx-3 is hidden after its death.
    expect(m.layer!.pick(...m.screen(fx3, 1), null)).toBeNull();
    // Before every ghostFrom, every part is hidden.
    await onDay(m, B + 50);
    expect(m.layer!.pick(...m.screen(fx1, STATE_CELL.partTopM[0]), null)).toBeNull();
  });

  it('a ghost in front of a solid picks; a ghost behind it does not', async () => {
    const camera: CameraFrame = { center: AT, zoom: 16, pitch: 60, bearing: 0 };
    const m = await mountSim({ cell: null, camera });
    await onDay(m, B + 120);
    m.runtime.simBuildings.setTimelineCell(
      packTimedCell('pick-behind', [plannedTower('gh-behind', AT, 50)]),
      timelineLookups
    );
    await simSettled(m);
    // Behind the tower: the tower's depth wins.
    expect(m.layer!.pick(...m.screen(AT, 30), null)).toMatchObject({ kind: 'lot', parcelId: LOT });
    m.runtime.simBuildings.setTimelineCell(
      packTimedCell('pick-front', [plannedTower('gh-front', AT, -50)]),
      timelineLookups
    );
    await simSettled(m);
    expect(m.layer!.pick(...m.screen(AT, 30), null)).toEqual(simHit(m, 'gh-front'));
  });

  it('the preview never picks', async () => {
    const m = await mountSim({ cell: null });
    const land = m.pixelAt(SIM_CENTRE, 0);
    const cell = bigCell(10, 'pick-preview');
    m.runtime.simBuildings.setPreview({ pack: cell, opacity: 0.5 });
    await simSettled(m);
    // It draws ...
    const px = m.pixelAt(SIM_CENTRE, cell.partTopM[0]);
    expect(Math.max(...px.map((v, i) => Math.abs(v - land[i])))).toBeGreaterThan(8);
    // ... and never picks.
    expect(m.layer!.pick(...m.screen(SIM_CENTRE, cell.partTopM[0]), null)).toBeNull();
  });

  it('a moved look picks as its record; a flat look under a standing building loses to it', async () => {
    const sand = squareLot(SIM_CENTRE, 40, -20, -20);
    const under = squareLot(AT, 30, -15, -15);
    const m = await mount({ camera: { center: ringMean(sand), zoom: 17, pitch: 0, bearing: 0 } });
    m.runtime.simBuildings.setLotLooks(
      lotLooksOf([
        { kind: LOT_LOOK.cleared, ring: sand, from: 100, to: 200, projectId: 'pj', parcelId: 'pl' },
        { kind: LOT_LOOK.cleared, ring: under, from: 100, to: 200, parcelId: LOT }
      ])
    );
    await simSettled(m);
    await onDay(m, 150);
    const hit = m.layer!.pick(...m.screen(ringMean(sand)), null);
    expect(hit).toEqual({ kind: 'look', record: 0 });
    expect(m.runtime.simBuildings.lookHit(0)).toEqual({ projectId: 'pj', parcelId: 'pl' });
    // Off its days a look draws nothing and picks nothing.
    await onDay(m, 250);
    expect(m.layer!.pick(...m.screen(ringMean(sand)), null)).toBeNull();
    // Under the standing tower the tower wins; with the tower hidden, the look picks.
    m.map.jumpTo(TOP);
    await m.settle();
    await onDay(m, 150);
    expect(m.layer!.pick(...m.screen(AT), null)).toMatchObject({ kind: 'lot', parcelId: LOT });
    m.runtime.control.sim.set(LOT, { view: 'hidden' });
    await m.frame();
    expect(m.layer!.pick(...m.screen(AT), null)).toEqual({ kind: 'look', record: 1 });
  });

  it('a project model picks as its row', async () => {
    const m = await mountSim({});
    await onDay(m, B + 1250);
    // East of every part, on bare ground.
    const anchor = SIM.to(60, 0);
    expect(m.layer!.pick(...m.screen(anchor), null)).toBeNull();
    const model = m.runtime.control.registerModel(syntheticModel(500, 40));
    m.runtime.simBuildings.assignProjectModel('fx-1', model, { anchor });
    await m.settle();
    expect(m.layer!.pick(...m.screen(anchor), null)).toEqual(simHit(m, 'fx-1'));
    // Before fx-1's ghost, its model is hidden too.
    await onDay(m, B + 50);
    expect(m.layer!.pick(...m.screen(anchor), null)).toBeNull();
  });

  it('past the draw distance no sim part picks', async () => {
    // As sim-draw's case: 1.5 km north of the centre at pitch 80, past the draw distance.
    const cell = bigCell(10, 'pick-draw-distance');
    const camera: CameraFrame = {
      center: [SIM_CENTRE[0], SIM_CENTRE[1] - 1500 / 111_320],
      zoom: 17,
      pitch: 80,
      bearing: 0
    };
    const m = await mountSim({ cell, fog: true, camera });
    await onDay(m, B + 10);
    expect(m.centreMultiple(SIM_CENTRE)).toBeGreaterThan(5);
    const at = m.screen(SIM_CENTRE, cell.partTopM[0] / 2);
    expect(m.layer!.pick(...at, null)).toBeNull();
    // With fog off nothing limits the draw: the same view picks it.
    m.layer!.setFog(false);
    await m.frame();
    expect(m.layer!.pick(...at, null)).toEqual(simHit(m, 'big-1'));
  });

  it('a pick over sim cells leaves the next frame unchanged', async () => {
    const other: CameraFrame = { ...SIM_TOP, zoom: 16.3 };
    const m = await mountSim({ camera: other });
    // fx-1 and fx-3 constructing (solid below the cut, ghost above), fx-4 a footprint ghost.
    await onDay(m, B + 600);
    const before = m.pixels();
    m.map.jumpTo(SIM_TOP);
    await m.settle();
    expect(m.layer!.pick(...m.screen(SIM.to(-14, -14), 1), null)).toEqual(simHit(m, 'fx-1'));
    m.map.jumpTo(other);
    await m.frame();
    expect(m.pixels()).toEqual(before);
  });

  it('context loss and restore: sim cells, rows, lot days and looks come back', async () => {
    const camera: CameraFrame = { center: AT, zoom: 16, pitch: 0, bearing: 0 };
    const posted: { type: string }[] = [];
    const m = await mountSim({
      cell: null,
      camera,
      layerOptions: {
        createWorker: () => {
          const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
          const post = w.postMessage.bind(w);
          w.postMessage = ((msg: { type: string }, transfer: Transferable[]) => {
            posted.push(msg);
            post(msg, transfer);
          }) as Worker['postMessage'];
          return w;
        }
      }
    });
    // North of the tower, where nothing stands: a complete walkup and, nearer, a cleared look.
    const simAt = localFrame(AT).to(0, 70);
    const lookRing = squareLot(AT, 20, -10, 25);
    const lookAt = ringMean(lookRing);
    const sim = m.runtime.simBuildings;
    sim.setTimelineCell(
      packTimedCell('pick-ctx', [completeWalkup('ctx-1', AT, 0, 70)]),
      timelineLookups
    );
    sim.setLotLooks(lotLooksOf([{ kind: LOT_LOOK.cleared, ring: lookRing, from: B, to: B + 100 }]));
    await simSettled(m);
    // The tower's lot day: cleared from B.
    m.runtime.lotDays.commit(m.runtime.lotDays.replace([{ parcelId: LOT, day: B }]));
    await onDay(m, B + 10);
    await m.settle();

    const picks = () => [
      m.layer!.pick(...m.screen(simAt, 10), null),
      m.layer!.pick(...m.screen(lookAt), null),
      lotOf(m.layer!.pick(...m.screen(AT), null))
    ];
    const wantPicks = [simHit(m, 'ctx-1'), { kind: 'look', record: 0 }, null];
    expect(picks()).toEqual(wantPicks);
    const want = m.pixels();
    const sentBefore = posted.filter((p) => p.type === 'simCell' || p.type === 'looks').length;
    expect(sentBefore).toBe(2);

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const lose = m.map.getCanvas().getContext('webgl2')!.getExtension('WEBGL_lose_context')!;
    const lost = waitFor(m, 'webglcontextlost');
    lose.loseContext();
    await lost;
    const restored = waitFor(m, 'webglcontextrestored');
    await new Promise<void>((r) => requestAnimationFrame(() => r()));
    lose.restoreContext();
    await restored;
    await m.settle();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("id 'mesh-lots' cannot be restored"));
    warn.mockRestore();

    expect(m.layer!.stats().simCells).toBe(1);
    expect(m.pixels()).toEqual(want);
    expect(picks()).toEqual(wantPicks);
    // Nothing was asked of the worker again.
    expect(posted.filter((p) => p.type === 'simCell' || p.type === 'looks').length).toBe(
      sentBefore
    );
  });
});

// ---- on the ground: the terrain hides what is behind it ----

describe('MeshLotsLayer.pick on the ground', () => {
  /** A ridge running east through AT, 60 m high, down to 10 m in 80 m either side. */
  const RIDGE = hillGrid((_, n) => 10 + 50 * Math.max(0, 1 - Math.abs(n) / 80), { at: AT });
  /** Low from the south: the ridge hides 10 m houses on its far side. */
  const LOW: CameraFrame = { center: AT, zoom: 16.5, pitch: 70, bearing: 0 };
  const DAY = B + 10;

  /** A 14 m square building on `grid`, metres from AT. */
  function onGrid(
    grid: GroundGrid,
    key: string,
    eastM: number,
    northM: number,
    heightM = 10
  ): Building & { eastM: number; northM: number; roofM: number } {
    const ring = square(eastM, northM, 14, AT);
    const groundM = groundAt(grid, ...offset(eastM, northM, AT));
    const groundMinM = Math.min(...ring.map((p) => groundAt(grid, ...p)));
    const roofM = groundM + heightM;
    return { key, ring, heightM, groundM, groundMinM, eastM, northM, roofM };
  }
  /** On the near slope; hidden by the ridge; the same with a roof that clears it. */
  const NEAR = onGrid(RIDGE, 'A', -40, -40);
  const HIDDEN = onGrid(RIDGE, 'B', -40, 60);
  const TOWER = onGrid(RIDGE, 'C', 40, 60, 60);

  let urls: string[] = [];
  afterEach(() => {
    for (const url of urls) URL.revokeObjectURL(url);
    urls = [];
  });

  /** The buildings on `grid`, which the map draws too (or `drawn` for it); null: a flat map. */
  async function mountOn(
    buildings: Building[],
    grid: GroundGrid | null,
    camera = LOW,
    { drawn = grid, size }: { drawn?: GroundGrid | null; size?: [number, number] } = {}
  ) {
    const ground = createMapGround(grid ? { terrain: 't', ground: 'g' } : null);
    let groundUrl: string | null = null;
    if (grid) urls.push((groundUrl = URL.createObjectURL(new Blob([await groundBody(grid)]))));
    const m = await mount({
      camera,
      terrain: drawn ?? undefined,
      size,
      runtime: createLotRuntime({ ground }),
      layerOptions: {
        meshArchiveUrl: 'mesh',
        ground,
        groundUrl,
        createWorker: coreWorker(buildings)
      }
    });
    await onDay(m, DAY);
    return m;
  }
  const pickAt = (m: MeshMap, [x, y]: [number, number]) =>
    m.layer!.pick(
      x,
      y,
      groundAtPixel(m.map, x, y, (p) => m.layer!.clipOf(p))
    );
  const roofOf = (m: MeshMap, b: typeof NEAR) => m.screen(offset(b.eastM, b.northM, AT), b.roofM);
  const keyOf = (h: MeshHit | null) => (h?.kind === 'lot' ? h.key : null);

  it('never picks a lot through the hill', async () => {
    const m = await mountOn([NEAR, HIDDEN, TOWER], RIDGE);
    const at = roofOf(m, HIDDEN);
    expect(pickAt(m, at)).toBeNull();
    // it is there: with no ground to hide it, the pick finds it
    expect(keyOf(m.layer!.pick(...at, null))).toBe('B');
  });

  it('picks the roof that shows over the ridge, and lot A on the slope', async () => {
    const m = await mountOn([NEAR, HIDDEN, TOWER], RIDGE);
    expect(keyOf(pickAt(m, roofOf(m, TOWER)))).toBe('C');
    expect(keyOf(pickAt(m, roofOf(m, NEAR)))).toBe('A');
  });

  it('picks what the picture shows, pixel for pixel', async () => {
    const lots = [NEAR, HIDDEN, TOWER];
    const m = await mountOn(lots, RIDGE);
    const whole = m.pixels();
    /** Pixel index → the lot whose hiding changes it. */
    const seen = new Map<number, string>();
    for (const { key } of lots) {
      m.runtime.control.sim.set(key, { view: 'hidden' });
      await m.settle();
      const without = m.pixels();
      for (let i = 0; i < whole.length; i += 4)
        if ([0, 1, 2].some((c) => whole[i + c] !== without[i + c])) seen.set(i / 4, key);
      m.runtime.control.sim.set(key, { view: 'standing' });
      await m.settle();
    }
    expect([...new Set(seen.values())].sort()).toEqual(['A', 'C']);
    const w = MAP_PX;
    const wrong: string[] = [];
    for (let y = 0; y < w; y += 4)
      for (let x = 0; x < w; x += 4) {
        const drawn = seen.get((w - 1 - y) * w + x) ?? null;
        const picked = keyOf(pickAt(m, [x + 0.5, y + 0.5]));
        if (picked !== drawn) wrong.push(`${x},${y}: drawn ${drawn}, picked ${picked}`);
      }
    expect(wrong).toEqual([]);
  });

  it('picks sand and a slab on the slope, not one behind it', async () => {
    const m = await mountOn([], RIDGE);
    const lot = (eastM: number, northM: number) => square(eastM, northM, 24, AT);
    const [sand, slab, sandBehind, slabBehind] = [
      [-40, -40],
      [40, -40],
      [-40, 50],
      [40, 50]
    ];
    m.runtime.simBuildings.setLotLooks(
      lotLooksOf([
        { kind: LOT_LOOK.cleared, ring: lot(...(sand as [number, number])) },
        { kind: LOT_LOOK.slab, ring: lot(...(slab as [number, number])) },
        { kind: LOT_LOOK.cleared, ring: lot(...(sandBehind as [number, number])) },
        { kind: LOT_LOOK.slab, ring: lot(...(slabBehind as [number, number])) }
      ])
    );
    await simSettled(m);
    const on = ([e, n]: number[]): [number, number] => {
      const at = offset(e, n, AT);
      return m.screen(at, groundAt(RIDGE, ...at));
    };
    expect(pickAt(m, on(sand))).toEqual({ kind: 'look', record: 0 });
    expect(pickAt(m, on(slab))).toEqual({ kind: 'look', record: 1 });
    expect(pickAt(m, on(sandBehind))).toBeNull();
    expect(pickAt(m, on(slabBehind))).toBeNull();
    expect(m.layer!.pick(...on(sandBehind), null)).toEqual({ kind: 'look', record: 2 });
    expect(m.layer!.pick(...on(slabBehind), null)).toEqual({ kind: 'look', record: 3 });
  });

  /**
   * With one sheet of sand on the map, each sampled pixel the picture shows it at, and what a press
   * there and at the others picks.
   */
  async function sandPresses(m: MeshMap, ring: [number, number][], columns: number[]) {
    const without = m.pixels();
    m.runtime.simBuildings.setLotLooks(lotLooksOf([{ kind: LOT_LOOK.cleared, ring }]));
    await simSettled(m);
    const whole = m.pixels();
    return columns.flatMap((x) =>
      Array.from({ length: MAP_PX }, (_, y) => {
        const i = 4 * ((MAP_PX - 1 - y) * MAP_PX + x);
        const drawn = [0, 1, 2].some((c) => whole[i + c] !== without[i + c]);
        return { x, y, drawn, hit: pickAt(m, [x + 0.5, y + 0.5]) };
      })
    );
  }

  it.each([
    [60, 0],
    [60, 0.2],
    [70, 0],
    [70, 0.2]
  ])(
    'zoomed in, sand before a wall picks to its last row: pitch %i, slope %f',
    async (pitch, slope) => {
      const grid = hillGrid((_, n) => 50 + slope * n, { at: AT });
      const wall = onGrid(grid, 'wall', 0, 0);
      const m = await mountOn([wall], grid, { center: AT, zoom: 18, pitch, bearing: 0 });
      // its north side is the wall's foot
      const presses = await sandPresses(m, square(0, -17, 20, AT), [118, 128, 138]);
      const sand = presses.filter((p) => p.drawn);
      const lost = sand.filter((p) => p.hit?.kind !== 'look');
      expect(sand.length).toBeGreaterThan(3 * 15);
      expect(lost.every((p) => keyOf(p.hit) === 'wall')).toBe(true);
      // a row a column, for the edge
      expect(lost.length).toBeLessThanOrEqual(3);
    }
  );

  it.each([
    [0, 56],
    [0, 256],
    [0, 406],
    [60, 256]
  ])(
    'zoomed in, the ground beside a wall that runs up the screen is no wall: pitch %i, row %i',
    async (pitch, row) => {
      const plain = hillGrid(() => 50, { at: AT });
      const camera: CameraFrame = { center: AT, zoom: 18, pitch, bearing: 0 };
      // its west side near the right edge of a wide map, where sight lines lean most
      const [eastM, northM] = [
        620 * metersPerPixel(18),
        ((256 - row) * metersPerPixel(18)) / Math.cos((pitch * Math.PI) / 180)
      ];
      const wall = onGrid(plain, 'wall', eastM, northM);
      const m = await mountOn([wall], plain, camera, { size: [1440, 512] });
      const [x, y] = m.screen(offset(eastM - 7, northM, AT), 50);
      expect(x).toBeGreaterThan(1300);
      expect(Math.abs(y - row)).toBeLessThan(2);
      expect(keyOf(pickAt(m, [x + 1, y]))).toBe('wall');
      const beside = Array.from({ length: 28 }, (_, i) => (i + 1) / 2);
      const wide = beside.filter((px) => keyOf(pickAt(m, [x - px, y])) === 'wall');
      expect(Math.max(0, ...wide)).toBeLessThanOrEqual(1);
    }
  );

  it('zoomed in, a sheet under ground drawn 2 m too high picks where it is drawn', async () => {
    const grid = hillGrid(() => 50, { at: AT });
    const high = hillGrid(() => 52, { at: AT });
    const camera: CameraFrame = { center: AT, zoom: 18, pitch: 60, bearing: 0 };
    const m = await mountOn([], grid, camera, { drawn: high });
    const presses = await sandPresses(m, square(0, 0, 20, AT), [108, 128, 148]);
    const sand = presses.filter((p) => p.drawn);
    expect(sand.length).toBeGreaterThan(3 * 20);
    expect(sand.filter((p) => p.hit?.kind !== 'look')).toEqual([]);
  });

  it('a sheet behind a crest picks only where the picture shows it', async () => {
    const m = await mountOn([], RIDGE);
    const presses = await sandPresses(m, square(0, 13, 24, AT), [122, 128, 134]);
    const picked = presses.filter((p) => p.hit?.kind === 'look');
    expect(presses.filter((p) => p.drawn).length).toBeGreaterThan(0);
    // a row either way where the drawn ground is not quite the ground found
    expect(picked.filter((p) => !p.drawn).length / 3).toBeLessThanOrEqual(1);
    // it is there: with no ground to hide it, the pick finds it further down
    const bare = presses.filter((p) => m.layer!.pick(p.x + 0.5, p.y + 0.5, null));
    expect(bare.length).toBeGreaterThan(picked.length + 6);
  });

  it('a press low on a wall picks the building, not the sheets behind it', async () => {
    const plain = hillGrid(() => 50, { at: AT });
    // here the picture draws a sheet 4 m nearer
    const camera: CameraFrame = { center: AT, zoom: 15.6, pitch: 60, bearing: 0 };
    const [west, east] = [onGrid(plain, 'west', -40, 0), onGrid(plain, 'east', 40, 0)];
    const m = await mountOn([west, east], plain, camera);
    // sand all round one, a flat footprint all round the other
    m.runtime.simBuildings.setLotLooks(
      lotLooksOf([{ kind: LOT_LOOK.cleared, ring: square(-40, 0, 40, AT) }])
    );
    const footprint = { footprint: square(40, 0, 40, AT).slice(0, 4) };
    m.runtime.simBuildings.setTimelineCell(
      packTimedCell('pick-flat', [
        item('flat', 'discretionary', { filed: B }, { kind: 'open' }, [footprint])
      ]),
      timelineLookups
    );
    await simSettled(m);
    await m.frame();
    for (const { key, eastM } of [west, east])
      for (const upM of [0.6, 1.2, 1.8]) {
        const at = m.screen(offset(eastM, -7, AT), 50 + upM);
        expect(keyOf(pickAt(m, at)), `${key}, ${upM} m up`).toBe(key);
      }
    // the sheets pick beside them
    const beside = (eastM: number) => m.screen(offset(eastM, -14, AT), 50);
    expect(pickAt(m, beside(-40))).toEqual({ kind: 'look', record: 0 });
    expect(pickAt(m, beside(40))).toEqual(simHit(m, 'flat'));
  });

  it('picks as today with no ground point', async () => {
    const m = await mountOn([NEAR, HIDDEN, TOWER], null);
    m.runtime.simBuildings.setLotLooks(
      lotLooksOf([{ kind: LOT_LOOK.cleared, ring: square(0, 0, 40, AT) }])
    );
    await simSettled(m);
    const found = new Set<string>();
    for (let y = 1; y < MAP_PX; y += 6)
      for (let x = 1; x < MAP_PX; x += 6) {
        const hit = m.layer!.pick(x, y, null);
        // a flat map's ground hides nothing, whatever point it is given
        const ground = groundAtPixel(m.map, x, y, (p) => m.layer!.clipOf(p));
        expect(ground).toMatchObject({ groundM: 0 });
        expect(m.layer!.pick(x, y, ground)).toEqual(hit);
        if (hit) found.add(hit.kind === 'lot' ? hit.key : hit.kind);
      }
    expect([...found].sort()).toEqual(['A', 'B', 'C', 'look']);
  });
});

// ---- under a bridge deck ----

describe('MeshLotsLayer.pick and the bridge decks', () => {
  const place = (eastM: number, northM: number) => offset(eastM, northM, AT);
  /** East through AT and 20 m up, over the ground at 0. */
  const eastward = (
    sizes: { topM?: number; halfM?: number } = {},
    more: Parameters<typeof deckThrough>[2] = {},
    northM = 0
  ) => {
    const ends: [number, number][] = [
      [-60, northM],
      [60, northM]
    ];
    return deckThrough(ends, { at: AT, ...sizes }, more);
  };
  const house = (key: string, northM: number, sideM: number, heightM: number): Building => ({
    key,
    ring: square(0, northM, sideM, AT),
    heightM,
    groundM: 0
  });
  const CLOSE: CameraFrame = { ...TOP, zoom: 18 };
  const SOUTH: CameraFrame = { ...PITCHED, zoom: 16.5 };
  const DECK: MeshHit = { kind: 'deck' };
  const under = (m: MeshMap, at: [number, number]) =>
    m.layer!.pick(
      ...at,
      groundAtPixel(m.map, ...at, (p) => m.layer!.clipOf(p))
    );
  const what = (h: MeshHit | null) => (h?.kind === 'lot' ? h.key : (h?.kind ?? null));

  it('finds the deck, not the lot beneath it, and the lot again 1 m past its edge', async () => {
    const m = await mountDecks({
      decks: [eastward({ halfM: 12 })],
      buildings: [house('low', 0, 50, 10)],
      camera: CLOSE
    });
    const at = (northM: number) => m.screen(place(0, northM), 20);
    for (const northM of [0, 11, -11]) expect(under(m, at(northM)), `${northM} m`).toEqual(DECK);
    for (const northM of [13, -13]) expect(what(under(m, at(northM))), `${northM} m`).toBe('low');
  });

  it('is as wide as the deck is drawn, not as it is', async () => {
    const m = await mountDecks({
      decks: [eastward({ halfM: 2 })],
      camera: { ...TOP, zoom: 15 },
      keepDecks: true
    });
    const without = m.pixels();
    await m.giveDecks();
    const whole = m.pixels();
    const column = MAP_PX / 2;
    const rows = Array.from({ length: MAP_PX }, (_, y) => {
      const i = 4 * ((MAP_PX - 1 - y) * MAP_PX + column);
      const drawn = [0, 1, 2].some((c) => whole[i + c] !== without[i + c]);
      return { drawn, picked: what(under(m, [column + 0.5, y + 0.5])) === 'deck' };
    });
    const drawn = rows.filter((r) => r.drawn).length;
    // 4 m of deck is about two of them
    expect(drawn).toBeGreaterThanOrEqual(4);
    expect(rows.filter((r) => r.picked && !r.drawn)).toEqual([]);
    // the paint's soft edge
    expect(rows.filter((r) => r.drawn && !r.picked).length).toBeLessThanOrEqual(2);
  });

  it('finds a building in front of the deck, and one seen under it from the side', async () => {
    const front = await mountDecks({
      decks: [eastward()],
      buildings: [house('tall', -30, 20, 60)],
      camera: SOUTH
    });
    expect(what(under(front, front.screen(AT, 20)))).toBe('tall');
    expect(under(front, front.screen(place(40, 0), 20))).toEqual(DECK);

    const side = await mountDecks({
      decks: [eastward()],
      buildings: [house('beyond', 25, 20, 10)],
      camera: { ...SOUTH, pitch: 75 }
    });
    // its near wall, by a line of sight that passes 11 m up at the deck's edge
    expect(what(under(side, side.screen(place(0, 15), 5)))).toBe('beyond');
    expect(under(side, side.screen(AT, 20))).toEqual(DECK);
    expect(under(side, side.screen(place(0, -8), 19.25))).toEqual(DECK);
  });

  it('finds nothing of a deck behind a hill', async () => {
    const ridge = hillGrid((_, n) => 70 * Math.max(0, 1 - Math.abs(n + 60) / 40), { at: AT });
    const m = await mountDecks({
      decks: [eastward()],
      grid: ridge,
      terrain: ridge,
      camera: { ...SOUTH, zoom: 16, pitch: 70 }
    });
    const at = m.screen(AT, 20);
    expect(under(m, at)).toBeNull();
    // it is there: with no ground to hide it, the pick finds it
    expect(m.layer!.pick(...at, null)).toEqual(DECK);
  });

  /**
   * At pixels of the map, once its deck is given: whether the picture shows the deck there, for
   * `edge` whether it does at only some of the nine round it, and what a press finds, with the
   * ground and without.
   */
  async function presses(m: DeckMap, columns: number[], rows: number[]) {
    const without = m.pixels();
    await m.giveDecks();
    const whole = m.pixels();
    const drawnAt = (x: number, y: number) => {
      const i = 4 * ((MAP_PX - 1 - y) * MAP_PX + x);
      return [0, 1, 2].some((c) => whole[i + c] !== without[i + c]);
    };
    const all = [];
    for (const y of rows)
      for (const x of columns) {
        const drawn = drawnAt(x, y);
        const round = [-1, 0, 1].flatMap((dy) => [-1, 0, 1].map((dx) => drawnAt(x + dx, y + dy)));
        const at: [number, number] = [x + 0.5, y + 0.5];
        all.push({
          at,
          drawn,
          edge: round.some((d) => d !== drawn),
          found: what(under(m, at)),
          bare: what(m.layer!.pick(...at, null))
        });
      }
    return all;
  }

  /** The map's pixels from its edge in, that many apart. */
  const pixelsBy = (step: number) =>
    Array.from({ length: Math.ceil((MAP_PX - 2) / step) }, (_, i) => 1 + i * step);

  it.each([0.3, 0, -0.2])(
    'finds a deck whose top is %f m over the ground, not the sand under it',
    async (overM) => {
      const slope = hillGrid((_, n) => 50 + 0.05 * n, { at: AT });
      const m = await mountDecks({
        decks: [eastward({ topM: 50 + overM, halfM: 12 })],
        grid: slope,
        terrain: slope,
        camera: { ...TOP, pitch: 55 },
        keepDecks: true
      });
      m.runtime.simBuildings.setLotLooks(
        lotLooksOf([{ kind: LOT_LOOK.cleared, ring: square(0, 0, 90, AT) }])
      );
      await simSettled(m);
      await onDay(m, 150);
      const all = (await presses(m, pixelsBy(16), pixelsBy(4))).filter((p) => !p.edge);
      const deck = all.filter((p) => p.drawn);
      expect(deck.length).toBeGreaterThan(50);
      expect(deck.filter((p) => p.found !== 'deck')).toEqual([]);
      const beside = all.filter((p) => !p.drawn);
      expect(beside.filter((p) => p.found === 'look').length).toBeGreaterThan(25);
      expect(beside.filter((p) => p.found === 'deck')).toEqual([]);
    }
  );

  it.each([6, 2])(
    'finds a deck %i m up behind a thin crest only where the picture shows it',
    async (upM) => {
      const crest = hillGrid((_, n) => 50 + 12 * Math.max(0, 1 - Math.abs(n + 11) / 4), { at: AT });
      const m = await mountDecks({
        decks: [eastward({ topM: 50 + upM })],
        grid: crest,
        terrain: crest,
        camera: { ...CLOSE, pitch: 65 },
        keepDecks: true
      });
      const columns = [64, 128, 192];
      const all = await presses(m, columns, pixelsBy(1));
      expect(all.filter((p) => p.drawn && !p.edge && p.found !== 'deck')).toEqual([]);
      // it is there: with no ground to hide it, the pick finds much more of it
      const hidden = all.filter((p) => !p.drawn && p.bare === 'deck');
      expect(hidden.length).toBeGreaterThan(10 * columns.length);
      // two rows, half a metre, where the drawn ground is not quite the ground found
      const through = hidden.filter((p) => p.found === 'deck');
      expect(through.length).toBeLessThanOrEqual(2 * columns.length);
    }
  );

  it('finds a low wall before a low deck, which the picture draws over it', async () => {
    const m = await mountDecks({
      decks: [eastward({ topM: 1, halfM: 12 })],
      buildings: [house('wall', -17, 14, 2)],
      camera: { ...CLOSE, pitch: 60 }
    });
    // the line of sight meets the deck 2 m behind this place on the wall's top
    const [at, topM] = [place(0, -12), 2];
    const [drawn, deck] = [m.pixelAt(at, topM), lit('deck', UP)];
    expect(Math.max(...drawn.map((v, i) => Math.abs(v - deck[i])))).toBeLessThanOrEqual(2);
    expect(what(under(m, m.screen(at, topM)))).toBe('wall');
    expect(under(m, m.screen(place(20, 0), 1))).toEqual(DECK);
  });

  it('finds the lot under a road with no slab, and under a deck a model stands in for', async () => {
    const buildings = [house('low', 0, 50, 10)];
    const road = await mountDecks({
      decks: [eastward({}, { slab: false })],
      buildings,
      camera: CLOSE
    });
    expect(road.layer!.stats().decks).toBe(1);
    expect(what(under(road, road.screen(AT, 20)))).toBe('low');

    const both = [
      eastward({ halfM: 4 }, { id: 'w1', structure: 'bay' }, 14),
      eastward({ halfM: 4 }, { id: 'w2', structure: 'gate' }, -14)
    ];
    const m = await mountDecks({ decks: both, buildings, camera: CLOSE });
    const at = (o: DeckMap, northM: number) => what(under(o, o.screen(place(0, northM), 20)));
    expect([at(m, 14), at(m, -14)]).toEqual(['deck', 'deck']);
    const pick = DeckBatch.prototype.pick;
    const replacing = vi.spyOn(DeckBatch.prototype, 'pick').mockImplementation(function (
      this: DeckBatch,
      frame
    ) {
      pick.call(this, frame, new Set(['bay']));
    });
    expect([at(m, 14), at(m, -14)]).toEqual(['low', 'deck']);
    replacing.mockRestore();
  });

  it('a pick over a deck leaves the next frame unchanged', async () => {
    const m = await mountDecks({ decks: [eastward()], camera: TOP });
    const before = m.pixels();
    expect(under(m, m.screen(AT, 20))).toEqual(DECK);
    await m.frame();
    expect(m.pixels()).toEqual(before);
  });
});
