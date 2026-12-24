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

export const tileKey = (t: TileRef): string => `${t.z}/${t.x}/${t.y}`;

const MB = 2 ** 20;

/** 256 MB; 96 MB when deviceMemory ≤ 4 or the pointer is coarse. */
export function cacheCapBytes(deviceMemory: number | undefined, coarse: boolean): number {
  return coarse || (deviceMemory !== undefined && deviceMemory <= 4) ? 96 * MB : 256 * MB;
}

/**
 * The most the tiles fetched ahead of the view may hold, bytes: a quarter of the full cache, room
 * for a ring at every zoom. None under the small cap: a downtown view alone can fill 96 MB, and what
 * the ring held would come out of the tiles just seen, on a phone's data. None while the browser asks
 * to save data.
 */
export function aheadBudget(capBytes: number, saveData: boolean): number {
  return saveData || capBytes < 256 * MB ? 0 : capBytes / 4;
}

/**
 * How many more tiles ahead may be asked for, in bytes given: the ring's `budget`, or what the
 * `kept` tiles leave of the `cap` if that is less, after what is held `ahead` and the `coming` tiles,
 * each taken as the mean held `tile`. None while no tile has shown how large they are.
 */
export function aheadRoom(o: {
  budget: number;
  cap: number;
  kept: number;
  ahead: number;
  coming: number;
  tile: number;
}): number {
  if (o.tile <= 0) return 0;
  const free = Math.min(o.budget, o.cap - o.kept) - o.ahead - o.coming * o.tile;
  return Math.max(0, Math.floor(free / o.tile));
}

/** What an eviction needs of the tiles ahead of the view. */
export interface AheadHeld {
  /** Keys fetched ahead and never yet wanted or drawn. */
  unseen: ReadonlySet<string>;
  /** The ring's keys, the next to come into view first. */
  order: readonly string[];
  /** Keys the view wanted or drew within JUST_SEEN_MS. */
  justSeen: ReadonlySet<string>;
}

/**
 * How long a tile that left the view is safe from the ring, ms: long enough to turn back
 * (docs/dev/map-perf.md, "Tiles ahead cases").
 */
export const JUST_SEEN_MS = 5000;

/** Which tiles were fetched ahead of the view, and what more of them the memory allows. */
export class AheadMemory {
  /** Loaded ahead, and neither wanted nor drawn yet. */
  readonly unseen = new Set<string>();
  /** When the view last wanted or drew each tile, loaded or not, of the last JUST_SEEN_MS. */
  readonly #seenAtMs = new Map<string, number>();
  /**
   * Evicted while still ahead. Not fetched ahead again until out of the ring, so a full cache never
   * fetches, evicts and fetches one tile in a loop.
   */
  readonly #refused = new Set<string>();
  readonly #justSeenMs: number;
  /**
   * When a tile just seen last had to go. For JUST_SEEN_MS after, there is no ring at all: the cache
   * cannot hold what the view goes back and forth over, and every tile more costs one of those.
   */
  #crowdedAtMs = -Infinity;

  constructor(justSeenMs = JUST_SEEN_MS) {
    this.#justSeenMs = justSeenMs;
  }

