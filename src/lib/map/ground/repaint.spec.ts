import type { Map as MapLibreMap } from 'maplibre-gl';
import { describe, expect, it, vi } from 'vitest';
import { repaintGround } from './repaint';

type Handler = (e: unknown) => void;

function fakeMap(terrain = true) {
  const on = new Map<string, Set<Handler>>();
  const releaseAllRTT = vi.fn();
  const add = (type: string, fn: Handler) => {
    if (!on.has(type)) on.set(type, new Set());
    on.get(type)!.add(fn);
  };
  const map = {
    terrain: terrain ? { tileManager: { releaseAllRTT } } : null,
    on: add,
    once: add,
    off: (type: string, fn: Handler) => on.get(type)?.delete(fn)
  };
  const fire = (type: string, e: unknown = {}) => [...(on.get(type) ?? [])].forEach((fn) => fn(e));
  const loaded = (z: number, overscaledZ: number) =>
    fire('sourcedata', { tile: { tileID: { canonical: { z }, overscaledZ } } });
  return { map: map as unknown as MapLibreMap, releaseAllRTT, fire, loaded };
}

describe('repaintGround', () => {
  it('draws the ground again when a tile stretched past its zoom comes back', () => {
    const { map, releaseAllRTT, fire, loaded } = fakeMap();
    repaintGround(map);
    loaded(15, 15);
    fire('sourcedata', {});
    expect(releaseAllRTT).not.toHaveBeenCalled();
    loaded(15, 16);
    expect(releaseAllRTT).toHaveBeenCalledTimes(1);
  });

  it('stops at the first idle', () => {
    const { map, releaseAllRTT, fire, loaded } = fakeMap();
    repaintGround(map);
    fire('idle');
    loaded(15, 17);
    expect(releaseAllRTT).not.toHaveBeenCalled();
  });

  it('is nothing on a flat map', () => {
    const { map, loaded } = fakeMap(false);
    repaintGround(map);
    expect(() => loaded(15, 16)).not.toThrow();
  });
});
