import type { Map as MapLibreMap, MapSourceDataEvent } from 'maplibre-gl';

/**
 * After a paint change: MapLibre keeps a picture of the map for each piece of ground, and drops it
 * when a tile under it has loaded again (a colour read from the features needs that). It misses the
 * tiles stretched past their own zoom, so the ground there would keep the old colours. Until the
 * map is idle, each of those drops the pictures here.
 */
export function repaintGround(map: MapLibreMap): void {
  const drop = ({ tile }: MapSourceDataEvent) => {
    if (tile && tile.tileID.overscaledZ > tile.tileID.canonical.z)
      map.terrain?.tileManager.releaseAllRTT();
  };
  map.on('sourcedata', drop);
  map.once('idle', () => map.off('sourcedata', drop));
}
