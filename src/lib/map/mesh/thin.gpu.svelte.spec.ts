// GPU tests of a bridge model's thin parts: bars of a BridgeBuilder on the mesh layer's map, kept a
// least width on the screen, the faint ones drawn by real width over drawn width.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BridgeBuilder, type BridgeMesh, type PartKind } from '../bridges/parts';
import {
  AT,
  lit,
  mountDecks,
  UP,
  type DeckMap,
  type Rgb,
  type Scene
} from '../decks/test/deck-map';
import { metersPerPixel } from '../height/labels';
import { timelineLookups } from '../fixtures/timeline-lookups';
import { deckThrough } from '../test/decks';
import { offset } from '../test/hill-grid';
import type { CameraFrame } from '../types';
import twoBoxesUrl from './fixtures/two-boxes.glb?url';
import { loadGlb } from './glb';
import type { ModelMesh } from './lot-control';
import { tokenRgb } from './look';
import { placeInstance } from './models';
import { MODEL_STRUCTURE_BIT } from './sim-buildings';
import { loseContext } from './test/gpu-map';
import { B, bigCell, SIM_CENTRE } from './test/sim-cells';

afterEach(() => vi.restoreAllMocks());

const FAR: CameraFrame = { center: AT, zoom: 12, pitch: 0, bearing: 0 };
const NEAR: CameraFrame = { ...FAR, zoom: 17 };
const [CABLE_M, ROPE_M] = [0.924, 5];

const mount = (o: Partial<Scene> = {}) =>
  mountDecks({ decks: [], camera: FAR, antialias: true, ...o });

interface Bar {
  kind: PartKind;
  acrossM: number;
  deepM?: number;
  zM?: number;
  northM?: number;
  westM?: number;
  eastM?: number;
}
/** Bars lying east to west, 400 m long, at z 60 unless told. */
function bars(...all: Bar[]): BridgeMesh {
  const b = new BridgeBuilder();
  all.forEach((bar, i) => {
    const { kind, acrossM, deepM = acrossM, zM = 60 } = bar;
    const { northM = 0, westM = -200, eastM = 200 } = bar;
    b.part(`bar ${i}`, kind).bar(
      [
        [westM, northM, zM],
        [eastM, northM, zM]
      ],
      acrossM,
      deepM
    );
  });
  return b.finish();
}
const CABLE = bars({ kind: 'cable', acrossM: CABLE_M });
const ROPE = bars({ kind: 'rope', acrossM: ROPE_M });

let placed = 0;
/** The mesh on the map as a bridge's made model; returns the undo. */
async function put(
  m: DeckMap,
  mesh: ModelMesh,
  { scale = 1, at = AT } = {}
): Promise<() => Promise<void>> {
  const { control, models } = m.runtime;
  if (mesh.thin) m.layer!.prepareThin();
  const model = control.registerModel(mesh);
  const instance = placeInstance(at, { scale }, MODEL_STRUCTURE_BIT, { baseM: 0, footM: 0 });
  models.put(model, `s:${placed++}`, instance);
  await m.settle();
  return async () => {
    control.unregisterModel(model);
    await m.settle();
  };
}

const LAND = tokenRgb('light', 'land').map((v) => Math.round(v * 255)) as Rgb;
const EXISTING = lit('existing', UP);
const diff = (a: Rgb, b: Rgb) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));
/** How far a colour has gone from one to another: 0 to 1. */
function gone(at: Rgb, from: Rgb, to: Rgb): number {
  const way = to.map((v, i) => v - from[i]);
  const dot = (a: number[]) => a.reduce((sum, v, i) => sum + v * way[i], 0);
  return dot(at.map((v, i) => v - from[i])) / dot(way);
}

