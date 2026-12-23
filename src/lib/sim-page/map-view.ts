// The map's view as the page asks for things by it: read when a move ends.
import { gateShiftOf, heldZoom, type MapGround } from '$lib/map/ground/map-ground';

export interface MapView {
  /** The zoom switches read: held through a drag over a hill. */
  zoom: number;
  bbox: [west: number, south: number, east: number, north: number];
  centre: [lng: number, lat: number];
}

/** What this needs of a MapLibre map. */
export interface ViewMap {
  getCenter(): { lng: number; lat: number };
  getZoom(): number;
  getBounds(): { getWest(): number; getSouth(): number; getEast(): number; getNorth(): number };
  on(ev: 'moveend' | 'render', fn: () => void): void;
  off(ev: 'moveend' | 'render', fn: () => void): void;
}

/**
 * Calls `onview` with the view now and after each move; returns the stop. On a lifted map a drag's
 * zoom is worked out again as it ends, and the shift that holds it is written in the frame drawn
 * next: the view is read once that frame is done.
 */
export function watchMapView(
  map: ViewMap,
  ground: MapGround | null,
  onview: (v: MapView) => void
): () => void {
  const read = () => {
    const b = map.getBounds();
    const { lng, lat } = map.getCenter();
    onview({
      zoom: heldZoom(map.getZoom(), gateShiftOf(ground)),
      bbox: [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()],
      centre: [lng, lat]
    });
  };
  const readDrawn = () => {
    map.off('render', readDrawn);
    read();
  };
  const onMoveEnd = () => {
    if (!ground || ground.state === 'flat') read();
    else map.on('render', readDrawn);
  };
  map.on('moveend', onMoveEnd);
  read();
  return () => {
    map.off('moveend', onMoveEnd);
    map.off('render', readDrawn);
  };
}
