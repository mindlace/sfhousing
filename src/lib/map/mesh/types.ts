import type { ParcelId } from '$lib/data/parcel';

/** Bytes per tile vertex: int16 x, y; uint16 z (dm); uint16 lot; int8×3 normal; uint8 gradient. */
export const STRIDE = 12;
/** Texels per row: the state texture and the lot lookup textures. */
export const STATE_W = 2048;
export const MAPLIBRE_EXTENT = 8192;
/** The height a building feature with none draws at, as fill-extrusion did. */
export const DEFAULT_HEIGHT_M = 6;
/** The most lots a mesh part holds: its vertices address them by a uint16 part-local index. */
export const MAX_LOTS_PER_PART = 65_535;

export interface TileRef {
  z: number;
  x: number;
  y: number;
}

export interface TileLot {
  /** parcelId, or `~${z}/${x}/${y}/${featureIndex}` for a feature with none. */
  key: string;
  parcelId: ParcelId | null;
  /** Mean of the lot's feature bbox centres, tile extent units. */
  cx: number;
  cy: number;
  /** Tallest box. */
  heightM: number;
  hs: number | null;
  /** One per feature, tile order. */
  boxes: [heightM: number, baseM: number][];
}

export interface MeshPart {
  /** STRIDE bytes per vertex. */
  vertices: ArrayBuffer;
  /** Uint16Array iff vertex count < 65,536. */
  indices: Uint16Array | Uint32Array;
  /** Part-local lot index = position. */
  lots: TileLot[];
}

export interface TileMeshData extends TileRef {
  extent: number;
  parts: MeshPart[];
  triangles: number;
}

export interface MeshFeature {
  key: string;
  parcelId: ParcelId | null;
  heightM: number;
  baseM: number;
  hs: number | null;
  /** classifyRings output: polygons, each an outer ring then its holes. */
  polygons: { x: number; y: number }[][][];
  bbox: [number, number, number, number];
}

export type ToWorker =
  | { type: 'init'; url: string }
  | ({ type: 'tile' } & TileRef)
  | ({ type: 'cancel' } & TileRef)
  | { type: 'retry' };

export type FromWorker =
  | ({ type: 'tile'; mesh: TileMeshData | null } & TileRef)
  | ({ type: 'error'; message: string } & TileRef);
