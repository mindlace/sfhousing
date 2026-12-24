// GPU tests of the bridge decks: the mesh layer on a 256×256 map with a hand-made ground, made
// buildings and decks, the worker's own core run in the page.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MapLibreOverlay } from '@deck.gl/maplibre';
import type { Deck as DeckGl, Layer } from '@deck.gl/core';
import type { Deck } from '$lib/data/decks-codec';
import type { GroundGrid } from '$lib/data/ground-codec';
import { WALL_NORMAL_Z } from '$lib/data/mesh-tile';
import { WALL_LIGHT } from '$lib/solids/wall-light';
import { OPEN_DAY } from '$lib/timelapse/time';
import { timelineLookups } from '../fixtures/timeline-lookups';
import { groundErrorM } from '../ground/depth';
import { createMapGround, type MapGroundOwner } from '../ground/map-ground';
import { heightLimitsLayer } from '../height/limits-layer';
import { tinyLimits, toLngLat } from '../height/test/fixtures';
import { createLotRuntime } from '../mesh/lot-control';
import { DRAW_DISTANCE_CENTRE_MULT, lightUniform, tokenRgb, type Vec3 } from '../mesh/look';
import { coreWorker, type Building } from '../mesh/test/core-worker';
import { loseContext, mountMeshMap, type MeshMap } from '../mesh/test/gpu-map';
import { groundBody } from '../mesh/test/ground-vertices';
import { B as BASE_DAY, building, item } from '../mesh/test/sim-cells';
import type { FromWorker } from '../mesh/types';
import { packTimedCell } from '../pack-timed';
import type { TokenName } from '../palette';
import { deckThrough, decksBody } from '../test/decks';
import { hillGrid, offset, square } from '../test/hill-grid';
import { packChanceTexture } from '../timelapse/lookups';
import { StageBarLayer } from '../timelapse/stage-bar-layer';
import type { CameraFrame, Theme } from '../types';
import { DeckBatch, type DeckFrame } from './batch';
import { buildDeckMesh } from './build';

type Rgb = [number, number, number];
type Place = [lng: number, lat: number];

const AT: Place = [-122.4179679, 37.7601348];
const LEVEL = hillGrid(() => 0, { at: AT });
const TOP: CameraFrame = { center: AT, zoom: 17, pitch: 0, bearing: 0 };
const SOUTH: CameraFrame = { ...TOP, zoom: 16.5, pitch: 60 };

const place = (eastM: number, northM: number) => offset(eastM, northM, AT);
const box = (eastM: number, northM: number, sideM: number) => square(eastM, northM, sideM, AT);
/** A deck running east through the place that far north of AT. */
const eastward = (
  o: { northM?: number; halfLongM?: number; topM?: number; halfM?: number } = {},
  more: Partial<Deck> = {}
) => {
  const { northM = 0, halfLongM = 60, ...sizes } = o;
  const ends: [number, number][] = [
    [-halfLongM, northM],
    [halfLongM, northM]
  ];
  return deckThrough(ends, { at: AT, ...sizes }, more);
};

const diff = (a: ArrayLike<number>, b: ArrayLike<number>) =>
  Math.max(...[0, 1, 2].map((i) => Math.abs(a[i] - b[i])));
const token = (name: TokenName, theme: Theme = 'light') =>
  tokenRgb(theme, name).map((v) => Math.round(v * 255)) as Rgb;

const UP: Vec3 = [0, 0, 1];
/** Outward, x east and y south, as the shader has them. */
const [SOUTHWARD, WESTWARD, DOWN]: Vec3[] = [
  [0, 1, 0],
  [-1, 0, 0],
  [0, 0, -1]
];
/** fill-extrusion's light on a token's colour; a wall as dark as any under about 100 m tall. */
function lit(name: TokenName, n: Vec3, { theme = 'light' as Theme, bearing = 0 } = {}): Rgb {
  const rgb = tokenRgb(theme, name);
  const { dir, intensity } = lightUniform(undefined, bearing);
  const luminance = rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
  const facing = Math.min(1, Math.max(0, -n[0] * dir[0] - n[1] * dir[1] + n[2] * dir[2]));
  const darkest = 1 - intensity;
  let light = darkest + (Math.max(1 - luminance + intensity, 1) - darkest) * facing;
  if (Math.abs(n[2]) < WALL_NORMAL_Z)
    light *= WALL_LIGHT.strongest + (WALL_LIGHT.weakest - WALL_LIGHT.strongest) * darkest;
  return rgb.map((v) => Math.round(255 * Math.min(1, (v + 0.03) * light))) as Rgb;
}

