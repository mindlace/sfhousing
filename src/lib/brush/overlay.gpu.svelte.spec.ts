// GPU test of the brush ring in the page's stack: the ground as drawn, the mesh layer, deck.
import { afterEach, describe, expect, it } from 'vitest';
import type { Layer } from '@deck.gl/core';
import { MapLibreOverlay } from '@deck.gl/maplibre';
import { groundAt } from '$lib/data/ground-codec';
import { createMapGround, type MapGround } from '$lib/map/ground/map-ground';
import { createLotRuntime } from '$lib/map/mesh/lot-control';
import { mountMeshMap, type MeshMap } from '$lib/map/mesh/test/gpu-map';
import { groundBody } from '$lib/map/mesh/test/ground-vertices';
import { hillGrid, offset } from '$lib/map/test/hill-grid';
import {
  BRUSH_COLORS,
  buildOverlayLayers,
  loadOverlayCtors,
  type OverlayCtors,
  type OverlayInput
} from './overlay';

const CENTRE: [number, number] = [-122.42, 37.77];
const RADIUS_M = 60;
const input: OverlayInput = {
  tool: 'paint',
  ring: CENTRE,
  radiusM: RADIUS_M,
  metersPerPixel: 1,
  dark: false,
  ground: null
};

/** Rises north, 1 in 3, from 80 m at CENTRE. */
const slope = (byM = 0) => hillGrid((_, n) => 80 + byM + n / 3, { at: CENTRE, spanM: 1600 });

interface Stage extends MeshMap {
  L: OverlayCtors;
  ground: MapGround;
  overlay: MapLibreOverlay;
  errors: string[];
  /** Hands deck the layers and draws until it has. */
  show(layers: Layer[]): Promise<void>;
  /** The share of `points` round the ring with the tool's colour within a pixel. */
  shown(tool: 'paint' | 'erase', points: [number, number][], heightM: number[]): number;
}

let open: (() => void) | null = null;
afterEach(() => {
  open?.();
  open = null;
});

async function mount(lifted: boolean): Promise<Stage> {
  const grid = slope();
  const ground = createMapGround(lifted ? { terrain: 't', ground: 'g' } : null);
  const groundUrl = URL.createObjectURL(new Blob([await groundBody(grid)]));
  const m = await mountMeshMap({
    fog: false,
    camera: { center: CENTRE, zoom: 15.6, pitch: lifted ? 60 : 0, bearing: 0 },
    // the ground is drawn 2 m over the grid
    ...(lifted
      ? {
          terrain: slope(2),
          runtime: createLotRuntime({ ground }),
          layerOptions: { ground, groundUrl }
        }
      : {})
  });
  const errors: string[] = [];
  const overlay = new MapLibreOverlay({
    interleaved: true,
    layers: [],
    onError: (e: Error) => void errors.push(e.message)
  });
  m.map.addControl(overlay);
  open = () => {
    m.map.removeControl(overlay);
    m.destroy();
    URL.revokeObjectURL(groundUrl);
  };
  const L = await loadOverlayCtors();
  await m.settle();
  return Object.assign(m, {
    L,
    ground,
    overlay,
    errors,
    async show(layers: Layer[]) {
      overlay.setProps({ layers });
      const linked = () =>
        layers.every((l) => {
          const models = l.state ? l.getModels() : [];
          return models.some(
            ({ pipeline }) => (pipeline as { linkStatus?: string }).linkStatus === 'success'
          );
        });
      for (let i = 0; i < 400 && !linked() && errors.length === 0; i++) await m.frame();
      await m.settle();
    },
    shown(tool: 'paint' | 'erase', points: [number, number][], heightM: number[]) {
      const px = m.pixels();
      const w = Math.sqrt(px.length / 4);
      const colour = BRUSH_COLORS.light[tool];
      const has = (x: number, y: number) => {
        for (let row = y - 1; row <= y + 1; row++)
          for (let col = x - 1; col <= x + 1; col++) {
            const i = 4 * ((w - 1 - row) * w + col);
            if (colour.every((c, k) => Math.abs(px[i + k] - c) < 40)) return true;
          }
        return false;
      };
      const seen = points.filter((p, i) => {
        const [x, y] = m.screen(p, heightM[i]).map(Math.floor);
        return has(x, y);
      });
      return seen.length / points.length;
    }
  });
}

/** Points on the ring at `degrees`, and the grid's height there. */
function round(degrees: number[]): [[number, number][], number[]] {
  const points = degrees.map((d) =>
    offset(
      RADIUS_M * Math.cos((d * Math.PI) / 180),
      RADIUS_M * Math.sin((d * Math.PI) / 180),
      CENTRE
    )
  );
  const grid = slope();
  return [points, points.map((p) => groundAt(grid, ...p))];
}
const EVERY_5 = Array.from({ length: 72 }, (_, i) => 5 * i);
/** The middles of the erase ring's 32 dashes. */
const DASHES = Array.from({ length: 32 }, (_, i) => (i + 0.25) * 11.25);

describe('the brush ring in the map', () => {
  it('shows whole over ground drawn above it', async () => {
    const m = await mount(true);
    const { L, ground } = m;
    await m.show(buildOverlayLayers(L, { ...input, ground }));
    expect(m.shown('paint', ...round(EVERY_5))).toBe(1);
    await m.show(buildOverlayLayers(L, { ...input, tool: 'erase', ground }));
    expect(m.shown('erase', ...round(DASHES))).toBe(1);
    // it is the nearness that shows it
    Object.defineProperty(ground.view, 'nearerShare', { get: () => 0, set: () => {} });
    await m.frame();
    expect(m.shown('erase', ...round(DASHES))).toBeLessThan(0.1);
    expect(m.errors).toEqual([]);
  });

  it('becomes a ring of another class once deck has drawn a frame without it', async () => {
    const m = await mount(false);
    const flat = (degrees: number[]) => [round(degrees)[0], degrees.map(() => 0)] as const;
    await m.show(buildOverlayLayers(m.L, input));
    expect(m.shown('paint', ...flat(EVERY_5))).toBe(1);
    // as BrushController does it
    m.overlay.setProps({ layers: [] });
    await new Promise((r) => requestAnimationFrame(r));
    await m.show(buildOverlayLayers(m.L, { ...input, tool: 'erase' }));
    expect(m.shown('erase', ...flat(DASHES))).toBe(1);
    expect(m.shown('paint', ...flat(EVERY_5))).toBe(0);
    expect(m.errors).toEqual([]);
  });
});
