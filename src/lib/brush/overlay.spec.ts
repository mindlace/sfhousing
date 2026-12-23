import { describe, expect, it, vi } from 'vitest';
import type { Layer } from '@deck.gl/core';
import { project } from '$lib/plan';
import { groundAt } from '$lib/data/ground-codec';
import { createMapGround, type MapGroundOwner } from '$lib/map/ground/map-ground';
import { TOKENS, hexToRgba } from '$lib/map/palette';
import { hillGrid } from '$lib/map/test/hill-grid';
import {
  BRUSH_COLORS,
  buildOverlayLayers,
  dashedCircle,
  metersPerPixel,
  type OverlayCtors,
  type OverlayInput
} from './overlay';

type Captured = { kind: 'scatter' | 'path'; props: Record<string, unknown> };

function fakeCtors(): { L: OverlayCtors; made: Captured[] } {
  const made: Captured[] = [];
  const mk = (kind: Captured['kind']) =>
    class {
      props: Record<string, unknown>;
      id: string;
      constructor(props: Record<string, unknown>) {
        this.props = props;
        this.id = props.id as string;
        made.push({ kind, props });
      }
    } as unknown as new (props: Record<string, unknown>) => Layer;
  class GroundHugExtension {
    constructor(readonly opts: { view: unknown }) {}
  }
  return {
    L: {
      ScatterplotLayer: mk('scatter'),
      PathLayer: mk('path'),
      GroundHugExtension: GroundHugExtension as unknown as OverlayCtors['GroundHugExtension']
    },
    made
  };
}

const C: [number, number] = [-122.4194, 37.7749];
const base: OverlayInput = {
  tool: 'paint',
  ring: C,
  radiusM: 30,
  metersPerPixel: 1,
  dark: false,
  ground: null
};

function distM(a: [number, number], b: [number, number]): number {
  const [ax, ay] = project(a[0], a[1]);
  const [bx, by] = project(b[0], b[1]);
  return Math.hypot(ax - bx, ay - by);
}

describe('metersPerPixel', () => {
  it('is 78271.517 m at the equator, zoom 0', () => {
    expect(metersPerPixel(0, 0)).toBeCloseTo(78271.517, 2);
  });

  it('halves per zoom level and shrinks with cos(lat)', () => {
    expect(metersPerPixel(0, 1)).toBeCloseTo(78271.517 / 2, 2);
    expect(metersPerPixel(60, 0)).toBeCloseTo(78271.517 / 2, 1);
  });
});

describe('dashedCircle', () => {
  it('returns 32 two-point dashes whose vertices sit on the radius (±0.5%)', () => {
    const paths = dashedCircle(C, 50);
    expect(paths).toHaveLength(32);
    for (const p of paths) {
      expect(p).toHaveLength(2);
      for (const v of p) {
        const d = distM(C, v);
        expect(Math.abs(d - 50) / 50).toBeLessThan(0.005);
      }
    }
  });

  it('takes n vertices → n/2 dashes', () => {
    expect(dashedCircle(C, 10, 16)).toHaveLength(8);
  });
});

