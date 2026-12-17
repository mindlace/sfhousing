/**
 * Test double for the history worker: the real host (host.ts) run on the page's thread with the
 * test's fetch. Messages pass through promises, never timers. `inProcess.fetch` is the fetch the
 * next worker reads with; `inProcess.workers` holds every worker made.
 */
import type { WorkerLike } from '../client';
import { createHistoryHost } from '../host';
import type { ToWorker } from '../protocol';

export const inProcess: {
  fetch: typeof globalThis.fetch;
  workers: InProcessWorker[];
  /** When set, the next worker fails as a worker script would. */
  crash: boolean;
  /** When set, the next worker's headline table throws. */
  headlineFails: boolean;
} = {
  fetch: () => Promise.reject(new Error('no fetch set')),
  workers: [],
  crash: false,
  headlineFails: false
};

export class InProcessWorker implements WorkerLike {
  onmessage: WorkerLike['onmessage'] = null;
  onerror: WorkerLike['onerror'] = null;
  terminated = false;
  sent: ToWorker[] = [];
  #host;
  #crash = inProcess.crash;

  constructor() {
    const fetch = inProcess.fetch;
    this.#host = createHistoryHost({
      fetch,
      post: (msg) => {
        if (!this.terminated) this.onmessage?.({ data: msg });
      },
      ...(inProcess.headlineFails
        ? {
            headline: () => {
              throw new Error('no table');
            }
          }
        : {})
    });
    inProcess.workers.push(this);
  }

  postMessage(msg: ToWorker): void {
    this.sent.push(msg);
    if (this.#crash) {
      void Promise.resolve().then(() => this.onerror?.(new Error('worker crashed')));
      return;
    }
    void Promise.resolve().then(() => this.#host.handle(msg));
  }

  /** Fails now, as a worker whose script threw: every later message is lost too. */
  crashNow(): void {
    this.#crash = true;
    this.onerror?.(new Error('worker crashed'));
  }

  terminate(): void {
    this.terminated = true;
  }
}
