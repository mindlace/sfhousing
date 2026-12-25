import { readFile } from 'node:fs/promises';
import { DuckDBInstance } from '@duckdb/node-api';
import { SHARED_SQL_VARS } from '../config/shared';
import { refuseUnseenQuery } from './file-reads';

export interface Duck {
  run(sql: string): Promise<void>;
  all<T = Record<string, unknown>>(sql: string): Promise<T[]>;
  close(): void;
}

/** Convert DuckDB JS values to plain JS: bigint -> number (checked), decimals -> number. */
function plain(v: unknown): unknown {
  if (typeof v === 'bigint') {
    if (v > BigInt(Number.MAX_SAFE_INTEGER) || v < BigInt(Number.MIN_SAFE_INTEGER)) {
      throw new Error(`BIGINT ${v} exceeds Number.MAX_SAFE_INTEGER`);
    }
    return Number(v);
  }
  if (Array.isArray(v)) return v.map(plain);
  if (v && typeof v === 'object') {
    const o = v as { constructor?: { name?: string }; toDouble?: () => number };
    if (typeof o.toDouble === 'function') return o.toDouble();
    if (v instanceof Date || v instanceof Uint8Array) return v;
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
  }
  return v;
}

/**
 * A database with spatial loaded and the shared SQL variables set, and `vars` beside them: a
 * group's own (`SIMULATION_SQL_VARS`, `MAP_SQL_VARS`), without which `runSqlFile` refuses its SQL.
 * While a group runs, a query that names a file of the repository is refused.
 */
export async function openDuck(
  opts: { httpfs?: boolean; path?: string; vars?: Record<string, number> } = {}
): Promise<Duck> {
  const instance = await DuckDBInstance.create(opts.path ?? ':memory:');
  const conn = await instance.connect();
  const db: Duck = {
    async run(sql) {
      refuseUnseenQuery(sql);
      await conn.run(sql);
    },
    async all<T = Record<string, unknown>>(sql: string) {
      refuseUnseenQuery(sql);
      const reader = await conn.runAndReadAll(sql);
      return reader.getRowObjectsJS().map((r) => plain(r) as T);
    },
    close() {
      conn.closeSync();
      instance.closeSync();
    }
  };
  try {
    await db.run('INSTALL spatial');
    await db.run('LOAD spatial');
    if (opts.httpfs) {
      await db.run('INSTALL httpfs');
      await db.run('LOAD httpfs');
    }
    for (const [name, value] of Object.entries({ ...SHARED_SQL_VARS, ...opts.vars })) {
      // A string cast parses the shortest round-trip form exactly (0.05 stays 0.05).
      await db.run(`SET VARIABLE ${name} = CAST('${value}' AS DOUBLE)`);
    }
  } catch (e) {
    db.close();
    throw e;
  }
  return db;
}

export type CellValue = string | number | boolean | null;

/** A JS value as a SQL literal; the column type of the INSERT target does the cast. */
function literal(v: CellValue): string {
  if (v === null) return 'NULL';
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Error(`createTableFromRows: non-finite number ${v}`);
    if (Number.isInteger(v)) return Object.is(v, -0) ? '0' : String(v);
    // A bare decimal literal parses as DECIMAL, whose cast to DOUBLE can be 1 ulp off; a string
    // cast parses the shortest round-trip form exactly.
    return `CAST('${String(v)}' AS DOUBLE)`;
  }
  return `'${v.replaceAll("'", "''")}'`;
}

/** Rows per INSERT statement (an engineering batch size, not a data parameter). */
const INSERT_BATCH = 1000;

/**
 * CREATE OR REPLACE `table` with the given columns and insert `rows` in order. Deterministic:
 * the same rows always give the same table. Any number of rows (none gives an empty table).
 */
export async function createTableFromRows(
  db: Duck,
  table: string,
  columns: [name: string, type: string][],
  rows: CellValue[][]
): Promise<void> {
  const cols = columns.map(([n, t]) => `${n} ${t}`).join(', ');
  await db.run(`CREATE OR REPLACE TABLE ${table} (${cols})`);
  for (let i = 0; i < rows.length; i += INSERT_BATCH) {
    const values = rows.slice(i, i + INSERT_BATCH).map((r) => {
      if (r.length !== columns.length) {
        throw new Error(`createTableFromRows: row has ${r.length} values, want ${columns.length}`);
      }
      return `(${r.map(literal).join(', ')})`;
    });
    await db.run(`INSERT INTO ${table} VALUES ${values.join(', ')}`);
  }
}

/**
 * Read a SQL file and run it whole (multi-statement). Throws before running any of it when it reads
 * a variable that is not set on `db`: DuckDB gives NULL for one, and a comparison with NULL drops
 * every row in silence.
 */
export async function runSqlFile(db: Duck, file: string): Promise<void> {
  const text = await readFile(file, 'utf8');
  const read = new Set([...text.matchAll(/getvariable\(\s*'([^']+)'\s*\)/gi)].map((m) => m[1]));
  if (read.size > 0) {
    const rows = await db.all<{ name: string }>('SELECT name FROM duckdb_variables()');
    const set = new Set(rows.map((r) => r.name));
    const missing = [...read].filter((name) => !set.has(name));
    if (missing.length > 0) {
      throw new Error(`${file} reads SQL variables that are not set: ${missing.join(', ')}`);
    }
  }
  await db.run(text);
}