describe('buildOverlayLayers', () => {
  it('draws nothing with no ring', () => {
    const { L, made } = fakeCtors();
    for (const tool of ['paint', 'erase'] as const) {
      expect(buildOverlayLayers(L, { ...base, tool, ring: null })).toEqual([]);
    }
    expect(made).toHaveLength(0);
  });

  it('draws the paint ring as a stroked metres ScatterplotLayer with a 4 px minimum', () => {
    const { L, made } = fakeCtors();
    const layers = buildOverlayLayers(L, base);
    expect(layers).toHaveLength(1);
    expect(made[0].kind).toBe('scatter');
    const p = made[0].props;
    expect(p.id).toBe('brush-ring');
    expect(p.data).toEqual([C]);
    expect((p.getPosition as (d: unknown) => unknown)(C)).toBe(C);
    expect(p.getRadius).toBe(30);
    expect(p.radiusUnits).toBe('meters');
    expect(p.radiusMinPixels).toBe(4);
    expect(p.stroked).toBe(true);
    expect(p.filled).toBe(false);
    expect(p.lineWidthUnits).toBe('pixels');
    expect(p.getLineWidth).toBe(2);
    expect(p.getLineColor).toEqual([...BRUSH_COLORS.light.paint, 255]);
  });

  it('uses the dark palette when dark', () => {
    const { L, made } = fakeCtors();
    buildOverlayLayers(L, { ...base, dark: true });
    expect(made[0].props.getLineColor).toEqual([...BRUSH_COLORS.dark.paint, 255]);
  });

  it('draws the erase ring as a dashed PathLayer of 32 paths', () => {
    const { L, made } = fakeCtors();
    buildOverlayLayers(L, { ...base, tool: 'erase' });
    expect(made[0].kind).toBe('path');
    const p = made[0].props;
    expect(p.id).toBe('brush-ring');
    expect(p.data as unknown[]).toHaveLength(32);
    expect(p.widthUnits).toBe('pixels');
    expect(p.getWidth).toBe(2);
    expect(p.getColor).toEqual([...BRUSH_COLORS.light.erase, 255]);
    const first = (p.data as [number, number][][])[0];
    expect((p.getPath as (d: unknown) => unknown)(first)).toBe(first);
    expect(Math.abs(distM(C, first[0]) - 30) / 30).toBeLessThan(0.005);
  });

  it('grows the erase ring to 4 px when the radius is smaller on screen', () => {
    const { L, made } = fakeCtors();
    buildOverlayLayers(L, { ...base, tool: 'erase', radiusM: 5, metersPerPixel: 10 });
    const first = (made[0].props.data as [number, number][][])[0];
    expect(Math.abs(distM(C, first[0]) - 40) / 40).toBeLessThan(0.005);
  });

  it('draws only the ring, never a swath, for Paint and Erase (partner ruling 2026-10-12)', () => {
    const { L } = fakeCtors();
    for (const tool of ['paint', 'erase'] as const) {
      expect(buildOverlayLayers(L, { ...base, tool }).map((l) => l.id)).toEqual(['brush-ring']);
    }
  });

  it('never uses a generated- or rising- layer id', () => {
    const { L } = fakeCtors();
    for (const tool of ['paint', 'erase'] as const) {
      const layers = buildOverlayLayers(L, { ...base, tool });
      for (const l of layers) expect(l.id).not.toMatch(/^(generated|rising)-/);
    }
  });
});

