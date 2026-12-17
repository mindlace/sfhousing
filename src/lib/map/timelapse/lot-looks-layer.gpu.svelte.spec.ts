// GPU test of LotLooksLayer: a standalone deck over a 128×128 canvas, top-down. Each sampled
// pixel must match the CPU reference (`lookShown`, `flatShown`, `markShown`): a look draws in its
// colours only on its days, and a mark stands in for a flat look below MARK_ZOOM.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Deck, MapView, type Layer, type MapViewState } from '@deck.gl/core';
import { LotLooksLayer } from './lot-looks-layer';
import { LOOK_MARK_COLOURS, markShape } from './look-mark-layer';
import { SAND_DOT_STEP_M } from './sand-dots-extension';
import { lookGeometry } from './lot-looks';
import { MARK_ZOOM, flatShown, lookShown, markShown } from './look-state';
import type { TimelineClock } from './types';
import { TOKENS, hexToRgba, type TokenName } from '../palette';
import { LOT_LOOK, type LotLooks, type Theme } from '../types';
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
  async function show(layer: Layer) {
    deck.setProps({ layers: [layer] });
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

  async function zoomTo(zoom: number) {
    deck.setProps({ viewState: { ...VIEW_STATE, zoom } });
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
  const px = (p: [number, number]) => deck.getViewports()[0].project([...p, 0]);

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
});
