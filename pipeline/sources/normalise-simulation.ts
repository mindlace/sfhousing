// The sources only the simulation reads, beside the census ones (census.ts): height districts,
// historic status and the SB 79 exemptions. Apart from normalise.ts, so that an edit here leaves
// the map's key alone.
import path from 'node:path';
import type { Duck } from '../lib/duck';
import { rawPath, type Lock } from '../lib/lock';
import { columnsOf, q, readCsvPages, readPages, sel, txt, writeParquet } from './normalise';
import { normaliseSfbosExemptions } from './sfbos';

/** Source -> src_ table. */
const TABLES = {
  'datasf-height-bulk': 'src_height_bulk',
  'datasf-historic-status': 'src_historic',
  'sfbos-sb79-exemptions': 'src_sb79_exempt'
} as const;
export type SimulationSourceId = keyof typeof TABLES;
export const SIMULATION_SOURCE_IDS = Object.keys(TABLES) as SimulationSourceId[];

async function normaliseOne(
  db: Duck,
  id: SimulationSourceId,
  rawFiles: string[],
  outParquet: string,
  exemptionsCsv: string | undefined
): Promise<number> {
  switch (id) {
    case 'datasf-height-bulk': {
      const pages = readPages(rawFiles);
      const cols = await columnsOf(db, pages);
      // Height strings stay verbatim: parseHeightDistrict (spec §4.2) normalises them.
      const select = `SELECT ${sel(cols, 'height', 'VARCHAR')},
        ${sel(cols, 'gen_hght', 'VARCHAR')}, geom
        FROM (${pages}) ORDER BY height, gen_hght, ST_AsHEXWKB(geom)`;
      return writeParquet(db, select, outParquet);
    }
    case 'datasf-historic-status': {
      const pages = readCsvPages(rawFiles);
      const cols = await columnsOf(db, pages);
      // Codes stay verbatim (`A*` included); the policy step ranks them.
      const select = `SELECT ${txt(cols, 'apn', true)}, ${txt(cols, 'ceqacode')},
        ${txt(cols, 'ceqacodea10a11')}
        FROM (${pages}) ORDER BY ALL`;
      return writeParquet(db, select, outParquet);
    }
    case 'sfbos-sb79-exemptions':
      return normaliseSfbosExemptions(db, rawFiles, outParquet, exemptionsCsv);
  }
}

/**
 * Normalise the lock's `SIMULATION_SOURCE_IDS` into `<normDir>/<id>.parquet`; row counts by id.
 * `exemptionsCsv` is the SB 79 exemption transcription (default the vendored live one).
 */
export async function normaliseSimulationSources(
  db: Duck,
  lock: Lock,
  rawDir: string,
  normDir: string,
  opts: { byName?: boolean; exemptionsCsv?: string } = {}
): Promise<Record<SimulationSourceId, number>> {
  const rows: Partial<Record<SimulationSourceId, number>> = {};
  for (const id of SIMULATION_SOURCE_IDS) {
    const entry = lock.sources.find((s) => s.id === id);
    if (!entry) throw new Error(`lock has no entry for ${id}`);
    const files = entry.files.map((f) => path.resolve(rawPath(rawDir, f, opts.byName)));
    const out = path.join(normDir, `${id}.parquet`);
    rows[id] = await normaliseOne(db, id, files, out, opts.exemptionsCsv);
  }
  return rows as Record<SimulationSourceId, number>;
}

/** CREATE TABLE src_* from each parquet `normaliseSimulationSources` wrote. */
export async function loadSimulationSources(db: Duck, normDir: string): Promise<void> {
  for (const id of SIMULATION_SOURCE_IDS) {
    const file = path.join(normDir, `${id}.parquet`);
    await db.run(`CREATE OR REPLACE TABLE ${TABLES[id]} AS SELECT * FROM read_parquet(${q(file)})`);
  }
}