describe('buildOverlayLayers on the ground', () => {
  type Pt3 = [number, number, number];
  const grid = hillGrid((e, n) => 60 + 40 * Math.sin(e / 45) * Math.cos(n / 60), { at: C });
  const lifted = (): MapGroundOwner => {
    const ground = createMapGround({ terrain: 't', ground: 'g' });
    ground.arrive(grid);
    return ground;
  };
  const flat = (p: Pt3): [number, number] => [p[0], p[1]];

  it('lays the paint ring on the hill, closed, and keeps its radius', () => {
    const { L, made } = fakeCtors();
    const ground = lifted();
    const [l] = buildOverlayLayers(L, { ...base, radiusM: 60, ground });
    const ring = (made[0].props.data as Pt3[][])[0];
    expect(made.map((m) => m.kind)).toEqual(['path']);
    expect(l.id).toBe('brush-ring');
    expect(ring).toHaveLength(129);
    expect(ring[0]).toEqual(ring.at(-1));
    for (const p of ring) {
      expect(p[2]).toBeCloseTo(groundAt(grid, p[0], p[1]), 1);
      expect(distM(C, flat(p))).toBeCloseTo(60, 0);
    }
    expect(new Set(ring.map((p) => Math.round(p[2]))).size).toBeGreaterThan(10); // it is a hill
  });

  it('follows the slope between its points at the largest radius', () => {
    const { L, made } = fakeCtors();
    buildOverlayLayers(L, { ...base, radiusM: 500, ground: lifted() });
    const ring = (made[0].props.data as Pt3[][])[0];
    ring.slice(1).forEach((p, i) => expect(distM(flat(ring[i]), flat(p))).toBeLessThan(8.1));
    for (const p of ring) expect(Math.abs(distM(C, flat(p)) - 500)).toBeLessThan(0.5);
  });

  it('draws the erase ring dashed on the hill', () => {
    const { L, made } = fakeCtors();
    buildOverlayLayers(L, { ...base, tool: 'erase', radiusM: 60, ground: lifted() });
    const dashes = made[0].props.data as Pt3[][];
    expect(dashes).toHaveLength(32);
    for (const p of dashes.flat()) {
      expect(p[2]).toBeCloseTo(groundAt(grid, p[0], p[1]), 1);
      expect(distM(C, flat(p))).toBeCloseTo(60, 0);
    }
  });

  it.each(['paint', 'erase'] as const)(
    'draws the %s ring as a line on the ground, its colour and width as today',
    (tool) => {
      const { L, made } = fakeCtors();
      const ground = lifted();
      buildOverlayLayers(L, { ...base, tool, ground });
      const p = made[0].props;
      expect(p.widthUnits).toBe('pixels');
      expect(p.getWidth).toBe(2);
      expect(p.getColor).toEqual([...BRUSH_COLORS.light[tool], 255]);
      expect(p.parameters).toEqual({ depthWriteEnabled: false });
      expect(p.billboard).toBe(true);
      expect(p.pickable).toBeUndefined();
      const [hug] = p.extensions as { opts: { view: unknown } }[];
      expect(hug).toBeInstanceOf(L.GroundHugExtension);
      expect(hug.opts.view).toBe(ground.view);
    }
  );

  it('grows the paint ring to 4 px when the radius is smaller on screen', () => {
    const { L, made } = fakeCtors();
    buildOverlayLayers(L, { ...base, radiusM: 5, metersPerPixel: 10, ground: lifted() });
    for (const p of (made[0].props.data as Pt3[][])[0])
      expect(distM(C, flat(p))).toBeCloseTo(40, 0);
  });

  it('is the flat ring of today with no ground', () => {
    const failed = lifted();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    failed.fail('no terrain');
    vi.restoreAllMocks();
    const loading = createMapGround({ terrain: 't', ground: 'g' });
    for (const tool of ['paint', 'erase'] as const) {
      const today = fakeCtors();
      buildOverlayLayers(today.L, { ...base, tool });
      expect(today.made[0].kind).toBe(tool === 'paint' ? 'scatter' : 'path');
      expect(today.made[0].props).not.toHaveProperty('extensions');
      expect(today.made[0].props).not.toHaveProperty('parameters');
      for (const ground of [createMapGround(null), failed, loading]) {
        const now = fakeCtors();
        buildOverlayLayers(now.L, { ...base, tool, ground });
        expect(now.made[0].kind).toBe(today.made[0].kind);
        expect(Object.keys(now.made[0].props)).toEqual(Object.keys(today.made[0].props));
        expect(JSON.stringify(now.made[0].props)).toBe(JSON.stringify(today.made[0].props));
      }
    }
  });
});

describe('BRUSH_COLORS', () => {
  it('derives from the brush-paint and brush-erase tokens', () => {
    expect(BRUSH_COLORS.light.paint).toEqual([180, 83, 47]);
    for (const theme of ['light', 'dark'] as const) {
      expect(BRUSH_COLORS[theme].paint).toEqual(
        hexToRgba(TOKENS[theme]['brush-paint']).slice(0, 3)
      );
      expect(BRUSH_COLORS[theme].erase).toEqual(
        hexToRgba(TOKENS[theme]['brush-erase']).slice(0, 3)
      );
    }
  });
});
