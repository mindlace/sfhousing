import type { Layer, LayerExtension } from '@deck.gl/core';
import { project } from '$lib/plan';
import { drapePath } from '$lib/map/ground/drape';
import type { GroundView, MapGround } from '$lib/map/ground/map-ground';
import { TOKENS, hexToRgba } from '$lib/map/palette';

type RGB = [number, number, number];

const ring = (theme: 'light' | 'dark', token: 'brush-paint' | 'brush-erase'): RGB =>
  hexToRgba(TOKENS[theme][token]).slice(0, 3) as RGB;

/**
 * Ring colours, derived from the `brush-paint` / `brush-erase` map tokens (spec 2026-10-31 §8).
 * Each is >= 3:1 against the map's land, existing-building and replaced-building fills in its
 * theme (WCAG 1.4.11); palette.spec.ts checks it.
 */
export const BRUSH_COLORS: { light: { paint: RGB; erase: RGB }; dark: { paint: RGB; erase: RGB } } =
  {
    light: { paint: ring('light', 'brush-paint'), erase: ring('light', 'brush-erase') },
    dark: { paint: ring('dark', 'brush-paint'), erase: ring('dark', 'brush-erase') }
  };

const EARTH_CIRCUMFERENCE_M = 40075016.686;

/** Web Mercator ground resolution with deck.gl's 512 px tiles. */
export function metersPerPixel(lat: number, zoom: number): number {
  return (EARTH_CIRCUMFERENCE_M * Math.cos((lat * Math.PI) / 180)) / (512 * Math.pow(2, zoom));
}

// Metres per degree in the plan-model plane, so the dashed ring matches stroke coverage.
const M_PER_DEG_LNG = project(1, 0)[0] - project(0, 0)[0];
const M_PER_DEG_LAT = project(0, 1)[1] - project(0, 0)[1];

type Pt = [number, number];

/** Vertex `i` of the n-gon of radius `radiusM` around `center`; vertex n is vertex 0. */
function vertexOf(center: Pt, radiusM: number, i: number, n: number): Pt {
  const a = (2 * Math.PI * (i % n)) / n;
  return [
    center[0] + (radiusM * Math.cos(a)) / M_PER_DEG_LNG,
    center[1] + (radiusM * Math.sin(a)) / M_PER_DEG_LAT
  ];
}

/** An n-gon of radius `radiusM` around `center`, split into n/2 two-point dashes. */
export function dashedCircle(center: Pt, radiusM: number, n = 64): Pt[][] {
  const dashes: Pt[][] = [];
  for (let i = 0; i + 1 < n; i += 2)
    dashes.push([vertexOf(center, radiusM, i, n), vertexOf(center, radiusM, i + 1, n)]);
  return dashes;
}

/** The same circle whole: a closed path of n points and the first again. */
const closedCircle = (center: Pt, radiusM: number, n = 128): Pt[] =>
  Array.from({ length: n + 1 }, (_, i) => vertexOf(center, radiusM, i, n));

export interface OverlayCtors {
  ScatterplotLayer: new (props: Record<string, unknown>) => Layer;
  PathLayer: new (props: Record<string, unknown>) => Layer;
  GroundHugExtension: new (opts: { view: GroundView }) => LayerExtension;
}

/** Loads the deck classes: chunks of their own, never the page's first bundle. */
export async function loadOverlayCtors(): Promise<OverlayCtors> {
  const [{ ScatterplotLayer, PathLayer }, { GroundHugExtension }] = await Promise.all([
    import('@deck.gl/layers'),
    import('$lib/map/timelapse/ground-hug-extension')
  ]);
  return { ScatterplotLayer, PathLayer, GroundHugExtension };
}

/**
 * What a PathLayer on the ground takes besides its paths, as the lot looks' lines do: the terrain
 * does not cut it, what stands in front hides it, and it hides nothing.
 */
export const onGround = (L: OverlayCtors, view: GroundView) => ({
  parameters: { depthWriteEnabled: false },
  extensions: [new L.GroundHugExtension({ view })],
  jointRounded: true,
  billboard: true
});

export interface OverlayInput {
  tool: 'paint' | 'erase';
  ring: [number, number] | null;
  radiusM: number;
  metersPerPixel: number;
  dark: boolean;
  /** The map's; the ring is flat while it has no grid. */
  ground: MapGround | null;
}

const RING_MIN_PX = 4;

/**
 * [] when there is no ring. Layer id: 'brush-ring' (never generated-/rising-). No stroke swath is
 * drawn (partner ruling 2026-10-12).
 */
export function buildOverlayLayers(L: OverlayCtors, s: OverlayInput): Layer[] {
  if (!s.ring) return [];
  const color = [...BRUSH_COLORS[s.dark ? 'dark' : 'light'][s.tool], 255];
  const grid = s.ground?.grid ?? null;

  if (s.tool === 'paint' && !grid) {
    return [
      new L.ScatterplotLayer({
        id: 'brush-ring',
        data: [s.ring],
        getPosition: (d: unknown) => d,
        getRadius: s.radiusM,
        radiusUnits: 'meters',
        radiusMinPixels: RING_MIN_PX,
        stroked: true,
        filled: false,
        lineWidthUnits: 'pixels',
        getLineWidth: 2,
        getLineColor: color
      })
    ];
  }

  const r = Math.max(s.radiusM, RING_MIN_PX * s.metersPerPixel);
  // Erase is dashed, so colour is never its only signal (spec §4.8).
  const paths = s.tool === 'erase' ? dashedCircle(s.ring, r) : [closedCircle(s.ring, r)];
  return [
    new L.PathLayer({
      id: 'brush-ring',
      data: grid ? paths.map((p) => drapePath(grid, p, 0)) : paths,
      getPath: (d: unknown) => d,
      widthUnits: 'pixels',
      getWidth: 2,
      getColor: color,
      ...(grid && s.ground ? onGround(L, s.ground.view) : {})
    })
  ];
}
