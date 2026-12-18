import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { openDuck } from '../../pipeline/lib/duck';
import type { Ring } from '../geom/frame';
import { CannotRun } from '../lib/cannot-run';
import { coverage, parseSizes, readTileIndex, withSizes } from './look';

function box(x0: number, y0: number, x1: number, y1: number): Ring {
  return [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1]
  ];
}

const TILE_A = { name: 'a.tif', bytes: 1000, ring7131: box(0, 0, 100, 100) };
const TILE_B = { name: 'b.tif', bytes: null, ring7131: box(90, 0, 200, 100) };
const TILE_FAR = { name: 'far.tif', bytes: 5, ring7131: box(1000, 1000, 1100, 1100) };

describe('coverage', () => {
  const lots = [
    { id: 'in-a', outer7131: box(10, 10, 20, 20) },
    { id: 'in-a-and-b', outer7131: box(92, 10, 98, 20) },
    { id: 'in-b', outer7131: box(150, 10, 160, 20) },
    { id: 'outside', outer7131: box(300, 10, 310, 20) },
    { id: 'on-edge', outer7131: box(60, 10, 100, 20) },
    { id: 'across-edge', outer7131: box(195, 10, 205, 20) }
  ];

  it('counts a lot covered only when one tile holds all of it', () => {
    // in-a (A), in-a-and-b (A and B) and in-b (B) are held. outside has no tile; on-edge has a
    // side on A's edge x = 100 and a corner outside B (x = 60); across-edge is cut by B's edge.
    const result = coverage(lots, [TILE_A, TILE_B]);
    expect(result.of).toBe(6);
    expect(result.covered).toBe(3);
    expect(result.share).toBeCloseTo(0.5, 12);
  });

  it('does not count a lot lying on a tile edge or cut by one', () => {
    const edgeOnly = coverage(
      [
        { id: 'touching', outer7131: box(90, 10, 100, 20) },
        { id: 'cut', outer7131: box(95, 10, 105, 20) }
      ],
      [TILE_A]
    );
    expect(edgeOnly.covered).toBe(0);
    expect(edgeOnly.share).toBe(0);
    expect(edgeOnly.tiles).toEqual([]);
  });

  it('counts a lot held by two tiles once and lists both tiles', () => {
    const result = coverage([lots[1]], [TILE_A, TILE_B]);
    expect(result.covered).toBe(1);
    expect(result.of).toBe(1);
    expect(result.tiles).toEqual([
      { name: 'a.tif', bytes: 1000, lots: 1 },
      { name: 'b.tif', bytes: null, lots: 1 }
    ]);
  });

  it('lists only tiles that cover a lot, with their sizes, and keeps a missing size null', () => {
    const result = coverage(lots, [TILE_FAR, TILE_B, TILE_A]);
    expect(result.tiles).toEqual([
      { name: 'a.tif', bytes: 1000, lots: 2 },
      { name: 'b.tif', bytes: null, lots: 2 }
    ]);
  });

  it('has a share of 0 for no lots', () => {
    expect(coverage([], [TILE_A])).toEqual({ covered: 0, of: 0, share: 0, tiles: [] });
  });
});

