// GPU tests of MeshLotsLayer: a 256×256 MapLibre map over the fixture's buildings.pmtiles, the
// real module worker meshing its tiles. Each test probes the pixel at fixture parcel 3512014's
// label point (a 60 m tower in 8 stacked boxes, nothing standing north of it).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TOKENS } from '../palette';
import type { CameraFrame, HideEntry, Theme } from '../types';
import { createLotRuntime, type ModelId } from './lot-control';
import { MeshLotsLayer } from './layer';
import { DRAW_DISTANCE_CENTRE_MULT, FOG_BAND, lightUniform, meshLook, type Vec3 } from './look';
import { FIXTURE_BUILDINGS, FIXTURE_MESH_TILES, mountMeshMap, type MeshMap } from './test/gpu-map';
import type { FromWorker, ToWorker } from './types';
import { syntheticModel } from './test/synthetic-model';

type Rgb = [number, number, number];

const LOT = '3512014';
const AT: [number, number] = [-122.4179679, 37.7601348];
const TOP: CameraFrame = { center: AT, zoom: 17, pitch: 0, bearing: 0 };
/** z16 so a point 80 m up stays on the 256 px canvas. */
const PITCHED: CameraFrame = { center: AT, zoom: 16, pitch: 60, bearing: 0 };

const hexRgb = (hex: string): Rgb => {
  const h = hex.replace('#', '');
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as Rgb;
};
const land = (theme: Theme = 'light') => hexRgb(TOKENS[theme].land);
/** Largest channel difference. */
const diff = (a: Rgb | Vec3, b: Rgb | Vec3) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));
const mean = (c: Rgb) => (c[0] + c[1] + c[2]) / 3;
const to255 = (c: Vec3): Rgb => c.map((v) => Math.round(v * 255)) as Rgb;

/** fill-extrusion's shading of a flat roof in MapLibre's default light. */
function litRoof(rgb: Vec3): Rgb {
  const { dir, intensity } = lightUniform(undefined, 0);
  const lum = rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
  const d = Math.min(1, Math.max(0, dir[2]));
  const directional = 1 - intensity + (Math.max(1 - lum + intensity, 1) - (1 - intensity)) * d;
  return to255(rgb.map((v) => Math.min(1, (v + 0.03) * directional)) as Vec3);
}

let open: MeshMap | null = null;
/** Fog off unless a test asks for it: these tests read the lot state, not the haze. */
async function mount(o: Parameters<typeof mountMeshMap>[0]): Promise<MeshMap> {
  open = await mountMeshMap({ fog: false, ...o });
  await open.settle();
  return open;
}
afterEach(() => {
  open?.destroy();
  open = null;
});

/** The fragment shader's 4×4 dither order: a fragment shows while (m + 0.5) / 16 < fade. */
const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

/** Pixels differing from land by more than 8 in some channel, split by the dither's half. */
function nonLand(m: MeshMap, theme: Theme = 'light'): { low: number; high: number } {
  const buf = m.pixels();
  const l = land(theme);
  const out = { low: 0, high: 0 };
  const w = Math.sqrt(buf.length / 4);
  for (let i = 0; i < buf.length; i += 4) {
    if (diff([buf[i], buf[i + 1], buf[i + 2]], l) <= 8) continue;
    // readPixels rows run bottom-up, as gl_FragCoord does.
    const px = (i / 4) % w;
    const py = Math.floor(i / 4 / w);
    if (BAYER4[(py & 3) * 4 + (px & 3)] < 8) out.low++;
    else out.high++;
  }
  return out;
}

