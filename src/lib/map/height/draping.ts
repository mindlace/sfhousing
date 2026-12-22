// Spreads the draping of a set of limits over frames, and holds what is drawn meanwhile.
import type { GroundGrid } from '$lib/data/ground-codec';
import type { MapGround } from '../ground/map-ground';
import type { StagedBuild } from './city';

/** The share of a frame a drape may take. */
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

/**
 * One set draped on the ground at a time. The last whole one stays until the next is whole; a newer
 * set or grid drops the one under way. Nothing is shown while the ground is on its way.
 */
export class Draping<S extends object, T> {
  shown: Shown<S, T> | null = null;
  #begin: (src: S, g: GroundGrid) => StagedBuild<T>;
  #onshown: () => void;
  #frames: Frames;
  #next: { src: S; grid: GroundGrid; build: StagedBuild<T> } | null = null;
  #frame = 0;

  /** `onshown` runs when a drape is whole, not when `want` itself changes `shown`. */
  constructor(
    begin: (src: S, g: GroundGrid) => StagedBuild<T>,
    onshown: () => void,
    frames: Frames = browser
  ) {
    this.#begin = begin;
    this.#onshown = onshown;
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
    if (this.#next?.src === src && this.#next.grid === grid) return;
    this.#drop();
    this.#next = { src, grid, build: this.#begin(src, grid) };
    this.#frame = this.#frames.raf(this.#step);
  }

  /** Shows nothing and drops what is under way. */
  stop(): void {
    this.#drop();
    this.shown = null;
  }

  #drop(): void {
    if (!this.#next) return;
    this.#frames.caf(this.#frame);
    this.#next = null;
  }

  #step = (): void => {
    if (!this.#next) return;
    const { src, grid, build } = this.#next;
    const { now } = this.#frames;
    const end = now() + SLICE_MS;
    // a unit at a time: a budget of its own would hold back after one slow unit
    while (!build.step(0, now)) {
      if (now() < end) continue;
      this.#frame = this.#frames.raf(this.#step);
      return;
    }
    this.#next = null;
    this.shown = { src, grid, value: build.result() };
    this.#onshown();
  };
}
