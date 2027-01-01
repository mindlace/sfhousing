// GPU tests of MeshLotsLayer: a 256×256 MapLibre map over the fixture's buildings.pmtiles, the
// real module worker meshing its tiles. Each test probes the pixel at fixture parcel 3512014's
// label point (a 60 m tower in 8 stacked boxes, nothing standing north of it).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { groundAt } from '$lib/data/ground-codec';
import { tileUnitMetres } from '$lib/data/mesh-grid';
import { WALL_NORMAL_Z } from '$lib/data/mesh-tile';
import { nearerShare } from '../ground/depth';
import { buildDeckMesh } from '../decks/build';
import { farGround } from '../ground/far';
import { CENTER } from '../camera';
import { createMapGround, type MapGroundOwner } from '../ground/map-ground';
import { standOfModel } from '../ground/stand';
import { packTimedCell } from '../pack-timed';
import { metersPerPixel } from '../height/labels';
import { TOKENS } from '../palette';
import { deckThrough } from '../test/decks';
import { hillGrid, offset, square } from '../test/hill-grid';
import { lotLooksOf, squareLot } from '../test/lot-looks';
import { LOT_LOOK, type CameraFrame, type HideEntry, type Theme } from '../types';
import { createLotRuntime, type LotRuntime, type ModelId } from './lot-control';
import { MeshLotsLayer, type MeshLotsOptions } from './layer';
import { ATTR, FRAGMENT_SHADER, VERTEX_SHADER, withDefines } from './shaders';
import { DRAW_DISTANCE_CENTRE_MULT, FOG_BAND, lightUniform, meshLook, type Vec3 } from './look';
import {
  FIXTURE_BUILDINGS,
  FIXTURE_MESH_TILES,
  loseContext,
  mountMeshMap,
  type MeshMap
} from './test/gpu-map';
import { coreWorker, type Building } from './test/core-worker';
import { featureIn, groundBody, storedNormals } from './test/ground-vertices';
import { B as BASE_DAY, building, item } from './test/sim-cells';
import { meshFeatures } from './build';
import { tileToLngLat } from './ground-bits';
import {
  STRIDE,
  type FromWorker,
  type MeshPart,
  type TileMeshData,
  type TileRef,
  type ToWorker
} from './types';
import { litCorner } from './test/lighting';
import { syntheticModel } from './test/synthetic-model';

type Rgb = [number, number, number];

const GROUND_FILES = { terrain: 't', ground: 'g' };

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

