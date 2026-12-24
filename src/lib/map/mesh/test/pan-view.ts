// A camera over the ground without a map, for the tile planning's tests: the matrices MapLibre gives
// the layer (its field of view, distance and pitch) and the tiles a view wants, worked out as the
// layer does.
import {
  beyondFog,
  boxMeetsView,
  MAX_TILE_Z,
  meshNeighbours,
  meshOverhangUnits,
  MIN_TILE_Z,
  TALLEST_M,
  tileKey,
  tileZoomToHorizon,
  type ViewTest
} from '../tiles';
import { DRAW_DISTANCE_CENTRE_MULT } from '../look';
import type { TileRef } from '../types';

export interface PanCamera {
  /** The centre in z15 tiles from the world's corner: x east, y south. */
  at: [x: number, y: number];
  zoom: number;
  pitch: number;
  /** Degrees clockwise from north. */
  bearing?: number;
  /** CSS px. */
  size?: [width: number, height: number];
}

/** MapLibre's vertical field of view, degrees, and its camera distance in canvas heights. */
const FOV = 36.87;
const CENTRE_HEIGHTS = 0.5 / Math.tan(((FOV / 2) * Math.PI) / 180);
/** A z15 tile at San Francisco's latitude, metres. */
const TILE_M = 967;

/** CSS px a z15 tile is wide at a map zoom. */
export const tilePx = (zoom: number): number => 512 * 2 ** (zoom - MAX_TILE_Z);

/** What the layer puts a tile to at this camera. */
export function viewTestAt(c: PanCamera): ViewTest {
  const [width, height] = c.size ?? [1280, 800];
  const px = tilePx(c.zoom);
  const d = CENTRE_HEIGHTS * height;
  const pitch = (c.pitch * Math.PI) / 180;
  const bearing = ((c.bearing ?? 0) * Math.PI) / 180;
  const near = d / 50;
  const far = d * 100;
  const matrixOf = (t: TileRef): Float64Array => {
    const span = 2 ** (MAX_TILE_Z - t.z);
    const clip = (x: number, y: number, zM: number): number[] => {
      const east = ((t.x + x) * span - c.at[0]) * px;
      const south = ((t.y + y) * span - c.at[1]) * px;
      const up = (zM * px) / TILE_M;
      const right = east * Math.cos(bearing) + south * Math.sin(bearing);
      const ahead = east * Math.sin(bearing) - south * Math.cos(bearing);
      const w = d + ahead * Math.sin(pitch) - up * Math.cos(pitch);
      const high = ahead * Math.cos(pitch) + up * Math.sin(pitch);
      const z = (w * (far + near) - 2 * far * near) / (far - near);
      return [(right * d) / (width / 2), (high * d) / (height / 2), z, w];
    };
    const at0 = clip(0, 0, 0);
    const m = new Float64Array(16);
    [clip(1, 0, 0), clip(0, 1, 0), clip(0, 0, 1)].forEach((p, axis) => {
      const units = axis < 2 ? 8192 : 1;
      for (let i = 0; i < 4; i++) m[axis * 4 + i] = (p[i] - at0[i]) / units;
    });
    m.set(at0, 12);
    return m;
  };
  return {
    matrixOf,
    marginOf: meshOverhangUnits,
    topM: TALLEST_M,
    lowM: 0,
    fogEndW: d * DRAW_DISTANCE_CENTRE_MULT
  };
}

/** The tiles the layer wants at this camera, on a map with ground and a mesh archive. */
export function wantedAt(c: PanCamera, view = viewTestAt(c)): TileRef[] {
  const px = tilePx(c.zoom);
  const height = (c.size ?? [1280, 800])[1];
  const d = (CENTRE_HEIGHTS * height) / px;
  const pitch = (c.pitch * Math.PI) / 180;
  const bearing = ((c.bearing ?? 0) * Math.PI) / 180;
  const camera = [
    c.at[0] - d * Math.sin(pitch) * Math.sin(bearing),
    c.at[1] + d * Math.sin(pitch) * Math.cos(bearing)
  ];
  const zoomAt = (t: TileRef): number => {
    if (c.pitch <= 60) return c.zoom;
    const span = 2 ** (MAX_TILE_Z - t.z);
    const off = [t.x, t.y].map((v, i) =>
      Math.max(v * span - camera[i], 0, camera[i] - (v + 1) * span)
    );
    return tileZoomToHorizon(c.zoom, Math.hypot(...off), d * Math.cos(pitch), d, FOV);
  };
  const covering: TileRef[] = [];
  const visit = (t: TileRef): void => {
    if (!boxMeetsView(view.matrixOf(t), 0, view.topM, view.lowM)) return;
    if (t.z >= Math.min(MAX_TILE_Z, Math.floor(zoomAt(t)))) return void covering.push(t);
    for (let i = 0; i < 4; i++) visit({ z: t.z + 1, x: t.x * 2 + (i & 1), y: t.y * 2 + (i >> 1) });
  };
  const top = 2 ** (MAX_TILE_Z - MIN_TILE_Z);
  const [cx, cy] = c.at.map((v) => Math.floor(v / top));
  for (let y = cy - 4; y <= cy + 4; y++)
    for (let x = cx - 4; x <= cx + 4; x++) visit({ z: MIN_TILE_Z, x, y });
  return [...covering, ...meshNeighbours(covering, view.matrixOf, view.topM, view.lowM)].filter(
    (t) => !beyondFog(view.matrixOf(t), view.fogEndW!, view.topM, view.lowM, meshOverhangUnits(t.z))
  );
}

export const keysOf = (tiles: readonly TileRef[]): string[] => tiles.map(tileKey);