  #crowded(nowMs: number): boolean {
    return nowMs - this.#crowdedAtMs <= this.#justSeenMs;
  }

  /**
   * Of the tiles that arrived, which go up this frame and which to drop: every one the view wants,
   * or, in a frame with none, one of the others, the soonest ahead first. A tile fetched ahead that
   * is ahead no longer is dropped; one the view asked for and has just left is not, as it may turn
   * back.
   */
  arrivals(
    arrived: readonly string[],
    wanted: ReadonlySet<string>,
    ring: readonly TileRef[],
    nowMs: number
  ): { upload: string[]; drop: string[] } {
    const upload = arrived.filter((key) => wanted.has(key));
    const place = new Map((this.#crowded(nowMs) ? [] : ring).map((t, i) => [tileKey(t), i]));
    const others = arrived.filter((key) => !wanted.has(key));
    const useful = (key: string) => place.has(key) || this.#seenAtMs.has(key);
    if (upload.length === 0) {
      const rank = (key: string) => place.get(key) ?? Infinity;
      const next = others
        .filter(useful)
        .reduce<string | null>(
          (best, key) => (best === null || rank(key) < rank(best) ? key : best),
          null
        );
      if (next !== null) upload.push(next);
    }
    return { upload, drop: others.filter((key) => !useful(key)) };
  }

  /** The tile is in the cache; true when the view has asked for it already. */
  loaded(key: string): boolean {
    if (this.#seenAtMs.has(key)) return true;
    this.unseen.add(key);
    return false;
  }

  /** The view wants or draws the tile; true the first time it does for one loaded ahead. */
  seen(key: string, nowMs: number): boolean {
    this.#seenAtMs.set(key, nowMs);
    return this.unseen.delete(key);
  }

  /** The cache let the tile go. */
  evicted(key: string, ahead: AheadHeld, nowMs: number): void {
    this.gone(key);
    if (ahead.justSeen.has(key)) this.#crowdedAtMs = nowMs;
    if (ahead.order.includes(key)) this.#refused.add(key);
  }

  /** The tile is no longer loaded, for any other reason. */
  gone(key: string): void {
    this.unseen.delete(key);
    this.#seenAtMs.delete(key);
  }

  clear(): void {
    this.unseen.clear();
    this.#seenAtMs.clear();
    this.#refused.clear();
    this.#crowdedAtMs = -Infinity;
  }

  /**
   * Of the ring, soonest first: the tiles that may be asked for, how many more there is room for
   * (`aheadRoom`), and what an eviction this frame needs. Room is what the wanted tiles and those
   * just seen leave, so a view that fills the cache with them has no ring.
   */
  plan(
    ring: readonly TileRef[],
    o: {
      budget: number;
      cap: number;
      nowMs: number;
      /** 0 for a tile not loaded. */
      bytesOf: (key: string) => number;
      wanted: ReadonlySet<string>;
      /** Tiles ahead asked for and not in the cache yet. */
      coming: number;
      /** The mean held tile, bytes. */
      tile: number;
      /** Answered, and waiting to go into the cache. */
      waiting: ReadonlySet<string>;
    }
  ): { tiles: TileRef[]; room: number; held: AheadHeld } {
    const order = ring.map(tileKey);
    const inRing = new Set(order);
    for (const key of [...this.#refused]) if (!inRing.has(key)) this.#refused.delete(key);
    const justSeen = new Set<string>();
    for (const [key, ms] of [...this.#seenAtMs]) {
      if (o.nowMs - ms <= this.#justSeenMs) justSeen.add(key);
      else this.#seenAtMs.delete(key);
    }
    const bytes = (keys: Iterable<string>) => [...keys].reduce((n, key) => n + o.bytesOf(key), 0);
    if (this.#crowded(o.nowMs))
      return { tiles: [], room: 0, held: { unseen: this.unseen, order: [], justSeen } };
    const { budget, cap, coming, tile } = o;
    return {
      tiles: ring.filter((_, i) => !this.#refused.has(order[i]) && !o.waiting.has(order[i])),
      room: aheadRoom({
        budget,
        cap,
        kept: bytes(new Set([...o.wanted, ...justSeen])),
        // Seen long ago or never, a tile held in the ring's area serves it. Those fetched ahead that
        // fell out of it count for nothing: they are the first an eviction takes.
        ahead: bytes(order.filter((key) => !justSeen.has(key))),
        coming,
        tile
      }),
      held: { unseen: this.unseen, order, justSeen }
    };
  }

  /**
   * When a still view could next fetch more of its ring with nothing else changing: at the end of
   * the stop for a crowded cache, or as tiles stop being just seen and leave room. Null when that
   * would bring nothing, so a map at rest with its ring in waits for no frame.
   */
  wakeAtMs(
    ring: readonly TileRef[],
    o: {
      budget: number;
      cap: number;
      nowMs: number;
      /** 0 for a tile not loaded. */
      bytesOf: (key: string) => number;
      wanted: ReadonlySet<string>;
      coming: number;
      tile: number;
      /** Neither loaded, on its way nor failed. */
      fetchable: (key: string) => boolean;
    }
  ): number | null {
    const order = ring.map(tileKey);
    if (!order.some((key) => !this.#refused.has(key) && o.fetchable(key))) return null;
    const inRing = new Set(order);
    const leaving = [...this.#seenAtMs]
      .filter(([key]) => !o.wanted.has(key))
      .map(([key, ms]) => ({ key, endMs: ms + this.#justSeenMs }))
      .sort((a, b) => a.endMs - b.endMs);
    let kept = 0;
    for (const key of o.wanted) kept += o.bytesOf(key);
    for (const { key } of leaving) kept += o.bytesOf(key);
    let ahead = 0;
    for (const key of order) if (!this.#seenAtMs.has(key)) ahead += o.bytesOf(key);
    const { budget, cap, coming, tile } = o;
    const stopEndMs = this.#crowdedAtMs + this.#justSeenMs;
    let left = 0;
    for (const atMs of [stopEndMs, ...leaving.map((t) => t.endMs)]) {
      if (atMs <= o.nowMs || atMs < stopEndMs) continue;
      for (; left < leaving.length && leaving[left].endMs <= atMs; left++) {
        const { key } = leaving[left];
        kept -= o.bytesOf(key);
        if (inRing.has(key)) ahead += o.bytesOf(key);
      }
      if (aheadRoom({ budget, cap, kept, ahead, coming, tile }) > 0) return atMs;
    }
    return null;
  }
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

  /**
   * Evicts until under the cap, never a key in `keep`; returns what it evicted. Least recently used
   * first, but with tiles `ahead`: those fetched ahead that are ahead no longer; then the tiles seen
   * longest ago outside the ring; then the ring from its far end, whether seen or not; and only
   * then, as with no ring, the tiles just seen.
   */
  evict(keep: ReadonlySet<string>, ahead?: AheadHeld): T[] {
    const out: T[] = [];
    const drop = (keys: Iterable<string>): void => {
      for (const key of keys) {
        if (this.total <= this.capBytes) return;
        const v = this.items.get(key);
        if (v === undefined || keep.has(key)) continue;
        this.items.delete(key);
        this.total -= v.bytes;
        out.push(v);
      }
    };
    if (this.total <= this.capBytes) return out;
    if (ahead) {
      const { unseen, order, justSeen } = ahead;
      const ring = new Set(order);
      drop([...unseen].filter((key) => !ring.has(key)));
      drop([...this.items.keys()].filter((key) => !ring.has(key) && !justSeen.has(key)));
      drop([...order].reverse().filter((key) => !justSeen.has(key)));
    }
    drop([...this.items.keys()]);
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
 * What is drawn for a tile not yet loaded, so a pan shows no holes: the nearest loaded ancestor, else
 * the loaded children, else nothing.
 */
export function standIns(t: TileRef, loaded: (key: string) => boolean): string[] {
  for (let z = t.z - 1; z >= MIN_TILE_Z; z--) {
    const s = t.z - z;
    const k = `${z}/${t.x >> s}/${t.y >> s}`;
    if (loaded(k)) return [k];
  }
  if (t.z >= MAX_TILE_Z) return [];
  const children = [0, 1, 2, 3].map((i) => `${t.z + 1}/${t.x * 2 + (i & 1)}/${t.y * 2 + (i >> 1)}`);
  return children.filter(loaded);
}

/**
 * Wanted tiles → what to draw (loaded, else nearest loaded ancestor, else loaded children), what
 * to request, what to cancel. Keeps the order of `want` and draws each key once. Pending tiles
 * neither wanted nor `ahead` are cancelled and stop counting against `maxInFlight`; failed tiles are
 * never requested again here.
 *
 * `ahead.tiles` are those outside the view to fetch before it needs them, the soonest first
 * (`tilesAhead`), at most `ahead.room` more of them. They take only slots left once every wanted tile
 * is loaded, failed or in flight, and give one back, the last of them first, to a wanted tile that
 * has none. They are never drawn for themselves.
 */
export function planFrame(
  want: readonly TileRef[],
  loaded: (key: string) => boolean,
  pending: ReadonlySet<string>,
  failed: ReadonlySet<string>,
  maxInFlight = MAX_IN_FLIGHT,
  ahead: { tiles: readonly TileRef[]; room: number } = { tiles: [], room: 0 }
): FramePlan {
  const wantKeys = new Set(want.map(tileKey));
  const aheadKeys = new Set(ahead.tiles.map(tileKey));
  const cancel: TileRef[] = [];
  for (const key of pending)
    if (!wantKeys.has(key) && !aheadKeys.has(key)) cancel.push(parseKey(key));
  /** Tiles ahead in flight; the last is the first to give up its slot. */
  const yielding = ahead.tiles.filter((t) => pending.has(tileKey(t)) && !wantKeys.has(tileKey(t)));

  const drawn = new Set<string>();
  const draw: string[] = [];
  const add = (key: string): void => {
    if (drawn.has(key)) return;
    drawn.add(key);
    draw.push(key);
  };

  const request: TileRef[] = [];
  let inFlight = pending.size - cancel.length;
  let waiting = false;

  for (const t of want) {
    const key = tileKey(t);
    if (loaded(key)) {
      add(key);
      continue;
    }
    for (const k of standIns(t, loaded)) add(k);
    if (pending.has(key) || failed.has(key)) continue;
    if (inFlight >= maxInFlight) {
      const given = yielding.pop();
      if (!given) {
        waiting = true;
        continue;
      }
      cancel.push({ z: given.z, x: given.x, y: given.y });
      inFlight--;
    }
    request.push({ z: t.z, x: t.x, y: t.y });
    inFlight++;
  }

  let room = waiting ? 0 : ahead.room;
  for (const t of ahead.tiles) {
    if (room < 1 || inFlight >= maxInFlight) break;
    const key = tileKey(t);
    if (wantKeys.has(key) || loaded(key) || pending.has(key) || failed.has(key)) continue;
    request.push({ z: t.z, x: t.x, y: t.y });
    inFlight++;
    room--;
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
 * The tiles round `covering` that `takes` accepts, `rings` tiles out: the 8 neighbours at the same
 * zoom (inside the world's tiles) of each covering tile, then those of each tile taken.
 *
 * No tile taken overlaps another, covering or taken: a neighbour inside a tile already held is
 * dropped (in pitched views the covering tiles are of several zooms), and one that holds such a tile
 * gives way to its four children, each put to the same tests. So no lot comes from two sources.
 * Each once.
 */
function tilesRound(
  covering: readonly TileRef[],
  takes: (t: TileRef) => boolean,
  rings: number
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
    if (!takes(t)) return;
    hold(t);
    out.push(t);
  };

  for (const t of covering) hold(t);
  let from = covering;
  for (let ring = 0; ring < rings && from.length > 0; ring++) {
    const taken = out.length;
    // The finest first: a coarser neighbour is cut at its edge, and would lose what a finer one's
    // buildings reach over the edge of a covering tile.
    for (const t of [...from].sort((a, b) => b.z - a.z)) {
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
    from = out.slice(taken);
  }
  return out;
}

/**
 * The tiles beside `covering` whose mesh pieces may reach into the view: those of `tilesRound`, one
 * ring out, whose box widened by the overhang meets the view (`matrixOf` gives a tile's matrix; the
 * box runs from lowM to topM). A piece is kept whole in the tile holding its centre, so a tile just
 * off screen may hold one that shows. At z12 and z13 only the towers are such pieces.
 */
export function meshNeighbours(
  covering: readonly TileRef[],
  matrixOf: (t: TileRef) => ArrayLike<number>,
  topM = TALLEST_M,
  lowM = 0
): TileRef[] {
  return tilesRound(
    covering,
    (t) => boxMeetsView(matrixOf(t), meshOverhangUnits(t.z), topM, lowM),
    1
  );
}

// ---- tiles ahead of the view --------------------------------------------------------------------

/** A distance and direction over the ground, in z15 tiles: x east, y south. */
export type Pan = readonly [x: number, y: number];

/** What a tile is put to, to say whether a view wants it. */
export interface ViewTest {
  matrixOf: (t: TileRef) => ArrayLike<number>;
  /** How far past its box a tile's pieces may reach at a zoom, its own units. */
  marginOf: (z: number) => number;
  topM: number;
  lowM: number;
  /** The draw distance, clip w; null with fog off. */
  fogEndW: number | null;
}

/**
 * How far the view must pan before it wants a tile, in lengths of the pan given (tile units, x east
 * and y south): 0 when it does already, Infinity when that pan never brings it in. The tests are
 * boxMeetsView's and beyondFog's. A pan moves every corner of the box by the same clip vector, so
 * each plane passes over a span of distances, and the tile is wanted where all the spans meet.
 */
export function panReach(
  matrix: ArrayLike<number>,
  box: { margin: number; topM: number; lowM: number },
  fogEndW: number | null
): (x: number, y: number) => number {
  // Each plane as a sum of the clip coordinates, >= 0 inside, and how far in the box gets.
  const planes: [sum: number[], from: number][] = [
    [[1, 0, 0, 1], 0],
    [[-1, 0, 0, 1], 0],
    [[0, 1, 0, 1], 0],
    [[0, -1, 0, 1], 0],
    [[0, 0, 1, 1], 0],
    [[0, 0, -1, 1], 0]
  ];
  if (fogEndW !== null) planes.push([[0, 0, 0, -1], fogEndW]);
  const corners = boxCorners(matrix, box.margin, box.topM, box.lowM);
  const most = planes.map(([sum, from]) =>
    Math.max(...corners.map((c) => from + c.reduce((n, v, i) => n + v * sum[i], 0)))
  );
  return (x, y) => {
    const step = [0, 1, 2, 3].map((i) => matrix[i] * x + matrix[4 + i] * y);
    let first = 0;
    let last = Infinity;
    for (let p = 0; p < planes.length; p++) {
      const lost = step.reduce((n, v, i) => n + v * planes[p][0][i], 0);
      if (lost > 0) last = Math.min(last, most[p] / lost);
      else if (lost < 0) first = Math.max(first, most[p] / lost);
      else if (most[p] < 0) return Infinity;
    }
    return first <= last ? first : Infinity;
  };
}

/** The ways a still view may pan next. */
const WAYS: readonly Pan[] = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => [
  Math.cos((i * Math.PI) / 4),
  Math.sin((i * Math.PI) / 4)
]);

/**
 * The tiles a pan of up to `depth` (z15 tiles) would bring into the view, none of them in `want`,
 * the soonest first; with `travel` (a unit vector) those the present pan brings in come before the
 * rest. They lie round the wanted tiles at the zoom of the one beside them, which is the zoom the
 * view asks for there, and overlap none of them nor each other (`tilesRound`).
 */
export function tilesAhead(
  want: readonly TileRef[],
  view: ViewTest,
  depth: number,
  travel: Pan | null
): TileRef[] {
  if (depth <= 0) return [];
  const soon = new Map<string, { onWay: boolean; far: number }>();
  const takes = (t: TileRef): boolean => {
    const box = { margin: view.marginOf(t.z), topM: view.topM, lowM: view.lowM };
    const reach = panReach(view.matrixOf(t), box, view.fogEndW);
    const units = 8192 / 2 ** (MAX_TILE_Z - t.z);
    const after = ([x, y]: Pan) => reach(x * units, y * units);
    const along = travel ? after(travel) : Infinity;
    const onWay = along <= depth;
    const far = onWay ? along : Math.min(...WAYS.map(after));
    if (far > depth) return false;
    soon.set(tileKey(t), { onWay, far });
    return true;
  };
  const rank = (t: TileRef) => soon.get(tileKey(t))!;
  return tilesRound(want, takes, Math.ceil(depth) + 1).sort((a, b) => {
    const [p, q] = [rank(a), rank(b)];
    return Number(q.onWay) - Number(p.onWay) || p.far - q.far;
  });
}

/** How far ahead of the view tiles are fetched, as a share of its longer side (docs/dev/map-perf.md). */
export const AHEAD_VIEW_SHARE = 0.5;

/** That distance over the ground in z15 tiles, for a view of these CSS px at a map zoom. */
export function aheadDepth(width: number, height: number, zoom: number): number {
  return (AHEAD_VIEW_SHARE * Math.max(width, height)) / (512 * 2 ** (zoom - MAX_TILE_Z));
}

/** How long a direction of travel outlives the last move, ms. */
export const TRAVEL_HOLD_MS = 250;
/** What one frame's move keeps of the ones before it, so a shaky hand does not turn the ring. */
const TRAVEL_KEEP = 0.7;

/** Where the view's centre is and has been going. */
export interface Travel {
  at: Pan;
  /** The recent moves, the latest weighing most. */
  sum: Pan;
  movedAtMs: number;
  /** A unit vector, or null while the view is still. */
  dir: Pan | null;
}

/**
 * The travel after a frame with the centre at `at` (z15 tiles). A move longer than `jump` is no pan,
 * and has no direction.
 */
export function followTravel(last: Travel | null, at: Pan, nowMs: number, jump: number): Travel {
  const still: Travel = { at, sum: [0, 0], movedAtMs: nowMs, dir: null };
  if (!last) return still;
  const [x, y] = [at[0] - last.at[0], at[1] - last.at[1]];
  const moved = Math.hypot(x, y);
  if (moved === 0) return nowMs - last.movedAtMs > TRAVEL_HOLD_MS ? still : last;
  if (moved > jump) return still;
  const sum: Pan = [last.sum[0] * TRAVEL_KEEP + x, last.sum[1] * TRAVEL_KEEP + y];
  const length = Math.hypot(...sum);
  return {
    at,
    sum,
    movedAtMs: nowMs,
    dir: length > 0 ? [sum[0] / length, sum[1] / length] : last.dir
  };
}
