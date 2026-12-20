import { describe, expect, it } from 'vitest';
import {
  beyondFog,
  cacheCapBytes,
  MAX_IN_FLIGHT,
  MESH_TILE_OVERHANG,
  MIN_TILE_Z,
  planFrame,
  TileCache,
  tileKey,
  tileZoomToHorizon
} from './tiles';

describe('tile cache', () => {
  it('caps: 256 MB, 96 MB on small or coarse devices', () => {
    expect([
      cacheCapBytes(8, false),
      cacheCapBytes(4, false),
      cacheCapBytes(undefined, true),
      cacheCapBytes(undefined, false)
    ]).toEqual([256 * 2 ** 20, 96 * 2 ** 20, 96 * 2 ** 20, 256 * 2 ** 20]);
  });

  it('evicts least recently used, never a kept key', () => {
    const c = new TileCache<{ id: string; bytes: number }>(10);
    c.set('a', { id: 'a', bytes: 4 });
    c.set('b', { id: 'b', bytes: 4 });
    c.set('c', { id: 'c', bytes: 4 });
    expect(c.bytes).toBe(12);
    c.get('a');
    const out = c.evict(new Set(['b']));
    expect(out.map((v) => v.id)).toEqual(['c']);
    expect([c.has('a'), c.has('b'), c.has('c')]).toEqual([true, true, false]);
    expect(c.bytes).toBe(8);
  });

  it('keeps everything over the cap when all of it is kept', () => {
    const c = new TileCache<{ bytes: number }>(4);
    c.set('a', { bytes: 4 });
    c.set('b', { bytes: 4 });
    expect(c.evict(new Set(['a', 'b']))).toEqual([]);
    expect(c.bytes).toBe(8);
  });

  it('replacing a key counts its bytes once; clear returns everything', () => {
    const c = new TileCache<{ bytes: number }>(100);
    c.set('a', { bytes: 4 });
    c.set('a', { bytes: 6 });
    expect(c.bytes).toBe(6);
    expect([...c.values()]).toEqual([{ bytes: 6 }]);
    expect(c.clear()).toEqual([{ bytes: 6 }]);
    expect([c.bytes, c.has('a')]).toEqual([0, false]);
  });
});

describe('frame plan', () => {
  const none = new Set<string>();

  it('draws a loaded parent while a z15 tile loads', () => {
    const p = planFrame([{ z: 15, x: 10, y: 10 }], (k) => k === '14/5/5', new Set(), new Set());
    expect(p.draw).toEqual(['14/5/5']);
    expect(p.request).toEqual([{ z: 15, x: 10, y: 10 }]);
  });

  it('draws the nearest loaded ancestor, down to MIN_TILE_Z', () => {
    const loaded = new Set(['12/1/1', '13/2/2']);
    const p = planFrame([{ z: 15, x: 8, y: 8 }], (k) => loaded.has(k), none, none);
    expect(p.draw).toEqual(['13/2/2']);
    const q = planFrame([{ z: 15, x: 8, y: 8 }], (k) => k === '12/1/1', none, none);
    expect(q.draw).toEqual(['12/1/1']);
  });

  it('draws loaded children while a z14 tile loads', () => {
    const loaded = new Set(['15/10/10', '15/11/11']);
    const p = planFrame([{ z: 14, x: 5, y: 5 }], (k) => loaded.has(k), none, none);
    expect(p.draw).toEqual(['15/10/10', '15/11/11']);
    expect(p.request).toEqual([{ z: 14, x: 5, y: 5 }]);
  });

  it('keeps want order and draws a shared parent once', () => {
    const p = planFrame(
      [
        { z: 15, x: 10, y: 10 },
        { z: 15, x: 11, y: 10 },
        { z: 15, x: 12, y: 10 }
      ],
      (k) => k === '14/5/5' || k === '15/12/10',
      none,
      none
    );
    expect(p.draw).toEqual(['14/5/5', '15/12/10']);
  });

  it('requests at most six in flight, counting pending', () => {
    const want = Array.from({ length: 10 }, (_, i) => ({ z: 15, x: i, y: 0 }));
    const pending = new Set(want.slice(0, 4).map(tileKey));
    const p = planFrame(want, () => false, pending, none);
    expect(MAX_IN_FLIGHT).toBe(6);
    expect(p.request).toEqual([want[4], want[5]]);
    expect(p.cancel).toEqual([]);
  });

  it('cancels pending tiles that left the view', () => {
    const p = planFrame([{ z: 15, x: 2, y: 2 }], () => false, new Set(['15/1/1']), none);
    expect(p.cancel).toEqual([{ z: 15, x: 1, y: 1 }]);
    expect(p.request).toEqual([{ z: 15, x: 2, y: 2 }]);
  });

  it('does not re-request a failed tile', () => {
    const p = planFrame([{ z: 15, x: 2, y: 2 }], () => false, none, new Set(['15/2/2']));
    expect(p.request).toEqual([]);
  });

  it('neither requests nor falls back for a loaded tile', () => {
    const p = planFrame([{ z: 15, x: 2, y: 2 }], () => true, none, none);
    expect(p).toEqual({ draw: ['15/2/2'], request: [], cancel: [] });
  });
});

