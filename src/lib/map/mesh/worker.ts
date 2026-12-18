import { PMTiles } from 'pmtiles';
import { createWorkerCore } from './worker-core';
import type { ToWorker } from './types';

const handle = createWorkerCore(
  (url) => new PMTiles(url),
  (m, t) => self.postMessage(m, { transfer: t })
);

self.onmessage = (e: MessageEvent<ToWorker>) => void handle(e.data);
