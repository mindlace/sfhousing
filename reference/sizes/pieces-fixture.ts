/** For tests: small files as the build's solids and boxes hold them. */
import { DuckDBInstance } from '@duckdb/node-api';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { meshOf, type Triangle } from './mesh-fixture';

const blob = (b: Uint8Array) => `from_hex('${Buffer.from(b).toString('hex')}')`;
const text = (s: string | null | undefined) => `${s ? `'${s}'` : 'NULL'}::VARCHAR`;

/** Writes what a query gives as a Parquet file and returns its bytes. */
export async function parquet(path: string, select: string): Promise<Buffer> {
  const db = await DuckDBInstance.create();
  const conn = await db.connect();
  await conn.run(`COPY (${select}) TO '${path}' (FORMAT parquet)`);
  conn.closeSync();
  db.closeSync();
  return readFileSync(path);
}

export interface PieceMade {
  lot: string | null;
  bid: string;
  triangles: Triangle[];
  method?: string;
  fallback?: string;
  openEdges?: number;
  boxes?: { base_m: number; height_m: number }[];
  /** Grid steps the middle lies south of the mesh's own. */
  south?: number;
}

/** The query of `pieces.parquet`. */
export const piecesOf = (pieces: PieceMade[]): string =>
  pieces
    .map((o) => {
      const m = meshOf(o.triangles);
      const mesh = createHash('sha256').update(m.vertices).update(m.indices).digest('hex');
      const boxes = (o.boxes ?? [{ base_m: 0, height_m: 6 }]).map(
        (b) => `{base_m: ${b.base_m}::DOUBLE, height_m: ${b.height_m}::DOUBLE}`
      );
      return (
        `SELECT ${text(o.lot)} AS parcel_id, '${o.bid}' AS bid, ` +
        `${text(o.method ?? 'prisms')} AS method, ${text(o.fallback)} AS fallback, ` +
        `${o.openEdges ?? 0} AS open_edges, [${boxes.join(', ')}] AS boxes, ` +
        `${m.centreY + (o.south ?? 0)} AS centre_y, ` +
        `${blob(m.vertices)} AS vertices, ${blob(m.indices)} AS indices, '${mesh}' AS mesh`
      );
    })
    .join(' UNION ALL ');

/** The query of `buildings.parquet`: each building by the method it is drawn with. */
export const buildingsOf = (methods: Record<string, string>): string =>
  `SELECT * FROM (VALUES ${Object.entries(methods)
    .map(([bid, method]) => `('${bid}', '${method}')`)
    .join(', ')}) t(bid, method)`;
