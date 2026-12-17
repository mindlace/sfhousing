// Lot looks' CPU reference (docs/dev/map-interfaces.md "Lot looks"): when a record shows. The
// window extension's vertex shader ports `lookShown` and the zoom gate (`lookZoomRange`) rule for
// rule; keep the two the same.
import { LOT_LOOK, SHARED_BUILDING_MARK, type LotLookKind } from '../types';
import type { Day } from '$lib/timelapse/time';

/** Below this zoom at its anchor a flat look gives way to its mark. */
export const MARK_ZOOM = 15.5;
/** A homes tag shows from this zoom at its anchor. */
export const TAG_MIN_ZOOM = 15;
/** "No bound" in a zoom range on the GPU: finite, so GLSL compares it plainly. */
export const ZOOM_UNBOUNDED = 1e9;

/** The flat looks on the ground: a standing building hides them, and they give way to it. */
export const FLAT_LOOKS: ReadonlySet<LotLookKind> = new Set<LotLookKind>([
  LOT_LOOK.before,
  LOT_LOOK.demolition,
  LOT_LOOK.cleared,
  LOT_LOOK.slab
]);

/** On day `t`: from-inclusive, to-exclusive (`to` = OPEN_DAY never ends). */
export function lookShown(from: Day, to: Day, t: Day): boolean {
  return from <= t && t < to;
}

/**
 * A mark shows below MARK_ZOOM at its anchor; one for a building on a shared lot (`markOf`
 * SHARED_BUILDING_MARK) at every zoom, since nothing else draws that building.
 */
export function markShown(anchorZoom: number, markOf?: number): boolean {
  return markOf === SHARED_BUILDING_MARK || anchorZoom < MARK_ZOOM;
}

/**
 * The zooms at its anchor a record of `kind` shows at: [min, max). The flat looks (before,
 * demolition, cleared, slab) from MARK_ZOOM, their marks below it, a tag from TAG_MIN_ZOOM, the
 * stalled floors and the unbuilt outline at every zoom; a mark for a building on a shared lot
 * (`markOf` SHARED_BUILDING_MARK) at every zoom too.
 */
export function lookZoomRange(kind: LotLookKind, markOf?: number): [min: number, max: number] {
  switch (kind) {
    case LOT_LOOK.before:
    case LOT_LOOK.demolition:
    case LOT_LOOK.cleared:
    case LOT_LOOK.slab:
      return [MARK_ZOOM, Infinity];
    case LOT_LOOK.tag:
      return [TAG_MIN_ZOOM, Infinity];
    case LOT_LOOK.mark:
      return markOf === SHARED_BUILDING_MARK ? [-Infinity, Infinity] : [-Infinity, MARK_ZOOM];
    default:
      return [-Infinity, Infinity];
  }
}

/** A look of `kind` (never a mark: `markShown` gates those) at its anchor's zoom. */
export function flatShown(kind: LotLookKind, anchorZoom: number): boolean {
  if (kind === LOT_LOOK.mark) return false;
  const [min, max] = lookZoomRange(kind);
  return min <= anchorZoom && (anchorZoom < max || max === Infinity);
}