interface Scene {
  decks: Deck[];
  camera: CameraFrame;
  /** What the buildings and decks stand on; default level at 0. */
  grid?: GroundGrid;
  /** The ground as drawn; default none is. */
  terrain?: GroundGrid;
  buildings?: Building[];
  fog?: boolean;
  /** Before the layer is added. */
  before?: (ground: MapGroundOwner) => void;
  /** Keeps the worker's decks until `giveDecks`. */
  keepDecks?: boolean;
  onDecksFailed?: (message: string) => void;
}
type Mounted = MeshMap & { ground: MapGroundOwner; giveDecks(): Promise<void> };

let urls: string[] = [];
let open: (() => void)[] = [];
afterEach(() => {
  for (const close of open) close();
  for (const url of urls) URL.revokeObjectURL(url);
  open = [];
  urls = [];
  vi.restoreAllMocks();
});
function served(body: BlobPart): string {
  urls.push(URL.createObjectURL(new Blob([body])));
  return urls[urls.length - 1];
}

/** The scene on a map, its decks in. */
async function mount(o: Scene): Promise<Mounted> {
  const ground = createMapGround({ terrain: 't', ground: 'g' });
  o.before?.(ground);
  let decksIn = false;
  let deliverDecks: (() => void) | null = null;
  const makeWorker = coreWorker(o.buildings ?? []);
  const m = await mountMeshMap({
    fog: o.fog ?? false,
    camera: o.camera,
    terrain: o.terrain,
    runtime: createLotRuntime({ ground }),
    layerOptions: {
      meshArchiveUrl: 'mesh',
      ground,
      groundUrl: served(await groundBody(o.grid ?? LEVEL)),
      decksUrl: served(await decksBody(o.decks)),
      onDecks: () => (decksIn = true),
      onDecksFailed: o.onDecksFailed,
      createWorker: () => {
        const core = makeWorker();
        let tell: Worker['onmessage'] = null;
        const worker = {
          postMessage: core.postMessage.bind(core),
          terminate: () => core.terminate(),
          set onmessage(f: Worker['onmessage']) {
            tell = f;
          }
        } as unknown as Worker;
        core.onmessage = (e: MessageEvent<FromWorker>) => {
          const deliver = () => tell?.call(worker, e);
          if (e.data.type === 'decks' && o.keepDecks) deliverDecks = deliver;
          else deliver();
        };
        return worker;
      }
    }
  });
  open.push(() => m.destroy());
  const arrived = async () => {
    await expect.poll(() => decksIn).toBe(true);
    await m.settle();
  };
  if (!o.keepDecks) await arrived();
  else await m.settle();
  const giveDecks = async () => {
    await expect.poll(() => deliverDecks !== null).toBe(true);
    deliverDecks!();
    await arrived();
  };
  return Object.assign(m, { ground, giveDecks });
}

/** Loses the map's context, and gives it back; MapLibre warns that custom layers go with it. */
async function loseAndRestore(m: MeshMap): Promise<void> {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  await loseContext(m);
}

/** Pixels of a deck's top or near side. */
function deckPixels(m: MeshMap): number {
  const px = m.pixels();
  const [top, side] = [lit('deck', UP), lit('deck', SOUTHWARD)];
  let n = 0;
  for (let i = 0; i < px.length; i += 4) {
    const c = px.subarray(i, i + 3);
    if (diff(c, top) <= 2 || diff(c, side) <= 2) n++;
  }
  return n;
}

const expectNear = (got: Rgb, want: Rgb, note = '') =>
  expect(diff(got, want), `${note} ${got} for ${want}`).toBeLessThanOrEqual(2);

