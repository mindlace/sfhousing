// Test only: made buildings as mesh tiles, meshed by the worker's own core in the page.
import { meshTileExtent } from '$lib/data/mesh-tile';
import type { FromWorker, TileRef, ToWorker } from '../types';
import { createWorkerCore, type TileSource } from '../worker-core';
import { featureIn, meshTileOf, type TowerFeature } from './ground-vertices';

/** With `tower`, a hand-made one: in the tiles of every zoom, z12 and z13 holding nothing else. */
export type Building = { key: string; ring: [number, number][] } & Partial<TowerFeature>;

/** A worker that runs the core here, over mesh tiles of these buildings (`meshArchiveUrl` 'mesh'). */
export function coreWorker(buildings: Building[]): () => Worker {
  const tiles: TileSource = {
    async getZxy(z, x, y) {
      if (z < 12) return undefined;
      const t: TileRef = { z, x, y };
      const extent = meshTileExtent(z);
      const here = buildings
        .filter(({ tower }) => z >= 14 || tower)
        .map(({ key, ring, tower, curved, ...o }): TowerFeature => ({
          ...featureIn(t, extent, key, [ring], o),
          tower,
          curved
        }))
        .filter(({ bbox: [x0, y0, x1, y1] }) => {
          const [cx, cy] = [(x0 + x1) / 2, (y0 + y1) / 2];
          return cx >= 0 && cx < extent && cy >= 0 && cy < extent;
        });
      return here.length ? { data: meshTileOf(t, here).buffer } : undefined;
    }
  };
  return coreWorkerOver(tiles);
}

/** A worker that runs the core here, over these mesh tiles (`meshArchiveUrl` 'mesh'). */
export function coreWorkerOver(tiles: TileSource): () => Worker {
  const none: TileSource = { getZxy: async () => undefined };
  return () => {
    const worker = {
      onmessage: null as ((e: MessageEvent<FromWorker>) => void) | null,
      postMessage: (msg: ToWorker) => void handle(msg),
      terminate() {}
    };
    const handle = createWorkerCore(
      (url) => (url.endsWith('/mesh') ? tiles : none),
      (msg) => worker.onmessage?.({ data: msg } as MessageEvent<FromWorker>)
    );
    return worker as unknown as Worker;
  };
}
