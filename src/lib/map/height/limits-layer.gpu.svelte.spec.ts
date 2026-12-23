// GPU test of HeightLimitsLayer (height-lids plan, Task 10): a standalone deck over a 128×64
// canvas, with the tinyLimits() scene. Top-down, the glaze lies
// over open ground and low roofs but not over roofs above the lid, and the lid edge is ink.
// Zoomed out, contours draw and the glaze does not. Pitched, a wall shows its colour unless a box
// in front of it hides it. In rule mode a dimmed rim is lighter than a highlighted one.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Deck, MapView, type Layer, type MapViewState, type Material } from '@deck.gl/core';
import { SolidPolygonLayer } from '@deck.gl/layers';
import { groundAt } from '$lib/data/ground-codec';
import { localFrame } from '$lib/generator/geo';
import { M_PER_DEG_LAT, M_PER_DEG_LNG } from '$lib/plan/geometry';
import { SRC_FZP, SRC_RULE0 } from '$lib/sim/levers/source';
import { createMapGround, type MapGround } from '../ground/map-ground';
import { TOKENS, hexToRgba } from '../palette';
import { hillGrid } from '../test/hill-grid';
import { GroundHugExtension } from '../timelapse/ground-hug-extension';
import type { Theme } from '../types';
import { LABEL_FONT_FAMILY, LABEL_H_PX, labelWidthPx } from './labels';
import {
  LIMITS_LAYER_ID,
  HeightLimitsLayer,
  LimitLabelsLayer,
  PAN_STEP_PX,
  heightLimitsLayer
} from './limits-layer';
import { DIM_ALPHA, GLAZE_ALPHA, type LimitsView } from './limits-style';
import { lotBlock, LOT_D, runLids, scene, tinyLimits, toLngLat } from './test/fixtures';
import type { HeightCity, HeightLids } from './types';

type Rgb = [number, number, number];

const CW = 128;
const CH = 64;
/** The clear colour (opaque magenta): unlike every limits token, so "nothing drawn" is visible. */
const BG: Rgb = [255, 0, 255];
/** Per-channel tolerance (0–255) for an opaque pixel: unlit flat colour, rounding only. */
const TOL = 2;
/** A blended pixel adds the blend's own rounding (8-bit source alpha, rounded result). */
const TOL_BLEND = TOL + 1;
const BOX_RGB: Rgb = [200, 80, 40];

/** `c` at alpha `a` over BG (deck's SRC_ALPHA, ONE_MINUS_SRC_ALPHA). */
const over = (c: Rgb, a: number): Rgb => c.map((v, i) => a * v + (1 - a) * BG[i]) as Rgb;
/** `top` at alpha `a` over `under`. */
const mix = (under: Rgb, top: Rgb, a: number): Rgb =>
  under.map((v, i) => a * top[i] + (1 - a) * v) as Rgb;

const token = (theme: Theme, name: 'limit-ink' | 'limit-edge' | 'limit-glaze' | 'limit-wall') => {
  const [r, g, b, a] = hexToRgba(TOKENS[theme][name]);
  return { rgb: [r, g, b] as Rgb, a: a / 255 };
};

const TINY = tinyLimits();
/** Lots are 7.62 m wide and 30.48 m deep; the 20 m street runs y 60.96–80.96, x 0–22.86. */
const STREET = toLngLat(11.43, 70.96);
/** Lid heights (storiesToM): 4 stories 13.8 m, 6 stories 20 m. */
const Z4 = 13.8;

/** The glaze alpha of the piece whose face holds `ll` (the 4-story region here). */
function glazeAt(lids: HeightLids, ll: [number, number], theme: Theme): number {
  for (const f of lids.faces) {
    if (!inRings(f.rings, ll)) continue;
    const step = lids.pieces.glaze[f.piece];
    return (Math.round(token(theme, 'limit-glaze').a * 255 * GLAZE_ALPHA[step]) / 255) as number;
  }
  throw new Error('no face holds the point');
}
function inRings(rings: Float64Array[], [x, y]: [number, number]): boolean {
  let inside = false;
  for (const r of rings)
    for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
      const [xi, yi, xj, yj] = [r[i], r[i + 1], r[j], r[j + 1]];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
  return inside;
}

/**
 * An unlit extruded 16 m square box centred on `at`, `heightM` tall, packed as the generated
 * controller packs a part (binary positions, a closed clockwise ring, `_normalize: false`).
 */
function solidBox(at: [number, number], heightM: number, rgb: Rgb): Layer {
  const f = localFrame(at);
  const ring = [
    [-8, -8],
    [-8, 8],
    [8, 8],
    [8, -8],
    [-8, -8]
  ].flatMap(([x, y]) => f.to(x, y));
  return new SolidPolygonLayer({
    id: `box-${at.join(',')}-${heightM}`,
    data: {
      length: 1,
      startIndices: new Uint32Array([0]),
      attributes: { getPolygon: { value: new Float64Array(ring), size: 2 } }
    },
    extruded: true,
    _normalize: false,
    _windingOrder: 'CW',
    material: { unlit: true } as Material,
    getElevation: heightM,
    getFillColor: [...rgb, 255]
  } as ConstructorParameters<typeof SolidPolygonLayer>[0]) as unknown as Layer;
}

