// GPU tests of MeshLotsLayer.pick and its recovery from a lost WebGL context, on the fixture's
// buildings.pmtiles around parcel 3512014 (a 60 m tower in 8 stacked boxes, nothing north of it).
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ParcelId } from '$lib/data/parcel';
import type { CameraFrame } from '../types';
import { MeshLotsLayer } from './layer';
import { createLotRuntime, type LotRuntime } from './lot-control';
import { FIXTURE_BUILDINGS, MAP_PX, mountMeshMap, type MeshMap } from './test/gpu-map';
import { syntheticModel } from './test/synthetic-model';

const LOT = '3512014';
const AT: [number, number] = [-122.4179679, 37.7601348];
const TOP: CameraFrame = { center: AT, zoom: 17, pitch: 0, bearing: 0 };
/** z16 so a point 80 m up stays on the 256 px canvas. */
const PITCHED: CameraFrame = { center: AT, zoom: 16, pitch: 60, bearing: 0 };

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
    if (m.layer!.pick(x, y)?.parcelId === id) return id;
  }
  throw new Error('no other parcel picks at its centre');
}

const waitFor = (m: MeshMap, event: 'webglcontextlost' | 'webglcontextrestored') =>
  new Promise<void>((r) => m.map.once(event, () => r()));

describe('MeshLotsLayer.pick', () => {
  it('pick returns the parcel at its label point', async () => {
    const m = await mount({ camera: TOP });
    expect(m.layer!.pick(...m.screen(AT))).toMatchObject({ key: LOT, parcelId: LOT });
    expect(m.layer!.pick(...m.screen(AT))!.heightM).toBeGreaterThan(50);
  });

  it('a cleared lot does not pick; nor does a hidden one', async () => {
    const m = await mount({ camera: TOP });
    m.runtime.control.sim.set(LOT, { view: 'cleared' });
    await m.settle();
    expect(m.layer!.pick(...m.screen(AT))?.parcelId).not.toBe(LOT);
    m.runtime.control.sim.set(LOT, { view: 'hidden' });
    await m.settle();
    expect(m.layer!.pick(...m.screen(AT))?.parcelId).not.toBe(LOT);
  });

  it('a model instance picks as its lot', async () => {
    const m = await mount({ camera: PITCHED });
    // Nothing stands 80 m up over the 60 m tower until the 120 m model does.
    expect(m.layer!.pick(...m.screen(AT, 80))).toBeNull();
    const model = m.runtime.control.registerModel(syntheticModel(500, 120));
    m.runtime.control.city.assignModel(LOT, model, { anchor: AT });
    await m.settle();
    expect(m.layer!.pick(...m.screen(AT, 80))).toMatchObject({ parcelId: LOT });
  });

  it('the z12 fade: a dithered-out fragment never picks', async () => {
    const m = await mount({ camera: { ...TOP, zoom: 12 } });
    expect(m.layer!.stats().tilesDrawn).toBeGreaterThan(0);
    expect(m.layer!.pick(...m.screen(AT))).toBeNull();
  });

  it('past the draw distance nothing picks', async () => {
    // As layer.gpu's draw-distance case: the tower stands past D, in a tile straddling it.
    const camera: CameraFrame = {
      center: [AT[0], AT[1] - 0.0075],
      zoom: 17,
      pitch: 80,
      bearing: 0
    };
    const off = await mount({ camera, fog: false });
    expect(off.layer!.pick(...off.screen(AT, 30))?.parcelId).toBe(LOT);
    const on = await mount({ camera, fog: true });
    expect(on.layer!.pick(...on.screen(AT, 30))).toBeNull();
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
      const hit = on.layer!.pick(x, y);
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
    expect(m.layer!.pick(...m.screen(AT))?.parcelId).toBe(LOT);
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
    expect(expected.layer!.pick(...expected.screen(AT, 120))?.parcelId).toBe(LOT);
    expect(expected.layer!.pick(...expected.screen(otherAt))?.parcelId).not.toBe(other);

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
    expect(m.layer!.pick(...m.screen(AT, 120))?.parcelId).toBe(LOT);
    expect(m.layer!.pick(...m.screen(otherAt))?.parcelId).not.toBe(other);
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
