// The derived outlines as src_outlines, and what must hold of them before they are locked.
import { join } from 'node:path';
import { toGeoJson } from '../../geom.js';
import { createTableFromRows, runSqlFile, type CellValue, type Duck } from '../duck.js';
import type { Derived } from './derive.js';
import { cityHeightsSql } from './heights.js';
import { pieceBid, type RoofLeft } from './leftover.js';
import { OUTLINES_COLUMNS } from './mapped.js';
import { byText, loadShapes } from './shared-ground.js';

const OUTLINES_SQL = join(import.meta.dirname, '../../sql/35_outlines.sql');

export const sourceId = (from: RoofLeft['from']): string =>
  'city' in from ? from.city : from.overture;

/**
 * Fills src_outlines, a roof that nobody answered about as `unanswered`. Heights are matched where
 * the outlines stand. Corners kept to 1 mm can cross, so an outline is made valid here.
 */
export async function writeOutlines(db: Duck, { outlines, placed, roofs }: Derived): Promise<void> {
  const cityIds = [...placed.city.keys()].sort(byText);
  await loadShapes(
    db,
    'ot_city_shape',
    cityIds.map((id) => placed.city.get(id)!)
  );
  await createTableFromRows(
    db,
    'ot_city_id',
    [
      ['i', 'INTEGER'],
      ['id', 'VARCHAR']
    ],
    cityIds.map((id, i) => [i, id])
  );
  const rows: CellValue[][] = outlines.map((o) => {
    const move = placed.moves.get(o.bid);
    return [
      o.bid,
      o.source,
      o.why,
      JSON.stringify(o.cityIds),
      o.splitFrom,
      Math.round(o.cutM2 * 100) / 100,
      move?.dx ?? null,
      move?.dy ?? null,
      move?.source ?? null,
      o.geom && toGeoJson(o.geom)
    ];
  });
  for (const { from, under, piece, geom } of roofs.unanswered)
    rows.push([
      pieceBid(sourceId(from), piece),
      'unanswered',
      'no-answer',
      '[]',
      under,
      0,
      null,
      null,
      null,
      toGeoJson(geom)
    ]);
  await createTableFromRows(
    db,
    'ot_text',
    [
      ['bid', 'VARCHAR'],
      ['source', 'VARCHAR'],
      ['why', 'VARCHAR'],
      ['city_ids', 'VARCHAR'],
      ['split_from', 'VARCHAR'],
      ['cut_m2', 'DOUBLE'],
      ['dx', 'DOUBLE'],
      ['dy', 'DOUBLE'],
      ['shift_source', 'VARCHAR'],
      ['g', 'VARCHAR']
    ],
    rows
  );
  await db.run(`
    CREATE OR REPLACE TEMP TABLE ot_outline AS
      SELECT * EXCLUDE (g), CASE WHEN ST_IsValid(g) THEN g
        ELSE ST_CollectionExtract(ST_MakeValid(g), 3) END AS geom
      FROM (SELECT * REPLACE (ST_GeomFromGeoJSON(g) AS g) FROM ot_text);
    CREATE OR REPLACE TEMP TABLE ot_city AS
      SELECT c.mblr, c.sf16_bldgid, c.hgt_median_m, s.geom
      FROM ot_city_shape s JOIN ot_city_id k USING (i) JOIN ol_city c ON c.sf16_bldgid = k.id;
    CREATE OR REPLACE TEMP TABLE ot_drawn AS
      SELECT bid, geom FROM ot_outline WHERE geom IS NOT NULL AND source <> 'unanswered';
    CREATE OR REPLACE TABLE src_outlines(${OUTLINES_COLUMNS});
    INSERT INTO src_outlines BY NAME
      SELECT o.* REPLACE (o.city_ids::JSON::VARCHAR[] AS city_ids, ST_AsWKB(o.geom)::BLOB AS geom),
             h.city_height_m
      FROM ot_outline o LEFT JOIN (${cityHeightsSql('ot_drawn', 'ot_city')}) h USING (bid)
      ORDER BY o.bid;
    DROP TABLE ot_text; DROP TABLE ot_outline; DROP TABLE ot_city; DROP TABLE ot_drawn;
    DROP TABLE ot_city_shape; DROP TABLE ot_city_id`);
}

/** src_outlines as parquet. One thread and an ORDER BY: the same rows give the same bytes. */
export async function outlinesParquet(db: Duck, file: string): Promise<void> {
  await db.run('SET threads = 1');
  await db.run(
    `COPY (SELECT * FROM src_outlines ORDER BY bid) TO '${file.replaceAll("'", "''")}'
     (FORMAT parquet, COMPRESSION zstd)`
  );
}

/**
 * What is wrong with src_outlines, or null. It runs 35_outlines.sql on it, on a database where the
 * mapped outlines ran, so the rules are those of every later step; the outlines.* counts are left
 * in report_counts.
 */
export async function outlinesProblem(db: Duck): Promise<string | null> {
  const [twice] = await db.all<{ bid: string }>(
    'SELECT bid FROM src_outlines GROUP BY bid HAVING count(*) > 1 ORDER BY bid LIMIT 1'
  );
  if (twice) return `two outlines for ${twice.bid}`;
  const [empty] = await db.all<{ bid: string }>(`
    SELECT bid FROM src_outlines
    WHERE source <> 'none' AND (geom IS NULL OR ST_IsEmpty(ST_GeomFromWKB(geom)))
    ORDER BY bid LIMIT 1`);
  if (empty) return `no outline for ${empty.bid}`;
  const [strange] = await db.all<{ bid: string }>(`
    SELECT bid FROM src_outlines
    WHERE source NOT IN ('city-only', 'piece', 'unanswered')
      AND bid NOT IN (SELECT bid FROM buildings_mapped)
    ORDER BY bid LIMIT 1`);
  if (strange) return `an outline for ${strange.bid}, which is no building`;
  await db.run("DELETE FROM report_counts WHERE key LIKE 'outlines.%'");
  try {
    await runSqlFile(db, OUTLINES_SQL);
  } catch (error) {
    return (error as Error).message.split('\n')[0];
  }
  const pairs = await db.all<{ a: string; b: string }>('SELECT a, b FROM o_overlaps ORDER BY a, b');
  if (pairs.length === 0) return null;
  const named = pairs.slice(0, 5).map(({ a, b }) => `${a} and ${b}`);
  return `${pairs.length} pairs of outlines on the same ground: ${named.join(', ')}`;
}