describe('MeshLotsLayer on the GPU', () => {
  it('renders the fixture: the control pixel is a lit roof, not ground', async () => {
    const m = await mount({ camera: TOP });
    expect(m.layer!.stats().tilesDrawn).toBeGreaterThan(0);
    const c = m.pixelAt(AT);
    expect(diff(c, land()), `control ${c}`).toBeGreaterThan(20);
    expect(diff(c, litRoof(meshLook('light').existing)), `control ${c}`).toBeLessThanOrEqual(12);
  });

  it("sim view 'cleared' draws the replaced colour flat; 'hidden' shows the ground", async () => {
    const m = await mount({ camera: TOP });
    const control = m.pixelAt(AT);
    m.runtime.control.sim.set(LOT, { view: 'cleared' });
    await m.settle();
    const cleared = m.pixelAt(AT);
    expect(diff(cleared, litRoof(meshLook('light').replaced)), `${cleared}`).toBeLessThanOrEqual(
      12
    );
    m.runtime.control.sim.set(LOT, { view: 'hidden' });
    await m.settle();
    expect(diff(m.pixelAt(AT), land())).toBeLessThanOrEqual(4);
    m.runtime.control.sim.reset(LOT);
    await m.settle();
    expect(diff(m.pixelAt(AT), control)).toBeLessThanOrEqual(2);
  });

  it('a lot cleared before its tile loads draws cleared when it arrives', async () => {
    const runtime = createLotRuntime();
    runtime.control.sim.set(LOT, { view: 'cleared' });
    const m = await mount({ camera: TOP, runtime });
    const c = m.pixelAt(AT);
    expect(diff(c, litRoof(meshLook('light').replaced)), `${c}`).toBeLessThanOrEqual(12);
  });

  it('tint highlight changes the roof to the palette colour', async () => {
    const m = await mount({ camera: TOP });
    const control = m.pixelAt(AT);
    m.runtime.control.sim.set(LOT, { tint: 'highlight' });
    await m.settle();
    const lit = m.pixelAt(AT);
    expect(mean(lit) - mean(control), `${lit} vs ${control}`).toBeGreaterThan(10);
    const palette = meshLook('light').palette;
    expect(diff(lit, litRoof([palette[3], palette[4], palette[5]]))).toBeLessThanOrEqual(12);
  });

  it('clip at 2 m lowers the building (pitched view)', async () => {
    const m = await mount({ camera: PITCHED });
    expect(diff(m.pixelAt(AT, 30), land())).toBeGreaterThan(20);
    m.runtime.control.sim.set(LOT, { clipM: 2 });
    await m.settle();
    expect(diff(m.pixelAt(AT, 30), land())).toBeLessThanOrEqual(4);
  });

  it('assignModel draws the model; removeModel restores the box', async () => {
    const m = await mount({ camera: PITCHED });
    const before = m.layer!.stats().triangles;
    expect(diff(m.pixelAt(AT, 80), land())).toBeLessThanOrEqual(4);
    const model = m.runtime.control.registerModel(syntheticModel(500, 120));
    m.runtime.control.city.assignModel(LOT, model, { anchor: AT });
    await m.settle();
    expect(diff(m.pixelAt(AT, 80), land())).toBeGreaterThan(20);
    expect(m.layer!.stats().triangles).toBeGreaterThanOrEqual(before + 500);
    m.runtime.control.city.removeModel(LOT);
    await m.settle();
    expect(diff(m.pixelAt(AT, 80), land())).toBeLessThanOrEqual(4);
    expect(diff(m.pixelAt(AT, 30), land())).toBeGreaterThan(20);
  });

  it('a new placement on an idle map is drawn with no other repaint', async () => {
    const m = await mount({ camera: PITCHED });
    const model = m.runtime.control.registerModel(syntheticModel(500, 120));
    m.runtime.control.city.assignModel(LOT, model, { anchor: AT, scale: 0.25 });
    await m.settle();
    // 50 m up: inside the 120 m model at full scale, above its 30 m top at a quarter.
    expect(diff(m.pixelAt(AT, 50), land())).toBeLessThanOrEqual(4);
    const repaint = vi.spyOn(m.map, 'triggerRepaint');
    const drawn = new Promise<void>((r) => m.map.once('render', () => r()));
    m.runtime.control.city.assignModel(LOT, model, { anchor: AT, scale: 1 });
    expect(repaint).toHaveBeenCalled();
    await drawn;
    expect(diff(m.pixelAt(AT, 50), land())).toBeGreaterThan(20);
    repaint.mockClear();
    m.runtime.control.city.setModelHidden(LOT, true);
    expect(repaint).toHaveBeenCalled();
    repaint.mockClear();
    m.runtime.control.city.removeModel(LOT);
    expect(repaint).toHaveBeenCalled();
  });

  it("a model's roof faces the camera from above (fails if model culling is inverted)", async () => {
    const m = await mount({ camera: TOP });
    const model = m.runtime.control.registerModel(syntheticModel(500, 120));
    m.runtime.control.city.assignModel(LOT, model, { anchor: AT });
    await m.settle();
    // The model has no floor: with its front faces culled, the hidden box's ground shows through.
    const c = m.pixelAt(AT, 120);
    expect(diff(c, land()), `${c}`).toBeGreaterThan(20);
    expect(diff(c, litRoof(meshLook('light').existing)), `${c}`).toBeLessThanOrEqual(15);
  });

  it('a sim view hides a city model; sim.resetAll brings it back', async () => {
    const m = await mount({ camera: PITCHED });
    const model: ModelId = m.runtime.control.registerModel(syntheticModel(500, 120));
    m.runtime.control.city.assignModel(LOT, model, { anchor: AT });
    await m.settle();
    expect(diff(m.pixelAt(AT, 80), land())).toBeGreaterThan(20);
    m.runtime.control.sim.set(LOT, { view: 'cleared' });
    await m.settle();
    expect(diff(m.pixelAt(AT, 80), land())).toBeLessThanOrEqual(4);
    m.runtime.control.sim.resetAll();
    await m.settle();
    expect(diff(m.pixelAt(AT, 80), land())).toBeGreaterThan(20);
  });

  it('unregistering a model frees it and the box stands again', async () => {
    const m = await mount({ camera: PITCHED });
    const model = m.runtime.control.registerModel(syntheticModel(500, 120));
    m.runtime.control.city.assignModel(LOT, model, { anchor: AT });
    await m.settle();
    const withModel = m.layer!.stats().gpuBytes;
    m.runtime.control.unregisterModel(model);
    await m.settle();
    expect(m.layer!.stats().gpuBytes).toBeLessThan(withModel);
    expect(diff(m.pixelAt(AT, 80), land())).toBeLessThanOrEqual(4);
    expect(diff(m.pixelAt(AT, 30), land())).toBeGreaterThan(20);
  });

  it('setTheme dark recolours without a rebuild', async () => {
    const m = await mount({ camera: TOP });
    const loads = m.layer!.stats().loads;
    const light = m.pixelAt(AT);
    m.layer!.setTheme('dark');
    await m.settle();
    const dark = m.pixelAt(AT);
    expect(m.layer!.stats().loads).toBe(loads);
    expect(mean(light) - mean(dark), `${light} vs ${dark}`).toBeGreaterThan(60);
  });

  it('the z12–13 fade drops fragments: none at z12, all at z13', async () => {
    const at = (zoom: number): CameraFrame => ({ center: AT, zoom, pitch: 0, bearing: 0 });
    const z12 = nonLand(await mount({ camera: at(12) }));
    open!.destroy();
    const half = nonLand(await mount({ camera: at(12.5) }));
    open!.destroy();
    const z13 = nonLand(await mount({ camera: at(13) }));
    expect(z12).toEqual({ low: 0, high: 0 });
    // Half way, only the dither's lower half of the 4×4 cells keeps its fragments.
    expect(half.low).toBeGreaterThan(0);
    expect(half.high).toBe(0);
    // From z13 every cell does.
    expect(z13.low).toBeGreaterThan(0);
    expect(z13.high).toBeGreaterThan(0);
  });

  for (const pitch of [0, 45, 60]) {
    it(`fog on at pitch ${pitch} leaves the buildings and tiles as fog off does`, async () => {
      const camera: CameraFrame = { center: AT, zoom: 16, pitch, bearing: 0 };
      const off = await mount({ camera, fog: false });
      const clear = off.pixels();
      const drawnOff = off.layer!.stats().tilesDrawn;
      off.destroy();
      open = null;
      const on = await mount({ camera, fog: true });
      const fogged = on.pixels();
      expect(on.layer!.stats().tilesDrawn).toBe(drawnOff);
      let worst = 0;
      for (let i = 0; i < clear.length; i++)
        worst = Math.max(worst, Math.abs(clear[i] - fogged[i]));
      expect(worst).toBeLessThanOrEqual(2);
    });
  }

  /** Renders the camera with fog off, fog on, and with no mesh at all. */
  async function fogShots(camera: CameraFrame) {
    const off = await mount({ camera, fog: false });
    const shot = { off: off.pixels(), drawnOff: off.layer!.stats().tilesDrawn, at: 0 };
    off.destroy();
    const ground = await mount({ camera, withMesh: false });
    const groundPx = ground.pixels();
    ground.destroy();
    const on = await mount({ camera, fog: true });
    shot.at = on.centreMultiple(AT, 30);
    return { ...shot, ground: groundPx, on: on.pixels(), drawnOn: on.layer!.stats().tilesDrawn };
  }
  const rgbAt = (buf: Uint8Array, i: number): Rgb => [buf[i], buf[i + 1], buf[i + 2]];

  it('past the draw distance nothing is drawn: the canvas is the ground behind', async () => {
    // Looking north at pitch 80 from far south: the tower stands past D, in a tile straddling it.
    const s = await fogShots({ center: [AT[0], AT[1] - 0.0075], zoom: 17, pitch: 80, bearing: 0 });
    expect(s.at).toBeGreaterThan(DRAW_DISTANCE_CENTRE_MULT);
    let building = 0;
    let worst = 0;
    for (let i = 0; i < s.on.length; i += 4) {
      if (diff(rgbAt(s.off, i), rgbAt(s.ground, i)) > 8) building++;
      worst = Math.max(worst, diff(rgbAt(s.on, i), rgbAt(s.ground, i)));
    }
    expect(building, 'fog off draws the tower').toBeGreaterThan(50);
    expect(worst).toBeLessThanOrEqual(2);
    expect(s.drawnOn).toBeLessThan(s.drawnOff);
  });

  it('in the fog band buildings fade into the ground behind them, never into another colour', async () => {
    const s = await fogShots({ center: [AT[0], AT[1] - 0.005], zoom: 17, pitch: 80, bearing: 0 });
    expect(s.at).toBeGreaterThan(DRAW_DISTANCE_CENTRE_MULT * (1 - FOG_BAND));
    expect(s.at).toBeLessThan(DRAW_DISTANCE_CENTRE_MULT);
    let kept = 0;
    let dropped = 0;
    let other = 0;
    for (let i = 0; i < s.on.length; i += 4) {
      const off = rgbAt(s.off, i);
      const ground = rgbAt(s.ground, i);
      if (diff(off, ground) <= 8) continue;
      const on = rgbAt(s.on, i);
      if (diff(on, off) <= 3) kept++;
      else if (diff(on, ground) <= 3) dropped++;
      else other++;
    }
    expect(kept).toBeGreaterThan(0);
    expect(dropped).toBeGreaterThan(0);
    expect(other).toBe(0);
  });

  it('the fog band thins buildings with noise, not a 4×4 grid', async () => {
    const s = await fogShots({ center: [AT[0], AT[1] - 0.005], zoom: 17, pitch: 80, bearing: 0 });
    const w = Math.sqrt(s.on.length / 4);
    // A 4×4 matrix repeats every 4 px: where the band's level barely changes over 4 px, a pixel
    // and the one 4 px to its right are kept or dropped together. Noise agrees about by chance.
    const kept = (i: number) => diff(rgbAt(s.on, i), rgbAt(s.ground, i)) > 3;
    let pairs = 0;
    let same = 0;
    for (let i = 0; i < s.on.length; i += 4) {
      const j = i + 16;
      if ((i / 4) % w >= w - 4) continue;
      const inBuilding = (k: number) => diff(rgbAt(s.off, k), rgbAt(s.ground, k)) > 8;
      if (!inBuilding(i) || !inBuilding(j)) continue;
      pairs++;
      if (kept(i) === kept(j)) same++;
    }
    expect(pairs).toBeGreaterThan(50);
    expect(same / pairs, `${same} of ${pairs} pairs agree`).toBeLessThan(0.8);
  });

  it('at pitch 70 the layer asks for the far z12 tiles MapLibre’s own zoom rule would skip', async () => {
    // At zoom 13 MapLibre's rule wants z < 12 for the far row and drops it. tileZoomToHorizon
    // reaches coveringTiles only as an option its public type leaves out: if a
    // MapLibre upgrade stopped forwarding it, the buildings would stop short of the horizon again.
    const camera: CameraFrame = { center: AT, zoom: 13, pitch: 70, bearing: 0 };
    const m = await mount({ camera, withMesh: false });
    const asked = new Set<string>();
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    const post = worker.postMessage.bind(worker);
    worker.postMessage = ((msg: { type: string; z: number; x: number; y: number }) => {
      if (msg.type === 'tile') asked.add(`${msg.z}/${msg.x}/${msg.y}`);
      post(msg);
    }) as Worker['postMessage'];
    const layer = new MeshLotsLayer({
      archiveUrl: FIXTURE_BUILDINGS,
      runtime: m.runtime,
      theme: 'light',
      coarse: false,
      fog: false,
      createWorker: () => worker
    });
    m.map.addLayer(layer);
    for (let i = 0; i < 400; i++) {
      await m.frame();
      if (asked.size > 0 && layer.stats().pending === 0) break;
    }
    expect(layer.stats().pending).toBe(0);
    const byDefault = new Set(
      m.map
        .coveringTiles({ tileSize: 512, minzoom: 12, maxzoom: 15 })
        .map((id) => `${id.canonical.z}/${id.canonical.x}/${id.canonical.y}`)
    );
    const beyond = [...asked].filter((k) => !byDefault.has(k));
    expect(beyond.length, `asked ${[...asked].join(' ')}`).toBeGreaterThan(0);
    // Looking north: z12 tiles past the farthest row MapLibre's rule keeps (it wants z < 12 there).
    const farthestDefault = Math.min(
      ...[...byDefault].filter((k) => k.startsWith('12/')).map((k) => Number(k.split('/')[2]))
    );
    expect(
      beyond.some((k) => k.startsWith('12/') && Number(k.split('/')[2]) < farthestDefault),
      `beyond the default: ${beyond.join(' ')}; default: ${[...byDefault].join(' ')}`
    ).toBe(true);
  });

  // ---- lot days (spec sec-lotdays) ----

  /** Writes the lot's hide windows as a swap would and sets the clock's day. */
  function hide(m: MeshMap, entries: [number, number | undefined][]): void {
    const list: HideEntry[] = entries.map(([day, until]) => ({ parcelId: LOT, day, until }));
    m.runtime.lotDays.commit(m.runtime.lotDays.replace(list));
  }
  async function onDay(m: MeshMap, day: number): Promise<void> {
    m.runtime.simBuildings.setClock({ day, theme: 'light', pulse: null });
    await m.frame();
  }
  /** The control pixel's look: the nearer of the replaced roof and the standing one (control). */
  function lotLook(px: Rgb, control: Rgb): string {
    const cleared = diff(px, litRoof(meshLook('light').replaced));
    const standing = diff(px, control);
    if (cleared < standing && cleared <= 12) return 'cleared';
    if (standing <= 2) return 'standing';
    return `rgb(${px})`;
  }

  it('a lot day clears the lot on its days only, with no texel write while scrubbing', async () => {
    const m = await mount({ camera: TOP });
    const control = m.pixelAt(AT);
    hide(m, [[100, 200]]);
    await onDay(m, 50);
    const rows = vi.spyOn(m.runtime.store, 'takeDirtyRows');
    const seen: string[] = [];
    for (const day of [50, 100, 150, 199, 200, 250, 150]) {
      await onDay(m, day);
      const px = m.pixelAt(AT);
      seen.push(`${day}: ${lotLook(px, control)}`);
    }
    expect(seen).toEqual([
      '50: standing',
      '100: cleared',
      '150: cleared',
      '199: cleared',
      '200: standing',
      '250: standing',
      '150: cleared'
    ]);
    expect(rows.mock.results.length).toBeGreaterThan(0);
    expect(rows.mock.results.every((r) => r.value === null)).toBe(true);
  });

  it('a sim view wins over a lot day', async () => {
    const m = await mount({ camera: TOP });
    const control = m.pixelAt(AT);
    hide(m, [[100, undefined]]);
    await onDay(m, 150);
    expect(lotLook(m.pixelAt(AT), control)).toBe('cleared');
    m.runtime.control.sim.set(LOT, { view: 'standing' });
    await m.frame();
    expect(lotLook(m.pixelAt(AT), control)).toBe('standing');
    m.runtime.control.sim.set(LOT, { view: 'hidden' });
    await m.frame();
    expect(diff(m.pixelAt(AT), land())).toBeLessThanOrEqual(4);
    m.runtime.control.sim.reset(LOT);
    await m.frame();
    expect(lotLook(m.pixelAt(AT), control)).toBe('cleared');
  });

  it("a lot day hides the lot's city model", async () => {
    const m = await mount({ camera: PITCHED });
    const model: ModelId = m.runtime.control.registerModel(syntheticModel(500, 120));
    m.runtime.control.city.assignModel(LOT, model, { anchor: AT });
    await m.settle();
    hide(m, [[100, 200]]);
    await onDay(m, 50);
    expect(diff(m.pixelAt(AT, 80), land())).toBeGreaterThan(20);
    await onDay(m, 150);
    expect(diff(m.pixelAt(AT, 80), land())).toBeLessThanOrEqual(4);
    // Cleared flat, as a sim view 'cleared' draws it: nothing stands 30 m up.
    expect(diff(m.pixelAt(AT, 30), land())).toBeLessThanOrEqual(4);
    await onDay(m, 250);
    expect(diff(m.pixelAt(AT, 80), land())).toBeGreaterThan(20);
  });

  it('a lot with several windows is cleared in each and standing between', async () => {
    const m = await mount({ camera: TOP });
    const control = m.pixelAt(AT);
    // Unsorted and with a touching pair: merged to [100, 200), [300, 500).
    hide(m, [
      [400, 500],
      [100, 200],
      [300, 400]
    ]);
    expect(m.runtime.lotDays.windows(LOT)).toEqual([
      [100, 200],
      [300, 500]
    ]);
    const seen: string[] = [];
    for (const day of [50, 150, 250, 350, 450, 550]) {
      await onDay(m, day);
      const px = m.pixelAt(AT);
      seen.push(`${day}: ${lotLook(px, control)}`);
    }
    expect(seen).toEqual([
      '50: standing',
      '150: cleared',
      '250: standing',
      '350: cleared',
      '450: cleared',
      '550: standing'
    ]);
  });

  it('a lot day past the first texture line still clears its lot (ruling S6: textures grow)', async () => {
    const m = await mount({ camera: TOP });
    const control = m.pixelAt(AT);
    await onDay(m, 150);
    const days = m.runtime.lotDays;
    expect(days.lines).toBe(1);
    expect(days.windowLines).toBe(1);
    // 2,100 other lots, one window each, before this lot's: its window and some lot texels sit
    // past the first line of each texture, which the layer allocated a line high.
    const list: HideEntry[] = [];
    for (let i = 0; i < 2100; i++) list.push({ parcelId: `filler-${i}`, day: 10, until: 20 });
    days.commit(days.replace(list));
    days.commit(days.replace([...list, { parcelId: LOT, day: 100, until: 200 }]));
    expect(days.windowLines).toBeGreaterThan(1);
    expect(days.lines).toBeGreaterThan(1);
    await m.frame();
    expect(lotLook(m.pixelAt(AT), control)).toBe('cleared');
  });

  it("draws the fixture's mesh tiles through the real worker: the control pixel is a lit roof", async () => {
    const m = await mount({ camera: TOP, layerOptions: { meshArchiveUrl: FIXTURE_MESH_TILES } });
    expect(m.layer!.stats()).toMatchObject({ meshFallbacks: 0 });
    expect(m.layer!.stats().meshTiles).toBeGreaterThan(0);
    const c = m.pixelAt(AT);
    expect(diff(c, litRoof(meshLook('light').existing)), `control ${c}`).toBeLessThanOrEqual(12);
    m.runtime.control.sim.set(LOT, { view: 'hidden' });
    await m.settle();
    expect(diff(m.pixelAt(AT), land())).toBeLessThanOrEqual(4);
  });

  it('with mesh tiles it also asks for the neighbours whose pieces may reach into view', async () => {
    // AT lies about 2,000 units from its z15 tile's west and north edges; at zoom 16 the 256 px
    // view reaches about 1,000 units from AT, inside the 2,048-unit overhang of those neighbours.
    const camera: CameraFrame = { center: AT, zoom: 16, pitch: 0, bearing: 0 };
    const askedWith = async (meshArchiveUrl: string | null): Promise<Set<string>> => {
      const m = await mount({ camera, withMesh: false });
      const asked = new Set<string>();
      const silent = {
        onmessage: null,
        postMessage(msg: ToWorker) {
          if (msg.type === 'tile') asked.add(`${msg.z}/${msg.x}/${msg.y}`);
        },
        terminate() {}
      };
      const layer = new MeshLotsLayer({
        archiveUrl: FIXTURE_BUILDINGS,
        meshArchiveUrl,
        runtime: m.runtime,
        theme: 'light',
        coarse: false,
        fog: false,
        createWorker: () => silent as unknown as Worker
      });
      m.map.addLayer(layer);
      await m.frame();
      await m.frame();
      const covering = new Set(
        m.map
          .coveringTiles({ tileSize: 512, minzoom: 12, maxzoom: 15 })
          .map((id) => `${id.canonical.z}/${id.canonical.x}/${id.canonical.y}`)
      );
      for (const k of covering) expect(asked.has(k), k).toBe(true);
      for (const k of covering) asked.delete(k);
      m.destroy();
      open = null;
      return asked;
    };
    expect([...(await askedWith(null))]).toEqual([]);
    expect([...(await askedWith(FIXTURE_MESH_TILES))].sort()).toEqual(
      ['15/5240/12666', '15/5240/12667', '15/5241/12666'].sort()
    );
  });

  it('counts mesh tiles and fallbacks in stats', async () => {
    // Centred on the edge between z15 columns 5241 and 5242, so the view wants two z15 tiles.
    const camera: CameraFrame = {
      center: [-122.40966796875, AT[1]],
      zoom: 16,
      pitch: 0,
      bearing: 0
    };
    const m = await mount({ camera, withMesh: false });
    // A worker that answers the first z15 tile from the mesh archive, the second from the
    // buildings archive (a fallback), and leaves the rest unanswered.
    const answered: string[] = [];
    const replies: ('mesh' | 'mvt')[] = ['mesh', 'mvt'];
    const worker = {
      onmessage: null as ((e: MessageEvent<FromWorker>) => void) | null,
      postMessage(msg: ToWorker) {
        if (msg.type !== 'tile' || msg.z !== 15) return;
        const source = replies.shift();
        if (!source) return;
        answered.push(`${msg.z}/${msg.x}/${msg.y}`);
        const reply: FromWorker = {
          type: 'tile',
          z: msg.z,
          x: msg.x,
          y: msg.y,
          mesh: null,
          source
        };
        queueMicrotask(() => worker.onmessage?.({ data: reply } as MessageEvent<FromWorker>));
      },
      terminate() {}
    };
    const layer = new MeshLotsLayer({
      archiveUrl: FIXTURE_BUILDINGS,
      meshArchiveUrl: FIXTURE_MESH_TILES,
      runtime: m.runtime,
      theme: 'light',
      coarse: false,
      fog: false,
      createWorker: () => worker as unknown as Worker
    });
    m.map.addLayer(layer);
    for (let i = 0; i < 100 && layer.stats().tilesLoaded < 2; i++) await m.frame();
    expect(answered).toHaveLength(2);
    expect(layer.stats()).toMatchObject({ tilesLoaded: 2, meshTiles: 1, meshFallbacks: 1 });
  });

  it('a buildings tile below z14 is not a fallback', async () => {
    const camera: CameraFrame = { center: AT, zoom: 13, pitch: 0, bearing: 0 };
    const m = await mount({ camera, withMesh: false });
    let repliedZ: number | null = null;
    const worker = {
      onmessage: null as ((e: MessageEvent<FromWorker>) => void) | null,
      postMessage(msg: ToWorker) {
        if (msg.type !== 'tile' || repliedZ !== null) return;
        repliedZ = msg.z;
        const reply: FromWorker = {
          type: 'tile',
          z: msg.z,
          x: msg.x,
          y: msg.y,
          mesh: null,
          source: 'mvt'
        };
        queueMicrotask(() => worker.onmessage?.({ data: reply } as MessageEvent<FromWorker>));
      },
      terminate() {}
    };
    const layer = new MeshLotsLayer({
      archiveUrl: FIXTURE_BUILDINGS,
      meshArchiveUrl: FIXTURE_MESH_TILES,
      runtime: m.runtime,
      theme: 'light',
      coarse: false,
      fog: false,
      createWorker: () => worker as unknown as Worker
    });
    m.map.addLayer(layer);
    for (let i = 0; i < 100 && layer.stats().tilesLoaded < 1; i++) await m.frame();
    expect(repliedZ).toBe(13);
    expect(layer.stats()).toMatchObject({ tilesLoaded: 1, meshTiles: 0, meshFallbacks: 0 });
  });

  it('posts both archive URLs, resolved against the page, on init', async () => {
    const m = await mount({ camera: TOP, withMesh: false });
    const posted: ToWorker[] = [];
    const worker = {
      onmessage: null,
      postMessage: (msg: ToWorker) => void posted.push(msg),
      terminate() {}
    };
    const layer = new MeshLotsLayer({
      archiveUrl: FIXTURE_BUILDINGS,
      meshArchiveUrl: FIXTURE_MESH_TILES,
      runtime: m.runtime,
      theme: 'light',
      coarse: false,
      fog: false,
      createWorker: () => worker as unknown as Worker
    });
    m.map.addLayer(layer);
    expect(posted[0]).toEqual({
      type: 'init',
      url: new URL(FIXTURE_BUILDINGS, location.href).href,
      meshUrl: new URL(FIXTURE_MESH_TILES, location.href).href
    });
    m.map.removeLayer(layer.id);
    const plain = new MeshLotsLayer({
      archiveUrl: FIXTURE_BUILDINGS,
      runtime: m.runtime,
      theme: 'light',
      coarse: false,
      fog: false,
      createWorker: () => worker as unknown as Worker
    });
    posted.length = 0;
    m.map.addLayer(plain);
    expect(posted[0]).toEqual({
      type: 'init',
      url: new URL(FIXTURE_BUILDINGS, location.href).href,
      meshUrl: null
    });
  });

  it('a removed and re-added layer reports its pending tiles again', async () => {
    const m = await mount({ camera: TOP, withMesh: false });
    const calls: number[] = [];
    // A worker that never answers keeps the first request pending.
    const silent = { postMessage() {}, terminate() {}, onmessage: null } as unknown as Worker;
    const layer = new MeshLotsLayer({
      archiveUrl: FIXTURE_BUILDINGS,
      runtime: m.runtime,
      theme: 'light',
      coarse: false,
      fog: false,
      onPendingChange: (n) => calls.push(n),
      createWorker: () => silent
    });
    const frame = async () => {
      m.map.triggerRepaint();
      await new Promise<void>((r) => m.map.once('render', () => r()));
    };
    m.map.addLayer(layer);
    await frame();
    expect(calls).toEqual([1]);
    m.map.removeLayer(layer.id);
    expect(calls).toEqual([1, 0]);
    m.map.addLayer(layer);
    await frame();
    expect(calls).toEqual([1, 0, 1]);
  });
});