describe('fog cull', () => {
  it('a tile past the fog end is beyond it; one that reaches in is not', () => {
    const m = new Float64Array(16);
    m[7] = 1;
    m[15] = 10_000; // clip w = y + 10,000
    expect(beyondFog(m, 5_000)).toBe(true);
    expect(beyondFog(m, 12_000)).toBe(false);
  });

  it('counts the top of the box', () => {
    const m = new Float64Array(16);
    m[11] = -10; // clip w = 10,000 - 10 z
    m[15] = 10_000;
    expect(beyondFog(m, 5_000)).toBe(false); // top at 600 by default: w = 4,000
    expect(beyondFog(m, 5_000, 600)).toBe(false);
    expect(beyondFog(m, 5_000, 400)).toBe(true);
  });

  it('widens the box by a margin, for mesh tile pieces that reach past the tile edge', () => {
    const m = new Float64Array(16);
    m[7] = 1;
    m[15] = 10_000; // clip w = y + 10,000: the near edge (y 0) at 10,000
    expect(beyondFog(m, 9_000)).toBe(true);
    // A piece reaching 2,048 units north of the tile edge stands at w 7,952.
    expect(beyondFog(m, 9_000, 600, MESH_TILE_OVERHANG)).toBe(false);
    expect(beyondFog(m, 7_000, 600, MESH_TILE_OVERHANG)).toBe(true);
    expect(MESH_TILE_OVERHANG).toBe(2048);
  });
});

describe('tile zoom to the horizon', () => {
  const FOV = 36.87;
  it('keeps the centre zoom out to just past the centre, one less per doubling beyond', () => {
    // Camera 1 up, centre 1 out at the same height: the centre is √2 away.
    const c = Math.SQRT2;
    expect(tileZoomToHorizon(15, 1, 1, c, FOV)).toBeCloseTo(
      15 - Math.log2(Math.cos((FOV / 2) * (Math.PI / 180))),
      6
    );
    expect(tileZoomToHorizon(15, Math.sqrt(7), 1, c, FOV)).toBeCloseTo(
      tileZoomToHorizon(15, 1, 1, c, FOV) - 1,
      6
    );
  });
  it('never asks for a tile below MIN_TILE_Z, so far tiles stay covered out to the horizon', () => {
    // MapLibre drops a tile whose zoom falls below the minzoom: the buildings stopped short.
    expect(tileZoomToHorizon(13, 1000, 1, 1, FOV)).toBe(MIN_TILE_Z);
    expect(tileZoomToHorizon(15, 60, 1, 1.4, FOV)).toBe(MIN_TILE_Z);
  });
});
