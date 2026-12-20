import {
  MESH_TILE_MAX_Z,
  MESH_TILE_MIN_Z,
  MESH_TILE_OVERHANG,
  meshTileExtent
} from '../../data/mesh-tile';
import type { TileRef } from './types';

export const MIN_TILE_Z = 12,
  MAX_TILE_Z = 15,
  MAX_IN_FLIGHT = 6;

/**
 * `coveringTiles`' `calculateTileZoom` for the buildings: a tile keeps the centre's zoom out to a
 * little past the centre (MapLibre's cos(fov/2) allowance), loses one zoom per doubling of its
 * distance beyond, and never drops below MIN_TILE_Z. MapLibre's default falls faster at high pitch
 * and skips any tile it would want below the minzoom, so at pitch 70 the buildings stopped well
 * short of the horizon, on bare ground the fog never reached; held at MIN_TILE_Z they run out to
 * the horizon, where the fog band ends them. The city is bounded, so the far z12 tiles are few.
 */
export function tileZoomToHorizon(
  requestedCenterZoom: number,
  distanceToTile2D: number,
  distanceToTileZ: number,
  distanceToCenter3D: number,
  cameraVerticalFOV: number
): number {
  const allowance = Math.max(0.5, Math.cos(((cameraVerticalFOV / 2) * Math.PI) / 180));
  const distance = Math.hypot(distanceToTile2D, distanceToTileZ);
  return Math.max(
    MIN_TILE_Z,
    requestedCenterZoom + Math.log2(distanceToCenter3D / distance / allowance)
  );
}

export const tileKey = (t: TileRef): string => `${t.z}/${t.x}/${t.y}`;

const MB = 2 ** 20;

/** 256 MB; 96 MB when deviceMemory ≤ 4 or the pointer is coarse. */
export function cacheCapBytes(deviceMemory: number | undefined, coarse: boolean): number {
  return coarse || (deviceMemory !== undefined && deviceMemory <= 4) ? 96 * MB : 256 * MB;
}

/** Least-recently-used cache sized by each value's `bytes`; eviction is the caller's call. */
export class TileCache<T extends { bytes: number }> {
  // Map iteration order is insertion order: re-inserting on use keeps the oldest first.
  private readonly items = new Map<string, T>();
  private total = 0;

  constructor(private readonly capBytes: number) {}

  get bytes(): number {
    return this.total;
  }

  /** Marks the key used. */
  get(key: string): T | undefined {
    const v = this.items.get(key);
    if (v !== undefined) {
      this.items.delete(key);
      this.items.set(key, v);
    }
    return v;
  }

  has(key: string): boolean {
    return this.items.has(key);
  }

  set(key: string, v: T): void {
    const old = this.items.get(key);
    if (old !== undefined) {
      this.total -= old.bytes;
      this.items.delete(key);
    }
    this.items.set(key, v);
    this.total += v.bytes;
  }

  /** Evicts least recently used until under the cap, never a key in `keep`; returns what it evicted. */
  evict(keep: ReadonlySet<string>): T[] {
    const out: T[] = [];
    for (const [key, v] of this.items) {
      if (this.total <= this.capBytes) break;
      if (keep.has(key)) continue;
      this.items.delete(key);
      this.total -= v.bytes;
      out.push(v);
    }
    return out;
  }

  values(): Iterable<T> {
    return this.items.values();
  }

  clear(): T[] {
    const out = [...this.items.values()];
    this.items.clear();
    this.total = 0;
    return out;
  }
}

export interface FramePlan {
  draw: string[];
  request: TileRef[];
  cancel: TileRef[];
}

const parseKey = (key: string): TileRef => {
  const [z, x, y] = key.split('/').map(Number);
  return { z, x, y };
};

/**
 * Wanted tiles → what to draw (loaded, else nearest loaded ancestor, else loaded children), what
 * to request, what to cancel. Keeps the order of `want` and draws each key once. Pending tiles no
 * longer wanted are cancelled and stop counting against `maxInFlight`; failed tiles are never
 * requested again here.
 */
