import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { LockEntry } from '../../pipeline/lib/lock';
import { storeBytes } from '../../pipeline/lib/raw';
import { CannotRun } from '../lib/cannot-run';
import { readLotRows, readOutlines } from './file';

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function entryOf(pages: string[], ext: string): { entry: LockEntry; rawDir: string } {
  const rawDir = mkdtempSync(join(tmpdir(), 'lots-file-'));
  dirs.push(rawDir);
  const files = pages.map((p, i) =>
    storeBytes(rawDir, `page-${i}.${ext}`, `fixture:${i}`, Buffer.from(p))
  );
  const entry: LockEntry = {
    id: 'x',
    files,
    retrievedAt: '2026-12-04T00:00:00Z',
    upstreamVersion: 'f',
    rowCount: 0,
    license: 'f',
    homepage: 'f'
  };
  return { entry, rawDir };
}

const HEAD =
  'mapblklot,blklot,active,zoning_code,date_rec_add,date_rec_drop,centroid_latitude,centroid_longitude';

describe('readLotRows', () => {
  it('reads rows across pages and refuses a page that lacks a column, naming it', async () => {
    const { entry, rawDir } = entryOf(
      [
        `${HEAD}\n0001001,0001001,true,RH-1,,,37.7,-122.4\n0001001,0001002,true,RH-1,,,37.71,-122.41\n`,
        `${HEAD}\n0002001,0002009,false,,,,37.72,-122.42\n0003001,0003001,true,,,,,\n`
      ],
      'csv'
    );
    const rows = await readLotRows(entry, rawDir);
    expect(rows).toHaveLength(4);
    expect(rows[1]).toEqual({
      blklot: '0001002',
      mapblklot: '0001001',
      active: true,
      lon: -122.41,
      lat: 37.71
    });
    expect(rows[2].active).toBe(false);
    expect(rows[3]).toMatchObject({ lon: null, lat: null });

    const bad = entryOf(['mapblklot,blklot,active\n0001001,0001001,true\n'], 'csv');
    const p = readLotRows(bad.entry, bad.rawDir);
    await expect(p).rejects.toBeInstanceOf(CannotRun);
    await expect(p).rejects.toThrow(/centroid_latitude/);
  });
});

const sq = (x0: number, y0: number, x1: number, y1: number): number[][] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
  [x0, y0]
];
const feature = (
  blklot: string,
  mapblklot: string,
  coordinates: number[][][][] | null
): object => ({
  type: 'Feature',
  properties: { mapblklot, blklot, active: 'true' },
  geometry: coordinates === null ? null : { type: 'MultiPolygon', coordinates }
});
const page = (...fs: object[]): string =>
  JSON.stringify({ type: 'FeatureCollection', features: fs });

describe('readOutlines', () => {
  it('counts a feature with no geometry and leaves it out', () => {
    const { entry, rawDir } = entryOf(
      [
        page(feature('0001001', '0001001', [[sq(0, 0, 1, 1)]])),
        page(feature('0002001', '0002001', null))
      ],
      'geojson'
    );
    const r = readOutlines(entry, rawDir);
    expect(r.noGeometry).toBe(1);
    expect(r.outlines).toHaveLength(1);
    expect(r.outlines[0]).toMatchObject({
      blklot: '0001001',
      mapblklot: '0001001',
      bbox: [0, 0, 1, 1]
    });
  });

  it("keeps each polygon's holes", () => {
    const { entry, rawDir } = entryOf(
      [
        page(
          feature('0001001', '0001001', [[sq(0, 0, 10, 10), sq(4, 4, 6, 6)], [sq(20, 0, 30, 10)]])
        )
      ],
      'geojson'
    );
    const [o] = readOutlines(entry, rawDir).outlines;
    expect(o.polygons).toHaveLength(2);
    expect(o.polygons[0]).toHaveLength(2);
    expect(o.polygons[0][1]).toEqual([4, 4, 6, 4, 6, 6, 4, 6, 4, 4]);
    expect(o.bbox).toEqual([0, 0, 30, 10]);
  });
});