/** Camera altitude 6 viewport heights (≈ 181 m at z17), above every roof and lid here. */
const view = (at: [number, number], zoom: number, pitch = 0, bearing = 0) =>
  ({ longitude: at[0], latitude: at[1], zoom, pitch, bearing, altitude: 6 }) as MapViewState;

const limits = (
  data: { city: HeightCity; lids: HeightLids } = TINY,
  mode: LimitsView = { kind: 'plain' },
  theme: Theme = 'light',
  ground: MapGround | null = null
) => heightLimitsLayer({ city: data.city, lids: data.lids, mode, theme, ground });

describe('HeightLimitsLayer on the GPU', () => {
  let canvas: HTMLCanvasElement;
  let deck: Deck<MapView>;
  let gl: WebGL2RenderingContext;
  const errors: Error[] = [];

  const lm = () =>
    (
      deck as unknown as {
        layerManager: { getLayers(): Layer[]; needsUpdate(): string | false };
      }
    ).layerManager;
  const live = () => lm().getLayers();
  const nextFrame = () => new Promise<number>((r) => requestAnimationFrame(r));

  /**
   * Sets the layers and view, then waits on deck's own frames until it has settled: every drawn
   * layer initialised and linked, no layer update pending and no redraw pending. Layer updates
   * run only in deck's animation frame, and a composite sees a new viewport when it is drawn, so
   * it updates its sublayers (the label text) on the frame after that: a fixed wait reads stale
   * state whenever the machine is slow to give a frame. Our rAF callback, requested after
   * deck's, runs after deck's frame.
   */
  async function render(layers: Layer[], viewState: MapViewState) {
    deck.setProps({ layers, viewState });
    const linked = () => {
      const all = live();
      if (!layers.every((l) => all.includes(l))) return false;
      const drawn = all.filter((l) => !l.isComposite);
      return drawn.every(
        (l) =>
          l.state != null &&
          l.getModels().length > 0 &&
          l
            .getModels()
            .every((m) => (m.pipeline as { linkStatus?: string }).linkStatus !== 'pending')
      );
    };
    const settled = () => linked() && !lm().needsUpdate() && !deck.needsRedraw();
    for (let i = 0; i < 300; i++) {
      await nextFrame();
      if (settled()) break;
      // a draw skipped for a pending link is redrawn once it links
      if (!linked()) deck.redraw('link');
    }
    expect(settled()).toBe(true);
    deck.redraw('test');
    const buf = new Uint8Array(CW * CH * 4);
    gl.readPixels(0, 0, CW, CH, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    return {
      /** The pixel holding (x, y) in canvas px (top-left origin). */
      at(x: number, y: number): Rgb {
        const i = 4 * ((CH - 1 - Math.floor(y)) * CW + Math.floor(x));
        return [buf[i], buf[i + 1], buf[i + 2]];
      }
    };
  }

  /** Canvas px of a point, at height z metres. */
  const toPx = (ll: [number, number], z = 0): [number, number] => {
    const [x, y] = deck.getViewports()[0].project([ll[0], ll[1], z]);
    return [x, y];
  };
  /**
   * Canvas px of the point of `piece`'s rims nearest `ll` (rims follow the 2 m lid raster, so a
   * lot edge's rim can sit up to a metre off the lot line).
   */
  const rimPx = (lids: HeightLids, piece: number, ll: [number, number]): [number, number] => {
    const { starts, positions: p, piece: owner } = lids.rims;
    const [mx, my] = [M_PER_DEG_LNG, M_PER_DEG_LAT];
    let best: [number, number, number] = [0, 0, 0];
    let bestD = Infinity;
    for (let k = 0; k + 1 < starts.length; k++) {
      if (owner[k] !== piece) continue;
      for (let v = starts[k]; v + 1 < starts[k + 1]; v++) {
        const [ax, ay, az, bx, by] = [
          p[3 * v],
          p[3 * v + 1],
          p[3 * v + 2],
          p[3 * v + 3],
          p[3 * v + 4]
        ];
        const dx = (bx - ax) * mx;
        const dy = (by - ay) * my;
        const len2 = dx * dx + dy * dy;
        const t =
          len2 === 0
            ? 0
            : Math.max(0, Math.min(1, ((ll[0] - ax) * mx * dx + (ll[1] - ay) * my * dy) / len2));
        const q: [number, number, number] = [ax + (bx - ax) * t, ay + (by - ay) * t, az];
        const d = Math.hypot((q[0] - ll[0]) * mx, (q[1] - ll[1]) * my);
        if (d < bestD) [best, bestD] = [q, d];
      }
    }
    return toPx([best[0], best[1]], best[2]);
  };
  const subIds = () => live().map((l) => l.id);

  /**
   * A drawn edge: the neutral edge (with any glaze under it) over the background at some alpha.
   * Thin lines cover a pixel partly, so the alpha is a range, not a value: seen (≥ 0.15) and
   * lighter than solid ink (≤ 0.75, the edge's 0.45 plus the densest glaze under it).
   */
  const expectEdge = (got: Rgb) => {
    const ink = token('light', 'limit-edge').rgb;
    const a = (BG[0] - got[0]) / (BG[0] - ink[0]);
    expect(a, `edge alpha of rgb(${got.join(',')})`).toBeGreaterThanOrEqual(0.15);
    expect(a, `edge alpha of rgb(${got.join(',')})`).toBeLessThanOrEqual(0.75);
    expectPx(got, mix(BG, ink, a), 8);
  };

  const expectPx = (got: Rgb, want: Rgb, tol: number) =>
    expect(
      Math.max(...got.map((v, i) => Math.abs(v - want[i]))),
      `got rgb(${got.join(',')}) want rgb(${want.map(Math.round).join(',')})`
    ).toBeLessThanOrEqual(tol);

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
        viewState: view(STREET, 17),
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

  it.each(['light', 'dark'] as const)(
    '%s top-down z17: open ground under a lid is the glaze over the ground',
    async (theme) => {
      const px = await render([limits(TINY, { kind: 'plain' }, theme)], view(STREET, 17));
      const glaze = token(theme, 'limit-glaze');
      expectPx(
        px.at(...toPx(STREET, Z4)),
        over(glaze.rgb, glazeAt(TINY.lids, STREET, theme)),
        TOL_BLEND
      );
      expect(errors).toEqual([]);
    }
  );

  it('a roof above the lid is untinted; a roof below it is tinted', async () => {
    const tallAt = toLngLat(2, 70.96);
    const lowAt = toLngLat(20, 70.96);
    const px = await render(
      [solidBox(tallAt, 30, BOX_RGB), solidBox(lowAt, 6, BOX_RGB), limits()],
      view(STREET, 17)
    );
    expectPx(px.at(...toPx(tallAt, 30)), BOX_RGB, TOL);
    const glaze = token('light', 'limit-glaze');
    expectPx(
      px.at(...toPx(lowAt, 6)),
      mix(BOX_RGB, glaze.rgb, glazeAt(TINY.lids, lowAt, 'light')),
      TOL_BLEND
    );
    expect(errors).toEqual([]);
  });

  it('the lid edge draws the edge colour', async () => {
    const px = await render([limits()], view(STREET, 17));
    // the west edge of the 4-story region (x = 0) at the street's latitude
    expectEdge(px.at(...rimPx(TINY.lids, 0, toLngLat(0, 70.96))));
    expect(errors).toEqual([]);
  });

  it('z13: contours draw, glaze does not', async () => {
    // A 305 × 244 m block of one limit: at z13 (≈ 15 m/px) its contour runs ≥ 8 px from the
    // centre, clear of the centre pixel, and its one contour label sits on the contour.
    const sc = scene(lotBlock(0, 0, 40, 8, () => ({ existing: 1 })));
    const big = { city: sc.city, lids: runLids(sc.input) };
    const centre = toLngLat(152.4, 121.92);
    const px = await render([limits(big)], view(centre, 13));
    expect(subIds()).toContain(`${LIMITS_LAYER_ID}-contours`);
    // hidden, not dropped: deck keeps the lid sublayers' GPU state across the fade
    const glazeLayer = live().find((l) => l.id === `${LIMITS_LAYER_ID}-glaze`);
    expect(glazeLayer?.props.visible).toBe(false);
    expect(live().find((l) => l.id === `${LIMITS_LAYER_ID}-contours`)?.props.visible).toBe(true);
    // the contour's longest segment, at its midpoint
    const { starts, positions } = big.city.chains;
    let best = -1;
    let bestLen = 0;
    for (let v = starts[0]; v + 1 < starts[1]; v++) {
      const d = Math.hypot(
        positions[2 * v + 2] - positions[2 * v],
        positions[2 * v + 3] - positions[2 * v + 1]
      );
      if (d > bestLen) [best, bestLen] = [v, d];
    }
    const mid: [number, number] = [
      (positions[2 * best] + positions[2 * best + 2]) / 2,
      (positions[2 * best + 1] + positions[2 * best + 3]) / 2
    ];
    expectEdge(px.at(...toPx(mid)));
    expectPx(px.at(...toPx(centre)), BG, TOL);
    expect(errors).toEqual([]);
  });

  describe('pitched 60°', () => {
    // The 6-story exception's west wall (x = 7.62, y 0–30.48, 13.8–20 m), seen from the south-west.
    const wallAt = toLngLat(7.62, 5);
    const wallZ = 17;
    // The view centre is the ground point ~29 m on along the line of sight, so the wall point lands
    // near the canvas centre; the region's label sits ~20 px above it.
    const pitched = view(toLngLat(7.62 + 20.8, 5 + 20.8), 17, 60, 45);

    it('the wall between 4 and 6 stories shows the wall colour', async () => {
      const px = await render([limits()], pitched);
      const wall = token('light', 'limit-wall');
      expectPx(px.at(...toPx(wallAt, wallZ)), over(wall.rgb, wall.a), TOL_BLEND);
      expect(errors).toEqual([]);
    });

    it('a box in front hides it', async () => {
      const px = await render([solidBox(toLngLat(-6, -9), 40, BOX_RGB), limits()], pitched);
      expectPx(px.at(...toPx(wallAt, wallZ)), BOX_RGB, TOL);
      expect(errors).toEqual([]);
    });
  });

  it('rule mode: a dimmed rim is lighter than a highlighted one', async () => {
    // 4 stories by FZP south of a 20 m street, 6 stories by rule 'r' north of it.
    const north = 2 * LOT_D + 20;
    const sc = scene(
      [
        ...lotBlock(0, 0, 3, 2, () => ({ stories: 4, src: SRC_FZP })),
        ...lotBlock(0, north, 3, 2, () => ({ stories: 6, src: SRC_RULE0 }))
      ],
      { sourceIds: ['r'] }
    );
    const data = { city: sc.city, lids: runLids(sc.input) };
    const px = await render([limits(data, { kind: 'rule', ruleId: 'r' })], view(STREET, 17));
    const dimmed = px.at(...rimPx(data.lids, 0, toLngLat(11.43, 2 * LOT_D))); // FZP, north edge
    const full = px.at(...rimPx(data.lids, 1, toLngLat(11.43, north))); // rule 'r', south edge
    const sum = (c: Rgb) => c[0] + c[1] + c[2];
    expectEdge(full);
    expect(sum(dimmed)).toBeGreaterThan(sum(full) + 100);
    expect(errors).toEqual([]);
  });

  it('paint mode draws the paint pieces dashed; plain does not', async () => {
    await render([limits(TINY, { kind: 'paint' })], view(STREET, 17));
    expect(subIds()).toContain(`${LIMITS_LAYER_ID}-rims-dashed`);
    await render([limits()], view(STREET, 17));
    expect(subIds()).not.toContain(`${LIMITS_LAYER_ID}-rims-dashed`);
  });

  it('rule mode draws the labels of other sources in a dimmed sublayer; plain draws one set', async () => {
    const dimId = `${LIMITS_LAYER_ID}-lid-labels-text-dim`;
    const fullId = `${LIMITS_LAYER_ID}-lid-labels-text`;
    // a selected rule that decides no lot: every lid label belongs to another source
    await render([limits(TINY, { kind: 'rule', ruleId: 'none' })], view(STREET, 17));
    await render([limits(TINY, { kind: 'rule', ruleId: 'none' })], view(STREET, 17));
    expect(subIds()).toContain(dimId);
    const dim = live().find((l) => l.id === dimId)!;
    expect((dim.props.data as unknown[]).length).toBeGreaterThan(0);
    const ink = hexToRgba(TOKENS.light['limit-ink']);
    expect((dim.props as unknown as { getColor: number[] }).getColor).toEqual([
      ink[0],
      ink[1],
      ink[2],
      Math.round(ink[3] * DIM_ALPHA)
    ]);
    expect((live().find((l) => l.id === fullId)!.props.data as unknown[]).length).toBe(0);
    await render([limits()], view(STREET, 17));
    await render([limits()], view(STREET, 17));
    expect(subIds()).not.toContain(dimId);
    expect(errors).toEqual([]);
  });

  it('zooming across the fade keeps the sublayers and their GPU state', async () => {
    const find = (id: string) => live().find((l) => l.id === `${LIMITS_LAYER_ID}-${id}`);
    await render([limits()], view(STREET, 13));
    const glaze = find('glaze')!.getModels()[0];
    const walls = find('walls')!.getModels()[0];
    expect(find('glaze')!.props.visible).toBe(false);
    await render([limits()], view(STREET, 17));
    expect(find('glaze')!.props.visible).toBe(true);
    expect(find('glaze')!.getModels()[0]).toBe(glaze);
    expect(find('walls')!.getModels()[0]).toBe(walls);
    const contours = find('contours')!.getModels()[0];
    expect(find('contours')!.props.visible).toBe(false);
    await render([limits()], view(STREET, 13));
    expect(find('contours')!.getModels()[0]).toBe(contours);
    expect(errors).toEqual([]);
  });

  type Shown = { text: string; position: [number, number, number] };
  const shownLabels = () =>
    (live().find((l) => l.id === `${LIMITS_LAYER_ID}-lid-labels-text`)?.props.data ??
      []) as Shown[];

  it('labels draw in the system sans with a visible halo', async () => {
    const i = TINY.lids.labels.minZoom.findIndex((z) => z <= 17);
    const p = TINY.lids.labels.position;
    const at: [number, number] = [p[3 * i], p[3 * i + 1]];
    const px = await render([limits(TINY, { kind: 'plain' }, 'light')], view(at, 17));
    const text = live().find((l) => l.id === `${LIMITS_LAYER_ID}-lid-labels-text`)!;
    expect((text.props as { fontFamily?: string }).fontFamily).toBe(LABEL_FONT_FAMILY);
    const halo = hexToRgba(TOKENS.light['limit-halo']);
    let n = 0;
    for (let y = 0; y < CH; y++)
      for (let x = 0; x < CW; x++) {
        const c = px.at(x, y);
        if (c.every((v, k) => Math.abs(v - halo[k]) <= 8)) n++;
      }
    // a 2 px halo round the glyphs of one label: well over a hundred pixels (a 0.3 px one: none)
    expect(n).toBeGreaterThan(100);
    expect(errors).toEqual([]);
  });

  it('pitched, the paint-mode labels shown never overlap on screen', async () => {
    // A region's paint part and rest labelled 12 m apart north-south at one height: clear of each
    // other top-down (about 50 px at z18), squeezed together once pitched.
    const north = 12 / M_PER_DEG_LAT;
    const lids: HeightLids = {
      ...TINY.lids,
      paintLabels: {
        text: ['4 stories · +16 floors', '4 stories · +41 floors'],
        position: Float64Array.of(STREET[0], STREET[1], Z4, STREET[0], STREET[1] + north, Z4),
        minZoom: Uint8Array.of(15, 15)
      }
    };
    for (const [zoom, pitch, bearing] of [
      [18, 0, 0],
      [17, 60, -20],
      [18, 70, 0],
      [18, 60, 90]
    ]) {
      await render(
        [limits({ ...TINY, lids }, { kind: 'paint' })],
        view(STREET, zoom, pitch, bearing)
      );
      const shown = shownLabels();
      if (pitch === 0) expect(shown).toHaveLength(2);
      const boxes = shown.map((l) => {
        const [x, y] = toPx([l.position[0], l.position[1]], l.position[2]);
        return { x, y, hw: labelWidthPx(l.text) / 2, hh: LABEL_H_PX / 2 };
      });
      for (let i = 0; i < boxes.length; i++)
        for (let j = i + 1; j < boxes.length; j++) {
          const [p, q] = [boxes[i], boxes[j]];
          const overlap = Math.abs(p.x - q.x) < p.hw + q.hw && Math.abs(p.y - q.y) < p.hh + q.hh;
          expect(overlap, `z${zoom} pitch ${pitch} bearing ${bearing}`).toBe(false);
        }
    }
    expect(errors).toEqual([]);
  });

  it('leaves nothing of itself with deck when it goes', async () => {
    await render([limits()], view(STREET, 17));
    const { context } = live().find((l) => l.id === LIMITS_LAYER_ID)!;
    const unsubscribe = vi.spyOn(context.resourceManager, 'unsubscribe');
    await render([], view(STREET, 17));
    expect(unsubscribe).toHaveBeenCalledWith({ consumerId: LIMITS_LAYER_ID });
    unsubscribe.mockRestore();
  });

  it('is `sim-height-limits`, a HeightLimitsLayer', () => {
    const layer = limits();
    expect(layer).toBeInstanceOf(HeightLimitsLayer);
    expect(layer.id).toBe(LIMITS_LAYER_ID);
    expect(LIMITS_LAYER_ID).toBe('sim-height-limits');
  });

  it('a viewport change updates only across an integer zoom or inside the fade', () => {
    const layer = limits();
    const should = (was: number, zoom: number) => {
      layer.state = { zoom: was } as HeightLimitsLayer['state'];
      return layer.shouldUpdateState({
        changeFlags: { viewportChanged: true, propsOrDataChanged: false },
        context: { viewport: { zoom } }
      } as unknown as Parameters<HeightLimitsLayer['shouldUpdateState']>[0]);
    };
    expect(should(16.2, 16.7)).toBe(false);
    expect(should(16.7, 17.1)).toBe(true);
    expect(should(15.0, 15.2)).toBe(true);
    expect(should(15.4, 15.6)).toBe(true);
    expect(should(13.2, 13.9)).toBe(false);
    // a pan at a fixed zoom inside the fade (or on its edge) never re-renders
    expect(should(15.0, 15.0)).toBe(false);
    expect(should(15.5, 15.5)).toBe(false);
    expect(should(14.5, 14.5)).toBe(false);
  });

  it('a pitch, bearing or pitched long-pan step reruns the label layer only; a flat pan never', () => {
    const vp = (o: Record<string, number>) => ({
      zoom: 16.2,
      pitch: 30,
      bearing: 0,
      longitude: STREET[0],
      latitude: STREET[1],
      width: 800,
      height: 600,
      ...o
    });
    const labels = new LimitLabelsLayer({
      id: 'x',
      set: TINY.lids.labels,
      ink: [0, 0, 0, 255],
      halo: [255, 255, 255, 255]
    });
    const shouldLabels = (was: Record<string, number>, now: Record<string, number>) => {
      labels.state = { key: LimitLabelsLayer.labelKey(vp(was)) };
      return labels.shouldUpdateState({
        changeFlags: { viewportChanged: true, propsOrDataChanged: false },
        context: { viewport: vp(now) }
      } as unknown as Parameters<LimitLabelsLayer['shouldUpdateState']>[0]);
    };
    const parent = limits();
    const shouldParent = (now: Record<string, number>) => {
      parent.state = { zoom: 16.2 } as HeightLimitsLayer['state'];
      return parent.shouldUpdateState({
        changeFlags: { viewportChanged: true, propsOrDataChanged: false },
        context: { viewport: vp(now) }
      } as unknown as Parameters<HeightLimitsLayer['shouldUpdateState']>[0]);
    };
    const far = { longitude: STREET[0] + 0.02, latitude: STREET[1] + 0.02 };
    expect(shouldLabels({}, { longitude: STREET[0] + 1e-5 })).toBe(false);
    expect(shouldLabels({}, { pitch: 45 })).toBe(true);
    expect(shouldLabels({}, { bearing: 30 })).toBe(true);
    expect(shouldLabels({}, far)).toBe(true);
    expect(shouldLabels({ pitch: 0 }, { pitch: 0, ...far })).toBe(false);
    for (const now of [{ pitch: 45 }, { bearing: 30 }, far] as Record<string, number>[])
      expect(shouldParent(now)).toBe(false);
    // each axis steps at its own scale: PAN_STEP_PX at the integer zoom, east-west as north-south
    const key = (lng: number, lat: number) =>
      LimitLabelsLayer.labelKey(vp({ longitude: lng, latitude: lat })).split(':');
    const stepM = PAN_STEP_PX * ((78271.517 * 0.7906233208295852) / 2 ** 16);
    const lngKey = (d: number) => Number(key(STREET[0] + d / M_PER_DEG_LNG, STREET[1])[3]);
    const latKey = (d: number) => Number(key(STREET[0], STREET[1] + d / M_PER_DEG_LAT)[4]);
    expect(lngKey(stepM) - lngKey(0)).toBe(1);
    expect(latKey(stepM) - latKey(0)).toBe(1);
  });

  it('a pan inside a key step, and one across it keeping the kept set, keep the text data and rebuild no lid sublayer', async () => {
    const i = TINY.lids.labels.minZoom.findIndex((z) => z <= 17);
    const p = TINY.lids.labels.position;
    const at: [number, number] = [p[3 * i], p[3 * i + 1]];
    const layer = limits();
    const find = (id: string) => live().find((l) => l.id === `${LIMITS_LAYER_ID}-${id}`)!;
    const keyAt = (lng: number) =>
      LimitLabelsLayer.labelKey({ ...view([lng, at[1]], 17, 30), width: CW, height: CH });
    // the first lng east of `at` where the key changes
    const dLng = 1 / M_PER_DEG_LNG; // 1 m
    let b = 0;
    while (keyAt(at[0] + b * dLng) === keyAt(at[0]) && b < 2000) b++;
    expect(b).toBeLessThan(2000);
    const before = at[0] + (b - 1) * dLng;
    const after = at[0] + b * dLng;
    await render([layer], view([before, at[1]], 17, 30));
    const text0 = find('lid-labels-text');
    const data0 = text0.props.data;
    expect((data0 as unknown[]).length).toBeGreaterThan(0);
    const [glaze, walls, rims] = [find('glaze'), find('walls'), find('rims')];
    const labelLayer = find('lid-labels');
    const key0 = (labelLayer.state as { key: string }).key;
    // inside the step
    await render([layer], view([before - 0.3 * dLng, at[1]], 17, 30));
    expect(find('lid-labels-text').props.data).toBe(data0);
    // across it
    await render([layer], view([after, at[1]], 17, 30));
    expect((find('lid-labels').state as { key: string }).key).not.toBe(key0);
    expect(find('lid-labels-text').props.data).toBe(data0);
    expect(find('glaze')).toBe(glaze);
    expect(find('walls')).toBe(walls);
    expect(find('rims')).toBe(rims);
    expect(errors).toEqual([]);
  });

  it('zooming through the fade at one integer zoom reruns no collision and keeps the text data', async () => {
    // one lid label shown from z15, at the view centre
    const lids: HeightLids = {
      ...TINY.lids,
      labels: {
        text: ['4 stories · +16 floors'],
        position: Float64Array.of(STREET[0], STREET[1], Z4),
        minZoom: Uint8Array.of(15)
      }
    };
    const layer = limits({ ...TINY, lids });
    const find = (id: string) => live().find((l) => l.id === `${LIMITS_LAYER_ID}-${id}`)!;
    const shownMemo = () => (find('lid-labels').state as { shown: unknown }).shown;
    const at = (zoom: number) => view(STREET, zoom, 30);
    await render([layer], at(15.1));
    const data0 = find('lid-labels-text').props.data;
    const memo0 = shownMemo();
    expect((data0 as unknown[]).length).toBeGreaterThan(0);
    const op0 = find('lid-labels').props.opacity;
    const runs = LimitLabelsLayer.collisions;
    for (const zoom of [15.2, 15.3, 15.45]) {
      await render([layer], at(zoom));
      expect(find('lid-labels').props.opacity).not.toBe(op0);
      expect(LimitLabelsLayer.collisions).toBe(runs);
      expect(shownMemo()).toBe(memo0);
      expect(find('lid-labels-text').props.data).toBe(data0);
    }
    expect(errors).toEqual([]);
  });

  describe('on the ground', () => {
    /** A slope of one in two up to the east, 20 m high at the street: under the camera. */
    const slope = hillGrid((e) => 20 + e / 2, { at: STREET, spanM: 600 });
    const FILES = { terrain: 't', ground: 'g' };
    const onSlope = () => {
      const ground = createMapGround(FILES);
      ground.arrive(slope);
      return ground;
    };
    const plain: LimitsView = { kind: 'plain' };
    const sub = (id: string) => live().find((l) => l.id === `${LIMITS_LAYER_ID}-${id}`);
    const dataOf = (id: string) => sub(id)?.props.data as unknown;
    const until = async (is: () => boolean) => {
      for (let i = 0; i < 300 && !is(); i++) await nextFrame();
      expect(is()).toBe(true);
    };
    // deck keeps a layer's state by its id: each test starts with none
    beforeEach(async () => {
      deck.setProps({ layers: [] });
      await until(() => live().length === 0);
    });
    const isDraped = () => {
      const data = dataOf('glaze');
      return data !== undefined && !Array.isArray(data);
    };
    async function renderDraped(layer: Layer, viewState: MapViewState) {
      deck.setProps({ layers: [layer], viewState });
      await until(isDraped);
      return render([layer], viewState);
    }
    /** What each lid sublayer is given, but for the props every layer has of itself. */
    const given = () =>
      Object.fromEntries(
        ['glaze', 'walls', 'rims', 'lid-labels', 'contours', 'contour-labels'].map((id) => {
          const p = sub(id)!.props as unknown as Record<string, unknown>;
          return [
            id,
            [p.data, p.positionFormat, p._normalize, p.billboard, p.extensions, p.parameters, p.set]
          ];
        })
      );

    it('sends the worker’s heights as they are with no ground', async () => {
      for (const ground of [null, createMapGround(null)]) {
        await render([limits(TINY, plain, 'light', ground)], view(STREET, 17));
        const { city, lids } = TINY;
        const off = { depthWriteEnabled: false };
        const now = given();
        expect(now.glaze).toEqual([lids.faces, 'XYZ', true, undefined, [], off, undefined]);
        expect(now.glaze[0]).toBe(lids.faces);
        expect(now.walls[0]).toBe(lids.walls);
        expect(now['lid-labels'][6]).toBe(lids.labels);
        expect(now['contour-labels'][6]).toBe(city.labels);
        expect(now.rims.slice(1)).toEqual(['XYZ', undefined, false, [], off, undefined]);
        expect(now.contours.slice(1)).toEqual(['XY', undefined, false, [], off, undefined]);
        for (const [id, from] of [
          ['rims', lids.rims.positions],
          ['contours', city.chains.positions]
        ] as const)
          for (const { path } of now[id][0] as { path: Float64Array }[])
            expect(path.buffer).toBe(from.buffer);
      }
      expect(errors).toEqual([]);
    });

    it('draws the glaze, a wall and a rim at their height above the slope', async () => {
      const layer = limits(TINY, plain, 'light', onSlope());
      const over4 = Z4 + groundAt(slope, ...STREET);
      let px = await renderDraped(layer, view(STREET, 17));
      const glaze = token('light', 'limit-glaze');
      expectPx(
        px.at(...toPx(STREET, over4)),
        over(glaze.rgb, glazeAt(TINY.lids, STREET, 'light')),
        TOL_BLEND
      );
      const [x, y] = toPx(toLngLat(-4, 70.96), over4);
      expectPx(px.at(x, y), BG, TOL);

      const wallAt = toLngLat(7.62, 5);
      const wallM = 17 + groundAt(slope, ...wallAt);
      // the camera looks at the wall: as far beyond it on the ground as it is high
      const away = (wallM * Math.tan(Math.PI / 3)) / Math.SQRT2;
      px = await render([layer], view(toLngLat(7.62 + away, 5 + away), 17, 60, 45));
      const wall = token('light', 'limit-wall');
      expectPx(px.at(...toPx(wallAt, wallM)), over(wall.rgb, wall.a), TOL_BLEND);
      expect(errors).toEqual([]);
    });

    it('lays contours on the slope, drawn nearer by the map’s share', async () => {
      const ground = onSlope();
      await renderDraped(limits(TINY, plain, 'light', ground), view(STREET, 15));
      await until(() => !Array.isArray(dataOf('contours')));
      const { extensions } = sub('contours')!.props as unknown as {
        extensions: GroundHugExtension[];
      };
      expect(extensions).toHaveLength(1);
      expect(extensions[0]).toBeInstanceOf(GroundHugExtension);
      expect(extensions[0].opts.view).toBe(ground.view);
      const { value } = (dataOf('contours') as { attributes: { getPath: { value: Float64Array } } })
        .attributes.getPath;
      expect(value.length).toBeGreaterThan(0);
      for (let i = 0; i < value.length; i += 3)
        expect(value[i + 2]).toBe(groundAt(slope, value[i], value[i + 1]));
      for (const id of ['glaze', 'walls', 'rims'])
        expect((sub(id)!.props as { extensions: unknown[] }).extensions).toEqual([]);
      expect(errors).toEqual([]);
    });

    it('drapes once for a set of lids', async () => {
      const ground = onSlope();
      const before = HeightLimitsLayer.drapes;
      await renderDraped(limits(TINY, plain, 'light', ground), view(STREET, 17, 30));
      await until(() => dataOf('contours') !== undefined);
      expect(HeightLimitsLayer.drapes).toBe(before + 2); // the lids and the contours
      const ids = ['glaze', 'walls', 'rims', 'contours'];
      const data = ids.map(dataOf);
      const { value } = (data[0] as { attributes: { getPolygon: { value: Float64Array } } })
        .attributes.getPolygon;
      const uploads: number[] = [];
      const spies = (['bufferData', 'bufferSubData'] as const).map((name) => {
        const real = gl[name].bind(gl) as (...a: unknown[]) => void;
        return vi.spyOn(gl, name).mockImplementation(((...a: unknown[]) => {
          for (const v of a) if (ArrayBuffer.isView(v)) uploads.push(v.byteLength);
          real(...a);
        }) as never);
      });
      try {
        const far = [STREET[0] + 3e-4, STREET[1]] as [number, number];
        await render([limits(TINY, plain, 'light', ground)], view(far, 17, 30)); // a pan
        await render([limits(TINY, plain, 'dark', ground)], view(far, 17, 30));
        for (const mode of [{ kind: 'fzp' }, { kind: 'rule', ruleId: 'x' }] as LimitsView[])
          await render([limits(TINY, mode, 'dark', ground)], view(far, 17, 30));
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
      expect(HeightLimitsLayer.drapes).toBe(before + 2);
      ids.forEach((id, i) => expect(dataOf(id)).toBe(data[i]));
      // no positions again: they are the largest thing sent, in two singles each
      expect(uploads.length).toBeGreaterThan(0);
      expect(Math.max(...uploads)).toBeLessThan(value.byteLength);
      expect(errors).toEqual([]);
    });

    it('fades and labels by the zoom held through a drag', async () => {
      const ground = onSlope();
      const layer = limits(TINY, plain, 'light', ground);
      const opacityOf = (id: string) => {
        const { opacity, visible } = sub(id)!.props;
        return visible ? opacity : 0;
      };
      const ids = ['glaze', 'walls', 'rims', 'lid-labels', 'contours', 'contour-labels'];
      const labelKey = () => (sub('lid-labels')!.state as { key: string }).key;
      // the gate, the middle of the fade and a whole zoom, each just crossed by the drift
      for (const [held, own] of [
        [14.6, 14.48],
        [15, 14.86],
        [16.02, 15.9]
      ]) {
        ground.view.gateShift = 0;
        await renderDraped(layer, view(STREET, held));
        const [before, key] = [ids.map(opacityOf), labelKey()];
        expect(before[0]).toBeGreaterThan(0);
        ground.view.gateShift = held - own;
        await render([layer], view(STREET, own));
        ids.forEach((id, i) => expect(opacityOf(id), `${id} at ${held}`).toBeCloseTo(before[i], 4));
        expect(labelKey()).toBe(key);
      }
      // a map that turns flat reads its own zoom at once, whatever the last frame held
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      ground.view.gateShift = 0.2;
      ground.fail('lost');
      vi.restoreAllMocks();
      await render([layer], view(STREET, 14.45));
      expect(opacityOf('glaze')).toBe(0);
      expect(opacityOf('contours')).toBe(1);
      expect(errors).toEqual([]);
    });

    it('waits for the ground, drapes as it arrives and is flat when it is lost', async () => {
      const ground = createMapGround(FILES);
      const layer = limits(TINY, plain, 'light', ground);
      const before = HeightLimitsLayer.drapes;
      await render([layer], view(STREET, 17));
      expect(subIds()).toEqual([LIMITS_LAYER_ID]);
      // the layer hears of it itself: no new props
      ground.arrive(slope);
      await until(() => isDraped() && dataOf('contours') !== undefined);
      expect(HeightLimitsLayer.drapes).toBe(before + 2);
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      ground.fail('lost');
      expect(warn).toHaveBeenCalledTimes(1);
      warn.mockRestore();
      await until(() => dataOf('glaze') === TINY.lids.faces);
      const px = await render([layer], view(STREET, 17));
      expect(given().contours.slice(1, 5)).toEqual(['XY', undefined, false, []]);
      const glaze = token('light', 'limit-glaze');
      expectPx(
        px.at(...toPx(STREET, Z4)),
        over(glaze.rgb, glazeAt(TINY.lids, STREET, 'light')),
        TOL_BLEND
      );
      expect(errors).toEqual([]);
    });

    it('keeps the old lids until the new ones are whole', async () => {
      const ground = onSlope();
      const at = view(STREET, 17);
      await renderDraped(limits(TINY, plain, 'light', ground), at);
      const old = dataOf('glaze');
      const sc = scene(lotBlock(0, 0, 12, 4, (i) => ({ stories: 2 + i })));
      const next = { city: TINY.city, lids: runLids(sc.input) };
      deck.setProps({ layers: [limits(next, plain, 'light', ground)] });
      const seen = new Set<unknown>();
      for (let i = 0; i < 300 && !(dataOf('glaze') !== old && seen.size > 1); i++) {
        for (const id of ['glaze', 'walls', 'rims']) expect(sub(id)).toBeDefined();
        seen.add(dataOf('glaze'));
        // one set's all together: its walls came with its glaze
        expect(dataOf('walls') === TINY.lids.walls).toBe(false);
        await nextFrame();
      }
      expect([...seen][0]).toBe(old);
      expect(seen.size).toBe(2);
      expect((dataOf('glaze') as { length: number }).length).toBe(next.lids.faces.length);
      expect(errors).toEqual([]);
    });

    it('paint mode dashes the paint rims on the slope and hides them from the solid ones', async () => {
      const ground = onSlope();
      await renderDraped(limits(TINY, { kind: 'paint' }, 'light', ground), view(STREET, 17));
      const dashes = dataOf('rims-dashed') as { path: number[][] }[];
      expect(dashes.length).toBeGreaterThan(0);
      const paintM = Z4;
      for (const { path } of dashes)
        for (const [lng, lat, z] of path)
          expect(Math.abs(z - paintM - groundAt(slope, lng, lat))).toBeLessThan(0.1);
      await render([limits(TINY, plain, 'light', ground)], view(STREET, 17));
      expect(sub('rims-dashed')).toBeUndefined();
      expect(errors).toEqual([]);
    });
  });
});
