// GPU test of LotLooksLayer: a standalone deck over a 128×128 canvas, top-down. Each sampled
// pixel must match the CPU reference (`lookShown`, `flatShown`, `markShown`): a look draws in its
// colours only on its days, and a mark stands in for a flat look below MARK_ZOOM.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Deck, MapView, type Layer, type MapViewState } from '@deck.gl/core';
import { SolidPolygonLayer } from '@deck.gl/layers';
import { LotLooksLayer } from './lot-looks-layer';
import { LOOK_MARK_COLOURS, markShape } from './look-mark-layer';
import { SAND_DOT_STEP_M } from './sand-dots-extension';
import { UNBUILT_DASH_M, UNBUILT_GAP_M, lookGeometry } from './lot-looks';
import { TAG_PILL_H_PX, TAG_STEM_PX } from './lot-looks-layer';
import { FTF_M, GROUND_FTF_M } from '$lib/generator/constants';
import { MARK_ZOOM, TAG_MIN_ZOOM, flatShown, lookShown, markShown } from './look-state';
import type { TimelineClock } from './types';
import { TOKENS, hexToRgba, type TokenName } from '../palette';
import {
  LOT_LOOK,
  SHARED_BUILDING_MARK,
  type LotLookKind,
  type LotLooks,
  type Theme
} from '../types';
import { lotLooksOf, ringMean, squareLot, type Ring } from '../test/lot-looks';
import type { Day } from '$lib/timelapse/time';
import { M_PER_DEG_LAT, M_PER_DEG_LNG } from '$lib/plan/geometry';

const CW = 128;
const CH = 128;
const CENTRE: [number, number] = [-122.42, 37.77];
/** The clear colour (opaque magenta): unlike every look token, so "nothing drawn" is visible. */
const BG: Rgb = [255, 0, 255];
/** Per-channel tolerance (0–255) for opaque pixels. */
const TOL = 2;

type Rgb = [number, number, number];
const tok = (theme: Theme, name: TokenName): Rgb =>
  hexToRgba(TOKENS[theme][name]).slice(0, 3) as Rgb;

const VIEW_STATE: MapViewState = {
  longitude: CENTRE[0],
  latitude: CENTRE[1],
  zoom: 16,
  pitch: 0,
  bearing: 0
};

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));

/** A `sideM` square centred `dxM` east of the centre. */
const lotAt = (sideM: number, dxM = 0): Ring =>
  squareLot(CENTRE, sideM, dxM - sideM / 2, -sideM / 2);

