import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GROUND } from '../ground-config';
import type { Duck } from '../lib/duck';
import { gridBounds } from '../lib/ground/terrain';
import type { LockEntry } from '../lib/lock';
import { storeFile } from '../lib/raw';
import { OVERTURE_RELEASE } from './overture';

export const ROADS_ID = 'overture-roads';

const FILE = 'overture-roads.parquet';
const LICENSE = 'ODbL-1.0';

/**
 * Overture's road and rail segments whose box overlaps the ground grid, whole, ordered by id: what
 * the bridges are found from. A segment lists its connectors with their places along it, so the
 * connector file is not needed. The release stands alone: it need not be the buildings'. `db` must
 * have httpfs.
 */
export async function fetchOvertureRoads(
  release: string,
  rawDir: string,
  db: Duck
): Promise<LockEntry> {
  if (!OVERTURE_RELEASE.test(release)) throw new Error(`bad Overture release: ${release}`);
  const [west, south, east, north] = gridBounds(GROUND.grid);
  const glob = `s3://overturemaps-us-west-2/release/${release}/theme=transportation/type=segment/*`;
  const dir = mkdtempSync(join(tmpdir(), 'sfh-overture-roads-'));
  const out = join(dir, FILE);
  try {
    await db.run("SET s3_region='us-west-2'");
    await db.run(`COPY (
      SELECT id, subtype, class, subclass, subclass_rules, names.primary AS name, road_flags,
             rail_flags, level_rules, connectors, sources, geometry AS geom
      FROM read_parquet('${glob}', hive_partitioning=1)
      WHERE bbox.xmin <= ${east} AND bbox.xmax >= ${west}
        AND bbox.ymin <= ${north} AND bbox.ymax >= ${south}
      ORDER BY id
    ) TO '${out}' (FORMAT parquet, COMPRESSION zstd)`);
    const [r] = await db.all<{ n: number }>(`SELECT count(*) AS n FROM read_parquet('${out}')`);
    const [{ n: bare }] = await db.all<{ n: number }>(
      `SELECT count(*) AS n FROM read_parquet('${out}') WHERE coalesce(len(sources), 0) = 0`
    );
    if (bare > 0)
      throw new Error(
        `${ROADS_ID}: ${bare} segment${bare === 1 ? ' names' : 's name'} no source, so no licence`
      );
    // The label credits who the segments come from, and the entry states one licence for them all.
    const contributors = await db.all<{ dataset: string; license: string | null }>(
      `SELECT DISTINCT s.dataset AS dataset, s.license AS license
       FROM (SELECT unnest(sources) AS s FROM read_parquet('${out}')) ORDER BY ALL`
    );
    const other = contributors.find((c) => c.license !== LICENSE);
    if (other)
      throw new Error(`${ROADS_ID}: ${other.dataset} is under ${other.license}, not ${LICENSE}`);
    const file = await storeFile(rawDir, FILE, glob, out);
    return {
      id: ROADS_ID,
      files: [file],
      retrievedAt: new Date().toISOString(),
      upstreamVersion: release,
      rowCount: r.n,
      license: LICENSE,
      label: `Overture Maps Roads (${contributors.map((c) => c.dataset).join(', ')})`,
      homepage: 'https://overturemaps.org'
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
