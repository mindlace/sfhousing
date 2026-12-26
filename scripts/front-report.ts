// `npx tsx scripts/front-report.ts <lockPath> [--json]`: what the locked house fronts hold, read
// from the building-fronts artifact: the houses read and guessed, the buildings with no front by
// why, the records of each type, how often a hidden type is guessed right, the mix of types as read
// and as guessed, and the street sides by role; then, of the building-solids artifact, the houses
// drawn with a front and those that keep today's shape by why and type, the first ten named.
// `--json` prints the locked report alone. A report, never a gate. Exit 2 when it cannot run.
// (docs/dev/house-fronts.md)
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { sharedCache } from '../pipeline/lib/cache-root';
import { openDuck, type Duck } from '../pipeline/lib/duck';
import { FRONTS_ID, readFronts } from '../pipeline/lib/fronts/artifact';
import { reportLines } from '../pipeline/lib/fronts/report';
import { readLock, type Lock } from '../pipeline/lib/lock';
import { SOLIDS_ID, solidsFilesOf, solidsLockProblem } from '../pipeline/lib/solids/artifact';

const q = (s: string): string => `'${s.replaceAll("'", "''")}'`;
/** Buildings named for each reason and type. */
const NAMED = 10;

/** What the locked solids drew of the records: one line a count, then one a reason and type. */
async function drawnLines(db: Duck, lock: Lock, raw: RawFiles): Promise<string[]> {
  if (!lock.sources.some((s) => s.id === SOLIDS_ID))
    return [`no ${SOLIDS_ID}: run npm run pipeline -- solids`];
  const problem = solidsLockProblem(lock);
  if (problem) return [problem];
  const { fronts } = solidsFilesOf(lock, raw.rawDir, raw.byName)!;
  const rows = await db.all<{ type: string; reason: string | null; count: number; bids: string }>(`
    WITH houses AS (
      SELECT bid, any_value(type) AS type, any_value(fallback) AS reason
      FROM read_parquet(${q(fronts)}) GROUP BY bid)
    SELECT type, reason, count(*)::INTEGER AS count,
           array_to_string(list_slice(list(bid ORDER BY bid), 1, ${NAMED}), ' ') AS bids
    FROM houses GROUP BY type, reason ORDER BY reason, type`);
  const drawn = rows.filter((r) => r.reason === null);
  return [
    `fronts.drawn ${drawn.reduce((sum, r) => sum + r.count, 0)}`,
    ...drawn.map((r) => `fronts.drawn.${r.type} ${r.count}`),
    ...rows.flatMap((r) =>
      r.reason === null ? [] : [`fronts.fallback.${r.reason}.${r.type} ${r.count}: ${r.bids}`]
    )
  ];
}

interface RawFiles {
  rawDir: string;
  byName: boolean;
}

/** @param raw where the locked files are (default the shared cache, by hash) */
export async function main(
  argv: string[],
  raw: RawFiles = { rawDir: sharedCache().raw, byName: false }
): Promise<number> {
  const lockPath = argv.find((a) => !a.startsWith('--'));
  if (!lockPath || !existsSync(lockPath)) {
    console.error('usage: front-report.ts <lockPath> [--json]');
    return 2;
  }
  const db = await openDuck();
  try {
    const lock = readLock(lockPath);
    const fronts = await readFronts(db, lock, raw.rawDir, raw.byName);
    if (!fronts) {
      console.error(`no ${FRONTS_ID} in ${lockPath}: run npm run pipeline -- fronts`);
      return 2;
    }
    if (argv.includes('--json')) {
      console.log(JSON.stringify(fronts.report));
      return 0;
    }
    const sides = [...fronts.sides.values()].flat();
    for (const line of reportLines(fronts.report, fronts.records.values())) console.log(line);
    for (const role of ['main', 'corner', 'other'])
      console.log(`fronts.sides.${role} ${sides.filter((s) => s.role === role).length}`);
    for (const line of await drawnLines(db, lock, raw)) console.log(line);
    return 0;
  } finally {
    db.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(2);
    }
  );
