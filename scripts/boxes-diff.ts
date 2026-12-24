// `npx tsx scripts/boxes-diff.ts <lockA> <lockB> [--json]`: the buildings whose rows differ between
// two locks' building-boxes artifacts (boxes.parquet or roofs.parquet, geometry byte for byte): one
// line a building with the files that differ and its tallest box in each. A report, never a gate:
// exit 0, or 2 when it cannot run. (docs/dev/building-boxes.md)
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { sharedCache } from '../pipeline/lib/cache-root';
import { openDuck } from '../pipeline/lib/duck';
import { boxesFilesOf } from '../pipeline/lib/lidar/artifact';
import { readLock } from '../pipeline/lib/lock';

interface BoxesFiles {
  boxes: string;
  roofs: string;
}

export interface BoxesDiffRow {
  bid: string;
  /** Whether its rows of each file differ. */
  boxes: boolean;
  roofs: boolean;
  /** The tallest box in each artifact, metres; null with no boxes. */
  topA: number | null;
  topB: number | null;
}

/** The buildings that differ, by id. */
export async function boxesDiff(a: BoxesFiles, b: BoxesFiles): Promise<BoxesDiffRow[]> {
  const db = await openDuck();
  const from = (path: string): string => `read_parquet('${path.replaceAll("'", "''")}')`;
  const differing = (x: string, y: string): string => `
    SELECT bid FROM (SELECT * FROM ${from(x)} EXCEPT ALL SELECT * FROM ${from(y)})
    UNION SELECT bid FROM (SELECT * FROM ${from(y)} EXCEPT ALL SELECT * FROM ${from(x)})`;
  const tops = (path: string): string =>
    `SELECT bid, max(height_m)::DOUBLE AS top FROM ${from(path)} GROUP BY bid`;
  try {
    return await db.all<BoxesDiffRow>(`
      WITH boxes AS (${differing(a.boxes, b.boxes)}), roofs AS (${differing(a.roofs, b.roofs)})
      SELECT bid, bid IN (FROM boxes) AS boxes, bid IN (FROM roofs) AS roofs,
             x.top AS "topA", y.top AS "topB"
      FROM (FROM boxes UNION FROM roofs)
        LEFT JOIN (${tops(a.boxes)}) x USING (bid) LEFT JOIN (${tops(b.boxes)}) y USING (bid)
      ORDER BY bid`);
  } finally {
    db.close();
  }
}

export function formatBoxesDiff(rows: BoxesDiffRow[]): string {
  const top = (v: number | null): string => (v === null ? 'no boxes' : `${v} m`);
  const lines = rows.map((r) => {
    const files = [r.boxes ? 'boxes' : '', r.roofs ? 'roofs' : ''].filter(Boolean).join(', ');
    const tops = r.topA === r.topB ? top(r.topA) : `${top(r.topA)} -> ${top(r.topB)}`;
    return `${r.bid}  ${files}  ${tops}`;
  });
  return [...lines, `${rows.length} buildings differ`].join('\n');
}

export async function main(argv: string[]): Promise<number> {
  const locks = argv.filter((a) => !a.startsWith('--'));
  if (locks.length !== 2 || !locks.every((l) => existsSync(l))) {
    console.error('usage: boxes-diff.ts <lockA> <lockB> [--json]');
    return 2;
  }
  const files: BoxesFiles[] = [];
  for (const lock of locks) {
    const f = boxesFilesOf(readLock(lock), sharedCache().raw, false);
    if (!f || !existsSync(f.boxes) || !existsSync(f.roofs)) {
      console.error(`no building-boxes for ${lock}: run npm run pipeline -- boxes`);
      return 2;
    }
    files.push(f);
  }
  const rows = await boxesDiff(files[0], files[1]);
  console.log(argv.includes('--json') ? JSON.stringify(rows) : formatBoxesDiff(rows));
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(2);
    }
  );
