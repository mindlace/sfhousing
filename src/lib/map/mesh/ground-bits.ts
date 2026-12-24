// Bytes 8 to 10 of a tile vertex: the level it is drawn from when its lot stands, and the ground at
// its own place, which it is drawn on when the lot is cleared. All zero with no ground.
import { FRONT_FOOT_DM } from '$lib/data/front-faces';
import { groundUnder, type GroundGrid } from '$lib/data/ground-codec';
import { GRID_SIZE } from '$lib/data/mesh-grid';
import { farGroundM } from '../ground/far';
import { FAR_FOOT_M, WALL_FOOT_M } from '../ground/stand';
import { STRIDE, type TileRef } from './types';

/** 12 bits each, decimetres above this. */
export const GROUND_BITS_LOW_M = -60;
const MOST = 0xfff;

const toBits = (m: number) => Math.max(0, Math.min(MOST, Math.round((m - GROUND_BITS_LOW_M) * 10)));
const toMetres = (bits: number) => (bits + GROUND_BITS_LOW_M * 10) / 10;

/** A level as a tile draws it, to the decimetre. */
export const drawnLevelM = (m: number): number => toMetres(toBits(m));

/** `at`: the vertex's first byte. */
export function writeGroundBits(dv: DataView, at: number, standM: number, groundM: number): void {
  const stand = toBits(standM);
  const ground = toBits(groundM);
  dv.setUint8(at + 8, stand & 0xff);
  dv.setUint8(at + 9, (stand >> 8) | ((ground & 0xf) << 4));
  dv.setUint8(at + 10, ground >> 4);
}

export function readGroundBits(dv: DataView, at: number): { standM: number; groundM: number } {
  const middle = dv.getUint8(at + 9);
  return {
    standM: toMetres(dv.getUint8(at + 8) | ((middle & 0xf) << 8)),
    groundM: toMetres((middle >> 4) | (dv.getUint8(at + 10) << 4))
  };
}

/** The three bytes as the attribute gives them (0 to 255) → stand, ground, in metres. */
export const GROUND_BITS_GLSL = `
vec2 groundBits(vec3 bytes) {
  float high = floor(bytes.y / 16.0);
  vec2 bits = vec2(bytes.x + 256.0 * (bytes.y - 16.0 * high), high + 16.0 * bytes.z);
  return bits * 0.1 + float(${GROUND_BITS_LOW_M});
}`;

/** The grid at a tile's own coordinates; no trigonometry a vertex. */
export function groundInTile(
  g: GroundGrid,
  t: TileRef,
  extent: number,
  x: number,
  y: number
): number {
  // a sample is the centre of a pixel of the 256 px tiles of zoom 15
  const pixels = 2 ** (23 - t.z);
  const i = (t.x + x / extent) * pixels - g.x0 - 0.5;
  const j = (t.y + y / extent) * pixels - g.y0 - 0.5;
  // groundAt's own reading, held at the grid's edge
  const ci = Math.min(Math.max(i, 0), g.width - 1);
  const cj = Math.min(Math.max(j, 0), g.height - 1);
  const west = Math.floor(ci);
  const north = Math.floor(cj) * g.width;
  const east = Math.min(west + 1, g.width - 1);
  const south = Math.min(north + g.width, (g.height - 1) * g.width);
  const top = g.dm[north + west] + (g.dm[north + east] - g.dm[north + west]) * (ci - west);
  const bottom = g.dm[south + west] + (g.dm[south + east] - g.dm[south + west]) * (ci - west);
  return (top + (bottom - top) * (cj - Math.floor(cj))) / 10;
}

/** The grid as one tile's meshing reads it. */
export interface TileGround {
  grid: GroundGrid;
  tile: TileRef;
  /** The tile's units across. */
  extent: number;
}

/** A lng/lat of a tile's own coordinates. */
export function tileToLngLat(t: TileRef, extent: number, x: number, y: number): [number, number] {
  const n = 2 ** t.z;
  const lng = ((t.x + x / extent) / n) * 360 - 180;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (t.y + y / extent)) / n))) * 180) / Math.PI;
  return [lng, lat];
}

