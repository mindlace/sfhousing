// GPU test of LotLooksLayer: a standalone deck over a 128×128 canvas, top-down. Each sampled
// pixel must match the CPU reference (`lookShown`, `flatShown`, `markShown`): a look draws in its
// colours only on its days, and a mark stands in for a flat look below MARK_ZOOM.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Deck, MapView, type Layer, type MapViewState } from '@deck.gl/core';
import { SolidPolygonLayer } from '@deck.gl/layers';
import { MapLibreOverlay } from '@deck.gl/maplibre';
import { LotLooksLayer } from './lot-looks-layer';
import { LOOK_MARK_COLOURS, markShape } from './look-mark-layer';
import { PressedGroundLayer } from './pressed-ground-layer';
import { UNBUILT_DASH_M, UNBUILT_GAP_M, lookGeometry, lookStands } from './lot-looks';
import { TAG_PILL_H_PX, TAG_STEM_PX } from './lot-looks-layer';
import { FTF_M, GROUND_FTF_M } from '$lib/generator/constants';
import { MARK_ZOOM, TAG_MIN_ZOOM, flatShown, lookShown, markShown } from './look-state';
import type { TimelineClock } from './types';
import { createMapGround, type MapGroundOwner } from '../ground/map-ground';
import { groundAtPixel } from '../ground/pixel';
import { createLotRuntime } from '../mesh/lot-control';
import { mountMeshMap, type MeshMap } from '../mesh/test/gpu-map';
import { groundBody } from '../mesh/test/ground-vertices';
import { hillGrid, offset } from '../test/hill-grid';
import { groundAt, type GroundGrid } from '$lib/data/ground-codec';
import { TOKENS, hexToRgba, type TokenName } from '../palette';
import {
  LOT_LOOK,
  SHARED_BUILDING_MARK,
  floorsTopM,
  type LotLookKind,
  type LotLooks,
  type Theme
} from '../types';
import { lotLooksOf, ringMean, squareLot, type LookRecord, type Ring } from '../test/lot-looks';
import type { Day } from '$lib/timelapse/time';
import { M_PER_DEG_LNG } from '$lib/plan/geometry';

