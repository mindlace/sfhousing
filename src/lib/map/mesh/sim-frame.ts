// A sim cell's (and a looks part's) own frame: int16 vertex positions over a box centred on
// the z15 tile that holds its centre, so a 3 km cell keeps steps of about 5 cm.
import { MAPLIBRE_EXTENT, type TileRef } from './types';

export const SIM_Q = 32767;
const FRAME_Z = 15;
/** The smallest step, tile units: a tiny part still quantises sanely. */
const MIN_SCALE = 1e-3;

/**
 * A cell's frame: the z15 tile holding its box centre, the centre in that tile's units, tile units
 * per int16 step, and its box's lowest and highest metres.
 */
export interface CellFrame {
  tile: TileRef;
  ox: number;
  oy: number;
  scale: number;
  lowM: number;
  topM: number;
}

/** Tile-fraction mercator at z15: whole tiles in the integer part. */
function mercator(lng: number, lat: number): [number, number] {
  const n = 2 ** FRAME_Z;
  const r = (lat * Math.PI) / 180;
  return [
    ((lng + 180) / 360) * n,
    ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n
  ];
}

export function frameOf(lngLat: Float64Array, topM: number, lowM = 0): CellFrame {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let i = 0; i < lngLat.length; i += 2) {
    const [x, y] = mercator(lngLat[i], lngLat[i + 1]);
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
  }
  if (!(x0 <= x1)) {
    x0 = x1 = y0 = y1 = 0;
  }
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const tile = { z: FRAME_Z, x: Math.floor(cx), y: Math.floor(cy) };
  const half = Math.max(x1 - x0, y1 - y0) / 2;
  return {
    tile,
    ox: (cx - tile.x) * MAPLIBRE_EXTENT,
    oy: (cy - tile.y) * MAPLIBRE_EXTENT,
    scale: Math.max(MIN_SCALE, (half * MAPLIBRE_EXTENT) / SIM_Q),
    lowM,
    topM
  };
}

/** A lng/lat in z15 tile units (MAPLIBRE_EXTENT a tile) from the frame's tile's corner, unquantised. */
export function tileUnits(f: CellFrame, lng: number, lat: number): [x: number, y: number] {
  const [x, y] = mercator(lng, lat);
  return [(x - f.tile.x) * MAPLIBRE_EXTENT, (y - f.tile.y) * MAPLIBRE_EXTENT];
}

/** A lng/lat in the frame's int16 steps (y south), clamped to the int16 range. */
export function toFrame(f: CellFrame, lng: number, lat: number): [qx: number, qy: number] {
  const [x, y] = mercator(lng, lat);
  const q = (u: number) => Math.max(-SIM_Q, Math.min(SIM_Q, Math.round(u / f.scale)));
  return [q((x - f.tile.x) * MAPLIBRE_EXTENT - f.ox), q((y - f.tile.y) * MAPLIBRE_EXTENT - f.oy)];
}

/**
 * False when the frame's box (lowM to topM) is wholly behind the camera, wholly outside one
 * side of the clip volume, or wholly past fogEndW (≤ 0: no limit). A box that straddles the view
 * with no corner inside it (the camera over a big cell) still counts as in view.
 */
export function cellInView(tileMatrix: ArrayLike<number>, f: CellFrame, fogEndW: number): boolean {
  const m = tileMatrix;
  const half = SIM_Q * f.scale;
  let behind = true;
  let far = true;
  const outside = [true, true, true, true, true, true]; // −x, +x, −y, +y, −z, +z
  for (const sx of [-1, 1])
    for (const sy of [-1, 1])
      for (const z of [f.lowM, f.topM]) {
        const x = f.ox + sx * half;
        const y = f.oy + sy * half;
        const cx = m[0] * x + m[4] * y + m[8] * z + m[12];
        const cy = m[1] * x + m[5] * y + m[9] * z + m[13];
        const cz = m[2] * x + m[6] * y + m[10] * z + m[14];
        const w = m[3] * x + m[7] * y + m[11] * z + m[15];
        if (w > 0) behind = false;
        if (fogEndW <= 0 || w <= fogEndW) far = false;
        if (!(cx < -w)) outside[0] = false;
        if (!(cx > w)) outside[1] = false;
        if (!(cy < -w)) outside[2] = false;
        if (!(cy > w)) outside[3] = false;
        if (!(cz < -w)) outside[4] = false;
        if (!(cz > w)) outside[5] = false;
      }
  return !(behind || far || outside.some(Boolean));
}
