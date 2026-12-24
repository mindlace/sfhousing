// `npx tsx scripts/front-report.ts <lockPath> [--json]`: what the locked house fronts hold, read
// from the building-fronts artifact: the houses read and guessed, the buildings with no front by
// why, the records of each type, how often a hidden type is guessed right, the mix of types as read
// and as guessed, and the street sides by role. `--json` prints the locked report alone. A report,
// never a gate. Exit 2 when it cannot run. (docs/dev/house-fronts.md)
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { sharedCache } from '../pipeline/lib/cache-root';
import { openDuck } from '../pipeline/lib/duck';
import { FRONTS_ID, readFronts } from '../pipeline/lib/fronts/artifact';
import { reportLines } from '../pipeline/lib/fronts/report';
import { readLock } from '../pipeline/lib/lock';

/** @param raw where the locked files are (default the shared cache, by hash) */
export async function main(
  argv: string[],
  raw: { rawDir: string; byName: boolean } = { rawDir: sharedCache().raw, byName: false }
): Promise<number> {
  const lockPath = argv.find((a) => !a.startsWith('--'));
  if (!lockPath || !existsSync(lockPath)) {
    console.error('usage: front-report.ts <lockPath> [--json]');
    return 2;
  }
  const db = await openDuck();
  try {
    const fronts = await readFronts(db, readLock(lockPath), raw.rawDir, raw.byName);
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
