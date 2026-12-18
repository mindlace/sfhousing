/**
 * The page's side of the history worker: it opens the file, receives the map's input and the
 * headline table, and asks for panels. A failure in the worker itself reads as a failed load.
 */
import type { Day } from './days';
import type { HeadlineAt } from './count';
import type { PanelThing } from './file';
import type { PanelView } from './panel';
import type { FromWorker, ToWorker } from './protocol';

/** What the client needs of a Worker; tests pass an in-process one. */
export interface WorkerLike {
  postMessage(msg: ToWorker, transfer?: Transferable[]): void;
  onmessage: ((e: { data: FromWorker }) => void) | null;
  onerror: ((e: unknown) => void) | null;
  terminate(): void;
}

/** The real module worker. */
export function spawnHistoryWorker(): WorkerLike {
  return new Worker(new URL('./history.worker.ts', import.meta.url), {
    type: 'module'
  }) as unknown as WorkerLike;
}

/** The headline's figures by day, from the worker's table: one read per call, no work. */
export class HeadlineTable {
  constructor(
    readonly start: Day,
    readonly values: Int32Array
  ) {}

  /** The figures at `day`, held to the table's first and last day. */
  at(day: Day): HeadlineAt {
    const last = this.values.length / 4 - 1;
    const i = 4 * Math.min(Math.max(Math.round(day) - this.start, 0), last);
    const v = this.values;
    return { completed: v[i], removed: v[i + 1], underWay: v[i + 2], stalled: v[i + 3] };
  }
}

export type FeedMessage = Extract<FromWorker, { type: 'feed' }>;

export interface HistoryEvents {
  onfeed(feed: FeedMessage): void;
  onheadline(table: HeadlineTable): void;
  onfailed(): void;
}

export class HistoryClient {
  #worker: WorkerLike;
  #next = 1;
  #waiting = new Map<number, (view: PanelView | null) => void>();
  #dead = false;

  constructor(worker: WorkerLike, events: HistoryEvents) {
    this.#worker = worker;
    worker.onmessage = ({ data }) => {
      if (data.type === 'feed') events.onfeed(data);
      else if (data.type === 'headline')
        events.onheadline(new HeadlineTable(data.start, data.values));
      else if (data.type === 'failed') events.onfailed();
      else {
        this.#waiting.get(data.id)?.(data.view);
        this.#waiting.delete(data.id);
      }
    };
    worker.onerror = () => {
      this.#dead = true;
      for (const done of this.#waiting.values()) done(null);
      this.#waiting.clear();
      events.onfailed();
    };
  }

  /** The worker failed: it answers nothing more, and the page starts another. */
  get dead(): boolean {
    return this.#dead;
  }

  open(key: string): void {
    this.#worker.postMessage({ type: 'open', key });
  }

  /** The project's panel at `day`; null when the worker has no file or no such project. */
  panel(project: string, things: PanelThing[], day: Day): Promise<PanelView | null> {
    if (this.#dead) return Promise.resolve(null);
    const id = this.#next++;
    return new Promise((resolve) => {
      this.#waiting.set(id, resolve);
      this.#worker.postMessage({ type: 'panel', id, project, things, day });
    });
  }

  dispose(): void {
    for (const done of this.#waiting.values()) done(null);
    this.#waiting.clear();
    this.#worker.onmessage = null;
    this.#worker.onerror = null;
    this.#worker.terminate();
  }
}