const CW = 128;
const CH = 128;
const CENTRE: [number, number] = [-122.42, 37.77];
/** The clear colour (opaque magenta): unlike every look token, so "nothing drawn" is visible. */
const BG: Rgb = [255, 0, 255];
/** Per-channel tolerance (0–255) for opaque pixels. */
const TOL = 2;
/** Off a zoom gate by enough for a float32 to tell, and by nothing to the eye. */
const GATE_HAIR = 1e-4;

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
      // At the gate the mark goes and the outline returns. A hair to either side: the shader's
      // zoom is a float32 logarithm, which one renderer rounds up at the gate itself and another down.
      await zoomTo(MARK_ZOOM - GATE_HAIR);
      render(150, theme);
      const under = drawnBox()!;
      expect(under[2] - under[0], 'the mark under the gate').toBeLessThanOrEqual(16);
      expect(check('under the gate edge', at(west), BG)).toBe('under the gate edge: ok');
      await zoomTo(MARK_ZOOM + GATE_HAIR);
      render(150, theme);
      expect(check('gate middle', at(centre), BG)).toBe('gate middle: ok');
      expect(check('gate edge', at(west), before)).toBe('gate edge: ok');
      await zoomTo(16);
      expect(errors).toEqual([]);
    }
  );

  it.each(['light', 'dark'] as const)(
    "draws the tape and the slab's edge in their colours; the sand and the slab are the mesh's (%s)",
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

      // The sand and the slab's fill: the mesh layer's, so deck draws nothing in the lot.
      expect(check('sand middle', at(ringMean(sand)), BG)).toBe('sand middle: ok');

      // Slab: its edge line, and nothing of deck's in its middle.
      const [ex] = px(slab[0]);
      const mid = ringMean(slab);
      expect(check('slab middle', at(mid), BG)).toBe('slab middle: ok');
      expect(check('slab edge', readAt(ex, px(mid)[1]), tok(theme, 'look-stalled-edge'))).toBe(
        'slab edge: ok'
      );

      render(100, theme);
      expect(drawnBox()).toBeNull();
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
    const ring = lotAt(24, 0);
    // The middle of the lot's west edge.
    const west: [number, number] = [ring[0][0], ringMean(ring)[1]];
    const looks = lotLooksOf([
      { kind: LOT_LOOK.before, ring, from: 0, to: 100 },
      { kind: LOT_LOOK.demolition, ring: lotAt(24, -36), from: 0, to: 100 }
    ]);
    const light = lots(looks, 'light');
    await show(light);
    render(50, 'light');
    const deckSubs = () =>
      (deck as unknown as { layerManager: { getLayers(): Layer[] } }).layerManager
        .getLayers()
        .filter((l) => l.id.startsWith('timeline-lots-') && !(l instanceof PressedGroundLayer));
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
    expect(check('dark before', at(west), tok('dark', 'look-before'))).toBe('dark before: ok');
    expect(errors).toEqual([]);
  });

  it("picks a look's record as its project, only on its days", async () => {
    await zoomTo(16);
    const ring = lotAt(24, 0);
    // The middle of the lot's west edge.
    const [x, y] = px([ring[0][0], ringMean(ring)[1]]);
    const looks = lotLooksOf([
      {
        kind: LOT_LOOK.before,
        ring,
        from: 0,
        to: 100,
        projectId: 'p-before',
        parcelId: '0001001'
      },
      // Out of time: never picked.
      { kind: LOT_LOOK.demolition, ring, from: 200, to: 300, projectId: 'p-later' }
    ]);
    await show(lots(looks));
    render(50);
    const hit = deck.pickObject({ x, y, radius: 1 });
    expect(hit?.layer?.id).toBe('timeline-lots');
    expect(looks.projectId[hit!.index]).toBe('p-before');
    expect(looks.parcelId[hit!.index]).toBe('0001001');
    render(250);
    const later = deck.pickObject({ x, y, radius: 1 });
    expect(looks.projectId[later!.index]).toBe('p-later');
    render(150);
    expect(deck.pickObject({ x, y, radius: 1 })).toBeNull();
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
    "draws five floors' lines under a dashed outline of the rest; the floors are the mesh's (%s)",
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
      // The box is lit: its faces are shades of its colour.
      const blueish = ([r, g, b]: Rgb) => b > 120 && r < 40 && g < 40;
      // A building behind the lot, drawn after it.
      const behind = box('behind', squareLot(CENTRE, 30, -15, -10), 60, blue);
      await show(lots(looks, theme), [], [behind]);
      render(50, theme);
      const stalled = tok(theme, 'look-stalled');
      const edge = tok(theme, 'look-stalled-edge');
      const wire = tok(theme, 'look-unbuilt');
      const south = ring[0][1];
      const westX = ring[0][0];
      // Up the south wall, a third of the way along: an edge line at each floor's top, and deck's
      // nothing between (the concrete is the mesh layer's): the building behind shows through.
      const col: [number, number] = [westX + (ring[3][0] - westX) / 3, south];
      const isEdge = (c: Rgb) => dist(c, edge) < dist(c, stalled) && dist(c, edge) < dist(c, BG);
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
        const c = readAt(x, y);
        got.push(`floor ${n} middle ${near(c, BG) || blueish(c) ? 'open' : c}`);
        want.push(`floor ${n} middle open`);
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

      render(100, theme);
      expect(lineAt(floorTop(3)), 'out of its days the lines go').toBe(false);
      expect(errors).toEqual([]);
    }
  );

  it.each(['light', 'dark'] as const)(
    "draws the slab's edge under the dashed outline when nothing stands (%s)",
    async (theme) => {
      await zoomTo(18, 50);
      const ring = lotAt(16, 0);
      const looks = lotLooksOf([
        { kind: LOT_LOOK.slab, ring, from: 0, to: 100 },
        { kind: LOT_LOOK.unbuilt, ring, from: 0, to: 100, baseM: 0, topM: 18 }
      ]);
      await show(lots(looks, theme));
      render(50, theme);
      const edge = tok(theme, 'look-stalled-edge');
      const wire = tok(theme, 'look-unbuilt');
      // The slab's fill is the mesh layer's: deck draws nothing in the lot's middle.
      expect(check('slab', at(ringMean(ring)), BG)).toBe('slab: ok');
      // Along the slab's south edge: the wire's dashes over the slab's edge, both seen.
      const south = ring[0][1];
      let dash = 0;
      let line = 0;
      const seen: string[] = [];
      for (let k = 1; k < 32; k++) {
        const [x, y] = px([ring[0][0] + ((ring[3][0] - ring[0][0]) * k) / 32, south]);
        // The nearest to the wire of three rows: the point's own may be the wire's antialiased
        // side, half the slab's edge.
        const c = [-1, 0, 1]
          .map((d) => readAt(x, y + d))
          .reduce((a, b) => (dist(b, wire) < dist(a, wire) ? b : a));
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

describe('LotLooksLayer on the ground, in the map', () => {
  /** Rises north, 1 in 3, from 80 m at CENTRE. */
  const slope = (byM = 0) => hillGrid((_, n) => 80 + byM + n / 3, { at: CENTRE, spanM: 1600 });
  const grid = slope();
  const SOUTH = { center: CENTRE, zoom: 15.6, pitch: 60, bearing: 0 };
  const LAND = tok('light', 'land');
  const at = (eastM: number, northM: number) => offset(eastM, northM, CENTRE);
  const near = (a: Rgb, b: Rgb, tol = 6) => Math.max(...a.map((v, i) => Math.abs(v - b[i]))) <= tol;

  type Lifted = MeshMap & { ground: MapGroundOwner; overlay: MapLibreOverlay; hill: GroundGrid };
  let open: (() => void) | null = null;
  afterEach(() => {
    open?.();
    open = null;
  });

  /** The page's stack: the ground as drawn, the mesh layer, deck's looks on `hill`. */
  async function mount(looks: LotLooks, drawn = grid, hill = grid): Promise<Lifted> {
    const ground = createMapGround({ terrain: 't', ground: 'g' });
    const groundUrl = URL.createObjectURL(new Blob([await groundBody(hill)]));
    const m = await mountMeshMap({
      fog: false,
      camera: SOUTH,
      terrain: drawn,
      runtime: createLotRuntime({ ground }),
      layerOptions: { ground, groundUrl }
    });
    const overlay = new MapLibreOverlay({ interleaved: true, layers: [] });
    open = () => {
      m.map.removeControl(overlay);
      m.destroy();
      URL.revokeObjectURL(groundUrl);
    };
    m.map.addControl(overlay);
    const lifted = Object.assign(m, { ground, overlay, hill });
    await m.settle();
    await show(lifted, looks);
    return lifted;
  }

  /** Hands the looks to the mesh and to deck, and waits for both to draw them. */
  async function show(m: Lifted, looks: LotLooks): Promise<void> {
    const { simBuildings } = m.runtime;
    const clock: TimelineClock = { day: 1, theme: 'light', pulse: null };
    simBuildings.setClock(clock);
    simBuildings.setLotLooks(looks);
    const layer = new LotLooksLayer({
      geometry: lookGeometry(looks, m.hill),
      clock,
      theme: 'light',
      view: m.ground.view
    });
    m.overlay.setProps({ layers: [layer] });
    const linked = () => {
      const models = (layer.getSubLayers() as Layer[]).flatMap((l) => l.getModels());
      return (
        models.length > 0 &&
        models.every(
          ({ pipeline }) => (pipeline as { linkStatus?: string }).linkStatus === 'success'
        )
      );
    };
    for (let i = 0; i < 400 && !(layer.state && linked() && simBuildings.pending === 0); i++)
      await m.frame();
    expect(simBuildings.pending).toBe(0);
    expect(layer.state && linked()).toBe(true);
    await m.settle();
  }

  const LOT = squareLot(CENTRE, 80, -40, -40);
  /** Points each 4 m round LOT, clear of its corners. */
  const round = Array.from({ length: 19 }, (_, i) => -36 + 4 * i).flatMap((d) => [
    [d, -40],
    [d, 40],
    [-40, d],
    [40, d]
  ]);
  /** The pixels within `reach` of a point zM up. */
  function pixelsNear(m: MeshMap, p: [number, number], zM: number, reach: number): Rgb[] {
    const [x, y] = m.screen(p, zM).map(Math.floor);
    const px = m.pixels();
    const w = Math.sqrt(px.length / 4);
    const out: Rgb[] = [];
    for (let row = y - reach; row <= y + reach; row++)
      for (let col = x - reach; col <= x + reach; col++) {
        const i = 4 * ((w - 1 - row) * w + col);
        out.push([px[i], px[i + 1], px[i + 2]]);
      }
    return out;
  }
  /** The points of LOT's edge where nothing within a pixel has the colour. */
  function lost(m: MeshMap, colours: Rgb[]): string[] {
    return round
      .filter(
        ([e, n]) =>
          !pixelsNear(m, at(e, n), 80 + n / 3 + 0.25, 1).some((px) =>
            colours.some((c) => near(px, c, 12))
          )
      )
      .map(([e, n]) => `${e},${n}`);
  }

  it('shows the whole outline over the ground and hides it behind a building', async () => {
    const outline = { kind: LOT_LOOK.before, ring: LOT };
    // the ground is drawn 2 m over the grid
    const m = await mount(lotLooksOf([outline]), slope(2));
    const colour = [tok('light', 'look-before')];
    expect(lost(m, colour)).toEqual([]);
    // 20 m wide and 18 m high, south of the lot's north edge
    const building = {
      kind: LOT_LOOK.stalledFloors,
      ring: squareLot(CENTRE, 20, -10, 15),
      topM: floorsTopM(5),
      floors: 5
    };
    await show(m, lotLooksOf([outline, building]));
    expect(lost(m, colour)).toEqual(['-8,40', '-4,40', '0,40', '4,40', '8,40']);
    // it is the nearness that shows it
    Object.defineProperty(m.ground.view, 'nearerShare', { get: () => 0, set: () => {} });
    await m.frame();
    expect(lost(m, colour).length).toBe(round.length);
  });

  it('shows the whole tape and slab edge over the ground', async () => {
    const m = await mount(lotLooksOf([{ kind: LOT_LOOK.demolition, ring: LOT }]), slope(2));
    expect(lost(m, [tok('light', 'look-tape'), tok('light', 'look-tape-dark')])).toEqual([]);
    await show(m, lotLooksOf([{ kind: LOT_LOOK.slab, ring: LOT }]));
    expect(lost(m, [tok('light', 'look-stalled-edge')])).toEqual([]);

    // the outline over a slab: the middle of each dash of its ring on the ground
    const slab = { kind: LOT_LOOK.slab, ring: LOT };
    const wire = { kind: LOT_LOOK.unbuilt, ring: LOT, topM: 40 };
    const looks = lotLooksOf([slab, wire]);
    await show(m, looks);
    const step = UNBUILT_DASH_M + UNBUILT_GAP_M;
    const middles = Array.from({ length: Math.floor(320 / step) }, (_, i): [number, number] => {
      const d = i * step + UNBUILT_DASH_M / 2;
      const [k, t] = [Math.floor(d / 80) % 4, (d % 80) / 80];
      const [a, b] = [LOT[k], LOT[k + 1]];
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    });
    const unbuilt = tok('light', 'look-unbuilt');
    const gone = () =>
      middles.filter(
        (p) => !pixelsNear(m, p, groundAt(grid, ...p) + 0.25, 1).some((px) => near(px, unbuilt, 40))
      ).length;
    for (const zoom of [15.6, 17]) {
      m.map.jumpTo({ ...SOUTH, zoom });
      await m.settle();
      expect(gone(), `dashes lost at zoom ${zoom}`).toBe(0);
    }
    // it is the nearness that shows them
    Object.defineProperty(m.ground.view, 'nearerShare', { get: () => 0, set: () => {} });
    for (const zoom of [15.6, 17]) {
      m.map.jumpTo({ ...SOUTH, zoom });
      await m.settle();
      expect(gone(), `dashes lost at zoom ${zoom}, no nearer`).toBeGreaterThan(middles.length / 2);
    }
  });

  it('picks one record from all of an outline, and hides its foot behind a building', async () => {
    const days = { from: 0, to: 10 };
    const slab = { ...days, kind: LOT_LOOK.slab, ring: LOT };
    const wire = { ...days, kind: LOT_LOOK.unbuilt, ring: LOT, topM: 40 };
    const m = await mount(lotLooksOf([slab, wire]), slope(2));
    const recordAt = (p: [number, number], zM: number) => {
      const [x, y] = m.screen(p, zM);
      return m.overlay.pickObject({ x, y, radius: 2 })?.index;
    };
    const [w, e, s] = [LOT[0][0], LOT[2][0], LOT[0][1]];
    const foot: [number, number] = [(w + e) / 2, s];
    const base = lookStands(lotLooksOf([slab, wire]), grid)[2];
    expect(recordAt(foot, groundAt(grid, ...foot) + 0.25)).toBe(1);
    expect(recordAt(foot, base + 40)).toBe(1);
    expect(recordAt([w, s], base + 20)).toBe(1);

    // the foot's north side, and a building 20 m wide and 18 m high south of it
    const unbuilt = tok('light', 'look-unbuilt');
    const north = Array.from({ length: 9 }, (_, i) => -16 + 4 * i);
    const seen = () =>
      north.filter((east) => {
        const p = at(east, 40);
        const zM = groundAt(grid, ...p) + 0.25;
        // a dash or its gap: the nearest dash is within 2 m
        return pixelsNear(m, p, zM, 2).some((px) => near(px, unbuilt, 40));
      });
    expect(seen()).toEqual(north);
    const building = {
      ...days,
      kind: LOT_LOOK.stalledFloors,
      ring: squareLot(CENTRE, 20, -10, 15),
      topM: floorsTopM(5),
      floors: 5,
      projectId: 'other',
      parcelId: 'other'
    };
    await show(m, lotLooksOf([slab, wire, building]));
    expect(seen()).toEqual(north.filter((east) => Math.abs(east) > 11));
  });

  describe('picked with the ground in front', () => {
    const DAYS = { from: 0, to: 10 };
    /** 90 m high at CENTRE, down to 10 m in 80 m either side. */
    const ridge = hillGrid((_, n) => 10 + 80 * Math.max(0, 1 - Math.abs(n) / 80), {
      at: CENTRE,
      spanM: 1600
    });
    const LOW = { ...SOUTH, zoom: 16.4, pitch: 65 };
    type Point = [x: number, y: number];

    /** Deck's record at a point, as the page picks: with the ground there, or without. */
    function recordAt(m: Lifted, [x, y]: Point, withGround = true): number | null {
      const { view } = m.ground;
      const ground = withGround ? groundAtPixel(m.map, x, y, (p) => m.layer!.clipOf(p)) : null;
      view.pressed = ground ?? undefined;
      const hit = m.overlay.pickObject({ x, y, radius: 2 });
      view.pressed = undefined;
      return hit?.index ?? null;
    }
    /** A point upM over the hill. */
    const over = (m: Lifted, [e, n]: [number, number], upM = 0.25): Point => {
      const p = at(e, n);
      return m.screen(p, groundAt(m.hill, ...p) + upM);
    };
    const shows = (m: Lifted, [x, y]: Point, colours: Rgb[], reach: number) => {
      const px = m.pixels();
      const w = Math.sqrt(px.length / 4);
      for (let row = Math.floor(y) - reach; row <= Math.floor(y) + reach; row++)
        for (let col = Math.floor(x) - reach; col <= Math.floor(x) + reach; col++) {
          const i = 4 * ((w - 1 - row) * w + col);
          if (colours.some((c) => near([px[i], px[i + 1], px[i + 2]], c, 12))) return true;
        }
      return false;
    };

    it('picks the half of an outline that shows over a crest, not the half behind', async () => {
      const outline = { ...DAYS, kind: LOT_LOOK.before, ring: squareLot(CENTRE, 60, -30, -30) };
      const m = await mount(lotLooksOf([outline]), ridge, ridge);
      // turned, so the hidden half is not beside the other on screen
      m.map.jumpTo({ ...LOW, bearing: 35 });
      await m.settle();
      const colour = [tok('light', 'look-before')];
      const sides = Array.from({ length: 31 }, (_, i) => -30 + 2 * i).flatMap((n) =>
        [-30, 30].map((e): [number, number] => [e, n])
      );
      const seen = sides.filter((p) => shows(m, over(m, p), colour, 1));
      const hidden = sides.filter((p) => !shows(m, over(m, p), colour, 4));
      expect(seen.length).toBeGreaterThan(20);
      expect(hidden.length).toBeGreaterThan(20);
      expect(Math.min(...hidden.map(([, n]) => n))).toBeGreaterThan(0);
      expect(seen.filter((p) => recordAt(m, over(m, p)) !== 0)).toEqual([]);
      expect(hidden.filter((p) => recordAt(m, over(m, p)) !== null)).toEqual([]);
      // deck alone finds all of it
      expect(sides.filter((p) => recordAt(m, over(m, p), false) !== 0)).toEqual([]);
    });

    it('loses what is behind a hill, and keeps lines, marks and tags that show over it', async () => {
      const lot = (e: number) => squareLot(CENTRE, 16, e - 8, 52);
      const kinds = {
        tape: { kind: LOT_LOOK.demolition, ring: lot(-75) },
        wire: { kind: LOT_LOOK.unbuilt, ring: lot(-45), topM: 90 },
        floors: { kind: LOT_LOOK.stalledFloors, ring: lot(-15), topM: floorsTopM(26), floors: 26 },
        mark: { kind: LOT_LOOK.mark, ring: lot(15), markOf: SHARED_BUILDING_MARK },
        tag: { kind: LOT_LOOK.tag, ring: lot(45), topM: 0, homes: 4 }
      } satisfies Record<string, LookRecord>;
      const looks = lotLooksOf(Object.values(kinds).map((k) => ({ ...DAYS, ...k })));
      const m = await mount(looks, ridge, ridge);
      m.map.jumpTo({ ...LOW, center: at(-15, 0), zoom: 16.2 });
      await m.settle();
      const row = Object.keys(kinds);
      const found = (points: Point[], withGround = true) =>
        new Set(
          points.map((p) => recordAt(m, p, withGround)).map((i) => (i === null ? i : row[i]))
        );
      /** Along the south side of a lot, upM over the lot's height. */
      const south = (e: number, zM: number) =>
        Array.from({ length: 9 }, (_, i) => m.screen(at(e - 8 + 2 * i, 52), zM));
      const footM = 10 + 80 * (1 - 52 / 80);
      expect(found(south(-75, footM), false)).toEqual(new Set(['tape']));
      expect(found(south(-75, footM))).toEqual(new Set([null]));
      const stands = lookStands(looks, ridge);
      expect(found(south(-45, footM), false)).toContain('wire');
      expect(found(south(-45, footM))).toEqual(new Set([null]));
      expect(found(south(-45, stands[2 * 1] + 90))).toContain('wire');
      const line = (floor: number) => stands[2 * 2] + GROUND_FTF_M + (floor - 1) * FTF_M;
      expect(found(south(-15, line(1)), false)).toEqual(new Set(['floors']));
      expect(found(south(-15, line(1)))).toEqual(new Set([null]));
      expect(found(south(-15, line(24)))).toEqual(new Set(['floors']));
      const middle = (e: number) => over(m, [e, 60]);
      expect(found([middle(15)])).toEqual(new Set(['mark']));
      const [x, y] = middle(45);
      expect(found([[x, y - TAG_STEM_PX - TAG_PILL_H_PX / 2]])).toEqual(new Set(['tag']));
    });

    it('keeps deck’s reach on ground that rises, lies level or falls away', async () => {
      const outline = { ...DAYS, kind: LOT_LOOK.before, ring: LOT };
      const lost: string[] = [];
      for (const rise of [1 / 3, 0, -1 / 4]) {
        const hill = hillGrid((_, n) => 100 + n * rise, { at: CENTRE, spanM: 1600 });
        const m = await mount(lotLooksOf([outline]), hill, hill);
        for (const [zoom, pitch] of [
          [15.6, 60],
          [17, 60],
          [16, 0]
        ]) {
          m.map.jumpTo({ ...SOUTH, zoom, pitch });
          await m.settle();
          for (const [e, n] of [
            [0, -40],
            [0, 40],
            [-40, 0],
            [40, 0]
          ] as [number, number][])
            for (const [dx, dy] of [
              [0, -2],
              [0, -1],
              [0, 0],
              [0, 1],
              [0, 2],
              [-2, 0],
              [2, 0]
            ]) {
              const [x, y] = over(m, [e, n]);
              const p: Point = [x + dx, y + dy];
              if (recordAt(m, p) !== recordAt(m, p, false))
                lost.push(`rise ${rise}, zoom ${zoom}, pitch ${pitch}: ${e},${n} ${dx},${dy} px`);
            }
        }
        open?.();
        open = null;
      }
      expect(lost).toEqual([]);
    });

    it('changes no picture and asks for no frame or layer update', async () => {
      const outline = { ...DAYS, kind: LOT_LOOK.before, ring: squareLot(CENTRE, 60, -30, -30) };
      const wire = { ...DAYS, kind: LOT_LOOK.unbuilt, ring: LOT, topM: 40 };
      const m = await mount(lotLooksOf([outline, wire]), ridge, ridge);
      m.map.jumpTo(LOW);
      await m.settle();
      const before = m.pixels();
      const same = () => {
        const now = m.pixels();
        return before.every((v, i) => v === now[i]);
      };
      const updates = vi.spyOn(LotLooksLayer.prototype, 'updateState');
      const renders = vi.spyOn(LotLooksLayer.prototype, 'renderLayers');
      let frames = 0;
      m.map.on('render', () => frames++);
      expect(recordAt(m, over(m, [-30, -20]))).toBe(0);
      expect(recordAt(m, over(m, [-30, 20]))).toBe(null);
      for (let i = 0; i < 3; i++) await nextFrame();
      expect([frames, updates.mock.calls.length, renders.mock.calls.length]).toEqual([0, 0, 0]);
      expect(same()).toBe(true);
      // drawn again, even with the ground still set
      m.ground.view.pressed = { lngLat: at(0, 0), groundM: 90 };
      await m.frame();
      expect(same()).toBe(true);
    });
  });

  it('swaps a look and its mark at the same drag position on a hill', async () => {
    // up the hill from the first centres and level with the last
    const ring = squareLot(CENTRE, 60, -30, 120);
    const anchor = ringMean(ring);
    const days = { from: 0, to: 10, parcelId: 'lot', projectId: 'p' };
    const m = await mount(
      lotLooksOf([
        { ...days, kind: LOT_LOOK.slab, ring },
        { ...days, kind: LOT_LOOK.mark, ring, markOf: LOT_LOOK.slab }
      ])
    );
    const edge = tok('light', 'look-stalled-edge'); // the mark's, and round the slab
    const seen: string[] = [];
    const want: string[] = [];
    for (let north = 0; north <= 200; north += 5) {
      const center = at(0, north);
      m.map.jumpTo({ ...SOUTH, center, zoom: 15.55 });
      await m.frame();
      const beside = m.pixelAt(at(-22, 150), 80 + 50);
      const isSlab = near(beside, tok('light', 'look-stalled'));
      const isMark = pixelsNear(m, anchor, 80 + 50, 8).some((px) => near(px, edge, 12));
      expect(isSlab || near(beside, LAND)).toBe(true);
      const centreW = m.clipW(center, m.map.getCenterElevation());
      const zoom = 15.55 + Math.log2(centreW / m.clipW(anchor, groundAt(grid, ...anchor)));
      if (Math.abs(zoom - MARK_ZOOM) < 1e-3) continue;
      seen.push(`${north}: ${[isSlab && 'slab', isMark && 'mark'].filter(Boolean)}`);
      want.push(`${north}: ${zoom < MARK_ZOOM ? 'mark' : 'slab'}`);
    }
    expect(seen).toEqual(want);
    expect(new Set(want.map((w) => w.split(' ')[1]))).toEqual(new Set(['slab', 'mark']));
  });
});
