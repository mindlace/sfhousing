/**
 * SimMap's `setOverlayLayers` has one owner (docs/dev/map-interfaces.md). Several writers share it:
 * on /sim the height limits, the painted outlines and the brush ring; on / the brush ring alone.
 * (The paint preview is the mesh layer's: `SimMapHandle.setPreview`.) Each writes its own slot; the map gets the slots concatenated in a fixed
 * order.
 */
import type { Layer } from '@deck.gl/core';

/**
 * Draw order, bottom to top: the height limits, then the outlines and the brush ring over them
 * (the limits write no depth, so a ground line drawn after them stays visible).
 */
export const OVERLAY_ORDER = ['limits', 'outline', 'ring'] as const;
export type OverlaySlot = (typeof OVERLAY_ORDER)[number];

export function createOverlayMux(set: (layers: Layer[]) => void): {
  slot(name: OverlaySlot): (layers: Layer[]) => void;
} {
  const slots: Record<OverlaySlot, Layer[]> = { limits: [], outline: [], ring: [] };
  return {
    slot(name) {
      return (layers) => {
        slots[name] = layers;
        set(OVERLAY_ORDER.flatMap((s) => slots[s]));
      };
    }
  };
}
