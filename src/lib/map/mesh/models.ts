import type { GroundGrid } from '$lib/data/ground-codec';
import { EARTH_CIRCUMFERENCE_M } from '$lib/data/mesh-grid';
import { createMapGround, type MapGround } from '../ground/map-ground';
import { meshExtent, standOfModel, type Stand } from '../ground/stand';
import type { ModelId, ModelMesh, ModelPlacement } from './lot-control';
import { MAPLIBRE_EXTENT, type TileRef } from './types';

/** Models are drawn in this z15 tile's frame (the spike's reference tile, central SF). */
export const MODEL_REF_TILE: TileRef = { z: 15, x: 5240, y: 12666 };
export const INSTANCE_FLOATS = 6; // u, v, cos(bearing), sin(bearing), xyScale, zScale
export const INSTANCE_BYTES = 36; // 6 × float32 + uint32 lot index + float32 base, foot (metres)
export const MODEL_TRIANGLE_WARN = 50_000;
/**
 * The ground read under models in one frame: a footprint counts one, and one more for each
 * FOOTPRINT_UNIT_M2 of it. Measured: about 9 ms for models of 36 by 30 m, less for small ones.
 */
export const MODEL_GROUND_PER_FRAME = 4000;
const FOOTPRINT_UNIT_M2 = 1000;

/** Where a map with no ground stands everything. */
const FLAT: Stand = { baseM: 0, footM: 0 };

export interface ModelInstance {
  lot: number;
  u: number;
  v: number;
  bearingRad: number;
  xyScale: number;
  zScale: number;
  /** The level it stands at, metres. */
  baseM: number;
  /**
   * How low its walls run, metres; baseM for a model with no foot. They end at this plus the mesh's
   * own bottom, scaled: a foot is lowered by baseM less footM from its own height.
   */
  footM: number;
}

const REF_WORLD_UNITS = MAPLIBRE_EXTENT * 2 ** MODEL_REF_TILE.z;

/** Ref-tile units per metre at a latitude (Web Mercator). */
export function unitsPerMetre(lat: number): number {
  return REF_WORLD_UNITS / (EARTH_CIRCUMFERENCE_M * Math.cos((lat * Math.PI) / 180));
}

function refU(lng: number): number {
  return ((lng + 180) / 360) * REF_WORLD_UNITS - MODEL_REF_TILE.x * MAPLIBRE_EXTENT;
}

function refV(lat: number): number {
  const merc = (1 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / Math.PI) / 2;
  return merc * REF_WORLD_UNITS - MODEL_REF_TILE.y * MAPLIBRE_EXTENT;
}

export function placeInstance(
  anchor: [number, number],
  placement: ModelPlacement,
  lot: number,
  stand: Stand
): ModelInstance {
  const scale = placement.scale ?? 1;
  return {
    lot,
    u: refU(anchor[0]),
    v: refV(anchor[1]),
    bearingRad: ((placement.bearingDeg ?? 0) * Math.PI) / 180,
    xyScale: scale * unitsPerMetre(anchor[1]),
    zScale: scale,
    baseM: stand.baseM,
    footM: stand.footM
  };
}

/** CPU reference of the vertex shader's model transform: model metres (x east, y north) → ref-tile units. */
export function modelToRef(inst: ModelInstance, p: [number, number]): [number, number] {
  const cos = Math.cos(inst.bearingRad);
  const sin = Math.sin(inst.bearingRad);
  // Clockwise by the bearing in the east/north frame; tile-frame v runs south.
  const x = p[0] * cos + p[1] * sin;
  const y = -p[0] * sin + p[1] * cos;
  return [inst.u + x * inst.xyScale, inst.v - y * inst.xyScale];
}

/** One model's packed instances: slot i holds the lot keyAt[i]. */
interface InstanceList {
  data: ArrayBuffer;
  floats: Float32Array;
  uints: Uint32Array;
  count: number;
  slotOf: Map<string, number>;
  keyAt: string[];
}

/** An instance as asked for, its stand still to be read. */
interface Placing {
  model: ModelId;
  anchor: [number, number];
  placement: ModelPlacement;
  lot: number;
  on: ModelUse | undefined;
}

