// GPU tests of the road painted on a deck, beside the same road drawn on the ground by the style's
// own layers.
import type { GeoJSONSource, LayerSpecification } from 'maplibre-gl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DECK_PAINTS, type Deck, type DeckPaint } from '$lib/data/decks-codec';
import { metersPerPixel } from '../height/labels';
import { MESH_LAYER_ID } from '../mesh/layer';
import { lightUniform, tokenRgb } from '../mesh/look';
import { MODEL_REF_TILE, refPlace } from '../mesh/model-frame';
import type { Building } from '../mesh/test/core-worker';
import { loseContext, type MeshMap } from '../mesh/test/gpu-map';
import { MAPLIBRE_EXTENT } from '../mesh/types';
import { baseLayers } from '../style';
import { deckThrough } from '../test/decks';
import { hillGrid, offset, square } from '../test/hill-grid';
import type { CameraFrame, Theme } from '../types';
import { DeckBatch } from './batch';
import { buildDeckMesh, DECK_STRIDE } from './build';
import { DECK_LAYERS, DECK_PAINT_FLOATS, deckPaint, deckPaintAt } from './paint';
import { AT, lit, mountDecks, UP, type Rgb } from './test/deck-map';

type Points = [eastM: number, northM: number][];
type Road = [kind: DeckPaint, points: Points];

const place = (eastM: number, northM: number) => offset(eastM, northM, AT);
const WIDE_LEVEL = hillGrid(() => 0, { at: AT, spanM: 6000 });

/** The metres of `place` in a pixel northward, exact enough to put lines whole pixels apart. */
function pixelMetres(zoom: number): number {
  const [, v] = refPlace(...AT);
  const [, south] = refPlace(...place(0, -1000));
  const unitsPerPixel = 2 ** (MODEL_REF_TILE.z - zoom) * (MAPLIBRE_EXTENT / 512);
  return (1000 * unitsPerPixel) / (south - v);
}

const swap = vi.hoisted(() => ({ blackRail: false, unreadable: false }));
vi.mock('./paint', async (importOriginal) => {
  const real = await importOriginal<typeof import('./paint')>();
  const railAt = real.DECK_PAINT_FLOATS * DECK_PAINTS.indexOf('rail');
  return {
    ...real,
    deckPaint: (layers: Parameters<typeof real.deckPaint>[0]) => {
      if (swap.unreadable) throw new Error('deck paint: no line layer');
      return real.deckPaint(layers);
    },
    deckPaintAt: (...a: Parameters<typeof real.deckPaintAt>) => {
      const paint = real.deckPaintAt(...a);
      if (swap.blackRail) paint.set([0, 0, 0, 1], railAt);
      return paint;
    }
  };
});
afterEach(() => {
  swap.blackRail = false;
  swap.unreadable = false;
  vi.restoreAllMocks();
});

/** A deck of that road through points in metres, its top at the ground unless said. */
const deck = (
  [paint, points]: Road,
  size: { topM?: number; halfM?: number } = {},
  more: Partial<Deck> = {}
) => deckThrough(points, { at: AT, topM: 0, ...size }, { paint, ...more });
const eastward = (northM: number, halfLongM = 1500): Points => [
  [-halfLongM, northM],
  [halfLongM, northM]
];
const NORTHWARD: Points = [
  [0, -2500],
  [0, 2500]
];
const topAt = (zoom: number, eastM = 0, northM = 0): CameraFrame => ({
  center: place(eastM, northM),
  zoom,
  pitch: 0,
  bearing: 0
});

const diff = (a: ArrayLike<number>, b: ArrayLike<number>) =>
  Math.max(...[0, 1, 2].map((i) => Math.abs(a[i] - b[i])));
const token = (name: 'road' | 'roadMinor' | 'land', theme: Theme = 'light') =>
  tokenRgb(theme, name).map((v) => Math.round(v * 255)) as Rgb;

/**
 * Roads on the ground: the style's own layers over lines of our own, under the mesh layer. The
 * land is in the colour of a deck's top, so that the soft edges of both roads lie on the same.
 */
