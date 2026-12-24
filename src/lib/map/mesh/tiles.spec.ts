import { describe, expect, it } from 'vitest';
import {
  aheadBudget,
  AheadMemory,
  JUST_SEEN_MS,
  aheadRoom,
  beyondFog,
  cacheCapBytes,
  followTravel,
  MAX_IN_FLIGHT,
  boxMeetsView,
  meshNeighbours,
  meshOverhangUnits,
  MIN_TILE_Z,
  panReach,
  planFrame,
  TileCache,
  tilesAhead,
  TRAVEL_HOLD_MS,
  tileKey,
  tileZoomOnGround,
  tileZoomToHorizon,
  type Pan,
  type Travel
} from './tiles';
import { keysOf, viewTestAt, wantedAt, type PanCamera } from './test/pan-view';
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

describe('tiles ahead of the view', () => {
  /** Overhead at zoom 15, 1280 by 800 px: 2.5 by 1.6 tiles round the centre of a tile. */
  const OVER: PanCamera = { at: [5241.5, 12667.5], zoom: 15, pitch: 0 };
  const moved = (c: PanCamera, [x, y]: Pan): PanCamera => ({
    ...c,
    at: [c.at[0] + x, c.at[1] + y]
  });
  const ahead = (c: PanCamera, depth: number, travel: Pan | null = null) =>
    tilesAhead(wantedAt(c), viewTestAt(c), depth, travel);
  const EAST: Pan = [1, 0];
  const overlaps = (a: TileRef, b: TileRef): boolean => {
    const [hi, lo] = a.z >= b.z ? [a, b] : [b, a];
    const s = hi.z - lo.z;
    return hi.x >> s === lo.x && hi.y >> s === lo.y;
  };

  it('says how far a pan brings a tile into view, by the test the view itself makes', () => {
    const view = viewTestAt({ ...OVER, pitch: 55, bearing: 30 });
    const pan: Pan = [0.6, 0.8];
    let brought = 0;
    for (let x = 5236; x <= 5247; x++)
      for (let y = 12661; y <= 12674; y++) {
        const t = { z: 15, x, y };
        const box = { margin: 2048, topM: view.topM, lowM: view.lowM };
        const s = panReach(view.matrixOf(t), box, view.fogEndW)(pan[0] * 8192, pan[1] * 8192);
        const seenAfter = (by: number) => {
          const v = viewTestAt(
            moved({ ...OVER, pitch: 55, bearing: 30 }, [pan[0] * by, pan[1] * by])
          );
          const m = v.matrixOf(t);
          return (
            boxMeetsView(m, 2048, v.topM, v.lowM) && !beyondFog(m, v.fogEndW!, v.topM, v.lowM, 2048)
          );
        };
        if (s === Infinity) {
          expect([0, 0.5, 1, 2].map(seenAfter), tileKey(t)).toEqual([false, false, false, false]);
          continue;
        }
        if (s > 0) {
          brought++;
          expect(seenAfter(s - 0.001), tileKey(t)).toBe(false);
        }
        expect(seenAfter(s + 0.001), tileKey(t)).toBe(true);
      }
    expect(brought).toBeGreaterThan(5);
  });

  it('holds every tile a short pan any way would want, and none the view wants', () => {
    const got = new Set(keysOf(ahead(OVER, 1.2)));
    const want = new Set(keysOf(wantedAt(OVER)));
    for (const k of want) expect(got.has(k), k).toBe(false);
    for (const pan of [EAST, [-1, 0], [0, 1], [0, -1]] as Pan[]) {
      const next = keysOf(wantedAt(moved(OVER, [pan[0] * 1.1, pan[1] * 1.1])));
      const fresh = next.filter((k) => !want.has(k));
      expect(fresh.length).toBeGreaterThan(0);
      for (const k of fresh) expect(got.has(k), `${pan}: ${k}`).toBe(true);
    }
  });

  it('goes no farther than the depth', () => {
    expect(ahead(OVER, 0)).toEqual([]);
    expect(ahead(OVER, 0.5).length).toBeLessThan(ahead(OVER, 1.5).length);
  });

  it('puts the nearest the view first while the view is still', () => {
    const c = moved(OVER, [0.3, 0]);
    const got = ahead(c, 1.5);
    const view = viewTestAt(c);
    const box = { margin: 2048, topM: view.topM, lowM: view.lowM };
    const near = got.map((t) => {
      const reach = panReach(view.matrixOf(t), box, view.fogEndW);
      const r = Math.SQRT1_2 * 8192;
      return Math.min(
        ...[-1, 0, 1].flatMap((x) =>
          [-1, 0, 1].flatMap((y) =>
            x || y ? [x && y ? reach(x * r, y * r) : reach(x * 8192, y * 8192)] : []
          )
        )
      );
    });
    expect(near).toEqual([...near].sort((a, b) => a - b));
    expect(near[0]).toBeLessThan(near[near.length - 1]);
  });

  it('puts those in the direction of travel first', () => {
    const wantX = wantedAt(OVER).map((t) => t.x);
    const east = ahead(OVER, 1, EAST);
    const west = ahead(OVER, 1, [-1, 0]);
    const n = east.filter((t) => t.x > Math.max(...wantX)).length;
    expect(n).toBeGreaterThan(2);
    // The rows level with the view come in first; the corners need a turn as well.
    const level = new Set(wantedAt(OVER).map((t) => t.y));
    const count = level.size;
    for (const t of east.slice(0, count))
      expect(t.x, tileKey(t)).toBeGreaterThan(Math.max(...wantX));
    for (const t of west.slice(0, count)) expect(t.x, tileKey(t)).toBeLessThan(Math.min(...wantX));
    expect(keysOf(east).sort()).toEqual(keysOf(west).sort());
  });

  it.each([55, 70])('at pitch %i asks at the zoom the view would, overlapping nothing', (pitch) => {
    const c: PanCamera = { at: [5243.2, 12664.4], zoom: 15, pitch, bearing: 225 };
    const want = wantedAt(c);
    const got = ahead(c, 0.5);
    expect(got.length).toBeGreaterThan(0);
    const all = [...want, ...got];
    all.forEach((a, i) =>
      all
        .slice(i + 1)
        .forEach((b) => expect(overlaps(a, b), `${tileKey(a)} ${tileKey(b)}`).toBe(false))
    );
    // What a short pan brings in from outside is asked for as the view will ask for it: the same
    // tile at the same zoom. (Past pitch 60 a pan also changes the zoom of tiles in view.)
    const held = new Set(keysOf(got));
    let brought = 0;
    for (const pan of [EAST, [-1, 0], [0, 1], [0, -1]] as Pan[])
      for (const t of wantedAt(moved(c, [pan[0] * 0.3, pan[1] * 0.3]))) {
        if (want.some((w) => overlaps(w, t))) continue;
        brought++;
        expect(held.has(tileKey(t)), `${pan}: ${tileKey(t)}`).toBe(true);
      }
    expect(brought).toBeGreaterThan(0);
    if (pitch === 70) expect(new Set(got.map((t) => t.z)).size).toBeGreaterThan(1);
  });

  it('stays inside the world', () => {
    const everywhere = {
      ...viewTestAt(OVER),
      matrixOf: () => new Float64Array([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1])
    };
    const n = 2 ** 15;
    // Every box meets this view at once, so the ring would run on without end: one tile's depth.
    const got = tilesAhead([{ z: 15, x: 0, y: n - 1 }], everywhere, 1, null);
    expect(got.length).toBeGreaterThan(0);
    for (const t of got) expect(t.x >= 0 && t.y < n, tileKey(t)).toBe(true);
  });
});

