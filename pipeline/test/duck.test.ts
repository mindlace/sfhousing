import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MAP_SQL_VARS } from '../config';
import { openDuck, runSqlFile } from '../lib/duck';

describe('openDuck', () => {
  it('loads spatial, sets SQL variables, transforms to EPSG:7131 and returns plain numbers', async () => {
    const db = await openDuck();
    const [r] = await db.all<{ x: number; y: number; n: number; v: number }>(
      `SELECT ST_X(p) x, ST_Y(p) y, 3::BIGINT n, getvariable('min_piece_m2') v FROM (SELECT ST_Transform(ST_Point(-122.4194, 37.7599), 'EPSG:4326', 'EPSG:7131', always_xy := true) p)`
    );
    db.close();
    expect(r.x).toBeCloseTo(50696.431, 2);
    expect(r.y).toBeCloseTo(25099.268, 2);
    expect(r.n).toBe(3);
    expect(r.v).toBe(2);
  });

  it('openDuck sets the shared variables and the ones given', async () => {
    const select = `SELECT getvariable('min_piece_m2') of_shared,
      getvariable('render_min_piece_m2') of_map, getvariable('tod_half_m') of_simulation`;
    const plain = await openDuck();
    const given = await openDuck({ vars: MAP_SQL_VARS });
    try {
      expect(await plain.all(select)).toEqual([
        { of_shared: 2, of_map: null, of_simulation: null }
      ]);
      expect(await given.all(select)).toEqual([
        { of_shared: 2, of_map: 0.25, of_simulation: null }
      ]);
    } finally {
      plain.close();
      given.close();
    }
  });
});

describe('runSqlFile', () => {
  it('refuses a file that reads a variable the database does not have', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'sfh-sql-')), '99_strips.sql');
    writeFileSync(
      file,
      `CREATE OR REPLACE TABLE strips AS SELECT 1 AS a
         WHERE 1 >= getvariable('render_min_piece_m2') AND 3 > getvariable( 'min_piece_m2' );`
    );
    const plain = await openDuck();
    const given = await openDuck({ vars: MAP_SQL_VARS });
    try {
      await expect(runSqlFile(plain, file)).rejects.toThrow(
        /99_strips\.sql reads SQL variables that are not set: render_min_piece_m2$/
      );
      expect(await plain.all('SELECT table_name FROM duckdb_tables()')).toEqual([]);
      await runSqlFile(given, file);
      expect(await given.all('SELECT a FROM strips')).toEqual([{ a: 1 }]);
    } finally {
      plain.close();
      given.close();
    }
  });
});