function drawGroundRoads(
  { map }: MeshMap,
  theme: Theme,
  roads: Road[],
  paint: Record<string, unknown> = {}
): void {
  map.setPaintProperty('bg', 'background-color-transition', { duration: 0, delay: 0 });
  map.setPaintProperty('bg', 'background-color', `rgb(${lit('deck', UP, { theme }).join(',')})`);
  for (const kind of new Set(roads.map(([k]) => k))) {
    const coordinates = roads
      .filter(([k]) => k === kind)
      .map(([, points]) => points.map(([e, n]) => place(e, n)));
    const data = {
      type: 'Feature' as const,
      properties: {},
      geometry: { type: 'MultiLineString' as const, coordinates }
    };
    const source = map.getSource<GeoJSONSource>(kind);
    if (source) source.setData(data);
    else map.addSource(kind, { type: 'geojson', data });
  }
  // in the style's order
  for (const layer of baseLayers(theme)) {
    const kind = DECK_PAINTS.find((k) => Object.values(DECK_LAYERS[k]).includes(layer.id));
    if (!kind || !map.getSource(kind)) continue;
    if (map.getLayer(layer.id)) map.removeLayer(layer.id);
    const { id, type, minzoom = 0 } = layer;
    const own = { id, type, minzoom, source: kind, paint: { ...layer.paint, ...paint } };
    map.addLayer(own as LayerSpecification, MESH_LAYER_ID);
  }
}

/** A canvas's pixels by column and row, top left first. */
type Picture = (x: number, y: number) => Rgb;
function picture(m: MeshMap): Picture {
  const px = m.pixels();
  const w = Math.sqrt(px.length / 4);
  return (x, y) => {
    const k = 4 * ((w - 1 - y) * w + x);
    return [px[k], px[k + 1], px[k + 2]];
  };
}
const row = (m: MeshMap, northM: number, heightM = 0) =>
  Math.floor(m.screen(place(0, northM), heightM)[1] + 1e-3);

