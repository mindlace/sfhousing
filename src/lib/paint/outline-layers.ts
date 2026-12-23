/**
 * Dashed outlines of painted lots: on /sim while the eraser is chosen (map overlays spec,
 * "Outlines while erasing"), and the selected painted area's on /sim and /. One outline per lot,
 * since the lot is what the eraser acts on, as metric dashes along each ring (`dashPath`). Dashed
 * so colour is never the only signal. On the ground each ring is laid over the slope first.
 */
import type { Layer } from '@deck.gl/core';
import { onGround, type OverlayCtors } from '$lib/brush/overlay';
import type { LotOutlines } from '$lib/sim/outlines';
import { OUTLINE_DASH_M, OUTLINE_GAP_M, dashPath } from '$lib/map/dash';
import { drapePath } from '$lib/map/ground/drape';
import type { MapGround } from '$lib/map/ground/map-ground';
import { TOKENS, hexToRgba } from '$lib/map/palette';
import type { Theme } from '$lib/map/types';

export const OUTLINE_LAYER_ID = 'sim-painted-outline';

type Pt = [number, number];

/**
 * One PathLayer, id 'sim-painted-outline', 2 px, the 'painted-outline' token. Flat while `ground`
 * has no grid.
 */
export function paintedOutlineLayers(
  L: OverlayCtors,
  o: LotOutlines,
  theme: Theme,
  ground: MapGround | null
): Layer[] {
  const grid = ground?.grid ?? null;
  const paths: number[][][] = [];
  for (let k = 0; k + 1 < o.starts.length; k++) {
    const ring: Pt[] = [];
    for (let v = o.starts[k]; v < o.starts[k + 1]; v++)
      ring.push([o.positions[2 * v], o.positions[2 * v + 1]]);
    const laid = grid ? drapePath(grid, ring, 0) : ring;
    for (const d of dashPath(laid, OUTLINE_DASH_M, OUTLINE_GAP_M, true)) paths.push(d);
  }
  if (paths.length === 0) return [];
  return [
    new L.PathLayer({
      id: OUTLINE_LAYER_ID,
      data: paths,
      getPath: (d: unknown) => d,
      widthUnits: 'pixels',
      getWidth: 2,
      getColor: hexToRgba(TOKENS[theme]['painted-outline']),
      ...(grid && ground ? onGround(L, ground.view) : {})
    })
  ];
}
