import { MESH_FAR_MIN_Z, MESH_TILE_MAX_Z, MESH_TILE_OVERHANG } from '../../data/mesh-tile';
import type { TileRef } from './types';

export const MIN_TILE_Z = 12,
  MAX_TILE_Z = 15,
  MAX_IN_FLIGHT = 6;

/** The most a building stands above its ground, metres: the height of a tile's box. */
export const TALLEST_M = 600;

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

/** The steepest pitch at which MapLibre gives a flat map's whole view one tile zoom, degrees. */
const ONE_ZOOM_PITCH = 60;

/**
 * `calculateTileZoom` on the ground. MapLibre asks it for every tile as soon as terrain is given,
 * where a flat map keeps one zoom up to ONE_ZOOM_PITCH; coarser tiles leave out small buildings, so
 * this keeps one zoom there too. It is the steady zoom: the one MapLibre gives moves as a drag lets
 * go, and the whole view would change its tiles. Above that pitch it is tileZoomToHorizon with
 * MapLibre's zoom, which is steady beside the distances: a release changes them together.
 */
export function tileZoomOnGround(pitchDeg: number, steadyZoom: number): typeof tileZoomToHorizon {
  return pitchDeg <= ONE_ZOOM_PITCH ? () => steadyZoom : tileZoomToHorizon;
}

/** Apparent tile width, CSS px, where the detailed version comes in: a z15 tile at zoom 16.5. */
export const DETAILED_IN_PX = 512 * 2 ** 1.5; // 1448
/** And where it goes out again: zoom 16.25. */
export const DETAILED_OUT_PX = 512 * 2 ** 1.25; // 1218

/**
 * How wide a tile looks at a place in it, CSS px, from clip w at the map's centre and at the place:
 * its width at this zoom, smaller the farther the place is than the centre. `zoom` is the map's, as
 * clip w counts in its pixels. Infinity when `tileW` is 0 or less (behind the camera).
 */
export function apparentTilePx(z: number, zoom: number, centreW: number, tileW: number): number {
  return tileW > 0 ? (512 * 2 ** (zoom - z) * centreW) / tileW : Infinity;
}

/**
 * Whether a tile that looks `px` wide draws its towers detailed, `was` being what it drew last. The
 * gap between the two sizes keeps a tile near one of them from switching to and fro.
 */
export function drawsDetailed(px: number, was: boolean): boolean {
  return px >= (was ? DETAILED_OUT_PX : DETAILED_IN_PX);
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
 * reach past its box, the same metres at every zoom (2048 at z15, 256 at z12). The buildings tiles
 * are cut at the edge instead.
 */
export function meshOverhangUnits(z: number): number {
  return MESH_TILE_OVERHANG / 2 ** (MESH_TILE_MAX_Z - z);
}

/**
 * Clip coordinates (x, y, z, w) of the eight corners of a tile's box: xy -margin or 8192 + margin
 * (the tile widened on every side by the margin), z lowM or topM metres. The fog cull and the
 * request rule both read the box through this.
 */
export function boxCorners(
  matrix: ArrayLike<number>,
  margin: number,
  topM: number,
  lowM = 0
): number[][] {
  // column-major: clip[i] = m[i] x + m[4 + i] y + m[8 + i] z + m[12 + i]
  const edges = [-margin, 8192 + margin];
  const out: number[][] = [];
  for (const x of edges)
    for (const y of edges)
      for (const z of [lowM, topM])
        out.push(
          [0, 1, 2, 3].map(
            (i) => matrix[i] * x + matrix[4 + i] * y + matrix[8 + i] * z + matrix[12 + i]
          )
        );
  return out;
}

/** True when every corner of the tile's box (boxCorners) lies past fogEndW in clip w. */
export function beyondFog(
  matrix: ArrayLike<number>,
  fogEndW: number,
  topM = TALLEST_M,
  lowM = 0,
  margin = 0
): boolean {
  return boxCorners(matrix, margin, topM, lowM).every((c) => c[3] > fogEndW);
}

/**
 * False when the tile's box (boxCorners) lies wholly outside one plane of the view frustum, in
 * clip space; true otherwise (it may meet the view).
 */
export function boxMeetsView(
  matrix: ArrayLike<number>,
  margin: number,
  topM = TALLEST_M,
  lowM = 0
): boolean {
  const corners = boxCorners(matrix, margin, topM, lowM);
  const outside = [
    (c: number[]) => c[0] < -c[3],
    (c: number[]) => c[0] > c[3],
    (c: number[]) => c[1] < -c[3],
    (c: number[]) => c[1] > c[3],
    (c: number[]) => c[2] < -c[3],
    (c: number[]) => c[2] > c[3]
  ];
  return !outside.some((past) => corners.every(past));
}

/**
 * The tiles beside `covering` whose mesh pieces may reach into the view: of each covering tile, its
 * 8 neighbours at the same zoom (inside the world's tiles) whose box widened by the overhang meets
 * the view (`matrixOf` gives a tile's matrix; the box runs from lowM to topM). A piece is kept whole
 * in the tile holding its centre, so a tile just off screen may hold one that shows. At z12 and z13
 * only the towers are such pieces.
 *
 * No tile asked for overlaps another, covering or asked for: a neighbour inside a tile already held
 * is dropped (in pitched views the covering tiles are of several zooms), and one that holds such a
 * tile gives way to its four children, each put to the same tests. So no lot comes from two sources.
 * Each once.
 */
export function meshNeighbours(
  covering: readonly TileRef[],
  matrixOf: (t: TileRef) => ArrayLike<number>,
  topM = TALLEST_M,
  lowM = 0
): TileRef[] {
  const held = new Set<string>();
  /** The tiles, down to MIN_TILE_Z, that hold a held one. */
  const holding = new Set<string>();
  const hold = (t: TileRef) => {
    held.add(tileKey(t));
    for (let z = t.z - 1; z >= MIN_TILE_Z; z--) {
      const s = t.z - z;
      holding.add(tileKey({ z, x: t.x >> s, y: t.y >> s }));
    }
  };
  /** True when a tile at any zoom from t's parent down to MIN_TILE_Z, holding t, is held. */
  const insideHeld = (t: TileRef) => {
    for (let z = t.z - 1; z >= MIN_TILE_Z; z--) {
      const s = t.z - z;
      if (held.has(tileKey({ z, x: t.x >> s, y: t.y >> s }))) return true;
    }
    return false;
  };
  const out: TileRef[] = [];
  const tried = new Set<string>();
  const consider = (t: TileRef): void => {
    const key = tileKey(t);
    if (held.has(key) || tried.has(key)) return;
    tried.add(key);
    if (insideHeld(t)) return;
    if (holding.has(key)) {
      for (let i = 0; i < 4; i++)
        consider({ z: t.z + 1, x: t.x * 2 + (i & 1), y: t.y * 2 + (i >> 1) });
      return;
    }
    if (!boxMeetsView(matrixOf(t), meshOverhangUnits(t.z), topM, lowM)) return;
    hold(t);
    out.push(t);
  };

  for (const t of covering) hold(t);
  // The finest first: a coarser neighbour is cut at its edge, and would lose what a finer one's
  // buildings reach over the edge of a covering tile.
  for (const t of [...covering].sort((a, b) => b.z - a.z)) {
    if (t.z < MESH_FAR_MIN_Z || t.z > MESH_TILE_MAX_Z) continue;
    const n = 2 ** t.z;
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const x = t.x + dx;
        const y = t.y + dy;
        if (x < 0 || y < 0 || x >= n || y >= n) continue;
        consider({ z: t.z, x, y });
      }
  }
  return out;
}
