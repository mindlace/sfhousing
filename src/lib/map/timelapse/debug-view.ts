// The camera the controller's debug snapshot counts against: deck's projection of the map's, raised
// to the ground at the view's centre as @deck.gl/maplibre raises it for the layers it draws.
import type { WebMercatorViewport } from '@deck.gl/core';
import type { Map as MapLibreMap } from 'maplibre-gl';
import type { DebugView } from '../timeline-controller';

/** What is read of the map. */
export type CameraMap = {
  getCanvas(): Pick<HTMLCanvasElement, 'clientWidth' | 'clientHeight'>;
  getCenter(): { lng: number; lat: number };
} & Pick<MapLibreMap, 'getZoom' | 'getPitch' | 'getBearing' | 'getCenterElevation'>;

export function debugViewOf(map: CameraMap, Viewport: typeof WebMercatorViewport): DebugView {
  const { clientWidth: width, clientHeight: height } = map.getCanvas();
  const { lng: longitude, lat: latitude } = map.getCenter();
  const zoom = map.getZoom();
  const centreM = map.getCenterElevation();
  const viewport = new Viewport({
    width,
    height,
    longitude,
    latitude,
    zoom,
    pitch: map.getPitch(),
    bearing: map.getBearing(),
    position: [0, 0, centreM]
  });
  const m = viewport.viewProjectionMatrix;
  return {
    zoom,
    centre: [longitude, latitude],
    centreM,
    clip: (lng, lat, alt = 0) => {
      const [x, y, z] = viewport.projectPosition([lng, lat, alt]);
      // Column-major: clip = M · [x, y, z, 1].
      return [
        m[0] * x + m[4] * y + m[8] * z + m[12],
        m[1] * x + m[5] * y + m[9] * z + m[13],
        m[3] * x + m[7] * y + m[11] * z + m[15]
      ];
    }
  };
}