const glOf = (m: DeckMap) => m.map.getCanvas().getContext('webgl2') as WebGL2RenderingContext;
/** The canvas's middle pixel column, from the top. */
function column(m: DeckMap): Rgb[] {
  const { drawingBufferWidth: w, drawingBufferHeight: h } = glOf(m);
  const all = m.pixels();
  return Array.from({ length: h }, (_, row) => {
    const at = 4 * ((h - 1 - row) * w + Math.floor(w / 2));
    return [all[at], all[at + 1], all[at + 2]];
  });
}
/** The drawn width of a bar from above, device pixels. */
const across = (m: DeckMap) =>
  column(m).reduce((sum, pixel) => sum + gone(pixel, LAND, EXISTING), 0);
/** The share of the canvas's pixels that differ. */
function changed(a: Uint8Array, b: Uint8Array): number {
  let pixels = 0;
  for (let i = 0; i < a.length; i += 4)
    if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]) pixels++;
  return pixels / (a.length / 4);
}
/** Loses the context as the first of the thin programs goes in; the call tells of its return. */
function loseWhileCompiling(m: DeckMap): () => Promise<void> | null {
  const gl = glOf(m);
  const source = gl.shaderSource.bind(gl);
  let back: Promise<void> | null = null;
  vi.spyOn(gl, 'shaderSource').mockImplementation((shader, text) => {
    if (text.includes('#define THIN')) back ??= loseContext(m);
    source(shader, text);
  });
  return () => back;
}
const expectWithin = (got: number, want: number, by: number) =>
  expect(Math.abs(got - want), `${got} for ${want}`).toBeLessThanOrEqual(by);

