// The shared tables on their way from the shared part to a group, in a DuckDB file.
import type { Duck } from '../lib/duck';

const quote = (path: string) => `'${path.replaceAll("'", "''")}'`;

/** Attach `file` for as long as `use` runs: a process can hold it open for writing once only. */
async function attached(
  db: Duck,
  file: string,
  option: string,
  use: () => Promise<void>
): Promise<void> {
  await db.run(`ATTACH ${quote(file)} AS handed (${option})`);
  try {
    await use();
  } finally {
    await db.run('DETACH handed');
  }
}

/** Copy `tables` of `db` into the new DuckDB file `file`, their rows in the order they are in. */
export async function handOver(db: Duck, file: string, tables: readonly string[]): Promise<void> {
  // The oldest storage form, the default, cannot hold a geometry with a coordinate system.
  await attached(db, file, "STORAGE_VERSION 'latest'", async () => {
    for (const t of tables) await db.run(`CREATE TABLE handed.${t} AS SELECT * FROM main.${t}`);
  });
}

/**
 * Copy `tables` of the file `handOver` wrote into `db`. Any other table of the file does not exist
 * in `db`, so a group that reads one it does not declare stops.
 */
export async function takeOver(db: Duck, file: string, tables: readonly string[]): Promise<void> {
  await attached(db, file, 'READ_ONLY', async () => {
    for (const t of tables) await db.run(`CREATE TABLE main.${t} AS SELECT * FROM handed.${t}`);
  });
}

/** The counts the SQL files left in `report_counts`. */
export async function sqlCounts(db: Duck): Promise<Record<string, number>> {
  const rows = await db.all<{ key: string; value: number }>(
    'SELECT key, value FROM report_counts ORDER BY key'
  );
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}
