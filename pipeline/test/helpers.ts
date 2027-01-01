import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDuck, type Duck } from '../lib/duck';
import { FREEWAY_LAND_JSON, MAP_SQL_VARS, SIMULATION_SQL_VARS } from '../config';
import { readFreewayLandSet } from '../lib/freeway-land';
import { readLock, verifyRaw } from '../lib/lock';
import { loadOutlines } from '../lib/outlines/artifact';
import { loadRoadLotInputs, readRoadLots, ROAD_LOTS_JSON } from '../lib/road-lots';
import { loadCensus, normaliseCensus } from '../sources/census';
import { SOURCE_IDS, loadNormalised, normaliseAll } from '../sources/normalise';
import { loadAddresses } from '../sources/normalise-addresses';
import { loadSimulationSources, normaliseSimulationSources } from '../sources/normalise-simulation';
import { SB79_EXEMPTIONS_CSV } from '../sources/sfbos';

export const MINI = 'pipeline/test/fixtures/mini';

/**
 * scenario.* report counts superseded by T14 counts (scenario-data spec §4.10 "Superseded by T14
 * counts"): no build may write them.
 */
export const SUPERSEDED_SCENARIO_COUNTS = [
  'scenario.roll.stories_implausible',
  'scenario.roll.units_implausible',
  'scenario.density_cap.rule.split',
  'scenario.density_cap.rule.split_hostable',
  'scenario.density_cap.rule.generic_nc',
  'scenario.density_cap.rule.generic_nc_hostable',
  'scenario.yield.nonmonotone',
  'scenario.yield.zero_hostable_eligible'
];

let memo: Promise<Duck> | undefined;

/**
 * A database with both groups' SQL variables, every mini source normalised and loaded and the
 * mini's chosen outlines, then (unless `roadLotInputs` is false) the fixture's road-lot inputs: the
 * freeway-land catalog and the road-lots override file. Not memoised.
 */
export async function openMiniDuck(opts: { roadLotInputs?: boolean } = {}): Promise<Duck> {
  const lock = readLock(path.join(MINI, 'sources.lock.json'));
  const rawDir = path.join(MINI, 'raw');
  // Raw files are read by name, but still verified against the lock's sha256 (as `build` does).
  const bad = await verifyRaw(lock, rawDir, { byName: true });
  if (bad.length > 0) {
    throw new Error(`mini fixture out of date (re-run make-fixture.ts): ${bad.join('; ')}`);
  }
  const normDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfh-mini-norm-'));
  const db = await openDuck({ vars: { ...SIMULATION_SQL_VARS, ...MAP_SQL_VARS } });
  await normaliseAll(db, lock, rawDir, normDir, { byName: true, ids: SOURCE_IDS });
  await loadNormalised(db, normDir, SOURCE_IDS);
  await loadOutlines(db, lock, rawDir, true);
  await loadAddresses(db, lock, rawDir, normDir, true);
  await normaliseSimulationSources(db, lock, rawDir, normDir, {
    byName: true,
    exemptionsCsv: SB79_EXEMPTIONS_CSV.fixture
  });
  await loadSimulationSources(db, normDir);
  await normaliseCensus(db, lock, rawDir, normDir, true);
  await loadCensus(db, normDir);
  if (opts.roadLotInputs ?? true) {
    await loadRoadLotInputs(
      db,
      readFreewayLandSet(FREEWAY_LAND_JSON.fixture),
      readRoadLots(ROAD_LOTS_JSON.fixture)
    );
  }
  return db;
}

/** openMiniDuck() with the fixture's road-lot inputs, memoised per file. */
export function miniDuck(): Promise<Duck> {
  memo ??= openMiniDuck();
  return memo;
}

/** The rows of a parquet file (a fits.parquet), `columns` of those matching `where`, by bid. */
export async function parquetRows(
  file: string,
  columns: string,
  where = 'true'
): Promise<Record<string, unknown>[]> {
  const db = await openDuck();
  try {
    return await db.all(
      `SELECT ${columns} FROM read_parquet('${file}') WHERE ${where} ORDER BY bid`
    );
  } finally {
    db.close();
  }
}