describe('readTileIndex', () => {
  it('reads a GeoJSON index already in EPSG:7131, with names from the URL and sizes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tile-index-'));
    const file = join(dir, 'index.geojson');
    const crs = { type: 'name', properties: { name: 'urn:ogc:def:crs:EPSG::7131' } };
    const feature = (url: string, size: number | null, r: Ring) => ({
      type: 'Feature',
      properties: { URL: url, size },
      geometry: { type: 'Polygon', coordinates: [[...r, r[0]]] }
    });
    writeFileSync(
      file,
      JSON.stringify({
        type: 'FeatureCollection',
        crs,
        features: [
          feature('https://example.test/data/1e2n.tif', 2048, box(1000, 2000, 4000, 5000)),
          feature('https://example.test/data/3e4n.tif', null, box(4000, 2000, 7000, 5000))
        ]
      })
    );
    const tiles = await readTileIndex(file);
    expect(tiles.map((t) => [t.name, t.bytes])).toEqual([
      ['1e2n.tif', 2048],
      ['3e4n.tif', null]
    ]);
    const xs = tiles[0].ring7131.map((p) => p[0]).sort((a, b) => a - b);
    const ys = tiles[0].ring7131.map((p) => p[1]).sort((a, b) => a - b);
    expect([xs[0], xs[xs.length - 1], ys[0], ys[ys.length - 1]]).toEqual([1000, 4000, 2000, 5000]);
  });

  it('turns a shapefile outline in another projection (EPSG:6339) into EPSG:7131', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tile-index-'));
    const file = join(dir, 'tiles.shp');
    // Four corners around City Hall by longitude and latitude. The shapefile holds them in
    // EPSG:6339; the expected EPSG:7131 positions come straight from longitude and latitude,
    // not through the reader, so a missing or swapped transform cannot pass.
    const corners: [number, number][] = [
      [-122.425, 37.775],
      [-122.41, 37.775],
      [-122.41, 37.785],
      [-122.425, 37.785]
    ];
    const wkt = `POLYGON((${[...corners, corners[0]].map((p) => p.join(' ')).join(',')}))`;
    const db = await openDuck();
    let expected: Ring;
    try {
      await db.run(
        `COPY (SELECT 'x.tif' AS name, 1000 AS bytes, ST_Transform(ST_GeomFromText('${wkt}'), 'EPSG:4326', 'EPSG:6339', always_xy := true) AS geom) ` +
          `TO '${file}' (FORMAT GDAL, DRIVER 'ESRI Shapefile', SRS 'EPSG:6339')`
      );
      expected = [];
      for (const [lng, lat] of corners) {
        const [row] = await db.all<{ x: number; y: number }>(
          `WITH p AS (SELECT ST_Transform(ST_Point(${lng}, ${lat}), 'EPSG:4326', 'EPSG:7131', always_xy := true) AS g) ` +
            `SELECT ST_X(g) AS x, ST_Y(g) AS y FROM p`
        );
        expected.push([row.x, row.y]);
      }
    } finally {
      db.close();
    }
    // City Hall is a few km from the EPSG:7131 origin, nowhere near EPSG:6339's 550,000 m.
    expect(Math.abs(expected[0][0])).toBeLessThan(100000);
    const [tile] = await readTileIndex(file);
    expect(tile.name).toBe('x.tif');
    expect(tile.bytes).toBe(1000);
    expect(tile.ring7131).toHaveLength(4);
    // The systems are rotated against each other, so match each corner to its nearest.
    for (const corner of expected) {
      const nearest = Math.min(
        ...tile.ring7131.map((p) => Math.hypot(p[0] - corner[0], p[1] - corner[1]))
      );
      expect(nearest).toBeLessThan(0.01);
    }
  });

  function geojsonIndex(properties: Record<string, unknown>[]): string {
    const dir = mkdtempSync(join(tmpdir(), 'tile-index-'));
    const file = join(dir, 'index.geojson');
    writeFileSync(
      file,
      JSON.stringify({
        type: 'FeatureCollection',
        crs: { type: 'name', properties: { name: 'urn:ogc:def:crs:EPSG::7131' } },
        features: properties.map((props, i) => ({
          type: 'Feature',
          properties: props,
          geometry: {
            type: 'Polygon',
            coordinates: [[...box(i * 10, 0, i * 10 + 5, 5), [i * 10, 0]]]
          }
        }))
      })
    );
    return file;
  }

  it('refuses an index with no tile name column, listing the columns it has', async () => {
    const file = geojsonIndex([{ foo: 'a', width: 3000 }]);
    const error = await readTileIndex(file).then(
      () => null,
      (e: unknown) => e
    );
    expect(error).toBeInstanceOf(CannotRun);
    expect((error as Error).message).toContain('foo');
    expect((error as Error).message).toContain('width');
  });

  it('refuses a tile with no name when others have one', async () => {
    const file = geojsonIndex([{ url: 'https://example.test/a.tif' }, { url: null }]);
    await expect(readTileIndex(file)).rejects.toBeInstanceOf(CannotRun);
  });

  it('takes an empty size as no size, not 0, and warns when no tile has a size', async () => {
    const warn = vi.spyOn(console, 'error').mockImplementation(() => {});
    const file = geojsonIndex([
      { url: 'https://example.test/a.tif', size: '' },
      { url: 'https://example.test/b.tif', other: 1 }
    ]);
    const tiles = await readTileIndex(file);
    expect(tiles.map((t) => t.bytes)).toEqual([null, null]);
    const text = warn.mock.calls.map((c) => String(c[0])).join('\n');
    expect(text).toContain('no tile has a size');
    expect(text).toContain('url');
    warn.mockRestore();
  });

  it('does not warn when some tile has a size', async () => {
    const warn = vi.spyOn(console, 'error').mockImplementation(() => {});
    const file = geojsonIndex([{ url: 'https://example.test/a.tif', size: 12 }]);
    const tiles = await readTileIndex(file);
    expect(tiles[0].bytes).toBe(12);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('sizes from a side file', () => {
  it('reads a name and bytes per line, skipping blank lines and # comments', () => {
    const sizes = parseSizes('# 2022\na.tif 1000\n\nb.tif\t2500\n');
    expect([...sizes]).toEqual([
      ['a.tif', 1000],
      ['b.tif', 2500]
    ]);
  });

  it('refuses a line without a whole number of bytes', () => {
    expect(() => parseSizes('a.tif big')).toThrow(CannotRun);
    expect(() => parseSizes('a.tif')).toThrow(CannotRun);
    expect(() => parseSizes('a.tif -5')).toThrow(CannotRun);
  });

  it('gives each tile its size by name and leaves a tile the file does not name as it was', () => {
    const sized = withSizes([TILE_A, TILE_B], new Map([['b.tif', 77]]));
    expect(sized.map((t) => [t.name, t.bytes])).toEqual([
      ['a.tif', 1000],
      ['b.tif', 77]
    ]);
  });
});
