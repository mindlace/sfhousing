// The drawn ground under a pixel: what a press, a hover and the page's "what is here" read.

export interface PixelGround {
  lngLat: [number, number];
  groundM: number;
}

/** What it asks of a MapLibre map. With terrain, `unproject` casts a ray on the CPU. */
export interface PixelMap {
  getTerrain(): unknown;
  unproject(point: [number, number]): { lng: number; lat: number } | undefined;
  project(lngLat: [number, number]): { x: number; y: number };
  queryTerrainElevation(lngLat: [number, number]): number | null;
}

/**
 * A lng, lat, height in metres as the drawn frame's clip space [x, y, z, w], or null before a frame
 * is drawn.
 */
export type ClipOf = (
  point: [lng: number, lat: number, heightM: number]
) => [x: number, y: number, z: number, w: number] | null;

/** A found point that projects back further than this, CSS px, is not the ground at the pixel. */
const BACK_PX = 3;

/**
 * The drawn ground at canvas CSS px, or null where none is drawn: in the sky, and before the first
 * frame. Where its ray meets no terrain, MapLibre gives a point on a level plane instead: one that
 * projects elsewhere, or is past the frame's far plane. With no terrain: unproject, 0.
 */
export function groundAtPixel(
  map: PixelMap,
  x: number,
  y: number,
  clipOf: ClipOf
): PixelGround | null {
  const at = map.unproject([x, y]);
  if (!at) return null;
  const lngLat: [number, number] = [at.lng, at.lat];
  if (!map.getTerrain()) return { lngLat, groundM: 0 };
  const groundM = map.queryTerrainElevation(lngLat);
  if (groundM === null) return null;
  const back = map.project(lngLat);
  if (Math.hypot(back.x - x, back.y - y) > BACK_PX) return null;
  const clip = clipOf([...lngLat, groundM]);
  return clip && clip[3] > 0 && clip[2] <= clip[3] ? { lngLat, groundM } : null;
}

/**
 * Whether no ground stands in front of a point, by one ray cast at the pixel it is drawn at in a
 * canvas of that size, CSS px. Give the point its height over the ground by the drawn ground's
 * error (`groundErrorM`), or the ground it lies on can hide it. True with none drawn at the pixel.
 */
export function groundInSight(
  map: PixelMap,
  size: { width: number; height: number },
  point: [lng: number, lat: number, heightM: number],
  clipOf: ClipOf
): boolean {
  const clip = clipOf(point);
  if (!clip || clip[3] <= 0) return true;
  const x = ((clip[0] / clip[3] + 1) / 2) * size.width;
  const y = ((1 - clip[1] / clip[3]) / 2) * size.height;
  const front = groundAtPixel(map, x, y, clipOf);
  const frontClip = front && clipOf([...front.lngLat, front.groundM]);
  return !frontClip || frontClip[3] >= clip[3];
}
