// The zoom the map's switches read, so none of them flickers while a drag crosses a hill.

/** The most a drag's drift is held; past it the zoom has really changed. */
export const ZOOM_DRIFT_MAX = 0.25;

/**
 * The zoom that switches read: the map's own, less the drift a hill puts into a drag. MapLibre
 * holds the centre's height through a drag and works the zoom out again when it lets go, with the
 * camera where it is.
 */
export class SteadyZoom {
  #value: number;

  constructor(zoom: number) {
    this.#value = zoom;
  }

  get value(): number {
    return this.#value;
  }

  /** Once a frame. Follows while `zooming`, or when off by ZOOM_DRIFT_MAX; else holds. */
  note(zoom: number, zooming: boolean): number {
    if (zooming || Math.abs(zoom - this.#value) >= ZOOM_DRIFT_MAX) this.#value = zoom;
    return this.#value;
  }

  /** A finished zoom gesture or jump: takes the zoom as it is. */
  take(zoom: number): void {
    this.#value = zoom;
  }
}
