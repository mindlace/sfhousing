// src/lib/map/mesh/lot-control.ts
import type { ParcelId } from '$lib/data/parcel';
import { createMapGround, type MapGround } from '../ground/map-ground';
import { LotDays } from './lot-days';
import { LotStateStore, type Owner } from './lot-state';
import { ModelRegistry } from './models';
import { ProjectRowStore } from './project-rows';
import { LotRegistry } from './registry';
import { SimBuildings } from './sim-buildings';

export type LotView = 'standing' | 'cleared' | 'hidden';
export type LotTint = 'highlight'; // grows as palette entries are claimed

/** The fields one owner may set. Unset (undefined) means "this owner has no say". */
export interface LotLayerState {
  view?: LotView;
  tint?: LotTint | null;
  clipM?: number | null; // rounded to 2 m
}

/** What the texel holds after composition. */
export interface ComposedLotState {
  view: LotView; // sim view ?? city view ?? 'standing'
  tint: LotTint | null;
  clipM: number | null;
  model: ModelId | null; // the city layer's model
  modelHidden: boolean; // true when the sim layer has a view, or the city layer hid it
  simView: boolean; // the sim layer set the view: lot days do not apply (texel R's TEXEL_SIM_VIEW)
}

export type ModelId = string & { readonly __model: unique symbol };

/** What lets a mesh's thin parts be drawn wider than they are. */
export interface ThinParts {
  /** Four a vertex: its offset from the part's axis, and the part's half width; 0 for no thin part. */
  axis: Float32Array;
  /** One a vertex: the least width on the screen, device pixels. */
  leastPx: Float32Array;
  /** Indices from here on are the parts that also grow fainter. */
  faintFrom: number;
  /** Of those, from here on the ropes: drawn over the others. The length of `indices` for none. */
  ropesFrom: number;
}

/** A mesh in local metres: x east, y north, z up, origin on the ground at the anchor. */
export interface ModelMesh {
  positions: Float32Array; // xyz per vertex
  normals: Float32Array; // xyz per vertex, unit length
  indices: Uint16Array | Uint32Array;
  thin?: ThinParts;
}

export interface ModelPlacement {
  anchor?: [lng: number, lat: number]; // default: the lot's label point, else its tile bbox centre
  bearingDeg?: number; // default 0 (model +y is north)
  scale?: number; // default 1
  whenSeen?: boolean; // place only once a tile has carried the lot, even with an anchor
}

/** One owner's handle. Writes touch only this owner's layer. */
export interface LotLayer {
  set(id: ParcelId, patch: LotLayerState): void;
  setMany(ids: Iterable<ParcelId>, patch: LotLayerState): void;
  get(id: ParcelId): Readonly<LotLayerState>;
  reset(id: ParcelId): void;
  /** Clears this owner's say on every lot whose layer state matches (or every lot). */
  resetAll(filter?: (s: Readonly<LotLayerState>) => boolean): void;
}

/** The city layer also owns models: what stands today, landmark or project. */
export interface CityLotLayer extends LotLayer {
  /** Draws `model` on the lot in place of its mesh box (city view becomes 'hidden'). */
  assignModel(id: ParcelId, model: ModelId, placement?: ModelPlacement): void;
  /** Removes the model; the city view returns to unset (the box stands). */
  removeModel(id: ParcelId): void;
  setModelHidden(id: ParcelId, hidden: boolean): void;
  modelOf(id: ParcelId): ModelId | null;
}

export interface LotControl {
  readonly city: CityLotLayer;
  readonly sim: LotLayer;
  /** The composed state the texel holds. */
  composed(id: ParcelId): Readonly<ComposedLotState>;
  registerModel(mesh: ModelMesh): ModelId;
  unregisterModel(model: ModelId): void; // also removes it from every lot
}

export { readGlb } from './glb';

export interface LotRuntime {
  readonly control: LotControl;
  readonly registry: LotRegistry;
  readonly store: LotStateStore;
  readonly models: ModelRegistry;
  /** The simulated projects' rows (stage dates), session-scoped like the registry. */
  readonly rows: ProjectRowStore;
  /** Per-lot hidden-day windows, indexed by the registry. */
  readonly lotDays: LotDays;
  /** The only writer of sim meshes and project rows. */
  readonly simBuildings: SimBuildings;
  /** The layer reports a lot's centre the first time a tile carries it; placements waiting on it (city and sim models) are placed. */
  noteCentre(key: string, lngLat: [number, number]): void;
  /** A lot's first-seen centre, or null. */
  centreOf(key: string): [number, number] | null;
}

