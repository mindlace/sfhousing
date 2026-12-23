// Spreads the draping of a set of limits over frames, and holds what is drawn meanwhile.
import type { GroundGrid } from '$lib/data/ground-codec';
import type { MapGround } from '../ground/map-ground';
import type { StagedBuild } from './city';

/** The part of a frame drapes may take, all those that share it together. */
const SLICE_MS = 6;

export interface Shown<S, T> {
  src: S;
  grid: GroundGrid | null;
  /** Null on a flat map: the set is drawn as it came. */
  value: T | null;
}

export interface Frames {
  raf(fn: () => void): number;
  caf(id: number): void;
  now(): number;
}
const browser: Frames = {
  raf: (fn) => requestAnimationFrame(fn),
  caf: (id) => cancelAnimationFrame(id),
  now: () => performance.now()
};

/** One part of a frame for several `Draping`s: those at work split it evenly. */
export class FrameShare {
  atWork = 0;
  get ms(): number {
    return SLICE_MS / this.atWork;
  }
}

/**
 * One set draped on the ground at a time. The last whole one stays until the next is whole. A newer
 * set on the same grid waits for the one under way, so sets that come faster than a drape still
 * show; only the newest waits. A new grid, a flat map or no set drops both at once. Nothing is
 * shown while the ground is on its way.
 */
export class Draping<S extends object, T> {
  shown: Shown<S, T> | null = null;
  #begin: (src: S, g: GroundGrid) => StagedBuild<T>;
  #onshown: () => void;
  #share: FrameShare;
  #frames: Frames;
  #next: { src: S; grid: GroundGrid; build: StagedBuild<T> } | null = null;
  /** Starts when `#next` is done, on its grid. */
  #waiting: S | null = null;
  #frame = 0;

  /** `onshown` runs when a drape is whole, not when `want` itself changes `shown`. */
  constructor(
    begin: (src: S, g: GroundGrid) => StagedBuild<T>,
    onshown: () => void,
    share = new FrameShare(),
    frames: Frames = browser
  ) {
    this.#begin = begin;
    this.#onshown = onshown;
    this.#share = share;
    this.#frames = frames;
  }

  want(src: S | null, ground: MapGround | null): void {
    const grid = ground?.grid ?? null;
    if (src === null || ground?.state === 'loading') {
      this.stop();
      return;
    }
    if (this.shown?.src === src && this.shown.grid === grid) {
      this.#drop();
      return;
    }
    if (!grid) {
      this.#drop();
      this.shown = { src, grid, value: null };
      return;
    }
    if (this.#next?.grid === grid) {
      this.#waiting = this.#next.src === src ? null : src;
      return;
    }
    this.#drop();
    this.#start(src, grid);
  }

  /** Shows nothing and drops what is under way. */
  stop(): void {
    this.#drop();
    this.shown = null;
  }

  #start(src: S, grid: GroundGrid): void {
    this.#next = { src, grid, build: this.#begin(src, grid) };
    this.#share.atWork++;
    this.#frame = this.#frames.raf(this.#step);
  }

  #drop(): void {
    this.#waiting = null;
    if (!this.#next) return;
    this.#frames.caf(this.#frame);
    this.#next = null;
    this.#share.atWork--;
  }

  /** `#next` is over, whole or not: the set that waits starts. */
  #goOn(): void {
    const { grid } = this.#next!;
    const src = this.#waiting;
    this.#drop();
    if (src) this.#start(src, grid);
  }

  #step = (): void => {
    if (!this.#next) return;
    const { src, grid, build } = this.#next;
    const { now } = this.#frames;
    const end = now() + this.#share.ms;
    try {
      // a unit at a time: a budget of its own would hold back after one slow unit
      while (!build.step(0, now)) {
        if (now() < end) continue;
        this.#frame = this.#frames.raf(this.#step);
        return;
      }
      this.shown = { src, grid, value: build.result() };
    } catch (e) {
      this.#goOn();
      throw e;
    }
    this.#goOn();
    this.#onshown();
  };
}
