// The page's ground: whether the map is lifted, and the grid once it is in.
import type { GroundGrid } from '$lib/data/ground-codec';
import type { Manifest } from '$lib/data/manifest';
import type { PixelGround } from './pixel';

export interface GroundFiles {
  terrain: string;
  ground: string;
}

/** Both files or null: one without the other is a flat map. */
export function groundFiles(m: Manifest): GroundFiles | null {
  return m.terrain && m.ground ? { terrain: m.terrain, ground: m.ground } : null;
}

/** Written once a frame by the mesh layer's prerender, read by every layer that draws after it. */
export interface GroundView {
  /** The share of its eye distance a thing on the ground is drawn nearer; 0 on a flat map. */
  nearerShare: number;
  /**
   * The steady zoom less the map's own: added to the map's zoom, it gives the zoom switches read. A
   * zoom worked out at a point's own distance from the camera is steady without it.
   */
  gateShift: number;
  /** During the page's pick, the ground under the pixel; no other time, and none on a flat map. */
  pressed?: PixelGround;
}

/** A flat map's: nothing is drawn nearer, no zoom is held. */
export const FLAT_VIEW: Readonly<GroundView> = { nearerShare: 0, gateShift: 0 };

/** Added to a held zoom, so rounding never puts one held at a gate just under it. */
const HELD_ZOOM_SLACK = 1e-6;

/** The zoom a switch reads: the map's, held through a drag by `gateShift`. */
export function heldZoom(zoom: number, gateShift: number): number {
  return gateShift === 0 ? zoom : zoom + gateShift + HELD_ZOOM_SLACK;
}

/** The shift for what is drawn outside the frame: 0 as soon as the map is flat. */
export const gateShiftOf = (ground: MapGround | null | undefined): number =>
  !ground || ground.state === 'flat' ? 0 : ground.view.gateShift;

export interface MapGround {
  readonly state: 'flat' | 'loading' | 'ready';
  /** Non-null only when 'ready'. */
  readonly grid: GroundGrid | null;
  readonly view: GroundView;
  /** Calls `fn` on each state change; returns the unsubscribe. */
  subscribe(fn: () => void): () => void;
}

export interface MapGroundOwner extends MapGround {
  /** 'loading' → 'ready'; ignored once ready or flat. */
  arrive(g: GroundGrid): void;
  /** A grid that comes is kept back until `release`: there is no terrain under it yet. */
  hold(): void;
  release(): void;
  /** → 'flat' for good; warns once. */
  fail(message: string): void;
  /** The map is gone: the state stays as it is, and later calls do nothing. */
  close(): void;
}

class Ground implements MapGroundOwner {
  state: MapGround['state'];
  grid: GroundGrid | null = null;
  readonly view: GroundView = { nearerShare: 0, gateShift: 0 };
  #listeners = new Set<() => void>();
  #closed = false;
  #held = false;
  #kept: GroundGrid | null = null;

  constructor(files: GroundFiles | null) {
    this.state = files ? 'loading' : 'flat';
  }

  subscribe(fn: () => void): () => void {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  }

  arrive(g: GroundGrid): void {
    if (this.state !== 'loading' || this.#closed) return;
    if (this.#held) this.#kept ??= g;
    else this.#become('ready', g);
  }

  hold(): void {
    this.#held = true;
  }

  release(): void {
    this.#held = false;
    const kept = this.#kept;
    this.#kept = null;
    if (kept) this.arrive(kept);
  }

  fail(message: string): void {
    if (this.state === 'flat' || this.#closed) return;
    console.warn(`map ground: ${message}; the map is flat`);
    this.#kept = null;
    this.#become('flat', null);
  }

  close(): void {
    this.#closed = true;
    this.#kept = null;
    this.#listeners.clear();
  }

  #become(state: MapGround['state'], grid: GroundGrid | null): void {
    this.state = state;
    this.grid = grid;
    for (const fn of [...this.#listeners]) fn();
  }
}

export function createMapGround(files: GroundFiles | null): MapGroundOwner {
  return new Ground(files);
}
