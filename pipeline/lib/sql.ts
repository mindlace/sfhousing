import path from 'node:path';
import { config } from '../config/shared';
import { runSqlFile, type Duck } from './duck';
import { writeMappedOutlines } from './outlines/mapped';
import { createQualityTables } from './quality-tables';
import { ensureRoadLotInputs } from './road-lots';

export const SQL_FILES = [
  '05_macros.sql',
  '10_parcels.sql',
  '20_landuse.sql',
  '30_buildings.sql',
  '35_outlines.sql',
  '40_heights.sql',
  '45_land.sql',
  '50_clip.sql',
  '55_road_lots.sql',
  '60_attributes.sql',
  '70_export.sql'
];

/** The first file that reads src_outlines. */
const OUTLINES_SQL = '35_outlines.sql';

const SQL_DIR = path.resolve(import.meta.dirname, '../sql');

/**
 * Reset report_counts, create the quality tables if they are missing (45_land.sql tallies into
 * them), rewrite the road-lot word list and create its empty inputs when absent
 * (55_road_lots.sql; `loadRoadLotInputs` fills them), then run the SQL files in order, up to and
 * including `upTo`.
 *
 * 35_outlines.sql reads src_outlines. `'loaded'`: the chosen outlines the caller put there;
 * `'mapped'`: every outline as Overture has it, unmoved, with heights matched there. Such a run
 * drops the table at its end, so that no later run takes it for a choice.
 */
export async function runSql(
  db: Duck,
  upTo?: string,
  outlines: 'loaded' | 'mapped' = 'loaded'
): Promise<void> {
  // 30_buildings_datasf.sql (spec §4.6 fallback) is only needed after a V5 failure: not built in M1.
  if (config.renderSource === 'datasf')
    throw new Error("renderSource 'datasf' fallback not implemented");
  const last = upTo === undefined ? SQL_FILES.length - 1 : SQL_FILES.indexOf(upTo);
  if (last < 0) throw new Error(`unknown SQL file: ${upTo}`);
  const files = SQL_FILES.slice(0, last + 1);
  if (outlines === 'loaded' && files.includes(OUTLINES_SQL)) {
    const loaded = await db.all("SELECT 1 FROM duckdb_tables() WHERE table_name = 'src_outlines'");
    if (loaded.length === 0) throw new Error('no chosen outlines are loaded');
  }
  await db.run('CREATE OR REPLACE TABLE report_counts(key VARCHAR, value DOUBLE)');
  await createQualityTables(db);
  await ensureRoadLotInputs(db);
  for (const f of files) {
    if (f === OUTLINES_SQL && outlines === 'mapped') await writeMappedOutlines(db);
    await runSqlFile(db, path.join(SQL_DIR, f));
  }
  if (outlines === 'mapped') await db.run('DROP TABLE IF EXISTS src_outlines');
}