describe('the direction of travel', () => {
  const run = (steps: [Pan, number][]): Travel | null =>
    steps.reduce<Travel | null>((t, [at, ms]) => followTravel(t, at, ms, 2), null);

  it('is none at first, then the way the centre goes', () => {
    expect(run([[[10, 10], 0]])!.dir).toBeNull();
    const t = run([
      [[10, 10], 0],
      [[10.3, 10.4], 16]
    ]);
    expect(t!.dir![0]).toBeCloseTo(0.6);
    expect(t!.dir![1]).toBeCloseTo(0.8);
  });

  it('holds through a frame or two without a move, and lapses after', () => {
    const t = run([
      [[10, 10], 0],
      [[10.1, 10], 16],
      [[10.1, 10], 32]
    ]);
    expect(t!.dir).toEqual([1, 0]);
    expect(followTravel(t, [10.1, 10], 16 + TRAVEL_HOLD_MS + 1, 2).dir).toBeNull();
  });

  it('turns with the pan, and one shaky frame does not turn it', () => {
    const steps: [Pan, number][] = [[[10, 10], 0]];
    for (let i = 1; i <= 10; i++) steps.push([[10 + i * 0.1, 10], i * 16]);
    const steady = run(steps);
    const shaken = followTravel(steady, [10.99, 10.01], 176, 2);
    expect(shaken.dir![0]).toBeGreaterThan(0.9);
    let back = steady;
    for (let i = 1; i <= 10; i++) back = followTravel(back, [11 - i * 0.1, 10], 160 + i * 16, 2);
    expect(back!.dir![0]).toBeLessThan(-0.9);
  });

  it('is none after a jump', () => {
    const t = run([
      [[10, 10], 0],
      [[10.1, 10], 16],
      [[15, 10], 32]
    ]);
    expect(t!.dir).toBeNull();
  });
});

