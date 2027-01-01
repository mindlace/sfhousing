// The two sides as the lock has them: Overture's outlines of the city's buildings, and every
// outline of the City's map.
import { fromGeoJson, type Bbox7131, type MultiPoly } from '../../geom.js';
import type { Duck } from '../duck.js';
import type { SourceOutline } from './answers.js';
import type { Vec } from './offset.js';

/** An outline as mapped, in EPSG:7131. */
export interface Mapped {
  id: string;
  areaM2: number;
  /** Its centroid. */
  at: Vec;
  shape: MultiPoly;
}
export type Outlines = ReadonlyMap<string, Mapped>;

const Q = "'EPSG:4326', 'EPSG:7131', always_xy := true";

async function readShapes(db: Duck, table: string): Promise<Outlines> {
  const rows = await db.all<{ id: string; m2: number; x: number; y: number; g: string }>(`
    SELECT id, ST_Area(geom) AS m2, ST_X(ST_Centroid(geom)) AS x, ST_Y(ST_Centroid(geom)) AS y,
           ST_AsGeoJSON(geom)::VARCHAR AS g
    FROM ${table} ORDER BY id`);
  const read = new Map(
    rows.map((r) => [
      r.id,
      { id: r.id, areaM2: r.m2, at: [r.x, r.y] as Vec, shape: fromGeoJson(r.g) }
    ])
  );
  if (read.size !== rows.length) throw new Error(`${table}: an id comes twice`);
  return read;
}

/**
 * Both sides of a database where 50_clip.sql ran with the mapped outlines. The City's are left in
 * the table ol_city, with the columns of src_footprints and EPSG:7131 geometry.
 */
export async function readOutlines(db: Duck): Promise<{ overture: Outlines; city: Outlines }> {
  await db.run(`
    CREATE OR REPLACE TEMP TABLE ol_city AS
      SELECT * FROM (
        SELECT mblr, sf16_bldgid, hgt_median_m,
               ST_CollectionExtract(ST_MakeValid(ST_Transform(geom::GEOMETRY, ${Q})), 3) AS geom
        FROM src_footprints)
      WHERE NOT ST_IsEmpty(geom)`);
  return {
    overture: await readShapes(db, '(SELECT bid AS id, geom FROM buildings_mapped)'),
    city: await readShapes(db, '(SELECT sf16_bldgid AS id, geom FROM ol_city)')
  };
}

/**
 * Outlines as published, for `seenHash`: in EPSG:4326, never moved and never made valid. Throws on
 * an id that is not in the table.
 */
export async function publishedOutlines(
  db: Duck,
  side: 'overture' | 'city',
  ids: ReadonlySet<string>
): Promise<(id: string) => SourceOutline> {
  const [table, column] =
    side === 'overture' ? ['src_overture', 'id'] : ['src_footprints', 'sf16_bldgid'];
  const list = [...ids].map((id) => `'${id.replaceAll("'", "''")}'`).join(', ') || 'NULL';
  const rows = await db.all<{ id: string; g: string }>(`
    SELECT ${column} AS id, ST_AsGeoJSON(geom)::VARCHAR AS g FROM ${table}
    WHERE ${column} IN (${list}) ORDER BY ${column}`);
  const shapes = new Map(rows.map((r) => [r.id, fromGeoJson(r.g)]));
  return (id) => {
    const shape = shapes.get(id);
    if (!shape) throw new Error(`no published outline ${id}`);
    return { id, shape };
  };
}

/** The box around outlines, `padM` wider on each side. */
export function extentOf(outlines: readonly MultiPoly[], padM = 0): Bbox7131 {
  const box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (const [outer] of outlines.flat())
    for (const [x, y] of outer) {
      box.x0 = Math.min(box.x0, x - padM);
      box.y0 = Math.min(box.y0, y - padM);
      box.x1 = Math.max(box.x1, x + padM);
      box.y1 = Math.max(box.y1, y + padM);
    }
  return box;
}
