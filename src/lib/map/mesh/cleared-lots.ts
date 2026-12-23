// Whether any lot of a tile part is drawn as a pad (a cleared lot) on a day, read from the same
// texels as the shader (shaders.ts, `cleared`). Read again only after a lot state write or a lot
// day commit; a day passing is a look at a few spans.
import { mergeSpans, type LotDays } from './lot-days';
import { TEXEL_SIM_VIEW, TEXEL_VIEW, type LotStateStore } from './lot-state';

/** The view in a state texel's R, as the shader masks it. */
const VIEW_BITS = 3;

export class ClearedLots {
  readonly #lots: Uint32Array;
  #writes = -1;
  #commits = -1;
  /** A lot is cleared whatever the day. */
  #always = false;
  /** The days a lot is cleared by its own windows, all the lots' merged. */
  #spans: [from: number, until: number][] = [];

  /** `lots`: the part's lots by registry index. */
  constructor(lots: Uint32Array) {
    this.#lots = lots;
  }

  any(day: number, store: LotStateStore, days: LotDays): boolean {
    if (store.writes !== this.#writes || days.commits !== this.#commits) this.#read(store, days);
    if (this.#always) return true;
    // the shader's day is a 32-bit float
    const at = Math.fround(day);
    return this.#spans.some(([from, until]) => from <= at && at < until);
  }

  #read(store: LotStateStore, days: LotDays): void {
    this.#writes = store.writes;
    this.#commits = days.commits;
    this.#spans = [];
    const state = store.texels;
    this.#always = this.#lots.some((g) => (state[4 * g] & VIEW_BITS) === TEXEL_VIEW.cleared);
    if (this.#always) return;
    const windowsOf = days.texels;
    const windows = days.windowTexels;
    for (const g of this.#lots) {
      if (state[4 * g] & TEXEL_SIM_VIEW) continue;
      const [offset, count] = [windowsOf[2 * g], windowsOf[2 * g + 1]];
      for (let k = offset; k < offset + count; k++)
        this.#spans.push([windows[2 * k], windows[2 * k + 1]]);
    }
    if (this.#spans.length > 1) this.#spans = mergeSpans(this.#spans);
  }
}