describe('frame plan with tiles ahead', () => {
  const row = (from: number, n: number, y = 0) =>
    Array.from({ length: n }, (_, i) => ({ z: 15, x: from + i, y }));
  const plan = (
    want: TileRef[],
    ahead: TileRef[],
    o: { loaded?: TileRef[]; pending?: TileRef[]; failed?: TileRef[]; room?: number } = {}
  ) => {
    const loaded = new Set((o.loaded ?? []).map(tileKey));
    return planFrame(
      want,
      (k) => loaded.has(k),
      new Set((o.pending ?? []).map(tileKey)),
      new Set((o.failed ?? []).map(tileKey)),
      MAX_IN_FLIGHT,
      { tiles: ahead, room: o.room ?? Infinity }
    );
  };

  it('fills the free slots in order once the view has asked for all it wants', () => {
    const want = row(0, 3);
    const ahead = row(3, 9);
    const p = plan(want, ahead, { loaded: [want[0]], pending: [want[1]] });
    expect(p.request).toEqual([want[2], ...ahead.slice(0, 4)]);
    expect(p.draw).toEqual(['15/0/0']);
  });

  it('asks for none while a wanted tile still has no slot', () => {
    const want = row(0, 8);
    expect(plan(want, row(8, 4)).request).toEqual(want.slice(0, 6));
  });

  it('takes back the slot of the tile least ahead for a wanted one', () => {
    const want = row(0, 2);
    const ahead = row(2, 6);
    const p = plan(want, ahead, { pending: ahead });
    expect(p.cancel).toEqual([ahead[5], ahead[4]]);
    expect(p.request).toEqual(want);
  });

  it('takes no slot back from a wanted tile', () => {
    const want = row(0, 8);
    const p = plan(want, [], { pending: want.slice(0, 6) });
    expect([p.cancel, p.request]).toEqual([[], []]);
  });

  it('neither cancels nor asks again for a tile ahead that became wanted', () => {
    const [t] = row(0, 1);
    const p = plan([t], row(1, 2), { pending: [t] });
    expect(p.cancel).toEqual([]);
    expect(p.request).toEqual(row(1, 2));
  });

  it('lets a tile that left the view go on while it is ahead, and cancels it after', () => {
    const [t, u] = row(0, 2);
    expect(plan([u], [t], { loaded: [u], pending: [t] }).cancel).toEqual([]);
    expect(plan([u], [], { loaded: [u], pending: [t] }).cancel).toEqual([t]);
  });

  it('never asks again for a failed tile, in view or ahead, nor waits on one', () => {
    const [t, u] = row(0, 2);
    const ahead = row(2, 2);
    const p = plan([t, u], ahead, { loaded: [t], failed: [u, ahead[0]] });
    expect(p.request).toEqual([ahead[1]]);
  });

  it('asks for no more tiles ahead than there is room for', () => {
    expect(plan([], row(0, 6), { room: 2 }).request).toEqual(row(0, 2));
    expect(plan([], row(0, 6), { room: 0 }).request).toEqual([]);
  });

  it('does not draw a loaded tile ahead', () => {
    const [t, u] = row(0, 2);
    expect(plan([t], [u], { loaded: [t, u] })).toEqual({
      draw: ['15/0/0'],
      request: [],
      cancel: []
    });
  });
});