/** A mesh tile as decoded, holding no part: what the stats tests answer for a held tile. */
const decoded = (t: { z: number; x: number; y: number }): TileMeshData => ({
  z: t.z,
  x: t.x,
  y: t.y,
  extent: 8192,
  parts: [],
  triangles: 0
});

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
    // The tower stands near the middle of the band, where about half the pixels are kept and two
    // kept or dropped by chance agree half the time.
    const s = await fogShots({ center: [AT[0], AT[1] - 0.0056], zoom: 17, pitch: 80, bearing: 0 });
    const w = Math.sqrt(s.on.length / 4);
    // A 4×4 matrix repeats every 4 px: where the band's level barely changes over 4 px, a pixel
    // and the one 4 px to its right are kept or dropped together. Noise agrees about by chance.
    const kept = (i: number) => diff(rgbAt(s.on, i), rgbAt(s.ground, i)) > 3;
    let building = 0;
    let shown = 0;
    let pairs = 0;
    let same = 0;
    for (let i = 0; i < s.on.length; i += 4) {
      const j = i + 16;
      const inBuilding = (k: number) => diff(rgbAt(s.off, k), rgbAt(s.ground, k)) > 8;
      if (!inBuilding(i)) continue;
      building++;
      if (kept(i)) shown++;
      if ((i / 4) % w >= w - 4 || !inBuilding(j)) continue;
      pairs++;
      if (kept(i) === kept(j)) same++;
    }
    expect(shown / building, `${shown} of ${building} kept`).toBeGreaterThan(0.4);
    expect(shown / building, `${shown} of ${building} kept`).toBeLessThan(0.6);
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

  it("keeps the worker's far ground with the grid: the page makes none", async () => {
    const m = await mount({ camera: TOP, withMesh: false });
    const grid = hillGrid(() => 90);
    const far = farGround(hillGrid(() => 40));
    const worker = {
      onmessage: null as ((e: MessageEvent<FromWorker>) => void) | null,
      postMessage(msg: ToWorker) {
        if (msg.type !== 'init') return;
        const data: FromWorker = { type: 'ground', grid, far };
        queueMicrotask(() => worker.onmessage?.({ data } as MessageEvent<FromWorker>));
      },
      terminate() {}
    };
    const ground = createMapGround(GROUND_FILES);
    m.map.addLayer(
      new MeshLotsLayer({
        archiveUrl: FIXTURE_BUILDINGS,
        runtime: m.runtime,
        theme: 'light',
        coarse: false,
        fog: false,
        ground,
        groundUrl: '/ground.bin',
        createWorker: () => worker as unknown as Worker
      })
    );
    await expect.poll(() => ground.state).toBe('ready');
    expect(farGround(ground.grid!)).toBe(far);
  });

  it('says that the decks are in, or have failed, and asks for no tile again', async () => {
    const m = await mount({ camera: TOP, withMesh: false });
    const said: string[] = [];
    const worker = {
      onmessage: null as ((e: MessageEvent<FromWorker>) => void) | null,
      postMessage() {},
      terminate() {}
    };
    m.map.addLayer(
      new MeshLotsLayer({
        archiveUrl: FIXTURE_BUILDINGS,
        runtime: m.runtime,
        theme: 'light',
        coarse: false,
        ground: createMapGround(GROUND_FILES),
        groundUrl: '/ground.bin',
        decksUrl: '/decks.bin',
        onDecks: () => said.push('decks'),
        onDecksFailed: (message) => said.push(message),
        onArchiveError: (message) => said.push(`archive: ${message}`),
        createWorker: () => worker as unknown as Worker
      })
    );
    const mesh = buildDeckMesh(
      [],
      hillGrid(() => 90)
    );
    const reply = (data: FromWorker) => worker.onmessage?.({ data } as MessageEvent<FromWorker>);
    reply({ type: 'decks', mesh });
    reply({ type: 'decksFailed', message: 'decks: HTTP 503' });
    expect(said).toEqual(['decks', 'decks: HTTP 503']);
  });

  it('added again after its decks failed, it asks for them no more', async () => {
    const m = await mount({ camera: TOP, withMesh: false });
    const asked: (string | null)[] = [];
    let failed = 0;
    const worker = {
      onmessage: null as ((e: MessageEvent<FromWorker>) => void) | null,
      postMessage: (msg: ToWorker) => void (msg.type === 'init' && asked.push(msg.decksUrl)),
      terminate() {}
    };
    const layer = new MeshLotsLayer({
      archiveUrl: FIXTURE_BUILDINGS,
      runtime: m.runtime,
      theme: 'light',
      coarse: false,
      ground: createMapGround(GROUND_FILES),
      groundUrl: '/ground.bin',
      decksUrl: '/decks.bin',
      onDecksFailed: () => failed++,
      createWorker: () => worker as unknown as Worker
    });
    const url = new URL('/decks.bin', location.href).href;
    const again = () => {
      m.map.addLayer(layer);
      m.map.removeLayer(layer.id);
    };
    again();
    again();
    expect(asked).toEqual([url, url]);
    m.map.addLayer(layer);
    worker.onmessage!({
      data: { type: 'decksFailed', message: 'decks: HTTP 503' }
    } as MessageEvent<FromWorker>);
    m.map.removeLayer(layer.id);
    again();
    expect(asked).toEqual([url, url, url, null]);
    expect(failed).toBe(1);
  });

  describe('its worker fails', () => {
    /** A layer over a worker the test speaks for, and what it tells the page. */
    async function spokenFor() {
      const m = await mount({ camera: TOP, withMesh: false });
      const said: string[] = [];
      const posted: ToWorker[] = [];
      let made = 0;
      const worker = {
        onmessage: null as ((e: MessageEvent<FromWorker>) => void) | null,
        onerror: null as ((e: Event) => void) | null,
        postMessage: (msg: ToWorker) => void posted.push(msg),
        terminate() {}
      };
      const ground = createMapGround(GROUND_FILES);
      vi.spyOn(console, 'warn').mockImplementation((text) => void said.push(String(text)));
      const layer = new MeshLotsLayer({
        archiveUrl: FIXTURE_BUILDINGS,
        runtime: m.runtime,
        theme: 'light',
        coarse: false,
        ahead: false,
        ground,
        groundUrl: '/ground.bin',
        decksUrl: '/decks.bin',
        onDecksFailed: (message) => said.push(`decks: ${message}`),
        onArchiveError: (message) => said.push(`archive: ${message}`),
        createWorker: () => {
          made++;
          return worker as unknown as Worker;
        }
      });
      m.map.addLayer(layer);
      const grid = hillGrid(() => 90);
      const across: [number, number][] = [
        [-60, 0],
        [60, 0]
      ];
      const deck = deckThrough(across, { at: AT, topM: 110 });
      return {
        layer,
        frame: () => m.frame(),
        workersMade: () => made,
        ground,
        said,
        reply: (data: FromWorker) => worker.onmessage!({ data } as MessageEvent<FromWorker>),
        giveGround: () => ({ type: 'ground', grid, far: farGround(grid) }) as const,
        decks: { type: 'decks', mesh: buildDeckMesh([deck], grid) } as const,
        fail: () => worker.onerror?.(new Event('error')),
        /** The tiles asked for and not cancelled, once there are some. */
        asked: async () => {
          await expect.poll(() => posted.some((p) => p.type === 'tile')).toBe(true);
          return posted.filter((p) => p.type === 'tile');
        }
      };
    }

    it('before the ground is in: the map is flat, and the buildings are reported once', async () => {
      const { layer, ground, said, fail } = await spokenFor();
      fail();
      expect(ground.state).toBe('flat');
      expect(said).toEqual([
        'map ground: the mesh worker failed; the map is flat',
        'archive: the mesh worker failed'
      ]);
      expect(layer.stats().pending).toBe(0);
    });

    it('with the ground in, held back or not, and no decks: only the decks are out', async () => {
      for (const held of [false, true]) {
        const { ground, said, reply, giveGround, asked, fail } = await spokenFor();
        if (held) ground.hold();
        reply(giveGround());
        for (const { z, x, y } of await asked())
          reply({ type: 'tile', z, x, y, mesh: null, source: 'mvt', decodeMs: 0 } as FromWorker);
        fail();
        fail();
        expect(said).toEqual(['decks: the mesh worker failed']);
        ground.release();
        expect(ground.state).toBe('ready');
        vi.restoreAllMocks();
      }
    });

    it('with everything in: nothing is said, and nothing is lost', async () => {
      const { layer, frame, ground, said, reply, giveGround, decks, asked, fail } =
        await spokenFor();
      reply(giveGround());
      reply(decks);
      for (const { z, x, y } of await asked())
        reply({ type: 'tile', z, x, y, mesh: null, source: 'mvt', decodeMs: 0 } as FromWorker);
      await expect.poll(() => layer.stats().pending).toBe(0);
      const loaded = layer.stats().tilesLoaded;
      fail();
      expect([said, ground.state, layer.stats().tilesLoaded]).toEqual([[], 'ready', loaded]);
      await frame();
      expect(layer.stats().decks).toBe(1);
    });

    it('its decks come after they were given up: none is drawn', async () => {
      const { layer, frame, said, reply, giveGround, decks, fail } = await spokenFor();
      reply(giveGround());
      fail();
      reply(decks);
      await frame();
      await frame();
      expect(layer.stats().decks).toBe(0);
      expect(said.filter((s) => s.startsWith('decks'))).toEqual(['decks: the mesh worker failed']);
    });

    it('Retry on a layer taken down for good starts no worker', async () => {
      const { layer, workersMade, fail } = await spokenFor();
      fail();
      layer.dispose();
      layer.retry();
      expect(workersMade()).toBe(1);
    });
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
          mesh: source === 'mesh' ? decoded(msg) : null,
          source,
          decodeMs: 0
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

  it('keeps the mesh decode count, total and largest in stats', async () => {
    // Centred on the edge between two z15 columns, so the view wants two z15 tiles.
    const camera: CameraFrame = {
      center: [-122.40966796875, AT[1]],
      zoom: 16,
      pitch: 0,
      bearing: 0
    };
    const m = await mount({ camera, withMesh: false });
    const replies: { source: 'mesh' | 'mvt'; decodeMs: number; empty?: boolean }[] = [
      { source: 'mesh', decodeMs: 2 },
      { source: 'mesh', decodeMs: 5 }
    ];
    let next = 0;
    const worker = {
      onmessage: null as ((e: MessageEvent<FromWorker>) => void) | null,
      postMessage(msg: ToWorker) {
        if (msg.type !== 'tile' || msg.z !== 15 || next >= replies.length) return;
        const { empty, ...r } = replies[next++];
        const reply: FromWorker = {
          type: 'tile',
          z: msg.z,
          x: msg.x,
          y: msg.y,
          mesh: empty ? null : decoded(msg),
          ...r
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
    expect(layer.stats()).toMatchObject({
      meshDecodes: 2,
      meshDecodeMsTotal: 7,
      meshDecodeMsMax: 5
    });
  });

  it('an empty mesh tile counts neither as a decode nor as a mesh tile', async () => {
    const camera: CameraFrame = {
      center: [-122.40966796875, AT[1]],
      zoom: 16,
      pitch: 0,
      bearing: 0
    };
    const m = await mount({ camera, withMesh: false });
    // The first z15 tile decoded; the second one the archive does not hold.
    const replies = [decoded, () => null];
    const worker = {
      onmessage: null as ((e: MessageEvent<FromWorker>) => void) | null,
      postMessage(msg: ToWorker) {
        if (msg.type !== 'tile' || msg.z !== 15) return;
        const reply = replies.shift();
        if (!reply) return;
        const mesh = reply(msg);
        const message: FromWorker = {
          type: 'tile',
          z: msg.z,
          x: msg.x,
          y: msg.y,
          mesh,
          source: 'mesh',
          decodeMs: mesh ? 3 : 0
        };
        queueMicrotask(() => worker.onmessage?.({ data: message } as MessageEvent<FromWorker>));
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
    expect(layer.stats()).toMatchObject({
      tilesLoaded: 2,
      meshTiles: 1,
      meshDecodes: 1,
      meshDecodeMsTotal: 3,
      meshFallbacks: 0
    });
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
          source: 'mvt',
          decodeMs: 0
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

  describe('towers', () => {
    const sq = (eastM: number, northM: number, sideM: number) => square(eastM, northM, sideM, AT);
    /** A part of these buildings at the tile, in units of `extent` a tile. */
    const partAt = (t: TileRef, extent: number, buildings: Building[]): MeshPart =>
      meshFeatures(buildings.map(({ key, ring, ...o }) => featureIn(t, extent, key, [ring], o)))[0];
    /** The same as a tower's part. */
    const towerPartAt = (
      t: TileRef,
      buildings: Building[]
    ): MeshPart & { normals: ArrayBuffer } => {
      const part = partAt(t, 4096, buildings);
      const { buffer } = storedNormals(part, tileUnitMetres(t.z, t.y, 4096));
      return { ...part, normals: buffer };
    };
    /** A map whose worker answers the tile holding AT at one zoom with these parts, no other. */
    async function mountParts(
      camera: CameraFrame,
      z: number,
      partsOf: (t: TileRef) => MeshPart[]
    ): Promise<MeshMap> {
      const worker = {
        onmessage: null as ((e: MessageEvent<FromWorker>) => void) | null,
        postMessage(msg: ToWorker) {
          if (msg.type !== 'tile') return;
          const { z: atZ, x, y } = msg;
          const [west, north] = tileToLngLat(msg, 1, 0, 0);
          const [east, south] = tileToLngLat(msg, 1, 1, 1);
          const holds = west <= AT[0] && AT[0] < east && south < AT[1] && AT[1] <= north;
          const parts = atZ === z && holds ? partsOf(msg) : null;
          const triangles = (parts ?? []).reduce((n, p) => n + p.indices.length / 3, 0);
          const mesh = parts && { z: atZ, x, y, extent: 4096, parts, triangles };
          const source = z < 14 ? 'mvt' : 'mesh';
          const data: FromWorker = { type: 'tile', z: atZ, x, y, mesh, source, decodeMs: 0 };
          queueMicrotask(() => worker.onmessage?.({ data } as MessageEvent<FromWorker>));
        },
        terminate() {}
      };
      return mount({
        camera,
        layerOptions: {
          meshArchiveUrl: 'mesh',
          createWorker: () => worker as unknown as Worker
        }
      });
    }
    const shown = (m: MeshMap, at: [number, number]) => diff(m.pixelAt(at), land()) > 20;

    /** A map whose worker's core serves these buildings as encoded mesh tiles. */
    const mountTowers = (camera: CameraFrame, buildings: Building[]) =>
      mount({
        camera,
        layerOptions: { meshArchiveUrl: 'mesh', createWorker: coreWorker(buildings) }
      });
    const mountFixture = (camera: CameraFrame) =>
      mount({ camera, layerOptions: { meshArchiveUrl: FIXTURE_MESH_TILES } });
    const lotAt = (m: MeshMap, at: [number, number], zM = 0) => {
      const hit = m.layer!.pick(...m.screen(at, zM), null);
      return hit?.kind === 'lot' ? hit.key : null;
    };
    /** Moves there and draws. */
    async function go(m: MeshMap, camera: Partial<CameraFrame>) {
      m.map.jumpTo(camera);
      await m.settle();
    }

    const TOWER: Building = { key: 'tower', ring: sq(0, 0, 20), tower: true };

    it.each([14.5, 16, 17])('draws a tower’s whole shape at zoom %d', async (zoom) => {
      // the middle of a fin half a metre wide, 40 m up
      const fin = offset(2.22, -1.01, AT);
      const m = await mountFixture({ ...PITCHED, zoom });
      // a pixel's middle on the fin's, which is no wider than one
      const [x] = m.screen(fin, 40);
      const pxPerM = m.screen(offset(3.22, -1.01, AT), 40)[0] - x;
      await go(m, { center: offset((x - Math.floor(x) - 0.5) / pxPerM, 0, AT) });
      const drawn = m.pixelAt(fin, 40);
      expect(lotAt(m, fin, 40)).toBe(LOT);
      m.runtime.control.sim.set(LOT, { view: 'hidden' });
      await m.settle();
      expect(diff(drawn, m.pixelAt(fin, 40))).toBeGreaterThan(20);
    });

    it('draws every part of a tile, and counts them', async () => {
      const m = await mountParts({ ...TOP, zoom: 16 }, 15, (t) => [
        partAt(t, 4096, [{ key: 'other', ring: sq(0, 50, 20) }]),
        towerPartAt(t, [{ key: 'tower 1', ring: sq(-20, 0, 20) }]),
        towerPartAt(t, [{ key: 'tower 2', ring: sq(20, 0, 20) }])
      ]);
      for (const [eastM, northM] of [
        [0, 50],
        [-20, 0],
        [20, 0]
      ])
        expect(shown(m, offset(eastM, northM, AT))).toBe(true);
      // three boxes of four walls and a roof
      expect(m.layer!.stats().triangles).toBe(30);
      expect(m.layer!.renderedBoxes().map((b) => b.parcelId)).toEqual([
        'other',
        'tower 1',
        'tower 2'
      ]);
    });

    it.each([14.5, 16])(
      'zoom %d: tint, clearing, clipping and picking work on the tower',
      async (zoom) => {
        const m = await mountFixture({ ...TOP, zoom });
        const { sim } = m.runtime.control;
        const { existing, replaced, palette } = meshLook('light');
        const roof = () => m.pixelAt(AT, 60);
        expect(diff(roof(), litRoof(existing))).toBeLessThanOrEqual(2);
        expect(m.layer!.pick(...m.screen(AT, 60), null)).toMatchObject({ key: LOT, heightM: 60 });
        sim.set(LOT, { tint: 'highlight' });
        await m.settle();
        const tinted = litRoof([palette[3], palette[4], palette[5]]);
        expect(diff(roof(), tinted)).toBeLessThanOrEqual(2);
        sim.set(LOT, { tint: null, view: 'cleared' });
        await m.settle();
        expect(diff(m.pixelAt(AT), litRoof(replaced))).toBeLessThanOrEqual(2);
        expect(lotAt(m, AT)).toBeNull();
        sim.reset(LOT);
        await go(m, { pitch: 60 });
        expect(diff(m.pixelAt(AT, 30), land())).toBeGreaterThan(20);
        expect(lotAt(m, AT, 30)).toBe(LOT);
        sim.set(LOT, { clipM: 2 });
        await m.settle();
        expect(diff(m.pixelAt(AT, 30), land())).toBeLessThanOrEqual(4);
        expect(lotAt(m, AT, 30)).toBeNull();
      }
    );

    it('a lot in an ordinary and a tower part is tinted and cleared in both, and picks as one lot', async () => {
      const house = offset(0, 40, AT);
      const m = await mountTowers({ ...TOP, zoom: 16 }, [
        { key: 'tower', ring: sq(0, 40, 20), heightM: 9 },
        TOWER
      ]);
      const { sim } = m.runtime.control;
      const { replaced, palette } = meshLook('light');
      const both = () => [house, AT].map((at) => m.pixelAt(at));
      const picks = () => [house, AT].map((at) => m.layer!.pick(...m.screen(at), null));
      const one = { kind: 'lot', key: 'tower', parcelId: 'tower', heightM: 20, hs: null };
      expect(picks()).toEqual([one, one]);
      expect(m.layer!.renderedBoxes().map((b) => b.heightM)).toEqual([9, 20]);
      sim.set('tower', { tint: 'highlight' });
      await m.settle();
      for (const c of both())
        expect(diff(c, litRoof([palette[3], palette[4], palette[5]]))).toBeLessThanOrEqual(2);
      sim.set('tower', { tint: null, view: 'cleared' });
      await m.settle();
      for (const c of both()) expect(diff(c, litRoof(replaced))).toBeLessThanOrEqual(2);
      expect(picks()).toEqual([null, null]);
    });

    it.each([13, 14.5, 16])(
      'zoom %d: the tower lot is in renderedBoxes once, with its own boxes',
      async (zoom) => {
        const m = await mountFixture({ ...TOP, zoom });
        const boxes = m.layer!.renderedBoxes().filter((b) => b.parcelId === LOT);
        expect(boxes.map(({ heightM, baseM }) => [heightM, baseM])).toEqual([
          [20, 0],
          [52, 20],
          [53.6, 52],
          [55.2, 53.6],
          [56.8, 55.2],
          [58.4, 56.8],
          [60, 58.4],
          [10, 0]
        ]);
      }
    );

    it('zoom 13: the tower stands and its lot clears', async () => {
      // half a pixel east, so that the lot, under one wide, covers a pixel's middle
      const m = await mountFixture({ ...TOP, center: offset(3.8, 0, AT), zoom: 13 });
      const w = Math.sqrt(m.pixels().length / 4);
      const drawnAs = async (view: 'standing' | 'cleared' | 'hidden') => {
        m.runtime.control.sim.set(LOT, { view });
        await m.settle();
        return m.pixels();
      };
      /** The canvas px at which two pictures differ. */
      const changed = (a: Uint8Array, b: Uint8Array) => {
        const at = new Set<number>();
        a.forEach((v, i) => v !== b[i] && at.add(i >> 2));
        return [...at].map((i): [number, number] => [(i % w) + 0.5, w - 0.5 - Math.floor(i / w)]);
      };
      const lots = (px: [number, number][]) =>
        px
          .map(([x, y]) => m.layer!.pick(x, y, null))
          .filter((h) => h?.kind === 'lot' && h.key === LOT);
      const none = await drawnAs('hidden');
      const pad = changed(await drawnAs('cleared'), none);
      expect(pad.length).toBeGreaterThan(0);
      expect(lots(pad)).toEqual([]);
      const tower = changed(await drawnAs('standing'), none);
      expect(tower.length).toBeGreaterThan(0);
      expect(lots(tower)).toHaveLength(tower.length);
    });

    it.each([14.5, 16])('zoom %d: a cleared tower lot leaves no wall of it', async (zoom) => {
      const m = await mountFixture({ ...PITCHED, zoom });
      const { sim } = m.runtime.control;
      // the shapes' west, middle and east, up to the top the canvas shows
      const places = [-2.2, 0, 2.2].flatMap((east) =>
        [15, 25, 35, 45].map((up) => [offset(east, -1, AT), up] as const)
      );
      const at = () => places.map(([p, up]) => m.pixelAt(p, up));
      const standing = at();
      sim.set(LOT, { view: 'hidden' });
      await m.settle();
      const none = at();
      expect(standing).not.toEqual(none);
      sim.set(LOT, { view: 'cleared' });
      await m.settle();
      expect(at()).toEqual(none);
    });

    it('comes back after a context restore', async () => {
      const m = await mountTowers(TOP, [TOWER]);
      const want = m.pixels();
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      await loseContext(m);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("id 'mesh-lots' cannot be restored")
      );
      warn.mockRestore();
      expect(m.pixels()).toEqual(want);
      expect(shown(m, AT)).toBe(true);
    });

    it('counts a part’s normals in the tile’s bytes, and frees them with it', async () => {
      const bytes: number[] = [];
      let normalBytes = 0;
      for (const stored of [false, true]) {
        const m = await mountParts(TOP, 15, (t) => {
          const { normals, ...part } = towerPartAt(t, [{ key: 'tower', ring: sq(0, 0, 20) }]);
          normalBytes = normals.byteLength;
          return [stored ? { ...part, normals } : part];
        });
        bytes.push(m.layer!.stats().gpuBytes);
        if (stored) {
          const gl = m.map.getCanvas().getContext('webgl2')!;
          const freed = vi.spyOn(gl, 'deleteBuffer');
          m.layer!.reload();
          expect(freed).toHaveBeenCalledTimes(3);
          freed.mockRestore();
        }
        m.destroy();
        open = null;
      }
      expect(normalBytes).toBe(4 * 20);
      expect(bytes[1] - bytes[0]).toBe(normalBytes);
    });

    it('draws a frame’s towers after its other buildings, in one change of program', async () => {
      // the next tile starts 211 m north
      const at = [0, 240].flatMap((north): Building[] => [
        { key: `house ${north}`, ring: sq(-20, north, 20) },
        { key: `tower ${north}`, ring: sq(20, north, 20), tower: true }
      ]);
      const camera = { ...TOP, center: offset(0, 120, AT), zoom: 15.5 };
      const m = await mountTowers(camera, at);
      const gl = m.map.getCanvas().getContext('webgl2')!;
      const drawn: WebGLProgram[] = [];
      const draw = gl.drawElements.bind(gl);
      const spy = vi.spyOn(gl, 'drawElements').mockImplementation((...args) => {
        const program = gl.getParameter(gl.CURRENT_PROGRAM) as WebGLProgram;
        if (gl.getUniformLocation(program, 'u_clearedLots')) drawn.push(program);
        draw(...args);
      });
      await m.frame();
      spy.mockRestore();
      expect(m.layer!.stats().tilesDrawn).toBeGreaterThan(1);
      const reads = drawn.map((p) => gl.getAttribLocation(p, 'a_normal') === ATTR.normal);
      expect(reads).toEqual([false, false, true, true]);
    });

    it('draws a far part in its own units beside the buildings tile’s', async () => {
      const m = await mountParts({ ...TOP, zoom: 13.5 }, 13, (t) => [
        partAt(t, 4096, [{ key: 'near', ring: sq(-250, 0, 200) }]),
        { ...partAt(t, 16384, [{ key: 'far', ring: sq(250, 0, 200) }]), extent: 16384 }
      ]);
      for (const [key, eastM] of [
        ['near', -250],
        ['far', 250]
      ] as const) {
        const at = offset(eastM, 0, AT);
        expect(shown(m, at), key).toBe(true);
        expect(m.layer!.pick(...m.screen(at), null), key).toMatchObject({ kind: 'lot', key });
        const [lng, lat] = m.runtime.centreOf(key)!;
        expect(Math.hypot(lng - at[0], lat - at[1]), key).toBeLessThan(2e-5);
      }
      expect(shown(m, AT)).toBe(false);
    });

    it('a lot with a row and no triangles draws and picks nothing, and harms no other', async () => {
      const row = {
        key: 'row',
        parcelId: 'row',
        // west of the tile
        cx: -400,
        cy: 9000,
        heightM: 33,
        hs: null,
        boxes: [[33, 0] as [number, number]]
      };
      let tile!: TileRef;
      const m = await mountParts({ ...TOP, zoom: 13.5 }, 13, (t) => {
        tile = t;
        const far = partAt(t, 16384, [{ key: 'far', ring: sq(0, 0, 200) }]);
        const none = { vertices: new ArrayBuffer(0), indices: new Uint16Array() };
        return [
          { ...far, lots: [...far.lots, row], extent: 16384 },
          // all a far tile holds where only a lot's old boxes reach over its edge
          { ...none, lots: [{ ...row, key: 'alone', parcelId: 'alone' }], extent: 16384 }
        ];
      });
      const drawn = m.pixels();
      const pickAt = () => m.layer!.pick(...m.screen(AT), null);
      expect(pickAt()).toMatchObject({ key: 'far', heightM: 20 });
      expect(m.runtime.centreOf('row')).toEqual(tileToLngLat(tile, 16384, row.cx, row.cy));
      expect(m.layer!.renderedBoxes().filter((b) => b.parcelId === 'row')).toEqual([
        { parcelId: 'row', heightM: 33, baseM: 0, view: 'standing' }
      ]);
      for (const key of ['row', 'alone'])
        for (const view of ['cleared', 'hidden', 'standing'] as const) {
          m.runtime.control.sim.set(key, { view, clipM: 2 });
          await m.settle();
          expect(m.pixels(), `${key} ${view}`).toEqual(drawn);
          expect(pickAt(), `${key} ${view}`).toMatchObject({ key: 'far', heightM: 20 });
        }
      // and the lot that is drawn still takes its own state
      m.runtime.control.sim.set('far', { view: 'hidden' });
      await m.settle();
      expect([shown(m, AT), pickAt()]).toEqual([false, null]);
    });

    it('draws the fixture’s far tiles through the real worker', async () => {
      const m = await mount({
        camera: { ...TOP, zoom: 13.5 },
        layerOptions: { meshArchiveUrl: FIXTURE_MESH_TILES }
      });
      expect(m.layer!.stats()).toMatchObject({ meshTiles: 0, meshFallbacks: 0 });
      // the far tile's row has all eight of its boxes; the buildings tile has lost the top one
      const tops = (of: MeshMap) =>
        of
          .layer!.renderedBoxes()
          .filter((b) => b.parcelId === LOT)
          .map((b) => b.heightM);
      expect(tops(m)).toHaveLength(8);
      expect(Math.max(...tops(m))).toBe(60);
      const without = await mount({ camera: { ...TOP, zoom: 13.5 } });
      expect(Math.max(...tops(without))).toBeLessThan(60);
    });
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
      meshUrl: new URL(FIXTURE_MESH_TILES, location.href).href,
      groundUrl: null,
      decksUrl: null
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
      meshUrl: null,
      groundUrl: null,
      decksUrl: null
    });
  });

  it('posts the ground and decks urls, resolved, unless the ground has failed already', async () => {
    const m = await mount({ camera: TOP, withMesh: false });
    const init = (ground: MapGroundOwner) => {
      const posted: ToWorker[] = [];
      const worker = { onmessage: null, postMessage: (msg: ToWorker) => void posted.push(msg) };
      const layer = new MeshLotsLayer({
        archiveUrl: FIXTURE_BUILDINGS,
        ground,
        groundUrl: '/ground.bin',
        decksUrl: '/decks.bin',
        runtime: m.runtime,
        theme: 'light',
        coarse: false,
        createWorker: () => ({ ...worker, terminate() {} }) as unknown as Worker
      });
      m.map.addLayer(layer);
      m.map.removeLayer(layer.id);
      return posted[0];
    };
    expect(init(createMapGround(GROUND_FILES))).toMatchObject({
      groundUrl: new URL('/ground.bin', location.href).href,
      decksUrl: new URL('/decks.bin', location.href).href
    });
    expect(init(createMapGround(null))).toMatchObject({ groundUrl: null, decksUrl: null });
    const half = { archiveUrl: '', runtime: m.runtime, theme: 'light', coarse: false } as const;
    // @ts-expect-error a ground is given with its url
    void ((): MeshLotsOptions => ({ ...half, ground: createMapGround(null) }));
    // @ts-expect-error and a url with its ground
    void ((): MeshLotsOptions => ({ ...half, groundUrl: '/ground.bin' }));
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

describe('tiles ahead of the view', () => {
  /**
   * In z15 tile 5241/12667, 230 px from its east and north edges at zoom 15 and farther from the
   * others: the 256 px view wants it alone, and the ring (half the view, 128 px) those two sides'.
   */
  const NEAR = tileToLngLat({ z: 15, x: 5241, y: 12667 }, 8192, 0.55 * 8192, 0.45 * 8192);
  const EAST_TILE = '15/5242/12667';
  /** A worker that answers when told to, every tile empty. */
  function desk() {
    const asked: string[] = [];
    const cancelled: string[] = [];
    const worker = {
      onmessage: null as ((e: MessageEvent<FromWorker>) => void) | null,
      postMessage(msg: ToWorker) {
        if (msg.type === 'tile') asked.push(`${msg.z}/${msg.x}/${msg.y}`);
        if (msg.type === 'cancel') cancelled.push(`${msg.z}/${msg.x}/${msg.y}`);
      },
      terminate() {}
    };
    const answered = new Set<string>();
    const answer = (key: string, message?: string) => {
      answered.add(key);
      const [z, x, y] = key.split('/').map(Number);
      const data: FromWorker =
        message === undefined
          ? { type: 'tile', z, x, y, mesh: null, source: 'mvt', decodeMs: 0 }
          : { type: 'error', z, x, y, message };
      worker.onmessage?.({ data } as MessageEvent<FromWorker>);
    };
    return {
      asked,
      cancelled,
      createWorker: () => worker as unknown as Worker,
      answer,
      open: () => asked.filter((k) => !answered.has(k) && !cancelled.includes(k))
    };
  }
  /** A map with nothing drawn yet, and the layer added with this worker. */
  async function withDesk(options: Partial<MeshLotsOptions> = {}, size?: [number, number]) {
    const m = await mount({
      camera: { center: NEAR, zoom: 15, pitch: 0, bearing: 0 },
      withMesh: false,
      size
    });
    const d = desk();
    const pending: number[] = [];
    const layer = new MeshLotsLayer({
      archiveUrl: FIXTURE_BUILDINGS,
      runtime: m.runtime,
      theme: 'light',
      coarse: false,
      fog: false,
      createWorker: d.createWorker,
      onPendingChange: (n) => pending.push(n),
      ...options
    } as MeshLotsOptions);
    m.map.addLayer(layer);
    await m.frame();
    const view = [...d.asked];
    return { m, layer, d, pending, view };
  }
  /** Answers the view's tiles and draws the frame that asks for the ring. */
  async function viewIn(o: Awaited<ReturnType<typeof withDesk>>): Promise<string[]> {
    for (const key of o.view) o.d.answer(key);
    await o.m.frame();
    return o.d.asked.slice(o.view.length);
  }

  it('asks for them once the view is in, and tells the page of none', async () => {
    const o = await withDesk();
    expect(o.view).toHaveLength(1);
    const ring = await viewIn(o);
    expect(ring.sort()).toEqual(['15/5241/12666', EAST_TILE]);
    expect(o.layer.stats()).toMatchObject({
      pending: 0,
      pendingAhead: ring.length,
      loads: 1,
      tilesDrawn: 1
    });
    o.d.answer(ring[0]);
    await o.m.frame();
    expect(o.layer.stats()).toMatchObject({
      pending: 0,
      loads: 1,
      tilesLoaded: 2,
      tilesAhead: 1,
      tilesDrawn: 1
    });
    expect(o.pending).toEqual([1, 0]);
  });

  it('uploads one a frame, and an idle map stops drawing once all are in', async () => {
    const o = await withDesk();
    await viewIn(o);
    const first = o.d.open();
    expect(first.length).toBeGreaterThan(1);
    first.forEach((key) => o.d.answer(key));
    for (let n = 1; n <= first.length; n++) {
      await new Promise<void>((r) => o.m.map.once('render', () => r()));
      expect(o.layer.stats().tilesAhead).toBe(n);
    }
    for (let i = 0; i < 50 && o.d.open().length > 0; i++) {
      o.d.open().forEach((key) => o.d.answer(key));
      await o.m.frame();
    }
    await expect.poll(() => o.layer.stats().pendingAhead).toBe(0);
    expect(new Set(o.d.asked).size).toBe(o.d.asked.length);
    const repaint = vi.spyOn(o.m.map, 'triggerRepaint');
    await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
    expect(repaint).not.toHaveBeenCalled();
  });

  it('one the view comes to want goes on in flight, and is pending from then', async () => {
    const o = await withDesk();
    const east = EAST_TILE;
    expect(await viewIn(o)).toContain(east);
    const asks = () => o.d.asked.filter((k) => k === east).length;
    o.m.map.jumpTo({ center: [NEAR[0] + 360 / 2 ** 15, NEAR[1]] });
    await o.m.frame();
    expect([asks(), o.d.cancelled.includes(east)]).toEqual([1, false]);
    expect(o.layer.stats().pending).toBeGreaterThan(0);
    expect(o.layer.missingTiles().missing.map((t) => t.key)).toContain(east);
    o.d.answer(east);
    await o.m.frame();
    expect(asks()).toBe(1);
    expect(o.layer.missingTiles().missing.map((t) => t.key)).not.toContain(east);
  });

  it('a failure ahead is told only when the view wants the tile, which is not asked for again', async () => {
    const errors: string[] = [];
    const o = await withDesk({ onArchiveError: (e) => errors.push(e) });
    const east = EAST_TILE;
    expect(await viewIn(o)).toContain(east);
    o.d.answer(east, 'gone');
    await o.m.frame();
    expect(errors).toEqual([]);
    o.m.map.jumpTo({ center: [NEAR[0] + 360 / 2 ** 15, NEAR[1]] });
    await o.m.frame();
    await o.m.frame();
    expect(errors).toEqual(['gone']);
    expect(o.d.asked.filter((k) => k === east)).toHaveLength(1);
  });

  it('a failure ahead gives its slot on: an idle map draws a frame for the rest', async () => {
    const o = await withDesk();
    await viewIn(o);
    const repaint = vi.spyOn(o.m.map, 'triggerRepaint');
    o.d.answer(EAST_TILE, 'gone');
    expect(repaint).toHaveBeenCalledTimes(1);
  });

  it('a tile that arrives when it is ahead no longer is not uploaded', async () => {
    const o = await withDesk();
    expect(await viewIn(o)).toContain(EAST_TILE);
    o.d.answer(EAST_TILE);
    // Far west before the next frame: neither wanted nor ahead there.
    o.m.map.jumpTo({ center: [NEAR[0] - (4 * 360) / 2 ** 15, NEAR[1]] });
    await o.m.frame();
    await o.m.frame();
    expect(o.layer.stats()).toMatchObject({ tilesLoaded: 1, tilesAhead: 0 });
  });

  it('a wanted tile takes back the slot of one ahead, which is asked for again later', async () => {
    const o = await withDesk({}, [1200, 1200]);
    // The view's own come in, however many frames their slots take; then the ring has every slot.
    const wanted = () => o.layer.missingTiles().missing.map((t) => t.key);
    for (let i = 0; i < 20 && wanted().length > 0; i++) {
      o.d.open().forEach((key) => o.d.answer(key));
      await o.m.frame();
    }
    const ahead = o.d.open();
    expect(ahead).toHaveLength(6);
    // The six are the nearest, east and north. 210 px west the view wants three the ring had no slot
    // for, and the six are ahead still.
    o.m.map.jumpTo({ center: [NEAR[0] - (210 / 512) * (360 / 2 ** 15), NEAR[1]] });
    await o.m.frame();
    const taken = o.d.cancelled.slice();
    expect(taken).toHaveLength(3);
    expect(ahead).toEqual(expect.arrayContaining(taken));
    for (const key of wanted()) expect(o.d.open()).toContain(key);
    expect(o.d.open()).toHaveLength(6);
    // They were ahead still: they come back once the view is in.
    for (let i = 0; i < 20 && o.d.open().length > 0; i++) {
      o.d.open().forEach((key) => o.d.answer(key));
      await o.m.frame();
    }
    for (const key of taken) expect(o.d.asked.filter((k) => k === key)).toHaveLength(2);
  });

  it('a late reply to a cancelled tile serves the second request, and the second reply is dropped', async () => {
    const o = await withDesk();
    expect(await viewIn(o)).toContain(EAST_TILE);
    o.m.map.jumpTo({ center: [NEAR[0] - (4 * 360) / 2 ** 15, NEAR[1]] });
    await o.m.frame();
    expect(o.d.cancelled).toContain(EAST_TILE);
    // Before it is asked for again, a reply is of no use.
    o.d.answer(EAST_TILE);
    await o.m.frame();
    expect(o.layer.stats().tilesLoaded).toBe(1);
    o.m.map.jumpTo({ center: [NEAR[0] + 360 / 2 ** 15, NEAR[1]] });
    await o.m.frame();
    expect(o.d.asked.filter((k) => k === EAST_TILE)).toHaveLength(2);
    o.d.answer(EAST_TILE);
    await o.m.frame();
    const { loads, tilesLoaded } = o.layer.stats();
    expect([loads, tilesLoaded]).toEqual([2, 2]);
    o.d.answer(EAST_TILE);
    await o.m.frame();
    expect(o.layer.stats()).toMatchObject({ loads, tilesLoaded });
  });

  it('a context loss with tiles ahead in flight keeps the requests and loses no tile', async () => {
    const o = await withDesk();
    const ring = await viewIn(o);
    o.d.answer(ring[0]);
    await o.m.frame();
    expect(o.layer.stats()).toMatchObject({ tilesLoaded: 2, tilesAhead: 1, pendingAhead: 1 });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await loseContext(o.m);
      await expect.poll(() => o.m.map.getLayer('mesh-lots') !== undefined).toBe(true);
      await o.m.frame();
      expect(o.layer.stats()).toMatchObject({ tilesLoaded: 0, tilesAhead: 0, pending: 1 });
      // The request in flight stands; the view's tile and the ring's first are asked for again.
      expect(o.d.asked.filter((k) => k === ring[1])).toHaveLength(1);
      expect(o.d.asked.filter((k) => k === o.view[0])).toHaveLength(2);
      for (let i = 0; i < 6; i++) {
        for (const key of [o.view[0], ...ring]) o.d.answer(key);
        await o.m.frame();
      }
      expect(o.layer.stats()).toMatchObject({ pending: 0, pendingAhead: 0, tilesLoaded: 3 });
    } finally {
      vi.restoreAllMocks();
    }
  });

  it.each([
    ['under the small cache', { coarse: true }],
    ['when told not to', { ahead: false }]
  ])('asks for none %s', async (_, options) => {
    const o = await withDesk(options);
    expect(await viewIn(o)).toEqual([]);
  });

  it('asks for none while the browser saves data', async () => {
    const nav = navigator as Navigator & { connection?: object };
    vi.spyOn(nav, 'connection', 'get').mockReturnValue({ saveData: true });
    try {
      const o = await withDesk();
      expect(await viewIn(o)).toEqual([]);
    } finally {
      vi.restoreAllMocks();
    }
  });
});

// ---- face lighting: each face is lit by its own outward normal ----

/** z16, pitched and turned so two walls of the tower's lowest box face the camera. */
const TURNED: CameraFrame = { center: AT, zoom: 16, pitch: 60, bearing: 30 };

type Corner = { x: number; y: number; zM: number; gradient: number };
/** One triangle of LOT as the worker sent it: tile units in x, y; metres in z. */
interface Face {
  corners: [Corner, Corner, Corner];
  tile: TileMeshData;
}
/** Where a point of a face lands on the canvas, and how far inside the face that pixel is. */
interface Probe {
  at: [number, number];
  zM: number;
  /** The probed pixel's centre, CSS px. */
  px: [number, number];
  /** Its distance inside the face's screen triangle, px (negative: outside). */
  margin: number;
  /** The face's screen area, px²; positive when it faces the camera. */
  area: number;
}

/** A real module worker whose tile replies the test reads too. */
function capturingWorker(): { createWorker: () => Worker; tiles: TileMeshData[] } {
  const tiles: TileMeshData[] = [];
  return {
    tiles,
    createWorker: () => {
      const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
      worker.addEventListener('message', (e: MessageEvent<FromWorker>) => {
        if (e.data.type === 'tile' && e.data.mesh) tiles.push(e.data.mesh);
      });
      return worker;
    }
  };
}

function tileOf([lng, lat]: [number, number], z: number): { x: number; y: number } {
  const n = 2 ** z;
  const r = (lat * Math.PI) / 180;
  return {
    x: Math.floor(((lng + 180) / 360) * n),
    y: Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n)
  };
}

function tilePointLngLat(t: TileMeshData, x: number, y: number): [number, number] {
  const n = 2 ** t.z;
  const lng = ((t.x + x / t.extent) / n) * 360 - 180;
  const lat =
    (Math.atan(Math.sinh(Math.PI * (1 - (2 * (t.y + y / t.extent)) / n))) * 180) / Math.PI;
  return [lng, lat];
}

/** Every triangle of LOT in the last z15 tile holding AT that the worker sent. */
function lotFaces(tiles: TileMeshData[]): Face[] {
  const ref = tileOf(AT, 15);
  const tile = [...tiles].reverse().find((t) => t.z === 15 && t.x === ref.x && t.y === ref.y);
  if (!tile) throw new Error('no z15 tile holding the lot arrived');
  const faces: Face[] = [];
  for (const part of tile.parts) {
    const local = part.lots.findIndex((l) => l.parcelId === LOT);
    if (local < 0) continue;
    const dv = new DataView(part.vertices);
    const corner = (i: number): Corner => ({
      x: dv.getInt16(i * STRIDE, true),
      y: dv.getInt16(i * STRIDE + 2, true),
      zM: dv.getUint16(i * STRIDE + 4, true) / 10,
      gradient: dv.getUint8(i * STRIDE + 11) / 255
    });
    for (let t = 0; t < part.indices.length; t += 3) {
      const [a, b, c] = [part.indices[t], part.indices[t + 1], part.indices[t + 2]];
      if (dv.getUint16(a * STRIDE + 6, true) !== local) continue;
      faces.push({ corners: [corner(a), corner(b), corner(c)], tile });
    }
  }
  expect(faces.length).toBeGreaterThan(0);
  return faces;
}

/** The face with every corner at most `clipM` up, as a clip or a clear draws it. */
const clipped = (f: Face, clipM: number): Face => ({
  ...f,
  corners: f.corners.map((c) => ({ ...c, zM: Math.min(c.zM, clipM) })) as Face['corners']
});

/** The outward unit normal from the winding, in (x east, y south, z up) metres; null if flat. */
function normalOf(f: Face): Vec3 | null {
  const u = tileUnitMetres(f.tile.z, f.tile.y, f.tile.extent);
  const [a, b, c] = f.corners.map((k) => [k.x * u, k.y * u, k.zM]);
  const e = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const g = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const n = [e[1] * g[2] - e[2] * g[1], e[2] * g[0] - e[0] * g[2], e[0] * g[1] - e[1] * g[0]];
  const len = Math.hypot(n[0], n[1], n[2]);
  return len < 1e-9 ? null : [n[0] / len, n[1] / len, n[2] / len];
}

/** The colour at barycentric weights `w` of a face: its corners' colours so weighted (0–255). */
function expectedAt(f: Face, color: Vec3, bearing: number, w = [1 / 3, 1 / 3, 1 / 3]): Rgb {
  const n = normalOf(f);
  if (!n) throw new Error('a flat face has no colour');
  const out: Vec3 = [0, 0, 0];
  f.corners.forEach((c, i) => {
    const lit = litCorner(color, n, c.gradient, bearing);
    for (let k = 0; k < 3; k++) out[k] += lit[k] * w[i];
  });
  return to255(out);
}

/** The point at barycentric weights `w` of a face, where it lands, and how far inside. */
function probeOf(m: MeshMap, f: Face, w = [1 / 3, 1 / 3, 1 / 3]): Probe {
  const [a, b, c] = f.corners;
  const x = a.x * w[0] + b.x * w[1] + c.x * w[2];
  const y = a.y * w[0] + b.y * w[1] + c.y * w[2];
  const zM = a.zM * w[0] + b.zM * w[1] + c.zM * w[2];
  const at = tilePointLngLat(f.tile, x, y);
  const s = f.corners.map((k) => m.screen(tilePointLngLat(f.tile, k.x, k.y), k.zM));
  const [sx, sy] = m.screen(at, zM);
  const px: [number, number] = [Math.floor(sx) + 0.5, Math.floor(sy) + 0.5];
  // Screen y runs down as tile y does, so a face wound outward has a positive area.
  const cross = (p: number[], q: number[], r: number[]) =>
    (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const area = cross(s[0], s[1], s[2]) / 2;
  let margin = Infinity;
  for (let i = 0; i < 3; i++) {
    const p = s[i];
    const q = s[(i + 1) % 3];
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
    margin = Math.min(margin, (Math.sign(area) * cross(p, q, px)) / (len || 1));
  }
  return { at, zM, px, margin, area };
}

/** Faces facing the camera whose centroid pixel lies inside them and picks as LOT. */
function seen(m: MeshMap, faces: Face[], minMargin: number, pick = true) {
  return faces
    .map((face) => ({ face, probe: probeOf(m, face) }))
    .filter(({ probe }) => probe.area > 0 && probe.margin >= minMargin)
    .filter(({ probe }) => !pick || lotOf(m, probe.px) === LOT)
    .sort((p, q) => q.probe.area - p.probe.area);
}
/** Whether another of the faces is drawn over `face` at its probed pixel. */
function covered(m: MeshMap, faces: Face[], face: Face, px: [number, number]): boolean {
  /** One over the clip w of a face at the pixel (larger is nearer); null where it is not drawn. */
  const nearness = (f: Face): number | null => {
    const at = f.corners.map((k) => tilePointLngLat(f.tile, k.x, k.y));
    const s = f.corners.map((k, i) => m.screen(at[i], k.zM));
    const cross = (p: number[], q: number[], r: number[]) =>
      (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
    const area = cross(s[0], s[1], s[2]);
    if (area <= 0) return null;
    const w = [cross(s[1], s[2], px), cross(s[2], s[0], px), cross(s[0], s[1], px)];
    if (w.some((v) => v < 0)) return null;
    return w.reduce((sum, v, i) => sum + v / area / m.clipW(at[i], f.corners[i].zM), 0);
  };
  const own = nearness(face);
  if (own === null) throw new Error('the face is not drawn at the pixel');
  return faces.some((f) => f !== face && (nearness(f) ?? 0) > own);
}
const lotOf = (m: MeshMap, [x, y]: [number, number]) => {
  const hit = m.layer!.pick(x, y, null);
  return hit?.kind === 'lot' ? hit.parcelId : null;
};
const isWall = (f: Face) => Math.abs(normalOf(f)?.[2] ?? 1) < WALL_NORMAL_Z;
const isRoof = (f: Face) => (normalOf(f)?.[2] ?? 0) > 0.99;
const lowest = (faces: Face[]) => Math.min(...faces.flatMap((f) => f.corners.map((c) => c.zM)));
const brightness = (c: Rgb) => c[0] + c[1] + c[2];

/** A stand-in worker that answers the one tile `mesh` with it and every other tile with nothing. */
function oneTileWorker(mesh: TileMeshData): () => Worker {
  return () => {
    const worker = {
      onmessage: null as ((e: MessageEvent<FromWorker>) => void) | null,
      postMessage(msg: ToWorker) {
        if (msg.type !== 'tile') return;
        const mine = msg.z === mesh.z && msg.x === mesh.x && msg.y === mesh.y;
        const reply: FromWorker = {
          type: 'tile',
          z: msg.z,
          x: msg.x,
          y: msg.y,
          mesh: mine ? mesh : null,
          source: 'mvt',
          decodeMs: 0
        };
        queueMicrotask(() => worker.onmessage?.({ data: reply } as MessageEvent<FromWorker>));
      },
      terminate() {}
    };
    return worker as unknown as Worker;
  };
}

/** AT in a tile's own units. */
function unitsOf(tile: { z: number; x: number; y: number; extent: number }): [number, number] {
  const n = 2 ** tile.z;
  const r = (AT[1] * Math.PI) / 180;
  return [
    (((AT[0] + 180) / 360) * n - tile.x) * tile.extent,
    (((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n - tile.y) * tile.extent
  ];
}

/** One part of one lot, `parcelId`, from corners in (tile x, tile y, decimetres) and a gradient. */
function oneLotPart(
  parcelId: string,
  corners: number[][],
  indices: number[],
  gradient: number,
  at: [number, number]
): TileMeshData['parts'][number] {
  const vertices = new ArrayBuffer(corners.length * STRIDE);
  const dv = new DataView(vertices);
  corners.forEach(([x, y, zDm], i) => {
    dv.setInt16(i * STRIDE, x, true);
    dv.setInt16(i * STRIDE + 2, y, true);
    dv.setUint16(i * STRIDE + 4, zDm, true);
    dv.setUint16(i * STRIDE + 6, 0, true);
    dv.setUint8(i * STRIDE + 11, gradient);
  });
  const topM = Math.max(...corners.map((c) => c[2])) / 10;
  return {
    vertices,
    indices: new Uint16Array(indices),
    lots: [
      { key: parcelId, parcelId, cx: at[0], cy: at[1], heightM: topM, hs: null, boxes: [[topM, 0]] }
    ]
  };
}

describe('MeshLotsLayer face lighting', () => {
  it('the linked ordinary tile programs read no normal; the smooth and model ones do', () => {
    const gl = document.createElement('canvas').getContext('webgl2')!;
    const link = (defines: string[]) => {
      const program = gl.createProgram()!;
      for (const [type, source] of [
        [gl.VERTEX_SHADER, VERTEX_SHADER],
        [gl.FRAGMENT_SHADER, FRAGMENT_SHADER]
      ] as const) {
        const shader = gl.createShader(type)!;
        gl.shaderSource(shader, withDefines(source, defines));
        gl.compileShader(shader);
        gl.attachShader(program, shader);
      }
      gl.linkProgram(program);
      expect(gl.getProgramParameter(program, gl.LINK_STATUS), gl.getProgramInfoLog(program)!).toBe(
        true
      );
      return program;
    };
    for (const defines of [[], ['PICK']])
      expect(gl.getAttribLocation(link(defines), 'a_normal')).toBe(-1);
    for (const defines of [['MODEL'], ['MODEL', 'PICK'], ['SMOOTH']])
      expect(gl.getAttribLocation(link(defines), 'a_normal')).toBe(ATTR.normal);
  });

  for (const antialias of [false, true]) {
    it(`lights a roof and two walls as the vertex normals did${antialias ? ' (MSAA)' : ''}`, async () => {
      const cap = capturingWorker();
      const m = await mount({
        camera: TURNED,
        antialias,
        layerOptions: { createWorker: cap.createWorker }
      });
      const faces = lotFaces(cap.tiles);
      const existing = meshLook('light').existing;
      // The tower's faces are a few px at z16: a pixel a px inside a face is taken as on it.
      const [roof] = seen(m, faces.filter(isRoof), 1);
      const walls = seen(m, faces.filter(isWall), 1).map((s) => ({
        ...s,
        expected: expectedAt(s.face, existing, TURNED.bearing)
      }));
      walls.sort((p, q) => brightness(q.expected) - brightness(p.expected));
      const lit = walls[0];
      const shaded = walls[walls.length - 1];
      expect(roof, 'a visible roof').toBeDefined();
      expect(brightness(lit.expected) - brightness(shaded.expected)).toBeGreaterThan(15);
      const FACE_CONTROLS: [Probe, Rgb][] = [
        [roof.probe, expectedAt(roof.face, existing, TURNED.bearing)],
        [lit.probe, lit.expected],
        [shaded.probe, shaded.expected]
      ];
      for (const [p, before] of FACE_CONTROLS) {
        const px = m.pixelAt(p.at, p.zM);
        expect(diff(px, before), `${px} vs ${before} at ${p.px}`).toBeLessThanOrEqual(2);
      }
    });
  }

  it("the two triangles of one wall shade alike across the wall's diagonal", async () => {
    // z17, so a wall of the tower's lowest boxes is tens of px on each side of its diagonal.
    const camera: CameraFrame = { ...TURNED, zoom: 17 };
    const cap = capturingWorker();
    const m = await mount({ camera, layerOptions: { createWorker: cap.createWorker } });
    const faces = lotFaces(cap.tiles);
    const existing = meshLook('light').existing;
    const base = lowest(faces);
    // A wall's two triangles: the same two ends on the plan, the same base and top.
    const wallKey = (f: Face) => {
      const xy = [...new Set(f.corners.map((c) => `${c.x},${c.y}`))].sort().join(' ');
      const zs = f.corners.map((c) => c.zM);
      return `${xy} ${Math.min(...zs)} ${Math.max(...zs)}`;
    };
    const quads = new Map<string, Face[]>();
    for (const f of faces.filter((f) => isWall(f) && lowest([f]) === base)) {
      quads.set(wallKey(f), [...(quads.get(wallKey(f)) ?? []), f]);
    }
    /**
     * A point half way up `t`, in the middle of t's cut at that height, as weights of t's corners;
     * both triangles of a wall are cut there, so their two points share a height and a colour.
     */
    const halfWay = (t: Face): number[] => {
      const zs = t.corners.map((c) => c.zM);
      const mid = (Math.min(...zs) + Math.max(...zs)) / 2;
      // Each edge that crosses the half-way height, as the weights of its crossing point.
      const cuts: number[][] = [];
      for (let i = 0; i < 3; i++) {
        const j = (i + 1) % 3;
        const [zi, zj] = [t.corners[i].zM, t.corners[j].zM];
        if ((zi - mid) * (zj - mid) >= 0) continue;
        const w = [0, 0, 0];
        w[i] = (zj - mid) / (zj - zi);
        w[j] = 1 - w[i];
        cuts.push(w);
      }
      expect(cuts).toHaveLength(2);
      return [0, 1, 2].map((k) => (cuts[0][k] + cuts[1][k]) / 2);
    };
    let pair: { face: Face; w: number[]; probe: Probe }[] | null = null;
    for (const quad of quads.values()) {
      if (quad.length !== 2) continue;
      const probes = quad.map((face) => {
        const w = halfWay(face);
        return { face, w, probe: probeOf(m, face, w) };
      });
      // Each point a px inside its own triangle (so the two lie either side of the diagonal),
      // on a face towards the camera, and picking as the lot.
      const onWall = probes.every(
        ({ probe }) => probe.area > 0 && probe.margin >= 1 && lotOf(m, probe.px) === LOT
      );
      if (onWall) {
        pair = probes;
        break;
      }
    }
    expect(pair, 'a wall with a probe in each triangle').not.toBeNull();
    const shades = pair!.map(({ face, w, probe }) => ({
      px: m.pixelAt(probe.at, probe.zM),
      expected: expectedAt(face, existing, camera.bearing, w),
      zM: probe.zM
    }));
    expect(shades[0].zM).toBeCloseTo(shades[1].zM, 6);
    for (const s of shades) expect(diff(s.px, s.expected), `${s.px}`).toBeLessThanOrEqual(2);
    expect(diff(shades[0].px, shades[1].px)).toBeLessThanOrEqual(1);
  });

  it('a sloped face is lit by its normal in ground metres (the tile unit scale)', async () => {
    // Tile 15/5241/12667 at extent 4096: its middle row lies at 37.7577° N, so one unit spans
    // 40,075,016.686 m × cos(37.7577°) / 2^15 / 4096 = 0.23606 m. Stated here, not from the
    // layer's code, so a wrong u_unitMetres cannot pass with it.
    const tile = { z: 15, x: 5241, y: 12667, extent: 4096 };
    const UNIT_M = 0.23606;
    // A square plane rising 1 m for each metre southward: 128 units (30.2 m) of ground under a
    // 30.2 m rise, so its normal leans 45° to the north.
    const n = 2 ** tile.z;
    const r = (AT[1] * Math.PI) / 180;
    const ux = (((AT[0] + 180) / 360) * n - tile.x) * tile.extent;
    const uy =
      (((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n - tile.y) * tile.extent;
    const side = 128;
    const riseDm = Math.round(side * UNIT_M * 10);
    const [x0, y0] = [Math.round(ux - side / 2), Math.round(uy - side / 2)];
    const corners = [
      [x0, y0, 0],
      [x0 + side, y0, 0],
      [x0 + side, y0 + side, riseDm],
      [x0, y0 + side, riseDm]
    ];
    const vertices = new ArrayBuffer(corners.length * STRIDE);
    const dv = new DataView(vertices);
    corners.forEach(([x, y, zDm], i) => {
      dv.setInt16(i * STRIDE, x, true);
      dv.setInt16(i * STRIDE + 2, y, true);
      dv.setUint16(i * STRIDE + 4, zDm, true);
      dv.setUint16(i * STRIDE + 6, 0, true);
      dv.setUint8(i * STRIDE + 11, 255);
    });
    // Wound so cross(b − a, c − a) points along the face's outward normal.
    const mesh: TileMeshData = {
      ...tile,
      parts: [
        {
          vertices,
          indices: new Uint16Array([0, 1, 2, 0, 2, 3]),
          lots: [
            {
              key: 'slope',
              parcelId: 'slope',
              cx: ux,
              cy: uy,
              heightM: riseDm / 10,
              hs: null,
              boxes: [[riseDm / 10, 0]]
            }
          ]
        }
      ],
      triangles: 2
    };
    const m = await mount({
      camera: { center: AT, zoom: 17, pitch: 0, bearing: 0 },
      layerOptions: { createWorker: oneTileWorker(mesh) }
    });
    const run = side * UNIT_M;
    const rise = riseDm / 10;
    const len = Math.hypot(run, rise);
    const normal: Vec3 = [0, -rise / len, run / len];
    const expected = to255(litCorner(meshLook('light').existing, normal, 1, 0));
    const face: Face = {
      tile: mesh,
      corners: [0, 1, 2].map((i) => ({
        x: corners[i][0],
        y: corners[i][1],
        zM: corners[i][2] / 10,
        gradient: 1
      })) as Face['corners']
    };
    const probe = probeOf(m, face);
    expect(probe.area).toBeGreaterThan(0);
    expect(probe.margin).toBeGreaterThanOrEqual(4);
    const px = m.pixelAt(probe.at, probe.zM);
    expect(diff(px, land()), `${px}`).toBeGreaterThan(20);
    expect(diff(px, expected), `${px} vs ${expected}`).toBeLessThanOrEqual(2);
  });

  it('a wall seen nearly edge-on at zoom 18 keeps its wall colour', async () => {
    const cap = capturingWorker();
    const m = await mount({ camera: TURNED, layerOptions: { createWorker: cap.createWorker } });
    const faces = lotFaces(cap.tiles);
    const existing = meshLook('light').existing;
    const base = lowest(faces);
    const walls = faces.filter((f) => isWall(f) && lowest([f]) === base);
    const lengthOf = (f: Face) => {
      const xs = f.corners.map((c) => c.x);
      const ys = f.corners.map((c) => c.y);
      return Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
    };
    walls.sort((p, q) => lengthOf(q) - lengthOf(p));
    let GRAZING_CONTROLS: [Probe, Rgb][] = [];
    for (const wall of walls) {
      const n = normalOf(wall)!;
      for (const sense of [1, -1]) {
        // Looking along the wall, turned 4° towards its face so it stays a front face.
        const turn = (4 * Math.PI) / 180;
        const along = [-n[1] * sense, n[0] * sense];
        const view = [
          along[0] * Math.cos(turn) - n[0] * Math.sin(turn),
          along[1] * Math.cos(turn) - n[1] * Math.sin(turn)
        ];
        const bearing = (Math.atan2(view[0], -view[1]) * 180) / Math.PI;
        const cs = wall.corners;
        const mid = tilePointLngLat(
          wall.tile,
          (Math.min(...cs.map((c) => c.x)) + Math.max(...cs.map((c) => c.x))) / 2,
          (Math.min(...cs.map((c) => c.y)) + Math.max(...cs.map((c) => c.y))) / 2
        );
        m.map.jumpTo({ center: mid, zoom: 18, pitch: 80, bearing });
        await m.settle();
        const [hit] = seen(m, [wall], 1);
        // The lot's 10 m box by the tower stands before the east wall seen from the north.
        if (hit && !covered(m, faces, wall, hit.probe.px)) {
          GRAZING_CONTROLS = [[hit.probe, expectedAt(wall, existing, bearing)]];
          break;
        }
      }
      if (GRAZING_CONTROLS.length > 0) break;
    }
    expect(GRAZING_CONTROLS, 'a wall seen edge-on').toHaveLength(1);
    for (const [p, before] of GRAZING_CONTROLS) {
      const px = m.pixelAt(p.at, p.zM);
      expect(diff(px, before), `${px} vs ${before} at ${p.px}`).toBeLessThanOrEqual(2);
    }
  });

  it('a cleared and a clipped lot keep their colours', async () => {
    const cap = capturingWorker();
    const m = await mount({ camera: TOP, layerOptions: { createWorker: cap.createWorker } });
    const faces = lotFaces(cap.tiles);
    const look = meshLook('light');
    m.runtime.control.sim.set(LOT, { view: 'cleared' });
    await m.settle();
    // A cleared lot never picks: its flattened roofs are all that is drawn there.
    const [flat] = seen(
      m,
      faces.filter(isRoof).map((f) => clipped(f, 0)),
      2,
      false
    );
    expect(flat, 'a flattened roof').toBeDefined();
    const FLATTENED_CONTROLS: [Probe, Rgb][] = [
      [flat.probe, expectedAt(flat.face, look.replaced, TOP.bearing)]
    ];
    const px = m.pixelAt(flat.probe.at, flat.probe.zM);
    expect(diff(px, FLATTENED_CONTROLS[0][1]), `cleared ${px}`).toBeLessThanOrEqual(2);

    m.runtime.control.sim.reset(LOT);
    m.runtime.control.sim.set(LOT, { clipM: 2 });
    // z18, so the 2 m left of a wall spans several px.
    m.map.jumpTo({ ...TURNED, zoom: 18 });
    await m.settle();
    // What is left of the walls that stand on the ground, and the roofs, all now 2 m up.
    const base = lowest(faces);
    const low = faces.filter((f) => isWall(f) && lowest([f]) === base).map((f) => clipped(f, 2));
    const [wall] = seen(m, low, 1);
    const [roof] = seen(
      m,
      faces.filter(isRoof).map((f) => clipped(f, 2)),
      2
    );
    expect(wall, 'a clipped wall').toBeDefined();
    expect(roof, 'the clipped roof').toBeDefined();
    FLATTENED_CONTROLS.push(
      [wall.probe, expectedAt(wall.face, look.existing, TURNED.bearing)],
      [roof.probe, expectedAt(roof.face, look.existing, TURNED.bearing)]
    );
    for (const [p, before] of FLATTENED_CONTROLS.slice(1)) {
      const px = m.pixelAt(p.at, p.zM);
      expect(diff(px, before), `clipped ${px} vs ${before} at ${p.px}`).toBeLessThanOrEqual(2);
    }
  });

  it('an off-plane wall clipped to 2 m is lit as its unclipped self', async () => {
    // A south wall 20 m tall whose top leans 4 units (about 0.94 m) north: |n.z| about 0.05, a
    // wall. Clipped to 2 m the drawn face rises 2 m over the same lean (|n.z| about 0.43), so a
    // normal taken from the capped corners would read it as a slope, not a wall.
    const tile = { z: 15, x: 5241, y: 12667, extent: 4096 };
    const [ux, uy] = unitsOf(tile);
    const [x0, y0] = [Math.round(ux - 64), Math.round(uy)];
    const [length, lean, topDm] = [128, 4, 200];
    const corners = [
      [x0, y0, 0],
      [x0 + length, y0, 0],
      [x0 + length, y0 - lean, topDm],
      [x0, y0 - lean, topDm]
    ];
    // Wound so cross(b − a, c − a) points south and up, along the face's outward normal.
    const indices = [0, 2, 1, 0, 3, 2];
    // Gradient 0: a wall takes the darkest wall gradient, a slope none.
    const part = oneLotPart('leaning', corners, indices, 0, [ux, uy]);
    const mesh: TileMeshData = { ...tile, parts: [part], triangles: 2 };
    const camera: CameraFrame = {
      center: tilePointLngLat(mesh, ux, y0 - lean / 2),
      zoom: 19,
      pitch: 60,
      bearing: 0
    };
    const m = await mount({ camera, layerOptions: { createWorker: oneTileWorker(mesh) } });
    m.runtime.control.sim.set('leaning', { clipM: 2 });
    await m.settle();
    const face = (ids: number[]): Face => ({
      tile: mesh,
      corners: ids.map((i) => ({
        x: corners[i][0],
        y: corners[i][1],
        zM: corners[i][2] / 10,
        gradient: 0
      })) as Face['corners']
    });
    const whole = face([0, 2, 1]);
    expect(isWall(whole), 'the unclipped face is a wall').toBe(true);
    const drawn = clipped(whole, 2);
    expect(isWall(drawn), 'the clipped corners alone make a slope').toBe(false);
    const probe = probeOf(m, drawn);
    expect(probe.area).toBeGreaterThan(0);
    expect(probe.margin).toBeGreaterThanOrEqual(2);
    const existing = meshLook('light').existing;
    const expected = expectedAt(whole, existing, camera.bearing);
    const asSlope = expectedAt(drawn, existing, camera.bearing);
    expect(diff(expected, asSlope), 'the two lightings differ').toBeGreaterThan(6);
    const px = m.pixelAt(probe.at, probe.zM);
    expect(diff(px, expected), `${px} vs ${expected} (as a slope ${asSlope})`).toBeLessThanOrEqual(
      2
    );
  });
});

const ROUND_M = 15;
/** Degrees between the corners of a round tower's outline. */
const FACET_DEG = 15;
/** The place at `deg` on a round tower's drawn wall, clockwise from north. */
function onRoundWall(deg: number, radiusM = ROUND_M, facetDeg = FACET_DEG): [number, number] {
  const off = (((deg % facetDeg) + facetDeg) % facetDeg) - facetDeg / 2;
  const rad = Math.PI / 180;
  const r = (radiusM * Math.cos((facetDeg / 2) * rad)) / Math.cos(off * rad);
  return offset(r * Math.sin(deg * rad), r * Math.cos(deg * rad), AT);
}
/** A round tower 40 m high at AT, seen from the south at TOWER_VIEW. */
const ROUND: Building = {
  key: 'round',
  ring: Array.from({ length: 360 / FACET_DEG + 1 }, (_, i) => onRoundWall(i * FACET_DEG)),
  heightM: 40,
  tower: true,
  curved: true
};
const TOWER_VIEW: CameraFrame = { center: AT, zoom: 17, pitch: 60, bearing: 0 };
const mountTower = (buildings: Building[], o: Partial<Parameters<typeof mount>[0]> = {}) =>
  mount({
    camera: TOWER_VIEW,
    layerOptions: { meshArchiveUrl: 'mesh', createWorker: coreWorker(buildings) },
    ...o
  });
/** The round wall's colour at `deg`: a 40 m wall's light is at its lowest from foot to top. */
const roundWallColour = (deg: number, theme: Theme = 'light'): Rgb => {
  const rad = (deg * Math.PI) / 180;
  const n: Vec3 = [Math.sin(rad), -Math.cos(rad), 0];
  return to255(litCorner(meshLook(theme).existing, n, 0, TOWER_VIEW.bearing));
};
/** Corners of the outline, where two facets meet, on the side TOWER_VIEW sees. */
const SEEN_CORNERS = [135, 150, 165, 180, 195, 210, 225];
function expectRoundWall(m: MeshMap, zM: number, theme: Theme = 'light') {
  for (const deg of SEEN_CORNERS) {
    const px = m.pixelAt(onRoundWall(deg), zM);
    expect(diff(px, roundWallColour(deg, theme)), `${px} at ${deg}`).toBeLessThanOrEqual(2);
  }
}

describe('MeshLotsLayer smooth shading', () => {
  it('a flat tower wall is lit as an ordinary wall facing the same way', async () => {
    const box = (eastM: number) => square(eastM, 0, 20, AT);
    const m = await mountTower([
      { key: 'house', ring: box(-15) },
      { key: 'tower', ring: box(15), tower: true }
    ]);
    const existing = meshLook('light').existing;
    for (const [eastM, northM, zM, n] of [
      [0, -10, 10, [0, 1, 0]],
      [0, 0, 20, [0, 0, 1]]
    ] as [number, number, number, Vec3][]) {
      const [house, tower] = [-15, 15].map((e) => m.pixelAt(offset(e + eastM, northM, AT), zM));
      expect(diff(tower, house)).toBeLessThanOrEqual(2);
      expect(diff(tower, to255(litCorner(existing, n, 0, 0)))).toBeLessThanOrEqual(2);
    }
  });

  it('a wall the grid has laid over is lit by its stored normal, as the wall it was', async () => {
    // A south wall 2 m high whose top the rounding moved 1 m north: |n.z| about 0.4 as drawn.
    const tile = { z: 15, x: 5241, y: 12667, extent: 4096 };
    const [ux, uy] = unitsOf(tile);
    const [x0, y0] = [Math.round(ux - 64), Math.round(uy)];
    const corners = [
      [x0, y0, 0],
      [x0 + 128, y0, 0],
      [x0 + 128, y0 - 4, 20],
      [x0, y0 - 4, 20]
    ];
    const part = oneLotPart('leaning', corners, [0, 2, 1, 0, 3, 2], 0, [ux, uy]);
    const normals = new Int8Array(corners.flatMap(() => [0, 127, 0, 0])).buffer;
    const mesh: TileMeshData = {
      ...tile,
      parts: [{ ...part, normals }],
      triangles: 2
    };
    const center = tilePointLngLat(mesh, ux, y0 - 2);
    const m = await mount({
      camera: { center, zoom: 19, pitch: 60, bearing: 0 },
      layerOptions: { createWorker: oneTileWorker(mesh) }
    });
    const existing = meshLook('light').existing;
    const wall = to255(litCorner(existing, [0, 1, 0], 0, 0));
    const px = m.pixelAt(center, 1);
    expect(diff(px, wall), `${px} vs ${wall}`).toBeLessThanOrEqual(2);
  });

  it.each([false, true])(
    "a curved wall's colour runs without steps, and its rim is sharp (MSAA %s)",
    async (antialias) => {
      const row = async (curved: boolean) => {
        const m = await mountTower([{ ...ROUND, curved }], { antialias });
        const wall = Array.from({ length: 91 }, (_, i) => m.pixelAt(onRoundWall(135 + i), 20));
        if (curved) {
          expectRoundWall(m, 20);
          // the roof keeps its colour up to the rim, the wall its own up to the roof
          for (const deg of [165, 180, 195]) {
            const roof = m.pixelAt(onRoundWall(deg, ROUND_M - 1.5), 40);
            expect(diff(roof, litRoof(meshLook('light').existing))).toBeLessThanOrEqual(2);
            const under = m.pixelAt(onRoundWall(deg), 38.5);
            expect(diff(under, roundWallColour(deg))).toBeLessThanOrEqual(2);
          }
        }
        m.destroy();
        open = null;
        return wall;
      };
      const largestStepAcross = (px: Rgb[]) =>
        Math.max(...px.slice(1).map((c, i) => diff(c, px[i])));
      const flat = largestStepAcross(await row(false));
      expect(largestStepAcross(await row(true))).toBeLessThan(flat / 3);
    }
  );

  it('a curved wall has the same light in the tiles of every zoom', async () => {
    const radiusM = 150;
    const ring = Array.from({ length: 25 }, (_, i) => onRoundWall(i * FACET_DEG, radiusM));
    const seen: Rgb[][] = [];
    for (const zoom of [15.5, 14.5, 13.5, 12.8]) {
      const m = await mountTower([{ ...ROUND, ring, heightM: 200 }], {
        camera: { ...TOWER_VIEW, zoom }
      });
      seen.push(SEEN_CORNERS.map((deg) => m.pixelAt(onRoundWall(deg, radiusM), 100)));
      m.destroy();
      open = null;
    }
    const [at15, ...others] = seen;
    // it is lit, and darker on one side than on the other
    expect(diff(at15[0], at15.at(-1)!)).toBeGreaterThan(20);
    for (const row of others)
      row.forEach((px, i) =>
        expect(diff(px, at15[i]), `${px} and ${at15[i]} at ${SEEN_CORNERS[i]}`).toBeLessThanOrEqual(
          4
        )
      );
  });

  it('midway between corners far apart it is as bright as at them', async () => {
    // The mean of two directions 45 degrees apart is 8% short, which would dim the wall there.
    const corners = Array.from({ length: 9 }, (_, i) => onRoundWall(i * 45, ROUND_M, 45));
    const m = await mountTower([{ ...ROUND, ring: corners }]);
    for (const deg of [157.5, 180, 202.5]) {
      const px = m.pixelAt(onRoundWall(deg, ROUND_M, 45), 20);
      expect(diff(px, roundWallColour(deg)), `${px} at ${deg}`).toBeLessThanOrEqual(1);
    }
  });

  it('a cleared lot is lit as level ground, whatever its stored normals', async () => {
    const tile = { z: 15, x: 5241, y: 12667, extent: 4096 };
    const [ux, uy] = unitsOf(tile).map(Math.round);
    const corners = [
      [ux - 64, uy - 64, 20],
      [ux + 64, uy - 64, 20],
      [ux + 64, uy + 64, 20],
      [ux - 64, uy + 64, 20]
    ];
    const part = oneLotPart('tilted', corners, [0, 1, 2, 0, 2, 3], 255, [ux, uy]);
    const normals = new Int8Array(corners.flatMap(() => [0, -90, 90, 0])).buffer;
    const mesh: TileMeshData = {
      ...tile,
      parts: [{ ...part, normals }],
      triangles: 2
    };
    const m = await mount({
      camera: { ...TOP, zoom: 19 },
      layerOptions: { createWorker: oneTileWorker(mesh) }
    });
    const { existing, replaced } = meshLook('light');
    const tilted = (rgb: Vec3) => to255(litCorner(rgb, [0, -Math.SQRT1_2, Math.SQRT1_2], 1, 0));
    expect(diff(tilted(replaced), litRoof(replaced)), 'the two differ').toBeGreaterThan(6);
    expect(diff(m.pixelAt(AT, 2), tilted(existing))).toBeLessThanOrEqual(2);
    m.runtime.control.sim.set('tilted', { view: 'cleared' });
    await m.settle();
    expect(diff(m.pixelAt(AT), litRoof(replaced))).toBeLessThanOrEqual(2);
  });

  it('a clipped and a cleared curved tower keep their colours', async () => {
    const m = await mountTower([ROUND]);
    const { sim } = m.runtime.control;
    const { existing, replaced } = meshLook('light');
    sim.set('round', { clipM: 10 });
    await m.settle();
    expectRoundWall(m, 5);
    expect(diff(m.pixelAt(AT, 10), litRoof(existing))).toBeLessThanOrEqual(2);
    sim.set('round', { clipM: null, view: 'cleared' });
    await m.settle();
    expect(diff(m.pixelAt(AT), litRoof(replaced))).toBeLessThanOrEqual(2);
    expect(diff(m.pixelAt(offset(0, -12, AT)), litRoof(replaced))).toBeLessThanOrEqual(2);
  });

  it('dark theme recolours it without a rebuild', async () => {
    const m = await mountTower([ROUND]);
    const { loads } = m.layer!.stats();
    m.layer!.setTheme('dark');
    await m.settle();
    expectRoundWall(m, 20, 'dark');
    expect(m.layer!.stats().loads).toBe(loads);
  });
});

// ---- the ground: made buildings on a made hill, meshed by the worker's own core in the page ----

describe('MeshLotsLayer on the ground', () => {
  /** Rises north, 1 in 4, from 80 m at AT. */
  const hill = hillGrid((_, n) => 80 + n / 4, { at: AT });
  const SOUTH: CameraFrame = { center: AT, zoom: 15.5, pitch: 60, bearing: 0 };
  const boxAt = (eastM: number, northM: number, sideM: number) => square(eastM, northM, sideM, AT);
  const A: Building = { key: 'A', ring: boxAt(0, 0, 20), heightM: 20, groundM: 80, groundMinM: 75 };

  let urls: string[] = [];
  afterEach(() => {
    for (const url of urls) URL.revokeObjectURL(url);
    urls = [];
    vi.restoreAllMocks();
  });
  function served(body: BlobPart): string {
    urls.push(URL.createObjectURL(new Blob([body])));
    return urls[urls.length - 1];
  }

  /** The buildings on the ground at `groundUrl`, or on none. */
  async function mountOn(
    buildings: Building[],
    groundUrl: string | null,
    camera = SOUTH,
    mapOptions: Pick<Parameters<typeof mount>[0], 'terrain' | 'interactive' | 'runtime'> = {}
  ): Promise<MeshMap & { ground: MapGroundOwner }> {
    const ground = createMapGround(groundUrl ? GROUND_FILES : null);
    const layerOptions = {
      meshArchiveUrl: 'mesh',
      ground,
      groundUrl,
      createWorker: coreWorker(buildings)
    };
    const runtime = createLotRuntime({ ground });
    return Object.assign(await mount({ camera, layerOptions, runtime, ...mapOptions }), {
      ground
    });
  }
  const onHill = async (buildings: Building[], camera = SOUTH) =>
    mountOn(buildings, served(await groundBody(hill)), camera);

  /** The first and last canvas rows something is drawn in, top down. */
  function rowsOf(m: MeshMap): [top: number, bottom: number] {
    const px = m.pixels();
    const w = Math.sqrt(px.length / 4);
    const rows = new Set<number>();
    for (let i = 0; i < px.length; i += 4)
      if (diff([px[i], px[i + 1], px[i + 2]], land()) > 2) rows.add(w - 1 - Math.floor(i / 4 / w));
    return [Math.min(...rows), Math.max(...rows)];
  }
  /** The canvas y of a level edge that far north of AT. */
  const rowAt = (m: MeshMap, northM: number, zM: number) => m.screen(offset(0, northM, AT), zM)[1];

  it('draws the box at its height', async () => {
    const m = await onHill([A]);
    expect(m.ground.state).toBe('ready');
    const [top, bottom] = rowsOf(m);
    // the far edge of the roof, and the near wall's foot under the lowest ground
    expect(Math.abs(top - rowAt(m, 10, 80 + 20))).toBeLessThanOrEqual(0.51);
    expect(Math.abs(bottom + 1 - rowAt(m, -10, 75 - 10))).toBeLessThanOrEqual(0.51);
    // and picks there, not at sea level
    expect(m.layer!.pick(...m.screen(AT, 100), null)).toMatchObject({ kind: 'lot', key: 'A' });
    expect(m.layer!.pick(...m.screen(AT, 10), null)).toBeNull();
  });

  it('clips a building from its own ground', async () => {
    const m = await onHill([A]);
    m.runtime.control.sim.set('A', { clipM: 6 });
    await m.settle();
    expect(Math.abs(rowsOf(m)[0] - rowAt(m, 10, 80 + 6))).toBeLessThanOrEqual(0.51);
  });

  it('lights a tower on a slope as on flat ground', async () => {
    // the map's centre is at 0 m, so a tower 80 m up is seen in front of a place farther north
    const camera = { ...TOWER_VIEW, center: offset(0, 120, AT), zoom: 16, pitch: 50 };
    const m = await onHill([{ ...ROUND, groundM: 80, groundMinM: 75 }], camera);
    expect(m.ground.state).toBe('ready');
    expectRoundWall(m, 80 + 20);
    // and under its own ground, where the wall runs down to its sunk foot
    expect(diff(m.pixelAt(onRoundWall(180), 78), roundWallColour(180))).toBeLessThanOrEqual(2);
    expect(diff(m.pixelAt(AT, 80 + 40), litRoof(meshLook('light').existing))).toBeLessThanOrEqual(
      2
    );
  });

  it('draws a cleared lot on the slope, not level', async () => {
    const m = await onHill([{ ...A, ring: boxAt(0, 0, 60) }]);
    m.runtime.control.sim.set('A', { view: 'cleared' });
    await m.settle();
    const [uphill, downhill] = [30, -30].map((n) => groundAt(hill, ...offset(0, n, AT)));
    expect(uphill - downhill).toBeCloseTo(15, 0);
    const [top, bottom] = rowsOf(m);
    // half a decimetre is under a tenth of a pixel here
    expect(Math.abs(top - rowAt(m, 30, uphill))).toBeLessThanOrEqual(0.6);
    expect(Math.abs(bottom + 1 - rowAt(m, -30, downhill))).toBeLessThanOrEqual(0.6);
    // the slope leaves its colour as it is
    const flat = litRoof(meshLook('light').replaced);
    expect(diff(m.pixelAt(AT, groundAt(hill, ...AT)), flat)).toBeLessThanOrEqual(2);
  });

  it('draws a cleared lot nearer by the view’s share, and a standing one not', async () => {
    // the ground is drawn 3 m over the pad
    const m = await mountOn([A], served(await groundBody(hill)), SOUTH, {
      terrain: hillGrid((_, n) => 83 + n / 4, { at: AT })
    });
    // the layer writes its own share each frame
    let share = 0;
    Object.defineProperty(m.ground.view, 'nearerShare', { get: () => share, set: () => {} });
    m.runtime.control.sim.set('A', { view: 'cleared' });
    await m.settle();
    const pad = (): Rgb => m.pixelAt(AT, groundAt(hill, ...AT));
    const replaced = litRoof(meshLook('light').replaced);
    expect(diff(pad(), replaced)).toBeGreaterThan(8);
    share = 0.2;
    await m.frame();
    expect(diff(pad(), replaced)).toBeLessThanOrEqual(2);
    m.runtime.control.sim.set('A', { view: 'standing' });
    await m.settle();
    const lifted = m.pixels();
    share = 0;
    await m.frame();
    expect(m.pixels()).toEqual(lifted);
  });

  describe('under what stands', () => {
    const NORTH: CameraFrame = { ...SOUTH, bearing: 180 };
    const PAD: Building = { ...A, key: 'pad', ring: boxAt(0, 0, 20) };

    /** With the hill drawn, which hides what is under it: feet, and a wall behind a pad. */
    const onDrawnHill = async (buildings: Building[], camera: CameraFrame) =>
      mountOn(buildings, served(await groundBody(hill)), camera, { terrain: hill });

    /** A finished building of the simulation, `sideM` wide, on the pad's middle. */
    const newBuilding = (sideM: number) =>
      packTimedCell('new', [
        item(
          'new',
          'discretionary',
          {
            filed: BASE_DAY,
            entitled: BASE_DAY + 1,
            permitIssued: BASE_DAY + 2,
            construction: BASE_DAY + 3,
            complete: BASE_DAY + 4
          },
          { kind: 'complete', day: BASE_DAY + 4 },
          [building('midrise', 5, square(0, 0, sideM, AT))]
        )
      ]);
    async function setNew(m: MeshMap, sideM: number | null) {
      const sim = m.runtime.simBuildings;
      sim.setClock({ day: BASE_DAY + 100, theme: 'light', pulse: null });
      if (sideM === null) sim.removeTimelineCell('new');
      else sim.setTimelineCell(newBuilding(sideM), null);
      for (let i = 0; i < 400 && sim.pending > 0; i++) await m.frame();
      expect(sim.pending).toBe(0);
      await m.settle();
    }

    /** `front` over `back`: its own pixels where it draws, the back's elsewhere. */
    function laidOver(front: Uint8Array, back: Uint8Array): Uint8Array {
      const out = back.slice();
      const bare = land();
      for (let i = 0; i < front.length; i += 4)
        if (diff([front[i], front[i + 1], front[i + 2]], bare) > 2)
          out.set(front.subarray(i, i + 4), i);
      return out;
    }

    for (const [from, camera] of [
      ['downhill', SOUTH],
      ['uphill', NORTH]
    ] as const) {
      it(`a pad does not cut through a new building on it, seen from ${from}`, async () => {
        const m = await onDrawnHill([PAD], camera);
        m.runtime.control.sim.set('pad', { view: 'cleared' });
        await m.settle();
        const pad = m.pixels();
        // inside the pad, which shows all round it
        await setNew(m, 14);
        const both = m.pixels();
        m.runtime.control.sim.set('pad', { view: 'hidden' });
        await m.settle();
        const alone = m.pixels();
        expect(both).not.toEqual(alone);
        expect(both).toEqual(laidOver(alone, pad));
      });

      it(`a pad does not cut through its standing neighbours, seen from ${from}`, async () => {
        // shallow, so that the pad is near behind their walls
        const beside: Building[] = [
          { ...PAD, key: 'south', ring: boxAt(4, -11, 2), groundM: 77, groundMinM: 76 },
          { ...PAD, key: 'north', ring: boxAt(-4, 11, 2), groundM: 83, groundMinM: 82 }
        ];
        const m = await onDrawnHill([PAD, ...beside], { ...camera, zoom: 17.5 });
        const { sim } = m.runtime.control;
        sim.set('pad', { view: 'hidden' });
        await m.settle();
        const neighbours = m.pixels();
        sim.set('pad', { view: 'cleared' });
        await m.settle();
        const both = m.pixels();
        for (const { key } of beside) sim.set(key, { view: 'hidden' });
        await m.settle();
        const pad = m.pixels();
        expect(both).not.toEqual(neighbours);
        expect(both).toEqual(laidOver(neighbours, pad));
      });
    }

    it('a pad behind a hill stays behind it', async () => {
      const ridge = (heightM: number) =>
        hillGrid((_, n) => 10 + heightM * Math.max(0, 1 - Math.abs(n + 60) / 40), { at: AT });
      const LOW: CameraFrame = { ...SOUTH, zoom: 16, pitch: 70 };
      const shown = async (heightM: number) => {
        const terrain = ridge(heightM);
        const m = await mountOn([PAD], served(await groundBody(terrain)), LOW, { terrain });
        m.runtime.control.sim.set('pad', { view: 'hidden' });
        await m.settle();
        const bare = m.pixels();
        m.runtime.control.sim.set('pad', { view: 'cleared' });
        await m.settle();
        const changed = m.pixels().filter((v, i) => v !== bare[i]).length;
        m.destroy();
        return changed;
      };
      expect(await shown(0)).toBeGreaterThan(100);
      expect(await shown(50)).toBe(0);
    });

    /** How often each vertex array is drawn in the next frame. */
    async function drawsOf(m: MeshMap): Promise<Map<WebGLVertexArrayObject, number>> {
      const gl = m.map.getCanvas().getContext('webgl2')!;
      const counts = new Map<WebGLVertexArrayObject, number>();
      const draw = gl.drawElements.bind(gl);
      const spy = vi.spyOn(gl, 'drawElements').mockImplementation((...args) => {
        const vao = gl.getParameter(gl.VERTEX_ARRAY_BINDING) as WebGLVertexArrayObject;
        counts.set(vao, (counts.get(vao) ?? 0) + 1);
        draw(...args);
      });
      await m.frame();
      spy.mockRestore();
      return counts;
    }
    /** The vertex arrays drawn oftener than in `before`, as how much oftener. */
    const extra = (
      now: Map<WebGLVertexArrayObject, number>,
      before: Map<WebGLVertexArrayObject, number>
    ) => [...now].map(([vao, n]) => n - (before.get(vao) ?? 0)).filter((n) => n !== 0);

    it('runs a tile twice only while a lot in it is cleared', async () => {
      // the next tile starts 211 m north
      const far: Building = { ...PAD, key: 'far', ring: boxAt(0, 240, 20), groundM: 140 };
      const m = await onHill([PAD, far], {
        ...SOUTH,
        center: offset(0, 250, AT),
        zoom: 15,
        pitch: 45
      });
      expect(diff(m.pixelAt(AT, 100), land())).toBeGreaterThan(1);
      expect(diff(m.pixelAt(offset(0, 240, AT), 160), land())).toBeGreaterThan(1);
      const standing = await drawsOf(m);
      const { sim } = m.runtime.control;

      sim.set('pad', { view: 'cleared' });
      expect(extra(await drawsOf(m), standing)).toEqual([1]);
      sim.set('far', { view: 'cleared' });
      expect(extra(await drawsOf(m), standing)).toEqual([1, 1]);
      sim.set('pad', { view: 'hidden' });
      sim.set('far', { view: 'standing' });
      expect(extra(await drawsOf(m), standing)).toEqual([]);

      // by the day: a lot the simulation set no view on
      sim.reset('pad');
      sim.reset('far');
      const { lotDays, simBuildings } = m.runtime;
      const day = (d: number) => simBuildings.setClock({ day: d, theme: 'light', pulse: null });
      lotDays.replace([
        { parcelId: 'pad', day: 100, until: 200 },
        { parcelId: 'pad', day: 400, until: 500 }
      ]);
      lotDays.commit(['pad']);
      const extraOn: number[] = [];
      for (const d of [99, 100, 199, 200, 450, 500]) {
        day(d);
        extraOn.push(extra(await drawsOf(m), standing).length);
      }
      expect(extraOn).toEqual([0, 1, 1, 0, 1, 0]);
    });

    it.each([14.5, 16])('zoom %d: a tower’s pad is one more draw', async (zoom) => {
      const m = await onHill([{ ...PAD, key: 'tower', tower: true }], { ...SOUTH, pitch: 0, zoom });
      const standing = await drawsOf(m);
      m.runtime.control.sim.set('tower', { view: 'cleared' });
      expect(extra(await drawsOf(m), standing)).toEqual([1]);
    });

    it('draws a flat map’s tile once, a lot in it cleared or not', async () => {
      const m = await mountOn([PAD], null);
      const standing = await drawsOf(m);
      m.runtime.control.sim.set('pad', { view: 'cleared' });
      expect(await drawsOf(m)).toEqual(standing);
    });
  });

  describe('models', () => {
    /** The model's lot, whose box is out of view; the model stands at AT, 36 by 30 m, 30 m high. */
    const FAR: Building = { ...A, key: 'M', ring: boxAt(0, 900, 20) };
    const tower = syntheticModel(100, 30);
    const place = async (m: MeshMap, bearingDeg = 0, mesh = tower) => {
      const model = m.runtime.control.registerModel(mesh);
      m.runtime.control.city.assignModel('M', model, { anchor: AT, bearingDeg });
      await m.settle();
      return model;
    };
    /** The rows something is drawn in on the canvas column through the point, top down. */
    function column(m: MeshMap, at: [number, number], zM: number): number[] {
      const px = m.pixels();
      const w = Math.sqrt(px.length / 4);
      const x = Math.floor(m.screen(at, zM)[0]);
      const rows: number[] = [];
      for (let y = 0; y < w; y++) {
        const i = ((w - 1 - y) * w + x) * 4;
        if (diff([px[i], px[i + 1], px[i + 2]], land()) > 2) rows.push(y);
      }
      return rows;
    }
    const groundM = (northM: number) => groundAt(hill, ...offset(0, northM, AT));

    it('stands a model at its height, its walls down to its foot', async () => {
      const m = await onHill([FAR]);
      await place(m);
      const [top, bottom] = rowsOf(m);
      // the first section's roof is 4.5 m up; its south wall runs 10 m under its lowest ground
      const { footM } = standOfModel(hill, tower, AT, {});
      expect(footM).toBeCloseTo(80 - 15 / 4 - 10, 0);
      expect(Math.abs(bottom + 1 - rowAt(m, -15, footM))).toBeLessThanOrEqual(0.6);
      expect(top).toBeLessThan(rowAt(m, 0, 80 + 27));
      expect(m.layer!.pick(...m.screen(AT, 80 + 27), null)).toMatchObject({
        kind: 'lot',
        key: 'M'
      });
      expect(m.layer!.pick(...m.screen(AT, 10), null)).toBeNull();
    });

    it('runs a model’s walls down whatever height its mesh’s bottom is at', async () => {
      const raised = {
        ...tower,
        positions: tower.positions.map((v, i) => v + (i % 3 === 2 ? 2 : 0))
      };
      const m = await onHill([FAR]);
      await place(m, 0, raised);
      // as deep as the tower's, from 2 m higher up
      const { footM } = standOfModel(hill, raised, AT, {});
      expect(footM).toBeCloseTo(80 - 15 / 4 - 10, 0);
      expect(Math.abs(rowsOf(m)[1] + 1 - rowAt(m, -15, footM + 2))).toBeLessThanOrEqual(0.6);
    });

    for (const [from, bearing, wallM] of [
      ['downhill', 0, -15],
      ['uphill', 180, 15]
    ] as const)
      it(`leaves no gap under a model on a slope, seen from ${from}`, async () => {
        const camera = { ...SOUTH, zoom: 17, bearing };
        const m = await mountOn([FAR], served(await groundBody(hill)), camera, { terrain: hill });
        await place(m);
        const wall = offset(0, wallM, AT);
        const rows = column(m, wall, groundM(wallM));
        // drawn whole from the top to where the ground meets the wall, with no ground between
        expect(rows).toEqual(rows.map((_, i) => rows[0] + i));
        expect(Math.abs(rows.at(-1)! + 1 - rowAt(m, wallM, groundM(wallM)))).toBeLessThanOrEqual(2);
      });

    it('clips a model from its own ground', async () => {
      const m = await onHill([FAR]);
      await place(m);
      const foot = rowsOf(m)[1];
      m.runtime.control.city.set('M', { clipM: 4 });
      await m.settle();
      const [top, bottom] = rowsOf(m);
      expect(Math.abs(top - rowAt(m, 15, 80 + 4))).toBeLessThanOrEqual(0.6);
      expect(bottom).toBe(foot);
      // level: the near edge of the roof, over lower ground, is as high as the far one
      const [x, y] = m.screen(offset(0, -15, AT), 80 + 4);
      const px = m.pixels();
      const w = Math.sqrt(px.length / 4);
      const lit = (dy: number): Rgb => {
        const i = ((w - 1 - Math.floor(y + dy)) * w + Math.floor(x)) * 4;
        return [px[i], px[i + 1], px[i + 2]];
      };
      expect(diff(lit(-1.5), litRoof(meshLook('light').existing))).toBeLessThanOrEqual(2);
      expect(diff(lit(1.5), litRoof(meshLook('light').existing))).toBeGreaterThan(8);
    });

    it('draws a flat map’s picture when the ground fails, before or after', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const flat = await mountOn([FAR], null);
      await place(flat, 30);
      const want = flat.pixels();
      expect(Math.abs(rowsOf(flat)[1] + 1 - rowAt(flat, 0, 0))).toBeGreaterThan(2);
      flat.destroy();
      const never = await mountOn([FAR], served('no grid'));
      await place(never, 30);
      expect(never.pixels()).toEqual(want);
      never.destroy();
      const m = await onHill([FAR]);
      await place(m, 30);
      expect(m.pixels()).not.toEqual(want);
      m.ground.fail('terrain failed');
      await m.frame();
      expect(m.pixels()).toEqual(want);
    });

    it('stands a model given before the ground, and again after a context restore', async () => {
      const first = await onHill([FAR]);
      await place(first);
      const want = first.pixels();
      first.destroy();

      const ground = createMapGround(GROUND_FILES);
      const runtime = createLotRuntime({ ground });
      const model = runtime.control.registerModel(tower);
      runtime.control.city.assignModel('M', model, { anchor: AT });
      expect(runtime.models.instances(model).count).toBe(0);
      const m = await mount({
        camera: SOUTH,
        runtime,
        layerOptions: {
          meshArchiveUrl: 'mesh',
          ground,
          groundUrl: served(await groundBody(hill)),
          createWorker: coreWorker([FAR])
        }
      });
      expect(ground.state).toBe('ready');
      expect(m.pixels()).toEqual(want);
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      await loseContext(m);
      expect(m.pixels()).toEqual(want);
    });
  });

  it('is flat again when the ground fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const B: Building = { key: 'B', ring: boxAt(40, 20, 30), heightM: 30 };
    const cleared = async (m: MeshMap) => {
      m.runtime.control.sim.set('B', { view: 'cleared' });
      await m.settle();
      return m.pixels();
    };
    const flat = await mountOn([A, B], null);
    const want = await cleared(flat);
    flat.destroy();
    // the file never comes
    const never = await mountOn([A, B], served('no grid'));
    expect(never.ground.state).toBe('flat');
    expect(await cleared(never)).toEqual(want);
    never.destroy();
    // it came, and then the terrain went
    const m = await onHill([A, B]);
    expect(await cleared(m)).not.toEqual(want);
    expect(m.ground.view.nearerShare).toBeGreaterThan(0);
    const drawn = new Promise<void>((r) => m.map.once('render', () => r()));
    m.ground.fail('terrain failed');
    await drawn;
    expect(m.pixels()).toEqual(want);
    expect(m.ground.view.nearerShare).toBe(0);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('comes back lifted after a context restore', async () => {
    const m = await onHill([A]);
    const want = m.pixels();
    expect(Math.abs(rowsOf(m)[0] - rowAt(m, 10, 100))).toBeLessThanOrEqual(0.51);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await loseContext(m);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("id 'mesh-lots' cannot be restored"));
    expect(m.layer!.stats().tilesDrawn).toBeGreaterThan(0);
    expect(m.pixels()).toEqual(want);
  });

  // ---- the camera over a hill: MapLibre's own terrain, drawn from the same grid ----

  describe('over terrain', () => {
    /** Rises east, 1 in 5, from 0 at AT to 200 m and no more. */
    const ramp = hillGrid((e) => Math.min(200, Math.max(0, e / 5)), { at: AT, spanM: 2600 });
    const FOOT: CameraFrame = { center: AT, zoom: 15, pitch: 60, bearing: 0 };
    const TOP: CameraFrame = { ...FOOT, center: offset(1200, 0, AT) };

    /** The map over the ramp; the layer on the same ground, or (flat) told of none. */
    async function mountRamp(
      camera: CameraFrame,
      { flat = false, runtime }: { flat?: boolean; runtime?: LotRuntime } = {}
    ) {
      const url = flat ? null : served(await groundBody(ramp));
      return mountOn([A], url, camera, {
        terrain: ramp,
        interactive: true,
        ...(runtime ? { runtime } : {})
      });
    }

    /** MapLibre's camera distance, px: what clip w counts in. */
    const cameraToCentre = (map: MeshMap['map']) =>
      map.getCanvas().clientHeight /
      2 /
      Math.tan((map.getVerticalFieldOfView() / 2) * (Math.PI / 180));

    /**
     * Drags the map by that many px with the mouse; `held` runs before the button is let go. No
     * glide follows: the test map has none (gpu-map.ts).
     */
    async function dragBy(m: MeshMap, [dx, dy]: [number, number], held = () => {}) {
      const canvas = m.map.getCanvas();
      const { left, top, width, height } = canvas.getBoundingClientRect();
      const send = (type: string, share: number, buttons: number) =>
        canvas.dispatchEvent(
          new MouseEvent(type, {
            bubbles: true,
            cancelable: true,
            button: 0,
            buttons,
            clientX: left + width / 2 + dx * share,
            clientY: top + height / 2 + dy * share
          })
        );
      const ended = new Promise<void>((r) => m.map.once('moveend', () => r()));
      send('mousedown', 0, 1);
      for (const share of [0.1, 0.4, 0.7, 1]) {
        send('mousemove', share, 1);
        await m.frame();
      }
      held();
      send('mouseup', 1, 0);
      await ended;
      await m.settle();
    }

    /** The gesture and zoom events the map fires from here on, in order. */
    function endings(m: MeshMap): string[] {
      const fired: string[] = [];
      for (const type of ['dragend', 'zoomstart', 'zoomend', 'moveend'] as const)
        m.map.on(type, () => fired.push(type));
      return fired;
    }

    /** The last value given to each float uniform, by name, from before the layer is made. */
    function floatUniforms(): Record<string, number> {
      const names = new Map<WebGLUniformLocation, string>();
      const values: Record<string, number> = {};
      const { getUniformLocation, uniform1f } = WebGL2RenderingContext.prototype;
      vi.spyOn(WebGL2RenderingContext.prototype, 'getUniformLocation').mockImplementation(function (
        this: WebGL2RenderingContext,
        program,
        name
      ) {
        const at = getUniformLocation.call(this, program, name);
        if (at) names.set(at, name);
        return at;
      });
      vi.spyOn(WebGL2RenderingContext.prototype, 'uniform1f').mockImplementation(function (
        this: WebGL2RenderingContext,
        at,
        value
      ) {
        if (at && names.has(at)) values[names.get(at)!] = value;
        uniform1f.call(this, at, value);
      });
      return values;
    }

    /** The tiles MapLibre gives the layer in the next frame, as z/x/y, sorted. */
    async function coveringTiles(m: MeshMap): Promise<string[]> {
      const covering = vi.spyOn(m.map, 'coveringTiles');
      await m.frame();
      const tiles = covering.mock.results.at(-1)!.value as { canonical: TileRef }[];
      covering.mockRestore();
      return tiles.map(({ canonical: { z, x, y } }) => `${z}/${x}/${y}`).sort();
    }

    /** Gives the map that many px and moves it there. */
    async function look(m: MeshMap, [width, height]: [number, number], camera: CameraFrame) {
      const { style } = m.map.getContainer();
      style.width = `${width}px`;
      style.height = `${height}px`;
      m.map.resize();
      m.map.jumpTo(camera);
      await m.settle();
    }

    it('measures the fog from the ground at the centre', async () => {
      const m = await mountRamp(TOP);
      expect(m.map.getCenterElevation()).toBeCloseTo(200, 1);
      expect(m.layer!.centreDistance()).toBeCloseTo(cameraToCentre(m.map), 1);
      // the share is of the metres to that same place
      const metres = cameraToCentre(m.map) * metersPerPixel(15);
      expect(m.ground.view.nearerShare).toBeCloseTo(nearerShare(15, 60, metres), 5);
    });

    for (const size of [
      [1440, 900],
      [390, 844]
    ] as [number, number][])
      for (const zoom of [13, 14.05])
        for (const pitch of [45, 55])
          it(`asks for the flat map’s tiles at ${size.join(' x ')}, zoom ${zoom}, pitch ${pitch}`, async () => {
            // level ground at 0 m, so both cameras stand where the flat map's does
            const terrain = hillGrid(() => 0, { spanM: 100 });
            const m = await mountOn([], served(await groundBody(terrain)), FOOT, { terrain });
            await look(m, size, { center: CENTER, zoom, pitch, bearing: -20 });
            const lifted = await coveringTiles(m);
            vi.spyOn(console, 'warn').mockImplementation(() => {});
            m.ground.fail('gone');
            const flat = await coveringTiles(m);
            expect(flat.length).toBeGreaterThan(1);
            expect(flat.filter((key) => !lifted.includes(key))).toEqual([]);
            // what the taller box adds is a tile or two of the same zoom
            expect(lifted.length - flat.length).toBeLessThanOrEqual(2);
            const zooms = (keys: string[]) => new Set(keys.map((key) => key.split('/')[0]));
            expect(zooms(lifted)).toEqual(zooms(flat));
          });

    // Ground at the centre's height there; the tile is just under the bottom edge.
    it.each([
      {
        what: 'a 326 m tower (lot 3720009)',
        tile: '14/2621/6331',
        size: [390, 844] as [number, number],
        groundM: 4.4,
        camera: { center: [-122.39693, 37.7433], zoom: 13, pitch: 70, bearing: 180 }
      },
      {
        what: 'a house on ground at 99 m (lot 6168021)',
        tile: '13/1310/3168',
        size: [1440, 900] as [number, number],
        groundM: 6.8,
        camera: { center: [-122.40402, 37.74595], zoom: 13.4, pitch: 55, bearing: 0 }
      }
    ])(
      'asks for the tile of $what under the view’s edge',
      async ({ tile, size, groundM, camera }) => {
        const terrain = hillGrid(() => groundM, { spanM: 100 });
        const m = await mountOn([], served(await groundBody(terrain)), FOOT, { terrain });
        await look(m, size, camera as CameraFrame);
        expect(m.map.getCenterElevation()).toBeCloseTo(groundM, 1);
        expect(await coveringTiles(m)).toContain(tile);
      }
    );

    it('keeps the tiles’ zoom through a drag down a hill', async () => {
      const m = await mountRamp({ ...TOP, zoom: 14.02, pitch: 55 });
      const zooms = async () => new Set((await coveringTiles(m)).map((key) => key.split('/')[0]));
      expect(await zooms()).toEqual(new Set(['14']));
      await dragBy(m, [120, 0]);
      expect(m.map.getZoom()).toBeLessThan(14);
      expect(await zooms()).toEqual(new Set(['14']));
    });

    it('does not move the switches in a drag over a hill', async () => {
      const m = await mountRamp(FOOT);
      const ended = endings(m);
      const foot = m.map.getCenterElevation();
      await dragBy(m, [-90, 0], () => {
        // the centre's height is held until the button is let go
        expect([m.map.getZoom(), m.map.getCenterElevation()]).toEqual([15, foot]);
      });
      expect(m.map.getCenterElevation()).toBeGreaterThan(20);
      expect(Math.abs(m.map.getZoom() - 15)).toBeGreaterThan(0.01);
      expect(m.map.getZoom() + m.ground.view.gateShift).toBeCloseTo(15, 6);
      // MapLibre works the zoom out again without saying so: a zoomend is always a real zoom's
      expect(ended).toEqual(['dragend', 'moveend']);
      m.map.jumpTo({ zoom: 15.1 });
      await m.settle();
      expect(m.ground.view.gateShift).toBeCloseTo(0, 9);
    });

    it('takes the zoom as it is after a wheel zoom', async () => {
      const m = await mountRamp({ ...FOOT, center: offset(300, 0, AT) });
      const ended = endings(m);
      const { left, top, height } = m.map.getCanvas().getBoundingClientRect();
      const moved = new Promise<void>((r) => m.map.once('moveend', () => r()));
      let atZoomend = NaN;
      m.map.once('zoomend', () => (atZoomend = m.map.getZoom()));
      m.map.getCanvas().dispatchEvent(
        new WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          deltaY: 300,
          // off the centre, so the centre moves up the ramp
          clientX: left + 10,
          clientY: top + height / 2
        })
      );
      await moved;
      await m.settle();
      expect(m.map.getZoom()).toBeLessThan(14.9);
      // the zoom is worked out again between the two
      expect(ended).toEqual(['zoomstart', 'zoomend', 'moveend']);
      expect(Math.abs(m.map.getZoom() - atZoomend)).toBeGreaterThan(0.01);
      expect(m.ground.view.gateShift).toBeCloseTo(0, 9);
    });

    it('takes the zoom as it is after a pinch that drags', async () => {
      const m = await mountRamp(FOOT);
      const canvas = m.map.getCanvas();
      const { left, top } = canvas.getBoundingClientRect();
      /** Two fingers either side of x, that many px apart; none left down when `up`. */
      const pinch = (type: string, x: number, apart: number, up = false) => {
        const touches = [-0.5, 0.5].map(
          (side, identifier) =>
            new Touch({
              identifier,
              target: canvas,
              clientX: left + x + side * apart,
              clientY: top + 128
            })
        );
        const down = up ? [] : touches;
        canvas.dispatchEvent(
          new TouchEvent(type, {
            bubbles: true,
            cancelable: true,
            touches: down,
            targetTouches: down,
            changedTouches: touches
          })
        );
      };
      const moved = new Promise<void>((r) => m.map.once('moveend', () => r()));
      let atZoomend = NaN;
      m.map.once('zoomend', () => (atZoomend = m.map.getZoom()));
      pinch('touchstart', 200, 80);
      for (const share of [0.25, 0.5, 0.75, 1]) {
        pinch('touchmove', 200 - 130 * share, 80 + 20 * share);
        await m.frame();
      }
      pinch('touchend', 70, 100, true);
      await moved;
      await m.settle();
      expect(Math.abs(m.map.getZoom() - atZoomend)).toBeGreaterThan(0.01);
      expect(m.ground.view.gateShift).toBeCloseTo(0, 9);
    });

    it('holds the switches through the glide after a drag', async () => {
      const m = await mountRamp(FOOT);
      const ended = endings(m);
      // a glide holds the centre's height as the drag does
      const glided = new Promise<void>((r) => m.map.once('moveend', () => r()));
      const center = offset(170, 0, AT);
      m.map.easeTo({ center, duration: 60, freezeElevation: true, essential: true });
      await glided;
      await m.settle();
      expect(Math.abs(m.map.getZoom() - 15)).toBeGreaterThan(0.01);
      expect(m.map.getZoom() + m.ground.view.gateShift).toBeCloseTo(15, 6);
      expect(ended).toEqual(['moveend']);
    });

    it('keeps the fade and the z12 floor through a drag down a hill', async () => {
      const uniforms = floatUniforms();
      const m = await mountRamp({ ...TOP, zoom: 12.04 });
      expect(uniforms.u_fade).toBeCloseTo(0.04, 6);
      await dragBy(m, [130, 0]);
      expect(m.map.getZoom()).toBeLessThan(12);
      expect(uniforms.u_fade).toBeCloseTo(0.04, 6);
      expect(m.layer!.stats().tilesDrawn).toBeGreaterThan(0);
    });

    it('keeps the zoom a look is gated by as a drag lets go', async () => {
      const uniforms = floatUniforms();
      const runtime = createLotRuntime();
      const m = await mountRamp(FOOT, { runtime });
      const lot = squareLot(AT, 40);
      runtime.simBuildings.setLotLooks(
        lotLooksOf([{ kind: LOT_LOOK.cleared, ring: lot, from: 0, to: 1000 }])
      );
      await vi.waitFor(async () => {
        await m.frame();
        expect(uniforms.u_focalW).toBeGreaterThan(0);
      });
      // lw_zoomAt, at the lot
      const gate = () => uniforms.u_zoom + Math.log2(uniforms.u_focalW / m.clipW(AT));
      let held = 0;
      await dragBy(m, [-90, 0], () => (held = gate()));
      expect(Math.abs(m.map.getZoom() - 15)).toBeGreaterThan(0.01);
      expect(gate()).toBeCloseTo(held, 3);
    });

    it('reads the map’s own zoom and distance with no ground', async () => {
      const uniforms = floatUniforms();
      const m = await mountRamp({ ...FOOT, zoom: 12.6 }, { flat: true });
      await dragBy(m, [-120, 0]);
      expect(Math.abs(m.map.getZoom() - 12.6)).toBeGreaterThan(0.01);
      expect(uniforms.u_fade).toBeCloseTo(m.map.getZoom() - 12, 6);
      expect(m.ground.view).toEqual({ nearerShare: 0, gateShift: 0 });
      // and asks for its tiles as if there were no terrain
      const covering = vi.spyOn(m.map, 'coveringTiles');
      await m.frame();
      expect(covering).toHaveBeenCalled();
      for (const [options] of covering.mock.calls)
        expect((options as { terrain?: unknown }).terrain).toBeUndefined();
    });
  });
});
