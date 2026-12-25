import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { handOver, takeOver } from '../../groups/tables';
import { openDuck, type Duck } from '../../lib/duck';

const opened: Duck[] = [];
const open = async (): Promise<Duck> => {
  const db = await openDuck();
  opened.push(db);
  return db;
};
afterEach(() => {
  for (const db of opened.splice(0)) db.close();
});
const newFile = () => join(mkdtempSync(join(tmpdir(), 'sfh-tables-')), 'shared.duckdb');

/** The table's rows in the order it stores them, and its columns' names and types. */
async function dump(db: Duck): Promise<{ rows: string[]; columns: unknown[] }> {
  const rows = await db.all<{ line: string }>(
    `SELECT concat_ws('|', id, coalesce(name, 'null'), share::VARCHAR, heights::VARCHAR,
                      hex(ST_AsWKB(geom))) AS line FROM lots`
  );
  return { rows: rows.map((r) => r.line), columns: await db.all('DESCRIBE lots') };
}

describe('shared tables', () => {
  it('keeps rows, row order, column types and geometry', async () => {
    const from = await open();
    await from.run(`CREATE TABLE lots AS
      SELECT i::INTEGER AS id, CASE WHEN i % 7 = 0 THEN NULL ELSE 'lot ' || i END AS name,
             sqrt(i)::DOUBLE AS share, [i / 3, NULL, i::DOUBLE] AS heights,
             ST_Point(-122.4 + i / 1e6, 37.7 + i / 3e6)::GEOMETRY('EPSG:4326') AS geom
      FROM range(50000) t(i) ORDER BY hash(i)`);
    const file = newFile();
    await handOver(from, file, ['lots']);
    const to = await open();
    await takeOver(to, file, ['lots']);

    const original = await dump(from);
    expect(original.rows).toHaveLength(50_000);
    const first = original.rows.slice(0, 3).map((r) => r.split('|')[0]);
    expect(first).not.toEqual(['0', '1', '2']);
    expect(JSON.stringify(original.columns)).toContain('EPSG:4326');
    expect(await dump(to)).toEqual(original);
  });

  it('an undeclared shared table does not exist in the group', async () => {
    const from = await open();
    await from.run('CREATE TABLE lots AS SELECT 1 AS id; CREATE TABLE buildings AS SELECT 2 AS id');
    const file = newFile();
    await handOver(from, file, ['lots', 'buildings']);
    const db = await open();
    await takeOver(db, file, ['lots']);
    expect(await db.all('SELECT * FROM lots')).toEqual([{ id: 1 }]);
    await expect(db.all('SELECT * FROM buildings')).rejects.toThrow(/buildings/);
    expect(await db.all("SELECT * FROM duckdb_databases() WHERE path = '" + file + "'")).toEqual(
      []
    );
  });

  it('a table that is not there is an error, and leaves the file closed', async () => {
    const from = await open();
    await from.run('CREATE TABLE lots AS SELECT 1 AS id');
    await expect(handOver(from, newFile(), ['lots', 'streets'])).rejects.toThrow(/streets/);
    const file = newFile();
    await handOver(from, file, ['lots']);
    const to = await open();
    await expect(takeOver(to, file, ['streets'])).rejects.toThrow(/streets/);
    await takeOver(to, file, ['lots']);
    expect(await to.all('SELECT * FROM lots')).toEqual([{ id: 1 }]);
  });
});
