// Recording fake for TimelineController deps, like fake-deps.ts. Uses the real deck classes:
// layers are prop holders until a Deck renders them. The buildings are a real SimBuildings (a
// lot runtime's) on a port that answers each posted cell at once with its real mesh, as the
// meshing worker would; `flushFrame` then swaps the answered meshes in, as the mesh layer's
// prerender does.
import type { Layer } from '@deck.gl/core';
import type { DebugView, TimelineDeps } from '../timeline-controller';
import { HaloLayer, LotLooksLayer, StageBarLayer } from '../timelapse/deck';
import type { MapGround } from '../ground/map-ground';
import { createLotRuntime, type LotRuntime } from '../mesh/lot-control';
import { meshSimCell } from '../mesh/sim-build';
import type { SimBuildings, SimPort } from '../mesh/sim-buildings';
import type { SimCellInput, ToWorker } from '../mesh/types';

export type FakeTimelineEvent = ['setLayers', string[]];

export interface FakeTimelineDeps extends TimelineDeps {
  /** Every setLayers call, in order. */
  layerHistory: Layer[][];
  /** The most recent setLayers argument ([] before the first call). */
  readonly lastLayers: Layer[];
  events: FakeTimelineEvent[];
  resyncCount: number;
  repaintCount: number;
  /** Every HaloLayer constructed (a clone included), in order. */
  haloLayers: Layer[];
  /** What `debugView` returns (null, the default: no map). Tests set it. */
  view: DebugView | null;
  /** Calls of `debugView` (the controller reads the view only for its debug snapshot). */
  viewReads: number;
  /** What `now` returns (0 until a test sets it). */
  nowMs: number;
  /** The lot runtime whose SimBuildings `buildings()` returns. */
  runtime: LotRuntime;
  /** `runtime.simBuildings`; `buildings()` returns null while `detached` is set. */
  sim: SimBuildings;
  detached: boolean;
  /** The sim cell inputs posted to the fake worker, in order. */
  posted: SimCellInput[];
  /** Callbacks waiting for the next frame. */
  pendingFrames(): number;
  /** Runs the callbacks queued before this call, then swaps every answered mesh in. */
  flushFrame(): void;
}

/** `ground`: what the buildings and looks stand on; none: a flat map. */
export function makeFakeTimelineDeps(ground?: MapGround): FakeTimelineDeps {
  let handle = 0;
  /** The real HaloLayer, recording each construction (deck's `clone` constructs one too). */
  class RecordingHaloLayer extends HaloLayer {
    static layerName = 'RecordingHaloLayer';
    constructor(...props: ConstructorParameters<typeof HaloLayer>) {
      super(...props);
      f.haloLayers.push(this as unknown as Layer);
    }
  }
  let frames = new Map<number, (t: number) => void>();
  let time = 0;
  const runtime = createLotRuntime({ now: () => f.nowMs, ground });
  const sim = runtime.simBuildings;
  const port: SimPort = {
    post(m: ToWorker) {
      if (m.type !== 'simCell') return;
      f.posted.push(m.cell);
      sim.onWorker({ type: 'simCell', mesh: meshSimCell(m.cell) });
    },
    repaint() {}
  };
  sim.attach(port);
  const f: FakeTimelineDeps = {
    layerHistory: [],
    get lastLayers() {
      return f.layerHistory.at(-1) ?? [];
    },
    events: [],
    resyncCount: 0,
    repaintCount: 0,
    haloLayers: [],
    view: null,
    viewReads: 0,
    nowMs: 0,
    runtime,
    sim,
    ground,
    detached: false,
    posted: [],
    now: () => f.nowMs,
    buildings: () => (f.detached ? null : sim),
    StageBarLayer,
    HaloLayer: RecordingHaloLayer,
    LotLooksLayer,
    debugView() {
      f.viewReads++;
      return f.view;
    },
    setLayers(layers) {
      f.layerHistory.push(layers);
      f.events.push(['setLayers', layers.map((l) => l.id)]);
    },
    raf(cb) {
      frames.set(++handle, cb);
      return handle;
    },
    cancelRaf(h) {
      frames.delete(h);
    },
    repaint() {
      f.repaintCount++;
    },
    onResyncNeeded() {
      f.resyncCount++;
    },
    pendingFrames: () => frames.size,
    flushFrame() {
      time += 16;
      const run = frames;
      frames = new Map();
      for (const cb of run.values()) cb(time);
      sim.takeSwaps(Infinity);
    }
  };
  return f;
}
