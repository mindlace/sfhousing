import { describe, expect, it, vi } from 'vitest';
import { createMapGround } from '$lib/map/ground/map-ground';
import { hillGrid } from '$lib/map/test/hill-grid';
import { watchMapView, type MapView, type ViewMap } from './map-view';

/** A map with no more than its view: `at` moves it, `fire` says so. */
function fakeMap(zoom: number) {
  const listeners = new Set<[string, () => void]>();
  let west = -122.42;
  const map: ViewMap = {
    getZoom: () => zoom,
    getCenter: () => ({ lng: west + 0.01, lat: 37.76 }),
    getBounds: () => ({
      getWest: () => west,
      getSouth: () => 37.75,
      getEast: () => west + 0.02,
      getNorth: () => 37.77
    }),
    on: (type, fn) => void listeners.add([type, fn]),
    off: (type, fn) => {
      for (const l of listeners) if (l[0] === type && l[1] === fn) listeners.delete(l);
    }
  };
  return {
    map,
    listeners,
    at(z: number, w = west) {
      [zoom, west] = [z, w];
    },
    fire(type: string) {
      for (const [t, fn] of [...listeners]) if (t === type) fn();
    }
  };
}

describe('watchMapView', () => {
  const lifted = () => {
    const ground = createMapGround({ terrain: 't', ground: 'g' });
    ground.arrive(hillGrid(() => 10, { spanM: 50 }));
    return ground;
  };

  it('reads a flat map’s view now and as each move ends', () => {
    for (const ground of [null, createMapGround(null)]) {
      const { map, at, fire } = fakeMap(15);
      const seen: MapView[] = [];
      watchMapView(map, ground, (v) => seen.push(v));
      at(14.5, -122.43);
      fire('moveend');
      expect(seen.map((v) => v.zoom)).toEqual([15, 14.5]);
      expect(seen[1].bbox).toEqual([-122.43, 37.75, -122.43 + 0.02, 37.77]);
      expect(seen[1].centre).toEqual([-122.43 + 0.01, 37.76]);
    }
  });

  it('reads the zoom held through a drag, once the frame that works it out is drawn', () => {
    const ground = lifted();
    const { map, at, fire } = fakeMap(14.6);
    const seen: MapView[] = [];
    watchMapView(map, ground, (v) => seen.push(v));
    // the drag lets go: the zoom is worked out again, and the shift is still the last frame's
    at(14.48, -122.43);
    fire('moveend');
    expect(seen).toHaveLength(1);
    ground.view.gateShift = 14.6 - 14.48;
    fire('render');
    expect(seen).toHaveLength(2);
    expect(seen[1].zoom).toBeCloseTo(14.6, 5);
    expect(seen[1].bbox[0]).toBe(-122.43);
    fire('render');
    expect(seen).toHaveLength(2);
  });

  it('never puts a zoom held at a gate under it', () => {
    const ground = lifted();
    const { map, at, fire } = fakeMap(14.5);
    const seen: MapView[] = [];
    watchMapView(map, ground, (v) => seen.push(v));
    for (let z = 14.26; z < 14.74; z += 0.0137) {
      at(z);
      ground.view.gateShift = 14.5 - z;
      fire('moveend');
      fire('render');
      expect(seen.at(-1)!.zoom).toBeGreaterThanOrEqual(14.5);
    }
  });

  it('stops: no more views, nothing left on the map', () => {
    const { map, listeners, fire } = fakeMap(15);
    const onview = vi.fn();
    const stop = watchMapView(map, lifted(), onview);
    fire('moveend');
    stop();
    fire('render');
    fire('moveend');
    expect(onview).toHaveBeenCalledTimes(1);
    expect(listeners.size).toBe(0);
  });
});