describe('LotLooksLayer on the GPU', () => {
  let canvas: HTMLCanvasElement;
  let deck: Deck<MapView>;
  let gl: WebGL2RenderingContext;
  const errors: Error[] = [];
  const clock: TimelineClock = { day: 0, theme: 'light', pulse: null };

  function lots(looks: LotLooks, theme: Theme = 'light'): LotLooksLayer {
    return new LotLooksLayer({ geometry: lookGeometry(looks), clock, theme });
  }

  function linkStatuses(): string[] {
    const live = (
      deck as unknown as { layerManager: { getLayers(): Layer[] } }
    ).layerManager.getLayers();
    return live.flatMap((l) =>
      l.getModels().map((m) => String((m.pipeline as { linkStatus?: string }).linkStatus))
    );
  }

  /** Sets the layer, then waits a frame at a time until deck has initialised and linked it. */
  async function show(layer: Layer, under: Layer[] = [], over: Layer[] = []) {
    deck.setProps({ layers: [...under, layer, ...over] });
    const live = () =>
      (deck as unknown as { layerManager: { getLayers(): Layer[] } }).layerManager.getLayers();
    const ready = () =>
      live().includes(layer) &&
      layer.state != null &&
      live().some((l) => l.getModels().length > 0) &&
      !linkStatuses().includes('pending');
    for (let i = 0; i < 200 && !ready(); i++) {
      deck.redraw('link');
      await nextFrame();
    }
    expect(ready()).toBe(true);
    await nextFrame();
  }

  async function zoomTo(zoom: number, pitch = 0) {
    deck.setProps({ viewState: { ...VIEW_STATE, zoom, pitch } });
    deck.redraw('zoom');
    await nextFrame();
  }

  function render(day: Day, theme: Theme = 'light') {
    clock.day = day;
    clock.theme = theme;
    deck.redraw('test');
  }

  beforeAll(async () => {
    canvas = document.createElement('canvas');
    canvas.width = CW;
    canvas.height = CH;
    canvas.style.width = `${CW}px`;
    canvas.style.height = `${CH}px`;
    document.body.appendChild(canvas);
    await new Promise<void>((resolve) => {
      let loaded = false;
      deck = new Deck<MapView>({
        canvas,
        width: CW,
        height: CH,
        useDevicePixels: false,
        deviceProps: {
          webgl: { preserveDrawingBuffer: true },
          onError: (e: Error) => {
            errors.push(e);
          }
        },
        views: new MapView({ clear: true, clearColor: [...BG, 255] }),
        viewState: VIEW_STATE,
        controller: false,
        layers: [],
        onError: (e) => {
          errors.push(e);
        },
        onLoad: () => {
          loaded = true;
        },
        onAfterRender: () => {
          if (loaded) resolve();
        }
      });
    });
    gl = canvas.getContext('webgl2') as WebGL2RenderingContext;
  });

  afterAll(() => {
    deck?.finalize();
    canvas?.remove();
  });

  /** A lng/lat point in canvas px (top-left origin). */
  const px = (p: [number, number], z = 0) => deck.getViewports()[0].project([...p, z]);

  /** The pixel holding canvas point (x, y) (top-left origin). */
  function readAt(x: number, y: number): Rgb {
    const out = new Uint8Array(4);
    gl.readPixels(Math.floor(x), CH - 1 - Math.floor(y), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, out);
    return [out[0], out[1], out[2]];
  }
  const at = (p: [number, number], dx = 0, dy = 0) => {
    const [x, y] = px(p);
    return readAt(x + dx, y + dy);
  };

  /** Every pixel of the canvas, top-left origin, as [x, y, rgb]. */
  function pixels(): [number, number, Rgb][] {
    const buf = new Uint8Array(CW * CH * 4);
    gl.readPixels(0, 0, CW, CH, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    const out: [number, number, Rgb][] = [];
    for (let row = 0; row < CH; row++)
      for (let x = 0; x < CW; x++) {
        const i = 4 * (row * CW + x);
        out.push([x, CH - 1 - row, [buf[i], buf[i + 1], buf[i + 2]]]);
      }
    return out;
  }
  /** Bounding box [x0, y0, x1, y1] (inclusive, top-left origin) of every non-BG pixel. */
  function drawnBox(): number[] | null {
    let box: number[] | null = null;
    for (const [x, y, c] of pixels()) {
      if (near(c, BG, TOL)) continue;
      box = box
        ? [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x), Math.max(box[3], y)]
        : [x, y, x, y];
    }
    return box;
  }

  const near = (got: Rgb, want: Rgb, tol = TOL) =>
    Math.max(...got.map((v, i) => Math.abs(v - want[i]))) <= tol;
  const check = (label: string, got: Rgb, want: Rgb, tol = TOL) =>
    near(got, want, tol)
      ? `${label}: ok`
      : `${label}: got rgb(${got.join(',')}) want rgb(${want.map(Math.round).join(',')})`;
  const dist = (a: Rgb, b: Rgb) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

  it.each(['light', 'dark'] as const)(
    'draws a before outline only on its days and a mark instead when zoomed out (%s)',
    async (theme) => {
      const ring = lotAt(40);
      const centre = ringMean(ring);
      // The middle of the lot's west edge.
      const west: [number, number] = [ring[0][0], centre[1]];
      const looks = lotLooksOf([
        { kind: LOT_LOOK.before, ring, from: 100, to: 200 },
        { kind: LOT_LOOK.mark, ring, from: 100, to: 200, markOf: LOT_LOOK.before }
      ]);
      const before = tok(theme, 'look-before');
      const got: string[] = [];
      const want: string[] = [];
      await zoomTo(16);
      await show(lots(looks, theme));
      for (const day of [99, 100, 199, 200]) {
        render(day, theme);
        const on = lookShown(100, 200, day) && flatShown(LOT_LOOK.before, 16);
        got.push(check(`z16 day ${day} edge`, at(west), on ? before : BG));
        // An outline: the lot's middle stays clear, and no mark at z16.
        got.push(check(`z16 day ${day} middle`, at(centre), BG));
        want.push(`z16 day ${day} edge: ok`, `z16 day ${day} middle: ok`);
      }
      expect(got).toEqual(want);

      // Zoomed out: the mark, a small hollow square at the anchor, in place of the outline.
      await zoomTo(15);
      render(150, theme);
      expect(markShown(15)).toBe(true);
      expect(flatShown(LOT_LOOK.before, 15)).toBe(false);
      expect(check('z15 mark middle', at(centre), BG)).toBe('z15 mark middle: ok');
      expect(check('z15 mark corner', at(centre, 4.5, 4.5), before)).toBe('z15 mark corner: ok');
      const box = drawnBox()!;
      const [cx, cy] = px(centre);
      expect(box[2] - box[0]).toBeLessThanOrEqual(16);
      expect(Math.abs((box[0] + box[2]) / 2 - cx)).toBeLessThanOrEqual(1.5);
      expect(Math.abs((box[1] + box[3]) / 2 - cy)).toBeLessThanOrEqual(1.5);
      render(200, theme);
      expect(drawnBox()).toBeNull();
      // At the gate itself the mark goes and the outline returns.
      await zoomTo(MARK_ZOOM);
      render(150, theme);
      expect(check('gate middle', at(centre), BG)).toBe('gate middle: ok');
      expect(check('gate edge', at(west), before)).toBe('gate edge: ok');
      await zoomTo(16);
      expect(errors).toEqual([]);
    }
  );

  it.each(['light', 'dark'] as const)(
    'draws tape, sand and slab in their colours (%s)',
    async (theme) => {
      await zoomTo(16);
      // Three 24 m lots across the canvas (0.94 m a px at z16: about 25 px each).
      const tape = lotAt(24, -36);
      const sand = lotAt(24, 0);
      const slab = lotAt(24, 36);
      const looks = lotLooksOf([
        { kind: LOT_LOOK.demolition, ring: tape, from: 0, to: 100 },
        { kind: LOT_LOOK.cleared, ring: sand, from: 0, to: 100 },
        { kind: LOT_LOOK.slab, ring: slab, from: 0, to: 100 }
      ]);
      await show(lots(looks, theme));
      render(50, theme);

      // Tape: along the west edge every pixel is the tape's yellow or its dark base, both shown.
      const tapeY = tok(theme, 'look-tape');
      const tapeK = tok(theme, 'look-tape-dark');
      const [tx] = px(tape[0]);
      const [, ty0] = px(tape[1]); // north (top)
      const [, ty1] = px(tape[0]); // south
      let yellow = 0;
      let dark = 0;
      let blend = 0;
      for (let y = Math.ceil(ty0) + 3; y < ty1 - 3; y++) {
        const c = readAt(tx, y);
        if (near(c, tapeY)) yellow++;
        else if (near(c, tapeK)) dark++;
        // The edge between a dash and its base, antialiased: a mix of the two, never BG.
        else if (dist(c, BG) > Math.min(dist(c, tapeY), dist(c, tapeK))) blend++;
        else expect.fail(`tape pixel at ${y}: rgb(${c.join(',')})`);
      }
      expect(yellow).toBeGreaterThan(3);
      expect(dark).toBeGreaterThan(3);
      expect(blend).toBeLessThan(yellow + dark);
      expect(check('tape middle', at(ringMean(tape)), BG)).toBe('tape middle: ok');

      // Sand: at z16 the dots are 2.3 px apart, faded into the sand so they cannot shimmer.
      const sandC = tok(theme, 'look-sand');
      const dotC = tok(theme, 'look-sand-dot');
      const [sx0, sy0] = px(sand[1]); // north-west
      const [sx1, sy1] = px(sand[3]); // south-east
      let inside = 0;
      for (const [x, y, c] of pixels()) {
        if (x < sx0 + 2 || x > sx1 - 2 || y < sy0 + 2 || y > sy1 - 2) continue;
        inside++;
        expect(dist(c, sandC), `sand at ${x},${y}`).toBeLessThan(0.25 * dist(sandC, dotC));
      }
      expect(inside).toBeGreaterThan(300);

      // Slab: a flat grey lot with its edge line.
      const [ex] = px(slab[0]);
      const mid = ringMean(slab);
      expect(check('slab middle', at(mid), tok(theme, 'look-stalled'))).toBe('slab middle: ok');
      expect(check('slab edge', readAt(ex, px(mid)[1]), tok(theme, 'look-stalled-edge'))).toBe(
        'slab edge: ok'
      );

      render(100, theme);
      expect(drawnBox()).toBeNull();
      expect(errors).toEqual([]);
    }
  );

  it.each(['light', 'dark'] as const)(
    "lays the sand's dots from the record's anchor, 2.2 m apart and staggered (%s)",
    async (theme) => {
      // z17.5: 0.33 m a px, so the dots are 6.6 px apart and a dot is about 2 px across.
      await zoomTo(17.5);
      const ring = lotAt(30, 0);
      // An anchor off the lot's middle: the grid follows the anchor, not the ring.
      // As LotLooks keeps it: Float32.
      const anchor: [number, number] = [
        Math.fround(CENTRE[0] + 0.37 / M_PER_DEG_LNG),
        Math.fround(CENTRE[1] - 0.61 / M_PER_DEG_LAT)
      ];
      const looks = lotLooksOf([{ kind: LOT_LOOK.cleared, ring, from: 0, to: 100, anchor }]);
      await show(lots(looks, theme));
      render(50, theme);
      const sandC = tok(theme, 'look-sand');
      const dotC = tok(theme, 'look-sand-dot');
      const step = SAND_DOT_STEP_M;
      const east = (p: [number, number], m: number, n: number): [number, number] => [
        p[0] + m / M_PER_DEG_LNG,
        p[1] + n / M_PER_DEG_LAT
      ];
      const isDot = (c: Rgb) => dist(c, dotC) < dist(c, sandC);
      const got: string[] = [];
      const want: string[] = [];
      for (const [m, n, dot] of [
        [0, 0, true],
        [step, 0, true],
        [-2 * step, 0, true],
        // Rows a step apart, offset by half a step.
        [step / 2, step, true],
        [-step / 2, -step, true],
        [0, 2 * step, true],
        // Between dots: sand.
        [step / 2, 0, false],
        [0, step, false],
        [step / 4, step / 2, false]
      ] as [number, number, boolean][]) {
        const c = at(east(anchor, m, n));
        got.push(`${m.toFixed(2)},${n.toFixed(2)} ${isDot(c) ? 'dot' : 'sand'}`);
        want.push(`${m.toFixed(2)},${n.toFixed(2)} ${dot ? 'dot' : 'sand'}`);
        if (!dot) expect(near(c, sandC), `sand at ${m},${n}`).toBe(true);
      }
      expect(got).toEqual(want);
      expect(errors).toEqual([]);
    }
  );

  it.each(['light', 'dark'] as const)(
    "draws each mark's shape, the look's own, so shape alone tells them apart (%s)",
    async (theme) => {
      await zoomTo(15);
      const kinds = [LOT_LOOK.before, LOT_LOOK.demolition, LOT_LOOK.cleared, LOT_LOOK.slab];
      // 40 m apart: about 21 px at z15.
      const anchors = kinds.map((_, i): [number, number] => [
        CENTRE[0] + (40 * i - 60) / M_PER_DEG_LNG,
        CENTRE[1]
      ]);
      const looks = lotLooksOf(
        kinds.map((markOf, i) => ({
          kind: LOT_LOOK.mark,
          ring: lotAt(20, 40 * i - 60),
          from: 0,
          to: 100,
          markOf,
          anchor: anchors[i]
        }))
      );
      await show(lots(looks, theme));
      render(50, theme);
      const colours = LOOK_MARK_COLOURS[theme];
      const rgb = (slot: keyof typeof colours): Rgb =>
        colours[slot].map((v) => Math.round(v * 255)) as Rgb;
      const silhouettes: string[] = [];
      for (let i = 0; i < kinds.length; i++) {
        const [cx, cy] = px(anchors[i]);
        const mask: string[] = [];
        let checked = 0;
        for (let y = Math.floor(cy) - 10; y <= Math.floor(cy) + 10; y++)
          for (let x = Math.floor(cx) - 10; x <= Math.floor(cx) + 10; x++) {
            // The pixel's centre about the anchor, y up; skip pixels a boundary crosses.
            const ox = x + 0.5 - cx;
            const oy = cy - (y + 0.5);
            const ref = markShape(kinds[i], ox, oy);
            const firm = [
              [0.3, 0],
              [-0.3, 0],
              [0, 0.3],
              [0, -0.3]
            ].every(([dx, dy]) => markShape(kinds[i], ox + dx, oy + dy) === ref);
            const c = readAt(x, y);
            if (firm) {
              checked++;
              const wantC = ref ? rgb(ref) : BG;
              expect(near(c, wantC, 3), `kind ${kinds[i]} at ${ox},${oy}: ${c} want ${wantC}`).toBe(
                true
              );
            }
            if (!near(c, BG, 40)) mask.push(`${x - Math.floor(cx)},${y - Math.floor(cy)}`);
          }
        expect(checked).toBeGreaterThan(250);
        silhouettes.push(mask.join(' '));
      }
      // The four silhouettes differ pairwise, colour aside.
      for (let a = 0; a < 4; a++)
        for (let b = a + 1; b < 4; b++) {
          const A = new Set(silhouettes[a].split(' '));
          const B = new Set(silhouettes[b].split(' '));
          const differ =
            [...A].filter((p) => !B.has(p)).length + [...B].filter((p) => !A.has(p)).length;
          expect(differ, `marks ${kinds[a]} and ${kinds[b]}`).toBeGreaterThan(15);
        }
      // Named features: before is hollow, tape a diamond (empty corners), cleared a disc, slab full.
      const centreOf = (i: number) => at(anchors[i]);
      const corner = (i: number) => at(anchors[i], 4.5, 4.5);
      expect(near(centreOf(0), BG)).toBe(true);
      expect(near(corner(0), rgb('before'))).toBe(true);
      expect(near(corner(1), BG)).toBe(true);
      expect(near(at(anchors[1], 0, -7.5), rgb('tapeEdge'), 3)).toBe(true);
      expect(near(at(anchors[2], 4.5, 4.5), BG)).toBe(true);
      expect(near(centreOf(2), rgb('sand'))).toBe(true);
      expect(near(centreOf(3), rgb('stalled'))).toBe(true);
      expect(near(corner(3), rgb('stalledEdge'))).toBe(true);
      expect(errors).toEqual([]);
    }
  );

  it('moved: true draws no sand, slab or floors; lines, marks and tags as before', async () => {
    await zoomTo(16);
    const tape = lotAt(24, -36);
    const sand = lotAt(24, 0);
    const slab = lotAt(24, 36);
    const floors = lotAt(12, 0);
    const looks = lotLooksOf([
      { kind: LOT_LOOK.demolition, ring: tape, from: 0, to: 100 },
      { kind: LOT_LOOK.cleared, ring: sand, from: 0, to: 100 },
      { kind: LOT_LOOK.slab, ring: slab, from: 0, to: 100 },
      { kind: LOT_LOOK.stalledFloors, ring: floors, from: 200, to: 300, topM: 10.7, floors: 3 },
      { kind: LOT_LOOK.mark, ring: sand, from: 0, to: 100, markOf: LOT_LOOK.cleared },
      // Off the sampled days: its sublayers exist, nothing of it draws.
      { kind: LOT_LOOK.tag, ring: slab, from: 200, to: 300, topM: 10, homes: 4 }
    ]);
    const subIds = () =>
      (deck as unknown as { layerManager: { getLayers(): Layer[] } }).layerManager
        .getLayers()
        .map((l) => l.id)
        .filter((id) => id.startsWith('timeline-lots-'))
        .map((id) => id.slice('timeline-lots-'.length))
        .filter((id) => !id.includes('-')) // the TextLayer's own sublayers
        .sort();
    const all = lots(looks);
    await show(all);
    expect(subIds()).toEqual(
      [
        'floorLines',
        'floors',
        'marks',
        'sand',
        'slabEdges',
        'slabs',
        'tagStems',
        'tags',
        'tapeBase',
        'tapeDashes'
      ].sort()
    );
    render(50);
    const slabMid = ringMean(slab);
    const [ex] = px(slab[0]);
    const edgeAt = () => readAt(ex, px(slabMid)[1]);
    const tapeAt = () => readAt(px(tape[0])[0], px(ringMean(tape))[1]);
    expect(check('deck sand', at(ringMean(sand), 1.1, 1.1), tok('light', 'look-sand'), 40)).toBe(
      'deck sand: ok'
    );
    expect(check('deck slab', at(slabMid), tok('light', 'look-stalled'))).toBe('deck slab: ok');
    const tapeBefore = tapeAt();
    expect(near(tapeBefore, BG)).toBe(false);

    // The mesh layer draws the sand, the slab and the stalled floors: deck has no such sublayer,
    // so its floors can no longer draw over a mesh ghost in front of them.
    const moved = all.clone({ moved: true });
    await show(moved);
    expect(subIds()).toEqual(
      ['floorLines', 'marks', 'slabEdges', 'tagStems', 'tags', 'tapeBase', 'tapeDashes'].sort()
    );
    render(50);
    expect(check('moved sand', at(ringMean(sand), 1.1, 1.1), BG)).toBe('moved sand: ok');
    expect(check('moved slab', at(slabMid), BG)).toBe('moved slab: ok');
    // The slab's edge and the tape stay deck's, drawn as before.
    expect(check('moved slab edge', edgeAt(), tok('light', 'look-stalled-edge'))).toBe(
      'moved slab edge: ok'
    );
    expect(check('moved tape', tapeAt(), tapeBefore)).toBe('moved tape: ok');
    // The cleared lot's mark below MARK_ZOOM, as before.
    await zoomTo(15);
    render(50);
    expect(
      check(
        'moved mark',
        at(ringMean(sand)),
        LOOK_MARK_COLOURS.light.sand.map((v) => Math.round(v * 255)) as Rgb,
        3
      )
    ).toBe('moved mark: ok');
    await zoomTo(16);
    expect(errors).toEqual([]);
  });

  it("a theme change keeps every sublayer's data and attributes, and redraws the colours", async () => {
    await zoomTo(16);
    const sand = lotAt(24, 0);
    const looks = lotLooksOf([
      { kind: LOT_LOOK.cleared, ring: sand, from: 0, to: 100 },
      { kind: LOT_LOOK.demolition, ring: lotAt(24, -36), from: 0, to: 100 }
    ]);
    const light = lots(looks, 'light');
    await show(light);
    render(50, 'light');
    const deckSubs = () =>
      (deck as unknown as { layerManager: { getLayers(): Layer[] } }).layerManager
        .getLayers()
        .filter((l) => l.id.startsWith('timeline-lots-'));
    expect(deckSubs().length).toBeGreaterThan(0);
    const before = new Map(deckSubs().map((l) => [l.id, l.props.data]));
    const windows = new Map(
      deckSubs().map((l) => [l.id, l.getAttributeManager()!.getAttributes()['lwWindow']])
    );
    const dark = light.clone({ theme: 'dark' });
    await show(dark);
    render(50, 'dark');
    const after = deckSubs();
    expect(after.map((l) => l.id).sort()).toEqual([...before.keys()].sort());
    for (const l of after) {
      expect(l.props.data, l.id).toBe(before.get(l.id));
      const attr = l.getAttributeManager()!.getAttributes()['lwWindow'];
      expect(attr, l.id).toBe(windows.get(l.id));
      expect(attr.needsUpdate(), l.id).toBeFalsy();
    }
    expect(check('dark sand', at(ringMean(sand), 1.1, 1.1), tok('dark', 'look-sand'), 40)).toBe(
      'dark sand: ok'
    );
    expect(errors).toEqual([]);
  });

  it("picks a cleared lot's record as its project", async () => {
    await zoomTo(16);
    const before = lotAt(24, -36);
    const sand = lotAt(24, 0);
    const looks = lotLooksOf([
      { kind: LOT_LOOK.before, ring: before, from: 0, to: 100, projectId: 'p-before' },
      {
        kind: LOT_LOOK.cleared,
        ring: sand,
        from: 0,
        to: 100,
        projectId: 'p-cleared',
        parcelId: '0001001'
      },
      // Out of time: never picked.
      { kind: LOT_LOOK.slab, ring: sand, from: 200, to: 300, projectId: 'p-later' }
    ]);
    await show(lots(looks));
    render(50);
    const [x, y] = px(ringMean(sand));
    const hit = deck.pickObject({ x, y, radius: 0 });
    expect(hit?.layer?.id).toBe('timeline-lots');
    expect(looks.projectId[hit!.index]).toBe('p-cleared');
    expect(looks.parcelId[hit!.index]).toBe('0001001');
    render(250);
    const later = deck.pickObject({ x, y, radius: 0 });
    expect(looks.projectId[later!.index]).toBe('p-later');
    render(150);
    expect(deck.pickObject({ x, y, radius: 0 })).toBeNull();
    expect(errors).toEqual([]);
  });
  /** A box standing in for a building or a timeline part: `colour`, from the ground to `topM`. */
  const box = (id: string, ring: Ring, topM: number, colour: Rgb) =>
    new SolidPolygonLayer({
      id,
      data: [{ polygon: ring }],
      getPolygon: (d: { polygon: Ring }) => d.polygon,
      getElevation: topM,
      getFillColor: [...colour, 255],
      extruded: true
    }) as unknown as Layer;

  /** Floor `n`'s top, metres (the generator's storey heights). */
  const floorTop = (n: number) => GROUND_FTF_M + (n - 1) * FTF_M;

  it.each(['light', 'dark'] as const)(
    'draws five concrete floors with lines under a dashed outline of the rest (%s)',
    async (theme) => {
      // Looking north at 60 degrees from the south: the south wall faces the camera.
      await zoomTo(17, 60);
      const ring = squareLot(CENTRE, 12, -6, -40);
      const top5 = floorTop(5);
      const topOutline = floorTop(8);
      const looks = lotLooksOf([
        { kind: LOT_LOOK.stalledFloors, ring, from: 0, to: 100, baseM: 0, topM: top5, floors: 5 },
        { kind: LOT_LOOK.unbuilt, ring, from: 0, to: 100, baseM: top5, topM: topOutline }
      ]);
      const blue: Rgb = [0, 0, 255];
      const green: Rgb = [0, 255, 0];
      // The boxes are lit: their faces are shades of their colour.
      const blueish = ([r, g, b]: Rgb) => b > 120 && r < 40 && g < 40;
      const greenish = ([r, g, b]: Rgb) => g > 120 && r < 40 && b < 40;
      // A building behind the lot (drawn after it) and a low part in front (drawn before it).
      const behind = box('behind', squareLot(CENTRE, 30, -15, -10), 60, blue);
      const front = box('front', squareLot(CENTRE, 3, -1.5, -46), 8, green);
      await show(lots(looks, theme), [front], [behind]);
      render(50, theme);
      const stalled = tok(theme, 'look-stalled');
      const edge = tok(theme, 'look-stalled-edge');
      const wire = tok(theme, 'look-unbuilt');
      const south = ring[0][1];
      const westX = ring[0][0];
      const midX = (ring[0][0] + ring[3][0]) / 2;
      // Up the south wall, a third of the way along: an edge line at each floor's top, concrete
      // between (lit: nearer the concrete than the line), and nothing of the floors above the fifth.
      const col: [number, number] = [westX + (ring[3][0] - westX) / 3, south];
      const isEdge = (c: Rgb) => dist(c, edge) < dist(c, stalled) && dist(c, edge) < dist(c, BG);
      const isConcrete = (c: Rgb) =>
        dist(c, stalled) < dist(c, edge) && dist(c, stalled) < dist(c, BG) && !blueish(c);
      const lineAt = (z: number) => {
        const [x, y] = px(col, z);
        return [-1, 0, 1].some((d) => isEdge(readAt(x, y + d)));
      };
      const got: string[] = [];
      const want: string[] = [];
      for (let n = 1; n <= 5; n++) {
        got.push(`floor ${n} top ${lineAt(floorTop(n)) ? 'line' : 'none'}`);
        want.push(`floor ${n} top line`);
        const mid = n === 1 ? floorTop(1) / 2 : (floorTop(n - 1) + floorTop(n)) / 2;
        const [x, y] = px(col, mid);
        got.push(`floor ${n} middle ${isConcrete(readAt(x, y)) ? 'concrete' : readAt(x, y)}`);
        want.push(`floor ${n} middle concrete`);
      }
      // Above the floors, between the roof's far edge and the top ring, the wire is open: the
      // building behind shows through.
      const north = ring[1][1];
      const [ox, roofY] = px([col[0], north], top5);
      const [, topY] = px(col, topOutline);
      expect(roofY - topY).toBeGreaterThan(6);
      const oy = (roofY + topY) / 2;
      got.push(`above ${blueish(readAt(ox, oy)) ? 'open' : readAt(ox, oy)}`);
      want.push('above open');
      expect(got).toEqual(want);

      // The south-west corner above the floors: dashes of 2.5 m with 2 m gaps up to the top.
      const corner: [number, number] = [westX, south];
      const isWire = (x: number, y: number) =>
        [-1, 0, 1].some((d) => dist(readAt(x + d, y), wire) < 0.5 * dist(wire, blue));
      const dashes: string[] = [];
      const wantDashes: string[] = [];
      for (let z = top5; z + UNBUILT_DASH_M < topOutline; z += UNBUILT_DASH_M + UNBUILT_GAP_M) {
        const [dx, dy] = px(corner, z + UNBUILT_DASH_M / 2);
        const [gx, gy] = px(corner, z + UNBUILT_DASH_M + UNBUILT_GAP_M / 2);
        dashes.push(`${z.toFixed(1)} ${isWire(dx, dy) ? 'dash' : 'gap'}`);
        dashes.push(`${(z + UNBUILT_DASH_M).toFixed(1)} ${isWire(gx, gy) ? 'dash' : 'gap'}`);
        wantDashes.push(`${z.toFixed(1)} dash`, `${(z + UNBUILT_DASH_M).toFixed(1)} gap`);
      }
      expect(dashes).toEqual(wantDashes);
      // The top ring: dashes along the south edge at the 13th floor's top.
      let onTop = 0;
      for (let k = 1; k < 12; k++) {
        const [x, y] = px([westX + ((ring[3][0] - westX) * k) / 12, south], topOutline);
        if (isWire(x, y)) onTop++;
      }
      expect(onTop).toBeGreaterThan(3);
      expect(onTop).toBeLessThan(11);

      // Real solids: the low part in front (drawn before) hides the floors' foot; the floors hide
      // the building behind (drawn after).
      const [fx, fy] = px([midX, south - 4.5 / M_PER_DEG_LAT], 7.5);
      const [, wy] = px([midX, south], 0);
      expect(fy).toBeLessThan(wy);
      expect(greenish(readAt(fx, fy)), `front part ${readAt(fx, fy)}`).toBe(true);
      const [bx, by] = px([midX, south], floorTop(3) - 1.5);
      expect(isConcrete(readAt(bx, by)), `floors over the building ${readAt(bx, by)}`).toBe(true);

      render(100, theme);
      const [cx, cy] = px(col, floorTop(3) - 1.5);
      const gone = readAt(cx, cy);
      expect(near(gone, BG) || blueish(gone), `out of its days the floors go: ${gone}`).toBe(true);
      expect(errors).toEqual([]);
    }
  );

  it.each(['light', 'dark'] as const)(
    'draws a slab under the dashed outline when nothing stands (%s)',
    async (theme) => {
      await zoomTo(18, 50);
      const ring = lotAt(16, 0);
      const looks = lotLooksOf([
        { kind: LOT_LOOK.slab, ring, from: 0, to: 100 },
        { kind: LOT_LOOK.unbuilt, ring, from: 0, to: 100, baseM: 0, topM: 18 }
      ]);
      await show(lots(looks, theme));
      render(50, theme);
      const stalled = tok(theme, 'look-stalled');
      const edge = tok(theme, 'look-stalled-edge');
      const wire = tok(theme, 'look-unbuilt');
      // The slab: concrete in the lot's middle.
      expect(check('slab', at(ringMean(ring)), stalled)).toBe('slab: ok');
      // Along the slab's south edge: the wire's dashes over the slab's edge, both seen.
      const south = ring[0][1];
      let dash = 0;
      let line = 0;
      const seen: string[] = [];
      for (let k = 1; k < 32; k++) {
        const [x, y] = px([ring[0][0] + ((ring[3][0] - ring[0][0]) * k) / 32, south]);
        const c = readAt(x, y);
        if (dist(c, wire) < 0.5 * dist(wire, edge)) dash++;
        else if (dist(c, edge) < 0.5 * dist(wire, edge)) line++;
        seen.push(c.join(','));
      }
      expect(dash, `wire dashes in ${seen.join(' ')}`).toBeGreaterThan(5);
      expect(line, 'slab edge').toBeGreaterThan(5);
      // The south-west corner: a dash at its foot, a gap above it, the top ring at 18 m.
      const sw: [number, number] = [ring[0][0], south];
      const isWire = (p: [number, number], z: number) => {
        const [x, y] = px(p, z);
        return [-1, 0, 1].some((d) => dist(readAt(x + d, y), wire) < 0.5 * dist(wire, BG));
      };
      expect(isWire(sw, 1.25), 'first dash').toBe(true);
      expect(isWire(sw, 3.5), 'first gap').toBe(false);
      expect(isWire(sw, 5.75), 'second dash').toBe(true);
      render(100, theme);
      expect(drawnBox()).toBeNull();
      expect(errors).toEqual([]);
    }
  );

  it.each(['light', 'dark'] as const)(
    'draws a tag from zoom 15 only and on its days only (%s)',
    async (theme) => {
      const ring = lotAt(20, 0);
      const anchor = ringMean(ring);
      const looks = lotLooksOf([
        { kind: LOT_LOOK.tag, ring, from: 100, to: 200, topM: 15, homes: 4, projectId: 'p-alt' }
      ]);
      // A taller building on the lot: the tag is readable over it.
      const grey: Rgb = [128, 128, 128];
      await zoomTo(16);
      await show(lots(looks, theme), [box('building', ring, 40, grey)]);
      const pill = tok(theme, 'look-tag');
      const text = tok(theme, 'look-tag-text');
      /** The pixels the tag draws: its pill and text, away from the building's grey. */
      const tagPixels = () => pixels().filter(([, , c]) => near(c, pill, 30) || near(c, text, 30));
      const shownAt = async (zoom: number, day: number) => {
        await zoomTo(zoom);
        render(day, theme);
        return tagPixels().length > 20;
      };
      const got: string[] = [];
      const want: string[] = [];
      for (const [zoom, day] of [
        [16, 99],
        [16, 100],
        [16, 199],
        [16, 200],
        [TAG_MIN_ZOOM - 0.01, 150],
        [TAG_MIN_ZOOM, 150]
      ]) {
        const on = lookShown(100, 200, day) && flatShown(LOT_LOOK.tag, zoom);
        got.push(`z${zoom} day ${day} ${(await shownAt(zoom, day)) ? 'tag' : 'none'}`);
        want.push(`z${zoom} day ${day} ${on ? 'tag' : 'none'}`);
      }
      expect(got).toEqual(want);

      // At z16: a pill with its text, above the anchor at 15 m by the stem, small.
      await zoomTo(16);
      render(150, theme);
      const [ax, ay] = px(anchor, 15);
      const cy = ay - TAG_STEM_PX - TAG_PILL_H_PX / 2;
      const inPill = tagPixels().filter(([, y]) => Math.abs(y - cy) <= TAG_PILL_H_PX / 2 + 1);
      expect(inPill.filter(([, , c]) => near(c, pill, 3)).length).toBeGreaterThan(40);
      expect(inPill.filter(([, , c]) => near(c, text, 60)).length).toBeGreaterThan(5);
      const xs = inPill.map(([x]) => x);
      expect(Math.abs((Math.min(...xs) + Math.max(...xs)) / 2 - ax)).toBeLessThanOrEqual(2);
      expect(Math.max(...xs) - Math.min(...xs)).toBeLessThan(40);
      // The stem: pill colour straight above the anchor, below the pill.
      expect(check('stem', readAt(ax, ay - TAG_STEM_PX / 2), pill, 3)).toBe('stem: ok');
      // Picked as its project, over the building.
      const hit = deck.pickObject({ x: ax, y: cy, radius: 0 });
      expect(hit?.layer?.id).toBe('timeline-lots');
      expect(looks.projectId[hit!.index]).toBe('p-alt');
      expect(errors).toEqual([]);
    }
  );

  it('picks the before mark on its whole square, its hollow middle too', async () => {
    await zoomTo(15);
    const ring = lotAt(20, 0);
    const looks = lotLooksOf([
      { kind: LOT_LOOK.mark, ring, from: 0, to: 100, markOf: LOT_LOOK.before, projectId: 'p-b' }
    ]);
    await show(lots(looks));
    render(50);
    const [x, y] = px(ringMean(ring));
    // Drawn hollow ...
    expect(near(readAt(x, y), BG)).toBe(true);
    expect(markShape(LOT_LOOK.before, 0, 0)).toBeNull();
    // (The unbuilt outline has no mark of its own.)
    expect(markShape(LOT_LOOK.unbuilt, 0, 5)).toBeNull();
    // ... picked whole.
    const hit = deck.pickObject({ x, y, radius: 0 });
    expect(hit?.layer?.id).toBe('timeline-lots');
    expect(looks.projectId[hit!.index]).toBe('p-b');
    expect(errors).toEqual([]);
  });

  it.each(['light', 'dark'] as const)(
    "draws a shared lot's building mark as a triangle no other mark makes, at every zoom (%s)",
    async (theme) => {
      await zoomTo(15);
      const kinds: (LotLookKind | typeof SHARED_BUILDING_MARK)[] = [
        LOT_LOOK.before,
        LOT_LOOK.demolition,
        LOT_LOOK.cleared,
        LOT_LOOK.slab,
        SHARED_BUILDING_MARK
      ];
      // 40 m apart: about 21 px at z15, so the five fit across the canvas.
      const anchors = kinds.map((_, i): [number, number] => [
        CENTRE[0] + (40 * i - 80) / M_PER_DEG_LNG,
        CENTRE[1]
      ]);
      const looks = lotLooksOf(
        kinds.map((markOf, i) => ({
          kind: LOT_LOOK.mark,
          ring: lotAt(20, 40 * i - 80),
          from: 0,
          to: 100,
          markOf,
          anchor: anchors[i],
          projectId: `p-${markOf}`
        }))
      );
      await show(lots(looks, theme));
      render(50, theme);
      const colours = LOOK_MARK_COLOURS[theme];
      const rgb = (slot: keyof typeof colours): Rgb =>
        colours[slot].map((v) => Math.round(v * 255)) as Rgb;
      const silhouette = (i: number) => {
        const [cx, cy] = px(anchors[i]);
        const mask = new Set<string>();
        for (let y = Math.floor(cy) - 9; y <= Math.floor(cy) + 9; y++)
          for (let x = Math.floor(cx) - 9; x <= Math.floor(cx) + 9; x++)
            if (!near(readAt(x, y), BG, 40))
              mask.add(`${x - Math.floor(cx)},${y - Math.floor(cy)}`);
        return mask;
      };
      // The shared mark's pixels as markShape says, where no boundary crosses the pixel.
      const shared = kinds.length - 1;
      const [cx, cy] = px(anchors[shared]);
      let checked = 0;
      for (let y = Math.floor(cy) - 9; y <= Math.floor(cy) + 9; y++)
        for (let x = Math.floor(cx) - 9; x <= Math.floor(cx) + 9; x++) {
          const ox = x + 0.5 - cx;
          const oy = cy - (y + 0.5);
          const ref = markShape(SHARED_BUILDING_MARK, ox, oy);
          const firm = [
            [0.3, 0],
            [-0.3, 0],
            [0, 0.3],
            [0, -0.3]
          ].every(([dx, dy]) => markShape(SHARED_BUILDING_MARK, ox + dx, oy + dy) === ref);
          if (!firm) continue;
          checked++;
          const c = readAt(x, y);
          const want = ref ? rgb(ref) : BG;
          expect(near(c, want, 3), `shared at ${ox},${oy}: ${c} want ${want}`).toBe(true);
        }
      expect(checked).toBeGreaterThan(250);
      // A triangle: its apex up, its base wide, its upper corners empty.
      expect(near(at(anchors[shared]), rgb('shared'))).toBe(true);
      expect(near(at(anchors[shared], 0, -5), rgb('shared'))).toBe(true);
      expect(near(at(anchors[shared], -5, 4), rgb('shared'))).toBe(true);
      expect(near(at(anchors[shared], -5, -4), BG)).toBe(true);
      expect(near(at(anchors[shared], 5, -4), BG)).toBe(true);
      const mine = silhouette(shared);
      for (let i = 0; i < shared; i++) {
        const other = silhouette(i);
        const differ =
          [...mine].filter((p) => !other.has(p)).length +
          [...other].filter((p) => !mine.has(p)).length;
        expect(differ, `the shared mark and mark ${kinds[i]}`).toBeGreaterThan(15);
      }
      // Picked as the other marks are.
      const hit = deck.pickObject({ x: cx, y: cy, radius: 0 });
      expect(hit?.layer?.id).toBe('timeline-lots');
      expect(looks.projectId[hit!.index]).toBe(`p-${SHARED_BUILDING_MARK}`);
      // Zoomed in it still shows (nothing else draws the building), where a flat look's mark
      // gives way.
      const [lng, lat] = anchors[shared];
      deck.setProps({ viewState: { ...VIEW_STATE, longitude: lng, latitude: lat, zoom: 17 } });
      deck.redraw('zoom');
      await nextFrame();
      render(50, theme);
      expect(near(at(anchors[shared]), rgb('shared'))).toBe(true);
      expect(near(at(anchors[shared], 0, -5), rgb('shared'))).toBe(true);
      expect(near(at(anchors[shared], -5, -4), BG)).toBe(true);
      expect([markShown(17, SHARED_BUILDING_MARK), markShown(17)]).toEqual([true, false]);
      await zoomTo(16);
      expect(errors).toEqual([]);
    }
  );
});
