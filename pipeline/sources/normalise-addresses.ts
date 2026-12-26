import fs from 'node:fs';
import path from 'node:path';
import type { Duck } from '../lib/duck.js';
import { rawPath, type Lock } from '../lib/lock.js';
import { columnsOf, q, readCsvPages, sel, txt, writeParquet } from './normalise.js';

// The City's address list, which only the `fronts` command reads. It is apart from normalise.ts,
// whose bytes are in both groups' keys: no step of the build needs it (docs/dev/pipeline.md).

export const ADDRESSES_ID = 'datasf-addresses';

/** What a lock without the list gives: the same columns and no row. */
const EMPTY = `SELECT NULL::VARCHAR AS eas_baseid, NULL::VARCHAR AS parcel_number,
  NULL::VARCHAR AS address, NULL::BIGINT AS cnn, NULL::DOUBLE AS lng, NULL::DOUBLE AS lat
  WHERE false`;

/**
 * Normalise the raw pages into `outParquet`, a row a base address; returns the row count.
 *
 * The dataset has a row a unit; the units of a base address share its number, street, CNN and
 * point, and differ only in the lot (a condominium's), of which the first is kept. `address` is
 * written as the City writes it, without the unit ("896 ½ STEINER ST").
 */
export async function normaliseAddresses(
  db: Duck,
  rawFiles: string[],
  outParquet: string
): Promise<number> {
  const pages = readCsvPages(rawFiles);
  const cols = await columnsOf(db, pages);
  const select = `SELECT eas_baseid, min(parcel_number) AS parcel_number,
    min(concat_ws(' ', address_number, address_number_suffix, street_full_street_name))
      AS address,
    min(cnn) AS cnn, min(longitude) AS lng, min(latitude) AS lat
    FROM (SELECT ${txt(cols, 'eas_baseid')}, ${txt(cols, 'parcel_number', true)},
      ${txt(cols, 'address_number')}, ${txt(cols, 'address_number_suffix')},
      ${txt(cols, 'street_full_street_name')}, ${sel(cols, 'cnn', 'BIGINT')},
      ${sel(cols, 'longitude', 'DOUBLE')}, ${sel(cols, 'latitude', 'DOUBLE')}
      FROM (${pages}))
    WHERE eas_baseid IS NOT NULL GROUP BY eas_baseid ORDER BY eas_baseid`;
  return writeParquet(db, select, outParquet);
}

/**
 * Make `src_addresses` from the lock's list, through a parquet file in `normDir`; it is empty when
 * the lock has none. Returns the row count.
 */
export async function loadAddresses(
  db: Duck,
  lock: Lock,
  rawDir: string,
  normDir: string,
  byName = false
): Promise<number> {
  const entry = lock.sources.find((s) => s.id === ADDRESSES_ID);
  let rows = 0;
  let from = `(${EMPTY})`;
  if (entry) {
    fs.mkdirSync(normDir, { recursive: true });
    const out = path.join(normDir, `${ADDRESSES_ID}.parquet`);
    const files = entry.files.map((f) => path.resolve(rawPath(rawDir, f, byName)));
    rows = await normaliseAddresses(db, files, out);
    from = `read_parquet(${q(out)})`;
  }
  await db.run(`CREATE OR REPLACE TABLE src_addresses AS SELECT * FROM ${from}`);
  return rows;
}
