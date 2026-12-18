// src/lib/map/mesh/lot-control.ts
import type { ParcelId } from '$lib/data/parcel';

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
}

export type ModelId = string & { readonly __model: unique symbol };

/** A mesh in local metres: x east, y north, z up, origin on the ground at the anchor. */
export interface ModelMesh {
  positions: Float32Array; // xyz per vertex
  normals: Float32Array; // xyz per vertex, unit length
  indices: Uint16Array | Uint32Array;
}

export interface ModelPlacement {
  anchor?: [lng: number, lat: number]; // default: the lot's label point, else its tile bbox centre
  bearingDeg?: number; // default 0 (model +y is north)
  scale?: number; // default 1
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