describe('bridge decks on the GPU', () => {
  it('draws a deck with the ground showing between its underside and the street', async () => {
    const m = await mount({ decks: [eastward()], camera: { ...SOUTH, pitch: 75 } });
    expect(m.layer!.stats().decks).toBe(1);
    expectNear(m.pixelAt(AT, 20), lit('deck', UP), 'top');
    // the near side: 1.5 m of slab, and under it the street
    expectNear(m.pixelAt(place(0, -8), 19.25), lit('deck', SOUTHWARD), 'side');
    for (const heightM of [17.5, 10, 0])
      expectNear(m.pixelAt(place(0, -8), heightM), token('land'), `${heightM} m`);
    expectNear(m.pixelAt(AT, 0), token('land'), 'the street under its middle');
  });

  it('hides a building under it, and is hidden by a taller one in front and by a hill', async () => {
    const low: Building = { key: 'low', ring: box(0, 0, 30), heightM: 10, groundM: 0 };
    const above = await mount({ decks: [eastward()], buildings: [low], camera: TOP });
    expectNear(above.pixelAt(AT, 20), lit('deck', UP), 'over the roof');
    expectNear(above.pixelAt(place(0, 12), 10), lit('existing', UP), 'the roof beside it');

    const tall: Building = { key: 'tall', ring: box(0, -30, 20), heightM: 60, groundM: 0 };
    const behind = await mount({ decks: [eastward()], buildings: [tall], camera: SOUTH });
    expectNear(behind.pixelAt(AT, 20), lit('existing', SOUTHWARD), 'behind the wall');
    expectNear(behind.pixelAt(place(40, 0), 20), lit('deck', UP), 'beside the wall');

    const overRidge = async (heightM: number) => {
      const ridge = hillGrid((_, n) => heightM * Math.max(0, 1 - Math.abs(n + 60) / 40), {
        at: AT
      });
      const camera = { ...SOUTH, zoom: 16, pitch: 70 };
      const m = await mount({ decks: [eastward()], grid: ridge, terrain: ridge, camera });
      expect(m.layer!.stats().decks).toBe(1);
      return deckPixels(m);
    };
    expect(await overRidge(0)).toBeGreaterThan(100);
    expect(await overRidge(70)).toBe(0);
  });

  it('lights top, side and underside as a building’s faces of the same direction', async () => {
    // from the south-west: the long side faces south, the end west
    const bearing = 40;
    const house: Building = { key: 'house', ring: box(0, 50, 20), heightM: 20, groundM: 0 };
    const m = await mount({
      decks: [eastward({ halfLongM: 25 })],
      buildings: [house],
      camera: { ...SOUTH, zoom: 17, bearing }
    });
    for (const [name, n, onDeck, onHouse] of [
      ['top', UP, [0, 0, 20], [0, 50, 20]],
      ['south', SOUTHWARD, [0, -8, 19.25], [0, 40, 17]],
      ['west', WESTWARD, [-25, 0, 19.25], [-10, 50, 15]]
    ] as [string, Vec3, Vec3, Vec3][]) {
      const at = ([e, north, z]: Vec3) => m.pixelAt(place(e, north), z);
      expectNear(at(onHouse), lit('existing', n, { bearing }), `the house’s ${name}`);
      expectNear(at(onDeck), lit('deck', n, { bearing }), `the deck’s ${name}`);
    }
    // seen from 9 m up, 90 m to the south
    const below = await mount({
      decks: [eastward({ halfM: 20 })],
      camera: { ...TOP, zoom: 18, pitch: 84 }
    });
    expectNear(below.pixelAt(AT, 18.5), lit('deck', DOWN), 'underside');
    expectNear(below.pixelAt(place(0, -20), 19.25), lit('deck', SOUTHWARD), 'side from below');
  });

  it('is drawn at zoom 11 and at 18, and past the buildings’ draw distance at pitch 70', async () => {
    const grid = hillGrid(() => 0, { at: AT, spanM: 10_000 });
    const m = await mount({
      decks: [
        eastward({ halfLongM: 2000, halfM: 120 }),
        eastward({ northM: 4000, halfLongM: 1000, halfM: 200, topM: 50 })
      ],
      grid,
      camera: { ...TOP, zoom: 11 },
      fog: true
    });
    expectNear(m.pixelAt(AT, 20), lit('deck', UP), 'zoom 11');
    m.map.jumpTo({ zoom: 18 });
    await m.settle();
    expectNear(m.pixelAt(AT, 20), lit('deck', UP), 'zoom 18');
    m.map.jumpTo({ zoom: 15, pitch: 70 });
    await m.settle();
    const far = place(0, 4000);
    expect(m.centreMultiple(far, 50)).toBeGreaterThan(DRAW_DISTANCE_CENTRE_MULT);
    expectNear(m.pixelAt(far, 50), lit('deck', UP), 'far off');
    expect(m.layer!.stats().decks).toBe(2);
  });

  it('shows a deck 5 m over ground drawn 9 m too high at zoom 12.2', async () => {
    const [grid, terrain] = [80, 89].map((heightM) =>
      hillGrid(() => heightM, { at: AT, spanM: 4000 })
    );
    const decks = [eastward({ halfLongM: 1000, halfM: 100, topM: 85 })];
    for (const pitch of [0, 60]) {
      const m = await mount({ decks, grid, terrain, camera: { ...TOP, zoom: 12.2, pitch } });
      const middle = () => m.pixelAt(AT, 85);
      expectNear(middle(), lit('deck', UP), `pitch ${pitch}`);
      // it is under the drawn ground, and what shows it is the ground's share
      Object.defineProperty(m.ground.view, 'nearerShare', { get: () => 0, set: () => {} });
      await m.frame();
      expectNear(middle(), token('land'), `pitch ${pitch}, not drawn nearer`);
    }
  });

  it('does not show a deck 40 m up through a building in front of it', async () => {
    const zoom = 14.5;
    expect(2 * groundErrorM(zoom)).toBeLessThan(40 - 1.5);
    // a wall 40 m long and 2 m deep, the deck's near edge 1 m behind it
    const ring = [
      [-20, -1],
      [-20, 1],
      [20, 1],
      [20, -1],
      [-20, -1]
    ].map(([e, n]) => place(e, n));
    const m = await mount({
      decks: [eastward({ northM: 6, halfM: 4, topM: 40 })],
      buildings: [{ key: 'wall', ring, heightM: 60, groundM: 0 }],
      camera: { ...SOUTH, zoom }
    });
    expect(m.ground.view.nearerShare).toBeGreaterThan(0);
    for (let heightM = 2; heightM < 60; heightM += 2)
      expectNear(
        m.pixelAt(place(0, -1), heightM),
        lit('existing', SOUTHWARD),
        `the wall at ${heightM} m`
      );
    expect(diff(m.pixelAt(place(45, 6), 40), token('land'))).toBeGreaterThan(8);
  });

  describe('at the ground', () => {
    const LOW: CameraFrame = { ...TOP, zoom: 18, pitch: 60 };
    /** A deck running north from AT, seen facing its end, the ground drawn where it is. */
    const northward = (topM: number, end: Deck['ends'][0], camera = LOW) =>
      mount({
        decks: [
          deckThrough(
            [
              [0, 0],
              [0, 60]
            ],
            { at: AT, topM },
            { ends: [end, 'square'] }
          )
        ],
        terrain: LEVEL,
        camera
      });
    /** How many rows of the canvas column through AT are the end face's. */
    function faceRows(m: MeshMap): number {
      const px = m.pixels();
      const w = Math.sqrt(px.length / 4);
      const x = Math.floor(m.screen(AT)[0]);
      const face = lit('deck', SOUTHWARD);
      let rows = 0;
      for (let y = 0; y < w; y++) {
        const k = 4 * (y * w + x);
        if (diff(px.subarray(k, k + 3), face) <= 2) rows++;
      }
      return rows;
    }
    /** The rows of a face from the ground up to a height, had the end been cut off there. */
    const rowsTo = (m: MeshMap, topM: number) => m.screen(AT, 0)[1] - m.screen(AT, topM)[1];

    it('runs a landed end into the street: no buried face over the ground before it', async () => {
      const m = await northward(0.2, 'landed');
      expect(m.ground.view.nearerShare).toBeGreaterThan(0);
      expectNear(m.pixelAt(place(0, 1), 0.2), lit('deck', UP), 'its top');
      for (const southM of [0.4, 0.8, 1.2, 1.6, 2])
        expectNear(m.pixelAt(place(0, -southM)), token('land'), `${southM} m before it`);
      expect(faceRows(m)).toBeLessThanOrEqual(Math.ceil(rowsTo(m, 0.2)));
      // nor along its side
      const side = await mount({
        decks: [eastward({ topM: 0.2 })],
        terrain: LEVEL,
        camera: LOW
      });
      expectNear(side.pixelAt(AT, 0.2), lit('deck', UP), 'the middle');
      for (const southM of [0.4, 0.8, 1.2, 1.6, 2])
        expectNear(side.pixelAt(place(0, -8 - southM)), token('land'), `${southM} m beside it`);
    });

    it('stops a solid end’s face at the ground', async () => {
      const m = await northward(6, 'solid');
      for (const heightM of [0.5, 3, 5.5])
        expectNear(m.pixelAt(AT, heightM), lit('deck', SOUTHWARD), `${heightM} m up`);
      for (const southM of [0.4, 0.8, 1.2, 1.6, 2, 3])
        expectNear(m.pixelAt(place(0, -southM)), token('land'), `${southM} m before it`);
      expect(Math.abs(faceRows(m) - rowsTo(m, 6))).toBeLessThanOrEqual(1);
    });

    it('shows the whole top of a deck lying a little under the ground, and none of its sides', async () => {
      const m = await northward(-0.2, 'landed');
      for (const [zoom, bearing] of [
        [15.5, 0],
        [17, 0],
        [17, 35],
        [18, 0]
      ]) {
        m.map.jumpTo({ zoom, bearing });
        await m.settle();
        const note = `zoom ${zoom}, bearing ${bearing}`;
        for (const eastM of [-6, -3, 0, 3, 6])
          for (const northM of [2, 5, 10, 15])
            expectNear(
              m.pixelAt(place(eastM, northM), -0.2),
              lit('deck', UP, { bearing }),
              `${note}: ${eastM}, ${northM}`
            );
        expect(diff(m.pixelAt(place(0, -1.5)), token('land')), note).toBeLessThanOrEqual(2);
      }
    });
  });

  it('draws nothing while the ground is held back or flat', async () => {
    const m = await mount({
      decks: [eastward()],
      camera: SOUTH,
      before: (ground) => ground.hold()
    });
    expect(m.ground.state).toBe('loading');
    expect(m.layer!.stats().decks).toBe(0);
    expect(deckPixels(m)).toBe(0);
    m.ground.release();
    await m.settle();
    expect(m.layer!.stats().decks).toBe(1);
    expectNear(m.pixelAt(AT, 20), lit('deck', UP));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    m.ground.fail('no terrain');
    await m.settle();
    expect(warn).toHaveBeenCalledOnce();
    expect(m.layer!.stats().decks).toBe(0);
    expect(deckPixels(m)).toBe(0);
  });

  it('comes back after a lost context', async () => {
    const m = await mount({ decks: [eastward()], camera: SOUTH });
    const before = m.pixels();
    const { gpuBytes } = m.layer!.stats();
    expectNear(m.pixelAt(AT, 20), lit('deck', UP));
    await loseAndRestore(m);
    expect(m.pixels()).toEqual(before);
    expect(m.layer!.stats().gpuBytes).toBe(gpuBytes);
  });

  it('does not take a context lost while the decks are made for a broken program', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const onDecksFailed = vi.fn();
    const m = await mount({ decks: [eastward()], camera: SOUTH, keepDecks: true, onDecksFailed });
    const gl = m.map.getCanvas().getContext('webgl2')!;
    const context = gl.getExtension('WEBGL_lose_context')!;
    const lost = new Promise<void>((r) => m.map.once('webglcontextlost', () => r()));
    const restored = new Promise<void>((r) => m.map.once('webglcontextrestored', () => r()));
    // the next shader made is the decks' own
    const createShader = gl.createShader.bind(gl);
    const spy = vi.spyOn(gl, 'createShader').mockImplementationOnce((type) => {
      context.loseContext();
      return createShader(type);
    });
    const given = m.giveDecks();
    await lost;
    expect(spy).toHaveBeenCalled();
    // Chromium restores a lost context only once the loss has run its course: a frame later.
    await new Promise<void>((r) => requestAnimationFrame(() => r()));
    context.restoreContext();
    await restored;
    await given;
    await m.settle();
    expect(onDecksFailed).not.toHaveBeenCalled();
    expect(m.layer!.stats().decks).toBe(1);
    expectNear(m.pixelAt(AT, 20), lit('deck', UP));
  });

  it('takes the dark token on a theme change', async () => {
    const m = await mount({ decks: [eastward()], camera: SOUTH });
    m.layer!.setTheme('dark');
    await m.frame();
    expectNear(m.pixelAt(AT, 20), lit('deck', UP, { theme: 'dark' }));
    // and keeps it when it is made again
    await loseAndRestore(m);
    expectNear(m.pixelAt(AT, 20), lit('deck', UP, { theme: 'dark' }));
  });

  it('leaves a stage bar, a limit and a simulated building drawn after it as they were', async () => {
    const at = toLngLat(11.43, 70.96);
    const camera: CameraFrame = { center: at, zoom: 16.5, pitch: 60, bearing: 0 };
    const near = (eastM: number, northM: number) => offset(eastM, northM, at);
    const m = await mount({
      decks: [
        deckThrough(
          [
            [-60, -75],
            [60, -75]
          ],
          { at }
        )
      ],
      grid: hillGrid(() => 0, { at }),
      // behind the simulated one, which must still win the depth test
      buildings: [{ key: 'behind', ring: square(-50, 45, 24, at), heightM: 40, groundM: 0 }],
      camera,
      keepDecks: true
    });
    const sim = m.runtime.simBuildings;
    const clock = { day: BASE_DAY + 100, theme: 'light' as const, pulse: null };
    sim.setClock(clock);
    const days = { filed: 0, entitled: 1, permitIssued: 2, construction: 3, complete: 4 };
    const entered = Object.fromEntries(
      Object.entries(days).map(([stage, day]) => [stage, BASE_DAY + day])
    );
    sim.setTimelineCell(
      packTimedCell('new', [
        item('new', 'discretionary', entered, { kind: 'complete', day: BASE_DAY + 4 }, [
          building('midrise', 5, square(-50, 20, 20, at))
        ])
      ]),
      null
    );
    const errors: unknown[] = [];
    const overlay = new MapLibreOverlay({
      interleaved: true,
      layers: [
        heightLimitsLayer({
          ...tinyLimits(),
          mode: { kind: 'plain' },
          theme: 'light',
          ground: m.ground
        }),
        new StageBarLayer({
          data: [
            {
              projectId: 'bar',
              parcelId: 'bar',
              units: 10,
              pathway: 2,
              anchor: [...near(50, 40), 20],
              from: BASE_DAY,
              to: OPEN_DAY,
              barEnd: OPEN_DAY,
              endDay: OPEN_DAY,
              endKind: 0,
              completeDay: OPEN_DAY,
              segCount: 2,
              segEntry: [BASE_DAY, OPEN_DAY],
              segTypicalDays: [200, 200],
              segRow: [0, 1],
              minZoom: 15,
              policy: false
            }
          ],
          chance: packChanceTexture(timelineLookups.chance),
          clock,
          view: m.ground.view
        })
      ],
      deviceProps: { onError: (e: Error) => void errors.push(e) },
      onError: (e: Error) => void errors.push(e)
    });
    m.map.addControl(overlay);
    open.unshift(() => m.map.removeControl(overlay));
    /** The live layers' drawn models, and whether each program is linked. */
    const linked = () => {
      const { layerManager } = (
        overlay as unknown as {
          _deck: DeckGl & { layerManager: { getLayers(): Layer[] } | null };
        }
      )._deck;
      const drawn = (layerManager?.getLayers() ?? []).filter((l) => !l.isComposite);
      const ready = (l: Layer) =>
        l.state != null &&
        l.getModels().length > 0 &&
        l
          .getModels()
          .every(({ pipeline }) => (pipeline as { linkStatus?: string }).linkStatus !== 'pending');
      return (
        drawn.some(({ id }) => id === 'timeline-bars') && drawn.length > 1 && drawn.every(ready)
      );
    };
    for (let i = 0; i < 600 && !(linked() && sim.pending === 0); i++) await m.frame();
    expect(linked()).toBe(true);
    expect(sim.pending).toBe(0);
    await m.settle();

    const bare = m.pixels();
    const w = Math.sqrt(bare.length / 4);
    /** The share of drawn pixels in a square of the canvas round a point. */
    const drawnRound = (at: Place, heightM: number, halfPx: number) => {
      const [x, y] = m.screen(at, heightM).map((v) => Math.floor(v) - halfPx);
      let drawn = 0;
      for (let j = 0; j < 2 * halfPx; j++)
        for (let i = 0; i < 2 * halfPx; i++) {
          const k = 4 * ((w - 1 - y - j) * w + x + i);
          if (diff(bare.subarray(k, k + 3), token('land')) > 2) drawn++;
        }
      return drawn / (4 * halfPx * halfPx);
    };
    expect(drawnRound(near(50, 40), 24, 8), 'the bar').toBeGreaterThan(0.1);
    expect(drawnRound(near(-50, 20), 16, 4), 'the building').toBe(1);
    expect(drawnRound(at, 0, 4), 'the limit').toBeGreaterThan(0.5);

    await m.giveDecks();
    expectNear(m.pixelAt(near(0, -75), 20), lit('deck', UP), 'the deck');
    const withDeck = m.pixels();
    // the deck's own rows, from its far edge's top to its near side's foot
    const [from, to] = [m.screen(near(0, -67), 20)[1], m.screen(near(0, -83), 18.5)[1]];
    const changed = new Set<number>();
    for (let i = 0; i < bare.length; i += 4)
      if (diff(bare.subarray(i, i + 3), withDeck.subarray(i, i + 3)) > 0)
        changed.add(w - 1 - Math.floor(i / 4 / w));
    expect(changed.size).toBeGreaterThan(5);
    expect(Math.min(...changed)).toBeGreaterThanOrEqual(Math.floor(from));
    expect(Math.max(...changed)).toBeLessThanOrEqual(Math.ceil(to));
    expect(errors).toEqual([]);
  });

  it('draws all decks but those of the replaced structures, and says how many', () => {
    const canvas = document.createElement('canvas');
    [canvas.width, canvas.height] = [30, 10];
    const gl = canvas.getContext('webgl2')!;
    // three decks side by side, 100 m long and 60 m apart
    const mesh = buildDeckMesh(
      ['a', null, 'c'].map((structure, i) =>
        deckThrough(
          [
            [60 * i, -50],
            [60 * i, 50]
          ],
          { halfM: 20 },
          { structure }
        )
      ),
      hillGrid(() => 0)
    );
    const batch = new DeckBatch(gl, mesh, 'light');
    expect(gl.getError()).toBe(gl.NO_ERROR);
    expect(batch.gpuBytes).toBe(mesh.vertices.byteLength + mesh.body.byteLength);
    // from above, each deck in the middle of its third of the canvas
    const view = new DataView(mesh.vertices);
    const [u, v, unitsPerM] = [0, 4, 32].map((at) => view.getFloat32(at, true));
    const [perU, perV] = [2 / (180 * unitsPerM), 2 / (60 * unitsPerM)];
    const matrix = Float32Array.from([
      ...[perU, 0, 0, 0],
      ...[0, -perV, 0, 0],
      ...[0, 0, -0.01, 0],
      ...[-perU * u - 2 / 3, perV * (v - 50 * unitsPerM), 0, 1]
    ]);
    const frame: DeckFrame = {
      matrix,
      light: lightUniform(undefined, 0),
      nudge: 0,
      nudgeGoneM: 1,
      paint: new Float32Array(84)
    };
    const shown = (replaced: string[]) => {
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      const count = batch.draw(frame, new Set(replaced));
      const alpha = [5, 15, 25].map((x) => {
        const px = new Uint8Array(4);
        gl.readPixels(x, 5, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
        return px[3];
      });
      return [count, ...alpha];
    };
    expect(shown([])).toEqual([3, 255, 255, 255]);
    expect(shown(['a'])).toEqual([2, 0, 255, 255]);
    expect(shown(['c', 'z'])).toEqual([2, 255, 255, 0]);
    expect(shown(['a', 'c'])).toEqual([1, 0, 255, 0]);
    batch.free();
    expect(gl.getError()).toBe(gl.NO_ERROR);
    gl.getExtension('WEBGL_lose_context')!.loseContext();
  });
});
