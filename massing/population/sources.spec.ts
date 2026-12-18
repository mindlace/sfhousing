import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDuck, type Duck } from '../../pipeline/lib/duck';
import { groupOf } from './sample';
import { polygonsOfGeoJson, writeLotAreas } from './sources';

let db: Duck;
beforeEach(async () => {
  db = await openDuck();
});
afterEach(() => db.close());

describe('lot rows', () => {
  it('takes the block the build uses from the lot id, letter suffixes included', async () => {
    const square = `ST_GeomFromText('POLYGON((0 0, 10 0, 10 10, 0 10, 0 0))')`;
    const ids = ['0824001', '0824002D', '0026T001', '0026001', '3702A002'];
    await db.run(`CREATE TABLE parcels AS SELECT * FROM (VALUES
      ${ids.map((id) => `('${id}', ${square})`).join(', ')}) AS t(id, geom)`);
    await writeLotAreas(db);
    const rows = await db.all<{ id: string; block: string; area_m2: number }>(
      'SELECT id, block, area_m2 FROM lot_areas ORDER BY id'
    );
    expect(rows.map((r) => [r.id, r.block])).toEqual([
      ['0026001', '0026'],
      ['0026T001', '0026T'],
      ['0824001', '0824'],
      ['0824002D', '0824'],
      ['3702A002', '3702A']
    ]);
    expect(rows.every((r) => r.area_m2 === 100)).toBe(true);
    // a lot letter is not a block letter: 0824002D shares 0824001's group
    expect(groupOf(rows[3].block)).toBe(groupOf(rows[2].block));
  });
});

describe('GeoJSON polygons', () => {
  it('counts a polygon dropped for too few points', () => {
    const faults: Record<string, number> = {};
    const text = JSON.stringify({
      type: 'MultiPolygon',
      coordinates: [
        [
          [
            [0, 0],
            [4, 0],
            [4, 4],
            [0, 0]
          ]
        ],
        [
          [
            [9, 9],
            [9, 9],
            [10, 9],
            [9, 9]
          ]
        ]
      ]
    });
    expect(polygonsOfGeoJson(text, faults)).toEqual([
      [
        [
          [0, 0],
          [4, 0],
          [4, 4]
        ]
      ]
    ]);
    expect(faults).toEqual({ 'geometry.too-few-points': 1 });
  });
});