describe('memory for the tiles ahead', () => {
  const MB = 2 ** 20;

  it('is a quarter of the full cache, and none under the small cap or while saving data', () => {
    expect(aheadBudget(256 * MB, false)).toBe(64 * MB);
    expect(aheadBudget(96 * MB, false)).toBe(0);
    expect(aheadBudget(256 * MB, true)).toBe(0);
  });

  it('has room for as many more tiles as the budget and the kept tiles leave', () => {
    const o = { budget: 64, cap: 256, kept: 100, ahead: 20, coming: 1, tile: 10 };
    expect(aheadRoom(o)).toBe(3); // 64 - 20 - 10 = 34
    expect(aheadRoom({ ...o, kept: 230 })).toBe(0); // 26 left in all, 30 spoken for
    expect(aheadRoom({ ...o, budget: 0 })).toBe(0);
    // Nothing measured yet: any tile may be large.
    expect(aheadRoom({ ...o, ahead: 0, coming: 0, tile: 0 })).toBe(0);
  });

  /** A cache of 10-byte tiles, in the order given. */
  const cacheOf = (cap: number, ids: string[]) => {
    const c = new TileCache<{ id: string; bytes: number }>(cap);
    for (const id of ids) c.set(id, { id, bytes: 10 });
    return c;
  };
  const evicted = (
    c: TileCache<{ id: string; bytes: number }>,
    keep: string[],
    o: { unseen: string[]; order: string[]; justSeen: string[] }
  ) =>
    c
      .evict(new Set(keep), {
        unseen: new Set(o.unseen),
        order: o.order,
        justSeen: new Set(o.justSeen)
      })
      .map((v) => v.id);

  it('goes first those no longer ahead, before any tile seen', () => {
    const c = cacheOf(40, ['old', 'view', 'gone', 'a', 'recent']);
    const o = { unseen: ['gone', 'a'], order: ['a'], justSeen: ['view', 'recent'] };
    expect(evicted(c, ['view'], o)).toEqual(['gone']);
  });

  it('then the tiles seen long ago outside the ring, so a full cache still holds one', () => {
    const c = cacheOf(40, ['near', 'old', 'recent', 'view', 'a', 'b']);
    const o = { unseen: ['a', 'b'], order: ['near', 'a', 'b'], justSeen: ['recent', 'view'] };
    expect(evicted(c, ['view'], o)).toEqual(['old', 'b']);
  });

  it('then the ring from its far end, seen or not, before any tile just seen', () => {
    const c = cacheOf(30, ['far', 'r1', 'r2', 'view', 'a']);
    // The tiles just seen lie in the ring's area too: they left the view by its near edge.
    const o = { unseen: ['a'], order: ['r2', 'a', 'far', 'r1'], justSeen: ['r1', 'r2', 'view'] };
    expect(evicted(c, ['view'], o)).toEqual(['far', 'a']);
  });

  it('a view over three quarters of the cache costs the ring, not the tile that just left', () => {
    const c = new TileCache<{ id: string; bytes: number }>(256);
    const sizes = { view: 200, left: 20, a: 20, b: 20 };
    for (const [id, bytes] of Object.entries(sizes)) c.set(id, { id, bytes });
    const o = { unseen: ['a', 'b'], order: ['left', 'a', 'b'], justSeen: ['view', 'left'] };
    expect(evicted(c, ['view'], o)).toEqual(['b']);
  });

  it('and last, as with no ring, the tiles just seen, the longest ago first', () => {
    const c = cacheOf(20, ['r1', 'r2', 'view']);
    const o = { unseen: [], order: ['r1'], justSeen: ['r1', 'r2', 'view'] };
    expect(evicted(c, ['view'], o)).toEqual(['r1']);
  });

  /** Frames over one cache, every request answered by the next frame; what each asked for ahead. */
  function frames(
    cap: number,
    budget: number,
    views: { want: TileRef[]; ring: TileRef[] }[],
    bytesOf: (key: string) => number
  ) {
    const cache = new TileCache<{ id: string; bytes: number }>(cap);
    const memory = new AheadMemory();
    let pending: string[] = [];
    return views.map(({ want, ring }, i) => {
      const nowMs = i * 1000;
      const wanted = new Set(want.map(tileKey));
      for (const id of pending) {
        cache.set(id, { id, bytes: bytesOf(id) });
        memory.loaded(id);
      }
      pending = [];
      const held = [...cache.values()];
      const bytes = (key: string) => held.find((v) => v.id === key)?.bytes ?? 0;
      const ahead = memory.plan(ring, {
        budget,
        cap,
        nowMs,
        bytesOf: bytes,
        wanted,
        coming: 0,
        tile: held.length === 0 ? 0 : cache.bytes / held.length,
        waiting: new Set()
      });
      const p = planFrame(want, (k) => cache.has(k), none, none, MAX_IN_FLIGHT, ahead);
      pending = p.request.map(tileKey);
      const keep = new Set([...p.draw, ...wanted]);
      for (const key of keep) memory.seen(key, nowMs);
      const out = cache.evict(keep, ahead.held).map((v) => v.id);
      for (const id of out) memory.evicted(id, ahead.held, nowMs);
      expect(cache.bytes).toBeLessThanOrEqual(Math.max(cap, keep.size * 100));
      return { asked: pending.filter((k) => !wanted.has(k)), out };
    });
  }
  const none = new Set<string>();
  const row = (from: number, n: number): TileRef[] =>
    Array.from({ length: n }, (_, i) => ({ z: 15, x: from + i, y: 0 }));

  it('a full cache never fetches, evicts and fetches the same tile', () => {
    // The view's tiles are small and the ring's far larger: the mean says there is room for a second
    // of those, and the cache has none.
    const view = { want: row(0, 4), ring: row(4, 8) };
    const got = frames(100, 90, Array(40).fill(view), (k) =>
      Number(k.split('/')[1]) < 4 ? 2 : 70
    );
    const asked = got.flatMap((f) => f.asked);
    expect(got.flatMap((f) => f.out).length).toBeGreaterThan(0);
    expect(new Set(asked).size).toBe(asked.length);
    expect(got.slice(-10).flatMap((f) => [...f.asked, ...f.out])).toEqual([]);
  });

  it('a long pan keeps its ring: what fell out of it does not use up the budget', () => {
    // Each view leaves two tiles of its ring behind, never wanted.
    const views = Array.from({ length: 60 }, (_, i) => ({
      want: row(i * 2, 2),
      ring: [...row(i * 2 + 2, 2), ...row(5000 + i * 2, 2)]
    }));
    const got = frames(200, 50, views, () => 10);
    for (const f of got.slice(-20)) expect(f.asked.length).toBeGreaterThan(0);
  });

  it('and never a kept one, however full', () => {
    const c = cacheOf(20, ['v1', 'v2', 'v3', 'a']);
    const o = { unseen: ['a'], order: ['a'], justSeen: ['v1', 'v2', 'v3'] };
    expect(evicted(c, ['v1', 'v2', 'v3'], o)).toEqual(['a']);
  });

  /** What a memory allows of a ring over tiles of 10 bytes. */
  const planOf = (memory: AheadMemory, ring: TileRef[], nowMs: number, loaded: string[]) =>
    memory.plan(ring, {
      budget: 50,
      cap: 100,
      nowMs,
      bytesOf: (key) => (loaded.includes(key) ? 10 : 0),
      wanted: new Set(),
      coming: 0,
      tile: 10,
      waiting: new Set()
    });
  const keysAt = (from: number, n: number) => row(from, n).map(tileKey);

  it('the tiles just seen take room from the ring, and those seen long ago in its area fill it', () => {
    const memory = new AheadMemory();
    const seen = keysAt(0, 8);
    for (const key of seen) memory.seen(key, 0);
    // 80 of the 100 bytes are just seen, though the last two of them lie in the ring.
    expect(planOf(memory, row(6, 6), 1000, seen).room).toBe(2);
    // Later none is: the two in the ring's area count against its budget of 50.
    expect(planOf(memory, row(6, 6), JUST_SEEN_MS + 1, seen).room).toBe(3);
  });

  it('there is no ring for a while after a tile just seen had to go', () => {
    const memory = new AheadMemory();
    const [key] = keysAt(0, 1);
    memory.seen(key, 0);
    const { held } = planOf(memory, row(1, 3), 100, [key]);
    memory.evicted(key, held, 100);
    expect(planOf(memory, row(1, 3), 200, [])).toMatchObject({
      tiles: [],
      room: 0,
      held: { order: [] }
    });
    expect(planOf(memory, row(1, 3), 101 + JUST_SEEN_MS, []).tiles).toHaveLength(3);
  });

  /** When a still view of this ring, wanting nothing, has something more to fetch. */
  const wakeOf = (memory: AheadMemory, ring: TileRef[], nowMs: number, loaded: string[]) =>
    memory.wakeAtMs(ring, {
      budget: 50,
      cap: 100,
      nowMs,
      bytesOf: (key) => (loaded.includes(key) ? 10 : 0),
      wanted: new Set(),
      coming: 0,
      tile: 10,
      fetchable: (key) => !loaded.includes(key)
    });

  it('a still view goes on once tiles just seen leave room, if the ring lacks any', () => {
    const memory = new AheadMemory();
    const seen = keysAt(0, 10);
    seen.forEach((key, i) => memory.seen(key, i * 10));
    expect(wakeOf(memory, row(20, 3), 100, seen)).toBe(JUST_SEEN_MS);
    expect(wakeOf(memory, row(20, 3), 100, [...seen, ...keysAt(20, 3)])).toBeNull();
    // The first five to leave lie in the ring, and only fill it.
    expect(wakeOf(memory, [...row(0, 5), ...row(20, 3)], 100, seen)).toBeNull();
  });

  it('a still view goes on when the stop for a crowded cache ends, and not before', () => {
    const memory = new AheadMemory();
    const seen = keysAt(0, 2);
    for (const key of seen) memory.seen(key, 0);
    memory.evicted(seen[0], planOf(memory, row(5, 3), 100, seen).held, 100);
    expect(wakeOf(memory, row(5, 3), 200, [seen[1]])).toBe(100 + JUST_SEEN_MS);
    expect(wakeOf(memory, row(5, 3), 101 + JUST_SEEN_MS, [])).toBeNull();
  });

  it('a seen tile evicted from the ring is not fetched ahead again while it is there', () => {
    const memory = new AheadMemory();
    const [key] = keysAt(1, 1);
    memory.seen(key, 0);
    const late = JUST_SEEN_MS + 1;
    memory.evicted(key, planOf(memory, row(1, 3), late, [key]).held, late);
    expect(planOf(memory, row(1, 3), late, []).tiles.map(tileKey)).toEqual(keysAt(2, 2));
    planOf(memory, row(2, 2), late, []);
    expect(planOf(memory, row(1, 3), late, []).tiles.map(tileKey)).toEqual(keysAt(1, 3));
  });
});

