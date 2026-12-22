// Test only: made buildings as mesh tiles, meshed by the worker's own core in the page.
import type { FromWorker, MeshFeature, TileRef, ToWorker } from '../types';
import { createWorkerCore, type TileSource } from '../worker-core';
import { featureIn, meshTileOf } from './ground-vertices';

export type Building = { key: string; ring: [number, number][] } & Partial<MeshFeature>;

/** A worker that runs the core here, over mesh tiles of these buildings. */
export function coreWorker(buildings: Building[]): () => Worker {
  const tiles: TileSource = {
    async getZxy(z, x, y) {
      if (z < 14) return undefined;
      const t: TileRef = { z, x, y };
      const extent = z === 14 ? 16384 : 8192;
      const here = buildings
        .map(({ key, ring, ...o }) => featureIn(t, extent, key, [ring], o))
        .filter(({ bbox: [x0, y0, x1, y1] }) => {
          const [cx, cy] = [(x0 + x1) / 2, (y0 + y1) / 2];
          return cx >= 0 && cx < extent && cy >= 0 && cy < extent;
        });
      return here.length ? { data: meshTileOf(t, here).buffer } : undefined;
    }
  };
  return () => {
    const worker = {
      onmessage: null as ((e: MessageEvent<FromWorker>) => void) | null,
      postMessage: (msg: ToWorker) => void handle(msg),
      terminate() {}
    };
    const handle = createWorkerCore(
      () => tiles,
      (msg) => worker.onmessage?.({ data: msg } as MessageEvent<FromWorker>)
    );
    return worker as unknown as Worker;
  };
}