/** A building's ground and the lowest point of it, as stored or measured. */
export interface BuildingGround {
  groundM: number;
  groundMinM: number;
}

/**
 * The stored ground when both values are there, else both from under the footprint: `rings`, in the
 * tile's units and not cut at its edge, so that every tile holding a building gives it one level.
 */
export function buildingGround(
  ground: TileGround,
  stored: { groundM: number | null; groundMinM: number | null },
  rings: () => { x: number; y: number }[][]
): BuildingGround {
  const { groundM, groundMinM } = stored;
  if (groundM !== null && groundMinM !== null) return { groundM, groundMinM };
  const { grid, tile, extent } = ground;
  const { medianM, minM } = groundUnder(
    grid,
    rings().map((ring) => ring.map((p) => tileToLngLat(tile, extent, p.x, p.y)))
  );
  return { groundM: medianM, groundMinM: minM };
}

/**
 * The level a wall's foot is at, at a place of the tile: WALL_FOOT_M under the building's lowest
 * ground, and under the ground drawn far off.
 */
function footLevelM(
  { grid, tile, extent }: TileGround,
  groundMinM: number,
  x: number,
  y: number
): number {
  const units = GRID_SIZE / 2 ** tile.z;
  const gx = (tile.x + x / extent) * units;
  const gy = (tile.y + y / extent) * units;
  return Math.min(groundMinM - WALL_FOOT_M, farGroundM(grid, gx, gy) - FAR_FOOT_M);
}

/**
 * Writes the ground bits of one building's vertices, `first` to before `end`. A vertex at z 0 is
 * its foot: WALL_FOOT_M under the building's lowest ground, and under the ground drawn far off.
 * Unless `roofCorners` (1 by vertex) has it: a roof that runs down to 0 meets the ground there, or
 * stops at the base where the ground is higher.
 */
export function standVertices(
  dv: DataView,
  first: number,
  end: number,
  { groundM, groundMinM }: BuildingGround,
  ground: TileGround,
  roofCorners: Uint8Array | null = null
): void {
  const { grid, tile, extent } = ground;
  for (let v = first; v < end; v++) {
    const at = v * STRIDE;
    const x = dv.getInt16(at, true);
    const y = dv.getInt16(at + 2, true);
    const hereM = groundInTile(grid, tile, extent, x, y);
    let standM = groundM;
    if (dv.getUint16(at + 4, true) === 0) {
      standM = roofCorners?.[v] ? Math.min(groundM, hereM) : footLevelM(ground, groundMinM, x, y);
    }
    writeGroundBits(dv, at, standM, hereM);
  }
}

/**
 * A front piece: every vertex stands with the building, so that its height above the base stays what
 * the shader reads its wall by. One with the foot mark gets its depth as its z.
 */
export function standFrontVertices(
  dv: DataView,
  first: number,
  end: number,
  { groundM, groundMinM }: BuildingGround,
  ground: TileGround
): void {
  const { grid, tile, extent } = ground;
  for (let v = first; v < end; v++) {
    const at = v * STRIDE;
    const x = dv.getInt16(at, true);
    const y = dv.getInt16(at + 2, true);
    if (dv.getInt16(at + 4, true) === FRONT_FOOT_DM) {
      const depthM = footLevelM(ground, groundMinM, x, y) - groundM;
      dv.setInt16(at + 4, Math.round(depthM * 10), true);
    }
    writeGroundBits(dv, at, groundM, groundInTile(grid, tile, extent, x, y));
  }
}

/** A front with no ground under it: its foot is at its base. */
export function levelFrontFeet(dv: DataView): void {
  for (let at = 4; at < dv.byteLength; at += STRIDE)
    if (dv.getInt16(at, true) === FRONT_FOOT_DM) dv.setInt16(at, 0, true);
}