describe('arrived tiles', () => {
  const ring = [5, 6, 7].map((x): TileRef => ({ z: 15, x, y: 0 }));
  const none = new Set<string>();

  it('go up together when the view wants them, and alone', () => {
    const memory = new AheadMemory();
    const wanted = new Set(['15/1/0', '15/2/0']);
    expect(memory.arrivals(['15/5/0', '15/1/0', '15/2/0'], wanted, ring, 0)).toEqual({
      upload: ['15/1/0', '15/2/0'],
      drop: []
    });
  });

  it('else one, the soonest ahead first, and one ahead no longer is dropped', () => {
    const memory = new AheadMemory();
    expect(memory.arrivals(['15/9/0', '15/7/0', '15/6/0'], none, ring, 0)).toEqual({
      upload: ['15/6/0'],
      drop: ['15/9/0']
    });
  });

  it('one the view asked for and just left is kept, and counts as seen once loaded', () => {
    const memory = new AheadMemory();
    memory.seen('15/9/0', 0);
    expect(memory.arrivals(['15/9/0'], none, ring, 10)).toEqual({ upload: ['15/9/0'], drop: [] });
    expect([memory.loaded('15/9/0'), memory.loaded('15/5/0')]).toEqual([true, false]);
    expect([...memory.unseen]).toEqual(['15/5/0']);
  });
});
