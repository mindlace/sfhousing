// GPU tests of the made bridge models: two unit boxes stand for a bridge, x 0 to 1 and 10 to 11, y -1
// to 0, z 0 to 1, on the mesh layer's map with two decks, one of them the structure's.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { afterTest, AT, lit, mountDecks, UP, type DeckMap, type Rgb } from './decks/test/deck-map';
import { BridgeBuilder } from './bridges/parts';
import { groundAtPixel } from './ground/pixel';
import { loadGlb } from './mesh/glb';
import type { ModelMesh } from './mesh/lot-control';
import { DRAW_DISTANCE_CENTRE_MULT, lightUniform, tokenRgb } from './mesh/look';
import twoBoxesUrl from './mesh/fixtures/two-boxes.glb?url';
import type { Building } from './mesh/test/core-worker';
import { loseContext } from './mesh/test/gpu-map';
import type { TokenName } from './palette';
import { placeStructures, type StructureModel } from './structures';
import { deckThrough } from './test/decks';
import { hillGrid, offset, square } from './test/hill-grid';
import type { CameraFrame, Theme } from './types';

afterEach(() => vi.restoreAllMocks());

const TOP: CameraFrame = { center: AT, zoom: 17, pitch: 0, bearing: 0 };
const SOUTH: CameraFrame = { ...TOP, zoom: 16.5, pitch: 60 };

const place = (eastM: number, northM: number) => offset(eastM, northM, AT);
const eastward = (northM: number, structure: string | null, halfLongM = 60) =>
  deckThrough(
    [
      [-halfLongM, northM],
      [halfLongM, northM]
    ],
    { at: AT, topM: 20, halfM: 8 },
    { id: `w${northM}`, structure }
  );
/** The structure's deck through AT, and another 40 m north of it. */
const DECKS = [eastward(0, 'test-bridge'), eastward(40, null)];

/** Two boxes of 10 m south of the structure's deck, 100 m apart, their roofs 15 m up. */
const bridge = (o: Partial<StructureModel> = {}): StructureModel => ({
  structure: 'test-bridge',
  load: () => loadGlb(twoBoxesUrl),
  generatedDecks: 'replace',
  at: place(-55, -20),
  baseM: 5,
  bearingDeg: 0,
  scale: 10,
  ...o
});
const ROOF: [Place, number] = [place(-50, -25), 15];
const FAR_ROOF: [Place, number] = [place(50, -25), 15];
type Place = [lng: number, lat: number];

const diff = (a: Rgb, b: Rgb) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));
const token = (name: TokenName, theme: Theme = 'light') =>
  tokenRgb(theme, name).map((v) => Math.round(v * 255)) as Rgb;
const expectNear = (got: Rgb, want: Rgb, note = '') =>
  expect(diff(got, want), `${note} ${got} for ${want}`).toBeLessThanOrEqual(2);
const expectRoofs = (m: DeckMap, note = '') => {
  expectNear(m.pixelAt(...ROOF), lit('existing', UP), `${note} near box`);
  expectNear(m.pixelAt(...FAR_ROOF), lit('existing', UP), `${note} far box`);
};
const expectNoRoofs = (m: DeckMap, note = '') => {
  expectNear(m.pixelAt(...ROOF), token('land'), `${note} near box`);
  expectNear(m.pixelAt(...FAR_ROOF), token('land'), `${note} far box`);
};
/** Beside its road: the deck's own colour, where the structure's deck lies. */
const deckAt = (m: DeckMap, northM = 0) => m.pixelAt(place(20, northM + 7), 20);
const DECK = lit('deck', UP);

/** The models on the map, as the page places them; every load settled before it is done. */
async function stand(
  m: DeckMap,
  models: StructureModel[],
  structures: ReadonlySet<string> = new Set(['test-bridge'])
): Promise<() => void> {
  const loads: Promise<unknown>[] = [];
  const asked = models.filter((model) => structures.has(model.structure)).length;
  const undo = placeStructures({
    models: models.map((model) => ({
      ...model,
      load: () => {
        const mesh = model.load();
        loads.push(mesh.catch(() => null));
        return mesh;
      }
    })),
    structures,
    runtime: m.runtime,
    layer: m.layer!
  });
  afterTest(undo);
  // one is asked for after another
  await vi.waitFor(() => expect(loads).toHaveLength(asked));
  await Promise.all(loads);
  await m.settle();
  return undo;
}
const count = (m: DeckMap) => [...m.runtime.models.models()].length;