describe('the thin parts of a model', () => {
  it('a cable is 1.5 pixels wide from far away', async () => {
    const m = await mount();
    await put(m, CABLE);
    expectWithin(across(m), 1.5, 0.4);
  });

  it('and its own width from near', async () => {
    // a tall canvas puts the camera 1,400 m up: over a small one the cable's 60 m would widen it
    const m = await mount({ camera: { ...FAR, zoom: 18 }, size: [64, 4000] });
    await put(m, CABLE);
    expectWithin(across(m), CABLE_M / metersPerPixel(18), 0.5);
  });

  it('counts the least width in device pixels', async () => {
    const m = await mount({ pixelRatio: 2 });
    expect(glOf(m).drawingBufferHeight).toBe(2 * m.map.getCanvas().clientHeight);
    await put(m, CABLE);
    expectWithin(across(m), 1.5, 0.4);
  });

  it('a rope is as light as it is thin', async () => {
    const m = await mount();
    await put(m, ROPE);
    expectWithin(across(m), ROPE_M / metersPerPixel(12), 0.1);
    const darkest = Math.max(...column(m).map((pixel) => gone(pixel, LAND, EXISTING)));
    expect(darkest).toBeGreaterThan(0.05);
    expect(darkest).toBeLessThan(0.5);
  });

  /**
   * Down the middle column, where the faint part shows: between what is under it and its own colour,
   * as far on the way as the same part goes over the ground, and 3 levels or more from that mix.
   */
  function expectMixed(under: Rgb[], drawn: Rgb[], overGround: Rgb[]): void {
    const rows = drawn.flatMap((pixel, row) => (diff(pixel, under[row]) > 0 ? [row] : []));
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      const share = gone(drawn[row], under[row], EXISTING);
      expect(share).toBeGreaterThan(0);
      expect(share).toBeLessThan(1);
      expect(diff(drawn[row], overGround[row])).toBeGreaterThanOrEqual(3);
      const alike = gone(overGround[row], LAND, EXISTING);
      const mixed = under[row].map((v, i) => v + alike * (EXISTING[i] - v)) as Rgb;
      expect(diff(drawn[row], mixed), `${drawn[row]} for ${mixed}`).toBeLessThanOrEqual(1.5);
    }
  }

  it('a faint part over a deck mixes with the deck', async () => {
    const truss = bars({ kind: 'truss', acrossM: ROPE_M });
    const bare = await mount();
    await put(bare, truss);
    const ends: [number, number][] = [
      [-150, 0],
      [150, 0]
    ];
    const m = await mount({ decks: [deckThrough(ends, { at: AT, topM: 20, halfM: 60 })] });
    const before = column(m);
    await put(m, truss);
    expectMixed(before, column(m), column(bare));
  });

  it('a faint part over a simulated building mixes with the building', async () => {
    const rope = bars({ kind: 'rope', acrossM: 0.5 });
    const m = await mount({ camera: { ...FAR, center: SIM_CENTRE, zoom: 15 } });
    const undo = await put(m, rope, { at: SIM_CENTRE });
    const overGround = column(m);
    await undo();
    const { simBuildings } = m.runtime;
    simBuildings.setClock({ day: B + 5, theme: 'light', pulse: null });
    simBuildings.setTimelineCell(bigCell(40), timelineLookups);
    await expect.poll(() => simBuildings.pending).toBe(0);
    await m.settle();
    expect(m.layer!.stats().simCellsDrawn).toBe(1);
    const before = column(m);
    await put(m, rope, { at: SIM_CENTRE });
    expectMixed(before, column(m), overGround);
  });

  it.each([
    ['the nearer first', [60, 59]],
    ['the farther first', [59, 60]]
  ])('of two faint parts one over the other only the nearer shows, %s', async (_, heights) => {
    const m = await mount();
    const undo = await put(m, ROPE);
    const alone = column(m);
    await undo();
    await put(m, bars(...heights.map((zM): Bar => ({ kind: 'rope', acrossM: ROPE_M, zM }))));
    const both = column(m);
    expect(Math.max(...alone.map((pixel) => diff(pixel, LAND)))).toBeGreaterThan(2);
    both.forEach((pixel, row) => expect(diff(pixel, alone[row])).toBeLessThanOrEqual(2));
  });

  it('a truss behind a rope shows through it', async () => {
    const m = await mount();
    const rope: Bar = { kind: 'rope', acrossM: ROPE_M };
    // so wide that it lies evenly under the rope, and faint as it is flat
    const truss: Bar = { kind: 'truss', acrossM: 150, deepM: ROPE_M, zM: 40 };
    const undoRope = await put(m, bars(rope));
    const ropeAlone = column(m);
    await undoRope();
    const undoTruss = await put(m, bars(truss));
    const trussAlone = column(m);
    await undoTruss();
    await put(m, bars(rope, truss));
    expectMixed(trussAlone, column(m), ropeAlone);
  });

  it('draws nearer solid parts over faint ones', async () => {
    const m = await mount();
    const b = new BridgeBuilder();
    b.part('rope', 'rope').bar(
      [
        [-200, 0, 60],
        [200, 0, 60]
      ],
      ROPE_M,
      ROPE_M
    );
    b.part('box', 'solid').box([-60, 60], [-60, 60], [80, 100]);
    await put(m, b.finish());
    expect(diff(m.pixelAt(AT, 100), EXISTING)).toBeLessThanOrEqual(2);
  });

  it('a bar that passes the camera stays narrow', async () => {
    // the camera is 73 m up and 200 m west of the middle: over the bar, whose west end is behind
    const camera = { center: offset(100, 0, AT), zoom: 18, pitch: 70, bearing: 90 };
    const m = await mount({ camera, size: [600, 600] });
    const without = m.pixels();
    const acrossM = 0.05;
    const [westM, eastM] = [-3100, 450];
    await put(m, bars({ kind: 'cable', acrossM, westM, eastM }));
    // so thin that at either end's distance from the camera it is under its least width
    const [behind, ahead] = [westM, eastM].map((e) => m.centreMultiple(offset(e, 0, AT), 60));
    expect(behind).toBeLessThan(0);
    expect(ahead).toBeGreaterThan(0);
    for (const far of [-behind, ahead])
      expect(1.5 * metersPerPixel(18) * far).toBeGreaterThan(2 * acrossM);
    const share = changed(without, m.pixels());
    expect(share).toBeGreaterThan(0.002);
    expect(share).toBeLessThan(0.05);
  });

  it('leaves a model beside it as it was', async () => {
    const m = await mount({ camera: NEAR });
    const undo = await put(m, await loadGlb(twoBoxesUrl), { scale: 10 });
    const alone = m.pixels();
    await put(
      m,
      bars(
        { kind: 'cable', acrossM: CABLE_M, northM: 900 },
        { kind: 'rope', acrossM: ROPE_M, northM: 950 }
      )
    );
    expect(m.layer!.stats().structures).toBe(2);
    expect(changed(alone, m.pixels())).toBe(0);
    await undo();
    expect(changed(alone, m.pixels())).toBeGreaterThan(0);
  });

  it('a plain model keeps the programs it has without thin parts on the map', async () => {
    const sources = vi.spyOn(WebGL2RenderingContext.prototype, 'shaderSource');
    const thinSources = () => sources.mock.calls.filter(([, text]) => /#define THIN/.test(text));
    const m = await mount({ camera: NEAR });
    const boxes = await loadGlb(twoBoxesUrl);
    await put(m, boxes, { scale: 10 });
    const gl = glOf(m);
    const draw = gl.drawElementsInstanced.bind(gl);
    let programs: (WebGLProgram | null)[] = [];
    vi.spyOn(gl, 'drawElementsInstanced').mockImplementation((mode, count, ...rest) => {
      if (count === boxes.indices.length) programs.push(gl.getParameter(gl.CURRENT_PROGRAM));
      draw(mode, count, ...rest);
    });
    /** What draws the plain model, in a frame and in a pick. */
    const drawnWith = async () => {
      programs = [];
      await m.frame();
      m.layer!.pick(128, 128, null);
      return programs;
    };
    const alone = await drawnWith();
    expect(alone).toHaveLength(2);
    expect(sources).toHaveBeenCalled();
    expect(thinSources()).toEqual([]);
    expect(CABLE.indices.length).not.toBe(boxes.indices.length);
    await put(m, CABLE);
    expect(thinSources().length).toBeGreaterThan(0);
    const beside = await drawnWith();
    expect(beside).toHaveLength(2);
    beside.forEach((program, i) => expect(program === alone[i], `draw ${i}`).toBe(true));
  });

  it('a press on the widened part finds the bridge', async () => {
    const m = await mount();
    const [x, y] = m.screen(AT, 60);
    const press = (downPx: number) => m.layer!.pick(x, y + downPx, null);
    const offsets = [-3, -0.6, 0.6, 3];
    const before = offsets.map(press);
    expect(before[1]).not.toEqual({ kind: 'deck' });
    await put(m, CABLE);
    const deck = { kind: 'deck' };
    expect(offsets.map(press)).toEqual([before[0], deck, deck, before[3]]);
  });

  it('faint parts take the new theme', async () => {
    const m = await mount();
    await put(m, ROPE);
    const dark = lit('existing', UP, { theme: 'dark' });
    const light = m.pixelAt(AT, 60);
    m.layer!.setTheme('dark');
    await m.settle();
    expect(gone(m.pixelAt(AT, 60), light, dark)).toBeGreaterThan(0.05);
  });

  it('draws the thin parts again after a lost context', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const m = await mount();
    const land = m.pixels();
    await put(
      m,
      bars({ kind: 'cable', acrossM: CABLE_M }, { kind: 'rope', acrossM: ROPE_M, northM: 200 })
    );
    const drawn = m.pixels();
    expect(changed(land, drawn)).toBeGreaterThan(0);
    await loseContext(m);
    expect(changed(drawn, m.pixels())).toBe(0);
    expect(m.layer!.stats().structures).toBe(1);
  });

  it.each([
    ['are first made', false],
    ['are made again', true]
  ])('a context lost while their programs %s costs nothing', async (_, again) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const both = bars(
      { kind: 'cable', acrossM: CABLE_M },
      { kind: 'rope', acrossM: ROPE_M, northM: 200 }
    );
    const whole = await mount();
    await put(whole, both);
    const drawn = whole.pixels();
    const m = await mount();
    const land = m.pixels();
    if (again) await put(m, both);
    const lost = loseWhileCompiling(m);
    await (again ? loseContext(m) : put(m, both));
    expect(lost()).not.toBeNull();
    await lost();
    expect(changed(land, m.pixels())).toBeGreaterThan(0);
    expect(changed(drawn, m.pixels())).toBe(0);
    expect(m.layer!.stats().structures).toBe(1);
    const ours = warn.mock.calls.map(String).filter((w) => w.startsWith('map structures: '));
    expect(ours).toEqual([]);
  });

  it('warns once when their programs fail after a lost context, and draws the rest', async () => {
    const m = await mount({ camera: NEAR });
    await put(m, await loadGlb(twoBoxesUrl), { scale: 10 });
    const boxes = m.pixels();
    await put(m, bars({ kind: 'cable', acrossM: CABLE_M }, { kind: 'rope', acrossM: ROPE_M }));
    expect(changed(boxes, m.pixels())).toBeGreaterThan(0);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const gl = glOf(m);
    const source = gl.shaderSource.bind(gl);
    vi.spyOn(gl, 'shaderSource').mockImplementation((shader, text) =>
      source(shader, text.includes('#define THIN') ? `${text}\nnot glsl;` : text)
    );
    await loseContext(m);
    await m.frame();
    const ours = warn.mock.calls.map(String).filter((w) => w.startsWith('map structures: '));
    expect(ours).toHaveLength(1);
    expect(ours[0]).toMatch(/; bridges are not drawn$/);
    expect(changed(boxes, m.pixels())).toBe(0);
    expect(m.layer!.stats().structures).toBe(1);
    expect(() => m.layer!.prepareThin()).toThrow(/THIN/);
  });

  it('draws none on a map gone flat', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const m = await mount();
    await put(m, bars({ kind: 'cable', acrossM: CABLE_M }, { kind: 'rope', acrossM: ROPE_M }));
    expect(m.layer!.stats().structures).toBe(1);
    m.ground.fail('gone');
    await m.settle();
    for (const pixel of column(m)) expect(diff(pixel, LAND)).toBe(0);
    expect(m.layer!.stats().structures).toBe(0);
  });

  it('draws no made model while told not to', async () => {
    const m = await mount();
    const land = m.pixels();
    await put(m, bars({ kind: 'cable', acrossM: CABLE_M }, { kind: 'rope', acrossM: ROPE_M }));
    const drawn = m.pixels();
    m.layer!.setStructures(false);
    await m.settle();
    expect(changed(land, m.pixels())).toBe(0);
    expect(m.layer!.stats().structures).toBe(0);
    m.layer!.setStructures(true);
    await m.settle();
    expect(changed(drawn, m.pixels())).toBe(0);
  });

  /** Each call of a frame: its indices, and whether it writes colour and blends. */
  type Draw = [from: number, count: number, look: 'solid' | 'depth' | 'blended'];
  function drawsOf(gl: WebGL2RenderingContext): Draw[] {
    const calls: Draw[] = [];
    const draw = gl.drawElementsInstanced.bind(gl);
    vi.spyOn(gl, 'drawElementsInstanced').mockImplementation((mode, count, type, from, n) => {
      const [colour] = gl.getParameter(gl.COLOR_WRITEMASK) as boolean[];
      const look = gl.getParameter(gl.BLEND) ? 'blended' : 'solid';
      calls.push([from / 4, count, colour ? look : 'depth']);
      draw(mode, count, type, from, n);
    });
    return calls;
  }

  // a bar is 36 indices
  it.each<[string, PartKind[][], Draw[]]>([
    [
      'the trusses, then the ropes',
      [['rope', 'cable', 'truss']],
      [
        [0, 36, 'solid'],
        [36, 36, 'depth'],
        [36, 36, 'blended'],
        [72, 36, 'depth'],
        [72, 36, 'blended']
      ]
    ],
    [
      'trusses alone',
      [['cable', 'truss']],
      [
        [0, 36, 'solid'],
        [36, 36, 'depth'],
        [36, 36, 'blended']
      ]
    ],
    [
      'ropes alone',
      [['rope', 'rope']],
      [
        [0, 72, 'depth'],
        [0, 72, 'blended']
      ]
    ],
    ['no faint part', [['cable']], [[0, 36, 'solid']]],
    [
      'the trusses of two models before the ropes of either',
      [
        ['truss', 'rope'],
        ['truss', 'truss', 'rope']
      ],
      [
        [0, 36, 'depth'],
        [0, 72, 'depth'],
        [0, 36, 'blended'],
        [0, 72, 'blended'],
        [36, 36, 'depth'],
        [72, 36, 'depth'],
        [36, 36, 'blended'],
        [72, 36, 'blended']
      ]
    ]
  ])('draws %s, the depth of each first', async (_, models, wanted) => {
    const m = await mount();
    for (const kinds of models)
      await put(m, bars(...kinds.map((kind, i): Bar => ({ kind, acrossM: 1, northM: 90 * i }))));
    const calls = drawsOf(glOf(m));
    await m.frame();
    expect(calls).toEqual(wanted);
  });

  it.each([
    ['trusses', 1],
    ['ropes', 2]
  ])('writes colour again where the depth of the %s fails', async (_, failing) => {
    const m = await mount();
    const render = vi.spyOn(m.layer!, 'render');
    await put(m, bars({ kind: 'truss', acrossM: 1 }, { kind: 'rope', acrossM: 1 }));
    const [, input] = render.mock.lastCall!;
    const gl = glOf(m);
    const stateOf = () =>
      [gl.COLOR_WRITEMASK, gl.BLEND, gl.DEPTH_WRITEMASK, gl.DEPTH_FUNC].map((name) =>
        gl.getParameter(name)
      );
    const all = [true, true, true, true];
    render.mockRestore();
    m.layer!.render(gl, input);
    expect(stateOf()).toEqual([all, false, true, gl.LEQUAL]);
    const draw = gl.drawElementsInstanced.bind(gl);
    let depths = 0;
    vi.spyOn(gl, 'drawElementsInstanced').mockImplementation((...args) => {
      const [colour] = gl.getParameter(gl.COLOR_WRITEMASK) as boolean[];
      if (!colour && ++depths === failing) throw new Error('no depth');
      draw(...args);
    });
    expect(() => m.layer!.render(gl, input)).toThrow('no depth');
    expect(depths).toBe(failing);
    expect(gl.getParameter(gl.COLOR_WRITEMASK)).toEqual(all);
  });

  it('a model with no row is not drawn for ghosts', async () => {
    const m = await mount({ camera: NEAR });
    const boxes = await loadGlb(twoBoxesUrl);
    const thin = bars({ kind: 'cable', acrossM: CABLE_M }, { kind: 'rope', acrossM: ROPE_M });
    await put(m, boxes, { scale: 10 });
    await put(m, thin);
    const draws = vi.spyOn(glOf(m), 'drawElementsInstanced');
    const inOrder = (calls: number[][]) => calls.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    /** Index count and first byte of each call of the frame. */
    const drawnBy = async (act: () => unknown) => {
      draws.mockClear();
      await act();
      return inOrder(draws.mock.calls.map(([, count, , from]) => [count, from]));
    };
    const { faintFrom } = thin.thin;
    expect(await drawnBy(() => m.frame())).toEqual(
      inOrder([
        [boxes.indices.length, 0],
        [faintFrom, 0],
        // its depth, then its colour
        [thin.indices.length - faintFrom, 4 * faintFrom],
        [thin.indices.length - faintFrom, 4 * faintFrom]
      ])
    );
    expect(await drawnBy(() => m.layer!.pick(128, 128, null))).toEqual(
      inOrder([
        [boxes.indices.length, 0],
        [thin.indices.length, 0]
      ])
    );
  });
});
