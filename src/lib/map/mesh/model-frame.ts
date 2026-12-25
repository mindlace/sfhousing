// The frame models and bridge decks are drawn in. Apart from models.ts, whose map ground a browser
// spec replaces: a module so replaced cannot be loaded in the mesh worker, which makes the decks.
import { EARTH_CIRCUMFERENCE_M } from '$lib/data/mesh-grid';
import { MAPLIBRE_EXTENT, type TileRef } from './types';

/** Models are drawn in this z15 tile's frame (the spike's reference tile, central SF). */
export const MODEL_REF_TILE: TileRef = { z: 15, x: 5240, y: 12666 };

const REF_WORLD_UNITS = MAPLIBRE_EXTENT * 2 ** MODEL_REF_TILE.z;

/** Ref-tile units per metre at a latitude (Web Mercator). */
export function unitsPerMetre(lat: number): number {
  return REF_WORLD_UNITS / (EARTH_CIRCUMFERENCE_M * Math.cos((lat * Math.PI) / 180));
}

/** A place in ref-tile units: u east, v south. */
export function refPlace(lng: number, lat: number): [u: number, v: number] {
  const merc = (1 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / Math.PI) / 2;
  return [
    ((lng + 180) / 360) * REF_WORLD_UNITS - MODEL_REF_TILE.x * MAPLIBRE_EXTENT,
    merc * REF_WORLD_UNITS - MODEL_REF_TILE.y * MAPLIBRE_EXTENT
  ];
}