/** A model as it is placed on something. */
export interface ModelUse {
  model: ModelId;
  placement: ModelPlacement;
}

const SLOT_WORDS = INSTANCE_BYTES / 4;
const EMPTY = new ArrayBuffer(0);

function emptyList(): InstanceList {
  const data = new ArrayBuffer(16 * INSTANCE_BYTES);
  return {
    data,
    floats: new Float32Array(data),
    uints: new Uint32Array(data),
    count: 0,
    slotOf: new Map(),
    keyAt: []
  };
}

/**
 * Registered meshes and each one's instances, indexed by lot key: put and drop touch one slot of
 * one model's list (swap-remove), never a scan. `place` stands an instance on the map's ground,
 * read once: one placed before the ground is in, or past a frame's share, is held (and not drawn)
 * until a `placeShare` gets to it.
 */
export class ModelRegistry {
  #next = 1;
  readonly #meshes = new Map<ModelId, ModelMesh>();
  readonly #lists = new Map<ModelId, InstanceList>();
  /** The model each lot's instance is on. */
  readonly #modelOf = new Map<string, ModelId>();
  readonly #dirty = new Set<ModelId>();
  readonly #ground: MapGround;
  /** Instances held, by lot key, in the order they were given. */
  readonly #held = new Map<string, Placing>();
  /** The ground read since the last frame (MODEL_GROUND_PER_FRAME). */
  #read = 0;
  /** Called whenever a model's mesh or instances change (the layer sets it to repaint the map). */
  onChange: (() => void) | null = null;

  constructor(ground: MapGround = createMapGround(null)) {
    this.#ground = ground;
  }

  /** Dev warning above MODEL_TRIANGLE_WARN. */
  register(mesh: ModelMesh): ModelId {
    const model = `model-${this.#next++}` as ModelId;
    const triangles = mesh.indices.length / 3;
    if (import.meta.env.DEV && triangles > MODEL_TRIANGLE_WARN) {
      console.warn(
        `registerModel: ${model} has ${triangles} triangles (above ${MODEL_TRIANGLE_WARN})`
      );
    }
    this.#meshes.set(model, mesh);
    this.#lists.set(model, emptyList());
    this.#markDirty(model);
    return model;
  }

