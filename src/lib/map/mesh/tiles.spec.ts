import { describe, expect, it } from 'vitest';
import {
  apparentTilePx,
  beyondFog,
  cacheCapBytes,
  DETAILED_IN_PX,
  DETAILED_OUT_PX,
  drawsDetailed,
  MAX_IN_FLIGHT,
  boxMeetsView,
  meshNeighbours,
  meshOverhangUnits,
  MIN_TILE_Z,
  planFrame,
  TileCache,
  tileKey,
  tileZoomOnGround,
  tileZoomToHorizon
} from './tiles';
import { MESH_TILE_OVERHANG } from '../../data/mesh-tile';
import { GROUND_MAX_M, GROUND_MIN_M } from '../ground/depth';
import type { TileRef } from './types';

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

  it('counts the bottom of the box', () => {
    const m = new Float64Array(16);
    m[11] = 10; // clip w = 10,000 + 10 z: the ground falls away toward the camera
    m[15] = 10_000;
    expect(beyondFog(m, 9_900)).toBe(true);
    expect(beyondFog(m, 9_900, 600, GROUND_MIN_M)).toBe(false); // w = 9,790 at -21
  });

  it('widens the box by a margin, for mesh tile pieces that reach past the tile edge', () => {
    const m = new Float64Array(16);
    m[7] = 1;
    m[15] = 10_000; // clip w = y + 10,000: the near edge (y 0) at 10,000
    expect(beyondFog(m, 9_000)).toBe(true);
    // A piece reaching 2,048 units north of the tile edge stands at w 7,952.
    expect(beyondFog(m, 9_000, 600, 0, meshOverhangUnits(15))).toBe(false);
    expect(beyondFog(m, 7_000, 600, 0, meshOverhangUnits(15))).toBe(true);
    // z14 tiles are twice as wide: the same reach is half as many of MapLibre's units.
    expect(beyondFog(m, 8_500, 600, 0, meshOverhangUnits(14))).toBe(true);
    expect(beyondFog(m, 9_500, 600, 0, meshOverhangUnits(14))).toBe(false);
  });

  it('halves the overhang with each zoom', () => {
    expect(MESH_TILE_OVERHANG).toBe(2048);
    expect([15, 14, 13, 12].map(meshOverhangUnits)).toEqual([2048, 1024, 512, 256]);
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

describe('tile zoom on the ground', () => {
  const FOV = 36.87;
  const far = [13, 1000, 1, 1, FOV] as const;
  it('is one zoom, the steady one, for the whole view up to pitch 60', () => {
    for (const pitch of [0, 45, 60]) {
      expect(tileZoomOnGround(pitch, 14.02)(...far)).toBe(14.02);
      expect(tileZoomOnGround(pitch, 14.02)(13.95, 1, 1, 1.4, FOV)).toBe(14.02);
    }
  });
  it('falls toward the horizon above that', () => {
    expect(tileZoomOnGround(60.5, 14.02)(...far)).toBe(MIN_TILE_Z);
    expect(tileZoomOnGround(70, 14.02)(15, 1, 1, 1.4, FOV)).toBe(
      tileZoomToHorizon(15, 1, 1, 1.4, FOV)
    );
  });
});

describe('mesh tile neighbours', () => {
  /**
   * An overhead orthographic view of a square of half-width `half` around a point given in z15
   * MapLibre units from the world's corner (8192 a z15 tile): a tile's matrix maps its own units
   * to clip x and y in -1..1 over the view, z to 0.
   */
  function view(cx: number, cy: number, half: number) {
    return (t: TileRef): Float64Array => {
      const scale = 2 ** (15 - t.z); // z15 units per unit of this tile
      const m = new Float64Array(16);
      m[0] = scale / half;
      m[12] = (t.x * 8192 * scale - cx) / half;
      m[5] = scale / half;
      m[13] = (t.y * 8192 * scale - cy) / half;
      m[15] = 1;
      return m;
    };
  }
  const T = { z: 15, x: 5241, y: 12667 };
  const origin = (t: TileRef, lx: number, ly: number): [number, number] => {
    const scale = 2 ** (15 - t.z);
    return [(t.x * 8192 + lx) * scale, (t.y * 8192 + ly) * scale];
  };
  const keys = (refs: TileRef[]) => refs.map(tileKey);

  it('a view well inside a tile asks for no neighbour', () => {
    const [cx, cy] = origin(T, 4096, 4096);
    expect(meshNeighbours([T], view(cx, cy, 1000))).toEqual([]);
  });

  it('a view near a tile edge asks for the neighbour across it, and only that one', () => {
    // The view ends 500 units short of the east edge: inside the east neighbour's widened box.
    const [cx, cy] = origin(T, 8192 - 1500, 4096);
    expect(keys(meshNeighbours([T], view(cx, cy, 1000)))).toEqual(['15/5242/12667']);
    // 2,500 short: past the 2,048 reach, no neighbour.
    const [fx, fy] = origin(T, 8192 - 3500, 4096);
    expect(meshNeighbours([T], view(fx, fy, 1000))).toEqual([]);
  });

  it('near a corner asks for the two edge neighbours and the diagonal one', () => {
    const [cx, cy] = origin(T, 1500, 1500);
    expect(keys(meshNeighbours([T], view(cx, cy, 1000))).sort()).toEqual(
      ['15/5240/12666', '15/5240/12667', '15/5241/12666'].sort()
    );
  });

  it('at z14 the reach is half the tile units: 500 short asks, 1,500 short does not', () => {
    const z14 = { z: 14, x: 2620, y: 6333 };
    // z14 local units are 2 z15 units each; the view helper works in z15 units.
    const near = origin(z14, 8192 - 500, 4096);
    expect(keys(meshNeighbours([z14], view(near[0] - 2000, near[1], 2000)))).toEqual([
      '14/2621/6333'
    ]);
    const far = origin(z14, 8192 - 1500, 4096);
    expect(meshNeighbours([z14], view(far[0] - 2000, far[1], 2000))).toEqual([]);
  });

  it.each([
    [13, 512],
    [12, 256]
  ])('at z%i the reach is %i units', (z, reach) => {
    const s = 2 ** (15 - z);
    const t = { z, x: T.x >> (15 - z), y: T.y >> (15 - z) };
    const askedFrom = (short: number) => {
      const [x, y] = origin(t, 8192 - short, 4096);
      return keys(meshNeighbours([t], view(x - 500 * s, y, 500 * s)));
    };
    expect(askedFrom(reach - 20)).toEqual([`${z}/${t.x + 1}/${t.y}`]);
    expect(askedFrom(reach + 20)).toEqual([]);
  });

  it('never repeats a tile or returns a covering one', () => {
    const east = { ...T, x: T.x + 1 };
    // A view over the shared edge, near the north edge of both.
    const [cx, cy] = origin(east, 0, 1500);
    const got = keys(meshNeighbours([T, east], view(cx, cy, 1000)));
    expect(new Set(got).size).toBe(got.length);
    expect(got).not.toContain(tileKey(T));
    expect(got).not.toContain(tileKey(east));
    expect(got.sort()).toEqual(['15/5241/12666', '15/5242/12666']);
  });

  /** True when one tile's area holds the other's (same tile, or parent and child). */
  const overlaps = (a: TileRef, b: TileRef): boolean => {
    const [hi, lo] = a.z >= b.z ? [a, b] : [b, a];
    const s = hi.z - lo.z;
    return hi.x >> s === lo.x && hi.y >> s === lo.y;
  };
  const everyBox = () => new Float64Array([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]);

  it('with a mixed z14 and z15 cover, never asks for a tile whose area is covered', () => {
    // z15 (0, 1) beside z14 (0, 1), which holds z15 x 0..1, y 2..3.
    const covering = [
      { z: 15, x: 0, y: 1 },
      { z: 14, x: 0, y: 1 }
    ];
    const got = meshNeighbours(covering, everyBox);
    // z15 (0, 2) and (1, 2) lie inside z14 (0, 1): dropped. z14 (0, 0) holds z15 (0, 1): it gives
    // way to its other children, which z15 (0, 1) asked for already.
    expect(keys(got).sort()).toEqual(
      ['15/0/0', '15/1/0', '15/1/1', '14/1/0', '14/1/1', '14/0/2', '14/1/2'].sort()
    );
    for (const n of got)
      for (const c of covering) expect(overlaps(n, c), `${tileKey(n)} ${tileKey(c)}`).toBe(false);
  });

  it('replaces a z14 neighbour holding a covering z15 tile by its children in view only', () => {
    // A z15 cover in z14 (2620, 6333)'s north-east child; z14 (2621, 6333) beside it covers.
    const covering = [
      { z: 15, x: 5241, y: 12666 },
      { z: 14, x: 2621, y: 6333 }
    ];
    // The view near the z15 tile's north-west corner.
    const [cx, cy] = origin({ z: 15, x: 5241, y: 12666 }, 1500, 1500);
    const got = meshNeighbours(covering, view(cx, cy, 1000));
    for (const n of got)
      for (const c of [...covering, ...got.filter((o) => o !== n)])
        expect(overlaps(n, c), `${tileKey(n)} ${tileKey(c)}`).toBe(false);
    // North-west of the corner only: z15 neighbours, no z14 tile.
    expect(keys(got).sort()).toEqual(['15/5240/12665', '15/5240/12666', '15/5241/12665'].sort());
  });

  it('in a cover of both zooms the neighbours overlap neither the cover nor each other', () => {
    const covering: TileRef[] = [
      { z: 15, x: 10, y: 10 },
      { z: 15, x: 11, y: 10 },
      { z: 14, x: 5, y: 4 },
      { z: 14, x: 6, y: 5 },
      { z: 15, x: 14, y: 11 }
    ];
    const got = meshNeighbours(covering, everyBox);
    expect(got.length).toBeGreaterThan(0);
    got.forEach((n, i) => {
      for (const c of covering) expect(overlaps(n, c), `${tileKey(n)} ${tileKey(c)}`).toBe(false);
      got.forEach((o, j) => {
        if (i !== j) expect(overlaps(n, o), `${tileKey(n)} ${tileKey(o)}`).toBe(false);
      });
    });
  });

  /** Every candidate source of a lot: the cover and the neighbours, none holding another's area. */
  const expectNoLotFromTwoSources = (covering: TileRef[], got: TileRef[]) => {
    const all = [...covering, ...got];
    all.forEach((n, i) =>
      all.forEach((o, j) => {
        if (i !== j) expect(overlaps(n, o), `${tileKey(n)} ${tileKey(o)}`).toBe(false);
      })
    );
  };

  /** Whether the tiles hold every z15 tile around each covering tile, the world's edge aside. */
  const expectAllAroundHeld = (covering: TileRef[], got: TileRef[]) => {
    const all = [...covering, ...got];
    for (const t of covering) {
      const n = 2 ** (15 - t.z);
      for (let x = (t.x - 1) * n; x < (t.x + 2) * n; x++)
        for (let y = (t.y - 1) * n; y < (t.y + 2) * n; y++) {
          const z15 = { z: 15, x, y };
          expect(
            all.some((o) => overlaps(o, z15)),
            `${tileKey(z15)} beside ${tileKey(t)}`
          ).toBe(true);
        }
    }
  };

  it('a z13 neighbour gives way to its other children round a tile held inside it', () => {
    // z15 (5244, 12664) lies in z14 (2622, 6332) of z13 (1311, 3166), east of the covering z13
    const covering = [
      { z: 13, x: 1310, y: 3166 },
      { z: 15, x: 5244, y: 12664 }
    ];
    const got = meshNeighbours(covering, everyBox);
    expect(keys(got)).not.toContain('13/1311/3166');
    expect(keys(got)).toEqual(
      expect.arrayContaining(['14/2623/6332', '14/2622/6333', '14/2623/6333', '15/5245/12664'])
    );
    expectNoLotFromTwoSources(covering, got);
    expectAllAroundHeld(covering, got);
  });

  it('asks for no z14 neighbour inside a z13 covering tile beside it', () => {
    // A pitched cover: z13 (1310, 3165) holds z14 x 2620..2621, y 6330..6331; z14 (2620, 6332)
    // lies just south of it.
    const covering = [
      { z: 13, x: 1310, y: 3165 },
      { z: 14, x: 2620, y: 6332 }
    ];
    const got = meshNeighbours(covering, everyBox);
    expect(keys(got)).not.toContain('14/2620/6331');
    expect(keys(got)).not.toContain('14/2621/6331');
    // the others are asked for at z14, though the z13 tile comes first and has neighbours there
    expect(keys(got)).toEqual(
      expect.arrayContaining([
        '14/2619/6331',
        '14/2619/6332',
        '14/2621/6332',
        '14/2619/6333',
        '14/2620/6333',
        '14/2621/6333'
      ])
    );
    expectNoLotFromTwoSources(covering, got);
    expectAllAroundHeld(covering, got);
  });

  it('asks for no z15 neighbour inside a z13 or z12 covering tile beside it', () => {
    // z15 (5240, 12664) sits just south of z13 (1310, 3165) (z15 y 12660..12663) and just east of
    // z12 (654, 1583) (z15 x 5232..5239, y 12664..12671).
    const covering = [
      { z: 13, x: 1310, y: 3165 },
      { z: 12, x: 654, y: 1583 },
      { z: 15, x: 5240, y: 12664 }
    ];
    const got = meshNeighbours(covering, everyBox);
    // 15/5239/12663 lies in neither: kept.
    expect(keys(got)).toEqual(
      expect.arrayContaining(['15/5239/12663', '15/5241/12664', '15/5240/12665', '15/5241/12665'])
    );
    expectNoLotFromTwoSources(covering, got);
    expectAllAroundHeld(covering, got);
  });

  it('in a cover of z12 to z15 together, no lot can come from two sources', () => {
    const covering: TileRef[] = [
      { z: 12, x: 654, y: 1583 },
      { z: 13, x: 1310, y: 3165 },
      { z: 14, x: 2620, y: 6332 },
      { z: 14, x: 2621, y: 6332 },
      { z: 15, x: 5240, y: 12666 },
      { z: 15, x: 5243, y: 12666 }
    ];
    const got = meshNeighbours(covering, everyBox);
    expect(got.length).toBeGreaterThan(0);
    expectNoLotFromTwoSources(covering, got);
    expectAllAroundHeld(covering, got);
  });

  it('stays inside the world', () => {
    const all = () => new Float64Array([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
    // Every point maps to the clip origin, so every box meets the view.
    expect(keys(meshNeighbours([{ z: 15, x: 0, y: 0 }], all)).sort()).toEqual(
      ['15/0/1', '15/1/0', '15/1/1'].sort()
    );
  });

  it('a box past one frustum plane does not meet the view; a box across it does', () => {
    const m = new Float64Array(16);
    m[0] = 1 / 1000;
    m[12] = -20; // clip x = x / 1000 - 20: the tile box (0..8192) lies at x 8.2 and less, w 1
    m[15] = 1;
    // x from -20 to -11.8: past x < -w everywhere.
    expect(boxMeetsView(m, 0)).toBe(false);
    m[12] = -9; // x from -9 to -0.8: inside
    expect(boxMeetsView(m, 0)).toBe(true);
  });

  it('keeps a tile whose hill reaches into the view', () => {
    const lifted = 600 + GROUND_MAX_M;
    expect(lifted).toBe(890);
    // y = z / 100 - 7: the view (y from -1) starts 600 m up
    const under = new Float64Array(16);
    under[9] = 1 / 100;
    under[13] = -7.01;
    under[15] = 1;
    expect(boxMeetsView(under, 0, 600)).toBe(false);
    expect(boxMeetsView(under, 0, lifted)).toBe(true);
    // the fog ends at a w only a point 601 m up is nearer than
    const far = new Float64Array(16);
    far[11] = -10;
    far[15] = 10_000;
    expect(beyondFog(far, 3_990, 600)).toBe(true);
    expect(beyondFog(far, 3_990, lifted)).toBe(false);
    // and a tile beside a covering one is asked for by the same box
    const T = { z: 15, x: 5241, y: 12667 };
    expect(meshNeighbours([T], () => under)).toEqual([]);
    expect(meshNeighbours([T], () => under, lifted)).toHaveLength(8);
  });

  it('keeps a tile whose ground is under sea level', () => {
    // y = z / 10 + 2: above the view (y to 1) until 10 m under
    const m = new Float64Array(16);
    m[9] = 1 / 10;
    m[13] = 2;
    m[15] = 1;
    expect(boxMeetsView(m, 0, 890)).toBe(false);
    expect(boxMeetsView(m, 0, 890, GROUND_MIN_M)).toBe(true);
    expect(GROUND_MIN_M).toBe(-21);
  });
});

describe('which version of a tower a tile draws', () => {
  it('a level z15 tile at the centre is 1448 px wide at zoom 16.5', () => {
    expect(apparentTilePx(15, 16.5, 1, 1)).toBeCloseTo(DETAILED_IN_PX, 6);
    expect([DETAILED_IN_PX, DETAILED_OUT_PX].map(Math.round)).toEqual([1448, 1218]);
  });

  it('a tile twice as far looks half as wide, and one behind the camera is near', () => {
    expect(apparentTilePx(15, 17, 1, 2)).toBe(apparentTilePx(15, 16, 1, 1));
    expect(apparentTilePx(15, 10, 1, -1)).toBe(Infinity);
    expect(apparentTilePx(15, 10, 1, 0)).toBe(Infinity);
  });

  it('holds its version inside the gap', () => {
    const between = 1300;
    expect([drawsDetailed(between, false), drawsDetailed(between, true)]).toEqual([false, true]);
    expect([drawsDetailed(1449, false), drawsDetailed(1217, true)]).toEqual([true, false]);
  });
});