export function planFrame(
  want: readonly TileRef[],
  loaded: (key: string) => boolean,
  pending: ReadonlySet<string>,
  failed: ReadonlySet<string>,
  maxInFlight = MAX_IN_FLIGHT
): FramePlan {
  const wantKeys = new Set(want.map(tileKey));
  const cancel: TileRef[] = [];
  for (const key of pending) if (!wantKeys.has(key)) cancel.push(parseKey(key));

  const drawn = new Set<string>();
  const draw: string[] = [];
  const add = (key: string): void => {
    if (drawn.has(key)) return;
    drawn.add(key);
    draw.push(key);
  };

  const request: TileRef[] = [];
  let inFlight = pending.size - cancel.length;

  for (const t of want) {
    const key = tileKey(t);
    if (loaded(key)) {
      add(key);
      continue;
    }
    // fall back to the nearest loaded ancestor, else loaded children, so panning shows no holes
    let found = false;
    for (let z = t.z - 1; z >= MIN_TILE_Z && !found; z--) {
      const s = t.z - z;
      const k = `${z}/${t.x >> s}/${t.y >> s}`;
      if (loaded(k)) {
        add(k);
        found = true;
      }
    }
    if (!found && t.z < MAX_TILE_Z)
      for (let dy = 0; dy < 2; dy++)
        for (let dx = 0; dx < 2; dx++) {
          const k = `${t.z + 1}/${t.x * 2 + dx}/${t.y * 2 + dy}`;
          if (loaded(k)) add(k);
        }

    if (!pending.has(key) && !failed.has(key) && inFlight < maxInFlight) {
      request.push({ z: t.z, x: t.x, y: t.y });
      inFlight++;
    }
  }
  return { draw, request, cancel };
}

/**
 * MESH_TILE_OVERHANG in MapLibre's 8192 units a tile at zoom z: how far a mesh tile's pieces may
 * reach past its box (2048 at z15, 1024 at z14). The buildings tiles are cut at the edge instead.
 */
export function meshOverhangUnits(z: number): number {
  return (MESH_TILE_OVERHANG * 8192) / meshTileExtent(z);
}

/**
 * True when every corner of the tile's box (xy -margin or 8192 + margin, z 0 or topM) lies past
 * fogEndW in clip w.
 */
export function beyondFog(
  matrix: ArrayLike<number>,
  fogEndW: number,
  topM = 600,
  margin = 0
): boolean {
  // column-major: clip w = m[3] x + m[7] y + m[11] z + m[15]
  const edges = [-margin, 8192 + margin];
  for (const x of edges)
    for (const y of edges)
      for (const z of [0, topM]) {
        const w = matrix[3] * x + matrix[7] * y + matrix[11] * z + matrix[15];
        if (w <= fogEndW) return false;
      }
  return true;
}

/**
 * False when the tile's box (xy -margin or 8192 + margin, z 0 or topM) lies wholly outside one
 * plane of the view frustum, in clip space; true otherwise (it may meet the view).
 */
export function boxMeetsView(matrix: ArrayLike<number>, margin: number, topM = 600): boolean {
  // Corners outside each plane: x < -w, x > w, y < -w, y > w, z < -w, z > w.
  const outside = [0, 0, 0, 0, 0, 0];
  const edges = [-margin, 8192 + margin];
  for (const x of edges)
    for (const y of edges)
      for (const z of [0, topM]) {
        const clip = [0, 1, 2, 3].map(
          (i) => matrix[i] * x + matrix[4 + i] * y + matrix[8 + i] * z + matrix[12 + i]
        );
        const w = clip[3];
        if (clip[0] < -w) outside[0]++;
        if (clip[0] > w) outside[1]++;
        if (clip[1] < -w) outside[2]++;
        if (clip[1] > w) outside[3]++;
        if (clip[2] < -w) outside[4]++;
        if (clip[2] > w) outside[5]++;
      }
  return outside.every((n) => n < 8);
}

/**
 * The tiles beside `covering` whose mesh pieces may reach into the view: of each covering tile at a
 * mesh zoom, its 8 neighbours at the same zoom (inside the world's tiles) whose box widened by the
 * overhang meets the view (`matrixOf` gives a tile's matrix). A piece is kept whole in the tile
 * holding its centre, so a tile just off screen may hold one that shows. Never a covering tile,
 * each once, in the order found.
 */
export function meshNeighbours(
  covering: readonly TileRef[],
  matrixOf: (t: TileRef) => ArrayLike<number>
): TileRef[] {
  const seen = new Set(covering.map(tileKey));
  const out: TileRef[] = [];
  for (const t of covering) {
    if (t.z < MESH_TILE_MIN_Z || t.z > MESH_TILE_MAX_Z) continue;
    const n = 2 ** t.z;
    const margin = meshOverhangUnits(t.z);
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const x = t.x + dx;
        const y = t.y + dy;
        if (x < 0 || y < 0 || x >= n || y >= n) continue;
        const ref = { z: t.z, x, y };
        const key = tileKey(ref);
        if (seen.has(key)) continue;
        seen.add(key);
        if (boxMeetsView(matrixOf(ref), margin)) out.push(ref);
      }
  }
  return out;
}