describe('the road on a deck', () => {
  const CASED: readonly DeckPaint[] = DECK_PAINTS.filter((kind) => kind !== 'rail');

  /** Every kind but rail, whose dashes begin anew in each tile of the ground: on the ground, and on
   *  a deck a whole number of pixels, about 60 m, south of it. */
  function pairs(zoom: number) {
    const pixelM = pixelMetres(zoom);
    const apart = Math.round(60 / pixelM);
    // off the pixels' edges, so that a line's two sides differ
    const northOf = (kind: DeckPaint) => 500 * (CASED.indexOf(kind) - 2) + 0.3 * pixelM;
    const roads = CASED.map((kind): Road => [kind, eastward(northOf(kind))]);
    const decks = roads.map(([kind]) =>
      deck([kind, eastward(northOf(kind) - apart * pixelM)], { halfM: 28 })
    );
    return { apart, northOf, roads, decks };
  }
  type Pairs = ReturnType<typeof pairs>;

  /** Brings a pair into view and gives each pixel of the ground's road with those of the deck's:
   *  the same one first, then its neighbours. */
  async function* pixelsOf(m: MeshMap, { apart, northOf }: Pairs, kind: DeckPaint) {
    m.map.jumpTo({ center: place(0, northOf(kind) - 30) });
    await m.settle();
    const at = picture(m);
    const middle = m.screen(place(0, northOf(kind)))[1];
    const y0 = Math.floor(middle);
    // inside the deck’s own sides, which nothing hides where no ground is drawn
    const reach = Math.min(Math.floor((26 / 60) * apart), 30);
    for (let y = y0 - reach; y <= y0 + reach; y++)
      for (let x = 100; x < 156; x += 5)
        yield {
          note: `${kind}, row ${y - y0}`,
          /** From the line’s middle. */
          offPx: Math.abs(y + 0.5 - middle),
          ground: at(x, y),
          deck: [0, -1, 1].map((dy) => at(x, y + apart + dy))
        };
  }

  const at16 = (more: Partial<Parameters<typeof mountDecks>[0]> = {}) => {
    const p = pairs(16);
    return { p, scene: { decks: p.decks, grid: WIDE_LEVEL, camera: topAt(16), ...more } };
  };
  /**
   * The same pixels to 2 a channel. MapLibre leaves a casing open where the fill goes, so in the
   * pixel where the two soft edges meet up to a quarter of what is under the road shows; a deck's
   * casing is whole there.
   */
  async function expectSamePixels(m: MeshMap, p: Pairs, theme: Theme): Promise<void> {
    const under = lit('deck', UP, { theme });
    const seam = 2 + diff(under, token('roadMinor', theme)) / 4;
    const zoom = m.map.getZoom();
    const sizes = deckPaintAt(deckPaint(baseLayers(theme)), zoom, 1);
    for (const kind of CASED) {
      const [halfFill, halfCasing] = sizes.subarray(
        DECK_PAINT_FLOATS * DECK_PAINTS.indexOf(kind) + 8
      );
      let painted = 0;
      for await (const { note, offPx, ground, deck } of pixelsOf(m, p, kind)) {
        const atSeam = halfCasing > 0 && Math.abs(offPx - halfFill) < 1;
        const text = `${theme}, ${note}: ${deck[0]} for ${ground}`;
        expect(diff(ground, deck[0]), text).toBeLessThanOrEqual(atSeam ? seam : 2);
        if (diff(ground, under) > 2) painted++;
      }
      // a link or a service road has no width yet at 12.5
      expect(painted > 0, kind).toBe(halfFill > 0);
    }
  }

  // the dark theme's road and casing are farther apart, so a width is held closer
  it.each(
    (['light', 'dark'] as const).flatMap((theme) =>
      [12.5, 14, 16, 17.5].map((zoom) => [theme, zoom] as const)
    )
  )('has the ground’s colours and widths in the %s theme at zoom %f', async (theme, zoom) => {
    const p = pairs(zoom);
    const m = await mountDecks({ decks: p.decks, grid: WIDE_LEVEL, camera: topAt(zoom), theme });
    drawGroundRoads(m, theme, p.roads);
    await expectSamePixels(m, p, theme);
  });

  it('is within a pixel of a road MapLibre lays over its terrain', async () => {
    // the ground is drawn as a picture there, and blurs
    for (const zoom of [12.5, 14, 16, 17.5]) {
      const p = pairs(zoom);
      const m = await mountDecks({
        decks: p.decks,
        grid: WIDE_LEVEL,
        terrain: WIDE_LEVEL,
        camera: topAt(zoom)
      });
      drawGroundRoads(m, 'light', p.roads);
      for (const kind of CASED)
        for await (const { note, ground, deck } of pixelsOf(m, p, kind))
          for (const i of [0, 1, 2]) {
            const near = deck.map((c) => c[i]);
            const text = `zoom ${zoom}, ${note}: ${near} for ${ground[i]}`;
            expect(ground[i], text).toBeGreaterThanOrEqual(Math.min(...near) - 2);
            expect(ground[i], text).toBeLessThanOrEqual(Math.max(...near) + 2);
          }
    }
  });

  it('matches after a theme change', async () => {
    const { p, scene } = at16({ theme: 'dark' });
    const m = await mountDecks(scene);
    for (const theme of ['light', 'dark'] as const) {
      m.layer!.setTheme(theme);
      drawGroundRoads(m, theme, p.roads);
      await expectSamePixels(m, p, theme);
    }
  });

  it('drops the decks at a theme whose roads it cannot read, and draws the rest in it', async () => {
    const failed: string[] = [];
    const house: Building = { key: 'house', ring: square(0, 40, 30, AT), heightM: 20, groundM: 0 };
    const m = await mountDecks({
      decks: [deck(['major', eastward(0)], { topM: 6 })],
      buildings: [house],
      camera: topAt(17),
      onDecksFailed: (message) => failed.push(message)
    });
    expect(m.layer!.stats().decks).toBe(1);
    swap.unreadable = true;
    m.layer!.setTheme('dark');
    await m.frame();
    expect(failed).toEqual(['deck paint: no line layer']);
    expect(m.layer!.stats().decks).toBe(0);
    expect(m.pixelAt(place(0, 0), 6)).toEqual(token('land'));
    const roof = m.pixelAt(place(0, 40), 20);
    expect(diff(roof, lit('existing', UP, { theme: 'dark' }))).toBeLessThanOrEqual(2);
    // gone for good
    m.layer!.setTheme('light');
    await m.frame();
    expect(failed).toHaveLength(1);
    expect(m.layer!.stats().decks).toBe(0);
  });

  it('comes back after a lost context', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { p, scene } = at16();
    const m = await mountDecks({ ...scene, camera: topAt(16, 0, p.northOf('major')) });
    const before = m.pixels();
    await loseContext(m);
    expect(m.pixels()).toEqual(before);
    drawGroundRoads(m, 'light', p.roads);
    await expectSamePixels(m, p, 'light');
  });

  it('widens the slab to the paint at zoom 12 and keeps its real width at 17', () => {
    const canvas = document.createElement('canvas');
    [canvas.width, canvas.height] = [1, 200];
    const gl = canvas.getContext('webgl2', { antialias: false })!;
    const mesh = buildDeckMesh(
      [deck(['highway', eastward(0, 50)], { topM: 20, halfM: 12 })],
      hillGrid(() => 0, { at: AT })
    );
    const batch = new DeckBatch(gl, mesh, 'light');
    // from above, a metre to a pixel, the line in the middle
    const [, v, unitsPerM] = [0, 4, 32].map((at) =>
      new DataView(mesh.vertices).getFloat32(at, true)
    );
    const perV = 2 / (200 * unitsPerM);
    const matrix = Float32Array.from([
      ...[0, 0, 0, 0],
      ...[0, -perV, 0, 0],
      ...[0, 0, -0.01, 0],
      ...[0, perV * v, 0, 1]
    ]);
    // the canvas shows one place along it: x is stretched from its first station to its second
    const [u0, u1] = [0, 4].map((vertex) =>
      new DataView(mesh.vertices).getFloat32(vertex * DECK_STRIDE, true)
    );
    matrix[0] = 2 / (u1 - u0);
    matrix[12] = -(u1 + u0) / (u1 - u0);
    const style = deckPaint(baseLayers('light'));
    const at = DECK_PAINT_FLOATS * DECK_PAINTS.indexOf('highway');
    const slabM = (zoom: number) => {
      const paint = deckPaintAt(style, zoom, metersPerPixel(zoom));
      const casingM = 2 * paint[at + 9];
      // the paint is clear: what shows is the slab
      for (let i = 0; i < paint.length; i += DECK_PAINT_FLOATS) paint[i + 3] = paint[i + 7] = 0;
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      batch.draw(
        {
          matrix,
          light: lightUniform(undefined, 0),
          nudge: 0,
          nudgeGoneM: 1,
          paint,
          zoom,
          pitchDeg: 0,
          pixelRatio: 1,
          centreW: 1
        },
        new Set()
      );
      const px = new Uint8Array(4 * 200);
      gl.readPixels(0, 0, 1, 200, gl.RGBA, gl.UNSIGNED_BYTE, px);
      return { slab: px.filter((alpha, i) => i % 4 === 3 && alpha === 255).length, casingM };
    };
    const [far, near] = [slabM(12), slabM(17)];
    expect(far.casingM).toBeGreaterThan(40);
    expect(Math.abs(far.slab - far.casingM)).toBeLessThanOrEqual(1);
    expect(near.casingM).toBeLessThan(20);
    expect(near.slab).toBe(24);
    batch.free();
    gl.getExtension('WEBGL_lose_context')!.loseContext();
  });

  it('runs on and off the deck with no line across the road', async () => {
    const north = (from: number, to: number): Points => [
      [0, from],
      [0, to]
    ];
    // the deck's end faces the camera, 0.2 m up; at 40 m it meets another, 0.1 m higher
    const lower = deck(['major', north(0, 40)], { topM: 0.2 }, { ends: ['landed', 'square'] });
    const upper = deck(['major', north(40, 80)], { topM: 0.3 });
    const m = await mountDecks({
      decks: [lower, upper],
      terrain: WIDE_LEVEL,
      camera: { ...topAt(18, 0, 5), pitch: 60 }
    });
    drawGroundRoads(m, 'light', [['major', north(-400, 0)]]);
    for (const [zoom, northM, bearing] of [
      [18, 5, 0],
      [17, 5, 25],
      [15.5, 5, 0],
      [18, 40, 0],
      [17, 40, 25],
      [18, 40, 180]
    ]) {
      m.map.jumpTo({ zoom, center: place(0, northM), bearing });
      await m.settle();
      const middle: Rgb[] = [];
      for (let along = northM - 9; along < northM + 9; along += 0.1) {
        const heightM = along < 0 ? 0 : along < 40 ? 0.2 : 0.3;
        middle.push(m.pixelAt(place(0, along), heightM));
      }
      // the ground's own road is up to 5 off white, blurred with its casing
      const off = middle.filter((c) => diff(c, token('road')) > 6);
      expect(off, `zoom ${zoom}, ${northM} m along, bearing ${bearing}`).toEqual([]);
    }
  });

  it('joins two overlapping slabs into one road: no casing or slab inside it at zoom 12', async () => {
    const pixelM = pixelMetres(12);
    const lanes = (northM: number): [Road, Road] => [
      ['highway', eastward(northM + 10)],
      ['highway', eastward(northM - 10)]
    ];
    const [first, second] = lanes(0);
    const m = await mountDecks({
      decks: [deck(first), deck(second, { topM: 0.3 })],
      grid: WIDE_LEVEL,
      camera: topAt(12)
    });
    drawGroundRoads(m, 'light', lanes(20 * pixelM));
    await m.settle();
    const at = picture(m);
    const y0 = row(m, 0);
    for (let y = y0 - 8; y <= y0 + 8; y++)
      expect(diff(at(128, y), at(128, y - 20)), `row ${y - y0}`).toBeLessThanOrEqual(2);
    const between = at(128, y0);
    expect(diff(between, token('road'))).toBeLessThan(diff(between, token('roadMinor')) / 2);
  });

  it('follows a sharp bend as the road on the ground does, on a slab wider than the bend', async () => {
    const bend: Points = [
      [-60, 0],
      [-1, 0],
      [0, 0],
      [0.9, 0.3],
      [1.5, 0.9],
      [1.8, 1.8],
      [1.8, 2.8],
      [1.8, 60]
    ];
    const camera = topAt(17, 0, 5);
    const onDeck = await mountDecks({ decks: [deck(['major', bend])], camera });
    const onGround = await mountDecks({ decks: [], camera });
    drawGroundRoads(onDeck, 'light', []);
    drawGroundRoads(onGround, 'light', [['major', bend]]);
    await Promise.all([onDeck.settle(), onGround.settle()]);
    const [deckAt, groundAt] = [picture(onDeck), picture(onGround)];
    const off: string[] = [];
    for (let y = 88; y < 168; y++)
      for (let x = 88; x < 168; x++) {
        const near = [-1, 0, 1].flatMap((dy) => [-1, 0, 1].map((dx) => deckAt(x + dx, y + dy)));
        const ground = groundAt(x, y);
        const isNear = [0, 1, 2].every((i) => {
          const values = near.map((c) => c[i]);
          return ground[i] >= Math.min(...values) - 2 && ground[i] <= Math.max(...values) + 2;
        });
        if (!isNear) off.push(`${x}, ${y}: ${deckAt(x, y)} for ${ground}`);
      }
    expect(off).toEqual([]);
  });

  it('keeps the whole road over a wide deck across a slope, along a stretch of 800 m', async () => {
    // the ground falls 1 m in 4 to the south, and the deck climbs from 1 m over it to 10
    const grid = hillGrid((_, n) => n / 4, { at: AT });
    const wide = deck(['highway', eastward(0, 400)], { halfM: 15 });
    wide.topM.set([1, 10]);
    const m = await mountDecks({ decks: [wide], grid, camera: topAt(17) });
    for (const [zoom, pitch] of [
      [15.5, 0],
      [17, 0],
      [17, 60]
    ])
      for (const eastM of [-300, -200, -100, 0, 100, 200, 300]) {
        const topM = 1 + (9 * (eastM + 400)) / 800;
        m.map.jumpTo({ center: place(eastM, 0), zoom, pitch });
        await m.settle();
        // half the way to the edge of the fill, clear of where it is soft
        const halfM = deckPaintAt(deckPaint(baseLayers('light')), zoom, metersPerPixel(zoom))[
          DECK_PAINT_FLOATS * DECK_PAINTS.indexOf('highway') + 8
        ];
        for (const share of [-0.5, -0.25, 0, 0.25, 0.5]) {
          const got = m.pixelAt(place(eastM, share * halfM), topM);
          const note = `zoom ${zoom}, pitch ${pitch}, ${eastM} m along, ${share}: ${got}`;
          expect(diff(got, token('road')), note).toBeLessThanOrEqual(2);
        }
      }
  });

  describe('over uneven ground looks as over level, far off and to its edges', () => {
    const northward = (kind: DeckPaint, eastM: number, halfM: number) =>
      deck([kind, NORTHWARD.map(([, n]) => [eastM, n])], { halfM, topM: 6 });
    const scenes = {
      'one highway, 15 m': [northward('highway', 0, 15)],
      'one highway, 12 m': [northward('highway', 0, 12)],
      'two highways 25 m apart': [-12.5, 12.5].map((e) => northward('highway', e, 12)),
      'two highways 16 m apart': [-8, 8].map((e) => northward('highway', e, 10)),
      'a link uphill of a highway': [northward('highway', 0, 15), northward('link', 17, 4)],
      'a link downhill of a highway': [northward('highway', 0, 15), northward('link', -17, 4)]
    };
    const grounds: Record<string, (eastM: number) => number> = {
      level: () => 0,
      '1 in 10': (e) => e / 10,
      '1 in 4': (e) => e / 4,
      // a bank under the road, and a wall 6 m high beside it
      ridge: (e) => -6 * Math.min(1, Math.max(0, (Math.abs(e) - 20) / 15)),
      wall: (e) => (e > 10 ? 6 : 0)
    };
    it.each(Object.entries(scenes))('%s', async (_, decks) => {
      const maps = await Promise.all(
        Object.values(grounds).map((ground) =>
          mountDecks({
            decks,
            grid: hillGrid(ground, { at: AT, spanM: 6000 }),
            camera: { ...topAt(13), pitch: 60 },
            theme: 'dark',
            size: [512, 900]
          })
        )
      );
      for (const zoom of [12.2, 13, 13.5, 14, 15]) {
        const [want, ...got] = await Promise.all(
          maps.map(async (m) => {
            m.map.jumpTo({ zoom });
            await m.settle();
            return m.pixels();
          })
        );
        const count = (isIn: (i: number) => boolean) => {
          let n = 0;
          for (let i = 0; i < want.length; i += 4) if (isIn(i)) n++;
          return n;
        };
        const at = (px: Uint8Array, i: number) => px.subarray(i, i + 3);
        const road = count((i) => diff(at(want, i), token('road', 'dark')) <= 2);
        expect(road, `zoom ${zoom}`).toBeGreaterThan(150);
        const [, ...names] = Object.keys(grounds);
        for (const [k, px] of got.entries()) {
          const off = count((i) => diff(at(want, i), at(px, i)) > 2);
          expect.soft(off, `zoom ${zoom}, ${names[k]}: pixels off, of ${road} of road`).toBe(0);
        }
      }
    });
  });

  it('does not show the road of a deck 6 m lower through the upper one', async () => {
    const upper = deck(['highway', eastward(0)], { topM: 12, halfM: 10 });
    const lower = deck(['major', NORTHWARD], { topM: 6 });
    for (const zoom of [12.2, 17]) {
      const [both, alone] = [
        await mountDecks({ decks: [lower, upper], grid: WIDE_LEVEL, camera: topAt(zoom) }),
        await mountDecks({ decks: [upper], grid: WIDE_LEVEL, camera: topAt(zoom) })
      ].map(picture);
      // whole pixels of the upper slab
      const paint = deckPaintAt(deckPaint(baseLayers('light')), zoom, 1);
      const casingPx = paint[DECK_PAINT_FLOATS * DECK_PAINTS.indexOf('highway') + 9];
      const reach = Math.floor(Math.max(casingPx - 0.5, 10 / metersPerPixel(zoom)));
      expect(reach).toBeGreaterThan(0);
      for (let y = 128 - reach; y < 128 + reach; y++)
        for (let x = 100; x < 156; x++) expect(both(x, y)).toEqual(alone(x, y));
      expect(diff(both(128, 60), alone(128, 60)), 'the lower road beside it').toBeGreaterThan(2);
    }
  });

  it.each([0, 0.1, 0.25])('hides a road 5 m under a deck on a cross slope of %f', async (slope) => {
    const upper = deck(['highway', NORTHWARD], { topM: 11, halfM: 10 });
    const lower = [
      deck(['highway', NORTHWARD.map(([, n]) => [8, n])], { topM: 6, halfM: 10 }),
      deck(['major', eastward(0)], { topM: 6 }),
      deck(['major', eastward(200)], { topM: 6 })
    ];
    const grid = hillGrid((e) => slope * e, { at: AT, spanM: 6000 });
    const [both, alone] = await Promise.all(
      [[...lower, upper], [upper]].map((decks) =>
        mountDecks({ decks, grid, camera: topAt(13), theme: 'dark', size: [512, 900] })
      )
    );
    const whole = [
      token('road', 'dark'),
      token('roadMinor', 'dark'),
      lit('deck', UP, { theme: 'dark' })
    ];
    for (const pitch of [0, 60, 70])
      for (const zoom of [12.2, 13, 14, 16]) {
        const [got, want] = await Promise.all(
          [both, alone].map(async (m) => {
            m.map.jumpTo({ zoom, pitch });
            await m.settle();
            return m.pixels();
          })
        );
        let [seen, through] = [0, 0];
        for (let i = 0; i < want.length; i += 4) {
          const c = want.subarray(i, i + 3);
          // not the upper road's own soft edge
          if (!whole.some((w) => diff(c, w) <= 1)) continue;
          seen++;
          if (diff(c, got.subarray(i, i + 3)) > 2) through++;
        }
        const note = `zoom ${zoom}, pitch ${pitch}`;
        expect(seen, note).toBeGreaterThan(150);
        expect.soft(through, `${note}: seen through, of ${seen}`).toBe(0);
      }
  });

  it('paints a sidewalk with no slab on its bridge, and the bridge’s own road over it', async () => {
    const walk = (northM: number) =>
      deck(['path', eastward(northM)], { topM: 20, halfM: 1.5 }, { slab: false });
    const m = await mountDecks({
      decks: [walk(5.5), walk(0), deck(['major', eastward(0)], { topM: 20 })],
      grid: WIDE_LEVEL,
      camera: topAt(17)
    });
    expect(m.layer!.stats().decks).toBe(3);
    expect(m.pixelAt(place(0, 5.5), 20)).toEqual(token('roadMinor'));
    expect(m.pixelAt(place(0, 0), 20)).toEqual(token('road'));
    expect(diff(m.pixelAt(place(0, -6.5), 20), lit('deck', UP))).toBeLessThanOrEqual(2);
  });

  it('shows a road with no slab lying on ground drawn 9 m too high, and hides it behind a house', async () => {
    const zoom = 12.2;
    const level = (heightM: number) => hillGrid(() => heightM, { at: AT, spanM: 6000 });
    const grid = level(80);
    // through the middle of a row of pixels
    const road = deck(
      ['highway', eastward(metersPerPixel(zoom) / 2)],
      { topM: 80 },
      { slab: false }
    );
    const above = await mountDecks({
      decks: [road],
      grid,
      terrain: level(89),
      camera: topAt(zoom)
    });
    expect(above.layer!.stats().decks).toBe(1);
    expect(picture(above)(128, row(above, 1, 80))).toEqual(token('road'));

    // 60 m tall and 400 m long, in front of the road
    const ring = [
      [-200, -60],
      [-200, -20],
      [200, -20],
      [200, -60],
      [-200, -60]
    ].map(([e, n]) => place(e, n));
    const house: Building = { key: 'house', ring, heightM: 60, groundM: 80, tower: true };
    const far = deck(['highway', eastward(2500)], { topM: 80 }, { slab: false });
    // At 12.2 the house is only every fifth pixel: it fades in with the zoom. At 14 the drawn ground
    // is under 4 m off.
    for (const [near, drawnM] of [
      [zoom, 89],
      [14, 83]
    ]) {
      const terrain = level(drawnM);
      const scene = { grid, terrain, buildings: [house], camera: { ...topAt(near), pitch: 60 } };
      const m = await mountDecks({ ...scene, decks: [road] });
      const [shown, bare] = [picture(m), picture(await mountDecks({ ...scene, decks: [far] }))];
      const y0 = Math.floor(m.screen(place(0, 0), drawnM)[1]);
      let [hidden, seen] = [0, 0];
      for (let y = y0 - 1; y <= y0 + 1; y++)
        for (let x = 0; x < 256; x++) {
          const isHouse = diff(bare(x, y), token('land')) > 2;
          if (isHouse) expect(shown(x, y), `zoom ${near}: ${x}, ${y - y0}`).toEqual(bare(x, y));
          if (isHouse) hidden++;
          else if (diff(shown(x, y), token('road')) < 13) seen++;
        }
      expect(hidden).toBeGreaterThan(10);
      expect(seen).toBeGreaterThan(40);
    }
  });

  it('gives the same picture again after the map turns by 1 degree and back', async () => {
    const { scene } = at16();
    const m = await mountDecks({ ...scene, camera: { ...topAt(14), pitch: 50, bearing: 20 } });
    const before = m.pixels();
    m.map.jumpTo({ bearing: 21 });
    await m.settle();
    expect(m.pixels()).not.toEqual(before);
    m.map.jumpTo({ bearing: 20 });
    await m.settle();
    expect(m.pixels()).toEqual(before);
  });

  it('dashes rail along the deck without a jump between stations', async () => {
    // the rail’s own colour is too near the slab’s to read a dash by
    swap.blackRail = true;
    const black = { 'line-color': '#000000', 'line-opacity': 1 };
    const [from, to] = [-40, 200];
    const along = (stations: number[], northM: number): Points => stations.map((e) => [e, northM]);
    for (const zoom of [16, 17.5]) {
      const pixelM = pixelMetres(zoom);
      const southM = Math.round(30 / pixelM) * pixelM;
      const m = await mountDecks({
        decks: [
          deck(['rail', along([from, to], 0.3 * pixelM)]),
          deck(['rail', along([from, -33, -20.5, -20, 3, 11, 90, to], 0.3 * pixelM - southM)])
        ],
        camera: topAt(zoom)
      });
      drawGroundRoads(m, 'light', [['rail', along([from, to], 0.3 * pixelM + southM)]], black);
      await m.settle();
      const at = picture(m);
      const [y, apart] = [row(m, 0.3 * pixelM), Math.round(30 / pixelM)];
      const x0 = Math.ceil(m.screen(place(from, 0))[0]) + 1;
      // as the ground's: near its start, as MapLibre's metre is a little another
      for (let x = x0; x < x0 + 40; x++)
        expect(diff(at(x, y), at(x, y - apart)), `zoom ${zoom}, ${x}, ground`).toBeLessThanOrEqual(
          8
        );
      let [dark, clear] = [0, 0];
      for (let x = x0; x < 250; x++) {
        expect(diff(at(x, y), at(x, y + apart)), `zoom ${zoom}, ${x}`).toBeLessThanOrEqual(2);
        if (at(x, y)[0] < 60) dark++;
        if (at(x, y)[0] > 200) clear++;
      }
      expect(dark).toBeGreaterThan(10);
      expect(clear).toBeGreaterThan(2 * dark);
    }
  });
});
