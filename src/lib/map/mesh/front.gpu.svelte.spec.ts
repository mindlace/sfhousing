// GPU tests of the front parts (docs/dev/mesh-lots.md "House fronts"): one hand-made house
// (test/front-tile.ts), its body and its carved front standing through the worker's own core.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FRONT_KIND } from '$lib/data/front-faces';
import { createMapGround } from '../ground/map-ground';
import { TOKENS } from '../palette';
import { decksBody, deckThrough } from '../test/decks';
import { hillGrid } from '../test/hill-grid';
import type { CameraFrame, Theme } from '../types';
import { FRONT_COLORS } from './front-shader';
import { createLotRuntime } from './lot-control';
import { DRAW_DISTANCE_CENTRE_MULT, FOG_BAND, meshLook, type Vec3 } from './look';
import { coreWorkerOver } from './test/core-worker';
import {
  BAY_OUT_M,
  HOUSE,
  HOUSE_AT,
  HOUSE_TOP_M,
  HOUSE_WIDTH_M,
  STAIR_OUT_M,
  UPPER_M,
  housePlace,
  houseTile,
  type HouseOptions
} from './test/front-tile';
import { loseContext, MAP_PX, mountMeshMap, type MeshMap } from './test/gpu-map';
import { groundBody } from './test/ground-vertices';
import { litCorner } from './test/lighting';
import type { TileRef } from './types';

type Rgb = [number, number, number];

/** Looking north at the front from over the street. */
const STREET: CameraFrame = { center: HOUSE_AT, zoom: 17.5, pitch: 60, bearing: 0 };
const THEMES: Theme[] = ['light', 'dark'];

/** Places on the front as [along, out, up], metres: the main wall stands 0.75 behind the line. */
type Spot = [along: number, out: number, up: number];
/** The wall's one window on the first upper floor, its lower pane. */
const GLASS: Spot = [1.7, -0.75, UPPER_M + 1.2];
/** The wall beside it. */
const WALL: Spot = [0.45, -0.75, UPPER_M + 1.2];
const BAY: Spot = [4.5, BAY_OUT_M, UPPER_M + 0.45];

const land = (theme: Theme = 'light'): Rgb =>
  [1, 3, 5].map((i) => parseInt(TOKENS[theme].land.slice(i, i + 2), 16)) as Rgb;
const diff = (a: Rgb, b: Rgb) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));
const mean = (c: Rgb) => (c[0] + c[1] + c[2]) / 3;
const times = (a: Vec3, b: Vec3) => a.map((v, i) => v * b[i]) as Vec3;
/** A colour as drawn on a wall that faces south, at the full wall gradient, or on level ground. */
const lit = (color: Vec3, normal: Vec3 = [0, 1, 0]) =>
  litCorner(color, normal, 1, 0).map((v) => Math.round(v * 255)) as Rgb;

let open: MeshMap[] = [];
let urls: string[] = [];
afterEach(() => {
  for (const m of open) m.destroy();
  for (const url of urls) URL.revokeObjectURL(url);
  [open, urls] = [[], []];
  vi.restoreAllMocks();
});

function served(body: BlobPart): string {
  const url = URL.createObjectURL(new Blob([body]));
  urls.push(url);
  return url;
}

type MountOptions = Partial<Omit<Parameters<typeof mountMeshMap>[0], 'layerOptions'>>;

/** The house alone on the map, and the tiles asked for. */
async function mount(
  house: HouseOptions = {},
  { camera = STREET, ...o }: MountOptions = {},
  groundUrl: string | null = null,
  decksUrl: string | null = null
): Promise<MeshMap & { asked: TileRef[] }> {
  const asked: TileRef[] = [];
  const holdsHouse = ({ z, x, y }: TileRef) => {
    const n = 2 ** z;
    const lat = (HOUSE_AT[1] * Math.PI) / 180;
    const across = ((HOUSE_AT[0] + 180) / 360) * n;
    const down = (0.5 - Math.asinh(Math.tan(lat)) / (2 * Math.PI)) * n;
    return Math.floor(across) === x && Math.floor(down) === y;
  };
  const ground = createMapGround(groundUrl ? { terrain: 't', ground: 'g' } : null);
  const m = await mountMeshMap({
    fog: false,
    camera,
    runtime: createLotRuntime({ ground }),
    ...o,
    layerOptions: {
      meshArchiveUrl: 'mesh',
      ground,
      groundUrl,
      decksUrl,
      createWorker: coreWorkerOver({
        async getZxy(z, x, y) {
          const t = { z, x, y };
          asked.push(t);
          return z >= 14 && holdsHouse(t) ? { data: houseTile(t, house).buffer } : undefined;
        }
      })
    }
  });
  open.push(m);
  await m.settle();
  return Object.assign(m, { asked });
}

