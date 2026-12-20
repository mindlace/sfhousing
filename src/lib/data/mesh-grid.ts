/**
 * The z15 integer grid the mesh tiles and the solids artifact share. Kept apart from the tile codec
 * so a codec change does not mark the building-solids artifact stale. Relative imports only; the
 * pipeline runs this under tsx.
 */

/** Tile extent at z15; z14 holds twice that. */
export const GRID_EXTENT = 8192;
/** The grid is the world in 2 ** 28 units a side: one z15 tile is GRID_EXTENT units. */
export const GRID_SIZE = 2 ** 28;
/** The height a building feature with none draws at, as fill-extrusion did. */
export const DEFAULT_HEIGHT_M = 6;
/** The Earth's circumference at the equator on the Web Mercator sphere, in metres. */
export const EARTH_CIRCUMFERENCE_M = 40_075_016.686;

/** Spherical Mercator on the grid: floats, x east from -180, y south from the top. */
export function lngLatToGrid(lng: number, lat: number): [number, number] {
  const sin = Math.sin((lat * Math.PI) / 180);
  const gx = ((lng + 180) / 360) * GRID_SIZE;
  // The top edge lands a rounding error above zero at the Mercator limit; hold it at 0.
  const gy = Math.max(0, (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * GRID_SIZE);
  return [gx, gy];
}

export function gridTileOf(gx: number, gy: number, z: number): [number, number] {
  const size = 2 ** (28 - z);
  return [Math.floor(gx / size), Math.floor(gy / size)];
}

/**
 * The ground metres one tile unit spans at the latitude of tile row `y`'s centre at zoom `z`:
 * circumference × cos(latitude) ÷ 2^z ÷ extent.
 */
export function tileUnitMetres(z: number, y: number, extent: number): number {
  const n = 2 ** z;
  const latitude = Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / n)));
  return (EARTH_CIRCUMFERENCE_M * Math.cos(latitude)) / n / extent;
}
