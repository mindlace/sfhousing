// A pan over the layer's own planning and cache, with no map, clock or network: frames of 1/60 s, a
// made-up wait for every tile and its GPU size from a table. The same every time.
import {
  aheadBudget,
  aheadDepth,
  AheadMemory,
  followTravel,
  planFrame,
  TileCache,
  tileKey,
  tilesAhead,
  type Travel
} from '../tiles';
import { MissingTally, type MissingReport } from './missing-tally';
import { tilePx, viewTestAt, wantedAt, type PanCamera } from './pan-view';
import type { TileRef } from '../types';

const FRAME_MS = 1000 / 60;
/** The view and its ring load for this long before the pan. */
const SETTLE_MS = 8000;
const EMPTY_BYTES = 64;

export interface PanRun {
  ahead: boolean;
  camera: PanCamera;
  /** CSS px the centre has gone west after `ms` of the pan. */
  westPx: (ms: number) => number;
  panMs: number;
  waitMs: number;
  capBytes: number;
  /** GPU bytes of a tile; one it does not name has no buildings. */
  bytesOf: (key: string) => number | undefined;
}

/** West and back again, turning every `turnMs`. */
export const backAndForth =
  (pxPerS: number, turnMs: number) =>
  (ms: number): number => {
    const leg = (ms / turnMs) % 2;
    return ((pxPerS * turnMs) / 1000) * (leg < 1 ? leg : 2 - leg);
  };

export const oneWay =
  (pxPerS: number) =>
  (ms: number): number =>
    (pxPerS * ms) / 1000;

export function panOverCache(o: PanRun): MissingReport & { requests: number } {
  const cache = new TileCache<{ key: string; bytes: number }>(o.capBytes);
  const memory = new AheadMemory();
  const sizes = new Map<string, number>();
  const sent = new Map<string, number>();
  const tally = new MissingTally();
  const [width, height] = o.camera.size ?? [1280, 800];
  const depth = aheadDepth(width, height, o.camera.zoom);
  const budget = o.ahead ? aheadBudget(o.capBytes, false) : 0;
  let arrived: string[] = [];
  let travel: Travel | null = null;
  let requests = 0;
  // A still view is worked out once, as in the layer.
  let last: { from: string; want: TileRef[]; ring: TileRef[] } = { from: '', want: [], ring: [] };
  for (let ms = -SETTLE_MS; ms < o.panMs; ms += FRAME_MS) {
    const west = o.westPx(Math.max(0, ms)) / tilePx(o.camera.zoom);
    const camera: PanCamera = { ...o.camera, at: [o.camera.at[0] - west, o.camera.at[1]] };
    travel = followTravel(travel, camera.at, ms, depth * 2);
    const from = [camera.at, travel.dir].join(';');
    if (from !== last.from) {
      const view = viewTestAt(camera);
      const want = wantedAt(camera, view);
      last = { from, want, ring: budget > 0 ? tilesAhead(want, view, depth, travel.dir) : [] };
    }
    const { want, ring } = last;
    const wanted = new Set(want.map(tileKey));

    for (const [key, at] of sent) {
      if (ms - at < o.waitMs) continue;
      sent.delete(key);
      arrived.push(key);
    }
    const { upload, drop } = memory.arrivals(arrived, wanted, ring, ms);
    arrived = arrived.filter((key) => !upload.includes(key) && !drop.includes(key));
    for (const key of upload) {
      const bytes = o.bytesOf(key) ?? EMPTY_BYTES;
      cache.set(key, { key, bytes });
      sizes.set(key, bytes);
      memory.loaded(key);
    }

    const ahead = memory.plan(ring, {
      budget,
      cap: o.capBytes,
      nowMs: ms,
      bytesOf: (key) => sizes.get(key) ?? 0,
      wanted,
      coming: [...sent.keys(), ...arrived].filter((key) => !wanted.has(key)).length,
      tile: sizes.size === 0 ? 0 : cache.bytes / sizes.size,
      waiting: new Set(arrived)
    });
    const plan = planFrame(
      want,
      (key) => cache.has(key),
      new Set(sent.keys()),
      new Set(),
      undefined,
      ahead
    );
    for (const t of plan.cancel) sent.delete(tileKey(t));
    for (const t of plan.request) sent.set(tileKey(t), ms);
    requests += plan.request.length;
    for (const key of plan.draw) cache.get(key);
    const keep = new Set([...plan.draw, ...wanted]);
    for (const key of keep) memory.seen(key, ms);
    for (const { key } of cache.evict(keep, ahead.held)) {
      sizes.delete(key);
      memory.evicted(key, ahead.held, ms);
    }
    if (ms < 0) continue;
    const missing = [...wanted].filter((key) => !cache.has(key));
    tally.frame({ wanted: want.length, missing: missing.map((key) => ({ key, bare: true })) }, ms);
  }
  return { ...tally.report(), requests };
}