const pixel = (m: MeshMap, [along, out, up]: Spot) => m.pixelAt(housePlace(along, out), up);
const pickAt = (m: MeshMap, [along, out, up]: Spot) =>
  m.layer!.pick(...m.screen(housePlace(along, out), up), null);

/**
 * The names of the programs the next frame draws with, in order, by an attribute only they read.
 */
async function drawnBy(m: MeshMap): Promise<string[]> {
  const gl = m.map.getCanvas().getContext('webgl2')!;
  const names: string[] = [];
  const draw = gl.drawElements.bind(gl);
  const spy = vi.spyOn(gl, 'drawElements').mockImplementation((...args) => {
    const program = gl.getParameter(gl.CURRENT_PROGRAM) as WebGLProgram;
    if (gl.getUniformLocation(program, 'u_clearedLots')) {
      const reads = (name: string) => gl.getAttribLocation(program, name) >= 0;
      names.push(reads('a_wallSpan') ? 'front' : reads('a_normal') ? 'smooth' : 'ordinary');
    }
    draw(...args);
  });
  await m.frame();
  spy.mockRestore();
  return names;
}

describe('house fronts on the GPU', () => {
  it.each(THEMES)(
    'draws glass where the wall has a window and wall between, in the %s theme',
    async (theme) => {
      const m = await mount({}, { theme });
      const { existing } = meshLook(theme);
      const [wall, glass] = [lit(existing), lit(times(existing, FRONT_COLORS[theme].glass))];
      expect(diff(pixel(m, WALL), wall), `${pixel(m, WALL)} for ${wall}`).toBeLessThanOrEqual(2);
      // the detail is a little faded at this height and distance
      const share = (mean(wall) - mean(pixel(m, GLASS))) / (mean(wall) - mean(glass));
      expect(share, `${pixel(m, GLASS)} for ${glass}`).toBeGreaterThan(0.75);
      expect(share).toBeLessThan(1.05);
    }
  );

  it('draws window frames a little brighter than the wall, more so in the dark theme', async () => {
    const over: Partial<Record<Theme, number>> = {};
    for (const theme of THEMES) {
      // near enough for a frame to fill a pixel
      const m = await mount({}, { theme, camera: { ...STREET, zoom: 20 } });
      const wall = mean(pixel(m, WALL));
      // from the wall to the glass, across the frame's upright
      const steps = Array.from({ length: 50 }, (_, k) => WALL[0] + (k / 50) * (GLASS[0] - WALL[0]));
      const row = steps.map((along) => mean(pixel(m, [along, WALL[1], WALL[2]])));
      over[theme] = Math.max(...row) / wall - 1;
    }
    expect(over.light).toBeGreaterThan(0.03);
    expect(over.light).toBeLessThan(0.1);
    // seen from zoom 18, where a frame is half a pixel wide, and yet no light of its own
    expect(over.dark).toBeGreaterThan(0.25);
    expect(over.dark).toBeLessThan(0.5);
  });

  it('keeps its windows on a wall turned 35 degrees from the view', async () => {
    const m = await mount({}, { camera: { ...STREET, bearing: -35 } });
    const plain = await mount({ plain: true }, { camera: { ...STREET, bearing: -35 } });
    const [wall, drawn] = [pixel(plain, GLASS), pixel(m, GLASS)];
    const glass = mean(wall) * mean(FRONT_COLORS.light.glass as Rgb);
    expect((mean(wall) - mean(drawn)) / (mean(wall) - glass), `${drawn}`).toBeGreaterThan(0.6);
  });

  it('draws no detail at zoom 15.5', async () => {
    const pictures = async (zoom: number) => {
      const camera = { ...STREET, zoom };
      const [drawn, plain] = [
        await mount({}, { camera }),
        await mount({ plain: true }, { camera })
      ];
      return [drawn.pixels(), plain.pixels()];
    };
    const [drawn, plain] = await pictures(15.5);
    expect(drawn).toEqual(plain);
    const [near, nearPlain] = await pictures(17.5);
    expect(near).not.toEqual(nearPlain);
  });

  it('fades its detail by page pixels, not device pixels', async () => {
    const pictures = async (zoom: number) => {
      const shots: Uint8Array[] = [];
      for (const plain of [false, true]) {
        const m = await mount({ plain }, { camera: { ...STREET, zoom } });
        m.map.setPixelRatio(2);
        await m.settle();
        expect(m.pixels()).toHaveLength((2 * MAP_PX) ** 2 * 4);
        shots.push(m.pixels());
      }
      return shots;
    };
    // 0.67 m to a page pixel, 0.33 to a device one
    const [far, farPlain] = await pictures(16.5);
    expect(far).toEqual(farPlain);
    const [near, nearPlain] = await pictures(17.5);
    expect(near).not.toEqual(nearPlain);
  });

  it('tints the wall and its detail with the lot', async () => {
    const m = await mount();
    m.runtime.control.sim.set(HOUSE, { tint: 'highlight' });
    await m.settle();
    const { palette } = meshLook('light');
    const tint: Vec3 = [palette[3], palette[4], palette[5]];
    expect(diff(pixel(m, WALL), lit(tint))).toBeLessThanOrEqual(2);
    const glass = lit(times(tint, FRONT_COLORS.light.glass));
    const wall = lit(tint);
    const drawn = pixel(m, GLASS);
    drawn.forEach((v, i) => {
      expect((wall[i] - v) / (wall[i] - glass[i]), `${drawn} for ${glass}`).toBeGreaterThan(0.75);
    });
  });

  it("draws a face's tone as a lightness of the lot's colour", async () => {
    const m = await mount({ face: { tone: -20 } });
    const { existing } = meshLook('light');
    const [darker, plain] = [lit(times(existing, [0.8, 0.8, 0.8])), lit(existing)];
    const share = (mean(plain) - mean(pixel(m, WALL))) / (mean(plain) - mean(darker));
    expect(share).toBeGreaterThan(0.75);
    expect(share).toBeLessThan(1.05);
  });

  it('draws no window over a raked top', async () => {
    // the wall's top falls 6 m to its west end and 0 to its east: its one window has no room
    const m = await mount({ face: { rakeLeftCm: 600 } });
    const [glass, wall] = [pixel(m, GLASS), lit(meshLook('light').existing)];
    expect(diff(glass, wall)).toBeLessThanOrEqual(2);
  });

  it('hides and clips a front with its lot', async () => {
    const m = await mount();
    const { sim } = m.runtime.control;
    const standing = pixel(m, GLASS);
    const high: Spot = [0.45, -0.75, 8];
    expect(diff(pixel(m, high), lit(meshLook('light').existing))).toBeLessThanOrEqual(2);
    sim.set(HOUSE, { clipM: 6 });
    await m.settle();
    // over the clipped wall the body's level roof shows, and the wall's windows stay where they
    // were
    expect(diff(pixel(m, high), lit(meshLook('light').existing, [0, 0, 1]))).toBeLessThanOrEqual(2);
    expect(pixel(m, GLASS)).toEqual(standing);
    sim.set(HOUSE, { view: 'hidden' });
    await m.settle();
    for (const spot of [GLASS, WALL, BAY]) expect(diff(pixel(m, spot), land())).toBe(0);
    expect(pickAt(m, BAY)).toBeNull();
  });

  it('thins out in the fog band, and is gone past it', async () => {
    const from = (metresSouth: number): CameraFrame => ({
      center: housePlace(HOUSE_WIDTH_M / 2, metresSouth),
      zoom: 17,
      pitch: 80,
      bearing: 0
    });
    /** The canvas pixels the house changes. */
    const drawn = async (camera: CameraFrame, fog: boolean) => {
      const m = await mount({}, { camera, fog });
      const px = m.pixels();
      m.runtime.control.sim.set(HOUSE, { view: 'hidden' });
      await m.settle();
      const none = m.pixels();
      let count = 0;
      for (let i = 0; i < px.length; i += 4)
        if ([0, 1, 2].some((c) => px[i + c] !== none[i + c])) count++;
      return { count, at: m.centreMultiple(HOUSE_AT, HOUSE_TOP_M) };
    };
    const inBand = await drawn(from(560), true);
    expect(inBand.at).toBeGreaterThan(DRAW_DISTANCE_CENTRE_MULT * (1 - FOG_BAND));
    expect(inBand.at).toBeLessThan(DRAW_DISTANCE_CENTRE_MULT);
    const clear = await drawn(from(560), false);
    expect(inBand.count).toBeGreaterThan(0);
    expect(inBand.count).toBeLessThan(clear.count);
    const past = await drawn(from(800), true);
    expect(past.at).toBeGreaterThan(DRAW_DISTANCE_CENTRE_MULT);
    expect(past.count).toBe(0);
  });

  it('leaves nothing on or over the pavement when the lot is cleared, and picks nothing there', async () => {
    // looking east along the front: what stands out over the pavement is seen against the street
    const m = await mount({}, { camera: { ...STREET, bearing: 90 } });
    const out: Spot[] = [
      ...[4, 6, 8].map((up): Spot => [4.6, BAY_OUT_M - 0.05, up]),
      [0.8, STAIR_OUT_M - 0.4, 0.15]
    ];
    for (const spot of out) expect(diff(pixel(m, spot), land()), `${spot}`).toBeGreaterThan(20);
    const { sim } = m.runtime.control;
    sim.set(HOUSE, { view: 'hidden' });
    await m.settle();
    const none = m.pixels();
    sim.set(HOUSE, { view: 'cleared' });
    await m.settle();
    for (const spot of out.slice(0, 3)) {
      expect(diff(pixel(m, spot), land()), `${spot}`).toBe(0);
      expect(pickAt(m, spot), `${spot}`).toBeNull();
    }
    // the pavement: under the stair, under the bay, and past them
    const pavement: Spot[] = [
      [1.45, STAIR_OUT_M / 2, 0],
      [5.3, BAY_OUT_M / 2, 0]
    ];
    for (let along = 0.2; along < HOUSE_WIDTH_M; along += 0.5)
      pavement.push([along, STAIR_OUT_M + 0.4, 0]);
    for (const spot of pavement) {
      expect(diff(pixel(m, spot), land()), `${spot}`).toBe(0);
      expect(pickAt(m, spot), `${spot}`).toBeNull();
    }
    // what is drawn is the body's pad, all of it behind the front line
    const w = MAP_PX;
    const cleared = m.pixels();
    const corners = [
      [0, -12],
      [HOUSE_WIDTH_M, -12],
      [HOUSE_WIDTH_M, 0],
      [0, 0]
    ].map(([along, back]) => m.screen(housePlace(along, back)));
    const [xs, ys] = [corners.map(([x]) => x), corners.map(([, y]) => y)];
    let pad = 0;
    for (let i = 0; i < cleared.length; i += 4) {
      if ([0, 1, 2].every((c) => cleared[i + c] === none[i + c])) continue;
      pad++;
      const [x, y] = [((i / 4) % w) + 0.5, w - 0.5 - Math.floor(i / 4 / w)];
      expect(x).toBeGreaterThan(Math.min(...xs) - 1);
      expect(x).toBeLessThan(Math.max(...xs) + 1);
      expect(y).toBeGreaterThan(Math.min(...ys) - 1);
      expect(y).toBeLessThan(Math.max(...ys) + 1);
      expect(m.layer!.pick(x, y, null)).toBeNull();
    }
    expect(pad).toBeGreaterThan(0);
  });

  it('picks the lot from its bay', async () => {
    const m = await mount();
    expect(pickAt(m, BAY)).toEqual({
      kind: 'lot',
      key: HOUSE,
      parcelId: HOUSE,
      heightM: HOUSE_TOP_M,
      hs: null
    });
  });

  it('draws nothing below the map when the ground is off', async () => {
    const m = await mount({ pavementM: -2 });
    // the stair ends over the pavement, 2 m under the base
    for (const up of [-1.8, -1.2, -0.6]) {
      const spot: Spot = [1.45, STAIR_OUT_M, up];
      expect(diff(pixel(m, spot), land()), `${up}`).toBe(0);
      expect(pickAt(m, spot), `${up}`).toBeNull();
    }
    expect(diff(pixel(m, WALL), lit(meshLook('light').existing))).toBeLessThanOrEqual(2);
  });

  it('stands on the ground, its walls running on under it', async () => {
    const m = await mount(
      { groundM: 42, groundMinM: 40, pavementM: -2 },
      { camera: { ...STREET, zoom: 17 } },
      served(await groundBody(hillGrid(() => 40, { at: HOUSE_AT })))
    );
    const at = ([along, out, up]: Spot): Spot => [along, out, 42 + up];
    expect(diff(pixel(m, at(WALL)), lit(meshLook('light').existing))).toBeLessThanOrEqual(4);
    expect(mean(pixel(m, at(WALL))) - mean(pixel(m, at(GLASS)))).toBeGreaterThan(15);
    // looking east past the stair: its side runs 10 m under the lowest ground and no farther
    m.map.jumpTo({ bearing: 90 });
    await m.settle();
    for (const [up, drawn] of [
      [-1, true],
      [-6, true],
      [-11, true],
      [-13, false]
    ] as const) {
      const spot = at([0.8, 0, up]);
      expect(diff(pixel(m, spot), land()) > 20, `${up}`).toBe(drawn);
      expect(pickAt(m, spot)?.kind, `${up}`).toBe(drawn ? 'lot' : undefined);
    }
    m.map.jumpTo({ bearing: 0 });
    // cleared, the front is as gone as a hidden lot's; only the body's pad is a sheet
    const { sim } = m.runtime.control;
    const outside: Spot[] = [
      ...[2, 5, 8].map((up) => at([4.6, BAY_OUT_M, up])),
      ...[0.8, 1.45, 5.3].map((along): Spot => [along, 0.15, 40])
    ];
    sim.set(HOUSE, { view: 'hidden' });
    await m.settle();
    const none = outside.map((spot) => pixel(m, spot));
    sim.set(HOUSE, { view: 'cleared' });
    await m.settle();
    expect(outside.map((spot) => pixel(m, spot))).toEqual(none);
    expect((await drawnBy(m)).filter((name) => name === 'front')).toHaveLength(1);
  });

  it('hides behind a bridge deck over its street and shows over a low one, also once the context is back', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const over = async (topM: number) => {
      const deck = deckThrough(
        [
          [-60, -14],
          [60, -14]
        ],
        { at: HOUSE_AT, topM, halfM: 4 }
      );
      return mount(
        {},
        {},
        served(await groundBody(hillGrid(() => 0, { at: HOUSE_AT }))),
        served(await decksBody([deck]))
      );
    };
    const wall = lit(meshLook('light').existing);
    const [low, high] = [await over(4), await over(12)];
    const expectBoth = (when: string) => {
      expect(diff(pixel(low, WALL), wall), when).toBeLessThanOrEqual(4);
      expect(pickAt(low, WALL), when).toMatchObject({ kind: 'lot', key: HOUSE });
      expect(pickAt(low, [WALL[0], 14, 4]), when).toEqual({ kind: 'deck' });
      expect(diff(pixel(high, WALL), wall), when).toBeGreaterThan(20);
      expect(pickAt(high, WALL), when).toEqual({ kind: 'deck' });
    };
    expectBoth('at first');
    for (const m of [low, high]) await loseContext(m);
    expectBoth('with the context back');
  });

  it('draws fronts after the other parts, and counts them', async () => {
    const m = await mount();
    expect(await drawnBy(m)).toEqual(['ordinary', 'front']);
    // the body's four walls and roof, and two triangles for each of the front's quads
    const { triangles, frontTriangles, gpuBytes } = m.layer!.stats();
    expect(triangles - frontTriangles).toBe(10);
    expect(frontTriangles).toBeGreaterThan(40);
    const gl = m.map.getCanvas().getContext('webgl2')!;
    const freed = vi.spyOn(gl, 'deleteBuffer');
    m.layer!.reload();
    // two buffers of the body, four of the front
    expect(freed).toHaveBeenCalledTimes(6);
    // 12 bytes a vertex, 4 of normal, 16 of wall; two bytes an index
    const vertices = frontTriangles * 2;
    const own = vertices * (12 + 4 + 16) + frontTriangles * 3 * 2;
    expect(gpuBytes - m.layer!.stats().gpuBytes).toBeGreaterThanOrEqual(own);
  });

  it('draws zoom 14 tiles with fronts off', async () => {
    const m = await mount();
    m.asked.length = 0;
    m.layer!.setFronts(false);
    await m.settle();
    expect(m.asked.length).toBeGreaterThan(0);
    expect(Math.max(...m.asked.map((t) => t.z))).toBe(14);
    expect(await drawnBy(m)).toEqual(['ordinary']);
    expect(m.layer!.stats()).toMatchObject({ frontTriangles: 0, triangles: 10 });
    // the box the house was carved from: its wall on the front line
    expect(pickAt(m, [1.7, 0, UPPER_M + 1.2])).toMatchObject({ key: HOUSE });
    m.layer!.setFronts(true);
    await m.settle();
    expect(await drawnBy(m)).toEqual(['ordinary', 'front']);
  });

  it('draws every kind of face, and nothing for a kind with no detail', async () => {
    const plain = await mount({ plain: true });
    const flat = plain.pixels();
    for (const [name, kind] of Object.entries(FRONT_KIND)) {
      const m = await mount({ face: { kind, columns: 2, windowCm: 100, flags: 0 } });
      if (kind === FRONT_KIND.plain) expect(m.pixels(), name).toEqual(flat);
      else expect(m.pixels(), name).not.toEqual(flat);
      m.destroy();
      open.pop();
    }
  });
});