/**
 * One map's lot state: the registry, the two owner layers and their texels, and the models with
 * their instances. A model's instance is placed at `placement.anchor`, else the lot's first-seen
 * tile centre; with neither, or with `whenSeen` and no tile yet, it waits for `noteCentre`.
 * `opts.now` is the sim's clock in ms (default `performance.now`); `opts.ground` is the map's
 * ground, which models and simulated buildings stand on (default flat).
 */
export function createLotRuntime(
  opts: { now?: () => number; ground?: MapGround } = {}
): LotRuntime {
  const registry = new LotRegistry();
  const store = new LotStateStore(registry);
  const ground = opts.ground ?? createMapGround(null);
  const models = new ModelRegistry(ground);
  const rows = new ProjectRowStore();
  const lotDays = new LotDays(registry);
  const centres = new Map<string, [number, number]>();
  const simBuildings = new SimBuildings({
    registry,
    rows,
    lotDays,
    models,
    ground,
    centreOf: (key) => centres.get(key) ?? null,
    now: opts.now ?? (() => performance.now())
  });
  /** Assignments waiting for their lot's centre. */
  const pending = new Map<string, { model: ModelId; placement: ModelPlacement }>();
  /** Lots the city layer has a model on, placed or waiting. */
  const modelLots = new Set<string>();

  function place(key: string, model: ModelId, placement: ModelPlacement): void {
    const centre = centres.get(key);
    const anchor = placement.anchor ?? centre;
    if (anchor && (centre || !placement.whenSeen)) {
      pending.delete(key);
      models.place(model, key, anchor, placement, registry.indexOf(key));
    } else {
      models.drop(key);
      pending.set(key, { model, placement });
    }
  }

  /** Forgets the lot's instance or waiting placement (its city state is already gone or going). */
  function forget(key: string): void {
    models.drop(key);
    pending.delete(key);
    modelLots.delete(key);
  }

  function clearModel(key: string): void {
    forget(key);
    store.setCityModel(key, null);
    store.setCityModelHidden(key, false);
  }

  /** After a city reset, drops the instances of lots whose city state lost its model. */
  function followCityResets(): void {
    for (const key of modelLots) {
      if (store.get('city', key).model === undefined) forget(key);
    }
  }

  function layer(owner: Owner): LotLayer {
    return {
      set: (id, patch) => store.patch(owner, id, patch),
      setMany: (ids, patch) => {
        for (const id of ids) store.patch(owner, id, patch);
      },
      get: (id) => store.get(owner, id),
      reset: (id) => {
        store.reset(owner, id);
        if (owner === 'city') forget(id);
      },
      resetAll: (filter) => {
        store.resetAll(owner, filter);
        if (owner === 'city') followCityResets();
      }
    };
  }

  const city: CityLotLayer = {
    ...layer('city'),
    assignModel(id, model, placement = {}) {
      if (!models.mesh(model)) throw new Error(`assignModel: ${model} is not registered`);
      store.setCityModel(id, model);
      modelLots.add(id);
      place(id, model, placement);
    },
    removeModel(id) {
      if (store.get('city', id).model === undefined) return;
      clearModel(id);
    },
    setModelHidden: (id, hidden) => store.setCityModelHidden(id, hidden),
    modelOf: (id) => store.get('city', id).model ?? null
  };

  const control: LotControl = {
    city,
    sim: layer('sim'),
    composed: (id) => store.composed(id),
    registerModel: (mesh) => models.register(mesh),
    unregisterModel(model) {
      // Project ('p:') and construction ('c:') instances are SimBuildings', a structure's ('s:')
      // map/structures.ts': they are no lots.
      const keys = models.unregister(model).filter((k) => !/^[pcs]:/.test(k));
      simBuildings.forgetModel(model);
      for (const [key, p] of pending) if (p.model === model) keys.push(key);
      for (const key of keys) clearModel(key);
    }
  };

  return {
    control,
    registry,
    store,
    models,
    rows,
    lotDays,
    simBuildings,
    noteCentre(key, lngLat) {
      if (centres.has(key)) return;
      centres.set(key, lngLat);
      const waiting = pending.get(key);
      if (waiting) place(key, waiting.model, waiting.placement);
      simBuildings.noteCentre(key, lngLat);
    },
    centreOf: (key) => centres.get(key) ?? null
  };
}
