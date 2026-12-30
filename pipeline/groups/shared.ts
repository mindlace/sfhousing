// The part of the build both groups start from: the shared sources normalised, and the SQL that
// makes parcels, buildings and their attributes. Hands the tables it is asked for to a file.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { FREEWAY_LAND_JSON } from '../config/shared';
import { BuildError } from '../lib/build-error';
import { openDuck } from '../lib/duck';
import { readFreewayLandSet } from '../lib/freeway-land';
import { loadOutlines } from '../lib/outlines/artifact';
import { Report } from '../lib/report';
import { loadRoadLotInputs, readRoadLots, ROAD_LOTS_JSON, roadLotProblems } from '../lib/road-lots';
import { runSql } from '../lib/sql';
import { SOURCE_IDS, loadNormalised, normaliseAll } from '../sources/normalise';
import { SHARED } from './declare/shared';
import type { GroupInput, SharedPart } from './part';
import { handOver, sqlCounts } from './tables';

export interface SharedInput extends Omit<GroupInput, 'outDir' | 'workingDir'> {
  /** The tables to hand over: those the groups declare. */
  tables: readonly string[];
}

export async function runShared(i: SharedInput): Promise<SharedPart> {
  const report = new Report();
  mkdirSync(i.scratch, { recursive: true });
  const db = await openDuck();
  try {
    await report.time('normalise', async () => {
      const norm = join(i.scratch, 'norm');
      const ids = SOURCE_IDS.filter((id) => SHARED.sources.includes(id));
      await normaliseAll(db, i.lock, i.rawDir, norm, { byName: i.byName, ids });
      await loadNormalised(db, norm, ids);
      await loadOutlines(db, i.lock, i.rawDir, i.byName);
    });
    // 55_road_lots.sql reads the freeway land too: catalog land is never road-like.
    await loadRoadLotInputs(
      db,
      readFreewayLandSet(FREEWAY_LAND_JSON[i.mode]),
      readRoadLots(ROAD_LOTS_JSON[i.mode])
    );
    await report.time('sql', () => runSql(db));
    // The override file is checked against the raw rule's output of this build.
    const roadProblems = await roadLotProblems(db);
    if (roadProblems.length > 0) throw new BuildError(`road lots: ${roadProblems.join('; ')}`);
    await report.time('hand-over', () => handOver(db, i.tablesFile, i.tables));
    return {
      counts: await sqlCounts(db),
      warnings: report.warnings,
      timings: report.timings
    };
  } finally {
    db.close();
  }
}