  /**
   * The lot keys it was on, or was to be. The model stays dirty once more so the layer frees its
   * buffers.
   */
  unregister(model: ModelId): string[] {
    const list = this.#lists.get(model);
    if (!list) return [];
    const keys = list.keyAt.slice(0, list.count);
    for (const key of keys) this.#modelOf.delete(key);
    for (const [key, held] of this.#held)
      if (held.model === model) {
        this.#held.delete(key);
        keys.push(key);
      }
    this.#lists.delete(model);
    this.#meshes.delete(model);
    this.#markDirty(model);
    return keys;
  }

  mesh(model: ModelId): ModelMesh | undefined {
    return this.#meshes.get(model);
  }

  models(): Iterable<ModelId> {
    return this.#meshes.keys();
  }

  /**
   * Puts the lot's instance on the ground under its own footprint; given `on`, at the level that
   * model stands at there, its foot under both. Throws on a model that is not registered.
   */
  place(
    model: ModelId,
    key: string,
    anchor: [number, number],
    placement: ModelPlacement,
    lot: number,
    on?: ModelUse
  ): void {
    if (!this.#meshes.has(model)) throw new Error(`place: ${model} is not registered`);
    const placing = { model, anchor, placement, lot, on };
    if (!this.#holds && this.#held.size === 0) return this.#stand(key, placing);
    this.drop(key);
    this.#held.set(key, placing);
    this.onChange?.();
  }

  /** Once a frame: a share of what is held, once the ground is in or has failed. */
  placeShare(): void {
    this.#read = 0;
    for (const [key, placing] of this.#held) {
      if (this.#holds) {
        if (this.#ground.grid) this.onChange?.();
        return;
      }
      this.#held.delete(key);
      this.#stand(key, placing);
    }
  }

  /** Whether an instance placed now must wait: for the ground, or for the next frame. */
  get #holds(): boolean {
    const { state } = this.#ground;
    return state === 'loading' || (state === 'ready' && this.#read >= MODEL_GROUND_PER_FRAME);
  }

  #stand(key: string, { model, anchor, placement, lot, on }: Placing): void {
    const { grid } = this.#ground;
    const stand = grid ? this.#standOn(grid, model, anchor, placement, on) : FLAT;
    this.put(model, key, placeInstance(anchor, placement, lot, stand));
  }

  #standOn(
    grid: GroundGrid,
    model: ModelId,
    anchor: [number, number],
    placement: ModelPlacement,
    on: ModelUse | undefined
  ): Stand {
    const read = (use: ModelUse): Stand => {
      const mesh = this.#meshes.get(use.model)!;
      const { west, south, east, north } = meshExtent(mesh);
      const areaM2 = (east - west) * (north - south) * (use.placement.scale ?? 1) ** 2;
      this.#read += 1 + areaM2 / FOOTPRINT_UNIT_M2;
      return standOfModel(grid, mesh, anchor, use.placement);
    };
    const own = read({ model, placement });
    if (!on || !this.#meshes.has(on.model)) return own;
    const { baseM, footM } = read(on);
    return { baseM, footM: Math.min(footM, own.footM) };
  }

  /** O(1): sets or replaces the lot's instance (swap-remove from any previous model). */
  put(model: ModelId, key: string, inst: ModelInstance): void {
    const list = this.#lists.get(model);
    if (!list) throw new Error(`put: ${model} is not registered`);
    this.#held.delete(key);
    const prev = this.#modelOf.get(key);
    if (prev !== undefined && prev !== model) this.drop(key);
    let slot = list.slotOf.get(key);
    if (slot === undefined) {
      slot = list.count++;
      if (list.count * INSTANCE_BYTES > list.data.byteLength) grow(list);
      list.slotOf.set(key, slot);
      list.keyAt[slot] = key;
      this.#modelOf.set(key, model);
    }
    const w = slot * SLOT_WORDS;
    list.floats[w] = inst.u;
    list.floats[w + 1] = inst.v;
    list.floats[w + 2] = Math.cos(inst.bearingRad);
    list.floats[w + 3] = Math.sin(inst.bearingRad);
    list.floats[w + 4] = inst.xyScale;
    list.floats[w + 5] = inst.zScale;
    list.uints[w + 6] = inst.lot;
    list.floats[w + 7] = inst.baseM;
    list.floats[w + 8] = inst.footM;
    this.#markDirty(model);
  }

  /** O(1): removes the lot's instance, or the one held for it; returns its model. */
  drop(key: string): ModelId | null {
    const held = this.#held.get(key);
    this.#held.delete(key);
    const model = this.#modelOf.get(key);
    if (model === undefined) return held?.model ?? null;
    const list = this.#lists.get(model)!;
    const slot = list.slotOf.get(key)!;
    const last = --list.count;
    if (slot !== last) {
      const moved = list.keyAt[last];
      list.uints.copyWithin(slot * SLOT_WORDS, last * SLOT_WORDS, (last + 1) * SLOT_WORDS);
      list.keyAt[slot] = moved;
      list.slotOf.set(moved, slot);
    }
    list.keyAt.length = last;
    list.slotOf.delete(key);
    this.#modelOf.delete(key);
    this.#markDirty(model);
    return model;
  }

  /** Packed INSTANCE_BYTES each; the first count × INSTANCE_BYTES bytes of `data` are live. */
  instances(model: ModelId): { data: ArrayBuffer; count: number } {
    const list = this.#lists.get(model);
    return list ? { data: list.data, count: list.count } : { data: EMPTY, count: 0 };
  }

  #markDirty(model: ModelId): void {
    this.#dirty.add(model);
    this.onChange?.();
  }

  /** Models whose mesh or instances changed since the last call; an unregistered one has no mesh. */
  takeDirty(): ModelId[] {
    const out = [...this.#dirty];
    this.#dirty.clear();
    return out;
  }
}

function grow(list: InstanceList): void {
  const data = new ArrayBuffer(list.data.byteLength * 2);
  new Uint8Array(data).set(new Uint8Array(list.data));
  list.data = data;
  list.floats = new Float32Array(data);
  list.uints = new Uint32Array(data);
}
