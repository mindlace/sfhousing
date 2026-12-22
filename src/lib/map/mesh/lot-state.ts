import type { ComposedLotState, LotLayerState, LotTint, LotView, ModelId } from './lot-control';
import type { LotRegistry } from './registry';
import { STATE_W } from './types';

export type Owner = 'city' | 'sim';

export interface CityLotState extends LotLayerState {
  model?: ModelId;
  modelHidden?: boolean;
}

/** Texel R: the base view (the shader masks R with 3). */
export const TEXEL_VIEW: Record<LotView, number> = { standing: 0, cleared: 1, hidden: 2 };
/** Texel R's high bit: the sim layer set the view, so the lot's days do not clear it. */
export const TEXEL_SIM_VIEW = 128;
/** Texel B: the palette entry; 0 is no tint. */
export const TINT_INDEX: Record<LotTint, number> = { highlight: 1 };
/** Texel G with no clip. */
export const CLIP_NONE = 255;

/** Texel G: null → 255; else the clip in 2 m steps, clamped 0..254. */
export function clipByte(clipM: number | null): number {
  if (clipM === null) return CLIP_NONE;
  return Math.min(254, Math.max(0, Math.round(clipM / 2)));
}

/** The spec's composition: the simulation's view wins and hides the city model. */
export function composeLot(
  city: Readonly<CityLotState> | undefined,
  sim: Readonly<LotLayerState> | undefined
): ComposedLotState {
  return {
    view: sim?.view ?? city?.view ?? 'standing',
    tint: sim?.tint !== undefined ? sim.tint : (city?.tint ?? null),
    clipM: sim?.clipM !== undefined ? sim.clipM : (city?.clipM ?? null),
    model: city?.model ?? null,
    modelHidden: sim?.view !== undefined || city?.modelHidden === true,
    simView: sim?.view !== undefined
  };
}

export function encodeTexel(c: Readonly<ComposedLotState>, out: Uint8Array, offset: number): void {
  out[offset] = TEXEL_VIEW[c.view] | (c.simView ? TEXEL_SIM_VIEW : 0);
  out[offset + 1] = clipByte(c.clipM);
  out[offset + 2] = c.tint ? TINT_INDEX[c.tint] : 0;
  out[offset + 3] = c.modelHidden ? 1 : 0;
}

const EMPTY: Readonly<CityLotState> = Object.freeze({});

function blankTexels(rows: number): Uint8Array {
  const t = new Uint8Array(STATE_W * rows * 4);
  for (let g = 1; g < t.length; g += 4) t[g] = CLIP_NONE;
  return t;
}

/**
 * The two owner layers (sparse maps of set fields per lot) and their composition, one RGBA8
 * texel per registry index. `texels` and `rows` always cover every index the registry holds.
 */
export class LotStateStore {
  readonly #registry: LotRegistry;
  readonly #layers: Record<Owner, Map<string, Readonly<CityLotState>>> = {
    city: new Map(),
    sim: new Map()
  };
  #texels = blankTexels(1);
  #rows = 1;
  #dirtyLo = Infinity;
  #dirtyHi = -1;
  #writes = 0;
  /** Called on every texel write (the layer sets it to repaint the map). */
  onChange: (() => void) | null = null;

  constructor(registry: LotRegistry) {
    this.#registry = registry;
  }

  /** Composed texels, STATE_W × rows × 4; rows double as the registry grows. New texels: G = 255. */
  get texels(): Uint8Array {
    this.#fit();
    return this.#texels;
  }

  get rows(): number {
    this.#fit();
    return this.#rows;
  }

  /** Counts the texel writes: what was read from the texels holds while it stays the same. */
  get writes(): number {
    return this.#writes;
  }

  /** Undefined fields leave the field alone. */
  patch(owner: Owner, key: string, patch: LotLayerState): void {
    const prev = this.#layers[owner].get(key) ?? EMPTY;
    const next: CityLotState = { ...prev };
    if (patch.view !== undefined) next.view = patch.view;
    if (patch.tint !== undefined) next.tint = patch.tint;
    if (patch.clipM !== undefined) next.clipM = patch.clipM;
    this.#put(owner, key, next);
  }

  /** {} when unset. */
  get(owner: Owner, key: string): Readonly<CityLotState> {
    return this.#layers[owner].get(key) ?? EMPTY;
  }

  reset(owner: Owner, key: string): void {
    if (this.#layers[owner].delete(key)) this.#write(key);
  }

  resetAll(owner: Owner, filter?: (s: Readonly<LotLayerState>) => boolean): void {
    const layer = this.#layers[owner];
    for (const [key, state] of layer) {
      if (filter && !filter(state)) continue;
      layer.delete(key);
      this.#write(key);
    }
  }

  /** A model hides the city's box (city view 'hidden'); null deletes the model and the city view. */
  setCityModel(key: string, model: ModelId | null): void {
    const next: CityLotState = { ...this.get('city', key) };
    if (model === null) {
      delete next.model;
      delete next.view;
    } else {
      next.model = model;
      next.view = 'hidden';
    }
    this.#put('city', key, next);
  }

  setCityModelHidden(key: string, hidden: boolean): void {
    const next: CityLotState = { ...this.get('city', key) };
    if (hidden) next.modelHidden = true;
    else delete next.modelHidden;
    this.#put('city', key, next);
  }

  composed(key: string): Readonly<ComposedLotState> {
    return composeLot(this.#layers.city.get(key), this.#layers.sim.get(key));
  }

  /** The dirty row range since the last call, inclusive, or null. */
  takeDirtyRows(): [number, number] | null {
    this.#fit();
    if (this.#dirtyHi < 0) return null;
    const range: [number, number] = [this.#dirtyLo, this.#dirtyHi];
    this.#dirtyLo = Infinity;
    this.#dirtyHi = -1;
    return range;
  }

  /** Marks every row dirty (context restore). */
  markAllDirty(): void {
    this.#fit();
    this.#dirty(0, this.#rows - 1);
  }

  /** Stores the owner's state (deleting a lot with no set fields) and rewrites its texel. */
  #put(owner: Owner, key: string, next: CityLotState): void {
    const layer = this.#layers[owner];
    if (Object.keys(next).length === 0) {
      if (!layer.delete(key)) return;
    } else {
      layer.set(key, next);
    }
    this.#write(key);
  }

  #write(key: string): void {
    const index = this.#registry.indexOf(key);
    this.#fit();
    encodeTexel(this.composed(key), this.#texels, index * 4);
    const row = Math.floor(index / STATE_W);
    this.#dirty(row, row);
    this.#writes++;
    this.onChange?.();
  }

  #dirty(lo: number, hi: number): void {
    if (lo < this.#dirtyLo) this.#dirtyLo = lo;
    if (hi > this.#dirtyHi) this.#dirtyHi = hi;
  }

  /** Doubles rows until every registered index has a texel; the new rows are dirty. */
  #fit(): void {
    const need = Math.ceil(this.#registry.size / STATE_W);
    if (need <= this.#rows) return;
    let rows = this.#rows;
    while (rows < need) rows *= 2;
    const grown = blankTexels(rows);
    grown.set(this.#texels);
    this.#dirty(this.#rows, rows - 1);
    this.#texels = grown;
    this.#rows = rows;
  }
}
