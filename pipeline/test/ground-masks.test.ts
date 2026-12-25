import type { VectorTile } from '@mapbox/vector-tile';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { maskTile, maskTiles, type MaskTile } from '../lib/ground/masks';
import { tileBounds } from '../sources/land';

const BASEMAP = path.join(import.meta.dirname, 'fixtures/mini/raw/protomaps-basemap.pmtiles');
const TILES = [
  { x: 5240, y: 12667 },
  { x: 5241, y: 12667 }
];
/** How far past its tile a polygon may be drawn, as a share of the tile: 8 of 256, and a little. */
const BUFFER = 8.1 / 256;

const square = (x0: number, y0: number, side: number) => [
  [x0, y0],
  [x0 + side, y0],
  [x0 + side, y0 + side],
  [x0, y0 + side],
  [x0, y0]
];
const feature = (kind: string, geometry: object, type = 3) => ({
  type,
  properties: { kind },
  toGeoJSON: () => ({ type: 'Feature', properties: { kind }, geometry })
});
const layer = (features: ReturnType<typeof feature>[]) => ({
  length: features.length,
  feature: (i: number) => features[i]
});
const polygon = (...coordinates: number[][][]) => ({ type: 'Polygon', coordinates });
const tileOf = (layers: Record<string, ReturnType<typeof layer>>) =>
  ({ layers }) as unknown as Pick<VectorTile, 'layers'>;

describe('ground masks', () => {
  it('reads the land of the mini basemap, each ring inside its tile and its buffer', async () => {
    const got = await maskTiles(BASEMAP, TILES);
    expect(got.map(({ x, y }) => ({ x, y }))).toEqual(TILES);
    for (const tile of got) {
      expect(tile.land.length).toBeGreaterThan(0);
      const [w, s, e, n] = tileBounds(15, tile.x, tile.y);
      const [dx, dy] = [(e - w) * BUFFER, (n - s) * BUFFER];
      const points = [tile.land, tile.piers, tile.lakes].flat(3);
      expect(points.every(([lng]) => lng >= w - dx && lng <= e + dx)).toBe(true);
      expect(points.every(([, lat]) => lat >= s - dy && lat <= n + dy)).toBe(true);
    }
  });

  it('takes water and basin as lakes, and no other water', () => {
    const kinds = ['ocean', 'water', 'basin', 'swimming_pool', 'dock'];
    const water = layer(kinds.map((kind, i) => feature(kind, polygon(square(i, 0, 1)))));
    const got = maskTile(tileOf({ water }), 5240, 12667);
    expect(got.lakes.map((rings) => rings[0][0][0])).toEqual([1, 2]);
    expect(got).toMatchObject({ x: 5240, y: 12667, land: [], piers: [] });
  });

  it('takes a lake drawn as a line or a point for none', () => {
    const line = { type: 'LineString', coordinates: square(0, 0, 1) };
    const water = layer([feature('water', line, 2)]);
    expect(maskTile(tileOf({ water }), 5240, 12667).lakes).toEqual([]);
  });

  it('splits a multipolygon into polygons and keeps the holes', () => {
    const holed = [square(0, 0, 9), square(3, 3, 1)];
    const both = { type: 'MultiPolygon', coordinates: [holed, [square(20, 0, 1)]] };
    const got: MaskTile = maskTile(
      tileOf({
        earth: layer([feature('earth', both)]),
        landuse: layer([feature('pier', polygon(square(5, 5, 1))), feature('park', polygon())])
      }),
      5240,
      12667
    );
    expect(got.land).toEqual([holed, [square(20, 0, 1)]]);
    expect(got.piers).toEqual([[square(5, 5, 1)]]);
  });

  it('reads the tiles of another zoom', async () => {
    const at = { x: 5240 >> 5, y: 12667 >> 5 };
    const [got, ...rest] = await maskTiles(BASEMAP, [at], 10);
    expect(rest).toEqual([]);
    expect(got).toMatchObject(at);
    const [w, s, e, n] = tileBounds(10, at.x, at.y);
    const points = got.land.flat(2);
    expect(points.length).toBeGreaterThan(0);
    const [dx, dy] = [(e - w) * BUFFER, (n - s) * BUFFER];
    expect(points.every(([lng]) => lng >= w - dx && lng <= e + dx)).toBe(true);
    expect(points.every(([, lat]) => lat >= s - dy && lat <= n + dy)).toBe(true);
  });

  it('leaves out a tile the basemap does not have', async () => {
    const got = await maskTiles(BASEMAP, [TILES[0], { x: 0, y: 0 }]);
    expect(got.map((t) => t.x)).toEqual([5240]);
  });
});
