// Recording fake for GeneratedController deps. Uses the real SolidPolygonLayer: layers are
// prop holders until a Deck renders them. The buildings are a real SimBuildings (a lot runtime's)
// on a port that answers each posted cell with its real mesh, at once or when the test says
// (`hold`), as the meshing worker would; `flushFrame` and `swap` then swap the answered meshes in,
// as the mesh layer's prerender does.
import type { Layer } from '@deck.gl/core';
import { SolidPolygonLayer } from '@deck.gl/layers';
import type { ParcelId } from '$lib/data/parcel';
import type { ControllerDeps } from '../generated-controller';
import { createLotRuntime, type LotRuntime } from '../mesh/lot-control';
import { meshSimCell } from '../mesh/sim-build';
import type { SimBuildings, SimPort, SimSwap } from '../mesh/sim-buildings';
import type { SimCellInput, ToWorker } from '../mesh/types';

export type FakeEvent =
  | ['setLayers', string[]]
  | ['setReplaced', ParcelId]
  | ['clearReplaced', ParcelId]
  | ['swap', string];

export interface FakeDeps extends ControllerDeps {
  /** Every setLayers call, in order. */
  layerHistory: Layer[][];
  /** The most recent setLayers argument ([] before the first call). */
  readonly lastLayers: Layer[];
  /** Ids the controller has cleared (its setReplaced writes, less its clears). */
  replaced: Set<ParcelId>;
  events: FakeEvent[];
  resyncCount: number;
  reduced: boolean;
  time: number;
  runtime: LotRuntime;
  sim: SimBuildings;
  /** `buildings()` returns null while set. */
  detached: boolean;
  /** While set, posted cells wait for `answer()`. */
  hold: boolean;
  /** Every sim cell input posted, in order. */
  posted: SimCellInput[];
  /** Answers the held posts (all, or those `which` keeps) with their real meshes. */
  answer(which?: (c: SimCellInput) => boolean): void;
  /** Fails the held posts `which` keeps, as a worker error. */
  fail(which: (c: SimCellInput) => boolean): void;
  /** The generated cells the mesh draws now (cell ids). */
  drawn(): Set<string>;
  /** Takes every answered swap now. */
  swap(): SimSwap[];
  /** Callbacks waiting for the next frame. */
  pendingFrames(): number;
  /** Sets `now` to `t`, runs the callbacks queued before this call, then takes the swaps. */
  flushFrame(t: number): void;
}

export function makeFakeDeps(): FakeDeps {
  let handle = 0;
  let frames = new Map<number, (t: number) => void>();
  let held: SimCellInput[] = [];
  const runtime = createLotRuntime({ now: () => f.time });
  const sim = runtime.simBuildings;
  const port: SimPort = {
    post(m: ToWorker) {
      if (m.type !== 'simCell') return;
      f.posted.push(m.cell);
      if (f.hold) held.push(m.cell);
      else sim.onWorker({ type: 'simCell', mesh: meshSimCell(m.cell) });
    },
    repaint() {}
  };
  sim.attach(port);
  const take = (which: (c: SimCellInput) => boolean) => {
    const out = held.filter(which);
    held = held.filter((c) => !which(c));
    return out;
  };
  const f: FakeDeps = {
    layerHistory: [],
    get lastLayers() {
      return f.layerHistory.at(-1) ?? [];
    },
    replaced: new Set(),
    events: [],
    resyncCount: 0,
    reduced: false,
    time: 0,
    runtime,
    sim,
    detached: false,
    hold: false,
    posted: [],
    SolidPolygonLayer,
    buildings: () => (f.detached ? null : sim),
    setLayers(layers) {
      f.layerHistory.push(layers);
      f.events.push(['setLayers', layers.map((l) => l.id)]);
    },
    setReplaced(id) {
      f.replaced.add(id);
      f.events.push(['setReplaced', id]);
    },
    clearReplaced(id) {
      f.replaced.delete(id);
      f.events.push(['clearReplaced', id]);
    },
    raf(cb) {
      frames.set(++handle, cb);
      return handle;
    },
    cancelRaf(h) {
      frames.delete(h);
    },
    now: () => f.time,
    reducedMotion: () => f.reduced,
    onResyncNeeded() {
      f.resyncCount++;
    },
    answer(which = () => true) {
      for (const c of take(which)) sim.onWorker({ type: 'simCell', mesh: meshSimCell(c) });
    },
    fail(which) {
      for (const c of take(which))
        sim.onWorker({ type: 'simCellError', key: c.key, seq: c.seq, message: 'boom' });
    },
    drawn() {
      const out = new Set<string>();
      for (const c of sim.cells()) if (c.kind === 'generated') out.add(c.key.slice(2));
      return out;
    },
    swap() {
      const out = sim.takeSwaps(Infinity);
      for (const s of out) f.events.push(['swap', s.key]);
      return out;
    },
    pendingFrames: () => frames.size,
    flushFrame(t) {
      f.time = t;
      const run = frames;
      frames = new Map();
      for (const cb of run.values()) cb(t);
      f.swap();
    }
  };
  return f;
}