describe('made bridge models', () => {
  it('replace: draws the model and no longer the structure’s deck; the other deck stays', async () => {
    const m = await mountDecks({ decks: DECKS, camera: TOP });
    expect(m.layer!.stats().decks).toBe(2);
    expectNear(deckAt(m), DECK, 'before');
    await stand(m, [bridge()]);
    expectRoofs(m);
    expect(m.layer!.stats().decks).toBe(1);
    expectNear(deckAt(m), token('land'), 'its slab');
    expectNear(m.pixelAt(place(20, 0), 20), token('land'), 'its road');
    expectNear(deckAt(m, 40), DECK, 'the other');
  });

  it('keep: draws the model and the structure’s deck, road paint and all', async () => {
    const m = await mountDecks({ decks: DECKS, camera: TOP });
    const road = m.pixelAt(place(20, 0), 20);
    expect(diff(road, DECK)).toBeGreaterThan(8);
    await stand(m, [bridge({ generatedDecks: 'keep' })]);
    expectRoofs(m);
    expect(m.layer!.stats().decks).toBe(2);
    expectNear(deckAt(m), DECK, 'its slab');
    expect(m.pixelAt(place(20, 0), 20)).toEqual(road);
  });

  it.each(['replace', 'keep'] as const)(
    '%s: keeps the deck until the model is in, and for good when it fails, warning once',
    async (generatedDecks) => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const m = await mountDecks({ decks: DECKS, camera: TOP });
      let give!: (mesh: ModelMesh) => void;
      const coming = new Promise<ModelMesh>((resolve) => (give = resolve));
      const placed = stand(m, [bridge({ generatedDecks, load: () => coming })]);
      await m.settle();
      expectNoRoofs(m, 'on its way');
      expect(m.layer!.stats().decks).toBe(2);
      give(await loadGlb(twoBoxesUrl));
      await placed;
      expectRoofs(m);
      expect(m.layer!.stats().decks).toBe(generatedDecks === 'replace' ? 1 : 2);
      expect(warn).not.toHaveBeenCalled();

      const failing = await mountDecks({ decks: DECKS, camera: TOP });
      const load = () => Promise.reject(new Error('HTTP 404'));
      await stand(failing, [bridge({ generatedDecks, load })]);
      expectNoRoofs(failing, 'failed');
      expect(failing.layer!.stats().decks).toBe(2);
      expect(warn.mock.calls).toEqual([['map structures: test-bridge: HTTP 404; its decks stay']]);
    }
  );

  it('one that fails leaves the others to stand', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const decks = [eastward(0, 'test-bridge'), eastward(40, 'other-bridge')];
    const m = await mountDecks({ decks, camera: TOP });
    const load = () => Promise.reject(new Error('no'));
    const broken = bridge({ structure: 'other-bridge', load });
    await stand(m, [broken, bridge()], new Set(['test-bridge', 'other-bridge']));
    expectRoofs(m);
    expect(m.layer!.stats().decks).toBe(1);
    expectNear(deckAt(m, 40), DECK, 'the broken one’s');
  });

  /** Two bridges, the second north of the first's deck, and what has happened, in order. */
  async function two(onPage: (undo: () => void, standing: number) => void) {
    const m = await mountDecks({ decks: DECKS, camera: TOP });
    // in before the start: only the placing's own wait lets the page's task in between
    const mesh = await loadGlb(twoBoxesUrl);
    const order: string[] = [];
    const second = vi.fn(() => {
      order.push('B');
      return Promise.resolve(mesh);
    });
    let paged!: () => void;
    const page = new Promise<void>((resolve) => (paged = resolve));
    const first = () => {
      order.push('A');
      // a task of the page's own, waiting while the first is built
      setTimeout(() => {
        order.push('page');
        onPage(undo, count(m));
        paged();
      });
      return Promise.resolve(mesh);
    };
    const undo: () => void = placeStructures({
      models: [bridge({ load: first }), bridge({ structure: 'other-bridge', load: second })],
      structures: new Set(['test-bridge', 'other-bridge']),
      runtime: m.runtime,
      layer: m.layer!
    });
    afterTest(undo);
    await page;
    return { m, order, second };
  }

  /** Settles once the wait that `placeAll` queues is over and it has gone on. */
  function waitOver(): Promise<void> {
    const queue = window.setTimeout.bind(window);
    return new Promise((over) => {
      const spy = (run: () => void, ms?: number) => {
        // the placing's own timer, not the page's or the map's
        if (!new Error().stack!.includes('placeAll')) return queue(run, ms);
        return queue(() => {
          run();
          over();
        }, ms);
      };
      vi.spyOn(window, 'setTimeout').mockImplementation(spy as typeof window.setTimeout);
    });
  }

  it('builds the bridges apart, with room for the page between', async () => {
    const { m, order } = await two(() => {});
    await vi.waitFor(() => expect(count(m)).toBe(2));
    await m.settle();
    expect(order).toEqual(['A', 'page', 'B']);
    expect(m.layer!.stats().structures).toBe(2);
  });

  it('undone while one waits, that one is never built', async () => {
    const over = waitOver();
    let stood = 0;
    const { m, order, second } = await two((undo, standing) => {
      stood = standing;
      undo();
    });
    // the first stood: the second is the one that waited
    expect(stood).toBe(1);
    await over;
    await m.settle();
    expect(second).not.toHaveBeenCalled();
    expect(order).toEqual(['A', 'page']);
    expect([m.layer!.stats().structures, count(m)]).toEqual([0, 0]);
  });

  it('undone, the model goes and the decks are back; one still on its way never comes', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const m = await mountDecks({ decks: DECKS, camera: TOP });
    const undo = await stand(m, [bridge()]);
    undo();
    await m.settle();
    expectNoRoofs(m, 'undone');
    expect([m.layer!.stats().decks, count(m)]).toEqual([2, 0]);

    let settle!: { give: (mesh: ModelMesh) => void; fail: (e: Error) => void };
    for (const end of ['give', 'fail'] as const) {
      const coming = new Promise<ModelMesh>((give, fail) => (settle = { give, fail }));
      placeStructures({
        models: [bridge({ load: () => coming })],
        structures: new Set(['test-bridge']),
        runtime: m.runtime,
        layer: m.layer!
      })();
      if (end === 'give') settle.give(await loadGlb(twoBoxesUrl));
      else settle.fail(new Error('late'));
      await coming.catch(() => null);
      await m.settle();
      expectNoRoofs(m, `late: ${end}`);
      expect([m.layer!.stats().decks, count(m)]).toEqual([2, 0]);
    }
    expect(warn).not.toHaveBeenCalled();
  });

  it('stands at baseM whatever the ground is, its lowest vertices too', async () => {
    for (const [name, grid] of [
      ['level at 0', hillGrid(() => 0, { at: AT })],
      ['level at 30', hillGrid(() => 30, { at: AT })],
      ['a hill', hillGrid((e, n) => 40 + 0.2 * e + 0.3 * n, { at: AT })]
    ] as const) {
      const m = await mountDecks({ decks: [], grid, camera: { ...SOUTH, pitch: 75 } });
      await stand(m, [bridge({ baseM: 5 })]);
      const wall = place(-50, -30);
      const [foot, under] = [m.pixelAt(wall, 5.6), m.pixelAt(wall, 4.4)];
      expect(diff(foot, token('land')), `${name}: over its foot`).toBeGreaterThan(8);
      expectNear(m.pixelAt(wall, 14.4), foot, `${name}: under its top`);
      expectNear(under, token('land'), `${name}: under its foot`);
      expectNear(m.pixelAt(...ROOF), lit('existing', UP), `${name}: its roof`);
    }
  });

  /**
   * Where the four outer corners of the boxes belong, 2 km from end to end: worked out on the WGS84
   * ellipsoid by PROJ, `+proj=aeqd +lat_0=… +lon_0=… +ellps=WGS84`, not by the map's own sums.
   */
  it.each([
    {
      where: 'at the Golden Gate',
      bearingDeg: -83,
      near: [
        [-122.4775, 37.8078],
        [-122.47545072, 37.80760035]
      ],
      far: [
        [-122.4747315, 37.82568481],
        [-122.47268173, 37.82548511]
      ]
    },
    {
      where: 'at the Bay Bridge',
      bearingDeg: -43,
      near: [
        [-122.3885, 37.7885],
        [-122.38709228, 37.78730195]
      ],
      far: [
        [-122.37189145, 37.80078791],
        [-122.37048376, 37.79958966]
      ]
    }
  ] as { where: string; bearingDeg: number; near: Place[]; far: Place[] }[])(
    'scaled to 2 km, its far corners are within 0.5 m of where they belong, $where',
    async ({ bearingDeg, near, far }) => {
      const scale = 2000 / 11;
      // its roof just over the sea, as the camera is 23 m up
      const roofM = 1;
      const m = await mountDecks({ decks: [], camera: TOP });
      await stand(m, [bridge({ at: near[0], baseM: roofM - scale, bearingDeg, scale })]);
      const turn = (bearingDeg * Math.PI) / 180;
      const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
      /** From a corner, metres along the bridge and across it. */
      const from = (corner: Place, alongM: number, acrossM: number) =>
        offset(alongM * cos + acrossM * sin, acrossM * cos - alongM * sin, corner);
      // 0.35 m each way is 0.5 m in all
      const [offM, inM] = [0.35, 4];
      for (const [end, corners, into] of [
        ['near', near, 1],
        ['far', far, -1]
      ] as const)
        for (const [side, corner] of corners.entries()) {
          m.map.jumpTo({ center: corner, zoom: 20 });
          await m.settle();
          const acrossIn = side === 0 ? -1 : 1;
          const seen = (alongM: number, acrossM: number) =>
            diff(m.pixelAt(from(corner, into * alongM, acrossIn * acrossM), roofM), token('land'));
          const note = `${end} end, side ${side}`;
          expect.soft(seen(offM, inM), `${note}: short of its end`).toBeGreaterThan(8);
          expect.soft(seen(-offM, inM), `${note}: past its end`).toBeLessThanOrEqual(2);
          expect.soft(seen(inM, offM), `${note}: short of its side`).toBeGreaterThan(8);
          expect.soft(seen(inM, -offM), `${note}: past its side`).toBeLessThanOrEqual(2);
        }
    }
  );

  it.each(['light', 'dark'] as const)(
    'is lit and coloured as an existing building, in the %s theme',
    async (theme) => {
      // over 150 m, whose walls have no shade of their height near the top
      const house: Building = {
        key: 'house',
        ring: square(60, -60, 40, AT),
        heightM: 160,
        groundM: 0
      };
      const m = await mountDecks({
        decks: DECKS,
        buildings: [house],
        theme,
        camera: { ...SOUTH, zoom: 15, pitch: 50 }
      });
      // turned a quarter, so its south wall is an end: its face's direction turns with it
      await stand(m, [bridge({ at: place(-40, -40), baseM: 120, scale: 40, bearingDeg: 90 })]);
      const { dir } = lightUniform(undefined, 0);
      expect(dir[2]).toBeGreaterThan(0.5);
      const roof = m.pixelAt(place(-60, -60), 160);
      expectNear(roof, lit('existing', UP, { theme }), 'roof');
      expectNear(roof, m.pixelAt(place(60, -60), 160), 'the house’s roof');
      const wall = m.pixelAt(place(-60, -80), 156);
      expect(diff(wall, roof)).toBeGreaterThan(3);
      expectNear(wall, m.pixelAt(place(60, -80), 156), 'the house’s south wall');
      // a theme switched under it
      const other = theme === 'light' ? 'dark' : 'light';
      m.layer!.setTheme(other);
      await m.settle();
      expectNear(m.pixelAt(place(-60, -60), 160), lit('existing', UP, { theme: other }), other);
    }
  );

  it('is drawn at zooms 11 and 18, and past the buildings’ draw distance at pitch 70', async () => {
    const grid = hillGrid(() => 0, { at: AT, spanM: 10_000 });
    const m = await mountDecks({ decks: DECKS, grid, camera: { ...TOP, zoom: 11 }, fog: true });
    // two boxes of 400 m, the second's middle 4 km north of the first's
    const scale = 400;
    await stand(m, [bridge({ at: place(-200, -200), baseM: 50 - scale, bearingDeg: -90, scale })]);
    expectNear(m.pixelAt(AT, 50), lit('existing', UP), 'zoom 11');
    expect(m.layer!.pick(...m.screen(AT, 50), null)).toEqual({ kind: 'deck' });
    m.map.jumpTo({ zoom: 18 });
    await m.settle();
    expectNear(m.pixelAt(AT, 50), lit('existing', UP), 'zoom 18');
    m.map.jumpTo({ zoom: 15, pitch: 70 });
    await m.settle();
    const far = place(0, 4000);
    expect(m.centreMultiple(far, 50)).toBeGreaterThan(DRAW_DISTANCE_CENTRE_MULT);
    expectNear(m.pixelAt(far, 50), lit('existing', UP), 'far off');
    expect(m.layer!.pick(...m.screen(far, 50), null)).toEqual({ kind: 'deck' });
  });

  it('selects nothing', async () => {
    const under = (m: DeckMap, at: [number, number]) =>
      m.layer!.pick(
        ...at,
        groundAtPixel(m.map, ...at, (p) => m.layer!.clipOf(p))
      );
    const what = (m: DeckMap, at: Place, heightM: number) => {
      const hit = under(m, m.screen(at, heightM));
      return hit?.kind === 'lot' ? hit.key : (hit?.kind ?? null);
    };
    const m = await mountDecks({
      decks: DECKS,
      buildings: [
        { key: 'low', ring: square(-50, -25, 30, AT), heightM: 3, groundM: 0 },
        { key: 'low road', ring: square(20, 0, 10, AT), heightM: 3, groundM: 0 }
      ],
      camera: TOP
    });
    expect(what(m, ...ROOF)).toBe('low');
    expect(what(m, place(20, 0), 3)).toBe('deck');
    await stand(m, [bridge()]);
    // SimMap gives null for a deck, and what is under it is hidden
    expect(what(m, ...ROOF)).toBe('deck');
    expect(what(m, place(-50, -36), 3)).toBe('low');
    // the deck it replaces is not there to press
    expect(what(m, place(20, 0), 3)).toBe('low road');
    expect(what(m, place(20, 40), 20)).toBe('deck');

    const tall: Building = { key: 'tall', ring: square(-50, -60, 20, AT), heightM: 60, groundM: 0 };
    const walled = await mountDecks({ decks: DECKS, buildings: [tall], camera: SOUTH });
    await stand(walled, [bridge()]);
    expect(what(walled, ...ROOF)).toBe('tall');
    expect(what(walled, ...FAR_ROOF)).toBe('deck');

    const ridge = hillGrid((_, n) => 70 * Math.max(0, 1 - Math.abs(n + 85) / 40), { at: AT });
    const behind = await mountDecks({
      decks: DECKS,
      grid: ridge,
      terrain: ridge,
      camera: { ...SOUTH, zoom: 16, pitch: 70 }
    });
    await stand(behind, [bridge()]);
    expect(what(behind, ...ROOF)).toBeNull();
    // it is there: with no ground to hide it, the pick finds it
    expect(behind.layer!.pick(...behind.screen(...ROOF), null)).toEqual({ kind: 'deck' });
  });

  it('comes back after a lost context, and goes when the map goes flat', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const m = await mountDecks({ decks: DECKS, camera: TOP });
    await stand(m, [bridge()]);
    await loseContext(m);
    expectRoofs(m, 'restored');
    expect(m.layer!.stats().decks).toBe(1);
    expectNear(deckAt(m), token('land'), 'the deck it replaces');
    m.ground.fail('gone');
    await m.settle();
    for (const heightM of [15, 10]) {
      expectNear(m.pixelAt(ROOF[0], heightM), token('land'), `flat, ${heightM} m`);
      expect(m.layer!.pick(...m.screen(ROOF[0], heightM), null)).toBeNull();
    }
    expect(m.layer!.stats().decks).toBe(0);
  });

  it('asks for no model the dataset has no deck of', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const m = await mountDecks({ decks: DECKS, camera: TOP });
    const load = vi.fn(() => loadGlb(twoBoxesUrl));
    await stand(m, [bridge({ load })], new Set(['another']));
    expect(load).not.toHaveBeenCalled();
    expect([m.layer!.stats().decks, count(m)]).toEqual([2, 0]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('a model whose programs fail leaves its decks and warns once', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const m = await mountDecks({ decks: DECKS, camera: TOP });
    vi.spyOn(m.layer!, 'prepareThin').mockImplementation(() => {
      throw new Error('link');
    });
    const b = new BridgeBuilder();
    b.part('cable', 'cable').tube(
      [
        [0, 0, 10],
        [100, 0, 10]
      ],
      0.462
    );
    const thin = b.finish();
    expect(thin.thin.axis.some((x) => x !== 0)).toBe(true);
    await stand(m, [bridge({ load: async () => thin })]);
    expect(warn.mock.calls).toEqual([['map structures: test-bridge: link; its decks stay']]);
    expect([m.layer!.stats().decks, count(m)]).toEqual([2, 0]);
  });

  it('a builder that throws leaves its decks and warns once', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const m = await mountDecks({ decks: DECKS, camera: TOP });
    await stand(m, [bridge({ load: () => Promise.reject(new Error('no size')) })]);
    expect(warn.mock.calls).toEqual([['map structures: test-bridge: no size; its decks stay']]);
    expect([m.layer!.stats().decks, count(m)]).toEqual([2, 0]);
  });
});
