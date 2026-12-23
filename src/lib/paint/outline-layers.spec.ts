import { describe, expect, it } from 'vitest';
import type { Layer } from '@deck.gl/core';
import type { OverlayCtors } from '$lib/brush/overlay';
import { groundAt } from '$lib/data/ground-codec';
import { createMapGround } from '$lib/map/ground/map-ground';
import { hillGrid } from '$lib/map/test/hill-grid';
import { M_PER_DEG_LAT, M_PER_DEG_LNG } from '$lib/plan/geometry';
import { TOKENS, hexToRgba } from '$lib/map/palette';
import type { LotOutlines } from '$lib/sim/outlines';
import type { LotOutlinesResult } from '$lib/sim/timeline-protocol';
import { paintedOutlineLayers } from './outline-layers';

type Pt = [number, number];
const CENTRE: Pt = [-122.4194, 37.7749];

/** A closed square of side `sideM` metres, as lng/lat. */
function squareRing(c: Pt, sideM: number): Pt[] {
  const dx = sideM / M_PER_DEG_LNG;
  const dy = sideM / M_PER_DEG_LAT;
  return [
    [c[0], c[1]],
    [c[0] + dx, c[1]],
    [c[0] + dx, c[1] + dy],
    [c[0], c[1] + dy],
    [c[0], c[1]]
  ];
}

const FAKE_L = {
  ScatterplotLayer: class {},
  GroundHugExtension: class {
    constructor(readonly opts: { view: unknown }) {}
  },
  PathLayer: class {
    id: string;
    props: Record<string, unknown>;
    constructor(props: Record<string, unknown>) {
      this.props = props;
      this.id = props.id as string;
    }
  }
} as unknown as OverlayCtors;

const ring = squareRing(CENTRE, 100);
const ONE_LOT: Extract<LotOutlinesResult, { ok: true }> = {
  ok: true,
  lots: ['a'],
  ringLot: Uint32Array.from([0]),
  starts: Uint32Array.from([0, ring.length]),
  positions: Float64Array.from(ring.flat()),
  missing: 0
};

describe('paintedOutlineLayers', () => {
  it('takes a plain LotOutlines (a heightLots outline), with the same layer', () => {
    const plain: LotOutlines = {
      lots: ONE_LOT.lots,
      ringLot: ONE_LOT.ringLot,
      starts: ONE_LOT.starts,
      positions: ONE_LOT.positions
    };
    type Props = { props: { id: string; data: unknown[]; getColor: unknown } };
    const a = paintedOutlineLayers(FAKE_L, plain, 'light', null) as unknown as Props[];
    const b = paintedOutlineLayers(FAKE_L, ONE_LOT, 'light', null) as unknown as Props[];
    expect(a).toHaveLength(1);
    expect(a[0].props.id).toBe(b[0].props.id);
    expect(a[0].props.data).toEqual(b[0].props.data);
    expect(a[0].props.getColor).toEqual(b[0].props.getColor);
  });

  it('one path layer in the painted-outline token, per theme', () => {
    for (const theme of ['light', 'dark'] as const) {
      const layers = paintedOutlineLayers(FAKE_L, ONE_LOT, theme, null);
      expect(layers).toHaveLength(1);
      const l = layers[0] as Layer & { props: Record<string, unknown> };
      expect(l.id).toBe('sim-painted-outline');
      expect(l.props.getColor).toEqual(hexToRgba(TOKENS[theme]['painted-outline']));
      expect(l.props.getWidth).toBe(2);
    }
  });

  it('draws nothing for no rings', () => {
    const none = {
      ...ONE_LOT,
      lots: [],
      starts: Uint32Array.from([0]),
      ringLot: new Uint32Array()
    };
    expect(paintedOutlineLayers(FAKE_L, none, 'light', null)).toEqual([]);
  });

  it('dashes a painted outline over the ground', () => {
    const grid = hillGrid((e, n) => 60 + 40 * Math.sin(e / 45) * Math.cos(n / 60), { at: CENTRE });
    const ground = createMapGround({ terrain: 't', ground: 'g' });
    ground.arrive(grid);
    const [l] = paintedOutlineLayers(FAKE_L, ONE_LOT, 'light', ground) as unknown as {
      id: string;
      props: Record<string, unknown>;
    }[];
    const dashes = l.props.data as [number, number, number][][];
    const metres = (a: number[], b: number[]) =>
      Math.hypot((b[0] - a[0]) * M_PER_DEG_LNG, (b[1] - a[1]) * M_PER_DEG_LAT);
    const lengthM = (d: number[][]) => d.slice(1).reduce((sum, p, i) => sum + metres(d[i], p), 0);

    expect(l.id).toBe('sim-painted-outline');
    expect(dashes).toHaveLength(Math.ceil(400 / 7)); // 4 m on, 3 m off, round 400 m
    dashes.slice(0, -1).forEach((d) => expect(lengthM(d)).toBeCloseTo(4, 3));
    // a gap within a side runs straight; the ones that turn a corner are shorter as the crow flies
    const gaps = dashes.slice(1).map((d, i) => metres(dashes[i].at(-1)!, d[0]));
    expect(gaps.filter((g) => Math.abs(g - 3) < 1e-3).length).toBeGreaterThanOrEqual(54);
    // each dash runs straight between points of the ground 8 m apart or less
    for (const p of dashes.flat())
      expect(Math.abs(p[2] - groundAt(grid, p[0], p[1]))).toBeLessThan(0.25);
    expect(new Set(dashes.flat().map((p) => Math.round(p[2]))).size).toBeGreaterThan(10);

    expect(l.props.parameters).toEqual({ depthWriteEnabled: false });
    expect(l.props.getWidth).toBe(2);
    const [hug] = l.props.extensions as { opts: { view: unknown } }[];
    expect(hug.opts.view).toBe(ground.view);
  });

  it('keeps today’s layer and props on a flat map and until the ground is in', () => {
    type Props = { props: Record<string, unknown> };
    const [today] = paintedOutlineLayers(FAKE_L, ONE_LOT, 'light', null) as unknown as Props[];
    expect(Object.keys(today.props)).toEqual([
      'id',
      'data',
      'getPath',
      'widthUnits',
      'getWidth',
      'getColor'
    ]);
    for (const files of [null, { terrain: 't', ground: 'g' }]) {
      const ground = createMapGround(files);
      const [now] = paintedOutlineLayers(FAKE_L, ONE_LOT, 'light', ground) as unknown as Props[];
      expect(JSON.stringify(now.props)).toBe(JSON.stringify(today.props));
    }
  });
});
