// How much of what the view wants is not there, frame by frame: the pop of buildings while the map
// moves (docs/dev/map-perf.md, "Tiles ahead cases"). The bench reads it through the debug hook.
import type { MissingTiles } from '../layer';

export interface MissingReport {
  frames: number;
  /** The share of the wanted tiles not loaded, a frame: the mean and the worst, 0 to 1. */
  meanShare: number;
  worstShare: number;
  /** The same of those with nothing drawn in their place. */
  meanBareShare: number;
  worstBareShare: number;
  /** Tiles that were missing at some time, each time counted. */
  missed: number;
  /** Of `missed`, those whose tile turned out to have no buildings: nothing popped in. */
  missedEmpty: number;
  /** The longest one tile was wanted and missing without a break, ms. */
  longestMs: number;
}

export class MissingTally {
  #frames = 0;
  #sum = 0;
  #worst = 0;
  #bareSum = 0;
  #bareWorst = 0;
  readonly #missed = new Map<string, number>();
  #longestMs = 0;
  /** Since when each tile missing in the last frame has been. */
  #since = new Map<string, number>();

  /** Takes what one frame drew without. */
  frame({ wanted, missing }: MissingTiles, nowMs: number): void {
    this.#frames++;
    const share = wanted === 0 ? 0 : missing.length / wanted;
    const bare = wanted === 0 ? 0 : missing.filter((m) => m.bare).length / wanted;
    this.#sum += share;
    this.#bareSum += bare;
    this.#worst = Math.max(this.#worst, share);
    this.#bareWorst = Math.max(this.#bareWorst, bare);
    const now = new Set(missing.map((m) => m.key));
    for (const [key, since] of this.#since) {
      // The frame that shows it, or no longer wants it, ends the wait.
      this.#longestMs = Math.max(this.#longestMs, nowMs - since);
      if (!now.has(key)) this.#since.delete(key);
    }
    for (const key of now) {
      if (this.#since.has(key)) continue;
      this.#since.set(key, nowMs);
      this.#missed.set(key, (this.#missed.get(key) ?? 0) + 1);
    }
  }

  /** `isEmpty` says of a tile, by its key, that it is loaded now and holds no buildings. */
  report(isEmpty: (key: string) => boolean = () => false): MissingReport {
    const times = [...this.#missed];
    const count = (of: [string, number][]) => of.reduce((n, [, missed]) => n + missed, 0);
    const mean = (sum: number) => (this.#frames === 0 ? 0 : sum / this.#frames);
    return {
      frames: this.#frames,
      meanShare: mean(this.#sum),
      worstShare: this.#worst,
      meanBareShare: mean(this.#bareSum),
      worstBareShare: this.#bareWorst,
      missed: count(times),
      missedEmpty: count(times.filter(([key]) => isEmpty(key))),
      longestMs: this.#longestMs
    };
  }
}
